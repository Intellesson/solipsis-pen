// Potrace, Peter Selinger's algorithm for tracing a bitmap into smooth closed
// curves (https://potrace.sourceforge.net), as an ES module with no
// dependencies, for Vecta's Image Trace (app/js/trace-core.js).
//
// Adapted from node-potrace 2.1.8 (https://github.com/tooolbox/node-potrace),
// a fork of kilobtye's potrace.js (https://github.com/kilobtye/potrace), which
// is a port of Potrace 1.x. GPL-2.0: see licenses/potrace.txt.
//
// Changes from node-potrace: image loading (Jimp), thresholding and SVG output
// are gone; the input is a bitmap of 0/1 bytes and the output is the curves.
// The sign of a path is read from the original bitmap, as Potrace does (the
// port read it from the working copy, so holes were never reversed). Pixels
// outside the bitmap count as white (the port wrapped x = width onto the next
// row). The bitmap is a typed array and paths keep their points in plain
// arrays of numbers, which is several times quicker on big pictures.

const mod = (a, n) => (a >= n ? a % n : a >= 0 ? a : n - 1 - ((-1 - a) % n));
const sign = (i) => (i > 0 ? 1 : i < 0 ? -1 : 0);
const xprod = (p1, p2) => p1.x * p2.y - p1.y * p2.x;
const cyclic = (a, b, c) => (a <= c ? a <= b && b < c : a <= b || b < c);
const interval = (l, a, b) => ({ x: a.x + l * (b.x - a.x), y: a.y + l * (b.y - a.y) });
const dpara = (p0, p1, p2) => (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
const cprod = (p0, p1, p2, p3) => (p1.x - p0.x) * (p3.y - p2.y) - (p3.x - p2.x) * (p1.y - p0.y);
const iprod = (p0, p1, p2) => (p1.x - p0.x) * (p2.x - p0.x) + (p1.y - p0.y) * (p2.y - p0.y);
const iprod1 = (p0, p1, p2, p3) => (p1.x - p0.x) * (p3.x - p2.x) + (p1.y - p0.y) * (p3.y - p2.y);
const ddist = (p, q) => Math.sqrt((p.x - q.x) * (p.x - q.x) + (p.y - q.y) * (p.y - q.y));
function ddenom(p0, p2) {
  const ry = sign(p2.x - p0.x), rx = -sign(p2.y - p0.y);
  return ry * (p2.x - p0.x) - rx * (p2.y - p0.y);
}
function quadform(Q, w) {
  const v = [w.x, w.y, 1];
  let sum = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) sum += v[i] * Q[i * 3 + j] * v[j];
  return sum;
}
function bezier(t, p0, p1, p2, p3) {
  const s = 1 - t;
  return {
    x: s * s * s * p0.x + 3 * (s * s * t) * p1.x + 3 * (t * t * s) * p2.x + t * t * t * p3.x,
    y: s * s * s * p0.y + 3 * (s * s * t) * p1.y + 3 * (t * t * s) * p2.y + t * t * t * p3.y,
  };
}
function tangent(p0, p1, p2, p3, q0, q1) {
  const A = cprod(p0, p1, q0, q1), B = cprod(p1, p2, q0, q1), C = cprod(p2, p3, q0, q1);
  const a = A - 2 * B + C, b = -2 * A + 2 * B, c = A, d = b * b - 4 * a * c;
  if (a === 0 || d < 0) return -1;
  const s = Math.sqrt(d), r1 = (-b + s) / (2 * a), r2 = (-b - s) / (2 * a);
  if (r1 >= 0 && r1 <= 1) return r1;
  if (r2 >= 0 && r2 <= 1) return r2;
  return -1;
}

// ---------- decomposing the bitmap into paths ----------

// bits: Uint8Array of width * height, 1 for black. It is not changed.
// Returns the boundary paths of the black areas and their holes, each
// { sign, pt: [{x, y}], area, ... }, leaving out those of turdSize pixels or less.
function bmToPathlist(bits, width, height, turdSize, turnPolicy, box) {
  const bm = bits.slice();   // the working copy, flipped inside each path found
  const at = (x, y) => (x >= 0 && y >= 0 && x < width && y < height ? bm[y * width + x] : 0);
  const out = [];
  const x0 = box ? box.x0 : 0, x1 = box ? box.x1 : width, y0 = box ? box.y0 : 0, y1 = box ? box.y1 : height;

  function majority(x, y) {
    for (let i = 2; i < 5; i++) {
      let ct = 0;
      for (let a = -i + 1; a <= i - 1; a++) {
        ct += at(x + a, y + i - 1) ? 1 : -1;
        ct += at(x + i - 1, y + a - 1) ? 1 : -1;
        ct += at(x + a - 1, y - i) ? 1 : -1;
        ct += at(x - i, y + a) ? 1 : -1;
      }
      if (ct > 0) return 1;
      if (ct < 0) return 0;
    }
    return 0;
  }

  function findPath(sx, sy, sgn) {
    const pt = [];
    let x = sx, y = sy, dirx = 0, diry = 1, area = 0, maxX = -Infinity;
    for (;;) {
      pt.push({ x, y });
      if (x > maxX) maxX = x;
      x += dirx;
      y += diry;
      area -= x * diry;
      if (x === sx && y === sy) break;
      const l = at(x + (dirx + diry - 1) / 2, y + (diry - dirx - 1) / 2);
      const r = at(x + (dirx - diry - 1) / 2, y + (diry + dirx - 1) / 2);
      let tmp;
      if (r && !l) {
        if (turnPolicy === 'right' || (turnPolicy === 'black' && sgn === '+') || (turnPolicy === 'white' && sgn === '-')
          || (turnPolicy === 'majority' && majority(x, y)) || (turnPolicy === 'minority' && !majority(x, y))) {
          tmp = dirx; dirx = -diry; diry = tmp;
        } else {
          tmp = dirx; dirx = diry; diry = -tmp;
        }
      } else if (r) {
        tmp = dirx; dirx = -diry; diry = tmp;
      } else if (!l) {
        tmp = dirx; dirx = diry; diry = -tmp;
      }
    }
    return { sign: sgn, pt, len: pt.length, area, maxX };
  }

  // Flips every pixel inside the path, so what is left to find is outside it
  // (and its holes come up as black).
  function xorPath(path) {
    let y1 = path.pt[0].y;
    const maxX = path.maxX;
    for (let i = 1; i < path.len; i++) {
      const { x, y } = path.pt[i];
      if (y !== y1) {
        const row = (y1 < y ? y1 : y) * width;
        for (let j = x; j < maxX; j++) bm[row + j] ^= 1;
        y1 = y;
      }
    }
  }

  for (let y = y0; y < y1; y++) {
    let i = y * width + x0;
    for (let x = x0; x < x1; x++, i++) {
      if (!bm[i]) continue;
      const path = findPath(x, y, bits[i] ? '+' : '-');
      xorPath(path);
      if (path.area > turdSize) out.push(path);
    }
  }
  return out;
}

// ---------- from a path to a polygon, then to curves ----------

function calcSums(path) {
  path.x0 = path.pt[0].x;
  path.y0 = path.pt[0].y;
  const n = path.len, s = new Float64Array((n + 1) * 5);
  for (let i = 0; i < n; i++) {
    const x = path.pt[i].x - path.x0, y = path.pt[i].y - path.y0, a = i * 5, b = a + 5;
    s[b] = s[a] + x;
    s[b + 1] = s[a + 1] + y;
    s[b + 2] = s[a + 2] + x * y;
    s[b + 3] = s[a + 3] + x * x;
    s[b + 4] = s[a + 4] + y * y;
  }
  path.sums = s;   // per point: x, y, xy, x2, y2
}

function calcLon(path) {
  const n = path.len, pt = path.pt, pivk = new Int32Array(n), nc = new Int32Array(n), ct = [0, 0, 0, 0];
  path.lon = new Int32Array(n);
  const constraint = [{ x: 0, y: 0 }, { x: 0, y: 0 }], cur = { x: 0, y: 0 }, off = { x: 0, y: 0 }, dk = { x: 0, y: 0 };
  let k = 0;
  for (let i = n - 1; i >= 0; i--) {
    if (pt[i].x !== pt[k].x && pt[i].y !== pt[k].y) k = i + 1;
    nc[i] = k;
  }
  for (let i = n - 1; i >= 0; i--) {
    ct[0] = ct[1] = ct[2] = ct[3] = 0;
    let dir = (3 + 3 * (pt[mod(i + 1, n)].x - pt[i].x) + (pt[mod(i + 1, n)].y - pt[i].y)) / 2;
    ct[dir]++;
    constraint[0].x = constraint[0].y = constraint[1].x = constraint[1].y = 0;
    k = nc[i];
    let k1 = i, foundk = 0;
    for (;;) {
      foundk = 0;
      dir = (3 + 3 * sign(pt[k].x - pt[k1].x) + sign(pt[k].y - pt[k1].y)) / 2;
      ct[dir]++;
      if (ct[0] && ct[1] && ct[2] && ct[3]) {
        pivk[i] = k1;
        foundk = 1;
        break;
      }
      cur.x = pt[k].x - pt[i].x;
      cur.y = pt[k].y - pt[i].y;
      if (xprod(constraint[0], cur) < 0 || xprod(constraint[1], cur) > 0) break;
      if (Math.abs(cur.x) > 1 || Math.abs(cur.y) > 1) {
        off.x = cur.x + (cur.y >= 0 && (cur.y > 0 || cur.x < 0) ? 1 : -1);
        off.y = cur.y + (cur.x <= 0 && (cur.x < 0 || cur.y < 0) ? 1 : -1);
        if (xprod(constraint[0], off) >= 0) { constraint[0].x = off.x; constraint[0].y = off.y; }
        off.x = cur.x + (cur.y <= 0 && (cur.y < 0 || cur.x < 0) ? 1 : -1);
        off.y = cur.y + (cur.x >= 0 && (cur.x > 0 || cur.y < 0) ? 1 : -1);
        if (xprod(constraint[1], off) <= 0) { constraint[1].x = off.x; constraint[1].y = off.y; }
      }
      k1 = k;
      k = nc[k1];
      if (!cyclic(k, i, k1)) break;
    }
    if (foundk === 0) {
      dk.x = sign(pt[k].x - pt[k1].x);
      dk.y = sign(pt[k].y - pt[k1].y);
      cur.x = pt[k1].x - pt[i].x;
      cur.y = pt[k1].y - pt[i].y;
      const a = xprod(constraint[0], cur), b = xprod(constraint[0], dk), c = xprod(constraint[1], cur), d = xprod(constraint[1], dk);
      let j = 10000000;
      if (b < 0) j = Math.floor(a / -b);
      if (d > 0) j = Math.min(j, Math.floor(-c / d));
      pivk[i] = mod(k1 + j, n);
    }
  }
  let j = pivk[n - 1];
  path.lon[n - 1] = j;
  for (let i = n - 2; i >= 0; i--) {
    if (cyclic(i + 1, pivk[i], j)) j = pivk[i];
    path.lon[i] = j;
  }
  for (let i = n - 1; cyclic(mod(i + 1, n), j, path.lon[i]); i--) path.lon[i] = j;
}

function penalty3(path, i, j) {
  const n = path.len, pt = path.pt, s = path.sums;
  let r = 0;
  if (j >= n) { j -= n; r = 1; }
  const J = (j + 1) * 5, I = i * 5, N = n * 5;
  let x, y, xy, x2, y2, k;
  if (r === 0) {
    x = s[J] - s[I]; y = s[J + 1] - s[I + 1]; xy = s[J + 2] - s[I + 2]; x2 = s[J + 3] - s[I + 3]; y2 = s[J + 4] - s[I + 4];
    k = j + 1 - i;
  } else {
    x = s[J] - s[I] + s[N]; y = s[J + 1] - s[I + 1] + s[N + 1]; xy = s[J + 2] - s[I + 2] + s[N + 2];
    x2 = s[J + 3] - s[I + 3] + s[N + 3]; y2 = s[J + 4] - s[I + 4] + s[N + 4];
    k = j + 1 - i + n;
  }
  const px = (pt[i].x + pt[j].x) / 2 - pt[0].x, py = (pt[i].y + pt[j].y) / 2 - pt[0].y;
  const ey = pt[j].x - pt[i].x, ex = -(pt[j].y - pt[i].y);
  const a = (x2 - 2 * x * px) / k + px * px, b = (xy - x * py - y * px) / k + px * py, c = (y2 - 2 * y * py) / k + py * py;
  return Math.sqrt(ex * ex * a + 2 * ex * ey * b + ey * ey * c);
}

function bestPolygon(path) {
  const n = path.len;
  const pen = new Float64Array(n + 1), prev = new Int32Array(n + 1), clip0 = new Int32Array(n), clip1 = new Int32Array(n + 1);
  const seg0 = new Int32Array(n + 1), seg1 = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    let c = mod(path.lon[mod(i - 1, n)] - 1, n);
    if (c === i) c = mod(i + 1, n);
    clip0[i] = c < i ? n : c;
  }
  let j = 1;
  for (let i = 0; i < n; i++) while (j <= clip0[i]) { clip1[j] = i; j++; }
  let i = 0;
  for (j = 0; i < n; j++) { seg0[j] = i; i = clip0[i]; }
  seg0[j] = n;
  const m = j;
  i = n;
  for (j = m; j > 0; j--) { seg1[j] = i; i = clip1[i]; }
  seg1[0] = 0;
  pen[0] = 0;
  for (j = 1; j <= m; j++) {
    for (i = seg1[j]; i <= seg0[j]; i++) {
      let best = -1;
      for (let k = seg0[j - 1]; k >= clip1[i]; k--) {
        const thispen = penalty3(path, k, i) + pen[k];
        if (best < 0 || thispen < best) { prev[i] = k; best = thispen; }
      }
      pen[i] = best;
    }
  }
  path.m = m;
  path.po = new Int32Array(m);
  for (i = n, j = m - 1; i > 0; j--) { i = prev[i]; path.po[j] = i; }
}

function newCurve(n) {
  return { n, tag: new Array(n), c: new Array(n * 3), vertex: new Array(n), alpha: new Array(n), alpha0: new Array(n), beta: new Array(n) };
}

function pointslope(path, i, j, ctr, dir) {
  const n = path.len, s = path.sums;
  let r = 0;
  while (j >= n) { j -= n; r += 1; }
  while (i >= n) { i -= n; r -= 1; }
  while (j < 0) { j += n; r -= 1; }
  while (i < 0) { i += n; r += 1; }
  const J = (j + 1) * 5, I = i * 5, N = n * 5;
  const x = s[J] - s[I] + r * s[N], y = s[J + 1] - s[I + 1] + r * s[N + 1];
  const xy = s[J + 2] - s[I + 2] + r * s[N + 2], x2 = s[J + 3] - s[I + 3] + r * s[N + 3], y2 = s[J + 4] - s[I + 4] + r * s[N + 4];
  const k = j + 1 - i + r * n;
  ctr.x = x / k;
  ctr.y = y / k;
  let a = (x2 - (x * x) / k) / k;
  const b = (xy - (x * y) / k) / k;
  let c = (y2 - (y * y) / k) / k;
  const lambda2 = (a + c + Math.sqrt((a - c) * (a - c) + 4 * b * b)) / 2;
  a -= lambda2;
  c -= lambda2;
  let l;
  if (Math.abs(a) >= Math.abs(c)) {
    l = Math.sqrt(a * a + b * b);
    if (l !== 0) { dir.x = -b / l; dir.y = a / l; }
  } else {
    l = Math.sqrt(c * c + b * b);
    if (l !== 0) { dir.x = -c / l; dir.y = b / l; }
  }
  if (l === 0) dir.x = dir.y = 0;
}

function adjustVertices(path) {
  const m = path.m, po = path.po, n = path.len, pt = path.pt, x0 = path.x0, y0 = path.y0;
  const ctr = new Array(m), dir = new Array(m), q = new Array(m), v = [0, 0, 0], s = { x: 0, y: 0 };
  path.curve = newCurve(m);
  for (let i = 0; i < m; i++) {
    let j = po[mod(i + 1, m)];
    j = mod(j - po[i], n) + po[i];
    ctr[i] = { x: 0, y: 0 };
    dir[i] = { x: 0, y: 0 };
    pointslope(path, po[i], j, ctr[i], dir[i]);
  }
  for (let i = 0; i < m; i++) {
    q[i] = new Float64Array(9);
    const d = dir[i].x * dir[i].x + dir[i].y * dir[i].y;
    if (d !== 0) {
      v[0] = dir[i].y;
      v[1] = -dir[i].x;
      v[2] = -v[1] * ctr[i].y - v[0] * ctr[i].x;
      for (let l = 0; l < 3; l++) for (let k = 0; k < 3; k++) q[i][l * 3 + k] = (v[l] * v[k]) / d;
    }
  }
  for (let i = 0; i < m; i++) {
    const Q = new Float64Array(9), w = { x: 0, y: 0 };
    s.x = pt[po[i]].x - x0;
    s.y = pt[po[i]].y - y0;
    const j = mod(i - 1, m);
    for (let l = 0; l < 9; l++) Q[l] = q[j][l] + q[i][l];
    for (;;) {
      const det = Q[0] * Q[4] - Q[1] * Q[3];
      if (det !== 0) {
        w.x = (-Q[2] * Q[4] + Q[5] * Q[1]) / det;
        w.y = (Q[2] * Q[3] - Q[5] * Q[0]) / det;
        break;
      }
      if (Q[0] > Q[4]) { v[0] = -Q[1]; v[1] = Q[0]; } else if (Q[4]) { v[0] = -Q[4]; v[1] = Q[3]; } else { v[0] = 1; v[1] = 0; }
      const d = v[0] * v[0] + v[1] * v[1];
      v[2] = -v[1] * s.y - v[0] * s.x;
      for (let l = 0; l < 3; l++) for (let k = 0; k < 3; k++) Q[l * 3 + k] += (v[l] * v[k]) / d;
    }
    if (Math.abs(w.x - s.x) <= 0.5 && Math.abs(w.y - s.y) <= 0.5) {
      path.curve.vertex[i] = { x: w.x + x0, y: w.y + y0 };
      continue;
    }
    let min = quadform(Q, s), xmin = s.x, ymin = s.y;
    if (Q[0] !== 0) {
      for (let z = 0; z < 2; z++) {
        w.y = s.y - 0.5 + z;
        w.x = -(Q[1] * w.y + Q[2]) / Q[0];
        const cand = quadform(Q, w);
        if (Math.abs(w.x - s.x) <= 0.5 && cand < min) { min = cand; xmin = w.x; ymin = w.y; }
      }
    }
    if (Q[4] !== 0) {
      for (let z = 0; z < 2; z++) {
        w.x = s.x - 0.5 + z;
        w.y = -(Q[3] * w.x + Q[5]) / Q[4];
        const cand = quadform(Q, w);
        if (Math.abs(w.y - s.y) <= 0.5 && cand < min) { min = cand; xmin = w.x; ymin = w.y; }
      }
    }
    for (let l = 0; l < 2; l++) {
      for (let k = 0; k < 2; k++) {
        w.x = s.x - 0.5 + l;
        w.y = s.y - 0.5 + k;
        const cand = quadform(Q, w);
        if (cand < min) { min = cand; xmin = w.x; ymin = w.y; }
      }
    }
    path.curve.vertex[i] = { x: xmin + x0, y: ymin + y0 };
  }
}

function reverse(curve) {
  const v = curve.vertex;
  for (let i = 0, j = curve.n - 1; i < j; i++, j--) { const t = v[i]; v[i] = v[j]; v[j] = t; }
}

function smooth(curve, alphaMax) {
  const m = curve.n;
  for (let i = 0; i < m; i++) {
    const j = mod(i + 1, m), k = mod(i + 2, m);
    const p4 = interval(1 / 2, curve.vertex[k], curve.vertex[j]);
    const denom = ddenom(curve.vertex[i], curve.vertex[k]);
    let alpha;
    if (denom !== 0) {
      const dd = Math.abs(dpara(curve.vertex[i], curve.vertex[j], curve.vertex[k]) / denom);
      alpha = (dd > 1 ? 1 - 1 / dd : 0) / 0.75;
    } else alpha = 4 / 3;
    curve.alpha0[j] = alpha;
    if (alpha >= alphaMax) {
      curve.tag[j] = 'CORNER';
      curve.c[3 * j + 1] = curve.vertex[j];
      curve.c[3 * j + 2] = p4;
    } else {
      if (alpha < 0.55) alpha = 0.55;
      else if (alpha > 1) alpha = 1;
      curve.tag[j] = 'CURVE';
      curve.c[3 * j] = interval(0.5 + 0.5 * alpha, curve.vertex[i], curve.vertex[j]);
      curve.c[3 * j + 1] = interval(0.5 + 0.5 * alpha, curve.vertex[k], curve.vertex[j]);
      curve.c[3 * j + 2] = p4;
    }
    curve.alpha[j] = alpha;
    curve.beta[j] = 0.5;
  }
}

function optiPenalty(curve, i, j, res, opttolerance, convc, areac) {
  const m = curve.n, vertex = curve.vertex;
  if (i === j) return 1;
  let k = i;
  const i1 = mod(i + 1, m);
  let k1 = mod(k + 1, m);
  const conv = convc[k1];
  if (conv === 0) return 1;
  let d = ddist(vertex[i], vertex[i1]);
  for (k = k1; k !== j; k = k1) {
    k1 = mod(k + 1, m);
    const k2 = mod(k + 2, m);
    if (convc[k1] !== conv) return 1;
    if (sign(cprod(vertex[i], vertex[i1], vertex[k1], vertex[k2])) !== conv) return 1;
    if (iprod1(vertex[i], vertex[i1], vertex[k1], vertex[k2]) < d * ddist(vertex[k1], vertex[k2]) * -0.999847695156) return 1;
  }
  const p0 = curve.c[mod(i, m) * 3 + 2], p1 = vertex[mod(i + 1, m)], p2 = vertex[mod(j, m)], p3 = curve.c[mod(j, m) * 3 + 2];
  let area = areac[j] - areac[i];
  area -= dpara(vertex[0], curve.c[i * 3 + 2], curve.c[j * 3 + 2]) / 2;
  if (i >= j) area += areac[m];
  const A1 = dpara(p0, p1, p2), A2 = dpara(p0, p1, p3), A3 = dpara(p0, p2, p3), A4 = A1 + A3 - A2;
  if (A2 === A1) return 1;
  let t = A3 / (A3 - A4);
  const s = A2 / (A2 - A1), A = (A2 * t) / 2;
  if (A === 0) return 1;
  const R = area / A, alpha = 2 - Math.sqrt(4 - R / 0.3);
  res.c[0] = interval(t * alpha, p0, p1);
  res.c[1] = interval(s * alpha, p3, p2);
  res.alpha = alpha;
  res.t = t;
  res.s = s;
  const q1 = res.c[0], q2 = res.c[1];
  res.pen = 0;
  for (k = mod(i + 1, m); k !== j; k = k1) {
    k1 = mod(k + 1, m);
    t = tangent(p0, q1, q2, p3, vertex[k], vertex[k1]);
    if (t < -0.5) return 1;
    const pt = bezier(t, p0, q1, q2, p3);
    d = ddist(vertex[k], vertex[k1]);
    if (d === 0) return 1;
    const d1 = dpara(vertex[k], vertex[k1], pt) / d;
    if (Math.abs(d1) > opttolerance) return 1;
    if (iprod(vertex[k], vertex[k1], pt) < 0 || iprod(vertex[k1], vertex[k], pt) < 0) return 1;
    res.pen += d1 * d1;
  }
  for (k = i; k !== j; k = k1) {
    k1 = mod(k + 1, m);
    t = tangent(p0, q1, q2, p3, curve.c[k * 3 + 2], curve.c[k1 * 3 + 2]);
    if (t < -0.5) return 1;
    const pt = bezier(t, p0, q1, q2, p3);
    d = ddist(curve.c[k * 3 + 2], curve.c[k1 * 3 + 2]);
    if (d === 0) return 1;
    let d1 = dpara(curve.c[k * 3 + 2], curve.c[k1 * 3 + 2], pt) / d;
    let d2 = (dpara(curve.c[k * 3 + 2], curve.c[k1 * 3 + 2], vertex[k1]) / d) * 0.75 * curve.alpha[k1];
    if (d2 < 0) { d1 = -d1; d2 = -d2; }
    if (d1 < d2 - opttolerance) return 1;
    if (d1 < d2) res.pen += (d1 - d2) * (d1 - d2);
  }
  return 0;
}

function optiCurve(path, opttolerance) {
  const curve = path.curve, m = curve.n, vert = curve.vertex;
  const pt = new Int32Array(m + 1), pen = new Float64Array(m + 1), len = new Int32Array(m + 1), opt = new Array(m + 1);
  const convc = new Int8Array(m), areac = new Float64Array(m + 1);
  let o = { c: [null, null], pen: 0, alpha: 0, t: 0, s: 0 };
  for (let i = 0; i < m; i++) convc[i] = curve.tag[i] === 'CURVE' ? sign(dpara(vert[mod(i - 1, m)], vert[i], vert[mod(i + 1, m)])) : 0;
  let area = 0;
  areac[0] = 0;
  const p0 = curve.vertex[0];
  for (let i = 0; i < m; i++) {
    const i1 = mod(i + 1, m);
    if (curve.tag[i1] === 'CURVE') {
      const alpha = curve.alpha[i1];
      area += (0.3 * alpha * (4 - alpha) * dpara(curve.c[i * 3 + 2], vert[i1], curve.c[i1 * 3 + 2])) / 2;
      area += dpara(p0, curve.c[i * 3 + 2], curve.c[i1 * 3 + 2]) / 2;
    }
    areac[i + 1] = area;
  }
  pt[0] = -1;
  pen[0] = 0;
  len[0] = 0;
  for (let j = 1; j <= m; j++) {
    pt[j] = j - 1;
    pen[j] = pen[j - 1];
    len[j] = len[j - 1] + 1;
    for (let i = j - 2; i >= 0; i--) {
      if (optiPenalty(curve, i, mod(j, m), o, opttolerance, convc, areac)) break;
      if (len[j] > len[i] + 1 || (len[j] === len[i] + 1 && pen[j] > pen[i] + o.pen)) {
        pt[j] = i;
        pen[j] = pen[i] + o.pen;
        len[j] = len[i] + 1;
        opt[j] = o;
        o = { c: [null, null], pen: 0, alpha: 0, t: 0, s: 0 };
      }
    }
  }
  const om = len[m], ocurve = newCurve(om), s = new Float64Array(om), t = new Float64Array(om);
  let j = m;
  for (let i = om - 1; i >= 0; i--) {
    const jm = mod(j, m);
    if (pt[j] === j - 1) {
      ocurve.tag[i] = curve.tag[jm];
      ocurve.c[i * 3] = curve.c[jm * 3];
      ocurve.c[i * 3 + 1] = curve.c[jm * 3 + 1];
      ocurve.c[i * 3 + 2] = curve.c[jm * 3 + 2];
      ocurve.vertex[i] = curve.vertex[jm];
      ocurve.alpha[i] = curve.alpha[jm];
      ocurve.alpha0[i] = curve.alpha0[jm];
      ocurve.beta[i] = curve.beta[jm];
      s[i] = t[i] = 1;
    } else {
      ocurve.tag[i] = 'CURVE';
      ocurve.c[i * 3] = opt[j].c[0];
      ocurve.c[i * 3 + 1] = opt[j].c[1];
      ocurve.c[i * 3 + 2] = curve.c[jm * 3 + 2];
      ocurve.vertex[i] = interval(opt[j].s, curve.c[jm * 3 + 2], vert[jm]);
      ocurve.alpha[i] = opt[j].alpha;
      ocurve.alpha0[i] = opt[j].alpha;
      s[i] = opt[j].s;
      t[i] = opt[j].t;
    }
    j = pt[j];
  }
  for (let i = 0; i < om; i++) ocurve.beta[i] = s[i] / (s[i] + t[mod(i + 1, om)]);
  path.curve = ocurve;
}

// Traces bits (Uint8Array, width * height, 1 for black). Returns the closed
// curves: [{ sign, area, curve: { n, tag, c } }], where segment i of a curve
// ends at c[3i + 2] and is a Bezier through c[3i], c[3i + 1] ('CURVE') or two
// lines by way of c[3i + 1] ('CORNER'); it starts where the last one ends.
// box ({ x0, y0, x1, y1 }) limits the search for black pixels; paths found
// still run their whole length.
export function potrace(bits, width, height, { turdSize = 2, alphaMax = 1, optCurve = true, optTolerance = 0.2, turnPolicy = 'minority', box = null } = {}) {
  const paths = bmToPathlist(bits, width, height, turdSize, turnPolicy, box);
  for (const path of paths) {
    calcSums(path);
    calcLon(path);
    bestPolygon(path);
    adjustVertices(path);
    if (path.sign === '-') reverse(path.curve);
    smooth(path.curve, alphaMax);
    if (optCurve) optiCurve(path, optTolerance);
    path.pt = path.sums = path.lon = path.po = null;
  }
  return paths.map((p) => ({ sign: p.sign, area: p.area, curve: p.curve }));
}
