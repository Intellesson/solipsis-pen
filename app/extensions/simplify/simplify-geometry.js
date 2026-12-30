// Path clean-up's geometry, with no DOM (test/simplify.mjs runs it in Node).
// Nodes are { x, y, ix, iy, ox, oy } with absolute handles, as in geometry.js.
//
// simplifyNodes() refits a subpath with fewer anchors: the anchors whose
// inside angle is under the threshold (and an open path's ends) stay where
// they are as corners, and each stretch between them is sampled and fitted
// with cubic Béziers by Schneider's method (Graphics Gems, 1990) to within
// the tolerance, or with straight lines by Ramer-Douglas-Peucker. A closed
// path without corners is fitted all the way round from its first anchor,
// with the tangent there kept, so it closes smoothly.
//
// smoothStretch() is the Smooth tool: the part of a path under the brush is
// sampled, evened out by a running average and fitted again.

const EPS = 1e-9;
const len = (v) => Math.hypot(v.x, v.y);
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const unit = (v) => { const l = len(v); return l > EPS ? { x: v.x / l, y: v.y / l } : { x: 0, y: 0 }; };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// The point at t on the segment from node a to node b.
export function pointOn(a, b, t) {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return { x: w0 * a.x + w1 * a.ox + w2 * b.ix + w3 * b.x, y: w0 * a.y + w1 * a.oy + w2 * b.iy + w3 * b.y };
}

const straight = (a, b) => a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
const roughLength = (a, b) => (straight(a, b) ? dist(a, b)
  : (dist(a, { x: a.ox, y: a.oy }) + dist({ x: a.ox, y: a.oy }, { x: b.ix, y: b.iy }) + dist({ x: b.ix, y: b.iy }, b) + dist(a, b)) / 2);

// Points along a run of nodes (each segment cut by step), the anchors included.
export function sampleRun(nodes, step) {
  const pts = [{ x: nodes[0].x, y: nodes[0].y }];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i], b = nodes[i + 1];
    const n = straight(a, b) ? 1 : Math.max(4, Math.min(200, Math.ceil(roughLength(a, b) / step)));
    for (let k = 1; k <= n; k++) {
      const q = pointOn(a, b, k / n);
      if (dist(q, pts[pts.length - 1]) > EPS) pts.push(q);
    }
  }
  return pts;
}

// The direction a node's path leaves it (out) or arrives at it (in), from its
// handle, or the next handle or anchor along when the handle is retracted.
function outDir(nodes, i, closed) {
  const n = nodes.length, a = nodes[i];
  if (Math.hypot(a.ox - a.x, a.oy - a.y) > EPS) return unit({ x: a.ox - a.x, y: a.oy - a.y });
  const j = i + 1 < n ? i + 1 : closed ? 0 : -1;
  if (j < 0) return null;
  const b = nodes[j];
  if (Math.hypot(b.ix - a.x, b.iy - a.y) > EPS) return unit({ x: b.ix - a.x, y: b.iy - a.y });
  return dist(a, b) > EPS ? unit(sub(b, a)) : null;
}
function inDir(nodes, i, closed) {
  const n = nodes.length, a = nodes[i];
  if (Math.hypot(a.ix - a.x, a.iy - a.y) > EPS) return unit({ x: a.x - a.ix, y: a.y - a.iy });
  const j = i > 0 ? i - 1 : closed ? n - 1 : -1;
  if (j < 0) return null;
  const b = nodes[j];
  if (Math.hypot(b.ox - a.x, b.oy - a.y) > EPS) return unit({ x: a.x - b.ox, y: a.y - b.oy });
  return dist(a, b) > EPS ? unit(sub(a, b)) : null;
}

// The inside angle at node i in degrees: 180 for a smooth or straight point.
export function insideAngle(nodes, i, closed) {
  const din = inDir(nodes, i, closed), dout = outDir(nodes, i, closed);
  if (!din || !dout) return 180;
  const c = Math.max(-1, Math.min(1, dot(din, dout)));
  return 180 - (Math.acos(c) * 180) / Math.PI;
}

// ---------- Schneider's curve fitting ----------

function bez(c, t) {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return { x: w0 * c[0].x + w1 * c[1].x + w2 * c[2].x + w3 * c[3].x, y: w0 * c[0].y + w1 * c[1].y + w2 * c[2].y + w3 * c[3].y };
}
function bezD1(c, t) {
  const u = 1 - t;
  return {
    x: 3 * (u * u * (c[1].x - c[0].x) + 2 * u * t * (c[2].x - c[1].x) + t * t * (c[3].x - c[2].x)),
    y: 3 * (u * u * (c[1].y - c[0].y) + 2 * u * t * (c[2].y - c[1].y) + t * t * (c[3].y - c[2].y)),
  };
}
function bezD2(c, t) {
  const u = 1 - t;
  return {
    x: 6 * (u * (c[2].x - 2 * c[1].x + c[0].x) + t * (c[3].x - 2 * c[2].x + c[1].x)),
    y: 6 * (u * (c[2].y - 2 * c[1].y + c[0].y) + t * (c[3].y - 2 * c[2].y + c[1].y)),
  };
}

function chordParams(pts, first, last) {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + dist(pts[i], pts[i - 1]));
  const total = u[u.length - 1] || 1;
  return u.map((v) => v / total);
}

// The cubic from pts[first] to pts[last] with end directions t1 (leaving the
// start) and t2 (leaving the end, backwards), lengths by least squares.
function generate(pts, first, last, u, t1, t2) {
  const p0 = pts[first], p3 = pts[last];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < u.length; i++) {
    const t = u[i], s = 1 - t;
    const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    const a1 = mul(t1, b1), a2 = mul(t2, b2);
    c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2);
    const tmp = sub(pts[first + i], add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(a1, tmp); x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let al = 0, ar = 0;
  if (Math.abs(det) > 1e-12) { al = (x0 * c11 - c01 * x1) / det; ar = (c00 * x1 - x0 * c01) / det; }
  const seg = dist(p0, p3), eps = 1e-6 * seg;
  if (!(al > eps) || !(ar > eps) || al > seg * 4 || ar > seg * 4) al = ar = seg / 3;
  return [p0, add(p0, mul(t1, al)), add(p3, mul(t2, ar)), p3];
}

function worst(pts, first, last, c, u) {
  let max = 0, at = Math.floor((first + last) / 2);
  for (let i = first + 1; i < last; i++) {
    const d = dist(bez(c, u[i - first]), pts[i]);
    if (d > max) { max = d; at = i; }
  }
  return [max, at];
}

function reparam(pts, first, c, u) {
  return u.map((t, i) => {
    const p = pts[first + i], q = bez(c, t), d1 = bezD1(c, t), d2 = bezD2(c, t);
    const diff = sub(q, p);
    const den = dot(d1, d1) + dot(diff, d2);
    if (Math.abs(den) < 1e-12) return t;
    const nt = t - dot(diff, d1) / den;
    return nt < 0 ? 0 : nt > 1 ? 1 : nt;
  });
}

function fitPart(pts, first, last, t1, t2, tol, out, depth) {
  if (last - first === 1) {
    const d = dist(pts[first], pts[last]) / 3;
    out.push([pts[first], add(pts[first], mul(t1, d)), add(pts[last], mul(t2, d)), pts[last]]);
    return;
  }
  let u = chordParams(pts, first, last);
  let c = generate(pts, first, last, u, t1, t2);
  let [err, at] = worst(pts, first, last, c, u);
  if (err <= tol) { out.push(c); return; }
  if (err <= tol * 4) {
    for (let k = 0; k < 12; k++) {
      u = reparam(pts, first, c, u);
      c = generate(pts, first, last, u, t1, t2);
      [err, at] = worst(pts, first, last, c, u);
      if (err <= tol) { out.push(c); return; }
    }
  }
  if (depth > 40) { out.push(c); return; }
  at = Math.max(first + 1, Math.min(last - 1, at));
  let tc = unit(sub(pts[at - 1], pts[at + 1]));
  if (len(tc) < 0.5) tc = unit(sub(pts[at - 1], pts[at]));
  fitPart(pts, first, at, t1, tc, tol, out, depth + 1);
  fitPart(pts, at, last, mul(tc, -1), t2, tol, out, depth + 1);
}

// Cubics [p0, c1, c2, p3] through pts, within tol of every point. t1 and t2
// are the end directions (t2 pointing back into the curve); missing ones
// are taken from the points.
export function fitCurve(pts, tol, t1 = null, t2 = null) {
  const n = pts.length;
  if (n < 2) return [];
  t1 = t1 && len(t1) > EPS ? unit(t1) : unit(sub(pts[1], pts[0]));
  t2 = t2 && len(t2) > EPS ? unit(t2) : unit(sub(pts[n - 2], pts[n - 1]));
  const out = [];
  fitPart(pts, 0, n - 1, t1, t2, Math.max(tol, 1e-4), out, 0);
  return out;
}

// Ramer-Douglas-Peucker: the indices of pts kept within tol, ends included.
export function rdp(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b], d = sub(B, A), l = len(d);
    let max = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const p = pts[i];
      const e = l > EPS ? Math.abs((p.x - A.x) * d.y - (p.y - A.y) * d.x) / l : dist(p, A);
      if (e > max) { max = e; at = i; }
    }
    if (at >= 0 && max > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return [...keep.keys()].filter((i) => keep[i]);
}

// ---------- Simplify ----------

// A run of nodes as cubics (or lines), its first and last anchors kept.
function refitRun(run, tol, straightOnly, t1, t2) {
  const step = Math.max(tol / 2, 0.05);
  const pts = sampleRun(run, step);
  if (pts.length < 2) return null;
  if (pts.length === 2) return [[pts[0], pts[0], pts[1], pts[1]]];
  if (straightOnly) {
    const idx = rdp(pts, tol);
    const out = [];
    for (let k = 0; k + 1 < idx.length; k++) out.push([pts[idx[k]], pts[idx[k]], pts[idx[k + 1]], pts[idx[k + 1]]]);
    return out;
  }
  // A curve that came out as good as straight is a line.
  return fitCurve(pts, tol, t1, t2).map((c) => {
    const d = sub(c[3], c[0]), l = len(d);
    const off = (p) => (l > EPS ? Math.abs((p.x - c[0].x) * d.y - (p.y - c[0].y) * d.x) / l : dist(p, c[0]));
    const along = (p) => (l > EPS ? dot(sub(p, c[0]), d) / (l * l) : 0);
    const flat = off(c[1]) < tol * 0.01 && off(c[2]) < tol * 0.01 && along(c[1]) >= 0 && along(c[2]) <= 1;
    return flat ? [c[0], c[0], c[3], c[3]] : c;
  });
}

// { nodes, closed } with fewer anchors. opts: tolerance (in points, how far
// the result may stray), angle (corners with an inside angle under it are
// kept; 0 keeps none), straight (lines only). The path comes back as it was
// if refitting wouldn't make it lighter.
export function simplifyNodes(nodes, closed, { tolerance = 1, angle = 135, straight: lines = false } = {}) {
  const n = nodes.length;
  if (n < 2 || (!closed && n < 3 && !lines)) return { nodes, closed };
  const corner = nodes.map((_, i) => (!closed && (i === 0 || i === n - 1)) || insideAngle(nodes, i, closed) < angle);
  const fixed = [];
  for (let i = 0; i < n; i++) if (corner[i]) fixed.push(i);
  // Runs between kept anchors; a closed path with none runs round from 0.
  const runs = [];
  if (!closed) for (let k = 0; k + 1 < fixed.length; k++) runs.push([fixed[k], fixed[k + 1]]);
  else if (!fixed.length) runs.push([0, n]);
  else for (let k = 0; k < fixed.length; k++) runs.push([fixed[k], k + 1 < fixed.length ? fixed[k + 1] : fixed[0] + n]);
  const curves = [];
  for (const [a, b] of runs) {
    const run = [];
    for (let i = a; i <= b; i++) run.push(closed ? nodes[i % n] : nodes[i]);
    let t1 = outDir(nodes, a % n, closed), t2 = inDir(nodes, b % n, closed);
    if (closed && !fixed.length) {
      // Round the whole loop: keep the tangent through the seam.
      const din = inDir(nodes, 0, true), dout = outDir(nodes, 0, true);
      const t = din && dout ? unit(add(din, dout)) : dout || din;
      t1 = t; t2 = t;
    }
    const fit = refitRun(run, tolerance, lines, t1, t2 && mul(t2, -1));
    if (!fit) return { nodes, closed };
    curves.push(...fit);
  }
  if (!curves.length) return { nodes, closed };
  // Curves into nodes: each joint takes the in-handle of the curve before it.
  const out = [];
  for (let k = 0; k < curves.length; k++) {
    const [p0, c1, c2, p3] = curves[k];
    if (k === 0) out.push({ x: p0.x, y: p0.y, ix: p0.x, iy: p0.y, ox: c1.x, oy: c1.y });
    else { out[out.length - 1].ox = c1.x; out[out.length - 1].oy = c1.y; }
    out.push({ x: p3.x, y: p3.y, ix: c2.x, iy: c2.y, ox: p3.x, oy: p3.y });
  }
  if (closed) {
    const last = out.pop();
    out[0].ix = last.ix; out[0].iy = last.iy;
  } else {
    // An open path's ends keep the handles that aren't drawn.
    const f = nodes[0], l = nodes[n - 1];
    out[0].ix = out[0].x + (f.ix - f.x); out[0].iy = out[0].y + (f.iy - f.y);
    const z = out[out.length - 1];
    z.ox = z.x + (l.ox - l.x); z.oy = z.y + (l.oy - l.y);
  }
  if (out.length >= n && !lines) return { nodes, closed };
  return { nodes: out.map(clean), closed };
}

const clean = (q) => ({ x: q.x, y: q.y, ix: q.ix, iy: q.iy, ox: q.ox, oy: q.oy });

// How far a path strays from another: the most any point sampled along a
// lies from the polyline sampled along b (both { nodes, closed }).
export function deviation(a, b, step = 0.25) {
  const ring = (p) => (p.closed ? [...p.nodes, p.nodes[0]] : p.nodes);
  const pa = sampleRun(ring(a), step), pb = sampleRun(ring(b), step);
  let max = 0;
  for (const p of pa) {
    let best = Infinity;
    for (let i = 0; i + 1 < pb.length; i++) {
      const A = pb[i], B = pb[i + 1], d = sub(B, A), l2 = dot(d, d);
      const t = l2 > EPS ? Math.max(0, Math.min(1, dot(sub(p, A), d) / l2)) : 0;
      const e = dist(p, add(A, mul(d, t)));
      if (e < best) best = e;
    }
    if (pb.length === 1) best = dist(p, pb[0]);
    if (best > max) max = best;
  }
  return max;
}

// ---------- Average ----------

// Where Average moves points: their mean, on one axis or both ('h' lines them
// up horizontally, so only y changes; 'v' vertically; 'both').
export function averageOf(points) {
  let x = 0, y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  return { x: x / (points.length || 1), y: y / (points.length || 1) };
}
export function averaged(n, mean, axis) {
  const dx = axis === 'h' ? 0 : mean.x - n.x, dy = axis === 'v' ? 0 : mean.y - n.y;
  return { x: n.x + dx, y: n.y + dy, ix: n.ix + dx, iy: n.iy + dy, ox: n.ox + dx, oy: n.oy + dy };
}

// ---------- Smooth tool ----------

// The first and last node of the stretch of nodes (an open run) that near(x, y)
// touches, or null.
function coveredRun(nodes, near) {
  let first = -1, last = -1;
  for (let i = 0; i + 1 < nodes.length; i++) {
    let hit = false;
    for (let k = 0; k <= 8 && !hit; k++) { const q = pointOn(nodes[i], nodes[i + 1], k / 8); hit = near(q.x, q.y); }
    if (!hit) continue;
    if (first < 0) first = i;
    last = i + 1;
  }
  return first < 0 ? null : [first, last];
}

// The subpath with the part near(x, y) touches smoothed: sampled every
// tolerance / 2, evened out over radius three times (its ends stay), fitted
// within tolerance. Null if the brush missed it or there was too little to smooth.
export function smoothStretch(nodes, closed, near, { tolerance = 2, radius = 10 } = {}) {
  if (nodes.length < 2) return null;
  let list = nodes, shift = 0;
  if (closed) {
    shift = nodes.findIndex((q) => !near(q.x, q.y));
    if (shift < 0) return null;
    list = [...nodes.slice(shift), ...nodes.slice(0, shift), nodes[shift]];
  }
  const run = coveredRun(list, near);
  if (!run) return null;
  const [i0, i1] = run;
  const part = list.slice(i0, i1 + 1);
  let pts = sampleRun(part, Math.max(tolerance / 2, 0.05));
  if (pts.length > 4000) pts = pts.filter((_, i) => i % Math.ceil(pts.length / 4000) === 0 || i === pts.length - 1);
  if (pts.length < 3) return null;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i], pts[i - 1]);
  const k = Math.max(1, Math.round(radius / (total / (pts.length - 1) || 1)));
  for (let pass = 0; pass < 3; pass++) {
    const prev = pts;
    pts = prev.map((q, i) => {
      if (i === 0 || i === prev.length - 1) return q;
      const lo = Math.max(0, i - k), hi = Math.min(prev.length - 1, i + k);
      let x = 0, y = 0;
      for (let j = lo; j <= hi; j++) { x += prev[j].x; y += prev[j].y; }
      return { x: x / (hi - lo + 1), y: y / (hi - lo + 1) };
    });
  }
  // The ends keep their direction where the path goes on past them.
  const t1 = i0 > 0 ? outDir(list, i0, false) : null;
  const tIn = i1 < list.length - 1 ? inDir(list, i1, false) : null;
  const curves = fitCurve(pts, tolerance, t1, tIn && mul(tIn, -1));
  if (!curves.length) return null;
  const fitted = [];
  curves.forEach(([p0, c1, c2, p3], k2) => {
    if (k2 === 0) fitted.push({ ...clean(list[i0]), ox: c1.x, oy: c1.y });
    else { fitted[fitted.length - 1].ox = c1.x; fitted[fitted.length - 1].oy = c1.y; }
    fitted.push({ x: p3.x, y: p3.y, ix: c2.x, iy: c2.y, ox: p3.x, oy: p3.y });
  });
  const z = fitted.length - 1;
  fitted[z] = { ...fitted[z], x: list[i1].x, y: list[i1].y, ox: list[i1].ox, oy: list[i1].oy };
  let out = [...list.slice(0, i0), ...fitted, ...list.slice(i1 + 1)];
  if (closed) {
    const last = out.pop();
    out[0] = { ...out[0], ix: last.ix, iy: last.iy };
  }
  return { nodes: out.map(clean), closed };
}

