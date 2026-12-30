// Shapes linked across sizes. Every object carries obj.ext.web.k; those with
// the same k on different boards are one thing. What it says and how it looks
// is shared: when one of them changes, the others take the change in the same
// undo step. Where it is and how big (type's size, leading and alignment too)
// is each size's own. ext.web.own: this one keeps its own look.

import { ed } from '/js/editor.js';
import { STYLE_KEYS, DEFAULT_STYLE, groupLooks, uid } from '/js/doc.js';
import { bounds, multiply } from '/js/geometry.js';
import { relayoutNow } from '/js/type.js';
import { restyleGroup } from '/js/structure.js';
import { boxShape, resizeBox } from './shape.js';

const webOf = (o) => o.ext?.web || {};
export const setWeb = (o, patch) => {
  const web = { ...webOf(o), ...patch };
  for (const k of Object.keys(web)) if (web[k] === undefined || web[k] === false) delete web[k];
  const { web: _, ...rest } = o.ext || {};
  const ext = Object.keys(web).length ? { ...rest, web } : rest;
  if (Object.keys(ext).length) o.ext = ext; else delete o.ext;
};

// A gradient is told by its colours; where it runs is each size's own.
const paint = (p) => (typeof p === 'object' && p ? { kind: p.kind, stops: p.stops } : p);
const near = (v) => Math.round(v * 1000);
// An outline whatever its size: points as parts of its box. Boxes by their corners.
export function outline(o) {
  if (o.text || o.image) return null;
  const s = boxShape(o);
  if (s) return s.line ? 'line' : `box ${s.r === 'ellipse' ? s.r : s.r.map((v) => Math.round(v * 10) / 10)}`;
  const b = bounds(o);
  if (!b) return null;
  let h = o.nodes.length;
  for (const n of o.nodes) for (const [x, y] of [[n.x, n.y], [n.ix ?? n.x, n.iy ?? n.y], [n.ox ?? n.x, n.oy ?? n.y]]) h = (Math.imul(h, 31) + near((x - b.x) / (b.w || 1)) * 7 + near((y - b.y) / (b.h || 1))) | 0;
  return h;
}
const SKIP = ['repeat', 'envelope', 'graph', 'blendSteps'];

// What is shared, each as text to compare by, and how one takes another's.
const PARTS = {
  name: [(o) => o.name, (o, from) => { o.name = from.name; }],
  style: [
    (o) => STYLE_KEYS.map((k) => (k === 'fill' || k === 'stroke' ? paint(o[k]) : k === 'strokeWidth' ? 0 : o[k] ?? DEFAULT_STYLE[k])),
    (o, from) => {
      const a = bounds(from), b = bounds(o);
      for (const k of STYLE_KEYS) {
        if (k === 'strokeWidth') continue;
        const v = structuredClone(from[k]);
        // A gradient is laid over the other's box as it is over this one's.
        if (typeof v === 'object' && v?.m && a?.w && a?.h && b) v.m = multiply([b.w / a.w, 0, 0, b.h / a.h, b.x - (a.x * b.w) / a.w, b.y - (a.y * b.h) / a.h], v.m);
        if (v === undefined) delete o[k]; else o[k] = v;
      }
      if (from.stroke !== 'none' && !(o.strokeWidth > 0)) o.strokeWidth = from.strokeWidth;
    },
  ],
  weight: [(o) => o.strokeWidth, (o, from) => { o.strokeWidth = from.strokeWidth; }],
  see: [(o) => [o.opacity ?? 1, o.blend || 'normal'], (o, from) => { o.opacity = from.opacity; if (from.blend) o.blend = from.blend; else delete o.blend; }],
  text: [
    (o) => o.text && [o.text.content, o.text.family, o.text.style, o.text.tracking, o.text.ot || '', (o.text.runs || []).map(({ c, size, ...r }) => ({ ...r, ...(size && { size: near(size / o.text.size) }) }))],
    (o, from) => {
      if (!o.text || !from.text) return;
      const { content, family, style, tracking, ot, runs } = from.text, k = o.text.size / from.text.size;
      const next = { ...o.text, content, family, style, tracking };
      delete next.runs; delete next.ot;
      if (ot) next.ot = ot;
      if (runs) next.runs = runs.map((r) => ({ ...structuredClone(r), ...(r.size && { size: Math.round(r.size * k * 100) / 100 }) }));
      o.text = next;
      relayoutNow(o, true);
    },
  ],
  picture: [(o) => o.image?.ref, (o, from) => { if (o.image && from.image) o.image = { ...o.image, ref: from.image.ref }; }],
  ext: [
    (o) => [o.ext?.effects, o.ext?.brush],
    (o, from) => {
      const ext = { ...o.ext };
      for (const k of ['effects', 'brush']) if (from.ext?.[k]) ext[k] = structuredClone(from.ext[k]); else delete ext[k];
      o.ext = ext;
    },
  ],
  web: [(o) => [webOf(o).as, webOf(o).pin, !!webOf(o).fixed], (o, from) => setWeb(o, { as: webOf(from).as, pin: webOf(from).pin, fixed: webOf(from).fixed })],
  look: [
    (o) => (o.groups || []).map((g) => { const l = groupLooks.get(g); return !l || SKIP.some((k) => l[k]) ? null : l; }),
    (o, from) => {
      const a = o.groups || [], b = from.groups || [];
      if (a.length !== b.length) return;
      b.forEach((g, i) => {
        const want = groupLooks.get(g), have = groupLooks.get(o.groups[i]);
        if (!want || SKIP.some((k) => want[k] || have?.[k]) || JSON.stringify(want) === JSON.stringify(have)) return;
        // Everything the look says, and nothing it no longer does.
        const gone = Object.fromEntries(Object.keys(have || {}).filter((k) => !(k in want)).map((k) => [k, undefined]));
        restyleGroup(o.groups[i], { ...gone, ...structuredClone(want) });
      });
    },
  ],
};

// What each linked object was after the last change, in every open document:
// id -> { board, w, h, sigs, outline }.
const known = new Map();

const describe = (o, board) => {
  const b = bounds(o) || { w: 0, h: 0 }, sigs = {};
  for (const [k, [read]] of Object.entries(PARTS)) sigs[k] = JSON.stringify(read(o)) ?? '';
  return { board, w: b.w, h: b.h, sigs, outline: outline(o) };
};

// Gives an outline that was reshaped, not resized, to another size's.
export function reshape(o, from) {
  const a = bounds(from), b = bounds(o), sa = boxShape(from), sb = boxShape(o);
  if (!a?.w || !a.h || !b || (sa?.line || sb?.line)) return;
  // A box's corners are as round at every size.
  const nodes = structuredClone(from.nodes);
  o.nodes = resizeBox(nodes, sa && sa.r !== 'ellipse' ? sa : { ...a, r: 'ellipse' }, b);
  o.closed = from.closed;
  if (from.subs) o.subs = structuredClone(from.subs); else delete o.subs;
}

// After each change. on: object id -> board id. Undo and redo bring every size
// back together, so then this only looks.
// apart: boards that are isolated, which neither give nor take.
export function sync(on, apart = new Set()) {
  const twins = new Map(), quiet = ed.undone;
  for (const layer of ed.doc.layers) {
    for (const o of layer.objects) {
      const k = o.ext?.web?.k, board = on.get(o.id);
      if (!k || !board) continue;
      if (!twins.has(k)) twins.set(k, new Map());
      const there = twins.get(k), other = there.get(board);
      if (!other) { there.set(board, o); continue; }
      // Two on one board (a copy was made): the one that was here keeps the link.
      const mine = known.get(o.id)?.board === board && known.get(other.id)?.board !== board;
      if (mine) there.set(board, o);
      setWeb(mine ? other : o, { k: undefined });
    }
  }
  for (const there of twins.values()) {
    const list = [...there].map(([board, o]) => ({ o, was: known.get(o.id), now: describe(o, board) }));
    const shared = list.filter((t) => !webOf(t.o).own && !apart.has(t.now.board));
    if (!quiet && shared.length > 1 && shared.some((t) => t.was)) {
      for (const [k, [, take]] of Object.entries(PARTS)) {
        const moved = shared.filter((t) => t.was && t.was.sigs[k] !== t.now.sigs[k]), rest = shared.filter((t) => !moved.includes(t));
        if (!moved.length || !rest.length || moved.some((t) => t.now.sigs[k] !== moved[0].now.sigs[k])) continue;
        for (const t of rest) if (t.now.sigs[k] !== moved[0].now.sigs[k]) take(t.o, moved[0].o);
      }
      const same = (t) => t.was && Math.abs(t.was.w - t.now.w) < 0.01 && Math.abs(t.was.h - t.now.h) < 0.01;
      const cut = shared.filter((t) => same(t) && t.was.outline !== t.now.outline);
      if (cut.length === 1) for (const t of shared) if (t !== cut[0] && t.now.outline !== cut[0].now.outline) reshape(t.o, cut[0].o);
    }
    for (const t of list) known.set(t.o.id, describe(t.o, t.now.board));
  }
  if (known.size > 50000) known.clear();
}

// Refitting changed these, not the user: they are as they are now.
export function settled(objs, board) {
  for (const o of objs) if (o.ext?.web?.k) known.set(o.id, describe(o, board));
}

export const linkKey = () => uid().slice(0, 8);
export function ensureKeys(objs) {
  for (const o of objs) if (!webOf(o).k) setWeb(o, { k: linkKey() });
}
