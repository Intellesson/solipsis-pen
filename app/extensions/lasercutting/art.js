// The artwork as a laser sees it: shapes with one colour and one use each.
//   { id, use: 'stroke' | 'fill' | 'picture', color, own, subs, rule, polys, area(), obj, clips }
// subs are curves in the document's points ([{ nodes, closed }]); polys the
// same as straight pieces in mm from the sheet's top left. area() is what is
// painted: a fill's own shape, or the band a stroke covers.
// White is the bare material, so white fills and strokes are left out.

import { groupTree, isArt, groupLooks } from '/js/doc.js';
import { subpaths, isStraight, pointAt, setSubpaths, bounds } from '/js/geometry.js';
import { pagesOf, artOf, placement, forget } from '/js/boards.js';
import { exportReady, extensionArt, clipOf } from '/js/markup.js';
import { strokeShape } from '/js/paths.js';
import { repeatOf, partsOf, copies, movedTree } from '/js/repeat.js';
import { envelopeOf, partsOf as envelopeParts, distorted } from '/js/envelope.js';
import { blendOf, blendable, blendSteps } from '/js/blend.js';
import { expandedPaths } from '/js/trace.js';
import { paintRuns } from '/js/runs.js';
import { PT, SHAPE, cleanCut, bedOf, primaryBoard } from './library.js';

const { paper } = window;
const opts = { insert: false };
export const TOLERANCE = 0.02;   // mm a straight piece may stray from its curve

export const colourOf = (p) => (!p || p === 'none' ? null : typeof p === 'string' ? p.toLowerCase() : p.stops?.[0]?.[1]?.toLowerCase() || null);

// ---------- curves and areas (Paper.js) ----------

const pathOf = (nodes, closed) => new paper.Path({ segments: nodes.map((n) => [[n.x, n.y], [n.ix - n.x, n.iy - n.y], [n.ox - n.x, n.oy - n.y]]), closed, insert: false });
export function toPaper(subs, rule = 'nonzero') {
  const item = new paper.CompoundPath({ children: subs.filter((s) => s.nodes.length > 1).map((s) => pathOf(s.nodes, true)), insert: false });
  item.fillRule = rule;
  return item;
}
const nodesOf = (p) => p.segments.map(({ point: a, handleIn: i, handleOut: o }) => ({ x: a.x, y: a.y, ix: a.x + i.x, iy: a.y + i.y, ox: a.x + o.x, oy: a.y + o.y }));
export const fromPaper = (item) => (!item ? [] : (item.children ? [...item.children] : [item]).filter((c) => c.segments?.length > 1).map((c) => ({ nodes: nodesOf(c), closed: c.closed })));

function clipped(subs, clips, asArea, rule) {
  if (!clips.length) return subs;
  try {
    if (asArea) {
      let item = toPaper(subs, rule);
      for (const c of clips) item = item.intersect(toPaper(subpaths(c), c.rule), opts);
      return fromPaper(item);
    }
    let list = subs.filter((s) => s.nodes.length > 1);
    for (const c of clips) list = list.flatMap((s) => fromPaper(pathOf(s.nodes, s.closed).intersect(toPaper(subpaths(c), c.rule), { insert: false, trace: false })));
    return list;
  } catch (err) { console.error('A clipping path could not be followed:', err); return subs; }
}

// A curve as straight pieces, no further than the tolerance from it.
export function polysOf(subs, board, close = false) {
  const out = [];
  for (const { nodes, closed } of subs) {
    if (!nodes.length) continue;
    const put = (p) => ({ x: (p.x - board.x) / PT, y: (p.y - board.y) / PT });
    const pts = [put(nodes[0])], shut = closed || close, n = shut ? nodes.length : nodes.length - 1;
    for (let i = 0; i < n; i++) {
      const a = nodes[i], b = nodes[(i + 1) % nodes.length];
      let steps = 1;
      if (!isStraight(a, b)) {
        const bend = Math.max(Math.hypot(a.x - 2 * a.ox + b.ix, a.y - 2 * a.oy + b.iy), Math.hypot(a.ox - 2 * b.ix + b.x, a.oy - 2 * b.iy + b.y)) / PT;
        steps = Math.max(1, Math.min(400, Math.ceil(Math.sqrt((0.75 * bend) / TOLERANCE))));
      }
      for (let k = 1; k <= steps; k++) {
        if (shut && i === n - 1 && k === steps) break;
        const p = put(k === steps ? b : pointAt(a, b, k / steps)), last = pts[pts.length - 1];
        if (Math.abs(p.x - last.x) > 1e-6 || Math.abs(p.y - last.y) > 1e-6) pts.push(p);
      }
    }
    out.push({ pts, closed: shut && pts.length > 2 });
  }
  return out;
}

class Shape {
  constructor(board, def) { Object.assign(this, { board, clips: [], rule: 'nonzero' }, def); }
  get polys() { return (this.made ??= polysOf(this.subs, this.board, this.use === 'fill')); }
  // The same shape with other curves.
  with(subs, more = {}) { return new Shape(this.board, { id: this.id, obj: this.obj, use: this.use, color: this.color, own: this.own, clips: this.clips, rule: this.rule, subs, ...more }); }
  area() {
    if (this.use !== 'stroke') return this;
    this.band ??= this.with(clipped(strokeShape(this.obj) || [], this.clips, true), { use: 'fill', rule: 'nonzero' });
    return this.band;
  }
}

// ---------- collecting ----------

const own = (o) => { const v = cleanCut(o.ext?.[SHAPE]); return Object.keys(v).length ? v : null; };

// The ids of what is on a sheet, or null for everything there is. Beside the
// first sheet but on the bed counts as on it.
function onSheet(doc, board) {
  if (pagesOf(doc).length < 2) return null;
  const ids = new Set(artOf(board, doc).map((o) => o.id));
  if (board.id !== primaryBoard(doc).id) return ids;
  const k = bedOf(board);
  for (const u of placement(doc).strays) {
    const x = u.b.x + u.b.w / 2, y = u.b.y + u.b.h / 2;
    if (x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height) for (const o of u.objs) ids.add(o.id);
  }
  return ids;
}

// Everything on a sheet, bottom first, measured on the bed. only: a set of object ids.
export async function shapesOf(doc, sheet, only = null) {
  await exportReady(doc);
  forget();
  const out = [], mine = onSheet(doc, sheet), board = bedOf(sheet);
  const paint = (o, clips, settings) => {
    const base = { id: o.id, obj: o, clips, own: settings };
    const fill = colourOf(o.fill), stroke = o.strokeWidth > 0 ? colourOf(o.stroke) : null, subs = subpaths(o);
    if (fill && fill !== '#ffffff') {
      const s = clipped(subs.filter((k) => k.nodes.length > 1), clips, true, o.rule);
      if (s.length) out.push(new Shape(board, { ...base, use: 'fill', color: fill, subs: s, rule: clips.length ? 'nonzero' : o.rule || 'nonzero' }));
    }
    if (stroke && stroke !== '#ffffff') {
      const s = clipped(subs, clips, false);
      if (s.length) out.push(new Shape(board, { ...base, use: 'stroke', color: stroke, subs: s }));
    }
  };
  const take = (o, clips, settings = own(o)) => {
    if (o.visible === false || !isArt(o) || !o.nodes?.length || o.opacity === 0) return;
    if (only && !only.has(o.id)) return;
    if (o.trace) { const list = expandedPaths(o).filter(Boolean); if (list.length) { for (const p of list) paint({ ...p, id: o.id }, clips, settings); return; } }
    if (o.image) { out.push(new Shape(board, { id: o.id, obj: o, clips, own: settings, use: 'picture', color: 'picture', subs: subpaths(o) })); return; }
    const art = extensionArt(o);
    if (art) { for (const a of art) if (a.nodes?.length) paint({ ...a, id: o.id }, clips, settings); return; }
    const runs = paintRuns(o);
    if (!runs) { paint(o, clips, settings); return; }
    const subs = subpaths(o);
    for (const r of runs) {
      if (!r.c) continue;
      const { text, ...rest } = o;
      paint(setSubpaths({ ...rest, ...r.paint }, subs.slice(r.from, r.from + r.c)), clips, settings);
    }
  };
  const walk = (items, clips) => {
    for (const it of items) {
      if (!it.group) { take(it, clips); continue; }
      if (groupLooks.get(it.group)?.opacity === 0) continue;
      const env = envelopeOf(it.group), shape = env && envelopeParts(it.items, env);
      const inside = shape ? distorted(it.group, env, shape.guide, shape.source) : it.items;
      const clip = clipOf(inside), within = clip ? [...clips, clip] : clips;
      const repeat = !shape && repeatOf(it.group), parts = repeat && partsOf(it.items, repeat);
      if (parts) {
        walk(parts.source, within);
        for (const fn of copies(repeat, parts.guide, parts.source)) walk(movedTree(parts.source, fn), within);
        continue;
      }
      const spec = blendOf(it.group), keys = spec ? inside.filter(blendable) : [];
      for (const child of inside) {
        walk([child], within);
        const k = keys.indexOf(child);
        if (k >= 0 && k < keys.length - 1) for (const step of blendSteps(child, keys[k + 1], spec)) take({ ...step, id: child.id }, within, own(child));
      }
    }
  };
  for (const layer of doc.layers) if (layer.visible) walk(groupTree(mine ? layer.objects.filter((o) => mine.has(o.id)) : layer.objects), []);
  return out;
}

// The colours in use, quickly, for a panel to list: a Set, 'picture' for pictures.
export function coloursIn(doc, board = null) {
  const out = new Set(), add = (p) => { const c = colourOf(p); if (c && c !== '#ffffff') out.add(c); };
  const mine = board && onSheet(doc, board);
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const o of layer.objects) {
      if (!o.visible || !isArt(o) || o.opacity === 0 || (mine && !mine.has(o.id))) continue;
      const traced = o.trace ? expandedPaths(o).filter(Boolean) : [];
      if (traced.length) { for (const p of traced) add(p.fill); continue; }
      if (o.image) { out.add('picture'); continue; }
      const art = o.ext ? extensionArt(o) : null;
      for (const a of art || paintRuns(o)?.filter((r) => r.c).map((r) => ({ ...o, ...r.paint })) || [o]) { add(a.fill); if (a.strokeWidth > 0) add(a.stroke); }
    }
  }
  return out;
}

export const boundsMm = (objs, board) => {
  const list = objs.map(bounds).filter(Boolean);
  if (!list.length) return null;
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x: (x - board.x) / PT, y: (y - board.y) / PT, w: (Math.max(...list.map((b) => b.x + b.w)) - x) / PT, h: (Math.max(...list.map((b) => b.y + b.h)) - y) / PT };
};
