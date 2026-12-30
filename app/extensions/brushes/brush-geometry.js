// The pure part of brushes: how a brush's artwork is laid along a path. No
// DOM and no app modules, so test/brushes.mjs runs it in Node.
//
// Nodes are { x, y, ix, iy, ox, oy } with absolute handles, as in the
// document. A brush's artwork (an "art") is { w, h, paths: [{ subs: [{
// closed, pts: [x, y, ix, iy, ox, oy, …] }], fill, stroke, sw, rule? }] },
// drawn from x = 0 to w along the path and from y = -h/2 to h/2 across it
// (positive y is to the right of the path's direction, as SVG's y is down).
// What comes out is a list of paths { subs: [{ nodes, closed }], fill,
// stroke, sw, rule?, opacity?, cap? }, where a paint of 'stroke' stands for
// the object's own stroke paint. The image brush gives strips of a picture
// instead (imageSlices).

const cub = (a, b, c, d, t) => { const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; };
const dcub = (a, b, c, d, t) => { const u = 1 - t; return 3 * (u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c)); };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });

function segmentsOf(nodes, closed) {
  const out = [];
  for (let i = 1; i < nodes.length; i++) out.push([nodes[i - 1], nodes[i]]);
  if (closed && nodes.length > 1) out.push([nodes[nodes.length - 1], nodes[0]]);
  return out;
}

// A seeded random number generator (mulberry32): the same seed always gives
// the same numbers, so a scatter brush draws the same every time.
export function seeded(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The path as fine samples with their tangents, for placing things along it:
// { s: [{ x, y, tx, ty, k, u }], total, closed, at(u), nodeU, turn }. u is the
// distance along the path. corners: 'blend' turns the tangent from one side's
// to the other's within half a point either side of a corner, mitred there
// (k: how much further the offset must reach), so artwork bends round it
// joined; 'split' turns it in small steps on the spot (a pen nib turning).
// nodeU[i] is where node i is, turn[i] the angle the path turns there
// (positive turning clockwise on screen).
const EPS = 0.5;
export function track(nodes, closed, { step = 2, corners = 'blend' } = {}) {
  const segs = segmentsOf(nodes, closed);
  if (!segs.length) return null;
  const s = [], turn = new Array(nodes.length).fill(0);
  const sample = (x, y, tx, ty) => ({ x, y, tx, ty, k: 1, u: 0 });
  const push = (x, y, tx, ty) => { const p = sample(x, y, tx, ty); s.push(p); return p; };
  const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) > 2 * EPS;
  // The angle from tangent p's to (tx, ty).
  const angle = (p, tx, ty) => Math.atan2(p.tx * ty - p.ty * tx, p.tx * tx + p.ty * ty);
  // Corner c (a sample) between tangent in (c's own) and out, mitred.
  const mitre = (c, tx, ty) => {
    let mx = c.tx + tx, my = c.ty + ty;
    const l = Math.hypot(mx, my);
    if (l < 1e-9) { mx = -c.ty; my = c.tx; } else { mx /= l; my /= l; }
    c.k = 1 / Math.max(0.25, mx * tx + my * ty);
    c.tx = mx; c.ty = my;
  };
  const turning = (c, a) => {
    const n = Math.ceil(Math.abs(a) / 0.15), a0 = Math.atan2(c.ty, c.tx);
    for (let j = 1; j <= n; j++) push(c.x, c.y, Math.cos(a0 + (a * j) / n), Math.sin(a0 + (a * j) / n));
  };
  segs.forEach(([a, b], j) => {
    const straight = a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
    const est = Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - a.ox, b.iy - a.oy) + Math.hypot(b.x - b.ix, b.y - b.iy);
    const n = straight ? 1 : clamp(Math.ceil(est / step), 2, 256);
    const chord = [b.x - a.x, b.y - a.y];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = straight ? a.x + chord[0] * t : cub(a.x, a.ox, b.ix, b.x, t);
      const y = straight ? a.y + chord[1] * t : cub(a.y, a.oy, b.iy, b.y, t);
      let tx = straight ? chord[0] : dcub(a.x, a.ox, b.ix, b.x, t), ty = straight ? chord[1] : dcub(a.y, a.oy, b.iy, b.y, t);
      if (Math.hypot(tx, ty) < 1e-9) {
        // A handle on its anchor: the direction is where the curve heads next.
        const t2 = t < 0.5 ? t + 0.01 : t - 0.01, sg = t < 0.5 ? 1 : -1;
        tx = sg * (cub(a.x, a.ox, b.ix, b.x, t2) - x); ty = sg * (cub(a.y, a.oy, b.iy, b.y, t2) - y);
        if (Math.hypot(tx, ty) < 1e-12) [tx, ty] = chord;
      }
      const l = Math.hypot(tx, ty) || 1;
      tx /= l; ty /= l;
      if (i === 0 && s.length) {
        // Where two segments meet: the last sample is this node.
        const c = s[s.length - 1], an = angle(c, tx, ty);
        c.node = j;
        turn[j] = an;
        if (Math.abs(an) < 0.03) continue;
        if (corners === 'split') { turning(c, an); continue; }
        const before = s[s.length - 2];
        if (before && far(before, c)) s.splice(s.length - 1, 0, sample(c.x - c.tx * EPS, c.y - c.ty * EPS, c.tx, c.ty));
        mitre(c, tx, ty);
        if (Math.hypot(...chord) > 2 * EPS || !straight) push(x + tx * EPS, y + ty * EPS, tx, ty);
        continue;
      }
      const p = push(x, y, tx, ty);
      if (i === 0) p.node = j;
    }
  });
  if (!closed) s[s.length - 1].node = nodes.length - 1;
  if (closed && s.length > 1) {
    // Round the start: the end comes back to the first node.
    const last = s[s.length - 1], first = s[0], an = angle(last, first.tx, first.ty);
    turn[0] = an;
    if (Math.abs(an) >= 0.03) {
      if (corners === 'split') turning(last, an);
      else {
        if (s.length > 2 && far(first, s[1])) s.splice(1, 0, sample(first.x + first.tx * EPS, first.y + first.ty * EPS, first.tx, first.ty));
        if (far(s[s.length - 2], last)) s.splice(s.length - 1, 0, sample(last.x - last.tx * EPS, last.y - last.ty * EPS, last.tx, last.ty));
        mitre(last, first.tx, first.ty);
        Object.assign(first, { tx: last.tx, ty: last.ty, k: last.k });
      }
    }
  }
  let u = 0;
  s.forEach((p, i) => { if (i) u += Math.hypot(p.x - s[i - 1].x, p.y - s[i - 1].y); p.u = u; });
  const total = u;
  const nodeU = nodes.map((_, i) => (i === 0 ? 0 : total));
  for (const p of s) if (p.node !== undefined && p.node > 0) nodeU[p.node] = p.u;
  const at = (q) => {
    if (closed && total > 0) q = ((q % total) + total) % total;
    const last = s[s.length - 1];
    if (q <= 0 || s.length === 1) { const p = s[0]; return { x: p.x + p.tx * q, y: p.y + p.ty * q, tx: p.tx, ty: p.ty, nx: -p.ty * p.k, ny: p.tx * p.k }; }
    if (q >= total) { const d = q - total; return { x: last.x + last.tx * d, y: last.y + last.ty * d, tx: last.tx, ty: last.ty, nx: -last.ty * last.k, ny: last.tx * last.k }; }
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].u <= q) lo = mid; else hi = mid; }
    const p = s[lo], r = s[hi], span = r.u - p.u, f = span > 0 ? (q - p.u) / span : 0;
    let tx = p.tx + (r.tx - p.tx) * f, ty = p.ty + (r.ty - p.ty) * f;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    const k = p.k + (r.k - p.k) * f;
    return { x: p.x + (r.x - p.x) * f, y: p.y + (r.y - p.y) * f, tx, ty, nx: -ty * k, ny: tx * k };
  };
  return { s, total, closed, at, nodeU, turn };
}

// ---------- artwork ----------

const nodesOf = (pts) => {
  const out = [];
  for (let i = 0; i + 5 < pts.length; i += 6) out.push({ x: pts[i], y: pts[i + 1], ix: pts[i + 2], iy: pts[i + 3], ox: pts[i + 4], oy: pts[i + 5] });
  return out;
};

// An art made from plain paths ({ subs: [{ nodes, closed }], fill, stroke,
// sw, rule }) in document space: moved so it runs from x = 0, centred on y = 0.
export function artFrom(paths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const sp of p.subs) for (const n of sp.nodes) {
    for (const [x, y] of [[n.x, n.y], [n.ix, n.iy], [n.ox, n.oy]]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (!(x1 > x0)) return null;
  const cy = (y0 + y1) / 2, r = (v) => Math.round(v * 1000) / 1000;
  return {
    w: r(x1 - x0), h: r(Math.max(y1 - y0, 0.001)),
    paths: paths.map((p) => ({
      subs: p.subs.map((sp) => ({ closed: !!sp.closed, pts: sp.nodes.flatMap((n) => [n.x - x0, n.y - cy, n.ix - x0, n.iy - cy, n.ox - x0, n.oy - cy].map(r)) })),
      fill: p.fill, stroke: p.stroke, sw: p.sw || 0, ...(p.rule && { rule: p.rule }),
    })),
  };
}

// The art bent along a track: art x maps to u0 + x·sx along it, art y to y·sy
// across. Curves are cut finer first, so they bend smoothly.
// along, if given, maps art x (after flipping) to the distance along instead.
export function bendArt(art, tr, { u0 = 0, sx = 1, sy = 1, flipAlong = false, flipAcross = false, step = 2, along = null } = {}) {
  const X = (x) => (flipAlong ? art.w - x : x), Y = (y) => (flipAcross ? -y : y);
  const map = (x, y) => {
    const p = tr.at(along ? along(X(x)) : u0 + X(x) * sx), v = Y(y) * sy;
    return [p.x + p.nx * v, p.y + p.ny * v];
  };
  return art.paths.map((p) => ({
    ...p, sw: p.sw * Math.abs(sy),
    subs: p.subs.map((sp) => {
      const src = nodesOf(sp.pts), out = [];
      for (const [a, b] of segmentsOf(src, sp.closed)) {
        const xs = [a.x, a.ox, b.ix, b.x];
        const straight = a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
        const reach = (Math.max(...xs) - Math.min(...xs)) * Math.abs(sx);
        const k = clamp(Math.ceil(reach / (step * 1.5)), 1, 64);
        for (let i = 0; i < k; i++) {
          const t0 = i / k, t1 = (i + 1) / k, h = (t1 - t0) / 3;
          // A straight segment is cut evenly (its handles sit on its anchors).
          const P = straight ? (t) => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t] : (t) => [cub(a.x, a.ox, b.ix, b.x, t), cub(a.y, a.oy, b.iy, b.y, t)];
          const D = straight ? () => [b.x - a.x, b.y - a.y] : (t) => [dcub(a.x, a.ox, b.ix, b.x, t), dcub(a.y, a.oy, b.iy, b.y, t)];
          const [p0, p3, d0, d3] = [P(t0), P(t1), D(t0), D(t1)];
          const c1 = map(p0[0] + d0[0] * h, p0[1] + d0[1] * h), c2 = map(p3[0] - d3[0] * h, p3[1] - d3[1] * h);
          const q0 = map(...p0), q3 = map(...p3);
          if (!out.length) out.push({ x: q0[0], y: q0[1], ix: q0[0], iy: q0[1], ox: c1[0], oy: c1[1] });
          else { out[out.length - 1].ox = c1[0]; out[out.length - 1].oy = c1[1]; }
          out.push({ x: q3[0], y: q3[1], ix: c2[0], iy: c2[1], ox: q3[0], oy: q3[1] });
        }
      }
      if (!out.length) { const q = map(src[0]?.x || 0, src[0]?.y || 0); out.push(node(q[0], q[1])); }
      if (sp.closed && out.length > 1) { const last = out.pop(); out[0].ix = last.ix; out[0].iy = last.iy; }
      return { nodes: out, closed: sp.closed };
    }),
  }));
}

// The art under an affine matrix [a, b, c, d, e, f] (curves stay exact).
export function placeArt(art, m) {
  const f = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  return art.paths.map((p) => ({
    ...p, sw: p.sw * scale,
    subs: p.subs.map((sp) => ({
      closed: sp.closed,
      nodes: nodesOf(sp.pts).map((n) => {
        const [x, y] = f(n.x, n.y), [ix, iy] = f(n.ix, n.iy), [ox, oy] = f(n.ox, n.oy);
        return { x, y, ix, iy, ox, oy };
      }),
    })),
  }));
}

// The matrix that puts an art's centre (w/2, 0) at (x, y), turned by angle
// (radians) and scaled by s along and t across.
export function placing(art, x, y, angle, s, t = s, flipAlong = false, flipAcross = false) {
  const c = Math.cos(angle), n = Math.sin(angle), fa = flipAlong ? -1 : 1, fc = flipAcross ? -1 : 1;
  const a = c * s * fa, b = n * s * fa, cc = -n * t * fc, d = c * t * fc;
  return [a, b, cc, d, x - a * (art.w / 2), y - b * (art.w / 2)];
}

// ---------- the kinds ----------

// Art brush: the art stretched along the whole path (or scaled evenly), its
// width the stroke weight times width%. Between guides: the art before the
// start guide and after the end guide (guides: [from the left, from the
// right]) keeps its proportions, and only the part between stretches.
export function artBrush(sub, b, sw) {
  const tr = track(sub.nodes, sub.closed);
  if (!tr || !(tr.total > 0) || !b.art) return [];
  // In proportion, the art is scaled evenly to the path's length.
  const sx = tr.total / b.art.w, sy = sw * (b.width / 100) * (b.stretch === 'proportional' ? sx : 1);
  return bendArt(b.art, tr, { sx, sy, flipAlong: b.flipAlong, flipAcross: b.flipAcross, along: b.stretch === 'guides' ? guided(b.art.w, b.guides, sy, tr.total) : null });
}

// Art x to the distance along a path total long, for Stretch Between Guides.
// When the ends alone are longer than the path, everything shrinks to fit.
export function guided(w, guides, s, total) {
  const g0 = Math.max(0, guides?.[0] || 0), g1 = Math.max(0, guides?.[1] || 0);
  const mid = w - g0 - g1;
  if (!(mid > 1e-6)) return (x) => (x / w) * total;
  const ends = (g0 + g1) * s;
  if (ends >= total) return (x) => (x / w) * total;
  const k = (total - ends) / mid;
  return (x) => (x <= g0 ? x * s : x >= w - g1 ? total - (w - x) * s : g0 * s + (x - g0) * k);
}

// Where a scatter brush's copies go: [{ x, y, angle, scale }]. Each copy
// takes four numbers from the seeded random, used or not, so changing one
// setting doesn't move the rest.
export function scatterPlaces(tr, b, sw) {
  const rnd = seeded(b.seed), out = [];
  const pick = (r, [lo, hi]) => lo + (hi - lo) * r;
  const span = Math.max(b.art.w, b.art.h);
  for (let u = 0; out.length < 4000;) {
    if (tr.closed ? u >= tr.total - 1e-6 : u > tr.total + 1e-6) break;
    const [r1, r2, r3, r4] = [rnd(), rnd(), rnd(), rnd()];
    const s = (pick(r1, b.size) / 100) * sw;
    const off = (pick(r3, b.scatter) / 100) * b.art.h * s;
    const rot = (pick(r4, b.rotation) * Math.PI) / 180;
    const p = tr.at(u);
    const base = b.relative === 'page' ? 0 : Math.atan2(p.ty, p.tx);
    out.push({ x: p.x - p.ty * off, y: p.y + p.tx * off, angle: base + rot, scale: s });
    const stepBy = span * s * (pick(r2, b.spacing) / 100);
    if (!(stepBy > 1e-3)) break;
    u += stepBy;
  }
  return out;
}

export function scatterBrush(sub, b, sw) {
  const tr = track(sub.nodes, sub.closed);
  if (!tr || !b.art) return [];
  return scatterPlaces(tr, b, sw).flatMap((c) => placeArt(b.art, placing(b.art, c.x, c.y, c.angle, c.scale)));
}

// How tiles fit a stretch of path R long with tiles w long: { n, len, gap }
// (len: each tile's length on the path). stretch: n whole tiles stretched or
// squeezed to fill it; space: as many as fit at their size, spaced evenly.
export function fitTiles(R, w, fit = 'stretch') {
  if (!(R > 0) || !(w > 0)) return { n: 0, len: 0, gap: 0 };
  if (fit === 'space') {
    const n = Math.floor(R / w + 1e-9);
    if (n >= 1) return { n, len: w, gap: (R - n * w) / n };
  }
  const n = Math.max(1, Math.round(R / w));
  return { n, len: R / n, gap: 0 };
}

// A pattern brush's plan along a track: [{ tile, u0, len } (bent along the
// path) or { tile, x, y, angle } (a corner, placed whole)]. Corners are the
// nodes where the path turns more than about 11°, outer where it turns
// clockwise on screen (the tiles' tops are on the left of the path).
export function patternPlan(tr, nodes, closed, b, sw) {
  const t = b.tiles, f = sw * (b.scale / 100), out = [];
  const len = (k) => (t[k] ? t[k].w * f : 0);
  const corners = [];
  nodes.forEach((n, i) => {
    if ((!closed && (i === 0 || i === nodes.length - 1)) || Math.abs(tr.turn[i]) < 0.2) return;
    const kind = tr.turn[i] > 0 ? 'outer' : 'inner';
    corners.push({ i, u: tr.nodeU[i], kind, half: t[kind] ? len(kind) / 2 : 0 });
  });
  corners.sort((a, b2) => a.u - b2.u);
  for (const c of corners) {
    if (!t[c.kind]) continue;
    // Turned to the way the path comes into the corner.
    const n = nodes[c.i], prev = nodes[(c.i - 1 + nodes.length) % nodes.length];
    let dx = n.x - n.ix, dy = n.y - n.iy;
    if (Math.hypot(dx, dy) < 1e-9) { dx = n.x - prev.ox; dy = n.y - prev.oy; }
    if (Math.hypot(dx, dy) < 1e-9) { dx = n.x - prev.x; dy = n.y - prev.y; }
    out.push({ tile: c.kind, x: n.x, y: n.y, angle: Math.atan2(dy, dx) });
  }
  const runs = [];
  if (closed) {
    if (!corners.length) runs.push([0, tr.total]);
    else corners.forEach((c, j) => {
      const next = corners[(j + 1) % corners.length];
      runs.push([c.u + c.half, (j + 1 < corners.length ? next.u : next.u + tr.total) - next.half]);
    });
  } else {
    const s0 = len('start'), e0 = len('end');
    if (t.start) out.push({ tile: 'start', u0: 0, len: s0 });
    if (t.end) out.push({ tile: 'end', u0: tr.total - e0, len: e0 });
    const stops = [{ u: s0, half: 0 }, ...corners, { u: tr.total - e0, half: 0 }];
    for (let j = 0; j + 1 < stops.length; j++) runs.push([stops[j].u + stops[j].half, stops[j + 1].u - stops[j + 1].half]);
  }
  if (t.side) {
    const w = len('side');
    for (const [a, z] of runs) {
      const { n, len: L, gap } = fitTiles(z - a, w, b.fit);
      for (let i = 0; i < n; i++) out.push({ tile: 'side', u0: a + gap / 2 + i * (L + gap), len: L });
    }
  }
  return out;
}

export function patternBrush(sub, b, sw) {
  const tr = track(sub.nodes, sub.closed);
  if (!tr || !(tr.total > 0)) return [];
  const f = sw * (b.scale / 100);
  return patternPlan(tr, sub.nodes, sub.closed, b, sw).flatMap((piece) => {
    const art = b.tiles[piece.tile];
    if (!art) return [];
    if (piece.u0 === undefined) return placeArt(art, placing(art, piece.x, piece.y, piece.angle, f, f, b.flipAlong, b.flipAcross));
    return bendArt(art, tr, { u0: piece.u0, sx: piece.len / art.w, sy: f, flipAlong: b.flipAlong, flipAcross: b.flipAcross });
  });
}

// A path of a single point: one dab. The calligraphic nib as it is, else a
// round dot as wide as the stroke. An exclamation mark's dot is often one, and
// drew nothing until 2026-12-23.
export function dab(p, b, sw) {
  const nib = b.kind === 'calligraphic';
  const rx = Math.max(0.01, nib ? (b.size * sw) / 2 : sw / 2), ry = nib ? Math.max(rx * 0.01, (rx * b.roundness) / 100) : rx;
  const th = nib ? (b.angle * Math.PI) / 180 : 0, c = Math.cos(th), s = Math.sin(th), K = 0.5522847498307936;
  const at = (x, y) => [p.x + c * x * rx - s * y * ry, p.y + s * x * rx + c * y * ry];
  const nodes = [[0, -1, -K, -1, K, -1], [1, 0, 1, -K, 1, K], [0, 1, K, 1, -K, 1], [-1, 0, -1, K, -1, -K]].map(([x, y, ix, iy, ox, oy]) => {
    const [n, i, o] = [at(x, y), at(ix, iy), at(ox, oy)];
    return { x: n[0], y: n[1], ix: i[0], iy: i[1], ox: o[0], oy: o[1] };
  });
  return { subs: [{ nodes, closed: true }], fill: 'stroke', stroke: 'none', sw: 0 };
}

// Calligraphic brush: the outline an oval nib (size × roundness%, turned to
// angle) sweeps along the path, as subpaths to fill with nonzero winding.
export function calligraphicOutline(nodes, closed, b, sw) {
  const a = Math.max(0.01, (b.size * sw) / 2), bb = Math.max(a * 0.01, (a * b.roundness) / 100);
  const tr = track(nodes, closed, { step: clamp(a / 2, 0.5, 2), corners: 'split' });
  if (!tr || tr.s.length < 2) return [];
  const th = (b.angle * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const toWorld = (qx, qy) => [c * qx - s * qy, s * qx + c * qy];
  // The nib's furthest point in direction (nx, ny).
  const support = (nx, ny) => {
    const px = c * nx + s * ny, py = -s * nx + c * ny;
    const h = Math.sqrt(a * a * px * px + bb * bb * py * py) || 1e-9;
    return toWorld((a * a * px) / h, (bb * bb * py) / h);
  };
  const left = [], right = [];
  for (const p of tr.s) {
    const [dx, dy] = support(-p.ty, p.tx);
    left.push(node(p.x + dx, p.y + dy));
    right.push(node(p.x - dx, p.y - dy));
  }
  if (closed) return [{ nodes: left, closed: true }, { nodes: right.reverse(), closed: true }];
  // Round ends: half the nib, from one side to the other round the front (or back).
  const cap = (p, forward) => {
    const [dx, dy] = support(-p.ty, p.tx);
    const qx = c * dx + s * dy, qy = -s * dx + c * dy;
    const f0 = Math.atan2(qy / bb, qx / a);
    const at = (f) => toWorld(a * Math.cos(f), bb * Math.sin(f));
    const mid = at(f0 - Math.PI / 2), dir = forward ? 1 : -1;
    const sign = (mid[0] * p.tx + mid[1] * p.ty) * dir > 0 ? -1 : 1;
    const pts = [];
    for (let j = 1; j < 12; j++) {
      const [x, y] = at(f0 + (sign * Math.PI * j) / 12);
      pts.push(node(p.x + x, p.y + y));
    }
    return forward ? pts : pts.reverse();
  };
  const first = tr.s[0], last = tr.s[tr.s.length - 1];
  return [{ nodes: [...left, ...cap(last, true), ...right.reverse(), ...cap(first, false)], closed: true }];
}

// ---------- bristle ----------

// Bristle brush: many thin see-through strokes (bristles) side by side across
// the brush's width, each with a little wobble and shorter towards the edges
// as the tip shape says. b: { shape, size (mm), length, density, thickness,
// opacity, stiffness (all %), seed }. Seeded, so it draws the same each time.
export const BRISTLE_SHAPES = ['round-point', 'round-blunt', 'round-curve', 'round-angle', 'flat-point', 'flat-blunt', 'flat-curve', 'flat-angle', 'fan'];
const MM = 72 / 25.4;
export const MAX_BRISTLES = 80;

// The bristles: { W (the brush's width), list: [{ a (across, -1 to 1), w
// (weight), o (opacity), s, e (how far into the taper it starts and ends,
// 0 to 1), amp, f1, p1, f2, p2 (its wobble) }] }. Each bristle takes eight
// numbers from the seeded random, so changing one setting moves nothing else.
export function bristleSet(b, sw) {
  const W = Math.max(0.05, (b.size ?? 3) * MM * sw);
  const n = clamp(Math.round(6 + (b.density ?? 20) * 0.74), 6, MAX_BRISTLES);
  const [form, tip] = b.shape === 'fan' ? ['fan', 'fan'] : String(b.shape || 'round-point').split('-');
  const rnd = seeded(b.seed || 1), list = [];
  const stiff = (b.stiffness ?? 50) / 100, thick = (b.thickness ?? 50) / 100, paint = (b.opacity ?? 75) / 100;
  for (let i = 0; i < n; i++) {
    const r = Array.from({ length: 8 }, rnd);
    let a = -1 + (2 * (i + 0.5 + (r[0] - 0.5) * 0.7)) / n;
    if (i === 0) a = -1; else if (i === n - 1) a = 1;
    a = clamp(a, -1, 1);
    const edge = Math.abs(a);
    let o = paint * (0.45 + 0.55 * r[1]);
    if (form === 'round') o *= 0.35 + 0.65 * Math.sqrt(1 - a * a);
    let w = (W / n) * (0.5 + 2.5 * thick) * (0.7 + 0.6 * r[2]);
    if (form === 'fan') w *= 0.6 + 0.4 * (1 - edge);
    const prof = tip === 'point' ? edge ** 1.3 : tip === 'blunt' ? 0.12 * edge : tip === 'curve' ? 1 - Math.sqrt(1 - a * a) : tip === 'fan' ? 0.3 * edge : null;
    const s = (prof ?? (1 + a) / 2) + r[3] * 0.18, e = (prof ?? (1 - a) / 2) + r[4] * 0.18;
    const amp = W * 0.05 * (1.2 - stiff), lam = Math.max(W * 3, 6);
    list.push({ a, w: Math.max(0.08, w), o: clamp(o, 0.02, 1), s, e, amp, f1: ((0.6 + r[5]) * 2 * Math.PI) / lam, p1: r[6] * 2 * Math.PI, f2: ((1.7 + r[7]) * 2 * Math.PI) / lam, p2: r[5] * 2 * Math.PI });
  }
  return { W, list };
}

// Points as a smooth path through them (Catmull-Rom as Béziers).
function smoothThrough(pts) {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], c = pts[Math.min(pts.length - 1, i + 1)];
    const tx = (c[0] - a[0]) / 6, ty = (c[1] - a[1]) / 6;
    return { x: p[0], y: p[1], ix: p[0] - tx, iy: p[1] - ty, ox: p[0] + tx, oy: p[1] + ty };
  });
}

// Where each bristle runs: [{ pts: [[x, y]…], w, o }], at most about 160
// points a bristle.
export function bristleLines(sub, b, sw) {
  const tr = track(sub.nodes, sub.closed);
  if (!tr || !(tr.total > 0)) return [];
  const { W, list } = bristleSet(b, sw);
  const T = Math.min(W * ((b.length ?? 150) / 100) * 0.9, tr.total * 0.45);
  const step = Math.max(1.5, tr.total / 160);
  return list.map((br) => {
    const d0 = br.s * T, d1 = tr.total - br.e * T;
    if (!(d1 - d0 > 0.2)) return null;
    const k = Math.max(2, Math.ceil((d1 - d0) / step)), pts = [];
    for (let j = 0; j <= k; j++) {
      const d = d0 + ((d1 - d0) * j) / k, p = tr.at(d);
      const off = (br.a * W) / 2 + br.amp * (Math.sin(br.f1 * d + br.p1) + 0.5 * Math.sin(br.f2 * d + br.p2));
      pts.push([p.x + p.nx * off, p.y + p.ny * off]);
    }
    return { pts, w: br.w, o: br.o };
  }).filter(Boolean);
}

export function bristleBrush(sub, b, sw) {
  return bristleLines(sub, b, sw).map((l) => ({ subs: [{ nodes: smoothThrough(l.pts), closed: false }], fill: 'none', stroke: 'stroke', sw: l.w, opacity: l.o, cap: 'round' }));
}

// ---------- image ----------

// Image brush: a picture (b.w by b.h points at a stroke of 1) laid along the
// path as strips, each drawn whole under its own affine matrix and clipped to
// its piece of the band. fit: 'stretch' (the picture once, along the whole
// path), 'proportional' (once, scaled evenly to the path's length, as the art
// brush does) or 'tile' (repeated at its proportions, as many whole copies as
// fit, stretched a little to fill). Strips are about step points long.
// Gives { H, slices: [{ tile, f0, f1, m, quad }] }: f0..f1 is the strip of the
// picture's width (0 to 1), m maps the picture's unit square (x right, y down)
// so that strip lies on its piece, and quad is that piece's outline (four
// points), reaching a hair into the next so no seam shows between them.
export const MAX_SLICES = 800;
export function imageSlices(tr, b, sw, { step = 4 } = {}) {
  const total = tr?.total;
  let H = b.h * sw * ((b.width ?? 100) / 100);
  if (b.fit === 'proportional') H *= total / b.w;
  if (!(total > 0) || !(H > 0) || !(b.w > 0) || !(b.h > 0)) return { H: 0, slices: [] };
  const tiles = [];
  if (b.fit === 'tile') {
    const n = clamp(Math.round(total / ((b.w * H) / b.h)), 1, MAX_SLICES);
    for (let i = 0; i < n; i++) tiles.push([(i * total) / n, ((i + 1) * total) / n]);
  } else tiles.push([0, total]);
  const per = clamp(Math.ceil(total / Math.max(step, total / MAX_SLICES) / tiles.length), 1, MAX_SLICES);
  const top = b.flipAcross ? H / 2 : -H / 2, slices = [];
  const along = (t, f) => t[0] + (b.flipAlong ? 1 - f : f) * (t[1] - t[0]);
  const norm = (p) => { const l = Math.hypot(p.nx, p.ny) || 1; return [p.nx / l, p.ny / l, l]; };
  tiles.forEach((t, ti) => {
    for (let i = 0; i < per; i++) {
      const f0 = i / per, f1 = (i + 1) / per;
      const da = along(t, f0), db = along(t, f1);
      const P0 = tr.at(da), P1 = tr.at(db), Pm = norm(tr.at((da + db) / 2));
      const A = [P0.x + Pm[0] * top, P0.y + Pm[1] * top], B = [P1.x + Pm[0] * top, P1.y + Pm[1] * top];
      const C = [P0.x - Pm[0] * top, P0.y - Pm[1] * top];
      const df = f1 - f0, a = (B[0] - A[0]) / df, bb = (B[1] - A[1]) / df;
      const m = [a, bb, C[0] - A[0], C[1] - A[1], A[0] - f0 * a, A[1] - f0 * bb];
      // The piece: each end square to the path there (mitred at corners), the
      // far end pushed on a little the way the strip runs.
      const last = ti === tiles.length - 1 && i === per - 1, dir = Math.sign(db - da) || 1;
      const ov = last ? 0 : 0.15 * dir;
      const e1 = { x: P1.x + P1.tx * ov, y: P1.y + P1.ty * ov };
      const quad = [
        [P0.x + P0.nx * top, P0.y + P0.ny * top], [e1.x + P1.nx * top, e1.y + P1.ny * top],
        [e1.x - P1.nx * top, e1.y - P1.ny * top], [P0.x - P0.nx * top, P0.y - P0.ny * top],
      ];
      slices.push({ tile: ti, f0, f1, m, quad });
    }
  });
  return { H, slices };
}

// ---------- colours ----------

// Tints: black in the art becomes the stroke colour, white stays white and
// the greys between are tints of it.
export function tint(hex, base) {
  if (!/^#[0-9a-f]{6}$/i.test(hex) || !/^#[0-9a-f]{6}$/i.test(base)) return hex;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const src = rgb(hex), to = rgb(base);
  const k = 1 - (0.299 * src[0] + 0.587 * src[1] + 0.114 * src[2]) / 255;
  return `#${to.map((v) => Math.round(255 + (v - 255) * k).toString(16).padStart(2, '0')).join('')}`;
}

// ---------- all together ----------

// The paths a brush draws for a path's subpaths ([{ nodes, closed }]) at
// stroke weight sw. base: the stroke colour tints are made from.
export function brushPaths(subs, b, sw, base) {
  const out = [];
  for (const sub of subs) {
    if (!sub.nodes.length) continue;
    if (sub.nodes.length < 2) { out.push(dab(sub.nodes[0], b, sw)); continue; }
    if (b.kind === 'calligraphic') {
      const outline = calligraphicOutline(sub.nodes, sub.closed, b, sw);
      if (outline.length) out.push({ subs: outline, fill: 'stroke', stroke: 'none', sw: 0 });
    } else if (b.kind === 'art') out.push(...artBrush(sub, b, sw));
    else if (b.kind === 'scatter') out.push(...scatterBrush(sub, b, sw));
    else if (b.kind === 'pattern') out.push(...patternBrush(sub, b, sw));
    else if (b.kind === 'bristle') out.push(...bristleBrush(sub, b, sw));
  }
  if (b.colorize === 'tints' && base) {
    for (const p of out) {
      if (p.fill !== 'none' && p.fill !== 'stroke') p.fill = tint(p.fill, base);
      if (p.stroke !== 'none' && p.stroke !== 'stroke') p.stroke = tint(p.stroke, base);
    }
  }
  return out;
}

// SVG path data for subpaths.
const num = (v) => String(Math.round(v * 100) / 100);
export function pathD(subs) {
  let d = '';
  for (const { nodes, closed } of subs) {
    if (!nodes.length) continue;
    d += `M${num(nodes[0].x)} ${num(nodes[0].y)}`;
    const segs = segmentsOf(nodes, closed);
    for (const [a, b] of segs) {
      if (a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y) d += `L${num(b.x)} ${num(b.y)}`;
      else d += `C${num(a.ox)} ${num(a.oy)} ${num(b.ix)} ${num(b.iy)} ${num(b.x)} ${num(b.y)}`;
    }
    if (closed) d += 'Z';
  }
  return d;
}
