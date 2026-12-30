// Perspective Grid (Shift+P) and Perspective Selection (Shift+V).
// The grid is two-point perspective: a left and a right wall meeting at a
// front edge, and the floor. It is kept in the document (doc.perspective) and
// shows while either tool is in use. With the Perspective Grid tool, drag the
// vanishing points (the horizon moves with them), the foot of the front edge,
// or its top. 1, 2 and 3 choose the plane to work on: left wall, floor, right
// wall. With Perspective Selection, drag artwork to set it on that plane; it
// can be dragged again, and to another plane, without losing its shape.
// The app keeps the flat shape only until it is closed: a drawing opened again
// takes what is in perspective as it is. Drawing straight onto the grid with
// the shape tools, as Illustrator does, isn't here.

import { ed, changed, checkpoint, select, expandUnits, flash } from '../editor.js';
import { findObject, isLive, activeBoard } from '../doc.js';
import { subpaths, setSubpaths, splitSegment, mapNodes, bounds, unionBounds } from '../geometry.js';
import { movedEnough, selectCursor } from './common.js';
import { nearScreen, HIT } from './pathedit.js';

const CELL = 30;   // the grid's squares, in document units
const PLANES = { left: 'Left Grid', floor: 'Horizontal Grid', right: 'Right Grid' };
let plane = 'left';

// The document's grid, made to suit the artboard the first time it is wanted.
function grid() {
  if (!ed.doc.perspective) {
    const b = activeBoard(ed.doc);
    ed.doc.perspective = {
      left: { x: b.x - b.width * 0.25, y: b.y + b.height * 0.38 }, right: { x: b.x + b.width * 1.25, y: b.y + b.height * 0.38 },
      origin: { x: b.x + b.width / 2, y: b.y + b.height * 0.8 }, height: b.height * 0.55,
    };
  }
  return ed.doc.perspective;
}

const cross = (a, b, c, d) => {
  // Where line a-b meets line c-d.
  const den = (a.x - b.x) * (c.y - d.y) - (a.y - b.y) * (c.x - d.x) || 1e-9;
  const p = a.x * b.y - a.y * b.x, q = c.x * d.y - c.y * d.x;
  return { x: (p * (c.x - d.x) - (a.x - b.x) * q) / den, y: (p * (c.y - d.y) - (a.y - b.y) * q) / den };
};

// A wall: to(u, v) is the point u along it from the front edge and v up from
// the floor; from(x, y) is the other way. Things get smaller with distance as
// if the eye were as far from the front edge as the vanishing point is.
function wall(g, side) {
  const vp = g[side], o = g.origin, d = Math.max(20, Math.abs(vp.x - o.x));
  return {
    d,
    to(u, v) {
      u = Math.max(u, -d * 0.9);
      const f = u / (u + d), fy = o.y - v;
      return [o.x + (vp.x - o.x) * f, fy + (vp.y - fy) * f];
    },
    from(x, y) {
      const r = Math.min(0.985, Math.max(-9, (x - o.x) / ((vp.x - o.x) || 1e-9))), u = (r * d) / (1 - r);
      return [u, o.y - (y * (u + d) - vp.y * u) / d];
    },
  };
}

// The floor: a along the left wall's foot, b along the right wall's.
function floor(g) {
  const L = wall(g, 'left'), R = wall(g, 'right'), o = g.origin;
  const at = (w, t) => { const [x, y] = w.to(t, 0); return { x, y }; };
  const along = (w, vp, p) => { const r = Math.min(0.985, Math.max(-9, (p.x - o.x) / ((vp.x - o.x) || 1e-9))); return (r * w.d) / (1 - r); };
  return {
    to(a, b) { const p = cross(at(L, a), g.right, at(R, b), g.left); return [p.x, p.y]; },
    from(x, y) {
      const p = { x, y };
      return [along(L, g.left, cross(p, g.right, o, g.left)), along(R, g.right, cross(p, g.left, o, g.right))];
    },
  };
}

const planeOf = (g, k) => (k === 'floor' ? floor(g) : wall(g, k));

function showGrid() {
  const g = grid(), n = Math.max(2, Math.round(g.height / CELL)), far = 14;
  const seg = (a, b) => `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`;
  const lines = {};
  for (const side of ['left', 'right']) {
    const w = wall(g, side);
    let d = '';
    for (let i = 0; i <= n; i++) d += seg(w.to(0, i * CELL), w.to(far * CELL, i * CELL));
    for (let k = 0; k <= far; k++) d += seg(w.to(k * CELL, 0), w.to(k * CELL, n * CELL));
    lines[side] = d;
  }
  const f = floor(g);
  let d = '';
  for (let k = 0; k <= far; k++) d += seg(f.to(k * CELL, 0), f.to(k * CELL, far * CELL)) + seg(f.to(0, k * CELL), f.to(far * CELL, k * CELL));
  lines.floor = d;
  lines.horizon = seg([g.left.x, g.left.y], [g.right.x, g.right.y]);
  ed.ui.persp = { lines, plane };
  ed.ui.touch = ed.tool === 'perspective' ? {
    d: '',
    grips: [
      { ...g.left, round: true, k: 'left' }, { ...g.right, round: true, k: 'right' },
      { ...g.origin, k: 'origin' }, { x: g.origin.x, y: g.origin.y - n * CELL, k: 'top' },
    ],
  } : null;
  changed('overlay');
}

function hideGrid() {
  ed.ui.persp = null;
  ed.ui.touch = null;
  changed('overlay');
}

function planeKey(e) {
  const k = { 1: 'left', 2: 'floor', 3: 'right' }[e.key];
  if (!k || e.ctrlKey || e.altKey) return false;
  plane = k;
  flash(PLANES[k]);
  showGrid();
  return true;
}

let pull = null;
export const perspectiveTool = {
  cursor: selectCursor('plane'),

  down(p) {
    const g = grid();
    const grip = ed.ui.touch?.grips.find((h) => nearScreen(p, h.x, h.y, HIT + 3));
    pull = grip ? { k: grip.k, start: p, from: structuredClone(g), moved: false } : null;
  },

  move(p) {
    if (!pull) return;
    if (!pull.moved) {
      if (!movedEnough(p, pull.start)) return;
      pull.moved = true;
      checkpoint();
    }
    const f = pull.from, dx = p.x - pull.start.x, dy = p.y - pull.start.y;
    const g = structuredClone(f);
    if (pull.k === 'left' || pull.k === 'right') {
      // A vanishing point slides along the horizon, and takes it up or down;
      // it stays on its own side of the front edge.
      const x = f[pull.k].x + dx, gap = 40;
      g[pull.k].x = pull.k === 'left' ? Math.min(x, f.origin.x - gap) : Math.max(x, f.origin.x + gap);
      g.left.y = g.right.y = Math.min(f.left.y + dy, f.origin.y - 10);
    } else if (pull.k === 'origin') {
      g.origin = { x: Math.min(f.right.x - 40, Math.max(f.left.x + 40, f.origin.x + dx)), y: Math.max(f.left.y + 10, f.origin.y + dy) };
    } else g.height = Math.max(CELL * 2, f.height - dy);
    ed.doc.perspective = g;
    changed();
    showGrid();
  },

  up() { pull = null; },
  key: planeKey,
  activate: showGrid,
  // The grid follows undo.
  hover() { if (JSON.stringify(ed.ui.persp?.for) !== JSON.stringify(ed.doc.perspective)) { showGrid(); ed.ui.persp.for = structuredClone(ed.doc.perspective); } },
  deactivate() { pull = null; hideGrid(); },
};

// ---------- Perspective Selection ----------

// What each object looked like flat, and what it was last turned into:
// { flat, made }. If it has been changed since, it is taken as flat again.
const flats = new Map();
const stamp = (o) => JSON.stringify(o.nodes);
const isPath = (o) => !isLive(o) && !o.image && o.nodes.length > 1;

// Cuts long segments up, since only the points are put in perspective.
function refined(list, piece) {
  return list.map(({ nodes, closed }) => {
    const src = nodes.map((n) => ({ ...n })), out = [src[0]];
    const count = closed ? src.length : src.length - 1;
    for (let i = 0; i < count; i++) {
      let a = out[out.length - 1];
      const b = src[(i + 1) % src.length];
      const length = (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - a.ox, b.iy - a.oy) + Math.hypot(b.x - b.ix, b.y - b.iy)) / 2;
      const n = Math.min(16, Math.max(1, Math.round(length / piece)));
      for (let k = 1; k < n; k++) {
        const [a2, mid, b2] = splitSegment(a, b, 1 / (n - k + 1));
        Object.assign(a, a2);
        Object.assign(b, b2);
        out.push(mid);
        a = mid;
      }
      if (i + 1 < src.length) out.push(b);
    }
    return { nodes: out, closed };
  });
}

let carry = null;
export const perspectiveSelectTool = {
  cursor: selectCursor('plane'),

  down(p) {
    carry = null;
    if (!p.id) { select([]); return; }
    const ids = expandUnits([p.id]);
    select(ids);
    const objs = ids.map((id) => findObject(ed.doc, id)?.obj).filter(Boolean);
    if (!objs.every(isPath)) { flash('Type and pictures can\'t be put in perspective. Create outlines first.'); return; }
    carry = { ids, start: p, moved: false };
  },

  move(p) {
    if (!carry) return;
    const objs = carry.ids.map((id) => findObject(ed.doc, id)?.obj).filter(Boolean);
    if (!carry.moved) {
      if (!movedEnough(p, carry.start)) return;
      carry.moved = true;
      checkpoint();
      for (const o of objs) {
        const known = flats.get(o.id);
        if (!known || known.made !== stamp(o)) flats.set(o.id, { flat: subpaths(o).map((s) => ({ nodes: s.nodes.map((n) => ({ ...n })), closed: s.closed })), made: null });
      }
      // The flat artwork stands on the middle of its bottom edge.
      const b = unionBounds(objs.map((o) => { const f = flats.get(o.id).flat; return bounds({ nodes: f.flatMap((s) => s.nodes), closed: false }); }));
      carry.foot = { x: b.x + b.w / 2, y: b.y + b.h };
      carry.piece = Math.max(4, Math.hypot(b.w, b.h) / 16);
    }
    const g = grid(), pl = planeOf(g, plane), [u0, v0] = pl.from(p.x, p.y), { foot } = carry;
    // Flat x runs along the plane away from the pointer, flat height up it. On
    // the left wall "along" comes towards the front edge, so nothing is mirrored.
    const fn = plane === 'left' ? (x, y) => pl.to(u0 - (x - foot.x), v0 + (foot.y - y))
      : plane === 'right' ? (x, y) => pl.to(u0 + (x - foot.x), v0 + (foot.y - y))
        : (x, y) => pl.to(u0 + (foot.y - y), v0 + (x - foot.x));
    for (const o of objs) {
      const rec = flats.get(o.id);
      setSubpaths(o, refined(rec.flat, carry.piece).map((s) => ({ nodes: mapNodes(s.nodes, fn), closed: s.closed })));
      rec.made = stamp(o);
    }
    changed();
  },

  up() { carry = null; },
  key: planeKey,
  activate: showGrid,
  deactivate() { carry = null; hideGrid(); },
};
