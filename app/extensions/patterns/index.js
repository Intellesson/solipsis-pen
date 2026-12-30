// Pattern swatches, as Illustrator's: Object > Pattern > Make turns the
// selection into a swatch (the tile is the art's bounds plus the spacing,
// Pattern Options: name, tile type, size, spacing), Edit Pattern reopens the
// options of the selected object's pattern (or the pattern swatch last
// clicked; a double-click on one does the same), and Transform Pattern Tiles
// says whether tiles move with their objects.
//
// The patterns are doc.ext.patterns ({ id, name, kind, w, h, hex, art },
// pattern-core.js), replaced, never changed in place; their art is the app's
// plain objects, cleaned by the document's own cleaner. They show in the
// Swatches panel after the colours (api.swatches), and clicking one
// fills the selected paths with it: obj.ext.pattern = { id, m, hex }, m
// placing the pattern's space in the document, and obj.fill = hex, a colour
// nothing else uses, so the document opens without the extension and a fill
// set any other way simply wins (a fill no longer the pattern's hex is drawn
// as itself). Drawing is an SVG <pattern> (render.object), so the canvas and
// every export match; m moves with the object (api.render.transform).
// .ai gets each patterned object expanded: a group named after it holding
// the tiles clipped by its outline, then its stroke; past MAX_PARTS tiled
// objects it stays its fallback colour and saving says so.

import { ed, changed, checkpoint, selectedObjects, flash, flushChanges } from '/js/editor.js';
import { isArt, parseDocument, FORMAT, VERSION, uid } from '/js/doc.js';
import { bounds, unionBounds, transformNow, translate, applyMatrix, multiply } from '/js/geometry.js';
import { artMarkup, objectMarkup } from '/js/markup.js';
import { colorsIn } from '/js/ink.js';
import { applyStyle } from '/js/type.js';
import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { KINDS, cellOf, tilesOver, regionIn, mainColor, freeHex, cleanPattern, cleanFill } from './pattern-core.js';

const MAX_PARTS = 20000;
const PREF = `${ID}.patterns.transform`;
const transformTiles = () => localStorage.getItem(PREF) !== '0';

// ---------- the document's patterns ----------

const patternsOf = (doc = ed.doc) => doc.ext?.patterns || [];
const patternById = (id, doc = ed.doc) => patternsOf(doc).find((p) => p.id === id) || null;
function setPatterns(list) {
  const ext = { ...ed.doc.ext, patterns: list.length ? list : undefined };
  if (!list.length) delete ext.patterns;
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}

// Tile art through the document's own cleaner: plain shapes only.
const strip = ({ groups, clip, mask, text, image, trace, mesh, ext, ...o }) => o;
function cleanArt(list) {
  const objects = list.filter((o) => o && typeof o === 'object' && !o.image).map(strip);
  if (!objects.length) return [];
  const doc = parseDocument(JSON.stringify({ format: FORMAT, version: VERSION, artboards: [{ width: 1, height: 1 }], layers: [{ objects }] }));
  return doc.layers[0].objects.map(strip).filter((o) => o.nodes.length > 1 && o.nodes.length <= 20000);
}
function cleanPatterns(raw) {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set(), out = [];
  for (const p of raw.slice(0, 500)) {
    const c = cleanPattern(p, cleanArt);
    if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
  }
  return out.length ? out : undefined;
}

// The art's box, and the same with strokes (what may spill into the next tile).
const boxes = new WeakMap();
function boxesOf(pat) {
  let b = boxes.get(pat);
  if (!b) {
    const art = unionBounds(pat.art.map(bounds));
    const drawn = unionBounds(pat.art.map((o) => {
      const r = bounds(o), s = o.stroke !== 'none' ? (o.strokeWidth || 0) : 0;
      return r && { x: r.x - s, y: r.y - s, w: r.w + 2 * s, h: r.h + 2 * s };
    }));
    b = { art, drawn };
    boxes.set(pat, b);
  }
  return b;
}

// ---------- drawing ----------

const num = (v) => String(Math.round(v * 1e5) / 1e5);
const cells = new WeakMap();
// The inside of a <pattern> for pat: its cell and the art at each offset.
function cellMarkup(pat) {
  let c = cells.get(pat);
  if (!c) {
    const { cw, ch, offsets } = cellOf(pat.kind, pat.w, pat.h, boxesOf(pat).drawn);
    const art = artMarkup(pat.art);
    c = { cw, ch, body: offsets.map(([x, y]) => (x || y ? `<g transform="translate(${num(x)} ${num(y)})">${art}</g>` : art)).join('') };
    cells.set(pat, c);
  }
  return c;
}
const patternDef = (pat, m, id) => {
  const c = cellMarkup(pat);
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="0" y="0" width="${num(c.cw)}" height="${num(c.ch)}" patternTransform="matrix(${m.map(num).join(' ')})">${c.body}</pattern>`;
};

// What obj's pattern fill is, while it is still the fill.
function fillOf(obj) {
  const pf = obj.ext?.pattern;
  if (!pf || obj.fill !== pf.hex || obj.text || obj.image || obj.mesh) return null;
  const pat = patternById(pf.id);
  return pat ? { pf, pat } : null;
}

function draw(obj, { d, extra, shared }) {
  const f = fillOf(obj);
  if (!f) return null;
  const id = `pat-${obj.id}`;
  const { ext, ...plain } = obj;
  return `<defs>${patternDef(f.pat, f.pf.m, id)}</defs>${objectMarkup({ ...plain, fill: `url(#${id})` }, d, extra, shared)}`;
}

// The tiles inside obj as plain objects, in document space, or null past MAX_PARTS.
function tiles(obj, f) {
  const b = bounds(obj), region = b && regionIn(f.pf.m, b);
  if (!region) return [];
  const offs = tilesOver(f.pat.kind, f.pat.w, f.pat.h, boxesOf(f.pat).drawn, region, Math.floor(MAX_PARTS / f.pat.art.length));
  if (!offs) return null;
  const out = [];
  for (const [x, y] of offs) {
    const to = applyMatrix(multiply(f.pf.m, [1, 0, 0, 1, x, y]));
    for (const a of f.pat.art) {
      const o = structuredClone(a);
      transformNow(o, to);
      o.id = uid();
      if (o.stroke !== 'none') o.strokeWidth *= Math.sqrt(Math.abs(f.pf.m[0] * f.pf.m[3] - f.pf.m[1] * f.pf.m[2]));
      out.push(o);
    }
  }
  return out;
}

// For .ai (and Expand Appearance): the tiles, the outline clipping them, then the stroke.
function art(obj) {
  const f = fillOf(obj);
  if (!f) return null;
  const parts = tiles(obj, f);
  if (!parts) return null;
  const { ext, ...plain } = obj;
  const clip = { ...plain, id: uid(), name: 'Clipping Path', clip: true, fill: 'none', stroke: 'none' };
  const line = obj.stroke !== 'none' && obj.strokeWidth > 0 ? [{ ...plain, id: uid(), fill: 'none' }] : [];
  return [...parts, clip, ...line];
}
const lost = (target) => {
  const f = target?.ext?.pattern && fillOf(target);
  return f && !tiles(target, f) ? ['Pattern fills with too many tiles (saved as their fallback colour)'] : null;
};

// ---------- swatches ----------

const thumbs = new WeakMap();
function thumbOf(pat) {
  let t = thumbs.get(pat);
  if (!t) {
    const c = cellMarkup(pat), s = Math.max(c.cw, c.ch);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(s)} ${num(s)}"><defs>${patternDef(pat, [1, 0, 0, 1, 0, 0], 't')}</defs><rect width="100%" height="100%" fill="#fff"/><rect width="100%" height="100%" fill="url(#t)"/></svg>`;
    t = `#fff url("data:image/svg+xml,${encodeURIComponent(svg)}") center / cover`;
    thumbs.set(pat, t);
  }
  return t;
}

let lastId = null;   // the pattern swatch last clicked
const targets = () => selectedObjects().filter((o) => isArt(o) && !o.text && !o.image && !o.mesh && o.nodes.length > 1);
const selectedPattern = () => {
  for (const o of selectedObjects()) { const f = fillOf(o); if (f) return f.pat; }
  return null;
};

function applyPattern(i) {
  const pat = patternsOf()[i];
  if (!pat) return;
  lastId = pat.id;
  if (ed.well !== 'fill') { flash('Pattern swatches go on fills.'); return; }
  const list = targets();
  if (!list.length) { changed('style'); return; }
  checkpoint();
  for (const o of list) {
    const b = bounds(o);
    applyStyle(o, { fill: pat.hex });
    o.ext = { ...o.ext, pattern: { id: pat.id, m: [1, 0, 0, 1, b.x, b.y], hex: pat.hex } };
  }
  changed('style');
}

// ---------- Make and Edit Pattern ----------

async function options(title, pat, artBox, preview) {
  const sp = (k) => Math.round((k === 'w' ? pat.w - artBox.w : pat.h - artBox.h) * 1000) / 1000;
  const start = { w: pat.w, h: pat.h };
  const fields = [
    { key: 'name', label: 'Name', value: pat.name, text: true },
    { key: 'kind', label: 'Tile Type', value: pat.kind, options: KINDS },
    { key: 'w', label: 'Width (pt)', value: Math.round(pat.w * 1000) / 1000, min: 0.1, max: 16000 },
    { key: 'h', label: 'Height (pt)', value: Math.round(pat.h * 1000) / 1000, min: 0.1, max: 16000 },
    { key: 'hs', label: 'H Spacing (pt)', value: sp('w'), min: -16000, max: 16000 },
    { key: 'vs', label: 'V Spacing (pt)', value: sp('h'), min: -16000, max: 16000 },
  ];
  // A changed width or height wins; otherwise the spacing sets the tile.
  const shaped = (v) => {
    const w = Math.max(0.1, Math.abs(v.w - start.w) > 1e-9 ? v.w : artBox.w + v.hs);
    const h = Math.max(0.1, Math.abs(v.h - start.h) > 1e-9 ? v.h : artBox.h + v.vs);
    return resized({ ...pat, name: String(v.name || pat.name).trim() || pat.name, kind: v.kind }, w, h);
  };
  const v = await ask(title, fields, ['OK'], '', preview && ((v) => preview(shaped(v))));
  return v && shaped(v);
}

// pat with a tile of w by h, its art kept in the middle.
function resized(pat, w, h) {
  const dx = (w - pat.w) / 2, dy = (h - pat.h) / 2;
  if (!dx && !dy) return { ...pat, w, h };
  const art = pat.art.map((a) => { const o = structuredClone(a); transformNow(o, translate(dx, dy)); return o; });
  return { ...pat, w, h, art };
}

async function make() {
  const src = selectedObjects().filter((o) => isArt(o) && o.visible !== false && !o.image && o.nodes.length > 1);
  if (!src.length) { flash('Select artwork to make a pattern from.'); return false; }
  const box = unionBounds(src.map(bounds));
  if (!box || box.w <= 0 && box.h <= 0) { flash('Select artwork to make a pattern from.'); return false; }
  const w = Math.max(0.1, box.w), h = Math.max(0.1, box.h);
  const moved = src.map((s) => { const o = structuredClone(s); transformNow(o, translate(-box.x - box.w / 2 + w / 2, -box.y - box.h / 2 + h / 2)); return o; });
  const artList = cleanArt(moved);
  if (!artList.length) { flash('Patterns are made from paths and type.'); return false; }
  const used = colorsIn(ed.doc);
  for (const p of patternsOf()) used.add(p.hex.slice(1));
  const hex = freeHex(mainColor(artList), (k) => used.has(k) || !!ed.doc.inks?.[k]);
  const base = { id: uid(), name: `New Pattern Swatch ${patternsOf().length + 1}`, kind: 'grid', w, h, hex, art: artList };
  const pat = await options('Pattern Options', base, { w, h });
  if (!pat) return false;
  checkpoint();
  setPatterns([...patternsOf(), pat]);
  lastId = pat.id;
  changed();
  flash(`${pat.name} was added to the Swatches panel.`);
  return true;
}

async function edit(id = selectedPattern()?.id || lastId) {
  const old = id && patternById(id);
  if (!old) { flash('Select an object filled with a pattern, or click a pattern swatch, to edit it.'); return false; }
  const before = ed.doc.ext;
  const put = (p) => setPatterns(patternsOf().map((q) => (q.id === old.id ? p : q)));
  const pat = await options('Pattern Options', old, boxesOf(old).art, (p) => { put(p); changed(); });
  ed.doc.ext = before;
  if (!before) delete ed.doc.ext;
  if (pat) { checkpoint(); put(pat); }
  changed();
  return !!pat;
}

export function activate(api) {
  api.doc.extend('patterns', cleanPatterns);
  api.doc.extend('pattern', cleanFill);
  api.render.object('pattern', draw, { art });
  api.render.wrap('pattern', { lost });
  api.render.transform('pattern', (v, m) => (transformTiles() && Array.isArray(v?.m) ? { ...v, m: multiply(m, v.m) } : v));
  api.swatches.add('patterns', {
    items: () => {
      const sel = selectedPattern();
      return patternsOf().map((p) => ({ name: p.name, thumb: thumbOf(p), picked: sel ? sel.id === p.id : false }));
    },
    apply: applyPattern,
    edit: (i) => { const p = patternsOf()[i]; if (p) edit(p.id); },
  });

  const MENU = '&Object/Pa&ttern';
  api.commands.add('pattern.make', () => make(), { label: '&Make', menu: MENU, dialog: true });
  api.commands.add('pattern.edit', () => edit(), { label: '&Edit Pattern', menu: MENU, dialog: true });
  api.commands.add('pattern.transform-tiles', () => {
    localStorage.setItem(PREF, transformTiles() ? '0' : '1');
    changed();
    flushChanges();
  }, { label: '&Transform Pattern Tiles', menu: MENU, separator: true, checked: transformTiles });
}
