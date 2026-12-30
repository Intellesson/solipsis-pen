// Smart Guides: while dragging, snaps edges and centres to those of
// other objects and the artboard, and shows the line they share (Ctrl+U).

import { ed, inIsolation } from './editor.js';
import { eachObject } from './doc.js';
import { bounds } from './geometry.js';
import { isShade } from './shades.js';
import { toDoc } from './view.js';

const REACH = 6;          // screen px
const MAX_TARGETS = 600;  // keeps big drawings quick

let targets = null;       // { x: [{ v, a, b, r?, quiet? }], y: [...] }: a line at v spanning a to b

// Other things to snap to, whether Smart Guides are on or not (ruler guides,
// the grid: the rulers-guides extension): fn(p0, p1) -> { x: [...], y: [...] }
// or null, asked when a drag starts with the corners of what is in view.
// A target's r is its reach in screen px (Infinity: always), quiet: no line shown.
const sources = new Set();
export function snapSource(fn) {
  sources.add(fn);
  return () => sources.delete(fn);
}

// Call when a drag starts. skip holds the ids being dragged.
export function beginSnap(skip = new Set()) {
  targets = null;
  if (!ed.snap && !sources.size) return;
  const x = [], y = [];
  const add = (b) => {
    for (const v of [b.x, b.x + b.w / 2, b.x + b.w]) x.push({ v, a: b.y, b: b.y + b.h });
    for (const v of [b.y, b.y + b.h / 2, b.y + b.h]) y.push({ v, a: b.x, b: b.x + b.w });
  };
  const r = document.getElementById('canvas').getBoundingClientRect();
  // What is in view; when the view is turned, the box round its corners.
  const seen = [toDoc(0, 0), toDoc(r.width, 0), toDoc(r.width, r.height), toDoc(0, r.height)];
  const p0 = { x: Math.min(...seen.map((q) => q.x)), y: Math.min(...seen.map((q) => q.y)) };
  const p1 = { x: Math.max(...seen.map((q) => q.x)), y: Math.max(...seen.map((q) => q.y)) };
  for (const fn of sources) {
    try {
      const t = fn(p0, p1);
      if (t) { x.push(...(t.x || [])); y.push(...(t.y || [])); }
    } catch (err) { console.error('A snap source failed:', err); }
  }
  if (!ed.snap) { targets = x.length || y.length ? { x, y } : null; return; }
  for (const b of ed.doc.artboards) add({ x: b.x, y: b.y, w: b.width, h: b.height });
  let n = 0;
  for (const [o, layer] of eachObject(ed.doc)) {
    if (n >= MAX_TARGETS) break;
    if (!o.visible || !layer.visible || skip.has(o.id) || !inIsolation(o) || !o.nodes.length) continue;
    const b = bounds(o);
    if (b.x > p1.x || b.y > p1.y || b.x + b.w < p0.x || b.y + b.h < p0.y) continue;
    add(b);
    n++;
  }
  targets = { x, y };
}

function nearest(list, values) {
  const reach = REACH / ed.view.zoom;
  let best = null;
  for (const t of list) {
    for (const v of values) {
      const d = t.v - v;
      if (Math.abs(d) <= (t.r === undefined ? reach : t.r / ed.view.zoom) && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9)) best = { d, t };
    }
  }
  return best;
}

function show(hx, hy, b) {
  ed.ui.guides = [];
  if (hx?.t.quiet) hx = null;
  if (hy?.t.quiet) hy = null;
  if (hx) ed.ui.guides.push({ x1: hx.t.v, x2: hx.t.v, y1: Math.min(hx.t.a, b.y), y2: Math.max(hx.t.b, b.y + b.h) });
  if (hy) ed.ui.guides.push({ y1: hy.t.v, y2: hy.t.v, x1: Math.min(hy.t.a, b.x), x2: Math.max(hy.t.b, b.x + b.w) });
}

// How far to move bounds b so it lines up with something: [dx, dy].
export function snapBounds(b) {
  if (!targets || !b) return [0, 0];
  const hx = nearest(targets.x, [b.x, b.x + b.w / 2, b.x + b.w]);
  const hy = nearest(targets.y, [b.y, b.y + b.h / 2, b.y + b.h]);
  const dx = hx ? hx.d : 0, dy = hy ? hy.d : 0;
  show(hx, hy, { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });
  return [dx, dy];
}

// The pointer position p, moved onto a guide if one is close.
export function snapPoint(p) {
  if (!targets || p.shift) { ed.ui.guides = []; return p; }
  const [dx, dy] = snapBounds({ x: p.x, y: p.y, w: 0, h: 0 });
  return dx || dy ? { ...p, x: p.x + dx, y: p.y + dy } : p;
}

export function endSnap() {
  targets = null;
  ed.ui.guides = [];
}
