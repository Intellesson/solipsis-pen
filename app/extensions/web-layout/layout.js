// Web Layout: the artboards are one page at different screen sizes. A board
// has a width and grows downwards with what is drawn on it. doc.ext['web-layout']
// is { sizes: { <board id>: { x, w, h, screen, alone } } }: how tall the screen is,
// whether it is isolated (what is done there stays there, and the other way round),
// and how the board was when it was last put right, so a board that was moved
// (its artwork with it), widened or given another height is told apart.
//
// `was` in it is what each artboard measured before it became a page, { w, h,
// screen }, which release() gives back.
//
// arrange() runs after each change (the mode's hook) and works from the
// document alone, so undo is unharmed: boards in a row, narrowest first; a
// board whose width changed has its artwork refitted; heights follow.

import { ed, changed, checkpoint, select, flash, setDocument, confirmDiscard, selectedUnits } from '/js/editor.js';
import { newBoard, activeBoard, cloneObjects, groupLooks } from '/js/doc.js';
import { bounds, translate, transformNow, unionBounds } from '/js/geometry.js';
import { units, homeOf, forget } from '/js/boards.js';
import { restyleGroup } from '/js/structure.js';
import { relayoutNow, resizeFrame, frameHeight, prepareText, layoutOf } from '/js/type.js';
import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { fit } from '/js/view.js';
import { nest, refit } from './fit.js';
import { resizeBox } from './shape.js';
import { elementsOf, webOf, keyOf } from './read.js';
import { sync, settled, ensureKeys, setWeb } from './sync.js';

export const KEY = 'web-layout';
export const GAP = 120;
// What Add Size offers until the user changes the list (presets()).
export const SIZES = [['Phone', 390, 844], ['Tablet', 768, 1024], ['Laptop', 1280, 800], ['Desktop', 1440, 900], ['Large Desktop', 1920, 1080]];

// The sizes following each other (follow.js): begin() before the boards are put
// right, settle() after, saying whether it changed any artwork, and drag()
// while something is being dragged.
export const live = { begin: null, settle: null, drag: null };
// Every size in view, or only the one worked on (simultaneous-view turns it on).
export const view = { all: false };
export const boardsShown = (doc = ed.doc) => (view.all ? doc.artboards : [activeBoard(doc)]);
// The band of the canvas a lone size has: as far as halfway to its neighbours.
export function band(doc = ed.doc) {
  if (view.all) return null;
  const b = activeBoard(doc), i = doc.artboards.indexOf(b), x = i ? b.x - GAP / 2 : -2e7;
  return { x, width: (i < doc.artboards.length - 1 ? b.x + b.width + GAP / 2 : 2e7) - x };
}
export const shows = (box) => { const k = band(); return !k || (box.x + box.w / 2 >= k.x && box.x + box.w / 2 <= k.x + k.width); };

export const isWeb = (doc = ed.doc) => !!doc?.ext?.[KEY];
const sizesOf = (doc) => doc.ext?.[KEY]?.sizes || {};
export const screenOf = (board, doc = ed.doc) => sizesOf(doc)[board.id]?.screen ?? board.height;
export const isolated = (board, doc = ed.doc) => !!sizesOf(doc)[board.id]?.alone;
const keep = (doc, sizes) => { doc.ext = { ...doc.ext, [KEY]: { ...doc.ext?.[KEY], sizes } }; };

export function clean(v) {
  if (!v || typeof v !== 'object') return undefined;
  const sizes = {}, n = (x, lo, hi) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : null);
  for (const [id, s] of Object.entries(v.sizes || {}).slice(0, 100)) {
    const x = n(s?.x, -1e6, 1e6), w = n(s?.w, 1, 16383), h = n(s?.h, 1, 1e6), screen = n(s?.screen, 1, 16383);
    if (x !== null && w && h && screen) sizes[id] = { x, w, h, screen, ...(s.alone === true && { alone: true }) };
  }
  const was = {};
  for (const [id, s] of Object.entries(v.was || {}).slice(0, 100)) {
    const w = n(s?.w, 1, 16383), h = n(s?.h, 1, 16383), screen = n(s?.screen, 1, 16383);
    if (sizes[id] && w && h && screen) was[id] = { w, h, screen };
  }
  return { sizes, ...(Object.keys(was).length && { was }) };
}
const AS = /^(box|header|menu|section|footer|heading|paragraph|text|link|button|picture|field|page)$/;
export function cleanWeb(v) {
  if (!v || typeof v !== 'object') return undefined;
  const out = {};
  if (typeof v.k === 'string' && /^[\w-]{1,40}$/.test(v.k)) out.k = v.k;
  if (AS.test(v.as)) out.as = v.as;
  if (/^(left|center|right|stretch)$/.test(v.pin)) out.pin = v.pin;
  if (v.fixed === true) out.fixed = true;
  if (v.own === true) out.own = true;
  return Object.keys(out).length ? out : undefined;
}

// ---------- whose artwork is whose ----------

// Board id -> its units, by column: what lies below a board is on it too, so
// the board can grow to hold it. at: where each board was, { x, w }.
function columns(doc, at) {
  const by = new Map(doc.artboards.map((b) => [b.id, []]));
  for (const u of units(doc)) {
    if (!u.b) continue;
    const mid = u.b.x + u.b.w / 2;
    let home = doc.artboards.find((b) => { const p = at(b); return mid >= p.x - GAP / 2 && mid <= p.x + p.w + GAP / 2 && u.b.y + u.b.h > p.y - 1; });
    home ||= homeOf(u.b, doc.artboards.map((b) => { const p = at(b); return { id: b.id, x: p.x, y: p.y, width: p.w, height: b.height }; }));
    if (home) by.get(home.id).push(u);
  }
  return by;
}
export const unitsOn = (board, doc = ed.doc) => columns(doc, (b) => ({ x: b.x, y: b.y, w: b.width })).get(board.id) || [];
export const boardOf = (o, doc = ed.doc) => doc.artboards.find((b) => unitsOn(b, doc).some((u) => u.objs.includes(o))) || null;

export const isPage = (u) => u.objs.length === 1 && webOf(u.objs[0])?.as === 'page';

export function arrange() {
  const doc = ed.doc;
  if (!isWeb(doc)) return;
  live.begin?.();
  const old = sizesOf(doc), at = new Map();
  for (const b of doc.artboards) {
    const s = old[b.id];
    // Its size changed: its artwork stayed. Else, if it moved, the artwork came along.
    const sized = s && (Math.abs(s.w - b.width) > 0.01 || Math.abs(s.h - b.height) > 0.01);
    at.set(b.id, sized ? { x: s.x, y: 0, w: s.w } : { x: b.x, y: b.y, w: b.width });
  }
  const by = columns(doc, (b) => at.get(b.id)), sizes = {}, on = new Map();
  const order = doc.artboards.map((b, i) => [b, i]).sort(([a, i], [b, k]) => a.width - b.width || i - k).map(([b]) => b);
  if (order.some((b, i) => b !== doc.artboards[i])) doc.artboards = order;
  let x = 0;
  for (const b of doc.artboards) {
    const s = old[b.id], from = at.get(b.id), list = by.get(b.id), dx = x - from.x, dy = -from.y;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) for (const u of list) for (const o of u.objs) transformNow(o, translate(dx, dy));
    b.x = x;
    b.y = 0;
    // A height typed or dragged is the screen's.
    const screen = s ? (Math.abs(s.h - b.height) > 0.01 ? Math.min(16383, b.height) : s.screen) : b.height;
    for (const u of list) { u.b = unionBounds(u.objs.map(bounds).filter(Boolean)); for (const o of u.objs) on.set(o.id, b.id); }
    if (s && Math.abs(s.w - b.width) > 0.01) { reflow(list, b, s.w, [drawnFor.get(b.id) ?? s.screen, screen]); drawnFor.delete(b.id); settled(list.flatMap((u) => u.objs), b.id); }
    b.height = heightFor(list, b, screen);
    backdrop(list, b);
    sizes[b.id] = { x, w: b.width, h: b.height, screen, ...(s?.alone && { alone: true }) };
    x += b.width + GAP;
  }
  if (JSON.stringify(sizes) !== JSON.stringify(old)) keep(doc, sizes);
  sync(on, new Set(doc.artboards.filter((b) => sizes[b.id].alone).map((b) => b.id)));
  forget();
  if (live.settle?.()) grow();
}

// The boards as tall as what is on them now.
export function grow(doc = ed.doc) {
  forget();
  const sizes = { ...sizesOf(doc) };
  let any = false;
  for (const b of doc.artboards) {
    const list = unitsOn(b, doc), h = heightFor(list, b, screenOf(b, doc));
    if (Math.abs(h - b.height) < 0.01) continue;
    any = true;
    b.height = h;
    backdrop(list, b);
    sizes[b.id] = { ...sizes[b.id], h };
  }
  if (any) keep(doc, sizes);
}
export const heightFor = (list, b, screen) => Math.max(screen, Math.ceil(Math.max(0, ...list.filter((u) => !isPage(u) && u.layer.visible && u.objs.some((o) => o.visible)).map((u) => bottomOf(u) - b.y)) - 0.05));
export const backdrop = (list, b) => { for (const u of list.filter(isPage)) { const [o] = u.objs, k = bounds(o); if (k) shape(o, k, { x: b.x, y: 0, w: b.width, h: b.height }); } };

// How far down a unit goes: type by its box, artwork in a clipping path no
// further than the path.
function bottomOf(u) {
  const list = u.objs.some((o) => o.clip) ? u.objs.filter((o) => o.clip) : u.objs;
  return Math.max(...list.filter((o) => o.visible).map((o) => { const b = bounds(o); return b ? b.y + b.h : -Infinity; }));
}

// ---------- refitting ----------

// How tall the screen was where a copied size's artwork was drawn, until
// arrange() refits it.
const drawnFor = new Map();

// A path in box from put into box to; a box's corners stay as round.
function shape(o, from, to, s = null) {
  if (Math.abs(from.x - to.x) + Math.abs(from.y - to.y) + Math.abs(from.w - to.w) + Math.abs(from.h - to.h) < 0.01) return;
  const nodes = o.nodes, kx = from.w ? to.w / from.w : 1, ky = from.h ? to.h / from.h : 1;
  transformNow(o, (x, y) => [to.x + (x - from.x) * kx, to.y + (y - from.y) * ky]);
  if (s && Array.isArray(s.r) && !s.line) o.nodes = resizeBox(nodes, s, to);
}

const resized = (t, k) => ({
  ...t, size: Math.round(t.size * k * 100) / 100, ...(t.leading && { leading: Math.round(t.leading * k * 100) / 100 }),
  ...(t.runs && { runs: t.runs.map((r) => (r.size ? { ...r, size: Math.round(r.size * k * 100) / 100 } : r)) }),
});
// How much room type takes set w wide at a size, set as it would be.
// Kept by what decides it, since following a drag asks the same at each frame.
const measured = new Map();
function measure(el, w, size) {
  const { content, runs, m, w: _, h, ...rest } = el.objs[0].text;
  if (el.objs[0].text.area) return measureNow(el, w, size);
  const key = JSON.stringify([content, runs, rest, h, m.slice(0, 4), el.type.frame, el.w, el.h, el.size, w, size]);
  let got = measured.get(key);
  if (!got) {
    if (measured.size > 3000) measured.clear();
    measured.set(key, got = measureNow(el, w, size));
  }
  return { ...got };
}
function measureNow(el, w, size) {
  const [o] = el.objs, k = size / el.size, line = el.w * k;
  if (!el.type.frame && line <= w + 0.01) return { w: line, h: el.h * k };
  const m = o.text.m[0], copy = { ...o, text: { ...resized(o.text, k), w: w / m, ...(el.type.frame ? {} : { m: [...o.text.m.slice(0, 4), 0, 0] }) } };
  delete copy.text.h;
  if (o.text.area) return { w, h: el.h };
  relayoutNow(copy, true);
  if (!layoutOf(copy)) return { w, h: el.h * k };
  const high = frameHeight(copy) * o.text.m[3];
  return { w, h: el.type.frame && o.text.h ? Math.max(o.text.h * o.text.m[3], high) : high };
}

function setType(el, board) {
  const [o] = el.objs, { to } = el, k = to.size / el.size, x = board.x + to.x, y = board.y + to.y, m = o.text.m;
  if (o.text.area) {
    o.text = resized(o.text, k);
    const f = { x: board.x + el.x, y: board.y + el.y }, sx = el.w ? to.w / el.w : 1;
    resizeFrame(o, o.text, el.h, (px, py) => [x + (px - f.x) * sx, y + (py - f.y)], true);
    return;
  }
  // Only moved: its letters stay as they are set.
  if (k === 1 && Math.abs(to.w - el.w) < 0.01) { transformNow(o, translate(x - board.x - el.x, y - board.y - el.y)); return; }
  if (el.type.frame) o.text = { ...resized(o.text, k), w: to.w / m[0], ...(o.text.h && { h: to.h / m[3] }), m: [...m.slice(0, 4), x, y] };
  else if (to.w >= el.w * k - 0.01) {
    // Still one line from its point.
    const dx = m[4] - board.x - el.x, dy = m[5] - board.y - el.y;
    o.text = { ...resized(o.text, k), m: [...m.slice(0, 4), x + dx * k, y + dy * k] };
  } else o.text = { ...resized(o.text, k), w: to.w / m[0], m: [...m.slice(0, 4), x, y] };
  relayoutNow(o, true);
}

// Puts elements where their to says.
export function apply(els, board) {
  for (const el of els) {
    const { to } = el;
    if (to && el.kind === 'text') setType(el, board);
    else if (to && el.kind === 'box') {
      const [o] = el.objs, s = el.shape;
      if (el.rule) { const off = [s.x - board.x - el.x, s.y - board.y - el.y]; const flat = s.w > s.h; shape(o, s, { x: board.x + to.x + off[0], y: board.y + to.y + off[1], w: flat ? Math.max(0, to.w - (el.w - s.w)) : 0, h: flat ? 0 : Math.max(0, to.h - (el.h - s.h)) }); }
      else shape(o, s, { x: board.x + to.x, y: board.y + to.y, w: to.w, h: to.h }, s);
    } else if (to && el.kind === 'picture') {
      const kx = el.w ? to.w / el.w : 1, ky = el.h ? to.h / el.h : kx;
      for (const o of el.objs) {
        const w = o.strokeWidth;
        transformNow(o, (px, py) => [board.x + to.x + (px - board.x - el.x) * kx, board.y + to.y + (py - board.y - el.y) * ky]);
        if (!o.image && w > 0 && Math.abs(kx - 1) > 1e-3) o.strokeWidth = Math.round(w * kx * 100) / 100;
      }
    }
    apply(el.children || el.items || [], board);
  }
}

// Elements with what is in a wrapper as its children, and the page's own
// background left out. floats: objects just put where they are (fit.js nest()).
export function tree(list, board, floats = null) {
  const els = elementsOf(list.filter((u) => !isPage(u)), board).map(function open(el) { if (el.items) { el.children = nest(el.items.map(open), true); el.leaf = true; } if (floats && el.objs.some((o) => floats.has(o))) el.float = true; return el; });
  return nest(els, true);
}

// Refits what is on a board, laid out for another width, to its own.
function reflow(list, board, from, screens) {
  apply(fitted(tree(list, board), from, board.width, screens), board);
}
// Elements given to: where they go on a page of another width.
export function fitted(roots, from, to, screens) {
  for (const el of roots) el.fixed = !!el.web?.fixed;
  refit(roots, from, to, measure, screens);
  return roots;
}

// ---------- sizes ----------

export const sizeName = (board) => board.name;
// The user's own list of sizes, [[name, width, height]].
const LIST = `${ID}.web-sizes`;
const row = (s) => { const m = /^\s*(.*?)[\s,:]*(\d{2,5})\s*[×x*, ]\s*(\d{2,5})\s*$/i.exec(s || ''); return m && Number(m[2]) >= 100 && Number(m[2]) <= 16000 ? [m[1].slice(0, 60) || nameFor(Number(m[2])), Number(m[2]), Number(m[3])] : null; };
const words = ([n, w, h]) => `${n} ${w} × ${h}`;
export function presets() {
  try { const l = JSON.parse(localStorage.getItem(LIST)).map(row).filter(Boolean); if (l.length) return l; } catch { /* as they come */ }
  return SIZES;
}
export async function editPresets() {
  const list = presets(), v = await ask('Sizes', [...list.map(words), '', '', ''].map((s, i) => ({ key: `s${i}`, label: `${i + 1}`, value: s, text: true })));
  if (!v) return;
  const next = Object.values(v).map(row).filter(Boolean).sort((a, b) => a[1] - b[1]);
  if (next.length) localStorage.setItem(LIST, JSON.stringify(next.map(words))); else localStorage.removeItem(LIST);
}
export const nameFor = (w) => presets().find(([, n]) => n === w)?.[0] || (w < 600 ? 'Phone' : w < 1100 ? 'Tablet' : 'Desktop');

// A copy of a board at another width: everything on it, linked, refitted by
// arrange(). Call checkpoint() first.
export function copySize(from, { name, width, screen }) {
  const doc = ed.doc, b = { ...newBoard(from.width, from.height, name, Math.max(...doc.artboards.map((k) => k.x + k.width)) + GAP, 0) };
  const list = unitsOn(from), fn = translate(b.x - from.x, b.y - from.y);
  for (const layer of doc.layers) {
    const objs = list.filter((u) => u.layer === layer).flatMap((u) => u.objs);
    if (!objs.length) continue;
    ensureKeys(objs);
    const copies = cloneObjects(objs);
    for (const c of copies) transformNow(c, fn);
    layer.objects.push(...copies);
  }
  doc.artboards.push(b);
  keep(doc, { ...sizesOf(doc), [b.id]: { x: b.x, w: from.width, h: from.height, screen } });
  drawnFor.set(b.id, screenOf(from));
  b.width = width;
  return b;
}

export const show = (board) => {
  // One size at a time: what was selected is selected there.
  if (!view.all && ed.selection.size && board.id !== ed.doc.activeArtboard) {
    const twins = new Set(twinsOf(picked().flatMap((p) => p.objs)));
    select(unitsOn(board).flatMap((u) => u.objs).filter((o) => twins.has(o)).map((o) => o.id));
  }
  ed.doc.activeArtboard = board.id;
  fit({ x: board.x, y: board.y, width: board.width, height: Math.min(board.height, screenOf(board)) });
  changed('selection');
};

// given: [name, width, height] without asking.
export async function addSize(given = null) {
  const doc = ed.doc;
  if (!isWeb(doc)) return;
  let from = activeBoard(doc), size = given;
  if (!size) {
    const v = await ask('Add Size', [
      { key: 'width', label: 'Width', value: Math.round(from.width), min: 100, max: 16000 },
      { key: 'screen', label: 'Height', value: Math.round(screenOf(from)), min: 100, max: 16000 },
      { key: 'name', label: 'Name', value: '', text: true },
      { key: 'from', label: 'Copy from', value: from.id, options: doc.artboards.map((b) => [b.id, `${b.name}  ${b.width}`]) },
    ]);
    if (!v) return;
    from = doc.artboards.find((b) => b.id === v.from) || from;
    const width = Math.round(v.width);
    size = [v.name.trim().slice(0, 60) || nameFor(width), width, Math.round(v.screen)];
  }
  if (doc.artboards.some((b) => b.width === size[1])) { flash(`There is already a size ${size[1]} wide.`); return; }
  await makeSizes(from, [size]);
}
// Another width for a size: its artwork is refitted (arrange()).
export async function setWidth(board, width) {
  const w = Math.max(100, Math.min(16000, Math.round(width)));
  if (!(w > 0) || w === board.width) return;
  if (ed.doc.artboards.some((b) => b !== board && b.width === w)) { flash(`There is already a size ${w} wide.`); return; }
  await prepareText(unitsOn(board).flatMap((u) => u.objs));
  checkpoint();
  // A name that went by the old width goes by the new one.
  if (board.name === nameFor(board.width)) board.name = nameFor(w);
  board.width = w;
  changed();
}
export function isolate(board = activeBoard(ed.doc)) {
  checkpoint();
  const { alone, ...s } = sizesOf(ed.doc)[board.id] || { x: board.x, w: board.width, h: board.height, screen: board.height };
  keep(ed.doc, { ...sizesOf(ed.doc), [board.id]: alone ? s : { ...s, alone: true } });
  changed();
}
// Adds sizes copied from a board, as one step, and shows the last.
export async function makeSizes(from, list, { step = true } = {}) {
  await prepareText(unitsOn(from).flatMap((u) => u.objs));
  if (step) checkpoint();
  let b = from;
  for (const [name, width, screen] of list) { b = copySize(from, { name, width, screen }); arrange(); }
  select([]);
  changed();
  show(b);
}

export function deleteSize(board = activeBoard(ed.doc)) {
  const doc = ed.doc;
  if (doc.artboards.length < 2) return;
  checkpoint();
  const gone = new Set(unitsOn(board).flatMap((u) => u.objs.map((o) => o.id)));
  for (const l of doc.layers) l.objects = l.objects.filter((o) => !gone.has(o.id));
  const i = doc.artboards.indexOf(board);
  doc.artboards = doc.artboards.filter((b) => b !== board);
  const { [board.id]: _, ...rest } = sizesOf(doc);
  keep(doc, rest);
  doc.activeArtboard = doc.artboards[Math.min(i, doc.artboards.length - 1)].id;
  select([]);
  changed();
}

export function setSize(board, { name, screen }) {
  checkpoint();
  if (name) board.name = name.slice(0, 100);
  if (screen) keep(ed.doc, { ...sizesOf(ed.doc), [board.id]: { ...sizesOf(ed.doc)[board.id], screen: Math.max(1, Math.min(16383, Math.round(screen))) } });
  changed();
}

// ---------- into it and out ----------

async function untitledCopy(name) {
  if (!ed.filePath) return true;
  const base = ed.filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  if (!(await confirmDiscard(`The changes not yet saved to "${base}" will be in the untitled copy, not in the file. Go on?`))) return false;
  setDocument(structuredClone(ed.doc), null, name(base));
  ed.savedVersion = -1;
  return true;
}

// given: { sizes: [[name, width, screen]] } and don't ask.
export async function convert(given) {
  if (isWeb()) { flash('This is already a web layout.'); return; }
  const now = activeBoard(ed.doc), one = ed.doc.artboards.length === 1, copying = !!ed.filePath;
  const offered = one ? presets().filter(([, w]) => w !== Math.round(now.width)) : [];
  let sizes = given?.sizes;
  if (!sizes) {
    const v = await ask('Convert to Web Layout', offered.map(([n, w, h]) => ({ key: `s${w}`, label: `${n}  ${w} × ${h}`, value: n === 'Phone' && now.width > 600, check: true })).concat(one ? [{ key: 'own', label: 'Other widths', value: '', text: true }] : []), ['OK'],
      copying ? 'The original file is left as it is; this makes an untitled copy.' : '');
    if (!v) return;
    sizes = offered.filter(([, w]) => v[`s${w}`]);
    // Any numbers typed: 360, 1024.
    for (const n of String(v.own || '').match(/\d+/g) || []) { const w = Number(n); if (w >= 100 && w <= 16000 && w !== Math.round(now.width) && !sizes.some((s) => s[1] === w)) sizes.push([nameFor(w), w, w < 600 ? 844 : 900]); }
  }
  if (!(await untitledCopy((base) => `${base} (Web)`))) return;
  checkpoint();
  const doc = ed.doc, was = Object.fromEntries(doc.artboards.map((b) => [b.id, { w: b.width, h: b.height }]));
  for (const b of doc.artboards) {
    b.width = Math.round(b.width);
    if (/^Artboard \d+$/.test(b.name)) b.name = nameFor(b.width);
  }
  // A long artboard is a long page: its screen is that of its size.
  const known = {};
  let x = Math.min(...doc.artboards.map((b) => b.x));
  forget();
  for (const b of doc.artboards) known[b.id] = { x: b.x, w: b.width, h: b.height, screen: Math.min(b.height, presets().find(([, w]) => w === b.width)?.[2] ?? (b.width < 600 ? 844 : 900)) };
  // Side by side first, each with what is on it, so that columns hold.
  const home = new Map(doc.artboards.map((b) => [b.id, []]));
  for (const u of units(doc)) { const h = u.b && homeOf(u.b, doc.artboards); if (h) home.get(h.id).push(u); }
  for (const b of doc.artboards) {
    for (const u of home.get(b.id)) for (const o of u.objs) transformNow(o, translate(x - b.x, -b.y));
    b.x = x; b.y = 0;
    known[b.id].x = x;
    x += b.width + GAP;
  }
  for (const b of doc.artboards) was[b.id].screen = known[b.id].screen;
  doc.ext = { ...doc.ext, [KEY]: { ...doc.ext?.[KEY], was } };
  keep(doc, known);
  forget();
  arrange();
  const from = activeBoard(doc);
  if (sizes.length) await makeSizes(from, sizes, { step: false });
  select([]);
  changed();
  show(from);
}

export async function release() {
  if (!isWeb()) return;
  if (!(await untitledCopy((base) => (/ \(Web\)$/.test(base) ? base.replace(/ \(Web\)$/, '') : `${base} (Artboards)`)))) return;
  checkpoint();
  const { [KEY]: web, ...rest } = ed.doc.ext;
  // The artboards measure what they did, but for a size the user changed here.
  for (const b of ed.doc.artboards) {
    const w = web.was?.[b.id], list = w && unitsOn(b);
    if (!w) continue;
    if (b.width === Math.round(w.w)) b.width = w.w;
    if (screenOf(b) === w.screen) b.height = w.h;
    backdrop(list, b);
  }
  forget();
  if (Object.keys(rest).length) ed.doc.ext = rest; else delete ed.doc.ext;
  changed();
}

// ---------- the selection ----------

// What is selected, groups whole: [{ group?, objs, web }].
export function picked() {
  const { groups, objs } = selectedUnits(), all = ed.doc.layers.flatMap((l) => l.objects);
  return [
    ...groups.map((g) => ({ group: g, objs: all.filter((o) => o.groups?.includes(g)), web: groupLooks.get(g)?.ext?.web || {} })),
    ...objs.map((o) => ({ objs: [o], web: webOf(o) || {} })),
  ];
}
const keysOf = (objs) => new Set(objs.map((o) => webOf(o)?.k).filter(Boolean));
// The same things at the other sizes.
export function twinsOf(objs) {
  const keys = keysOf(objs), mine = new Set(objs);
  return keys.size ? ed.doc.layers.flatMap((l) => l.objects).filter((o) => !mine.has(o) && keys.has(webOf(o)?.k)) : [];
}

// Sets what the selection is on the page. Linked ones follow (sync.js).
export function setPicked(patch) {
  const list = picked();
  if (!list.length) return;
  checkpoint();
  for (const p of list) {
    if (!p.group) { setWeb(p.objs[0], patch); continue; }
    const look = groupLooks.get(p.group) || {}, web = cleanWeb({ ...p.web, ...patch }), { web: _, ...rest } = look.ext || {};
    restyleGroup(p.group, { ext: web ? { ...rest, web } : Object.keys(rest).length ? rest : undefined });
  }
  changed();
}

// Puts the selection (or all of its board) on the sizes that haven't got it,
// linked and refitted, below what it is below here.
export async function copyToSizes() {
  const doc = ed.doc, from = (ed.selection.size && boardOf(doc.layers.flatMap((l) => l.objects).find((o) => ed.selection.has(o.id)))) || activeBoard(doc);
  const here = unitsOn(from), list = here.filter((u) => !ed.selection.size || u.objs.some((o) => ed.selection.has(o.id)));
  if (!list.length || doc.artboards.length < 2) return;
  await prepareText(list.flatMap((u) => u.objs));
  checkpoint();
  ensureKeys(list.flatMap((u) => u.objs));
  let made = 0;
  for (const b of doc.artboards) if (b !== from) made += bring(from, b, list, here);
  changed();
  flash(made ? 'Copied to every size.' : 'It is at every size already.');
}
// Copies units of a board onto another that hasn't got them. to: where each
// element goes there, by key, when that is known. Gives how many objects.
export function bring(from, b, list, here = unitsOn(from), to = null) {
  let made = 0;
  const there = unitsOn(b), has = keysOf(there.flatMap((u) => u.objs));
  const todo = list.filter((u) => !u.objs.some((o) => has.has(webOf(o).k)));
  if (!todo.length) return 0;
  const pairs = todo.map((u) => ({ u, layer: u.layer, objs: cloneObjects(u.objs) }));
  for (const p of pairs) for (const o of p.objs) transformNow(o, translate(b.x - from.x, b.y - from.y));
  const news = pairs.map((p) => ({ layer: p.layer, objs: p.objs }));
  if (to) {
    const roots = tree(news, b);
    (function walk(els) { for (const el of els) { el.to = to.get(keyOf(el)); walk(el.children || []); } })(roots);
    apply(roots, b);
  } else reflow(news, b, from.width, [screenOf(from), screenOf(b)]);
  // Down the page: as far under the nearest linked thing above it as here.
  const now = unionBounds(pairs.flatMap((p) => p.objs).map(bounds).filter(Boolean)), was = unionBounds(todo.map((u) => u.b));
  const twinOf = (u) => there.find((t) => t.objs.some((o) => webOf(o)?.k && u.objs.some((k) => webOf(k)?.k === webOf(o).k)));
  const above = here.filter((u) => !todo.includes(u) && u.b.y + u.b.h <= was.y + 1).sort((a, c) => c.b.y + c.b.h - a.b.y - a.b.h)
    .map((u) => ({ u, twin: twinOf(u) })).find((p) => p.twin);
  // In something that is there too: at the same place in it.
  const holds = (u) => u.b.x <= was.x + 1 && u.b.y <= was.y + 1 && u.b.x + u.b.w >= was.x + was.w - 1 && u.b.y + u.b.h >= was.y + was.h - 1;
  const home = here.filter((u) => !todo.includes(u) && holds(u) && twinOf(u)).sort((a, c) => a.b.w * a.b.h - c.b.w * c.b.h)[0], in_ = home && twinOf(home);
  const x = in_ ? Math.max(in_.b.x, Math.min(in_.b.x + in_.b.w - now.w, in_.b.x + ((was.x + was.w / 2 - home.b.x) / home.b.w) * in_.b.w - now.w / 2, in_.b.x + was.x - home.b.x)) : now.x;
  const y = in_ ? in_.b.y + was.y - home.b.y : above ? above.twin.b.y + above.twin.b.h + (was.y - above.u.b.y - above.u.b.h) : was.y - from.y + b.y;
  for (const p of pairs) {
    if (!to) for (const o of p.objs) transformNow(o, translate(x - now.x, y - now.y));
    // Over what it is over here.
    const objs = p.layer.objects, i = objs.indexOf(p.u.objs[0]), under = keysOf(objs.slice(0, i).filter((o) => here.some((u) => u.objs.includes(o))));
    const last = objs.findLastIndex((o) => under.has(webOf(o)?.k) && there.some((t) => t.objs.includes(o)));
    const first = objs.findIndex((o) => there.some((t) => t.objs.includes(o)));
    const after = last >= 0 ? there.find((t) => t.objs.includes(objs[last])).objs : null;
    p.layer.objects.splice(after ? objs.indexOf(after[after.length - 1]) + 1 : first >= 0 ? first : objs.length, 0, ...p.objs);
    made += p.objs.length;
    there.push({ layer: p.layer, objs: p.objs, b: unionBounds(p.objs.map(bounds).filter(Boolean)) });
  }
  return made;
}
export const canCopy = () => isWeb() && ed.doc.artboards.length > 1 && ed.selection.size > 0
  && picked().some((p) => new Set(p.objs.map((o) => webOf(o)?.k)).has(undefined) || twinsOf(p.objs).length < p.objs.filter((o) => webOf(o)?.k).length * (ed.doc.artboards.length - 1));

// Links things drawn at two or more sizes apart: one of each size selected.
function linkable() {
  if (!isWeb() || ed.selection.size < 2) return null;
  const sets = ed.doc.artboards.map((b) => unitsOn(b).flatMap((u) => u.objs).filter((o) => ed.selection.has(o.id))).filter((s) => s.length);
  if (sets.length < 2 || sets.some((s) => s.length !== sets[0].length)) return null;
  const kind = (o) => (o.text ? 't' : o.image ? 'i' : 'p');
  if (!sets[0].every((o, i) => sets.every((s) => kind(s[i]) === kind(o)))) return null;
  return sets[0].every((o, i) => webOf(o)?.k && sets.every((s) => webOf(s[i])?.k === webOf(o).k)) ? null : sets;
}
export const canLink = () => !!linkable();
export function link() {
  const sets = linkable();
  if (!sets) return;
  checkpoint();
  sets[0].forEach((o, i) => { ensureKeys([o]); for (const s of sets.slice(1)) setWeb(s[i], { k: webOf(o).k }); });
  changed();
}

export const canSelectTwins = () => isWeb() && picked().some((p) => twinsOf(p.objs).length);
export function selectTwins() {
  const objs = picked().flatMap((p) => p.objs);
  select([...objs, ...twinsOf(objs)].map((o) => o.id));
}

