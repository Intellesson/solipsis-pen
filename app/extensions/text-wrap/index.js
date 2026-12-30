// Illustrator's Object > Text Wrap: Make, Release and Text Wrap Options…
// (Offset, Invert Wrap). An object with obj.ext.wrap = { offset, invert }
// pushes the lines of area type, and of boxed type (text.w), out of its
// outline when it is above the type in stacking order, as in Illustrator;
// inverted, the lines keep inside it instead.
//
// type.js asks the core registry textObstacles what is in a text's way each
// time it sets area or boxed type (obstacles.js does the sums): here, each
// wrap object above it whose box comes near the type's, as its outline (a
// picture's or type's box) in the text's own space. After each change of the
// document, type whose obstacles are not what they were when it was last set
// is set again, so moving, reshaping or restacking a wrap object moves the
// lines. The outlines are what is stored, so exports and the app without this
// extension show the type as wrapped.

import { ed, checkpoint, changed, selectedObjects, flash } from '/js/editor.js';
import { eachObject } from '/js/doc.js';
import { applyMatrix, invert, bounds, subpaths, flatten } from '/js/geometry.js';
import { relayoutNow } from '/js/type.js';
import { textObstacles } from '/js/registry.js';
import { ask } from '/js/dialog.js';

const MENU = 'Object/Te&xt Wrap';
const DEFAULT = { offset: 6, invert: false };
let last = { ...DEFAULT };

const cleanWrap = (v) => (v && typeof v === 'object'
  ? { offset: Number.isFinite(+v.offset) ? Math.max(-1000, Math.min(1000, +v.offset)) : 6, invert: !!v.invert }
  : undefined);

const wraps = (o) => !!o?.ext?.wrap;
const isWrapped = (o) => !!(o?.text && !o.text.path && !o.text.vertical && (o.text.area || o.text.w > 0));

// The object's outline on the canvas, as polygons: a path's own, else its box.
function polysOf(o) {
  if (o.text || o.image || !o.nodes?.length) {
    const b = boundsOf(o);
    return b ? [[[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]] : [];
  }
  return subpaths(o).map((s) => flatten({ nodes: s.nodes, closed: true }, 8).map((p) => [p.x, p.y])).filter((p) => p.length > 2);
}

// Outlines and bounds are kept per object and worked out again only when its
// nodes change: drags give it a new array, the Curvature tool and Average put
// new node objects into the same one, so both are compared.
const kept = new WeakMap();   // object -> { nodes, refs, subs, closed, boxy, polys?, box?, bounds? }
function keptOf(o) {
  const boxy = !!(o.text || o.image);
  let k = kept.get(o);
  if (!k || k.nodes !== o.nodes || k.subs !== o.subs || k.closed !== o.closed || k.boxy !== boxy || !sameNodes(k.refs, o.nodes)) {
    k = { nodes: o.nodes, refs: o.nodes ? [...o.nodes] : [], subs: o.subs, closed: o.closed, boxy };
    kept.set(o, k);
  }
  return k;
}
function sameNodes(refs, nodes) {
  const n = nodes?.length ?? 0;
  if (refs.length !== n) return false;
  for (let i = 0; i < n; i++) if (refs[i] !== nodes[i]) return false;
  return true;
}
function boundsOf(o) {
  const k = keptOf(o);
  if (!('bounds' in k)) k.bounds = o.nodes?.length ? bounds(o) : null;
  return k.bounds;
}
function outlineOf(o) {
  const k = keptOf(o);
  if (!k.polys) { k.polys = polysOf(o); k.box = box(k.polys.flat()); }
  return k;
}

// The type's frame in its own space: a shape's box, or a box type's width by
// as tall as it is now and two lines more.
function frameOf(o, toText) {
  const t = o.text;
  if (t.area) {
    const pts = t.area.flatMap((s) => s.nodes.map((n) => [n.x, n.y]));
    return box(pts);
  }
  if (t.h > 0) return { x0: 0, x1: t.w, y0: 0, y1: t.h };
  const b = boundsOf(o);
  const pts = b ? [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => toText(x, y)) : [];
  const h = Math.max(0, ...pts.map(([, y]) => y)) + (t.size || 12) * 2.5;
  return { x0: 0, x1: t.w, y0: 0, y1: h };
}
function box(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}
const misses = (b, f, reach) => b.x1 + reach < f.x0 || b.x0 - reach > f.x1 || b.y1 + reach < f.y0 || b.y0 - reach > f.y1;

let anyWraps = false;

// What the wrap objects above obj (in stacking order) put in its lines' way.
function obstaclesFrom(obj, above) {
  if (!above.length) return [];
  const m = obj.text.m || [1, 0, 0, 1, 0, 0], inv = invert(m);
  if (!inv) return [];
  const toText = applyMatrix(inv), scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  let frame = null;
  const out = [];
  for (const o of above) {
    const { polys: shape, box: c } = outlineOf(o);
    if (!shape.length) continue;
    const offset = (o.ext.wrap.offset || 0) / scale, reach = Math.max(0, offset), inverted = !!o.ext.wrap.invert;
    if (!inverted) {
      frame ??= frameOf(obj, toText);
      // Its box's corners first: the outline lies inside what they span in
      // the text's space, so one that misses the frame is far off.
      const near = box([[c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1]].map(([x, y]) => toText(x, y)));
      if (misses(near, frame, reach + 1e-6)) continue;
    }
    const polys = shape.map((p) => p.map(([x, y]) => toText(x, y)));
    if (!inverted && misses(box(polys.flat()), frame, reach)) continue;
    out.push({ polys, offset, invert: inverted });
  }
  return out;
}

// The obstacles refresh() just worked out for one type, which it then sets.
let fresh = null;   // { obj, text, nodes, out }

// What is in the way of obj's lines (textObstacles in registry.js).
function obstacles(obj) {
  if (!anyWraps || !isWrapped(obj)) return [];
  if (fresh?.obj === obj && fresh.text === obj.text && fresh.nodes === obj.nodes) return fresh.out;
  const above = [];
  let seen = false;
  for (const [o, layer] of eachObject(ed.doc)) {
    if (o.id === obj.id) { seen = true; continue; }
    if (seen && wraps(o) && o.visible && layer.visible) above.push(o);
  }
  return obstaclesFrom(obj, above);
}

// ---------- keeping the type set ----------

const sigs = new Map();   // type id -> its obstacles when it was last set, as JSON

// One pass over the document finds the wrap objects and the type; only type
// below a wrap object is looked at further.
function refresh() {
  anyWraps = false;
  const found = [], types = [];   // { o, i }: i its place in stacking order
  let i = 0;
  for (const [o, layer] of eachObject(ed.doc)) {
    if (wraps(o)) {
      anyWraps = true;
      if (o.visible && layer.visible) found.push({ o, i });
    }
    if (isWrapped(o)) types.push({ o, i });
    i++;
  }
  if (!anyWraps && !sigs.size) return;
  let any = false, j = 0;
  const live = new Set();
  for (const { o, i: at } of types) {
    live.add(o.id);
    while (j < found.length && found[j].i <= at) j++;
    let sig = '[]';
    if (j < found.length) {
      fresh = { obj: o, text: o.text, nodes: o.nodes, out: obstaclesFrom(o, found.slice(j).map((w) => w.o)) };
      sig = JSON.stringify(fresh.out);
    }
    try {
      if ((sigs.get(o.id) ?? '[]') === sig) continue;
      if (sig === '[]') sigs.delete(o.id); else sigs.set(o.id, sig);
      relayoutNow(o, true);
      any = true;
    } finally { fresh = null; }
  }
  for (const id of [...sigs.keys()]) if (!live.has(id)) sigs.delete(id);
  if (any) changed();
}

// ---------- the commands ----------

function setWrap(objs, wrap) {
  checkpoint();
  for (const o of objs) {
    const ext = { ...o.ext, wrap };
    if (!wrap) delete ext.wrap;
    if (Object.keys(ext).length) o.ext = ext; else delete o.ext;
  }
  changed();
}

function make() {
  const objs = selectedObjects();
  if (!objs.length) { flash('Select the objects for the type to wrap around.'); return; }
  setWrap(objs, { ...last });
}

function release() {
  const objs = selectedObjects().filter(wraps);
  if (objs.length) setWrap(objs, null);
}

async function options() {
  const objs = selectedObjects();
  if (!objs.length) { flash('Select the objects for the type to wrap around.'); return; }
  const now = objs.find(wraps)?.ext.wrap || last;
  const v = await ask('Text Wrap Options', [
    { key: 'offset', label: 'Offset (pt)', value: now.offset, min: -1000, max: 1000, step: 1 },
    { key: 'invert', label: 'Invert Wrap', value: now.invert, check: true },
  ], ['OK']);
  if (!v) return;
  last = cleanWrap(v);
  setWrap(objs, { ...last });
}

export function activate(api) {
  api.doc.extend('wrap', cleanWrap);
  textObstacles.add('text-wrap', obstacles, api.id || 'text-wrap');
  api.onDispose(() => {
    textObstacles.remove('text-wrap', api.id || 'text-wrap');
    // Type set around wraps goes back to plain.
    anyWraps = false;
    for (const [o] of eachObject(ed.doc)) if (sigs.has(o.id)) relayoutNow(o, true);
    sigs.clear();
  });
  api.onChange((kinds) => { if (kinds.has('doc')) refresh(); }, { always: true });
  api.commands.add('object.wrap-make', make, { label: '&Make', menu: MENU });
  api.commands.add('object.wrap-release', release, { label: '&Release', menu: MENU, enabled: () => selectedObjects().some(wraps) });
  api.commands.add('object.wrap-options', options, { label: 'Text Wrap &Options…', menu: MENU, separator: true, dialog: true });
  refresh();
}
