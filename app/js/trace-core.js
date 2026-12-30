// Image Trace's tracer: turns a picture's pixels into filled shapes,
// one colour each. Pure JavaScript with no DOM, so it runs in a worker
// (trace-worker.js) and in Node (test/trace.mjs).
//
// How it works:
// 1. The picture is reduced to a palette: black and white by a threshold,
//    some greys (k-means on the luminance histogram), or some colours
//    (median cut, then k-means, in OKLab, over a histogram of 15-bit colours,
//    weighted by how many pixels each has). Nothing is random, so the same
//    picture and settings always give the same tracing.
// 2. The palette is put in stacking order: white first, then lightest to
//    darkest, so dark detail ends up on top. Rank r's mask is every pixel whose
//    colour ranks r or higher. The masks are nested, and Potrace
//    (vendor/potrace.mjs) traces each into closed curves T[r].
// 3. Overlapping: colour r's shape is T[r] itself, stacked bottom to top.
//    Abutting: colour r's shape is T[r] with T[r + 1] reversed as holes, so
//    neighbouring colours share their edges exactly: they are the same curves.
//    A curve that is in both T[r] and T[r + 1] (an area colour r doesn't reach)
//    cancels out, so both copies are dropped.
//    All shapes fill by the nonzero rule. Potrace runs outlines one way and
//    holes the other, and two of its curves can overlap a little where they
//    meet at a corner; even-odd would punch a hole there. Every point inside
//    T[0] is painted: the highest r whose T[r] holds it paints it in both
//    methods (T[r] and T[r + 1] need not nest exactly where Potrace smoothed
//    them differently, but the winding numbers cover that point either way).
//    So there are no gaps, and both methods look the same; the canvas draws
//    the stack (see trace.js), which also has no anti-aliasing seams.
//
// Pixels less than half opaque are not traced. Noise is Potrace's smallest
// area: anything that size or smaller merges into what is around it.

import { potrace } from '../vendor/potrace.mjs';

// ---------- settings ----------

export const MODES = ['color', 'gray', 'bw'];
export const VIEWS = ['result', 'outlines', 'outlines-source', 'source'];
export const METHODS = ['abutting', 'overlapping'];
export const LIMITS = { colors: [2, 64], grays: [2, 100], threshold: [0, 255], paths: [0, 100], corners: [0, 100], noise: [1, 100] };

const BASE = { view: 'result', mode: 'bw', colors: 6, grays: 8, threshold: 128, paths: 50, corners: 75, noise: 25, method: 'abutting', snap: false, ignoreWhite: false };

// Illustrator's presets, as near as memory serves.
export const PRESETS = [
  ['default', '[Default]', {}],
  ['hifi', 'High Fidelity Photo', { mode: 'color', colors: 64, paths: 85, corners: 25, noise: 5 }],
  ['lofi', 'Low Fidelity Photo', { mode: 'color', colors: 20, paths: 60, corners: 40, noise: 10 }],
  ['3colors', '3 Colors', { mode: 'color', colors: 3 }],
  ['6colors', '6 Colors', { mode: 'color', colors: 6 }],
  ['16colors', '16 Colors', { mode: 'color', colors: 16, noise: 10 }],
  ['grays', 'Shades of Gray', { mode: 'gray', grays: 50, noise: 10 }],
  ['logo', 'Black and White Logo', {}],
  ['sketch', 'Sketched Art', { ignoreWhite: true, method: 'overlapping' }],
  ['silhouettes', 'Silhouettes', { threshold: 230 }],
];
export const presetName = (id) => (PRESETS.find((p) => p[0] === id)?.[1] ?? '[Custom]');

// The settings of a preset (view kept as given).
export function presetSettings(id, view = 'result') {
  const p = PRESETS.find((q) => q[0] === id) || PRESETS[0];
  return { preset: p[0], ...BASE, ...p[2], view };
}

const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
const within = (v, [lo, hi], fallback) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : fallback);

// Settings from anywhere (a file, a control), each value made valid.
export function cleanTrace(t) {
  const out = {
    preset: PRESETS.some((p) => p[0] === t?.preset) ? t.preset : 'custom',
    view: pick(t?.view, VIEWS, BASE.view),
    mode: pick(t?.mode, MODES, BASE.mode),
    method: pick(t?.method, METHODS, BASE.method),
    snap: !!t?.snap,
    ignoreWhite: !!t?.ignoreWhite,
  };
  for (const [k, range] of Object.entries(LIMITS)) out[k] = within(t?.[k], range, BASE[k]);
  return out;
}

// What a tracing's result depends on (the view is only how it is shown).
export const resultKey = (t) => [t.mode, t.mode === 'color' ? t.colors : t.mode === 'gray' ? t.grays : t.threshold, t.paths, t.corners, t.noise, t.snap ? 1 : 0, t.ignoreWhite ? 1 : 0].join(',');

// Potrace's parameters for the Paths and Corners sliders. More corners means
// a lower corner threshold; Potrace's own default (1) is at 75 %, and at 0 %
// nearly every vertex is smoothed (4/3 would round off even a big rectangle's
// corners, so it stops short of that). More paths means a tighter fit.
export function alphaMaxOf(corners) {
  return corners <= 75 ? 1.3 - (corners / 75) * 0.3 : 1 - ((corners - 75) / 25) * 0.8;
}
export const toleranceOf = (paths) => 0.05 * 16 ** ((100 - paths) / 100);   // 50 %: Potrace's 0.2

// ---------- colour ----------

const LIN = new Float64Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
function oklab(r, g, b) {
  const R = LIN[Math.round(r)] ?? 0, G = LIN[Math.round(g)] ?? 0, B = LIN[Math.round(b)] ?? 0;
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const whiteish = (rgb) => Math.min(...rgb) >= 240;

// A palette of up to k colours: { colours: [[r, g, b]], of: Int32Array mapping
// each 15-bit colour to its palette index }.
function colourPalette(rgba, n, k, skip = null) {
  // A histogram of 15-bit colours, keeping the real sums for the averages,
  // and each one's commonest exact colour (by majority vote, then counted).
  const count = new Float64Array(32768), sum = new Float64Array(32768 * 3);
  const cand = new Int32Array(32768), votes = new Int32Array(32768), exact = new Float64Array(32768);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (rgba[p + 3] < 128 || skip?.[i]) continue;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3), rgb = (r << 16) | (g << 8) | b;
    count[key]++;
    sum[key * 3] += r;
    sum[key * 3 + 1] += g;
    sum[key * 3 + 2] += b;
    if (votes[key] === 0) { cand[key] = rgb; votes[key] = 1; } else votes[key] += cand[key] === rgb ? 1 : -1;
  }
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (rgba[p + 3] < 128 || skip?.[i]) continue;
    const key = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3);
    if (cand[key] === ((rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2])) exact[key]++;
  }
  const keys = [];
  for (let key = 0; key < 32768; key++) if (count[key]) keys.push(key);
  const B = keys.length, w = new Float64Array(B), lab = new Float64Array(B * 3), rgb = new Float64Array(B * 3);
  keys.forEach((key, i) => {
    w[i] = count[key];
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = sum[key * 3 + c] / count[key];
    lab.set(oklab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]), i * 3);
  });
  // Median cut: split the box with the most weighted variance at its weighted
  // median along its widest axis, until there are k boxes.
  const stats = (box) => {
    let W = 0;
    const m = [0, 0, 0], v = [0, 0, 0];
    for (const i of box) { W += w[i]; for (let c = 0; c < 3; c++) m[c] += w[i] * lab[i * 3 + c]; }
    for (let c = 0; c < 3; c++) m[c] /= W;
    for (const i of box) for (let c = 0; c < 3; c++) v[c] += w[i] * (lab[i * 3 + c] - m[c]) ** 2;
    return { box, W, m, v, score: v[0] + v[1] + v[2] };
  };
  const boxes = B ? [stats(keys.map((_, i) => i))] : [];
  while (boxes.length < k) {
    let best = -1;
    boxes.forEach((b, i) => { if (b.box.length > 1 && b.score > 1e-12 && (best < 0 || b.score > boxes[best].score)) best = i; });
    if (best < 0) break;
    const b = boxes[best], axis = b.v.indexOf(Math.max(...b.v));
    const sorted = b.box.slice().sort((p, q) => lab[p * 3 + axis] - lab[q * 3 + axis] || p - q);
    let acc = 0, cut = 1;
    for (let j = 0; j < sorted.length - 1; j++) {
      acc += w[sorted[j]];
      cut = j + 1;
      if (acc >= b.W / 2) break;
    }
    boxes.splice(best, 1, stats(sorted.slice(0, cut)), stats(sorted.slice(cut)));
  }
  // k-means from there, in OKLab, over the weighted histogram.
  let centres = boxes.map((b) => b.m);
  const owner = new Int32Array(B);
  for (let round = 0; round < 12 && centres.length; round++) {
    for (let i = 0; i < B; i++) {
      let best = 0, bd = Infinity;
      const L = lab[i * 3], A = lab[i * 3 + 1], Bb = lab[i * 3 + 2];
      for (let c = 0; c < centres.length; c++) {
        const d = (L - centres[c][0]) ** 2 + (A - centres[c][1]) ** 2 + (Bb - centres[c][2]) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      owner[i] = best;
    }
    const acc = centres.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < B; i++) {
      const a = acc[owner[i]];
      a[0] += w[i] * lab[i * 3]; a[1] += w[i] * lab[i * 3 + 1]; a[2] += w[i] * lab[i * 3 + 2]; a[3] += w[i];
    }
    let moved = 0;
    const next = [];
    acc.forEach((a, c) => {
      if (!a[3]) return;   // an empty cluster is dropped
      const m = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
      moved = Math.max(moved, Math.abs(m[0] - centres[c][0]) + Math.abs(m[1] - centres[c][1]) + Math.abs(m[2] - centres[c][2]));
      next.push(m);
    });
    const dropped = next.length !== centres.length;
    centres = next;
    if (!dropped && moved < 1e-4) break;
  }
  // Final assignment, and each colour as the average of its real pixels, or,
  // where one exact colour has most of them (flat art), that colour itself:
  // the average would be pulled off it by the anti-aliased edges.
  const of = new Int32Array(32768).fill(-1), tally = centres.map(() => [0, 0, 0, 0]), top = centres.map(() => [0, 0]);
  for (let i = 0; i < B; i++) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < centres.length; c++) {
      const d = (lab[i * 3] - centres[c][0]) ** 2 + (lab[i * 3 + 1] - centres[c][1]) ** 2 + (lab[i * 3 + 2] - centres[c][2]) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    of[keys[i]] = best;
    const t = tally[best];
    for (let c = 0; c < 3; c++) t[c] += sum[keys[i] * 3 + c];
    t[3] += w[i];
    if (exact[keys[i]] > top[best][0]) top[best] = [exact[keys[i]], cand[keys[i]]];
  }
  // Colours left out of the histogram (slivers, see below) go to the nearest centre.
  for (let key = 0; key < 32768; key++) {
    if (of[key] >= 0) continue;
    const L = oklab(((key >> 10) << 3) + 4, (((key >> 5) & 31) << 3) + 4, ((key & 31) << 3) + 4);
    let best = 0, bd = Infinity;
    for (let c = 0; c < centres.length; c++) {
      const d = (L[0] - centres[c][0]) ** 2 + (L[1] - centres[c][1]) ** 2 + (L[2] - centres[c][2]) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    of[key] = best;
  }
  return {
    colours: tally.map((t, c) => {
      if (top[c][0] >= t[3] / 2) return [top[c][1] >> 16, (top[c][1] >> 8) & 255, top[c][1] & 255];
      return t[3] ? [t[0] / t[3], t[1] / t[3], t[2] / t[3]] : [0, 0, 0];
    }),
    of,
  };
}

// Up to k greys by k-means on the luminance histogram, seeded at equal counts:
// { colours, of } with of mapping each luminance 0..255 to a palette index.
function greyPalette(rgba, n, k, skip = null) {
  const hist = new Float64Array(256);
  let total = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (rgba[p + 3] < 128 || skip?.[i]) continue;
    hist[Math.round(luma(rgba[p], rgba[p + 1], rgba[p + 2]))]++;
    total++;
  }
  let centres = [];
  for (let c = 0, acc = 0, v = 0; c < k; c++) {
    const want = ((c + 0.5) / k) * total;
    while (v < 255 && acc + hist[v] < want) acc += hist[v++];
    centres.push(v);
  }
  centres = [...new Set(centres)];
  const of = new Int32Array(256);
  for (let round = 0; round < 30; round++) {
    const sums = centres.map(() => [0, 0]);
    for (let v = 0; v < 256; v++) {
      if (!hist[v]) continue;
      let best = 0;
      for (let c = 1; c < centres.length; c++) if (Math.abs(v - centres[c]) < Math.abs(v - centres[best])) best = c;
      sums[best][0] += v * hist[v];
      sums[best][1] += hist[v];
    }
    const next = sums.filter((s) => s[1]).map((s) => s[0] / s[1]);
    const moved = next.length !== centres.length || next.some((c, i) => Math.abs(c - centres[i]) > 0.01);
    centres = next;
    if (!moved) break;
  }
  for (let v = 0; v < 256; v++) {
    let best = 0;
    for (let c = 1; c < centres.length; c++) if (Math.abs(v - centres[c]) < Math.abs(v - centres[best])) best = c;
    of[v] = best;
  }
  return { colours: centres.map((g) => [g, g, g]), of };
}

// ---------- slivers ----------

const SLIVER_NOISE = 8;   // from this much Noise up (lofi, 16 Colors, [Default]...)

// The pixels that are in no 2 x 2 square of their own colour: lines one pixel
// wide, such as anti-aliased edges. { mask, count }.
function slivers(index, w, h) {
  const n = w * h, kept = new Uint8Array(n);
  for (let y = 0; y + 1 < h; y++) {
    for (let x = 0, i = y * w; x + 1 < w; x++, i++) {
      const c = index[i];
      if (c >= 0 && index[i + 1] === c && index[i + w] === c && index[i + w + 1] === c) kept[i] = kept[i + 1] = kept[i + w] = kept[i + w + 1] = 1;
    }
  }
  const mask = new Uint8Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) if (index[i] >= 0 && !kept[i]) { mask[i] = 1; count++; }
  return { mask, count };
}

// Gives each sliver pixel the commonest colour among its neighbours that
// aren't slivers (a few passes, so wider ones fill in from the sides).
function fillSlivers(index, mask, w, h) {
  const tally = new Map();
  for (let pass = 0; pass < 3; pass++) {
    const set = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        tally.clear();
        let best = -1, most = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const X = x + dx, Y = y + dy, j = Y * w + X;
            if ((dx || dy) && X >= 0 && Y >= 0 && X < w && Y < h && !mask[j] && index[j] >= 0) {
              const t = (tally.get(index[j]) || 0) + 1;
              tally.set(index[j], t);
              if (t > most || (t === most && index[j] < best)) { most = t; best = index[j]; }
            }
          }
        }
        if (best >= 0) set.push(i, best);
      }
    }
    if (!set.length) break;
    for (let k = 0; k < set.length; k += 2) { index[set[k]] = set[k + 1]; mask[set[k]] = 0; }
  }
}

// ---------- curves ----------

const NODE = 6;   // x, y, ix, iy, ox, oy

// A Potrace curve as our nodes (geometry.js), flat in a Float64Array.
function nodesOf(curve) {
  const out = [], c = curve.c, n = curve.n, start = c[(n - 1) * 3 + 2];
  let cur = [start.x, start.y, start.x, start.y, start.x, start.y];
  out.push(cur);
  for (let i = 0; i < n; i++) {
    const end = c[i * 3 + 2];
    if (curve.tag[i] === 'CURVE') {
      cur[4] = c[i * 3].x;
      cur[5] = c[i * 3].y;
      cur = [end.x, end.y, c[i * 3 + 1].x, c[i * 3 + 1].y, end.x, end.y];
    } else {
      const v = c[i * 3 + 1];
      out.push([v.x, v.y, v.x, v.y, v.x, v.y]);
      cur = [end.x, end.y, end.x, end.y, end.x, end.y];
    }
    out.push(cur);
  }
  // The last node is the first one again.
  const last = out.pop();
  out[0][2] = last[2];
  out[0][3] = last[3];
  return out;
}

const straightOut = (a) => a[4] === a[0] && a[5] === a[1];
const straightIn = (b) => b[2] === b[0] && b[3] === b[1];

// Leaves out anchors in the middle of a straight line (Potrace puts one
// halfway along every side between two corners).
function dropMidpoints(nodes) {
  let changed = true;
  while (changed && nodes.length > 3) {
    changed = false;
    for (let i = 0; i < nodes.length && nodes.length > 3; i++) {
      const a = nodes[(i + nodes.length - 1) % nodes.length], b = nodes[i], c = nodes[(i + 1) % nodes.length];
      if (!straightIn(b) || !straightOut(b) || !straightOut(a) || !straightIn(c)) continue;
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const cross = ux * vy - uy * vx, dot = ux * vx + uy * vy;
      if (dot > 0 && Math.abs(cross) <= 1e-9 * (ux * ux + uy * uy + vx * vx + vy * vy)) {
        nodes.splice(i, 1);
        i--;
        changed = true;
      }
    }
  }
}

// Snap Curves To Lines: curves that are nearly straight become lines, then
// lines within a few degrees of level or upright are made exactly so.
function snapLines(nodes) {
  const n = nodes.length;
  for (let i = 0; i < n; i++) {
    const a = nodes[i], b = nodes[(i + 1) % n];
    if (straightOut(a) && straightIn(b)) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const off = (x, y) => Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / len;
    const along = (x, y) => ((x - a[0]) * dx + (y - a[1]) * dy) / (len * len);
    const t1 = along(a[4], a[5]), t2 = along(b[2], b[3]);
    if (off(a[4], a[5]) < 0.4 && off(b[2], b[3]) < 0.4 && t1 >= -0.01 && t1 <= 1.01 && t2 >= -0.01 && t2 <= 1.01) {
      a[4] = a[0]; a[5] = a[1];
      b[2] = b[0]; b[3] = b[1];
    }
  }
  dropMidpoints(nodes);
  // Lines that nearly continue each other become one (the steps of a
  // staircase edge).
  for (let again = true; again && nodes.length > 3;) {
    again = false;
    for (let i = 0; i < nodes.length && nodes.length > 3; i++) {
      const a = nodes[(i + nodes.length - 1) % nodes.length], b = nodes[i], c = nodes[(i + 1) % nodes.length];
      if (!straightIn(b) || !straightOut(b) || !straightOut(a) || !straightIn(c)) continue;
      const dx = c[0] - a[0], dy = c[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      const t = ((b[0] - a[0]) * dx + (b[1] - a[1]) * dy) / (len * len);
      if (t > 0 && t < 1 && Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / len < 0.5) {
        nodes.splice(i, 1);
        i--;
        again = true;
      }
    }
  }
  const m = nodes.length, tilt = Math.tan((3 * Math.PI) / 180);
  const move = (p, dx, dy) => { for (let k = 0; k < 6; k += 2) { p[k] += dx; p[k + 1] += dy; } };
  for (let i = 0; i < m; i++) {
    const a = nodes[i], b = nodes[(i + 1) % m];
    if (!straightOut(a) || !straightIn(b)) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (Math.hypot(dx, dy) < 3) continue;
    if (dy !== 0 && Math.abs(dy) <= Math.abs(dx) * tilt) {
      const y = (a[1] + b[1]) / 2;
      move(a, 0, y - a[1]);
      move(b, 0, y - b[1]);
    } else if (dx !== 0 && Math.abs(dx) <= Math.abs(dy) * tilt) {
      const x = (a[0] + b[0]) / 2;
      move(a, x - a[0], 0);
      move(b, x - b[0], 0);
    }
  }
}

// A curve's flat nodes run the other way (handles swap sides).
export function reversedNodes(flat) {
  const n = flat.length / NODE, out = new Float64Array(flat.length);
  for (let i = 0; i < n; i++) {
    const a = (n - 1 - i) * NODE, b = i * NODE;
    out[b] = flat[a]; out[b + 1] = flat[a + 1];
    out[b + 2] = flat[a + 4]; out[b + 3] = flat[a + 5];
    out[b + 4] = flat[a + 2]; out[b + 5] = flat[a + 3];
  }
  return out;
}
const unflat = (flat) => Array.from({ length: flat.length / NODE }, (_, i) => Array.from(flat.subarray(i * NODE, i * NODE + NODE)));

const fmt = (v) => String(Math.round(v * 100) / 100);

// SVG path data of one closed curve.
function dOf(nodes) {
  const n = nodes.length;
  let d = `M${fmt(nodes[0][0])} ${fmt(nodes[0][1])}`;
  for (let i = 0; i < n; i++) {
    const a = nodes[i], b = nodes[(i + 1) % n];
    if (straightOut(a) && straightIn(b)) { if (i < n - 1) d += `L${fmt(b[0])} ${fmt(b[1])}`; } else d += `C${fmt(a[4])} ${fmt(a[5])} ${fmt(b[2])} ${fmt(b[3])} ${fmt(b[0])} ${fmt(b[1])}`;
  }
  return `${d}Z`;
}

// ---------- tracing ----------

// Traces RGBA pixels (width * height) with settings (see cleanTrace). Returns
// { width, height, layers, curves, counts, ms }:
//   curves  [{ nodes: Float64Array (6 per node), d }] in pixels, y down
//   layers  bottom first, [{ color, over, abut }]: over lists the curves of
//           the layer's shape when overlapping, abut when abutting (indices
//           into curves; ~i is curve i run backwards, whose path data is dr)
//   counts  { abutting, overlapping }, each { paths, anchors, colors }
export function traceImage(rgba, width, height, settings) {
  const t0 = Date.now(), s = cleanTrace(settings), n = width * height;
  // The palette, and each pixel's palette index (-1: transparent).
  let colours, index = new Int16Array(n).fill(-1);
  if (s.mode === 'bw') {
    colours = [[255, 255, 255], [0, 0, 0]];
    for (let i = 0, p = 0; i < n; i++, p += 4) if (rgba[p + 3] >= 128) index[i] = luma(rgba[p], rgba[p + 1], rgba[p + 2]) < s.threshold ? 1 : 0;
  } else {
    const grey = s.mode === 'gray';
    const assign = (skip) => {
      const pal = grey ? greyPalette(rgba, n, s.grays, skip) : colourPalette(rgba, n, s.colors, skip);
      colours = pal.colours;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (rgba[p + 3] < 128) continue;
        index[i] = grey ? pal.of[Math.round(luma(rgba[p], rgba[p + 1], rgba[p + 2]))] : pal.of[((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3)];
      }
    };
    assign(null);
    // The anti-aliased edge between two colours is a third colour one or two
    // pixels wide, which would trace as a fringe along every edge. Above a
    // little Noise, such slivers are left out of the palette (which then
    // spends its colours on real areas) and take a neighbour's colour.
    if (s.noise >= SLIVER_NOISE) {
      let thin = slivers(index, width, height);
      if (thin.count) {
        assign(thin.mask);
        thin = slivers(index, width, height);
        if (thin.count) fillSlivers(index, thin.mask, width, height);
      }
    }
  }
  // Stacking order: white first, then lightest to darkest. Colours no pixel
  // has (k-means can leave one) are left out.
  const used = new Uint8Array(colours.length);
  for (let i = 0; i < n; i++) if (index[i] >= 0) used[index[i]] = 1;
  const order = colours.map((c, i) => i).filter((i) => used[i])
    .sort((a, b) => (whiteish(colours[b]) - whiteish(colours[a])) || (oklab(...colours[b])[0] - oklab(...colours[a])[0]) || a - b);
  const rank = new Int32Array(colours.length);
  order.forEach((c, r) => { rank[c] = r; });
  const K = order.length;
  // Each pixel's rank plus one (0: transparent), and the box each rank's mask fills.
  const ranks = new Uint8Array(n), box = Array.from({ length: K }, () => ({ x0: width, y0: height, x1: 0, y1: 0 }));
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (index[i] < 0) continue;
      const r = rank[index[i]], b = box[r];
      ranks[i] = r + 1;
      if (x < b.x0) b.x0 = x;
      if (x >= b.x1) b.x1 = x + 1;
      if (y < b.y0) b.y0 = y;
      if (y >= b.y1) b.y1 = y + 1;
    }
  }
  index = null;
  for (let r = K - 2; r >= 0; r--) {
    const a = box[r], b = box[r + 1];
    a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1);
  }
  // White is left out of the shapes (it is always at the bottom).
  let first = 0;
  if (s.ignoreWhite) while (first < K && whiteish(colours[order[first]])) first++;
  // T[r]: the curves of mask r.
  const params = { turdSize: s.noise, alphaMax: alphaMaxOf(s.corners), optTolerance: toleranceOf(s.paths), optCurve: true };
  const curves = [], T = [], mask = new Uint8Array(n);
  for (let r = first; r < K; r++) {
    for (let i = 0; i < n; i++) mask[i] = ranks[i] > r ? 1 : 0;
    const own = [];
    for (const p of potrace(mask, width, height, { ...params, box: box[r] })) {
      const nodes = nodesOf(p.curve);
      dropMidpoints(nodes);
      if (s.snap) snapLines(nodes);
      if (nodes.length < 2) continue;
      const flat = new Float64Array(nodes.length * NODE);
      nodes.forEach((v, k) => flat.set(v, k * NODE));
      own.push(curves.length);
      curves.push({ nodes: flat, d: dOf(nodes) });
    }
    T.push(own);
  }
  // Abutting: T[r] with T[r + 1] as holes, less the curves both have.
  const layers = T.map((own, j) => {
    const r = first + j, next = T[j + 1] || [];
    const twins = new Map();
    for (const c of next) twins.set(curves[c].d, (twins.get(curves[c].d) || []).concat(c));
    const keep = [], gone = new Set();
    for (const c of own) {
      const list = twins.get(curves[c].d);
      if (list?.length) gone.add(list.shift());
      else keep.push(c);
    }
    const holes = next.filter((c) => !gone.has(c));
    for (const c of holes) curves[c].dr ??= dOf(unflat(reversedNodes(curves[c].nodes)));
    return { color: hex(...colours[order[r]]), over: own, abut: keep.concat(holes.map((c) => ~c)) };
  }).filter((l) => l.over.length || l.abut.length);
  const countsOf = (lists) => ({
    paths: lists.reduce((sum, l) => sum + l.length, 0),
    anchors: lists.reduce((sum, l) => sum + l.reduce((a, c) => a + curves[c < 0 ? ~c : c].nodes.length / NODE, 0), 0),
    colors: lists.filter((l) => l.length).length,
  });
  const counts = { abutting: countsOf(layers.map((l) => l.abut)), overlapping: countsOf(layers.map((l) => l.over)) };
  return { width, height, layers, curves, counts, ms: Date.now() - t0 };
}
