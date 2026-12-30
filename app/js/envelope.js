// Envelope Distort (Object > Envelope Distort): Make with Warp, Make with Mesh
// and Make with Top Object. An envelope is a group whose look holds
// envelope: { kind, … }. Its first member is an unpainted "Envelope" guide
// path and the rest are the contents, kept as they were and drawn distorted,
// so Edit Contents can still change them and Release gives them back.
// The guide's nodes start with the contents' box as a frame (top-left,
// top-right, bottom-left), so the frame moves, turns and scales with the
// group; after it come
//   warp  nothing; look { style, bend, h, v, vertical } (bend, h, v in -1..1)
//   mesh  the (rows + 1) x (cols + 1) mesh points, row by row; look { rows, cols }
//   top   the top object's outline (one closed subpath)
// The distortion maps the frame's unit square: a warp by formula, a mesh by
// a smooth (Catmull-Rom) surface through its points, a top object by a Coons
// patch whose four sides are its outline cut at the points nearest its box's
// corners. Curves are cut into short pieces first so they bend smoothly. Type
// stays live (its outlines are what bends, so coloured letters still line
// up); pictures and gradients only get the distortion's local straight-line
// part. Strokes keep their width.

import { groupLooks, eachObject } from './doc.js';
import { node, bounds, unionBounds, subpaths, setSubpaths, splitSegment, transformNow } from './geometry.js';

export const GUIDE = 'Envelope';
export const KINDS = ['warp', 'mesh', 'top'];
export const WARPS = [
  ['arc', 'Arc'], ['arcLower', 'Arc Lower'], ['arcUpper', 'Arc Upper'], ['arch', 'Arch'], ['bulge', 'Bulge'],
  ['shellLower', 'Shell Lower'], ['shellUpper', 'Shell Upper'], ['flag', 'Flag'], ['wave', 'Wave'], ['fish', 'Fish'],
  ['rise', 'Rise'], ['fisheye', 'Fisheye'], ['inflate', 'Inflate'], ['squeeze', 'Squeeze'], ['twist', 'Twist'],
];
const STYLES = WARPS.map(([id]) => id);
export const WARP_DEFAULT = { kind: 'warp', style: 'arc', bend: 0.5, h: 0, v: 0, vertical: false };
export const MESH_DEFAULT = { kind: 'mesh', rows: 4, cols: 4 };

// Specs a dialog is previewing, by group id. Never stored.
const previews = new Map();
export function setPreview(g, spec) {
  if (spec) previews.set(g, spec);
  else previews.delete(g);
}

export const envelopeOf = (group) => previews.get(group) || groupLooks.get(group)?.envelope || null;

// Envelopes whose contents are being edited (Edit Contents), by group id: the
// user's state, not the document's.
export const editing = new Set();

const meshCount = (s) => (s.rows + 1) * (s.cols + 1);
export const looksLikeGuide = (o) => !!o && !o.group && o.name === GUIDE && o.fill === 'none' && o.stroke === 'none';
export const isGuide = (o, spec) => looksLikeGuide(o) && Array.isArray(o.nodes) && (
  spec.kind === 'warp' ? o.nodes.length >= 3 : spec.kind === 'mesh' ? o.nodes.length === 3 + meshCount(spec) : o.nodes.length >= 5);

// Splits an envelope's members (a groupTree list) into its guide and its
// contents, or null when the guide is missing or broken (the group then draws
// as a plain group).
export function partsOf(items, spec) {
  const guide = items[0];
  if (!spec || !isGuide(guide, spec)) return null;
  const source = items.slice(1);
  return source.length ? { guide, source } : null;
}

// The guide of envelope g in doc.
export function guideOf(doc, g) {
  for (const [o] of eachObject(doc)) if (o.groups?.[o.groups.length - 1] === g && looksLikeGuide(o)) return o;
  return null;
}

// ---------- the mapping ----------

// The frame's unit square: u across, v down.
function frameOf(nodes) {
  const [o, a, b] = nodes;
  const ax = a.x - o.x, ay = a.y - o.y, bx = b.x - o.x, by = b.y - o.y, det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-9) return null;
  return {
    toUnit: (x, y) => { const dx = x - o.x, dy = y - o.y; return [(dx * by - dy * bx) / det, (ax * dy - ay * dx) / det]; },
    fromUnit: (u, v) => [o.x + u * ax + v * bx, o.y + u * ay + v * by],
    w: Math.hypot(ax, ay), h: Math.hypot(bx, by),
  };
}

// How far an arc of this bend rises over half-width W: the same in every
// style that bows, so Arch at 50% rises as far as Arc at 50%.
const sagOf = (phi, W) => (Math.abs(phi) < 1e-9 ? 0 : (W * (1 - Math.cos(phi))) / phi);

// One warp style on a point (X, Y) measured from the middle of a box of
// half-sizes W, H (y down). b is the bend, -1..1.
function bendPoint(style, b, X, Y, W, H) {
  const x = X / W, y = Y / H, phi = (b * Math.PI) / 2, s = sagOf(phi, W), bow = 1 - x * x;
  switch (style) {
    case 'arc': {
      if (Math.abs(phi) < 1e-9) return [X, Y];
      // The rows become arcs round a centre below (above for a negative bend);
      // the middle row keeps its length.
      const r0 = W / phi, th = x * phi, r = r0 - Y;
      return [r * Math.sin(th), r0 - r * Math.cos(th)];
    }
    case 'arcLower': return [X, Y + (s * bow * (1 + y)) / 2];
    case 'arcUpper': return [X, Y - (s * bow * (1 - y)) / 2];
    case 'arch': return [X, Y - s * bow];
    case 'bulge': return [X, Y + s * bow * y];
    case 'shellLower': return [X * (1 - (b * 0.5 * (1 - y)) / 2), Y + (s * bow * (1 + y)) / 2];
    case 'shellUpper': return [X * (1 - (b * 0.5 * (1 + y)) / 2), Y - (s * bow * (1 - y)) / 2];
    case 'flag': return [X, Y - b * H * Math.sin(Math.PI * x)];
    case 'wave': return [X, Y - b * H * Math.sin(Math.PI * x + (y * Math.PI) / 2)];
    case 'fish': return [X, Y + Y * b * 0.5 * Math.sin(Math.PI * (x + 1))];
    case 'rise': return [X, Y - b * H * Math.sin((Math.PI * x) / 2)];
    case 'fisheye': {
      const k = 1 + b * 0.5 * Math.max(0, 1 - (x * x + y * y) / 2);
      return [X * k, Y * k];
    }
    case 'inflate': return [X * (1 + b * 0.25 * (1 - y * y)), Y * (1 + b * 0.25 * bow)];
    case 'squeeze': return [X * (1 - b * 0.3 * (1 - y * y)), Y * (1 + b * 0.3 * bow)];
    case 'twist': {
      const a = ((b * Math.PI) / 2) * Math.max(0, 1 - Math.hypot(x, y) / Math.SQRT2), c = Math.cos(a), sn = Math.sin(a);
      return [X * c - Y * sn, X * sn + Y * c];
    }
    default: return [X, Y];
  }
}

function warpMap(spec, frame) {
  const W = Math.max(frame.w / 2, 0.5), H = Math.max(frame.h / 2, 0.5);
  return (x, y) => {
    const [u, v] = frame.toUnit(x, y);
    const X = (u - 0.5) * 2 * W, Y = (v - 0.5) * 2 * H;
    let [px, py] = spec.vertical ? bendPoint(spec.style, spec.bend, Y, X, H, W).reverse() : bendPoint(spec.style, spec.bend, X, Y, W, H);
    // Horizontal distortion makes one side taller than the other, as in
    // perspective; vertical distortion does the same top to bottom.
    py *= 1 + (spec.h * 0.5 * px) / W;
    px *= 1 + (spec.v * 0.5 * py) / H;
    return frame.fromUnit(px / (2 * W) + 0.5, py / (2 * H) + 0.5);
  };
}

const catmull = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);

function meshMap(spec, frame, pts) {
  const C = spec.cols, R = spec.rows;
  // A point of the grid; past the edges the grid carries straight on, so an
  // undistorted mesh maps everything to itself.
  const P = (i, j) => {
    if (i < 0) return lin(P(0, j), P(1, j));
    if (i > C) return lin(P(C, j), P(C - 1, j));
    if (j < 0) return lin(P(i, 0), P(i, 1));
    if (j > R) return lin(P(i, R), P(i, R - 1));
    return pts[j * (C + 1) + i];
  };
  const lin = (a, b) => ({ x: 2 * a.x - b.x, y: 2 * a.y - b.y });
  return (x, y) => {
    const [u, v] = frame.toUnit(x, y);
    const s = u * C, t = v * R;
    const i = Math.max(0, Math.min(C - 1, Math.floor(s))), j = Math.max(0, Math.min(R - 1, Math.floor(t)));
    const fs = s - i, ft = t - j, rx = [], ry = [];
    for (let m = -1; m <= 2; m++) {
      const q = [-1, 0, 1, 2].map((k) => P(i + k, j + m));
      rx.push(catmull(q[0].x, q[1].x, q[2].x, q[3].x, fs));
      ry.push(catmull(q[0].y, q[1].y, q[2].y, q[3].y, fs));
    }
    return [catmull(...rx, ft), catmull(...ry, ft)];
  };
}

// Points along a closed outline, steps per segment.
function sampleClosed(nodes, steps) {
  const out = [];
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    for (let k = 0; k < steps; k++) {
      const t = k / steps, m = 1 - t;
      out.push([
        m * m * m * a.x + 3 * m * m * t * a.ox + 3 * m * t * t * b.ix + t * t * t * b.x,
        m * m * m * a.y + 3 * m * m * t * a.oy + 3 * m * t * t * b.iy + t * t * t * b.y,
      ]);
    }
  }
  return out;
}

// A polyline as a function of its length, 0..1.
function along(pts) {
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = acc[acc.length - 1];
  return (s) => {
    if (L < 1e-9) return pts[0];
    const d = Math.max(0, Math.min(1, s)) * L;
    let lo = 0, hi = acc.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (acc[mid] <= d) lo = mid; else hi = mid; }
    const t = (d - acc[lo]) / (acc[hi] - acc[lo] || 1);
    return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t];
  };
}

function topMap(frame, outline) {
  const poly = sampleClosed(outline, 16), n = poly.length;
  // Clockwise on screen (y down), so the corners come round in order.
  let area = 0;
  for (let i = 0; i < n; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % n]; area += x0 * y1 - x1 * y0; }
  if (area < 0) poly.reverse();
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const nearest = (cx, cy) => {
    let best = 0, bd = Infinity;
    poly.forEach(([x, y], i) => { const d = (x - cx) ** 2 + (y - cy) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const walk = (from, to) => {
    const out = [];
    for (let k = from; ; k = (k + 1) % n) { out.push(poly[k]); if (k === to) break; }
    return out;
  };
  const tl = nearest(x0, y0), tr = nearest(x1, y0), br = nearest(x1, y1), bl = nearest(x0, y1);
  const top = along(walk(tl, tr)), right = along(walk(tr, br));
  const bottom = along(walk(br, bl).reverse()), left = along(walk(bl, tl).reverse());
  const c00 = top(0), c10 = top(1), c01 = bottom(0), c11 = bottom(1);
  return (x, y) => {
    const [u0, v0] = frame.toUnit(x, y), u = Math.max(0, Math.min(1, u0)), v = Math.max(0, Math.min(1, v0));
    const T = top(u), B = bottom(u), L = left(v), Rt = right(v);
    const k = (i) => (1 - v) * T[i] + v * B[i] + (1 - u) * L[i] + u * Rt[i]
      - ((1 - u) * (1 - v) * c00[i] + u * (1 - v) * c10[i] + (1 - u) * v * c01[i] + u * v * c11[i]);
    return [k(0), k(1)];
  };
}

// The distortion of an envelope as a point function, or null.
export function mapperOf(spec, guide) {
  const frame = frameOf(guide.nodes);
  if (!frame) return null;
  if (spec.kind === 'warp') return warpMap(spec, frame);
  if (spec.kind === 'mesh') return meshMap(spec, frame, guide.nodes.slice(3));
  return topMap(frame, guide.nodes.slice(3));
}

// ---------- distorting the contents ----------

// Cuts long segments into short ones so there are points to bend; the shape
// stays the same.
function refined(list, piece) {
  return list.map(({ nodes, closed }) => {
    if (nodes.length < 2) return { nodes: nodes.map((n) => ({ ...n })), closed };
    const src = nodes.map((n) => ({ ...n })), out = [src[0]];
    const count = closed ? src.length : src.length - 1;
    for (let i = 0; i < count; i++) {
      let a = out[out.length - 1];
      const b = i + 1 < src.length ? src[i + 1] : out[0];
      const length = (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - a.ox, b.iy - a.oy) + Math.hypot(b.x - b.ix, b.y - b.iy)) / 2;
      const n = Math.min(64, Math.max(1, Math.round(length / piece)));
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

const mapNode = (n, F) => {
  const [x, y] = F(n.x, n.y), [ix, iy] = F(n.ix, n.iy), [ox, oy] = F(n.ox, n.oy);
  return { ...n, x, y, ix, iy, ox, oy };
};

// A distorted copy of obj, same id. Something unpainted (a guide, a graph's
// frame) only has its points moved, so whatever reads them still can.
export function distortObject(obj, F, piece) {
  const c = structuredClone(obj);
  const b = obj.nodes?.length ? bounds(obj) : null;
  if (!b) return c;
  // Matrices (type, pictures, gradients) take the distortion's straight-line
  // part at the object's middle.
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, e = Math.max(b.w, b.h, 1) * 0.01;
  const [fx, fy] = F(cx, cy), [ax, ay] = F(cx + e, cy), [bx, by] = F(cx, cy + e);
  const J = [(ax - fx) / e, (ay - fy) / e, (bx - fx) / e, (by - fy) / e];
  transformNow(c, (x, y) => [fx + J[0] * (x - cx) + J[2] * (y - cy), fy + J[1] * (x - cx) + J[3] * (y - cy)]);
  if (obj.image) return c;
  if (obj.mesh) c.mesh = { ...c.mesh, pts: obj.mesh.pts.map((p) => { const [x, y] = F(p.x, p.y); return { ...p, x, y }; }) };
  const unpainted = obj.fill === 'none' && obj.stroke === 'none' && !obj.clip && !obj.mask && !obj.text;
  if (unpainted) { c.nodes = obj.nodes.map((n) => mapNode(n, F)); return c; }
  return setSubpaths(c, refined(subpaths(obj), piece).map((s) => ({ nodes: s.nodes.map((n) => mapNode(n, F)), closed: s.closed })));
}

export function distortTree(items, F, piece) {
  return items.map((it) => (it.group ? { group: it.group, items: distortTree(it.items, F, piece) } : distortObject(it, F, piece)));
}

// How short curves are cut: about 60 pieces across the envelope.
const pieceOf = (guide) => {
  const [o, a, b] = guide.nodes;
  return Math.max(0.5, Math.max(Math.hypot(a.x - o.x, a.y - o.y), Math.hypot(b.x - o.x, b.y - o.y)) / 60);
};

// The distorted contents of envelope g, remembered while nothing about them
// changes (the canvas draws every frame of a drag).
const cache = new Map();   // group id -> { key, tree }
export function distorted(g, spec, guide, source) {
  const key = JSON.stringify([spec, guide.nodes, source]);
  const hit = cache.get(g);
  if (hit?.key === key) return hit.tree;
  const F = mapperOf(spec, guide);
  const tree = F ? distortTree(source, F, pieceOf(guide)) : source;
  if (cache.size > 200) cache.clear();
  cache.set(g, { key, tree });
  return tree;
}

// ---------- outlines, bounds and new guides ----------

// Polylines of the envelope's edge (and a mesh's inner lines), in document space.
export function outlineLines(spec, guide) {
  const frame = frameOf(guide.nodes), F = frame && mapperOf(spec, guide);
  if (!F) return [];
  const at = (u, v) => F(...frame.fromUnit(u, v)), N = 32, steps = [...Array(N + 1).keys()].map((k) => k / N);
  const edge = [
    ...steps.map((s) => at(s, 0)), ...steps.slice(1).map((s) => at(1, s)),
    ...steps.slice(1).map((s) => at(1 - s, 1)), ...steps.slice(1).map((s) => at(0, 1 - s)),
  ];
  const lines = [edge];
  if (spec.kind === 'mesh') {
    for (let j = 1; j < spec.rows; j++) lines.push(steps.map((s) => at(s, j / spec.rows)));
    for (let i = 1; i < spec.cols; i++) lines.push(steps.map((s) => at(i / spec.cols, s)));
  }
  return lines;
}

const r2 = (v) => Math.round(v * 100) / 100;
export const outlineD = (spec, guide) => outlineLines(spec, guide).map((l) => `M${l.map(([x, y]) => `${r2(x)} ${r2(y)}`).join('L')}`).join('');

export function outlineBounds(spec, guide) {
  const edge = outlineLines(spec, guide)[0];
  if (!edge) return bounds(guide);
  const xs = edge.map((p) => p[0]), ys = edge.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// The guide's nodes for contents with box b. top: the top object's outline.
export function guideNodes(spec, b, top = null) {
  const w = Math.max(b.w, 1), h = Math.max(b.h, 1);
  const frame = [node(b.x, b.y), node(b.x + w, b.y), node(b.x, b.y + h)];
  if (spec.kind === 'warp') return frame;
  if (spec.kind === 'top') return [...frame, ...top.map((n) => ({ ...n }))];
  const grid = [];
  for (let j = 0; j <= spec.rows; j++) for (let i = 0; i <= spec.cols; i++) grid.push(node(b.x + (w * i) / spec.cols, b.y + (h * j) / spec.rows));
  return [...frame, ...grid];
}

// A mesh guide that keeps the envelope's present shape (Reset with Mesh).
export function meshFrom(spec, guide, mesh) {
  const frame = frameOf(guide.nodes), F = frame && mapperOf(spec, guide);
  const grid = [];
  for (let j = 0; j <= mesh.rows; j++) {
    for (let i = 0; i <= mesh.cols; i++) {
      const p = frame.fromUnit(i / mesh.cols, j / mesh.rows), [x, y] = F ? F(...p) : p;
      grid.push(node(x, y));
    }
  }
  return [...guide.nodes.slice(0, 3).map((n) => ({ ...n })), ...grid];
}

// ---------- how the selection shows ----------

// The envelope obj is drawn distorted by (the outermost one whose contents
// aren't being edited), or null.
export const envelopeAround = (obj) => obj.groups?.find((g) => envelopeOf(g) && !editing.has(g)) || null;

// Whether obj's own outline and points stay hidden: contents of an envelope
// not being edited, and every envelope's guide.
export const hiddenByEnvelope = (obj) => !!envelopeAround(obj) || (looksLikeGuide(obj) && !!obj.groups?.some((g) => envelopeOf(g)));

// objs, with each envelope among them standing for its contents:
// { plain: objects shown as themselves, envelopes: [{ g, spec, guide }] }.
export function splitEnvelopes(objs, doc) {
  const plain = [], envelopes = [], found = new Map();   // group id -> its guide, or null
  const guideFor = (g) => {
    if (!found.has(g)) {
      const guide = objs.find((x) => x.groups?.[x.groups.length - 1] === g && looksLikeGuide(x)) || guideOf(doc, g);
      const ok = guide && isGuide(guide, envelopeOf(g));
      found.set(g, ok ? guide : null);
      if (ok) envelopes.push({ g, spec: envelopeOf(g), guide });
    }
    return found.get(g);
  };
  for (const o of objs) {
    const g = envelopeAround(o);
    // A broken envelope (no guide) draws as a plain group, so it shows as one.
    if (g ? !guideFor(g) : !hiddenByEnvelope(o)) plain.push(o);
  }
  return { plain, envelopes };
}

export const envelopeBounds = ({ envelopes }) => unionBounds(envelopes.map(({ spec, guide }) => outlineBounds(spec, guide)));

// The look's envelope from a file, every value coerced (doc.js).
export function cleanEnvelope(v) {
  if (!v || !KINDS.includes(v.kind)) return null;
  const real = (x, d) => (Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : d);
  const int = (x, d) => (Number.isFinite(x) ? Math.max(1, Math.min(50, Math.round(x))) : d);
  if (v.kind === 'warp') {
    return { kind: 'warp', style: STYLES.includes(v.style) ? v.style : 'arc', bend: real(v.bend, 0.5), h: real(v.h, 0), v: real(v.v, 0), vertical: !!v.vertical };
  }
  if (v.kind === 'mesh') return { kind: 'mesh', rows: int(v.rows, 4), cols: int(v.cols, 4) };
  return { kind: 'top' };
}
