// PDF export. A PDF is printed by Chromium from one SVG per sheet
// (the main process, 'export:pdf'), then given its trim and bleed boxes, page
// labels and details there. What this module adds is everything before that:
//
// - Compression. Chromium puts a JPEG into the PDF as it is, and stores a
//   picture used on several pages once, so a picture is made smaller before
//   printing: scaled down when it has more detail than asked for, and saved
//   as JPEG at the chosen quality when that is worth it (never if it has
//   transparency, and not when PNG is nearly as small, which is how flat
//   graphics stay sharp). prepared() keeps the results.
// - Sheets are first built "light", with each picture as a short token, so
//   knowing whether a page changed, and which pictures it uses, never means
//   handling megabytes of picture data.
// - measure() prints a sheet and reports its size: the Preflight panel's
//   sizes are the real thing, not a guess.
//
// The settings live in doc.pdf.export, or for an artboard document in `loose`.
//
// Colour: Chromium prints RGB. For a CMYK PDF the main process then rewrites
// every colour to inks, with the document's table (doc.inks, see ink.js) for
// those that have numbers and the plain conversion for the rest; crop marks
// are drawn in a spare colour that it turns into all four inks. Pictures stay
// RGB.

import { notify } from '/js/dialog.js';
import { ed, changed, checkpoint, flash } from '/js/editor.js';
import * as loading from '/js/loading.js';
import { working, writing } from '/js/working.js';
import { assets, pdfExport, pdfSetup, eachObject, PDF_QUALITY } from '/js/doc.js';
import { withImages, exportReady } from '/js/markup.js';
import { blobUrl } from '/js/raster.js';
import { sheetSVG, sheetsOf, pagesOf, pagesInRange, numbering, isLeft } from '/js/boards.js';
import { pruneInks, spareHex } from '/js/ink.js';

// Replaces a page layout's export settings (undoable like any other change).
function setExport(patch, undoable = true) {
  if (!ed.doc.pdf) return;
  if (undoable) checkpoint();
  ed.doc.pdf = pdfSetup({ ...ed.doc.pdf, export: { ...ed.doc.pdf.export, ...patch } });
  changed();
}

export const PRESETS = {
  print: { name: 'High Quality Print', ppi: 300, above: 450, downsample: true, quality: 'max', marks: false, useBleed: true, colour: 'rgb' },
  press: { name: 'Press Quality', ppi: 300, above: 450, downsample: true, quality: 'max', marks: true, useBleed: true, colour: 'cmyk' },
  screen: { name: 'Screen', ppi: 150, above: 225, downsample: true, quality: 'high', marks: false, useBleed: false, colour: 'rgb' },
  small: { name: 'Smallest File Size', ppi: 96, above: 144, downsample: true, quality: 'low', marks: false, useBleed: false, colour: 'rgb' },
};
export const QUALITY_NAMES = { max: 'Maximum', high: 'High', medium: 'Medium', low: 'Low', min: 'Minimum' };
const JPEG_QUALITY = { max: 0.95, high: 0.86, medium: 0.72, low: 0.5, min: 0.28 };

let loose = pdfExport({});
export const settingsOf = (doc = ed.doc) => doc.pdf?.export || loose;

// Changes the settings. Anything but choosing a preset makes them custom.
export function setSettings(patch) {
  const next = patch.preset && PRESETS[patch.preset] ? { ...PRESETS[patch.preset], ...patch } : { preset: 'custom', ...patch };
  delete next.name;
  if (ed.doc.pdf) setExport(next);
  else {
    loose = pdfExport({ ...loose, ...next });
    changed('style');
  }
}

// ---------- pictures ----------

// What a picture is: { w, h, bytes, jpeg, alpha, img }.
const facts = new Map();
export function factsOf(ref) {
  if (!facts.has(ref)) {
    facts.set(ref, (async () => {
      const url = assets.get(ref), img = new Image();
      img.src = url;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight, jpeg = url.startsWith('data:image/jpeg');
      let alpha = false;
      if (!jpeg) {
        // Looked for in a small copy: transparency worth keeping shows there.
        const k = Math.min(1, 256 / Math.max(w, h)), c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))).getContext('2d', { willReadFrequently: true });
        c.drawImage(img, 0, 0, c.canvas.width, c.canvas.height);
        const d = c.getImageData(0, 0, c.canvas.width, c.canvas.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] < 253) { alpha = true; break; }
      }
      return { w, h, bytes: Math.round((url.length - url.indexOf(',') - 1) * 0.75), jpeg, alpha, img };
    })().catch((err) => { facts.delete(ref); throw err; }));
  }
  return facts.get(ref);
}

// The biggest each picture is drawn anywhere, in points: ref -> { w, h }.
export function imageSizes(doc = ed.doc) {
  const out = new Map();
  for (const [o] of eachObject(doc)) {
    if (!o.image) continue;
    const m = o.image.m, w = Math.hypot(m[0], m[1]), h = Math.hypot(m[2], m[3]), was = out.get(o.image.ref);
    out.set(o.image.ref, { w: Math.max(w, was?.w || 0), h: Math.max(h, was?.h || 0) });
  }
  return out;
}

// How many pixels to the inch a picture w by h px has when drawn at size (pt).
export const ppiOf = (f, size) => Math.min(f.w / (size.w / 72 || 1), f.h / (size.h / 72 || 1));

// The pixel size a picture is exported at: its own, or smaller.
function exportSize(f, size, s) {
  if (!s.downsample || !size || ppiOf(f, size) <= s.above) return { w: f.w, h: f.h };
  const k = Math.min(1, Math.max((size.w / 72) * s.ppi / f.w, (size.h / 72) * s.ppi / f.h));
  return { w: Math.max(1, Math.round(f.w * k)), h: Math.max(1, Math.round(f.h * k)) };
}

const made = new Map();   // 'ref|w|h|quality' -> Promise of { url, bytes, w, h, kind }
// A picture as it goes into the PDF.
export function prepared(ref, size, s) {
  return factsOf(ref).then((f) => {
    const to = exportSize(f, size, s), key = `${ref}|${to.w}|${to.h}|${s.quality}`;
    if (made.has(key)) return made.get(key);
    const work = (async () => {
      const same = to.w === f.w && to.h === f.h;
      const own = { url: assets.get(ref), bytes: f.bytes, w: f.w, h: f.h, kind: 'as it is' };
      // Nothing to gain: a JPEG at full quality, or transparency at full size.
      if (same && (f.alpha || (f.jpeg && s.quality === 'max'))) return own;
      const canvas = new OffscreenCanvas(to.w, to.h), c = canvas.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(f.img, 0, 0, to.w, to.h);
      const png = f.jpeg ? null : same ? { size: f.bytes } : await canvas.convertToBlob({ type: 'image/png' });
      const jpg = f.alpha ? null : await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY[s.quality] });
      // JPEG has to earn its place against a PNG that loses nothing.
      const best = jpg && (!png || jpg.size < png.size * 0.6) ? jpg : png;
      if (same && (best === png || best.size >= f.bytes)) return own;
      return { url: await blobUrl(best), bytes: best.size, w: to.w, h: to.h, kind: best === jpg ? 'JPEG' : 'PNG' };
    })();
    made.set(key, work);
    if (made.size > 120) made.delete(made.keys().next().value);
    work.catch(() => made.delete(key));
    return work;
  });
}

// ---------- sheets ----------

const TOKEN = /href="ref:([\w-]+)"/g;
const bleedOf = (doc, s) => (s.useBleed && doc.pdf ? doc.pdf.bleed : 0);

// The sheets of a PDF with pictures as tokens: [{ svg, width, height, trim,
// bleed, pages }]. markColor is what crop marks are drawn in.
export function lightSheets(doc, s, pages = pagesOf(doc), markColor = '#000') {
  return sheetsOf(doc, pages, s.spreads).map((group) => ({
    ...withImages((ref) => `ref:${ref}`, () => sheetSVG(doc, group, { bleed: bleedOf(doc, s), marks: s.marks, markColor })),
    pages: group,
  }));
}

const refsIn = (svg) => [...new Set([...svg.matchAll(TOKEN)].map((m) => m[1]))];

// The pictures of light sheets, ready for the PDF: ref -> { url, bytes, ... }.
// report(done, total), awaited, hears how many are done.
export async function preparedFor(doc, sheets, s, report) {
  const sizes = imageSizes(doc), out = new Map();
  const refs = [...new Set(sheets.flatMap((sh) => refsIn(sh.svg)))];
  for (const [i, ref] of refs.entries()) {
    if (!assets.has(ref)) continue;
    await report?.(i, refs.length);
    try {
      out.set(ref, await prepared(ref, sizes.get(ref), s));
    } catch (err) {
      console.error(err);
      out.set(ref, { url: assets.get(ref), bytes: 0, kind: 'as it is' });
    }
  }
  return out;
}

const filled = (svg, pics) => svg.replace(TOKEN, (_, ref) => `href="${pics.get(ref)?.url || ''}"`);

// What says whether a sheet would print the same as last time.
export function sheetKey(sheet, pics) {
  let h = 2166136261;
  const s = sheet.svg;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${(h >>> 0).toString(36)}:${s.length}:${refsIn(s).map((r) => `${pics.get(r)?.w}x${pics.get(r)?.h}${pics.get(r)?.bytes}`).join()}`;
}

// How big light sheets come out as one PDF, in bytes.
export async function measure(sheets, pics) {
  const data = await window.bridge.renderPdf(sheets.map((sh) => ({ svg: filled(sh.svg, pics), width: sh.width, height: sh.height })));
  return data.byteLength;
}

// Page labels as the PDF keeps them: a new run wherever the numbers don't
// simply carry on. [{ at, style, start, prefix }]
const LABEL_STYLE = { 1: 'D', '01': 'D', '001': 'D', i: 'r', I: 'R', a: 'a', A: 'A' };
function labelRuns(doc, sheets) {
  const by = new Map(numbering(doc).map((p) => [p.page.id, p])), runs = [];
  let last = null;
  sheets.forEach((sh, at) => {
    const p = by.get(sh.pages[0].id);
    if (!last || last.style !== p.style || last.prefix !== p.prefix || p.n !== last.n + 1) runs.push({ at, style: LABEL_STYLE[p.style] || 'D', start: p.n, prefix: p.prefix });
    last = p;
  });
  return runs;
}

// Lets go of every picture worked out so far (their decoded copies and
// smaller versions), for work that goes through many documents in turn (a
// Document Chain's PDF).
export function forgetPictures() {
  facts.clear();
  for (const work of made.values()) work.then((p) => { if (p.url?.startsWith('blob:')) URL.revokeObjectURL(p.url); }, () => {});
  made.clear();
}

// The whole PDF, as bytes. extra goes to the main process with the rest
// (part: a piece of a Document Chain's PDF, written there instead).
export async function makePdf(doc, s, pages, name, extra = {}) {
  await exportReady(doc);
  const cmyk = s.colour === 'cmyk' ? { inks: pruneInks(doc) || {}, registration: spareHex(doc).slice(1) } : null;
  const sheets = lightSheets(doc, s, pages, cmyk ? `#${cmyk.registration}` : '#000'), pics = await preparedFor(doc, sheets, s, (i, n) => loading.measure(`Pictures ${i + 1} of ${n}`, 0, 0.6, i, n));
  loading.step(`Writing ${sheets.length} page${sheets.length === 1 ? '' : 's'}`);
  return window.bridge.renderPdf(
    sheets.map((sh) => ({ svg: filled(sh.svg, pics), width: sh.width, height: sh.height })),
    {
      boxes: sheets.map((sh) => ({ trim: sh.trim, bleed: sh.bleed })),
      labels: labelRuns(doc, sheets),
      info: { title: s.title || name, author: s.author },
      layout: doc.pdf?.facing && !s.spreads && sheets.length > 1 ? (isLeft(doc, pages[0]) ? 'TwoPageLeft' : 'TwoPageRight') : '',
      ...(cmyk && { cmyk }),
      ...extra,
    },
  );
}

// ---------- the dialog ----------

export const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

const option = (value, text, on) => `<option value="${value}"${on ? ' selected' : ''}>${text}</option>`;

const docName = () => (ed.filePath ? ed.filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') : ed.docName);

// File > Export > PDF. Resolves once the file is saved or the dialog closed.
export function exportPdfDialog(name = docName()) {
  const doc = ed.doc, s = settingsOf(doc), facing = !!doc.pdf?.facing, all = pagesOf(doc).length;
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'pdf-export';
    dlg.innerHTML = `<form method="dialog"><h2>Export Adobe PDF</h2>
      <label>Preset<select name="preset">${Object.entries(PRESETS).map(([k, p]) => option(k, p.name, s.preset === k)).join('')}${option('custom', 'Custom', !PRESETS[s.preset])}</select></label>
      <fieldset><legend>Pages</legend>
        <label>Range<input name="range" type="text" spellcheck="false" placeholder="All ${all}, or 1-3, 7"></label>
        <label${facing ? '' : ' hidden'}>Export as<select name="spreads">${option('', 'Pages', !s.spreads)}${option('1', 'Spreads', s.spreads)}</select></label>
      </fieldset>
      <fieldset><legend>Compression</legend>
        <label class="line"><input name="downsample" type="checkbox"> Downsample pictures to <input name="ppi" type="number" min="20" max="2400" step="1"> ppi, when above <input name="above" type="number" min="20" max="4800" step="1"></label>
        <label>Quality<select name="quality">${PDF_QUALITY.map((q) => option(q, QUALITY_NAMES[q], s.quality === q)).join('')}</select></label>
      </fieldset>
      <fieldset><legend>Marks and Bleeds</legend>
        <label class="line"><input name="marks" type="checkbox"> Crop marks</label>
        <label class="line"><input name="useBleed" type="checkbox"> Use the document's bleed (${doc.pdf ? `${Math.round(doc.pdf.bleed * 100) / 100} pt` : 'documents only'})</label>
      </fieldset>
      <fieldset><legend>Output</legend>
        <label title="CMYK keeps the numbers of colours set in CMYK and turns the rest into inks; pictures stay RGB">Colour<select name="colour">${option('rgb', 'RGB', s.colour !== 'cmyk')}${option('cmyk', 'CMYK', s.colour === 'cmyk')}</select></label>
      </fieldset>
      <fieldset><legend>Details</legend>
        <label>Title<input name="title" type="text" spellcheck="false"></label>
        <label>Author<input name="author" type="text" spellcheck="false"></label>
        <label class="line"><input name="view" type="checkbox"> Open the PDF when it is saved</label>
      </fieldset>
      <p class="pdf-size"></p>
      <div class="busy-bar" hidden></div>
      <div class="buttons"><button type="button" value="cancel">Cancel</button><button value="export" class="default">Export</button></div></form>`;
    const f = dlg.querySelector('form').elements, note = dlg.querySelector('.pdf-size'), bar = dlg.querySelector('.busy-bar');
    const fill = (v) => {
      for (const k of ['downsample', 'marks', 'useBleed', 'view']) if (k in v) f[k].checked = v[k];
      for (const k of ['ppi', 'above', 'quality', 'colour', 'range', 'title', 'author']) if (k in v) f[k].value = v[k];
    };
    fill({ ...s, title: s.title || name });
    f.useBleed.disabled = !doc.pdf;
    const read = () => pdfExport({
      preset: f.preset.value, ppi: Number(f.ppi.value), above: Number(f.above.value), downsample: f.downsample.checked, quality: f.quality.value,
      marks: f.marks.checked, useBleed: f.useBleed.checked, colour: f.colour.value, spreads: !!f.spreads.value, range: f.range.value, title: f.title.value, author: f.author.value, view: f.view.checked,
    });
    // The size the PDF would be, measured a moment after the settings settle.
    let timer = 0, run = 0;
    const size = () => {
      clearTimeout(timer);
      const mine = ++run, now = read(), pages = pagesInRange(doc, now.range);
      if (!pages?.length) { note.textContent = 'That range names no pages.'; bar.hidden = true; return; }
      note.textContent = 'Working out the size…';
      bar.hidden = false;
      timer = setTimeout(async () => {
        try {
          await exportReady(doc);
          const sheets = lightSheets(doc, now, pages), pics = await preparedFor(doc, sheets, now), bytes = await measure(sheets, pics);
          if (mine === run) note.textContent = `${sheets.length} ${now.spreads && facing ? 'spread' : 'page'}${sheets.length === 1 ? '' : 's'}, about ${sizeText(bytes)}`;
        } catch (err) {
          if (mine === run) note.textContent = '';
          console.error(err);
        } finally {
          if (mine === run) bar.hidden = true;
        }
      }, 500);
    };
    dlg.addEventListener('change', (e) => {
      if (e.target === f.preset) { if (PRESETS[f.preset.value]) fill(PRESETS[f.preset.value]); } else if (['ppi', 'above', 'downsample', 'quality', 'marks', 'useBleed', 'colour'].includes(e.target.name)) f.preset.value = 'custom';
      if (!['title', 'author', 'view', 'colour'].includes(e.target.name)) size();
    });
    dlg.querySelector('[value=cancel]').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', async () => {
      run++;
      clearTimeout(timer);
      const now = read(), go = dlg.returnValue === 'export';
      dlg.remove();
      if (!go) { resolve(''); return; }
      const pages = pagesInRange(doc, now.range);
      if (!pages?.length) { notify(`"${now.range}" names no pages. Use page numbers, such as 1-3, 7.`); resolve(''); return; }
      if (JSON.stringify(now) !== JSON.stringify(settingsOf(doc))) setSettings({ ...now, title: now.title === name ? '' : now.title });
      try {
        const data = await working('Making', `${name}.pdf`, () => makePdf(doc, now, pages, name), { text: 'Laying out the pages' });
        const path = await writing('Exporting', () => window.bridge.saveAs({ kind: 'pdf', defaultPath: `${name}.pdf`, data }));
        flash(path ? `Exported ${sizeText(data.byteLength)}.` : '');
        if (path && now.view) window.bridge.showFile(path);
        resolve(path);
      } catch (err) {
        flash('');
        notify(`Could not export:\n${err.message}`);
        resolve('');
      }
    });
    document.body.append(dlg);
    dlg.showModal();
    size();
  });
}

