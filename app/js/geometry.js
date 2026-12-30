// Path geometry. Every shape is a path: a list of nodes, each an
// anchor (x, y) with absolute in/out handles (ix, iy) and (ox, oy). A corner
// with no curve has its handles sitting on the anchor. Transforms are baked
// into the points, as in Illustrator.

import { objectTransforms } from './registry.js';

export const KAPPA = 0.5522847498307936;

export const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });

export const offsetNode = (n, dx, dy) => ({
  x: n.x + dx, y: n.y + dy, ix: n.ix + dx, iy: n.iy + dy, ox: n.ox + dx, oy: n.oy + dy,
});

export function rectNodes(x, y, w, h) {
  return [node(x, y), node(x + w, y), node(x + w, y + h), node(x, y + h)];
}

// Four-point ellipse, clockwise from the top.
export function ellipseNodes(cx, cy, rx, ry) {
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return [
    { x: cx, y: cy - ry, ix: cx - kx, iy: cy - ry, ox: cx + kx, oy: cy - ry },
    { x: cx + rx, y: cy, ix: cx + rx, iy: cy - ky, ox: cx + rx, oy: cy + ky },
    { x: cx, y: cy + ry, ix: cx + kx, iy: cy + ry, ox: cx - kx, oy: cy + ry },
    { x: cx - rx, y: cy, ix: cx - rx, iy: cy + ky, ox: cx - rx, oy: cy - ky },
  ];
}

// ---------- subpaths ----------
// A compound path keeps all its nodes in one flat list, and obj.subs, a list
// of { n, closed }, says how many belong to each subpath. A simple path has no
// subs, and obj.closed applies. Node indices are always into the flat list,
// and a segment is named by the index of the node it starts from.

// [{ start, nodes, closed }] for any path.
export function subpaths(obj) {
  if (!obj.subs) return [{ start: 0, nodes: obj.nodes, closed: obj.closed }];
  let start = 0;
  return obj.subs.map(({ n, closed }) => {
    const s = { start, nodes: obj.nodes.slice(start, start + n), closed };
    start += n;
    return s;
  });
}

// Replaces obj's outline with a list of { nodes, closed }. Empty ones are dropped.
export function setSubpaths(obj, list) {
  list = list.filter((s) => s.nodes.length);
  obj.nodes = list.flatMap((s) => s.nodes);
  obj.closed = list.length > 0 && list.every((s) => s.closed);
  if (list.length > 1) obj.subs = list.map((s) => ({ n: s.nodes.length, closed: s.closed }));
  else delete obj.subs;
  return obj;
}

// The subpath holding flat index i: { start, n, closed, k }.
export function subAt(obj, i) {
  if (!obj.subs) return { start: 0, n: obj.nodes.length, closed: obj.closed, k: 0 };
  let start = 0, k = 0;
  while (k < obj.subs.length - 1 && i >= start + obj.subs[k].n) start += obj.subs[k++].n;
  return { start, n: obj.subs[k].n, closed: obj.subs[k].closed, k };
}

// Neighbouring node indices along the outline, or -1 past an open end.
export function nextIndex(obj, i) {
  const s = subAt(obj, i);
  if (i < s.start + s.n - 1) return i + 1;
  return s.closed && s.n > 1 ? s.start : -1;
}
export function prevIndex(obj, i) {
  const s = subAt(obj, i);
  if (i > s.start) return i - 1;
  return s.closed && s.n > 1 ? s.start + s.n - 1 : -1;
}

// Adds a node after flat index i, in the same subpath.
export function insertNodeAfter(obj, i, n) {
  if (obj.subs) {
    const { k } = subAt(obj, i);
    obj.subs = obj.subs.map((s, j) => (j === k ? { ...s, n: s.n + 1 } : s));
  }
  obj.nodes = [...obj.nodes.slice(0, i + 1), n, ...obj.nodes.slice(i + 1)];
}

// Removes the nodes at the flat indices in set, refitting the curve around
// each gap. Subpaths left with fewer than two nodes go away.
export function removeNodesAt(obj, set) {
  setSubpaths(obj, subpaths(obj).map((s) => {
    let { nodes, closed } = s;
    for (let i = nodes.length - 1; i >= 0; i--) if (set.has(s.start + i)) nodes = removeNode(nodes, closed, i);
    if (nodes.length < 3 && nodes.length < s.nodes.length) closed = false;
    return { nodes: nodes.length > 1 ? nodes : [], closed };
  }));
}

// [from, to] node pairs, including the closing segment of a closed path.
export function segments(obj) {
  if (obj.subs) return subpaths(obj).flatMap(segments);
  const n = obj.nodes, out = [];
  for (let i = 0; i + 1 < n.length; i++) out.push([n[i], n[i + 1]]);
  if (obj.closed && n.length > 1) out.push([n[n.length - 1], n[0]]);
  return out;
}

export const isStraight = (a, b) => a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;

const num = (v) => String(Math.round(v * 1000) / 1000);

export function pathData(obj) {
  if (obj.subs) return subpaths(obj).map(pathData).join('');
  const n = obj.nodes;
  if (!n.length) return '';
  const segs = segments(obj);
  let d = `M${num(n[0].x)} ${num(n[0].y)}`;
  // A point by itself: a line of no length, which round or square ends show.
  if (n.length === 1) d += `L${num(n[0].x)} ${num(n[0].y)}`;
  segs.forEach(([a, b], i) => {
    const closing = obj.closed && i === segs.length - 1;
    if (!isStraight(a, b)) d += `C${num(a.ox)} ${num(a.oy)} ${num(b.ix)} ${num(b.iy)} ${num(b.x)} ${num(b.y)}`;
    else if (!closing) d += `L${num(b.x)} ${num(b.y)}`;
  });
  return obj.closed ? d + 'Z' : d;
}

// A path of single points, which flat ends would leave with nothing to show.
export const isPoint = (obj) => !obj.text && !obj.image && !!obj.nodes?.length && subpaths(obj).every((s) => s.nodes.length === 1);
// The user's rule (2026-12-23): a single point given a line always shows it. So
// one drawn, or given a line, with flat ends takes round ones; asked for flat
// (square: true), square ones. Points that came flat from a file are left as
// they are: books are full of strays nobody ever saw.
export function showPoint(obj, square = false) {
  if (isPoint(obj) && obj.stroke !== 'none' && obj.strokeWidth > 0 && (obj.cap || 'butt') === 'butt') obj.cap = square ? 'square' : 'round';
}
// The dots of obj's single points as filled shapes, for formats whose lines
// need a length: [{ nodes, closed: true }].
export function pointDots(obj) {
  const w = obj.strokeWidth ?? 1, r = w / 2;
  if (!obj.stroke || obj.stroke === 'none' || !(w > 0) || !['round', 'square'].includes(obj.cap)) return [];
  return subpaths(obj).filter((s) => s.nodes.length === 1).map(({ nodes: [{ x, y }] }) => {
    return { closed: true, nodes: obj.cap === 'round' ? ellipseNodes(x, y, r, r) : rectNodes(x - r, y - r, w, w) };
  });
}

function cubic(p0, p1, p2, p3, t) {
  const m = 1 - t;
  return m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
}

// Parameters in (0, 1) where one coordinate of a cubic turns around.
function extremaT(p0, p1, p2, p3) {
  const c = p1 - p0, d = p2 - p1, e = p3 - p2;
  const A = c - 2 * d + e, B = 2 * (d - c);
  const ts = [];
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) > 1e-12) ts.push(-c / B);
  } else {
    const disc = B * B - 4 * A * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      ts.push((-B + s) / (2 * A), (-B - s) / (2 * A));
    }
  }
  return ts.filter((t) => t > 0 && t < 1);
}

// Exact geometric bounds (curve extrema, not control points), or null.
export function bounds(obj) {
  if (!obj.nodes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  for (const n of obj.nodes) add(n.x, n.y);
  // A curve stays within its handles, so only one with a handle outside the
  // box so far can make it larger.
  const out = (x, y) => x < x0 || x > x1 || y < y0 || y > y1;
  const curve = (a, b) => {
    if (!out(a.ox, a.oy) && !out(b.ix, b.iy)) return;
    for (const t of extremaT(a.x, a.ox, b.ix, b.x)) add(cubic(a.x, a.ox, b.ix, b.x, t), cubic(a.y, a.oy, b.iy, b.y, t));
    for (const t of extremaT(a.y, a.oy, b.iy, b.y)) add(cubic(a.x, a.ox, b.ix, b.x, t), cubic(a.y, a.oy, b.iy, b.y, t));
  };
  for (const { nodes, closed } of obj.subs ? subpaths(obj) : [obj]) {
    for (let i = 1; i < nodes.length; i++) curve(nodes[i - 1], nodes[i]);
    if (closed && nodes.length > 1) curve(nodes[nodes.length - 1], nodes[0]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionBounds(list) {
  let r = null;
  for (const b of list) {
    if (!b) continue;
    if (!r) { r = { ...b }; continue; }
    const x1 = Math.max(r.x + r.w, b.x + b.w), y1 = Math.max(r.y + r.h, b.y + b.h);
    r.x = Math.min(r.x, b.x);
    r.y = Math.min(r.y, b.y);
    r.w = x1 - r.x;
    r.h = y1 - r.y;
  }
  return r;
}

// A simple path as a polyline, for hit and marquee tests.
export function flatten(obj, steps = 16) {
  const n = obj.nodes;
  if (!n.length) return [];
  const pts = [{ x: n[0].x, y: n[0].y }];
  for (const [a, b] of segments(obj)) {
    if (isStraight(a, b)) { pts.push({ x: b.x, y: b.y }); continue; }
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push({ x: cubic(a.x, a.ox, b.ix, b.x, t), y: cubic(a.y, a.oy, b.iy, b.y, t) });
    }
  }
  return pts;
}

export const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

function segmentsCross(p1, p2, p3, p4) {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (d === 0) return false;
  const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

export function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// True when the marquee r touches the path, or sits inside a filled shape.
export function intersectsRect(obj, r) {
  const lines = subpaths(obj).map((s) => flatten(s));
  if (lines.some((pts) => outlineMeetsRect(pts, r))) return true;
  if (!obj.closed && obj.fill === 'none') return false;
  return lines.reduce((inside, pts) => inside !== pointInPolygon({ x: r.x, y: r.y }, pts), false);
}

function outlineMeetsRect(pts, r) {
  if (pts.some((p) => inRect(p, r))) return true;
  const c = [
    { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
  ];
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let k = 0; k < 4; k++) if (segmentsCross(pts[i], pts[i + 1], c[k], c[(k + 1) % 4])) return true;
  }
  return false;
}

export function pointAt(a, b, t) {
  return { x: cubic(a.x, a.ox, b.ix, b.x, t), y: cubic(a.y, a.oy, b.iy, b.y, t) };
}

// Splits segment a->b at t without changing its shape. Returns the new a,
// the inserted node and the new b.
export function splitSegment(a, b, t) {
  const lerp = (p, q) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  if (isStraight(a, b)) {
    const m = lerp(a, b);
    return [a, node(m.x, m.y), b];
  }
  const p01 = lerp(a, { x: a.ox, y: a.oy });
  const p12 = lerp({ x: a.ox, y: a.oy }, { x: b.ix, y: b.iy });
  const p23 = lerp({ x: b.ix, y: b.iy }, b);
  const p012 = lerp(p01, p12), p123 = lerp(p12, p23), m = lerp(p012, p123);
  return [
    { ...a, ox: p01.x, oy: p01.y },
    { x: m.x, y: m.y, ix: p012.x, iy: p012.y, ox: p123.x, oy: p123.y },
    { ...b, ix: p23.x, iy: p23.y },
  ];
}

// Moves the curve point at t of segment a->b by (dx, dy) by moving the two
// handles; the handle nearer the grabbed point moves more (Inkscape's
// weighting). Returns the new a and b.
export function reshapeSegment(a, b, t, dx, dy) {
  t = Math.min(0.85, Math.max(0.15, t));
  const w = t <= 1 / 6 ? 0
    : t <= 0.5 ? ((6 * t - 1) / 2) ** 3 / 2
      : t <= 5 / 6 ? (1 - ((6 * (1 - t) - 1) / 2) ** 3) / 2 + 0.5
        : 1;
  const k0 = (1 - w) / (3 * t * (1 - t) ** 2), k1 = w / (3 * t * t * (1 - t));
  return [
    { ...a, ox: a.ox + dx * k0, oy: a.oy + dy * k0 },
    { ...b, ix: b.ix + dx * k1, iy: b.iy + dy * k1 },
  ];
}

// Removes node i and refits its two segments as one, keeping the shape as
// close as it can: the neighbours keep their tangents and get the handle
// lengths that best fit the old curve (least squares). Returns new nodes.
export function removeNode(nodes, closed, i) {
  const n = nodes.length;
  const out = nodes.slice();
  if (n <= 2 || (!closed && (i === 0 || i === n - 1))) {
    out.splice(i, 1);
    return out;
  }
  const ai = (i - 1 + n) % n, bi = (i + 1) % n;
  const a = nodes[ai], m = nodes[i], b = nodes[bi];
  if (isStraight(a, m) && isStraight(m, b)) {
    out.splice(i, 1);
    return out;
  }
  const dir = (from, candidates) => {
    for (const c of candidates) {
      const dx = c.x - from.x, dy = c.y - from.y, l = Math.hypot(dx, dy);
      if (l > 1e-9) return { x: dx / l, y: dy / l };
    }
    return null;
  };
  const t1 = dir(a, [{ x: a.ox, y: a.oy }, { x: m.ix, y: m.iy }, m, b]);
  const t2 = dir(b, [{ x: b.ix, y: b.iy }, { x: m.ox, y: m.oy }, m, a]);
  if (!t1 || !t2) {
    out.splice(i, 1);
    return out;
  }

  // Sample the old curve, parameterised by arc length.
  const pts = [];
  for (const [p, q] of [[a, m], [m, b]]) {
    for (let k = pts.length ? 1 : 0; k <= 16; k++) pts.push(pointAt(p, q, k / 16));
  }
  const u = [0];
  for (let k = 1; k < pts.length; k++) u.push(u[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y));
  const total = u[u.length - 1] || 1;

  let c11 = 0, c12 = 0, c22 = 0, x1 = 0, x2 = 0;
  pts.forEach((p, k) => {
    const t = u[k] / total, s = 1 - t;
    const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    const A1 = { x: t1.x * b1, y: t1.y * b1 }, A2 = { x: t2.x * b2, y: t2.y * b2 };
    const rx = p.x - (b0 + b1) * a.x - (b2 + b3) * b.x, ry = p.y - (b0 + b1) * a.y - (b2 + b3) * b.y;
    c11 += A1.x * A1.x + A1.y * A1.y;
    c12 += A1.x * A2.x + A1.y * A2.y;
    c22 += A2.x * A2.x + A2.y * A2.y;
    x1 += rx * A1.x + ry * A1.y;
    x2 += rx * A2.x + ry * A2.y;
  });
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  let alpha = chord / 3, beta = chord / 3;
  const det = c11 * c22 - c12 * c12;
  if (Math.abs(det) > 1e-12) {
    const al = (x1 * c22 - x2 * c12) / det, be = (c11 * x2 - c12 * x1) / det;
    if (al > 0 && be > 0) { alpha = al; beta = be; }
  }
  out[ai] = { ...a, ox: a.x + t1.x * alpha, oy: a.y + t1.y * alpha };
  out[bi] = { ...b, ix: b.x + t2.x * beta, iy: b.y + t2.y * beta };
  out.splice(i, 1);
  return out;
}

// The same path drawn in the opposite direction.
export const reverseNodes = (nodes) => nodes.slice().reverse().map((n) => ({
  x: n.x, y: n.y, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy,
}));

// A point is smooth when both handles are out and point in opposite directions.
export function isSmooth(n) {
  const li = Math.hypot(n.ix - n.x, n.iy - n.y), lo = Math.hypot(n.ox - n.x, n.oy - n.y);
  if (li < 0.01 || lo < 0.01) return false;
  const cross = ((n.ix - n.x) * (n.oy - n.y) - (n.iy - n.y) * (n.ox - n.x)) / (li * lo);
  const dot = ((n.ix - n.x) * (n.ox - n.x) + (n.iy - n.y) * (n.oy - n.y)) / (li * lo);
  return Math.abs(cross) < 0.02 && dot < 0;
}

// ---------- Curvature tool ----------
// Matched to Illustrator's Curvature tool from clicks recorded in it
// (test/curvature.mjs). Everything here varies smoothly with the anchors and
// looks no further than two anchors either side, so nudging an anchor only
// ever nudges the curve near it.

const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// How much sharper than its circle a point gets, per flatter neighbour.
const PEAK_SIDE = 3;
// Turns beyond this many degrees sharpen no further.
const PEAK_TURN = 100;
// How far the tangent leans to the chord of a flatter (or opposite) neighbour.
const LEAN = 0.15;
// A path end leaves at the angle its neighbour arrives, up to this.
const END_ANGLE = Math.PI / 4;
// Handle lengths stay within these multiples of a circular arc's.
const LENGTH_MIN = 0.4, LENGTH_MAX = 1.4;

// Which points to recompute after the points in `around` moved or changed
// kind. Illustrator reshapes up to three points either side and leaves the
// rest alone, so drawing on never disturbs the far end of a path.
export function curvatureWindow(n, closed, around) {
  const near = new Set();
  for (const i of around) {
    for (let d = -3; d <= 3; d++) {
      const j = closed ? (((i + d) % n) + n) % n : i + d;
      if (j >= 0 && j < n) near.add(j);
    }
  }
  return (i) => near.has(i);
}

// The circle through a smooth point p and its neighbours a and b: its
// curvature and tangent angle at p, and the angles of the two chords.
function circleAt(a, p, b) {
  const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  if (lu < 1e-9 || lv < 1e-9) return null;
  const lw = Math.hypot(b.x - a.x, b.y - a.y);
  let tx = vx / (lv * lv) + ux / (lu * lu), ty = vy / (lv * lv) + uy / (lu * lu);
  // Both neighbours lie the same way: turn across the hairpin.
  const hairpin = Math.hypot(tx, ty) * Math.min(lu, lv) < 1e-6;
  if (hairpin) { tx = -vy; ty = vx; }
  const turn = cross2(ux, uy, vx, vy);
  return {
    k: hairpin || lw < 1e-9 ? -2 / Math.max(lu, lv) : 2 * turn / (lu * lv * lw),
    turn: Math.atan2(turn, ux * vx + uy * vy),
    angle: Math.atan2(ty, tx),
    chordIn: Math.atan2(uy, ux),
    chordOut: Math.atan2(vy, vx),
  };
}

// Handle lengths for the segment from a to b, leaving along t0 with curvature
// k0 and arriving along t1 with curvature k1. A cubic can match both
// curvatures in up to three ways, and sometimes in none, so this never picks
// between them: it starts from a circular arc's lengths and steps towards the
// curvatures a fixed number of times, within limits.
function curveLengths(a, b, t0, t1, k0, k1) {
  const cx = b.x - a.x, cy = b.y - a.y, len = Math.hypot(cx, cy);
  if (len < 1e-9) return [0, 0];
  const A = cross2(t0[0], t0[1], cx, cy), B = cross2(cx, cy, t1[0], t1[1]);
  const D = cross2(t0[0], t0[1], t1[0], t1[1]);
  const arc = (t) => len * 2 / (3 * (1 + Math.max(0, (t[0] * cx + t[1] * cy) / len)));
  // slack softens the fit where a curvature is nearly zero, which is where
  // matching it is ill-conditioned: at 0.01 of the chord, nudging an anchor
  // 1 pt could move a long segment 3 pt; at 0.03 it is under 2 pt, and the
  // match to Illustrator is unchanged.
  const n0 = arc(t0), n1 = arc(t1), slack = 0.03 * len;
  const fit = (need, k, natural) =>
    natural * clamp(Math.sqrt((Math.abs(need) + slack) / (1.5 * Math.abs(k) * natural * natural + slack)), LENGTH_MIN, LENGTH_MAX);
  let L0 = n0, L1 = n1;
  for (let round = 0; round < 6; round++) {
    L0 = (L0 + fit(A - D * L1, k0, n0)) / 2;
    L1 = (L1 + fit(B - D * L0, k1, n1)) / 2;
  }
  // Keep a handle from running far past where the two tangents cross.
  if (Math.abs(D) > 1e-9) {
    L0 = Math.min(L0, Math.max(LENGTH_MIN * n0, 1.5 * Math.abs(B / D)));
    L1 = Math.min(L1, Math.max(LENGTH_MIN * n1, 1.5 * Math.abs(A / D)));
  }
  return [L0, L1];
}

// Curvature-tool handles: the path flows through its anchors on its own, as
// with Illustrator's Curvature tool. A smooth point starts from the circle
// through it and its two neighbours, which is why points on a circle give a
// circle. Where a neighbour is flatter, or bends the other way, the point
// gets sharper and its tangent leans towards that neighbour's chord. A corner
// or path end beside a smooth point continues that point's arc; between two
// of them the segment is straight with handles a third of the way along.
// Each segment is then the cubic with those directions and curvatures at its
// ends. isCorner(i) gives each anchor's kind; update(i, pass) says which
// anchors may change. Returns new nodes.
export function curvatureHandles(nodes, closed, isCorner, update = () => true) {
  const n = nodes.length;
  if (n < 2) return nodes.map((p) => node(p.x, p.y));
  const out = nodes.map((p) => ({ ...p }));
  const wrap = (i) => (closed ? ((i % n) + n) % n : i);
  const at = (i) => nodes[wrap(i)];
  const smooth = (i) => !!at(i - 1) && !!at(i + 1) && !isCorner(wrap(i));
  const may = (i) => update(i, 1) || update(i, 2);

  const circles = new Map();
  const circle = (i) => {
    i = wrap(i);
    if (!circles.has(i)) circles.set(i, at(i) && smooth(i) ? circleAt(at(i - 1), at(i), at(i + 1)) : null);
    return circles.get(i);
  };
  // Direction and curvature the curve has at smooth point i.
  const targets = new Map();
  const target = (i) => {
    i = wrap(i);
    if (targets.has(i)) return targets.get(i);
    const own = circle(i);
    let found = null;
    if (own) {
      // Each neighbour's curvature against this point's. A corner or end
      // counts as matching the neighbour on the other side.
      const against = (j) => {
        const other = circle(j);
        if (!other) return null;
        return Math.abs(own.k) < 1e-12 ? 1 : other.k / own.k;
      };
      let before = against(i - 1), after = against(i + 1);
      if (before === null && after === null) before = after = 1;
      else if (before === null) before = Math.min(after, 1);
      else if (after === null) after = Math.min(before, 1);
      const flatter = clamp(1 - before, 0, PEAK_SIDE) + clamp(1 - after, 0, PEAK_SIDE);
      const half = Math.min(Math.abs(own.turn), PEAK_TURN * Math.PI / 180) / 2;
      const lean = (ratio) => LEAN * clamp(1 - ratio, 0, 2);
      const angle = own.angle
        + lean(after) * wrapAngle(own.chordOut - own.angle)
        - lean(before) * wrapAngle(own.angle - own.chordIn);
      found = {
        t: [Math.cos(angle), Math.sin(angle)],
        k: own.k * (1 + Math.tan(half) ** 2 * flatter),
        // 0: the arc beside it is circular. 1: it flattens like a parabola.
        flattens: clamp(flatter / 2, 0, 1),
      };
    }
    targets.set(i, found);
    return found;
  };
  // The angle a corner or end leaves its chord at, given the angle the smooth
  // point at the other end makes with it.
  const endAngle = (angle, flattens) => {
    const size = Math.abs(angle), steep = Math.min(size, 1.4);
    const circular = Math.min(size, END_ANGLE);
    const parabolic = Math.atan(2 * Math.tan(steep)) - steep;
    return Math.sign(angle) * (circular + (parabolic - circular) * flattens);
  };

  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = wrap(i + 1);
    if (!may(i) && !may(j)) continue;
    const a = nodes[i], b = nodes[j];
    const cx = b.x - a.x, cy = b.y - a.y, len = Math.hypot(cx, cy);
    const from = target(i), to = target(j);
    let t0 = [1, 0], t1 = [1, 0], L0 = 0, L1 = 0;
    if (len >= 1e-9 && !from && !to) {
      t0 = t1 = [cx / len, cy / len];
      L0 = L1 = len / 3;
    } else if (len >= 1e-9) {
      const chord = Math.atan2(cy, cx);
      let k0, k1;
      if (from) { t0 = from.t; k0 = from.k; }
      if (to) { t1 = to.t; k1 = to.k; }
      if (!from) {
        const angle = chord - endAngle(wrapAngle(Math.atan2(t1[1], t1[0]) - chord), to.flattens);
        t0 = [Math.cos(angle), Math.sin(angle)];
        k0 = 2 * cross2(t0[0], t0[1], cx, cy) / (len * len);
      }
      if (!to) {
        const angle = chord - endAngle(wrapAngle(Math.atan2(t0[1], t0[0]) - chord), from.flattens);
        t1 = [Math.cos(angle), Math.sin(angle)];
        k1 = 2 * cross2(cx, cy, t1[0], t1[1]) / (len * len);
      }
      [L0, L1] = curveLengths(a, b, t0, t1, k0, k1);
    }
    if (may(i)) { out[i].ox = a.x + t0[0] * L0; out[i].oy = a.y + t0[1] * L0; }
    if (may(j)) { out[j].ix = b.x - t1[0] * L1; out[j].iy = b.y - t1[1] * L1; }
  }
  if (!closed) {
    if (may(0)) { out[0].ix = out[0].x; out[0].iy = out[0].y; }
    if (may(n - 1)) { out[n - 1].ox = out[n - 1].x; out[n - 1].oy = out[n - 1].y; }
  }
  return out;
}

export function mapNodes(nodes, fn) {
  return nodes.map((n) => {
    const [x, y] = fn(n.x, n.y), [ix, iy] = fn(n.ix, n.iy), [ox, oy] = fn(n.ox, n.oy);
    return { x, y, ix, iy, ox, oy };
  });
}

// ---------- transforms ----------
// A transform is a function (x, y) -> [x, y]. Matrices are SVG-style
// [a, b, c, d, e, f] lists, used where a thing has its own coordinate space.

export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const applyMatrix = (m) => (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
// The matrix that applies b first, then a.
export const multiply = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
export function invert(m) {
  const d = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(d) < 1e-12) return null;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
// The matrix of an affine transform function.
export function matrixOf(fn) {
  const [e, f] = fn(0, 0), [a, b] = fn(1, 0), [c, d] = fn(0, 1);
  return [a - e, b - f, c - e, d - f, e, f];
}

// Everything a transform touches: the nodes, and the matrices of live text,
// images and gradients. Take a snapshot when a drag starts, then call
// transformObject(obj, snapshot, fn), so nothing accumulates.
export const geometryOf = (o) => ({ nodes: o.nodes, text: o.text, image: o.image, fill: o.fill, stroke: o.stroke, mesh: o.mesh, ext: o.ext });

export function transformObject(obj, from, fn) {
  const m = matrixOf(fn);
  const paint = (p) => (typeof p === 'object' ? { ...p, m: multiply(m, p.m) } : p);
  obj.nodes = mapNodes(from.nodes, fn);
  if (from.text) obj.text = { ...from.text, m: multiply(m, from.text.m) };
  if (from.image) obj.image = { ...from.image, m: multiply(m, from.image.m) };
  // A gradient mesh's points move with the path (mesh.js).
  if (from.mesh) obj.mesh = { ...from.mesh, pts: from.mesh.pts.map((p) => { const [x, y] = fn(p.x, p.y); return { ...p, x, y }; }) };
  obj.fill = paint(from.fill);
  obj.stroke = paint(from.stroke);
  // Extension data that has a place on the canvas moves too (registry objectTransforms).
  if (from.ext) {
    let ext = from.ext;
    for (const key of Object.keys(from.ext)) {
      const fn = objectTransforms.get(key);
      if (!fn) continue;
      try { ext = { ...ext, [key]: fn(from.ext[key], m) }; } catch (err) { console.error(`Moving ${key} failed:`, err); }
    }
    if (ext !== from.ext) obj.ext = ext;
  }
}

export const transformNow = (obj, fn) => transformObject(obj, geometryOf(obj), fn);

export const translate = (dx, dy) => (x, y) => [x + dx, y + dy];
export const scaleAbout = (fx, fy, sx, sy) => (x, y) => [fx + (x - fx) * sx, fy + (y - fy) * sy];
export function rotateAbout(cx, cy, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return (x, y) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

// Mirrors across the line through (cx, cy) at angle a.
export function reflectAbout(cx, cy, a) {
  const c = Math.cos(2 * a), s = Math.sin(2 * a);
  return (x, y) => [cx + (x - cx) * c + (y - cy) * s, cy + (x - cx) * s - (y - cy) * c];
}

// Shift-constrain a vector to the nearest 45 degrees.
export function snap45(dx, dy) {
  const step = Math.PI / 4;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  const len = dx * Math.cos(a) + dy * Math.sin(a);
  return [Math.cos(a) * len, Math.sin(a) * len];
}
