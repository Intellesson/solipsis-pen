// File > New (Ctrl+N): a page of its own over the whole window. The program's name
// along the top; Projects, the files last opened, each with how many pages or artboards
// it has; and New Document beside them: tabs of blank presets (Recent, Saved, Mobile,
// Web, Print, Art & Illustration, Film & Video) and Preset Details. Create (or
// double-clicking a preset) makes the document in a new tab, with that many artboards
// in a row. The core's command is kept as File > New Blank Document (Ctrl+Alt+N).
//
// Sizes are kept in points, which is what a board's width and height are (a
// pixel is a point); the units only change what the fields show. Recent (the
// last 8 sizes made) and Saved (the user's own presets) are the user's, in
// localStorage under the brand id, never in the document. The page is also what shows
// when nothing is open: as the app starts without a file, and once the last document
// closes. The untitled document the app keeps behind it is used then.
//
// What the app's model has for the rest: Print Pages is the print-pages mode's
// own conversion (its offer.start(given), untitled so in place), whose
// doc.pdf has one bleed, the largest of the four; an artboard document keeps
// its bleed as the print settings' (doc.print.bleed, at most 72 pt). Colours
// are always hex, so CMYK sets the Color panel's mode and, in print pages, the
// PDF export's colour.

import { ed, setDocument } from '/js/editor.js';
import { newDocument, newBoard } from '/js/doc.js';
import { freshTab, untitledName } from '/js/tabs.js';
import { tell, ask } from '/js/dialog.js';
import { resetModes } from '/js/boards.js';
import { fitArtboard, fitAll } from '/js/view.js';
import { finishType } from '/js/tools/type.js';
import { busy } from '/js/loading.js';
import { commands, modes } from '/js/registry.js';
import { settingsOf } from '/js/print.js';
import { cleanPrint } from '/js/print-layout.js';
import { chooseColorMode, colorModeNow } from '/js/color-panel.js';
import { ID, NAME, EXT, CHAIN_EXT } from '/js/brand.js';
import { keep } from '/js/reload.js';
import { brandPart, projectsPart } from './projects.js';
import { run, whenNoneOpen } from '/js/commands.js';

const GAP = 20;            // between artboards in the row, as Illustrator's default spacing
const MAX = 16383;         // the largest artboard side, in points (Illustrator's)
const RECENT = 8;

const UNITS = {
  px: ['Pixels', 1], pt: ['Points', 1], pc: ['Picas', 12],
  in: ['Inches', 72], mm: ['Millimetres', 72 / 25.4], cm: ['Centimetres', 72 / 2.54],
};
const TABS = [['recent', 'Recent'], ['saved', 'Saved'], ['mobile', 'Mobile'], ['web', 'Web'], ['print', 'Print'], ['art', 'Art & Illustration'], ['film', 'Film & Video']];

// ---------- presets ----------

// A preset: { name, w, h (points), unit, boards, bleed: [top, bottom, left, right], linked, colour, medium, kind }.
const preset = (kind, name, w, h, unit, colour = 'rgb') => ({
  kind, name, w: w * UNITS[unit][1], h: h * UNITS[unit][1], unit, boards: 1, bleed: [0, 0, 0, 0], linked: true, colour, medium: 'artboards',
});
const mmAsPt = (kind, name, w, h) => ({ ...preset(kind, name, w, h, 'mm', 'cmyk'), unit: 'pt' });
const PRESETS = {
  mobile: [
    ['iPhone 15 Pro', 393, 852], ['iPhone 15 Pro Max', 430, 932], ['iPhone SE', 375, 667], ['iPhone X', 375, 812],
    ['Android', 360, 800], ['Google Pixel 8', 412, 915], ['Samsung Galaxy S24', 360, 780],
  ].map(([n, w, h]) => preset('mobile', n, w, h, 'px')),
  web: [['Web 1920', 1920, 1080], ['Common 1366', 1366, 768], ['Web 1280', 1280, 800], ['MacBook 1440', 1440, 900]]
    .map(([n, w, h]) => preset('web', n, w, h, 'px')),
  print: [
    preset('print', 'Letter', 612, 792, 'pt', 'cmyk'), mmAsPt('print', 'A4', 210, 297), mmAsPt('print', 'A3', 297, 420),
    mmAsPt('print', 'A5', 148, 210), preset('print', 'Legal', 612, 1008, 'pt', 'cmyk'), preset('print', 'Tabloid', 792, 1224, 'pt', 'cmyk'),
  ],
  art: [
    preset('art', 'Square 1000', 1000, 1000, 'px'), preset('art', 'A4', 210, 297, 'mm'), preset('art', 'Letter', 612, 792, 'pt'),
    preset('art', 'Postcard', 288, 432, 'pt'),
  ],
  film: [['HDTV 1080', 1920, 1080], ['4K UHD', 3840, 2160], ['720p HD', 1280, 720]].map(([n, w, h]) => preset('film', n, w, h, 'px')),
};

// ---------- the user's: Recent and Saved ----------

const KEY = `${ID}.new-document`;
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
function cleanPreset(p) {
  if (!p || typeof p !== 'object') return null;
  const b = Array.isArray(p.bleed) ? p.bleed : [];
  return {
    kind: TABS.some(([k]) => k === p.kind) ? p.kind : 'art',
    name: String(p.name ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 80) || 'Custom',
    w: clamp(p.w, 1, MAX, 612), h: clamp(p.h, 1, MAX, 792),
    unit: UNITS[p.unit] ? p.unit : 'pt',
    boards: Math.round(clamp(p.boards, 1, 100, 1)),
    bleed: [0, 1, 2, 3].map((i) => clamp(b[i], 0, 500, 0)),
    linked: p.linked !== false,
    colour: p.colour === 'cmyk' ? 'cmyk' : 'rgb',
    medium: p.medium === 'print-pages' ? 'print-pages' : 'artboards',
  };
}
const load = (k) => { try { const v = JSON.parse(localStorage.getItem(`${KEY}.${k}`)); return v; } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(`${KEY}.${k}`, JSON.stringify(v)); } catch { /* full */ } };
const listOf = (k) => (Array.isArray(load(k)) ? load(k) : []).map(cleanPreset).filter(Boolean);
const recent = () => listOf('recent').slice(0, RECENT);
const saved = () => listOf('saved').slice(0, 200);
const presetsOf = (tab) => (tab === 'recent' ? recent() : tab === 'saved' ? saved() : PRESETS[tab] || []);

function remember(p) {
  const same = (q) => Math.abs(q.w - p.w) < 0.01 && Math.abs(q.h - p.h) < 0.01 && q.unit === p.unit;
  store('recent', [p, ...recent().filter((q) => !same(q))].slice(0, RECENT));
}

// ---------- making the document ----------

const hasPages = () => !!modes.get('document')?.offer?.start;

// A document from p (a preset), named name or Untitled-N, in a new tab, or (first: the
// only one there is) in place of the untouched one.
async function make(p, name = '', first = false) {
  if (busy()) return;
  p = cleanPreset(p);
  finishType();
  const untitled = first ? ed.docName : '';
  freshTab({ reuse: first });
  tell('', []);
  resetModes();
  const doc = newDocument(p.w, p.h);
  doc.artboards = Array.from({ length: p.boards }, (_, i) => newBoard(p.w, p.h, `Artboard ${i + 1}`, i * (p.w + GAP), 0));
  doc.activeArtboard = doc.artboards[0].id;
  const bleed = Math.max(...p.bleed), pages = p.medium === 'print-pages' && hasPages();
  if (bleed > 0 && !pages) doc.print = cleanPrint({ ...settingsOf(doc), bleed: Math.min(72, bleed) });
  setDocument(doc, null, name || untitled || untitledName());
  if (pages) {
    await modes.get('document').offer.start({ bleed });
    if (ed.doc.pdf && p.colour === 'cmyk') ed.doc.pdf = { ...ed.doc.pdf, export: { ...ed.doc.pdf.export, colour: 'cmyk' } };
  } else if (p.boards > 1) fitAll();
  else fitArtboard();
  if (p.colour === 'cmyk') chooseColorMode('cmyk');
  else if (colorModeNow() === 'cmyk') chooseColorMode('rgb');
  // A new document: nothing to undo and nothing to save yet.
  ed.undoStack = [];
  ed.redoStack = [];
  ed.savedVersion = ed.version;
  remember(p);
}

// ---------- the page ----------

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const svg = (inner, view = '0 0 24 24') => `<svg viewBox="${view}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const ICONS = {
  save: svg('<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>'),
  portrait: svg('<rect x="7" y="4" width="10" height="16" rx="1"/>'),
  landscape: svg('<rect x="4" y="7" width="16" height="10" rx="1"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  unlink: svg('<path d="M15 12.5l3.7-3.5a4 4 0 0 0-5.7-5.7L10.5 6"/><path d="M9 11.5L5.3 15a4 4 0 0 0 5.7 5.7l2.5-2.7"/><path d="M4 4l16 16"/>'),
};

const round = (v, unit) => +(v / UNITS[unit][1]).toFixed(unit === 'px' || unit === 'pt' ? 2 : 3);
const sizeText = (p) => `${round(p.w, p.unit)} × ${round(p.h, p.unit)} ${p.unit}`;

// The card's picture: the page's shape, as the kind of thing it is for.
function shape(p) {
  const s = 40 / Math.max(p.w, p.h), w = Math.max(4, p.w * s), h = Math.max(4, p.h * s), x = (56 - w) / 2, y = (56 - h) / 2;
  let extra = '';
  if (p.kind === 'web') extra = `<path d="M${x} ${y + 5}h${w}"/>`;
  else if (p.kind === 'film') { const cx = 28, cy = 28, r = Math.min(w, h) / 5; extra = `<path d="M${cx - r * 0.6} ${cy - r}l${r * 1.6} ${r}l${-r * 1.6} ${r}z" fill="currentColor" stroke="none"/>`; } else if (p.kind === 'mobile') extra = `<path d="M${28 - w / 8} ${y + h - 3}h${w / 4}"/>`;
  return svg(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${p.kind === 'mobile' ? Math.min(w, h) / 6 : 1.5}"/>${extra}`, '0 0 56 56');
}

let open = null;

function close() {
  if (!open) return;
  const { dlg } = open;
  open = null;
  dlg.close();
  dlg.remove();
}

// ---------- Projects ----------

const isChain = (name) => name.toLowerCase().endsWith(`.${CHAIN_EXT}`);
const kindOf = (file) => {
  const ext = file.name.split('.').pop().toLowerCase();
  return ext === EXT ? '' : isChain(file.name) ? 'Chain' : ext.toUpperCase();
};

// A document of ours says what its boards are: one with a parent page or an overflow
// board is laid out as pages. Any other file only has a number of pages.
export function countText(said) {
  if (!said) return '';
  const pages = !said.boards || said.boards.some((b) => b.parent || b.overflow);
  const n = said.boards ? said.boards.filter((b) => !b.parent && !b.overflow).length : said.count;
  return n ? `${n} ${pages ? 'page' : 'artboard'}${n === 1 ? '' : 's'}` : '';
}

const projects = (dlg) => projectsPart({
  list: () => window.bridge.recentFiles(true),
  count: async (file) => (isChain(file.name) ? '' : countText(await window.bridge.peekPages(file.path))),
  kind: kindOf,
  open: (path) => { close(); run(`file.recent:${path}`); },
  browse: () => { close(); run('file.open'); },
  remove: (path) => window.bridge.removeRecent(path),
  here: () => open?.dlg === dlg,
});

// ---------- the page ----------

let urlOf = (f) => f;

function openDialog(first = false) {
  if (open?.dlg.open) return;
  if (busy()) return;
  const dlg = el('dialog', 'newdoc');
  dlg.tabIndex = -1;
  let tab = load('tab');
  if (!TABS.some(([k]) => k === tab)) tab = recent().length ? 'recent' : 'print';
  let cur = cleanPreset(presetsOf(tab)[0] || PRESETS.print[0]);
  let picked = presetsOf(tab).length ? 0 : -1;   // which card of the tab the details came from, or -1

  // Top: the program's name and ×.
  const top = el('div', 'nd-top');
  const tabs = el('div', 'nd-tabs');
  for (const [k, label] of TABS) {
    const b = el('button', 'nd-tab', label);
    b.type = 'button';
    b.dataset.k = k;
    b.addEventListener('click', () => { tab = k; store('tab', k); picked = -1; drawCards(); });
    tabs.append(b);
  }
  const x = el('button', 'nd-close', '×');
  x.type = 'button';
  x.title = 'Close';
  x.addEventListener('click', close);
  top.append(brandPart(NAME, urlOf('logo.svg')), x);

  // The cards.
  const cards = el('div', 'nd-cards');
  const drawCards = () => {
    for (const b of tabs.children) b.classList.toggle('active', b.dataset.k === tab);
    const list = presetsOf(tab);
    cards.replaceChildren(...list.map((p, i) => {
      const c = el('button', `nd-card${i === picked ? ' active' : ''}`);
      c.type = 'button';
      const pic = el('span', 'nd-pic');
      pic.innerHTML = shape(p);
      c.append(pic, el('span', 'nd-card-name', p.name), el('span', 'nd-card-size', sizeText(p)));
      if (tab === 'saved') {
        const del = el('span', 'nd-del', '×');
        del.title = 'Delete Preset';
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          store('saved', saved().filter((_, j) => j !== i));
          if (picked === i) picked = -1;
          else if (picked > i) picked--;
          drawCards();
        });
        c.append(del);
      }
      c.addEventListener('click', () => { picked = i; cur = cleanPreset(p); drawCards(); drawDetails(); });
      c.addEventListener('dblclick', () => { cur = cleanPreset(p); create(); });
      return c;
    }));
    if (!list.length) cards.append(el('p', 'nd-none', tab === 'saved' ? 'No saved presets.' : 'Nothing recent yet.'));
  };

  // Preset Details.
  const side = el('form', 'nd-details');
  side.addEventListener('submit', (e) => e.preventDefault());
  side.innerHTML = `
    <h3>Preset Details</h3>
    <div class="nd-row"><input class="nd-name" name="name" type="text" placeholder="Untitled" spellcheck="false"><button type="button" class="nd-icon" data-k="save" title="Save Preset">${ICONS.save}</button></div>
    <div class="nd-pair">
      <label>Width<input name="w" type="number" min="0" step="any"></label>
      <label>Units<select name="unit">${Object.entries(UNITS).map(([k, [n]]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
    </div>
    <div class="nd-pair">
      <label>Height<input name="h" type="number" min="0" step="any"></label>
      <div class="nd-orient"><span>Orientation</span><div><button type="button" class="nd-icon" data-k="portrait" title="Portrait">${ICONS.portrait}</button><button type="button" class="nd-icon" data-k="landscape" title="Landscape">${ICONS.landscape}</button></div></div>
      <label>Artboards<input name="boards" type="number" min="1" max="100" step="1"></label>
    </div>
    <div class="nd-label">Bleed</div>
    <div class="nd-bleed">
      <label>Top<input name="b0" type="number" min="0" step="any"></label>
      <label>Bottom<input name="b1" type="number" min="0" step="any"></label>
      <label>Left<input name="b2" type="number" min="0" step="any"></label>
      <label>Right<input name="b3" type="number" min="0" step="any"></label>
      <button type="button" class="nd-icon nd-link" data-k="link"></button>
    </div>
    <label class="nd-wide">Medium<select name="medium"><option value="artboards">Artboards</option><option value="print-pages">Print Pages</option></select></label>
    <details class="nd-advanced"><summary>Advanced Options</summary>
      <label class="nd-wide">Color Mode<select name="colour"><option value="rgb">RGB Color</option><option value="cmyk">CMYK Color</option></select></label>
    </details>
    <div class="nd-buttons"><button type="button" class="nd-create" data-k="create">Create</button></div>`;
  const f = side.elements, $ = (k) => side.querySelector(`[data-k="${k}"]`);
  f.medium.options[1].disabled = !hasPages();

  const drawDetails = () => {
    const u = cur.unit;
    f.unit.value = u;
    f.w.value = round(cur.w, u);
    f.h.value = round(cur.h, u);
    f.boards.value = cur.boards;
    cur.bleed.forEach((v, i) => { f[`b${i}`].value = round(v, u); });
    $('portrait').classList.toggle('active', cur.h >= cur.w);
    $('landscape').classList.toggle('active', cur.w > cur.h);
    const link = $('link');
    link.innerHTML = cur.linked ? ICONS.link : ICONS.unlink;
    link.classList.toggle('active', cur.linked);
    link.title = cur.linked ? 'Bleed sides kept the same' : 'Make all bleed sides the same';
    f.medium.value = cur.medium === 'print-pages' && hasPages() ? 'print-pages' : 'artboards';
    f.colour.value = cur.colour;
  };
  // A detail changed by hand: the details are no longer the card's.
  const edited = () => {
    if (picked >= 0) { picked = -1; cur.name = 'Custom'; drawCards(); }
  };
  const length = (input, max, fallback) => {
    const n = Number(input.value);
    return Number.isFinite(n) && input.value !== '' ? Math.min(max, Math.max(0, n * UNITS[cur.unit][1])) : fallback;
  };
  side.addEventListener('input', (e) => {
    const t = e.target;
    if (t.name === 'w') { cur.w = Math.max(1, length(t, MAX, cur.w)); edited(); } else if (t.name === 'h') { cur.h = Math.max(1, length(t, MAX, cur.h)); edited(); } else if (t.name === 'boards') cur.boards = Math.round(clamp(t.value, 1, 100, cur.boards));
    else if (/^b\d$/.test(t.name)) {
      const v = length(t, 500, 0);
      if (cur.linked) {
        cur.bleed = [v, v, v, v];
        for (let i = 0; i < 4; i++) if (f[`b${i}`] !== t) f[`b${i}`].value = t.value;
      } else cur.bleed[Number(t.name[1])] = v;
    } else if (t.name === 'unit') { cur.unit = t.value; drawDetails(); } else if (t.name === 'medium') cur.medium = t.value;
    else if (t.name === 'colour') cur.colour = t.value;
  });
  // Leaving a field shows what was taken.
  side.addEventListener('change', (e) => { if (e.target.tagName === 'INPUT' && e.target.name !== 'name') drawDetails(); });
  const orient = (portrait) => {
    if ((cur.h >= cur.w) === portrait) return;
    [cur.w, cur.h] = [cur.h, cur.w];
    edited();
    drawDetails();
  };
  $('portrait').addEventListener('click', () => orient(true));
  $('landscape').addEventListener('click', () => orient(false));
  $('link').addEventListener('click', () => {
    cur.linked = !cur.linked;
    if (cur.linked) cur.bleed = [0, 1, 2, 3].map(() => cur.bleed[0]);
    drawDetails();
  });
  $('save').addEventListener('click', async () => {
    const v = await ask('Save Preset', [{ key: 'name', label: 'Name', text: true, value: f.name.value.trim() || `${sizeText(cur)}` }], ['OK']);
    const name = String(v?.name ?? '').trim();
    if (!name || !open) return;
    store('saved', [...saved(), cleanPreset({ ...cur, name, kind: cur.kind || 'art' })]);
    tab = 'saved';
    store('tab', tab);
    picked = saved().length - 1;
    drawCards();
  });
  $('create').addEventListener('click', () => create());

  function create() {
    const name = f.name.value.trim().replace(/[\u0000-\u001f]/g, '').slice(0, 200);
    const p = { ...cur };
    close();
    make(p, name, first);
  }

  const main = el('div', 'nd-main');
  main.append(cards, side);
  const fresh = el('section', 'nd-new'), page = el('div', 'nd-page');
  fresh.append(el('h2', '', 'New Document'), tabs, main);
  dlg.dataset.dropOpens = '';
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });   // Esc
  dlg.addEventListener('close', () => { dlg.remove(); if (open?.dlg === dlg) open = null; });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !['BUTTON', 'SELECT', 'SUMMARY'].includes(e.target.tagName)) { e.preventDefault(); create(); }
  });
  document.body.append(dlg);
  open = { dlg, first, name: ed.docName };
  page.append(projects(dlg), fresh);
  dlg.append(top, page);
  drawCards();
  drawDetails();
  dlg.showModal();
  if (first) dlg.focus(); else f.name.focus();
}

export function activate(api) {
  api.css('newdoc.css');
  urlOf = api.url;
  // The core's File > New, which makes a blank document at once.
  const blank = commands.get('file.new')?.run || (() => make(PRESETS.web[0]));
  api.commands.add('file.new-blank', () => blank(), { label: 'New &Blank Document', menu: 'File', after: 'file.new', accelerator: 'CmdOrCtrl+Alt+N' });
  api.commands.add('file.new', () => openDialog(), { label: '&New…', dialog: true });
  api.commands.add('file.projects', () => openDialog(), { label: 'Projects…', menu: 'File', after: 'file.new-blank', dialog: true });
  api.onDispose(whenNoneOpen(() => openDialog(true)));
  // Something came to be open after all: a file double-clicked, or an agent drew.
  api.onChange(() => { if (open?.first && (ed.dirty || ed.docName !== open.name)) close(); });
  keep('new-document', {
    save: () => (open ? { first: open.first } : null),
    restore: (was) => { const again = () => (busy() ? setTimeout(again, 200) : openDialog(!!was?.first)); if (was) again(); },
  });
  api.onDispose(close);
}

// For agents and tests: makes a document from a preset without the dialog.
export { make as makeDocument, PRESETS };
