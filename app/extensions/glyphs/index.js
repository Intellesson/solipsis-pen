// Illustrator's Glyphs panel (Window > Type > Glyphs, Shift+Alt+F11): the
// characters of a font in a grid. The font is the selected type's (the letter
// at the Type tool's caret) or the Character panel's, until one is picked at
// the foot of the panel; a new selection goes back to following it. Show
// narrows the grid to one Unicode block. Only the rows in view are drawn,
// since a font may have tens of thousands of glyphs.
//
// Double-clicking a glyph puts its character in at the Type tool's caret
// (typeText(), which gives it the style of the letters around it), or at the
// end of each selected type object (respell(), the last letter's style), one
// undo step. Glyphs with no Unicode character (alternates reached only
// through OpenType features) aren't listed: type holds characters, not glyphs.
// The glyphs last inserted are along the top, kept in localStorage.

import { ed, changed, checkpoint, selectedObjects, flash } from '/js/editor.js';
import { typeStyle, relayout } from '/js/type.js';
import { styleAt, respell } from '/js/runs.js';
import { typeText } from '/js/tools/type.js';
import { getFont, fontFamilies, fontStyles } from '/js/fonts.js';
import { fontMenu } from '/js/font-menu.js';
import { ID } from '/js/brand.js';
import { part, esc } from '/js/fields.js';

const CELL = 34;        // a cell's size in px at the default interface size
const EXTRA = 2;        // rows drawn past each edge of the view
const RECENT = `${ID}.glyphs-recent`, MOST_RECENT = 7;
const PLAIN = /^(Regular|Normal|Roman|Book)$/;

const BLOCKS = [
  [0x0000, 0x007F, 'Basic Latin'], [0x0080, 0x00FF, 'Latin-1 Supplement'], [0x0100, 0x017F, 'Latin Extended-A'],
  [0x0180, 0x024F, 'Latin Extended-B'], [0x0250, 0x02AF, 'IPA Extensions'], [0x02B0, 0x02FF, 'Spacing Modifier Letters'],
  [0x0300, 0x036F, 'Combining Diacritical Marks'], [0x0370, 0x03FF, 'Greek and Coptic'], [0x0400, 0x04FF, 'Cyrillic'],
  [0x0500, 0x052F, 'Cyrillic Supplement'], [0x0530, 0x058F, 'Armenian'], [0x0590, 0x05FF, 'Hebrew'], [0x0600, 0x06FF, 'Arabic'],
  [0x0900, 0x097F, 'Devanagari'], [0x0E00, 0x0E7F, 'Thai'], [0x10A0, 0x10FF, 'Georgian'],
  [0x1E00, 0x1EFF, 'Latin Extended Additional'], [0x1F00, 0x1FFF, 'Greek Extended'], [0x2000, 0x206F, 'General Punctuation'],
  [0x2070, 0x209F, 'Superscripts and Subscripts'], [0x20A0, 0x20CF, 'Currency Symbols'], [0x20D0, 0x20FF, 'Combining Marks for Symbols'],
  [0x2100, 0x214F, 'Letterlike Symbols'], [0x2150, 0x218F, 'Number Forms'], [0x2190, 0x21FF, 'Arrows'],
  [0x2200, 0x22FF, 'Mathematical Operators'], [0x2300, 0x23FF, 'Miscellaneous Technical'], [0x2400, 0x243F, 'Control Pictures'],
  [0x2460, 0x24FF, 'Enclosed Alphanumerics'], [0x2500, 0x257F, 'Box Drawing'], [0x2580, 0x259F, 'Block Elements'],
  [0x25A0, 0x25FF, 'Geometric Shapes'], [0x2600, 0x26FF, 'Miscellaneous Symbols'], [0x2700, 0x27BF, 'Dingbats'],
  [0x27C0, 0x27EF, 'Miscellaneous Mathematical Symbols-A'], [0x2900, 0x297F, 'Supplemental Arrows-B'],
  [0x2B00, 0x2BFF, 'Miscellaneous Symbols and Arrows'], [0x2C60, 0x2C7F, 'Latin Extended-C'], [0x2E00, 0x2E7F, 'Supplemental Punctuation'],
  [0x3000, 0x303F, 'CJK Symbols and Punctuation'], [0x3040, 0x309F, 'Hiragana'], [0x30A0, 0x30FF, 'Katakana'],
  [0x4E00, 0x9FFF, 'CJK Unified Ideographs'], [0xA720, 0xA7FF, 'Latin Extended-D'], [0xAC00, 0xD7AF, 'Hangul Syllables'],
  [0xE000, 0xF8FF, 'Private Use Area'], [0xFB00, 0xFB4F, 'Alphabetic Presentation Forms'], [0xFE00, 0xFE0F, 'Variation Selectors'],
  [0xFE20, 0xFE2F, 'Combining Half Marks'], [0xFF00, 0xFFEF, 'Halfwidth and Fullwidth Forms'], [0xFFF0, 0xFFFF, 'Specials'],
  [0x1D400, 0x1D7FF, 'Mathematical Alphanumeric Symbols'], [0x1F300, 0x1F5FF, 'Miscellaneous Symbols and Pictographs'],
  [0x1F600, 0x1F64F, 'Emoticons'], [0x1F900, 0x1F9FF, 'Supplemental Symbols and Pictographs'],
];
const blockOf = (cp) => BLOCKS.find(([a, b]) => cp >= a && cp <= b)?.[2] || 'Other';

// Characters type can't hold as ordinary letters: controls, and the page
// number markers (type.js).
const usable = (cp) => cp > 0x20 && !(cp >= 0x7F && cp <= 0x9F) && cp !== 0xFFFC && cp !== 0xFFFB && !(cp >= 0xD800 && cp <= 0xDFFF);

// ---------- the font shown ----------

let own = null;   // { family, style } picked in the panel, or null: follow the selection

function followed() {
  const obj = selectedObjects().find((o) => o.text);
  if (!obj) return { family: typeStyle.family, style: typeStyle.style };
  const range = ed.ui.typing?.id === obj.id ? ed.ui.typing : null;
  const c = styleAt(obj, range ? Math.max(0, range.from - (range.from === range.to ? 1 : 0)) : 0);
  return { family: c.family, style: c.style };
}
const shownFont = () => own || followed();

// A font's characters, in order: [code point, glyph index].
const mapped = new WeakMap();
function charsOf(font) {
  if (!mapped.has(font)) {
    const map = font.tables.cmap?.glyphIndexMap || {};
    mapped.set(font, Object.keys(map).map(Number).filter((cp) => usable(cp) && map[cp] > 0).sort((a, b) => a - b).map((cp) => [cp, map[cp]]));
  }
  return mapped.get(font);
}

// A glyph as SVG, fitted to a square of side 100.
const drawn = new WeakMap();
function glyphSVG(font, index) {
  let cache = drawn.get(font);
  if (!cache) drawn.set(font, cache = new Map());
  if (!cache.has(index)) {
    let d = '';
    try {
      const g = font.glyphs.get(index), em = font.ascender - font.descender || font.unitsPerEm;
      const size = (100 * font.unitsPerEm) / em, wide = ((g.advanceWidth || 0) / font.unitsPerEm) * size;
      d = g.getPath((100 - wide) / 2, (100 * font.ascender) / em, size, {}, font).toPathData(1);
    } catch { d = ''; }
    cache.set(index, `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${d}"/></svg>`);
  }
  return cache.get(index);
}

// ---------- recently used ----------

function recent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT) || '[]');
    return Array.isArray(v) ? v.filter((cp) => Number.isInteger(cp) && usable(cp)).slice(0, MOST_RECENT) : [];
  } catch { return []; }
}
function remember(cp) {
  localStorage.setItem(RECENT, JSON.stringify([cp, ...recent().filter((x) => x !== cp)].slice(0, MOST_RECENT)));
}

// ---------- inserting ----------

async function insert(cp) {
  const ch = String.fromCodePoint(cp);
  remember(cp);
  render();
  if (typeText(ch)) return;
  const objs = selectedObjects().filter((o) => o.text);
  if (!objs.length) { flash('Select type, or click in it with the Type tool.'); return; }
  checkpoint();
  for (const o of objs) {
    const content = o.text.content + ch;
    respell(o, content, content.length);
  }
  changed();
  await Promise.all(objs.map((o) => relayout(o, true)));
}

// ---------- the panel ----------

const mounts = [];

function mount(root) {
  root.classList.add('glyphs-panel');
  root.innerHTML = `<label class="gl-show">Show<select data-k="show" aria-label="Show"><option value="">Entire Font</option></select></label>
    <div class="gl-recent" data-k="recent" aria-label="Recently used glyphs"></div>
    <div class="gl-scroll" data-k="scroll"><div class="gl-sizer" data-k="sizer"></div></div>
    <div class="gl-foot">
      <input type="text" data-k="family" spellcheck="false" aria-label="Font family" title="Font family">
      <select data-k="style" aria-label="Font style" title="Font style"></select>
    </div>`;
  const m = { root, font: null, key: '', list: [], block: '', picked: -1, seq: 0, drawnKey: '' };
  mounts.push(m);
  const scroll = part(root, 'scroll');
  scroll.addEventListener('scroll', () => drawGrid(m));
  const cellOf = (e) => e.target.closest('[data-cp]');
  root.addEventListener('click', (e) => {
    const c = cellOf(e);
    if (!c) return;
    m.picked = Number(c.dataset.cp);
    for (const x of root.querySelectorAll('.gl-cell.picked')) x.classList.remove('picked');
    for (const x of root.querySelectorAll(`[data-cp="${m.picked}"]`)) x.classList.add('picked');
  });
  root.addEventListener('dblclick', (e) => { const c = cellOf(e); if (c) insert(Number(c.dataset.cp)); });
  part(root, 'show').addEventListener('change', (e) => { m.block = e.target.value; scroll.scrollTop = 0; fill(m); });
  const family = part(root, 'family');
  family.addEventListener('focus', () => { family.placeholder = family.value; family.value = ''; });
  family.addEventListener('blur', () => { if (!family.value) family.value = family.placeholder; });
  family.addEventListener('change', async () => {
    const name = (await fontFamilies()).find((f) => f.toLowerCase() === family.value.trim().toLowerCase());
    if (!name) { family.blur(); draw(m); return; }
    const styles = await fontStyles(name), was = shownFont().style;
    own = { family: name, style: styles.includes(was) ? was : styles.find((s) => PLAIN.test(s)) || styles[0] };
    render();
  });
  fontMenu(family);
  part(root, 'style').addEventListener('change', (e) => { own = { ...shownFont(), style: e.target.value }; render(); });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => drawGrid(m, true)).observe(scroll);
  draw(m);
}

// Brings the panel to the font shown now.
async function draw(m) {
  const seq = ++m.seq, { family, style } = shownFont(), key = `${family}|${style}`;
  const fam = part(m.root, 'family');
  if (document.activeElement !== fam) fam.value = family;
  fillStyles(part(m.root, 'style'), family, style);
  drawRecent(m);
  if (key === m.key) return;
  const font = await getFont(family, style).catch(() => null);
  if (seq !== m.seq || !m.root.isConnected) return;
  m.key = key;
  m.font = font;
  // The blocks this font has characters in.
  const show = part(m.root, 'show');
  const blocks = font ? [...new Set(charsOf(font).map(([cp]) => blockOf(cp)))] : [];
  if (!blocks.includes(m.block)) m.block = '';
  show.replaceChildren(new Option('Entire Font', ''), ...blocks.map((b) => new Option(b, b, false, b === m.block)));
  show.value = m.block;
  part(m.root, 'scroll').scrollTop = 0;
  fill(m);
  drawRecent(m);
}

async function fillStyles(el, family, style) {
  const key = `${family}|${style}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const styles = await fontStyles(family).catch(() => []);
  if (el.dataset.key !== key) return;
  if (!styles.includes(style)) styles.unshift(style);
  el.replaceChildren(...styles.map((s) => new Option(s, s, false, s === style)));
}

function fill(m) {
  m.list = m.font ? charsOf(m.font).filter(([cp]) => !m.block || blockOf(cp) === m.block) : [];
  drawGrid(m, true);
}

const cell = (font, cp, index, picked, style = '') => `<div class="gl-cell${cp === picked ? ' picked' : ''}" data-cp="${cp}" title="U+${cp.toString(16).toUpperCase().padStart(4, '0')}"${style}>${glyphSVG(font, index)}</div>`;

// The rows in view, and a few past them.
function drawGrid(m, force = false) {
  const scroll = part(m.root, 'scroll'), sizer = part(m.root, 'sizer');
  if (!m.font) {
    sizer.style.height = '';
    sizer.innerHTML = `<div class="gl-empty">${esc(shownFont().family)}?</div>`;
    m.drawnKey = '';
    return;
  }
  const width = scroll.clientWidth;
  if (!width) return;
  const size = CELL * (parseFloat(getComputedStyle(document.documentElement).fontSize) / 12 || 1);
  const cols = Math.max(1, Math.floor(width / size)), rows = Math.ceil(m.list.length / cols);
  sizer.style.height = `${rows * size}px`;
  const first = Math.max(0, Math.floor(scroll.scrollTop / size) - EXTRA);
  const last = Math.min(rows, Math.ceil((scroll.scrollTop + scroll.clientHeight) / size) + EXTRA);
  const key = `${m.key}|${m.block}|${cols}|${first}|${last}|${size}`;
  if (!force && key === m.drawnKey) return;
  m.drawnKey = key;
  let html = '';
  for (let i = first * cols; i < Math.min(m.list.length, last * cols); i++) {
    const [cp, index] = m.list[i];
    html += cell(m.font, cp, index, m.picked, ` style="left:${(i % cols) * size}px;top:${Math.floor(i / cols) * size}px;width:${size}px;height:${size}px"`);
  }
  sizer.innerHTML = html;
}

function drawRecent(m) {
  const el = part(m.root, 'recent'), font = m.font;
  const map = font?.tables.cmap?.glyphIndexMap || {};
  const size = CELL * 0.8;
  el.innerHTML = font ? recent().filter((cp) => map[cp] > 0).map((cp) => cell(font, cp, map[cp], m.picked, ` style="width:${size}px;height:${size}px"`)).join('') : '';
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const ICON = '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18M3 12h18"/><path d="M5.5 10l2-5 2 5M6.2 8.5h2.6"/>';

export function activate(api) {
  api.css('glyphs.css');
  api.onChange((kinds) => {
    if (kinds.has('selection')) own = null;
    if (kinds.has('selection') || kinds.has('doc') || kinds.has('style')) render();
  });
  api.panels.add({ id: 'glyphs', name: 'Glyphs', label: '&Glyphs', window: 'Type', key: 'Shift+Alt+F11', icon: ICON, group: 'character', mount, render });
}
