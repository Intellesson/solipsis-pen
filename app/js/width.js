// Variable width strokes, as the Width tool (Shift+W) makes them.
// obj.widths lists width points { t, l, r }: t is how far along the path they
// sit (0 to 1, by length; every subpath of a compound path gets the same
// profile), and l and r how far the stroke reaches to the left and right of
// the path, as fractions of the stroke weight. A plain stroke is l = r = 0.5
// all the way. Between points the widths follow a smooth curve that never
// overshoots (monotone cubic), and the ends of an open path keep the stroke
// weight unless a point sits there, as in Illustrator.
//
// SVG can't draw such a stroke, so it is drawn as a filled outline.

import { subpaths, pointAt, isStraight } from './geometry.js';

export const UNIFORM = { l: 0.5, r: 0.5 };

export const hasProfile = (obj) => !!obj.widths?.length && obj.nodes.length > 1 && obj.stroke !== 'none' && obj.strokeWidth > 0 && !obj.image && !obj.text;

// The Profile menu's ready-made profiles.
export const PROFILES = {
  'width-1': [{ t: 0, l: 0, r: 0 }, { t: 0.5, l: 0.5, r: 0.5 }, { t: 1, l: 0, r: 0 }],
  'taper-end': [{ t: 0, l: 0.5, r: 0.5 }, { t: 1, l: 0, r: 0 }],
  'taper-start': [{ t: 0, l: 0, r: 0 }, { t: 1, l: 0.5, r: 0.5 }],
};

// ---------- the profile ----------

// A smooth curve through (xs, ys) that never overshoots (Fritsch-Carlson).
function monotone(xs, ys) {
  const n = xs.length, d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    const h = xs[i + 1] - xs[i];
    d.push(h > 1e-9 ? (ys[i + 1] - ys[i]) / h : 0);
  }
  m[0] = d[0] ?? 0;
  m[n - 1] = d[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      m[i] = k * a * d[i];
      m[i + 1] = k * b * d[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid; else hi = mid;
    }
    const h = xs[hi] - xs[lo];
    if (h <= 1e-9) return ys[hi];
    const t = (x - xs[lo]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[lo] + (t3 - 2 * t2 + t) * h * m[lo] + (-2 * t3 + 3 * t2) * ys[hi] + (t3 - t2) * h * m[hi];
  };
}

// (t) => { l, r } for obj's widths along a subpath.
export function profile(widths, closed) {
  if (!widths?.length) return () => UNIFORM;
  const pts = [...widths].sort((a, b) => a.t - b.t);
  let k = pts;
  if (closed) {
    // Round a closed path the profile carries on past the start.
    const first = pts[0], last = pts[pts.length - 1];
    k = [{ ...last, t: last.t - 1 }, ...pts, { ...first, t: first.t + 1 }];
  } else {
    if (pts[0].t > 1e-6) k = [{ t: 0, ...UNIFORM }, ...k];
    if (pts[pts.length - 1].t < 1 - 1e-6) k = [...k, { t: 1, ...UNIFORM }];
  }
  const xs = k.map((p) => p.t), L = monotone(xs, k.map((p) => p.l)), R = monotone(xs, k.map((p) => p.r));
  return (t) => ({ l: Math.max(0, L(t)), r: Math.max(0, R(t)) });
}

// ---------- walking along a path ----------

function derivative(a, b, t) {
  const m = 1 - t;
  return {
    x: 3 * m * m * (a.ox - a.x) + 6 * m * t * (b.ix - a.ox) + 3 * t * t * (b.x - b.ix),
    y: 3 * m * m * (a.oy - a.y) + 6 * m * t * (b.iy - a.oy) + 3 * t * t * (b.y - b.iy),
  };
}

// The unit direction of travel at t. Where a handle sits on its anchor the
// curve has no direction there, so it looks a little way along.
function tangent(a, b, t) {
  let d = derivative(a, b, t);
  if (Math.hypot(d.x, d.y) < 1e-9) {
    const p = pointAt(a, b, t), q = pointAt(a, b, t < 0.5 ? t + 1e-3 : t - 1e-3);
    d = t < 0.5 ? { x: q.x - p.x, y: q.y - p.y } : { x: p.x - q.x, y: p.y - q.y };
  }
  const l = Math.hypot(d.x, d.y) || 1;
  return { x: d.x / l, y: d.y / l };
}

const STEP = 1;                        // most document units between samples
const TURN = (2 * Math.PI) / 180;     // most turning between samples
const SAME = Math.cos(Math.PI / 180);   // directions closer than 1 degree are one

// Points along a subpath, close enough to draw it from: [{ x, y, tx, ty, s }],
// s being the distance along it. Where the path turns a corner there are two
// samples at the same spot, the second marked corner.
export function walk(nodes, closed) {
  const segs = [];
  for (let i = 0; i + 1 < nodes.length; i++) segs.push([nodes[i], nodes[i + 1]]);
  if (closed && nodes.length > 1) segs.push([nodes[nodes.length - 1], nodes[0]]);
  const pts = [];
  let s = 0;
  for (const [a, b] of segs) {
    let len = 0, turn = 0, prev = a, dir = tangent(a, b, 0);
    for (let i = 1; i <= 16; i++) {
      const q = pointAt(a, b, i / 16), d = tangent(a, b, i / 16);
      len += Math.hypot(q.x - prev.x, q.y - prev.y);
      turn += Math.acos(Math.max(-1, Math.min(1, dir.x * d.x + dir.y * d.y)));
      prev = q;
      dir = d;
    }
    if (len < 1e-9) continue;
    const n = isStraight(a, b) ? Math.max(1, Math.ceil(len / (STEP * 4))) : Math.min(2000, Math.max(8, Math.ceil(len / STEP), Math.ceil(turn / TURN)));
    for (let i = 0; i <= n; i++) {
      const t = i / n, q = i === 0 ? a : pointAt(a, b, t), d = tangent(a, b, t);
      const last = pts[pts.length - 1];
      if (i === 0 && last) {
        if (last.tx * d.x + last.ty * d.y > SAME) continue;
        pts.push({ x: last.x, y: last.y, tx: d.x, ty: d.y, s, corner: true });
        continue;
      }
      if (last) s += Math.hypot(q.x - last.x, q.y - last.y);
      pts.push({ x: q.x, y: q.y, tx: d.x, ty: d.y, s });
    }
  }
  // A closed path turns its last corner where it started.
  if (closed && pts.length > 1) {
    const first = pts[0], last = pts[pts.length - 1];
    if (last.tx * first.tx + last.ty * first.ty <= SAME) pts.push({ x: last.x, y: last.y, tx: first.tx, ty: first.ty, s, corner: true });
  }
  return { pts, length: s };
}

// Where on a walked subpath a fraction t of its length falls: { x, y, tx, ty }.
export function frameAt({ pts, length }, t) {
  const s = Math.min(1, Math.max(0, t)) * length;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].s <= s) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi], h = b.s - a.s, k = h > 1e-12 ? (s - a.s) / h : 0;
  const tx = a.tx + (b.tx - a.tx) * k, ty = a.ty + (b.ty - a.ty) * k, l = Math.hypot(tx, ty) || 1;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, tx: tx / l, ty: ty / l };
}

// The point of a walked subpath nearest to p: { t, x, y, tx, ty, dist }.
export function nearestOn(walked, p) {
  const { pts, length } = walked;
  let best = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const x = a.x + dx * k, y = a.y + dy * k, dist = Math.hypot(p.x - x, p.y - y);
    if (!best || dist < best.dist) best = { t: length > 0 ? (a.s + (b.s - a.s) * k) / length : 0, dist };
  }
  return best && { ...frameAt(walked, best.t), t: best.t, dist: best.dist };
}

// ---------- the outline ----------

const num = (v) => String(Math.round(v * 1000) / 1000);

// Adds the outside of a corner from direction a to direction b, round the
// point c at distance w, to side (a list of [x, y]); sign is 1 for the left.
function joinCorner(side, c, a, b, w, sign, obj) {
  const n1 = { x: a.ty * sign, y: -a.tx * sign }, n2 = { x: b.ty * sign, y: -b.tx * sign };
  if (w <= 0) return;
  if (obj.join === 'round') {
    const a0 = Math.atan2(n1.y, n1.x);
    let delta = Math.atan2(n2.y, n2.x) - a0;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    const steps = Math.ceil(Math.abs(delta) / (Math.PI / 18));
    for (let i = 1; i < steps; i++) {
      const ang = a0 + (delta * i) / steps;
      side.push([c.x + Math.cos(ang) * w, c.y + Math.sin(ang) * w]);
    }
  } else if (obj.join !== 'bevel') {
    const mx = n1.x + n2.x, my = n1.y + n2.y, ml = Math.hypot(mx, my);
    const cosHalf = ml / 2;   // cosine of half the turn
    if (cosHalf > 1e-6 && 1 / cosHalf <= (obj.miter ?? 10)) side.push([c.x + (mx / ml) * (w / cosHalf), c.y + (my / ml) * (w / cosHalf)]);
  }
}

// Path data for the outline of one subpath's stroke.
function outlineSub(nodes, closed, obj, prof) {
  const walked = walk(nodes, closed), { pts, length } = walked;
  if (pts.length < 2 || length < 1e-9) return '';
  const sw = obj.strokeWidth, left = [], right = [], ends = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], w = prof(p.s / length), l = w.l * sw, r = w.r * sw;
    if (p.corner && i > 0) {
      const q = pts[i - 1], turn = q.tx * p.ty - q.ty * p.tx;
      // Turning right (clockwise on screen), the left side is the outside.
      if (turn > 0) joinCorner(left, p, q, p, l, 1, obj);
      else joinCorner(right, p, q, p, r, -1, obj);
    }
    left.push([p.x + p.ty * l, p.y - p.tx * l]);
    right.push([p.x - p.ty * r, p.y + p.tx * r]);
    if (i === 0 || i === pts.length - 1) ends.push({ p, l, r });
  }
  const line = (list) => list.map(([x, y], i) => `${i ? 'L' : 'M'}${num(x)} ${num(y)}`).join('');
  if (closed) return `${line(left)}Z${line(right.reverse())}Z`;

  // Caps: from the left edge round the end to the right edge.
  const cap = (e, forward) => {
    const { p, l, r } = e, dir = forward ? 1 : -1, tx = p.tx * dir, ty = p.ty * dir;
    // Going out of the end, the side we come from is left at the end, right at the start.
    const [w0, w1] = forward ? [l, r] : [r, l];
    const n0 = forward ? { x: p.ty, y: -p.tx } : { x: -p.ty, y: p.tx };
    const out = [];
    if (obj.cap === 'square') {
      out.push([p.x + n0.x * w0 + tx * w0, p.y + n0.y * w0 + ty * w0], [p.x - n0.x * w1 + tx * w1, p.y - n0.y * w1 + ty * w1]);
    } else if (obj.cap === 'round') {
      for (let i = 1; i < 18; i++) {
        const ang = (Math.PI * i) / 18, w = w0 + ((w1 - w0) * i) / 18, c = Math.cos(ang), s = Math.sin(ang);
        out.push([p.x + (n0.x * c + tx * s) * w, p.y + (n0.y * c + ty * s) * w]);
      }
    }
    return out;
  };
  const all = [...left, ...cap(ends[1], true), ...right.reverse(), ...cap(ends[0], false)];
  return `${line(all)}Z`;
}

const cache = new WeakMap();

// Path data for the filled outline of obj's variable width stroke.
export function widthOutline(obj) {
  const sig = JSON.stringify([obj.nodes, obj.subs, obj.closed, obj.widths, obj.strokeWidth, obj.cap, obj.join, obj.miter]);
  const hit = cache.get(obj);
  if (hit?.sig === sig) return hit.d;
  const d = subpaths(obj).filter((s) => s.nodes.length > 1).map((s) => outlineSub(s.nodes, s.closed, obj, profile(obj.widths, s.closed))).join('');
  cache.set(obj, { sig, d });
  return d;
}

// How far beyond its path obj's stroke can reach at most, in document units.
export function reach(obj) {
  if (obj.stroke === 'none' || !(obj.strokeWidth > 0)) return 0;
  const most = hasProfile(obj) ? Math.max(...obj.widths.map((w) => Math.max(w.l, w.r)), 0.5) : 0.5;
  return most * obj.strokeWidth;
}
