// File > Print (Ctrl+P), as Illustrator's: the artboards (or every piece of
// artwork as one) on paper, placed, scaled or tiled, with printer's marks,
// printed straight to a printer or through the system's print dialog.
//
// The layout is print-layout.js's. A sheet is toSVG with a "board" that is the
// sheet's window onto the document, clipped to the artboard and its bleed, so
// printing draws exactly what every export draws: parent pages, page numbers,
// repeats, envelopes. A sheet laid out landscape is turned onto the paper
// here, so one job can mix both ways round. The printer gets RGB; exact CMYK
// still means Export PDF.
//
// The settings belong to the document (doc.print, replaced, never mutated,
// and kept when the dialog's Print or Done is pressed, as Illustrator keeps
// them); the printer last used and the print presets belong to the user
// (prefs.json, electron/prefs.js); copies, collation and order last the
// session. View > Print Tiling and the Print Tiling tool show where the
// sheets fall on the active artboard (tilingOf()).

import { notify, confirm } from './dialog.js';
import * as loading from './loading.js';
import { working } from './working.js';
import { ed, changed, checkpoint, flash, boundsOf } from './editor.js';
import { activeBoard, eachObject } from './doc.js';
import { toSVG, exportReady } from './markup.js';
import { pagesOf, pagesInRange, placement, boardTitle } from './boards.js';
import { PAPERS, SCALINGS, cleanPrint, paperFor, paperOf, layoutBoard, marksMarkup, standardPaper, printerPaper, isTiling } from './print-layout.js';

// The region decides the usual paper. The page's language is the app's, so
// the system's locale is asked for.
let locale = navigator.language;
window.bridge?.print?.locale().then((l) => { if (l) locale = l; }, () => {});
const startSettings = () => {
  const id = paperFor(locale), p = PAPERS.find((x) => x[0] === id);
  return cleanPrint({ paper: id, w: p[2], h: p[3] });
};
export const settingsOf = (doc = ed.doc) => doc.print || startSettings();

// Keeps settings in the document, as one undo step, when they differ.
export function keepSettings(s) {
  const next = cleanPrint(s);
  if (JSON.stringify(next) === JSON.stringify(settingsOf())) return;
  checkpoint();
  ed.doc.print = next;
  changed('print');
}

const bleedOf = (doc, s) => (doc.pdf && s.docBleed ? doc.pdf.bleed : s.bleed);
const docName = () => (ed.filePath ? ed.filePath.split(/[\\/]/).pop() : ed.docName);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// What prints: [{ board, box, bleed, title }], board null for "all the
// artwork as one". null when the range names nothing.
export function itemsOf(doc, s) {
  const shows = (layer) => s.layers === 'all' || layer.visible;
  const bleed = bleedOf(doc, s);
  if (s.boards === 'ignore') {
    const objs = [];
    for (const [o, layer] of eachObject(doc)) if (o.visible && shows(layer)) objs.push(o);
    const box = objs.length ? boundsOf(objs) : null;
    return box ? [{ board: null, box, bleed: 0, title: 'All artwork' }] : [];
  }
  let list = s.boards === 'range' ? pagesInRange(doc, s.range) : pagesOf(doc);
  if (!list) return null;
  if (s.skipBlank) {
    const by = placement(doc).by;
    list = list.filter((b) => (doc.pdf && b.uses) || (by.get(b.id) || []).some((u) => shows(u.layer) && u.objs.some((o) => o.visible)));
  }
  return list.map((b) => ({ board: b, box: { x: b.x, y: b.y, w: b.width, h: b.height }, bleed, title: boardTitle(doc, b) }));
}

// The document as it prints: with All Layers, hidden layers show too.
const printed = (doc, s) => (s.layers === 'all' ? { ...doc, layers: doc.layers.map((l) => ({ ...l, visible: true })) } : doc);

const stamp = () => new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// One sheet as SVG, the size of the paper as the layout lies.
function sheetSVG(doc, item, lay, sheet, s, info) {
  const v = sheet.view, b = item.board, bl = item.bleed;
  const board = { ...(b && { id: b.id, sheet: [b.id] }), x: v.x, y: v.y, width: v.w, height: v.h };
  const clip = b ? { x: item.box.x - bl, y: item.box.y - bl, width: item.box.w + bl * 2, height: item.box.h + bl * 2 } : null;
  const tile = lay.cols * lay.rows > 1 ? `  (${sheet.col + 1}, ${sheet.row + 1})` : '';
  return toSVG(doc, { board, size: `width="${lay.paper.w}" height="${lay.paper.h}"`, crop: true, clip, over: marksMarkup(item.box, bl, lay.k, s, `${info}  ${item.title}${tile}`) });
}

// A landscape sheet turned onto the portrait paper.
function turned(svg, lay) {
  if (!lay.landscape) return svg;
  const w = lay.paper.h, h = lay.paper.w, inner = svg.replace(/^<\?xml[^>]*\?>\s*/, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><g transform="translate(${w} 0) rotate(90)">${inner}</g></svg>`;
}

// Every sheet of a print, in order: { sheets: [svg], paper: { w, h }
// portrait } or { error }.
// step(i, n), if given, is awaited before each artboard's sheets are drawn.
export async function printSheets(doc, s, step) {
  const items = itemsOf(doc, s);
  if (!items) return { error: `"${s.range}" names no ${doc.pdf ? 'pages' : 'artboards'}. Use their numbers, such as 1-3, 7.` };
  if (!items.length) return { error: 'There is nothing to print.' };
  await exportReady(doc);
  const as = printed(doc, s), info = `${docName()}  ${stamp()}`, sheets = [];
  for (const [i, item] of items.entries()) {
    await step?.(i, items.length);
    const lay = layoutBoard(item.box, s, item.bleed, marginsOf(s));
    if (lay.tooMany) return { error: `${item.title} would take ${lay.cols * lay.rows} sheets. Use a bigger scale or Fit to Page.` };
    for (const sh of lay.sheets) sheets.push(turned(sheetSVG(as, item, lay, sh, s, info), lay));
  }
  if (!sheets.length) return { error: 'The artwork has been moved off the paper.' };
  const p = paperOf(s);
  return { sheets, paper: { w: p.w, h: p.h } };
}

// The session's job settings, and the user's printer and presets.
const job = { copies: 1, collate: true, reverse: false };
let prefs = null;
const loadPrefs = async () => (prefs ||= await window.bridge.print.prefs().catch(() => ({ printer: '', presets: [] })));
async function savePrefs(next) {
  prefs = await window.bridge.print.setPrefs(next).catch(() => next);
}

// ---------- the printer's papers and margins (native/printinfo.c) ----------

// The printer being printed to and what it said: its papers and where on each
// it can print, or null if that isn't known (no helper, or a printer it can't
// read). Asking takes a driver a second or so, so it is asked once a printer.
const infos = new Map();   // printer -> Promise of the answer
let chosen = { printer: '', info: null };
function infoFor(printer) {
  if (!infos.has(printer)) infos.set(printer, window.bridge.print.info(printer).catch(() => null));
  return infos.get(printer);
}
async function choosePrinter(printer) {
  const info = printer ? await infoFor(printer) : null;
  chosen = { printer, info };
  return info;
}
// The canvas's tiling first needs to know the printer: the one last used, or the system's default.
let asked = false;
function askOnce() {
  if (asked) return;
  asked = true;
  (async () => {
    const [list, mine] = await Promise.all([window.bridge.print.printers().catch(() => []), loadPrefs()]);
    const printer = list.find((p) => p.name === mine.printer)?.name || list.find((p) => p.isDefault)?.name || '';
    if (printer && !chosen.printer) { await choosePrinter(printer); changed('overlay'); }
  })();
}

// Where the printer can't print on the settings' paper ({ l, t, r, b },
// portrait), or null.
function marginsOf(s) {
  const q = printerPaper(chosen.info?.papers, s);
  return q ? { l: q.l, t: q.t, r: q.r, b: q.b } : null;
}

// Prints. Resolves whether it went to the printer.
async function printNow(s, printer, dialog) {
  const doc = ed.doc;
  // The layout uses the margins of the printer it goes to.
  let made;
  try {
    made = await working('Printing', docName(), async () => {
      await choosePrinter(printer);
      return printSheets(doc, s, (i, n) => loading.measure(`Laying out ${i + 1} of ${n}`, 0, 1, i, n));
    }, { text: 'Asking the printer', cancel: true });
  } catch (err) {
    if (err instanceof loading.Cancelled) return false;
    throw err;
  }
  if (made.error) { notify(made.error); return false; }
  const sheets = job.reverse ? [...made.sheets].reverse() : made.sheets;
  if (sheets.length * job.copies > 100 && !(await confirm(`This prints ${plural(sheets.length * job.copies, 'sheet')}. Go on?`, { ok: 'Print' }))) { flash(''); return false; }
  // A printer driver can take a while to take the job.
  const r = await working('Printing', docName(), () => window.bridge.print.run(sheets.map((svg) => ({ svg })), {
    printer, copies: job.copies, collate: job.collate, colour: s.colour, dialog, title: docName(),
    paper: { width: made.paper.w, height: made.paper.h },
  }), { text: `Sending ${plural(sheets.length, 'sheet')} to the printer` });
  if (r.ok) { flash(`Sent ${plural(sheets.length * job.copies, 'sheet')} to the printer.`); return true; }
  flash('');
  if (r.reason && !/cancel/i.test(r.reason)) notify(`Could not print:\n${r.reason}`);
  return false;
}

// ---------- the canvas (View > Print Tiling, the Print Tiling tool) ----------

// Where the sheets fall on the active artboard: { item, lay, boxes: [{ x, y,
// w, h, n, inner }] } in document points (inner: the part the printer can
// print, when that is known and smaller), or null.
export function tilingOf(doc = ed.doc) {
  askOnce();
  const s = settingsOf(doc);
  let item;
  if (s.boards === 'ignore') item = itemsOf(doc, s)?.[0];
  else {
    const b = activeBoard(doc);
    if (!b || b.parent || b.overflow) return null;
    item = { board: b, box: { x: b.x, y: b.y, w: b.width, h: b.height }, bleed: bleedOf(doc, s) };
  }
  if (!item) return null;
  const lay = layoutBoard(item.box, s, item.bleed, marginsOf(s));
  if (lay.tooMany) return { item, lay, boxes: [] };
  const m = lay.margins, inset = m.l + m.t + m.r + m.b > 0.1;
  return { item, lay, boxes: lay.sheets.map((sh, i) => ({ ...sh.view, n: i + 1, inner: inset ? sh.printable : null })) };
}

// ---------- the dialog ----------

const option = (value, text, on) => `<option value="${value}"${on ? ' selected' : ''}>${text}</option>`;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const round = (v) => Math.round(v * 100) / 100;

export async function printDialog() {
  const doc = ed.doc;
  const [printers, mine] = await working('Printing', docName(), () => Promise.all([window.bridge.print.printers().catch(() => []), loadPrefs()]), { text: 'Looking for printers', now: false });
  const printer = printers.find((p) => p.name === mine.printer)?.name || printers.find((p) => p.isDefault)?.name || printers[0]?.name || '';
  let s = { ...settingsOf(doc) }, shown = 0, preset = '';

  const dlg = document.createElement('dialog');
  dlg.className = 'pdf-export print-dialog';
  dlg.innerHTML = `<form method="dialog"><h2>Print</h2>
    <div class="print-cols">
      <div class="print-side">
        <div class="print-preview" title="Drag to move the artwork on the paper"><svg></svg></div>
        <div class="print-nav"><button type="button" data-k="prev" title="Previous">&#8249;</button><span data-k="which"></span><button type="button" data-k="next" title="Next">&#8250;</button></div>
        <p class="print-sum" data-k="sum"></p>
        <p class="print-note" data-k="note"></p>
      </div>
      <div class="print-main">
        <label>Print Preset<span class="print-row"><select name="preset"></select><button type="button" data-k="delete" title="Delete this preset">Delete</button></span></label>
        <label>Printer<select name="printer">${printers.map((p) => option(esc(p.name), esc(p.label), p.name === printer)).join('') || option('', 'No printers')}</select></label>
        <fieldset><legend>General</legend>
          <label class="line">Copies <input name="copies" type="number" min="1" max="999" step="1"> <input name="collate" type="checkbox"> Collate <input name="reverse" type="checkbox"> Reverse Order</label>
          <label>${doc.pdf ? 'Pages' : 'Artboards'}<select name="boards">${option('all', 'All')}${option('range', 'Range')}${option('ignore', 'Ignore Artboards')}</select></label>
          <label data-k="range-row">Range<input name="range" type="text" spellcheck="false" placeholder="1-3, 7"></label>
          <label class="line"><input name="skipBlank" type="checkbox"> Skip Blank Artboards</label>
          <label>Media Size<select name="paper"></select></label>
          <label class="line" data-k="custom-row">Width <input name="w" type="number" min="36" max="14400" step="any"> Height <input name="h" type="number" min="36" max="14400" step="any"> pt</label>
          <label>Orientation<select name="orient">${option('auto', 'Auto-Rotate')}${option('portrait', 'Portrait')}${option('landscape', 'Landscape')}</select></label>
          <label>Print Layers<select name="layers">${option('visible', 'Visible Layers')}${option('all', 'All Layers')}</select></label>
        </fieldset>
        <fieldset><legend>Placement and Scaling</legend>
          <div class="print-place"><div class="refpt" data-k="place"></div><label class="line">X <input name="dx" type="number" step="any"> Y <input name="dy" type="number" step="any"> pt</label></div>
          <label>Scaling<select name="scaling">${SCALINGS.map(([k, name]) => option(k, name)).join('')}</select></label>
          <label class="line" data-k="scale-row">Scale <input name="scale" type="number" min="1" max="10000" step="any"> % <span data-k="overlap-part">Overlap <input name="overlap" type="number" min="0" max="720" step="any"> pt</span></label>
        </fieldset>
        <fieldset><legend>Marks and Bleed</legend>
          <label class="line"><input name="trim" type="checkbox"> Trim Marks <input name="reg" type="checkbox"> Registration Marks</label>
          <label class="line"><input name="bars" type="checkbox"> Color Bars <input name="info" type="checkbox"> Page Information</label>
          <label class="line">${doc.pdf ? `<input name="docBleed" type="checkbox"> Use Document Bleed (${round(doc.pdf.bleed)} pt) ` : '<input name="docBleed" type="checkbox" hidden>'}<span data-k="bleed-part">Bleed <input name="bleed" type="number" min="0" max="72" step="any"> pt</span></label>
        </fieldset>
        <fieldset><legend>Output</legend>
          <label>Color<select name="colour">${option('1', 'Color')}${option('', 'Grayscale')}</select></label>
          <label class="line"><input name="presetName" type="text" spellcheck="false" placeholder="Name"><button type="button" data-k="save">Save Preset</button></label>
        </fieldset>
      </div>
    </div>
    <div class="buttons"><button type="button" value="system" data-k="system" title="Print through the system's print dialog, for the printer's own settings">System Dialog…</button><span class="grow"></span><button type="button" data-k="cancel">Cancel</button><button type="button" data-k="done">Done</button><button value="print" class="default">Print</button></div></form>`;
  const f = dlg.querySelector('form').elements, $ = (k) => dlg.querySelector(`[data-k="${k}"]`);
  $('place').innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" data-ref="${i}" title="Placement"></button>`).join('');

  const presetList = () => [['', 'Custom'], ['default', '[Default]'], ...prefs.presets.map((p, i) => [`p${i}`, esc(p.name)])];
  const fillPresets = () => { f.preset.innerHTML = presetList().map(([v, t]) => option(v, t, v === preset)).join(''); $('delete').disabled = !preset.startsWith('p'); };

  // The papers: the printer's own when it has said, else the standard ones.
  // A paper it doesn't list stays choosable, marked.
  const fillPapers = () => {
    const list = chosen.printer === f.printer.value ? chosen.info?.papers : null, p = paperOf(s);
    const label = (name, w, h) => `${esc(name)} (${round(w)} × ${round(h)} pt)`;
    let html = '';
    if (list) {
      const match = s.paper === 'custom' && !s.paperName ? null : printerPaper(list, s);
      if (!match && s.paper !== 'custom') html += option(s.paper, `${label(p.name, p.w, p.h)}, not listed by this printer`, true);
      html += list.map((q, i) => option(`dev:${i}`, label(q.name, q.w, q.h), q === match)).join('');
      html += option('custom', 'Custom', s.paper === 'custom' && !match);
    } else {
      const own = s.paper === 'custom' && s.paperName;
      if (own) html += option('own', label(s.paperName, p.w, p.h), true);
      html += PAPERS.map(([k, name, w, h]) => option(k, label(name, w, h), k === s.paper)).join('') + option('custom', 'Custom', s.paper === 'custom' && !own);
    }
    f.paper.innerHTML = html;
  };
  // The paper part of the settings, from the Media Size list.
  const paperPart = () => {
    const v = f.paper.value, num = (k) => (f[k].value === '' ? s[k] : Number(f[k].value));
    if (v.startsWith('dev:')) {
      const q = chosen.info?.papers[Number(v.slice(4))];
      if (!q) return {};
      const std = standardPaper(q.w, q.h);
      return std ? { paper: std, paperName: '' } : { paper: 'custom', w: q.w, h: q.h, paperName: q.name };
    }
    if (v === 'own') return {};
    if (v === 'custom') return { paper: 'custom', w: num('w'), h: num('h'), paperName: '' };
    return { paper: v, paperName: '' };
  };
  // What the printer said about where it can print, for the note under the preview.
  const noteOf = () => {
    if (!f.printer.value) return '';
    if (chosen.printer !== f.printer.value) return 'Asking the printer about its papers…';
    if (!chosen.info) return 'The printer didn\u2019t say where it can print, so the whole paper is used.';
    const m = marginsOf(s);
    if (!m) return 'This printer doesn\u2019t list this paper, so the whole paper is used.';
    const lo = Math.min(m.l, m.t, m.r, m.b), hi = Math.max(m.l, m.t, m.r, m.b);
    return hi < 0.5 ? 'The printer prints to the edges of this paper.' : `The printer can\u2019t print within ${lo === hi || hi - lo < 0.5 ? round(hi) : `${round(lo)}\u2013${round(hi)}`} pt of the edges (dashed).`;
  };

  // Settings into the fields, and back.
  const fill = () => {
    fillPapers();
    for (const k of ['skipBlank', 'trim', 'reg', 'bars', 'info', 'docBleed']) f[k].checked = s[k];
    for (const k of ['boards', 'range', 'orient', 'layers', 'scaling']) f[k].value = s[k];
    for (const k of ['w', 'h', 'dx', 'dy', 'scale', 'overlap', 'bleed']) f[k].value = round(s[k]);
    f.colour.value = s.colour ? '1' : '';
    f.copies.value = job.copies;
    f.collate.checked = job.collate;
    f.reverse.checked = job.reverse;
  };
  const read = () => {
    const num = (k) => (f[k].value === '' ? s[k] : Number(f[k].value));
    s = cleanPrint({
      ...Object.fromEntries(['skipBlank', 'trim', 'reg', 'bars', 'info'].map((k) => [k, f[k].checked])),
      docBleed: doc.pdf ? f.docBleed.checked : s.docBleed,
      ...Object.fromEntries(['boards', 'range', 'orient', 'layers', 'scaling'].map((k) => [k, f[k].value])),
      ...Object.fromEntries(['dx', 'dy', 'scale', 'overlap', 'bleed'].map((k) => [k, num(k)])),
      paper: s.paper, w: s.w, h: s.h, paperName: s.paperName, ...paperPart(),
      place: s.place, colour: !!f.colour.value,
    }, s);
    job.copies = Math.min(999, Math.max(1, Math.round(Number(f.copies.value)) || 1));
    job.collate = f.collate.checked;
    job.reverse = f.reverse.checked;
  };

  // The preview: the current artboard's printed area, its sheets, and the artwork.
  const svg = dlg.querySelector('.print-preview svg');
  let art = { key: '', url: '' }, scale = 1;
  const artImage = (item, lay) => {
    const r = lay.region, t = lay.trim, k = lay.k;
    const view = { x: item.box.x - (t.x - r.x) / k, y: item.box.y - (t.y - r.y) / k, width: r.w / k, height: r.h / k };
    const key = JSON.stringify([item.board?.id, item.box, item.bleed, view.width, view.height, s.layers, s.trim, s.reg, s.bars, s.info, doc === ed.doc && ed.version]);
    if (key === art.key) return art.url;
    URL.revokeObjectURL(art.url);
    const b = item.board, bl = item.bleed;
    const clip = b ? { x: item.box.x - bl, y: item.box.y - bl, width: item.box.w + bl * 2, height: item.box.h + bl * 2 } : null;
    const markup = toSVG(printed(doc, s), { board: { ...(b && { id: b.id, sheet: [b.id] }), ...view }, size: `width="${r.w}" height="${r.h}"`, crop: true, clip, over: marksMarkup(item.box, bl, k, s, `${docName()}  ${item.title}`) });
    art = { key, url: URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' })) };
    return art.url;
  };
  const update = () => {
    read();
    $('range-row').hidden = s.boards !== 'range';
    $('custom-row').hidden = f.paper.value !== 'custom';
    $('scale-row').hidden = s.scaling === 'none' || s.scaling === 'fit';
    $('overlap-part').hidden = !isTiling(s);
    $('note').textContent = noteOf();
    $('bleed-part').hidden = !!(doc.pdf && s.docBleed);
    for (const b of $('place').children) b.classList.toggle('active', Number(b.dataset.ref) === s.place);
    const items = itemsOf(doc, s);
    if (!items?.length) {
      svg.innerHTML = '';
      $('which').textContent = '';
      $('sum').textContent = items ? 'There is nothing to print.' : `That range names no ${doc.pdf ? 'pages' : 'artboards'}.`;
      return;
    }
    shown = Math.min(shown, items.length - 1);
    const margins = marginsOf(s), item = items[shown], lay = layoutBoard(item.box, s, item.bleed, margins), p = paperOf(s);
    $('which').textContent = `${shown + 1} of ${items.length}`;
    $('prev').disabled = shown === 0;
    $('next').disabled = shown === items.length - 1;
    let total = 0, many = false;
    for (const it of items) { const l = it === item ? lay : layoutBoard(it.box, s, it.bleed, margins); many ||= l.tooMany; total += l.tooMany ? 0 : l.sheets.length; }
    const way = lay.landscape ? 'landscape' : 'portrait';
    $('sum').innerHTML = `${esc(item.title)}<br>${lay.tooMany ? `would take ${lay.cols * lay.rows} sheets: too many` : `${lay.cols * lay.rows > 1 ? `${lay.cols} × ${lay.rows} sheets` : '1 sheet'} of ${esc(p.name)}, ${way}, at ${round(lay.k * 100)}%`}`
      + `<br><b>${many ? 'Too many sheets' : `${plural(total * job.copies, 'sheet')} in all`}</b>`;
    if (lay.tooMany) { svg.innerHTML = ''; return; }
    // Paper points, with room round the sheets and the artwork.
    const r = lay.region, pages = lay.sheets.map((sh) => sh.page), all = [r, ...(pages.length ? pages : [{ x: 0, y: 0, ...lay.area }])];
    const x0 = Math.min(...all.map((q) => q.x)), y0 = Math.min(...all.map((q) => q.y));
    const x1 = Math.max(...all.map((q) => q.x + q.w)), y1 = Math.max(...all.map((q) => q.y + q.h));
    const pad = Math.max(x1 - x0, y1 - y0) * 0.04, box = dlg.querySelector('.print-preview').getBoundingClientRect();
    const vw = x1 - x0 + pad * 2, vh = y1 - y0 + pad * 2;
    scale = Math.max(vw / Math.max(1, box.width), vh / Math.max(1, box.height));
    svg.setAttribute('viewBox', `${x0 - pad} ${y0 - pad} ${vw} ${vh}`);
    const rect = (q, cls = '', more = '') => `<rect${cls ? ` class="${cls}"` : ''} x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}"${more}/>`;
    const stroke = ' vector-effect="non-scaling-stroke"', m = lay.margins, inset = m.l + m.t + m.r + m.b > 0.1;
    // The paper, where the printer can print on it (dashed, when that is less), and the artwork: full where it prints, faint where it doesn't.
    const t = lay.trim, image = `<image href="${artImage(item, lay)}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" preserveAspectRatio="none"`;
    svg.innerHTML = `<clipPath id="pv-on">${lay.sheets.map((sh) => rect(sh.at)).join('')}</clipPath>${pages.map((q) => rect(q, 'pv-paper')).join('')}`
      + `${image} opacity="0.3"/>${image} clip-path="url(#pv-on)"/>${rect(t, 'pv-trim', stroke)}`
      + `${pages.map((q) => rect(q, 'pv-sheet', stroke)).join('')}${inset ? lay.sheets.map((sh) => rect(sh.at, 'pv-area', stroke)).join('') : ''}`;
  };

  // Dragging the preview moves the artwork on the paper.
  let drag = null;
  svg.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, dx: s.dx, dy: s.dy }; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    f.dx.value = round(drag.dx + (e.clientX - drag.x) * scale);
    f.dy.value = round(drag.dy + (e.clientY - drag.y) * scale);
    preset = '';
    fillPresets();
    update();
  });
  svg.addEventListener('pointerup', () => { drag = null; });
  $('place').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ref]');
    if (!b) return;
    s.place = Number(b.dataset.ref);
    f.dx.value = f.dy.value = 0;
    preset = '';
    fillPresets();
    update();
  });
  $('prev').addEventListener('click', () => { shown--; update(); });
  $('next').addEventListener('click', () => { shown++; update(); });

  const fromPreset = (v) => (v === 'default' ? startSettings() : v.startsWith('p') ? cleanPrint(prefs.presets[Number(v.slice(1))]?.settings, startSettings()) : null);
  // A printer is asked about its papers once; the list and preview follow when it answers.
  const askPrinter = () => {
    const name = f.printer.value;
    if (chosen.printer !== name) chosen = { printer: '', info: null };
    fillPapers();
    update();
    choosePrinter(name).then(() => {
      if (f.printer.value !== name || !dlg.isConnected) return;
      fillPapers();
      update();
    });
  };
  dlg.addEventListener('input', (e) => {
    if (e.target === f.preset || e.target === f.presetName) return;
    if (e.target === f.printer) { askPrinter(); return; }
    if (!['copies', 'collate', 'reverse'].includes(e.target.name)) { preset = ''; fillPresets(); }
    if (e.target === f.paper && f.paper.value === 'custom') {
      const p = paperOf(s);
      f.w.value = round(p.w);
      f.h.value = round(p.h);
    }
    update();
  });
  f.preset.addEventListener('change', () => {
    preset = f.preset.value;
    const next = fromPreset(preset);
    if (next) {
      s = next;
      const own = preset.startsWith('p') && prefs.presets[Number(preset.slice(1))]?.settings?.printer;
      if (own && printers.some((p) => p.name === own) && own !== f.printer.value) { f.printer.value = own; askPrinter(); }
      fill();
    }
    fillPresets();
    update();
  });
  $('save').addEventListener('click', async () => {
    read();
    const name = f.presetName.value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    if (!name) { f.presetName.focus(); return; }
    const presets = [...prefs.presets.filter((p) => p.name !== name), { name, settings: { ...s, printer: f.printer.value } }];
    await savePrefs({ ...prefs, presets });
    preset = `p${prefs.presets.findIndex((p) => p.name === name)}`;
    f.presetName.value = '';
    fillPresets();
  });
  f.presetName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('save').click(); } });
  $('delete').addEventListener('click', async () => {
    if (!preset.startsWith('p')) return;
    await savePrefs({ ...prefs, presets: prefs.presets.filter((_, i) => `p${i}` !== preset) });
    preset = '';
    fillPresets();
  });

  return new Promise((resolve) => {
    let how = '';
    const finish = (h) => { how = h; dlg.close(); };
    $('cancel').addEventListener('click', () => finish(''));
    $('done').addEventListener('click', () => finish('done'));
    $('system').addEventListener('click', () => finish('system'));
    dlg.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); finish('print'); });
    dlg.addEventListener('cancel', () => { how = ''; });
    dlg.addEventListener('close', async () => {
      read();
      URL.revokeObjectURL(art.url);
      dlg.remove();
      if (!how) { resolve(false); return; }
      if (doc === ed.doc) keepSettings(s);
      const chosenPrinter = f.printer.value;
      if (chosenPrinter && chosenPrinter !== prefs.printer) savePrefs({ ...prefs, printer: chosenPrinter });
      if (how === 'done') { resolve(false); return; }
      resolve(await printNow(s, chosenPrinter, how === 'system').catch((err) => { flash(''); notify(`Could not print:\n${err.message}`); return false; }));
    });
    fill();
    fillPresets();
    document.body.append(dlg);
    dlg.showModal();
    askPrinter();
  });
}

// View > Print Tiling.
export function togglePrintTiling() {
  ed.ui.printTiling = !ed.ui.printTiling;
  changed('overlay');
  if (ed.ui.printTiling) {
    const t = tilingOf();
    flash(t ? `${plural(t.boxes.length, 'sheet')} of ${paperOf(settingsOf()).name}. File > Print sets the paper; the Print Tiling tool moves the sheets.` : 'Print tiling shows on an artboard.');
  }
}
