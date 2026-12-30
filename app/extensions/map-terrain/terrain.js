// The pure part of Map Terrain: what each terrain is and how a shape of it is
// drawn. No DOM (test/role-play.mjs).
//
// A piece of terrain is a filled path carrying ext.terrain, the settings below
// with its kind, a seed and where its detail is counted from (o), so the
// detail moves with it. Its ground is the path's own fill, so it recolours as
// any path does, and is what shows with the extension off.
//
// parts(obj) gives everything drawn over the ground, in order: [{ d, fill,
// stroke, width, opacity, inside }], inside meaning cut to the outline.

import { flatten, subpaths } from '/js/geometry.js';

const K = (name, fill, ink, motif, more = {}) => ({ name, fill, ink, motif, density: 100, size: 100, rough: 35, edge: 2, edgeColor: ink, ...more });
export const KINDS = {
  grass: K('Grass', '#8fb35c', '#62883a', 'grass'),
  forest: K('Forest', '#5f8740', '#2f5224', 'trees', { light: '#79a64f', rough: 45 }),
  pines: K('Pine Forest', '#5d7d52', '#24402c', 'pines', { light: '#4f7a50', rough: 45 }),
  hills: K('Hills', '#a9b56a', '#6d7a3a', 'hills', { light: '#bcc67f' }),
  mountains: K('Mountains', '#b3a68e', '#4d4336', 'mountains', { light: '#d6cbb5', rough: 50 }),
  water: K('Water', '#6fa8c0', '#3a718c', 'water', { edge: 3 }),
  deep: K('Deep Water', '#3f7694', '#214c65', 'water', { edge: 0 }),
  sand: K('Sand', '#e2cc94', '#b79a5b', 'dots'),
  snow: K('Snow', '#eef3f6', '#a9bccb', 'drifts'),
  swamp: K('Swamp', '#7d8a55', '#47522f', 'reeds'),
  lava: K('Lava', '#d9521f', '#ffc247', 'cracks', { edge: 5, edgeColor: '#4a2118' }),
  dirt: K('Dirt', '#a98a62', '#7a5f3f', 'dots'),
  road: K('Road', '#cbb084', '#97784d', 'dots', { density: 50, rough: 20 }),
  cobbles: K('Cobbles', '#a39c92', '#6b655d', 'cobbles', { rough: 5 }),
  flagstones: K('Flagstones', '#c2b8a5', '#83796a', 'flags', { rough: 0, edge: 0 }),
  planks: K('Planks', '#b98d5a', '#79552f', 'planks', { rough: 0, edge: 0 }),
  cave: K('Cave Floor', '#8d857b', '#5a534b', 'cracks', { rough: 70, edge: 5, edgeColor: '#2f2a26', density: 60 }),
  chasm: K('Chasm', '#2a2529', '#0f0d10', 'hatch', { rough: 60, edge: 4, edgeColor: '#6c6058' }),
};
export const SETTINGS = ['ink', 'density', 'size', 'rough', 'edge', 'edgeColor'];

const HEX = /^#[0-9a-f]{6}$/i;
const num = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
export function cleanTerrain(t) {
  if (!t || typeof t !== 'object' || !Object.hasOwn(KINDS, t.kind)) return undefined;
  const k = KINDS[t.kind], o = Array.isArray(t.o) && t.o.length === 2 && t.o.every(Number.isFinite) ? [t.o[0], t.o[1]] : [0, 0];
  return {
    kind: t.kind, seed: Math.round(num(t.seed, 1, 0, 1e6)), o,
    ink: HEX.test(t.ink) ? t.ink : k.ink, edgeColor: HEX.test(t.edgeColor) ? t.edgeColor : k.edgeColor,
    density: num(t.density, k.density, 0, 300), size: num(t.size, k.size, 25, 400), rough: num(t.rough, k.rough, 0, 100), edge: num(t.edge, k.edge, 0, 20),
  };
}

// Numbers that are always the same for the same place.
function hash(a, b, c) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const smooth = (t) => t * t * (3 - 2 * t);
function noise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
  const at = (a, b) => hash(i + a, j + b, seed) * 2 - 1;
  return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
}

const n = (v) => +v.toFixed(2);
const line = (pts, close = false) => `M${pts.map((p) => `${n(p[0])} ${n(p[1])}`).join('L')}${close ? 'Z' : ''}`;
const smoothLoop = (pts) => {
  const m = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], first = m(pts.at(-1), pts[0]);
  return `M${n(first[0])} ${n(first[1])}${pts.map((p, i) => { const q = m(p, pts[(i + 1) % pts.length]); return `Q${n(p[0])} ${n(p[1])} ${n(q[0])} ${n(q[1])}`; }).join('')}Z`;
};

// The outline as drawn: its own when rough is 0, else worried by noise, but
// for what runs along the side of one of the boards, which stays on it.
export function outline(obj, t, boards = []) {
  const loops = subpaths(obj).filter((s) => s.nodes.length > 1).map((s) => flatten({ nodes: s.nodes, closed: true }, 10).map((p) => [p.x, p.y]));
  if (!t.rough) return { loops, d: loops.map((l) => line(l, true)).join('') };
  const sides = (x, y) => boards.some((b) => { const inX = x > b.x - 0.6 && x < b.x + b.width + 0.6, inY = y > b.y - 0.6 && y < b.y + b.height + 0.6; return inX && inY && (Math.abs(x - b.x) < 0.6 || Math.abs(x - b.x - b.width) < 0.6 || Math.abs(y - b.y) < 0.6 || Math.abs(y - b.y - b.height) < 0.6); });
  const amp = t.rough / 12, step = 7, out = [];
  for (const loop of loops) {
    const pts = [];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let k = 0, m = Math.max(1, Math.round(len / step)); k < m && len > 0.01; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / m, a[1] + ((b[1] - a[1]) * k) / m]);
      if (pts.length > 40000) break;
    }
    if (pts.length < 3) continue;
    out.push(pts.map(([x, y]) => {
      if (sides(x, y)) return [x, y];
      const u = x - t.o[0], v = y - t.o[1];
      return [x + (noise(u / 26, v / 26, t.seed) + noise(u / 9, v / 9, t.seed + 5) * 0.5) * amp, y + (noise(u / 26, v / 26, t.seed + 11) + noise(u / 9, v / 9, t.seed + 17) * 0.5) * amp];
    }));
  }
  return { loops: out, d: out.map(smoothLoop).join('') };
}

// A quick even-odd test for many places: the crossings of each row, kept.
function insideOf(loops) {
  const rows = new Map(), edges = [];
  for (const l of loops) for (let i = 0; i < l.length; i++) { const a = l[i], b = l[(i + 1) % l.length]; if (a[1] !== b[1]) edges.push(a[1] < b[1] ? [a, b] : [b, a]); }
  return (x, y) => {
    const key = Math.round(y * 2) / 2 + 0.013;
    let xs = rows.get(key);
    if (!xs) {
      xs = [];
      for (const [a, b] of edges) if (a[1] <= key && b[1] > key) xs.push(a[0] + ((key - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      rows.set(key, xs);
    }
    let c = 0;
    for (const v of xs) if (v > x) c++;
    return c % 2 === 1;
  };
}

const MOST = 12000;
// Places scattered over the shape, row by row from the top: fn(x, y, random).
function scatter(area, t, gap, fn, row = null) {
  const { box, inside } = area;
  if (!(t.density > 0)) return;
  gap *= (t.size / 100) / Math.sqrt(t.density / 100);
  gap = Math.max(gap, Math.sqrt((box.w * box.h) / MOST), 2);
  const i0 = Math.floor((box.x - t.o[0]) / gap) - 1, i1 = Math.ceil((box.x + box.w - t.o[0]) / gap) + 1;
  const j0 = Math.floor((box.y - t.o[1]) / gap) - 1, j1 = Math.ceil((box.y + box.h - t.o[1]) / gap) + 1;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const r = (k) => hash(i * 7 + k, j * 13 + k * 3, t.seed + k * 101);
      const x = t.o[0] + (i + (j & 1 ? 0.5 : 0) + (r(1) - 0.5) * 0.7) * gap, y = t.o[1] + (j + (r(2) - 0.5) * 0.7) * gap;
      if (inside(x, y)) fn(x, y, r);
    }
    row?.();
  }
}

const circle = (x, y, r) => `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(r * 2)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-r * 2)} 0Z`;

// Each kind of detail: (area, t, kind, fill) => parts.
const MOTIFS = {
  grass(a, t) {
    let d = '';
    const s = t.size / 100;
    scatter(a, t, 27, (x, y, r) => { const h = (5 + r(3) * 4) * s; d += `M${n(x - 3 * s)} ${n(y)}l${n(-1.5 * s)} ${n(-h * 0.7)}M${n(x)} ${n(y)}v${n(-h)}M${n(x + 3 * s)} ${n(y)}l${n(1.8 * s)} ${n(-h * 0.7)}`; });
    return [{ d, stroke: t.ink, width: 1.3 * s, inside: true, opacity: 0.75 }];
  },
  // Trees from above, each row over the one behind it, never cut at the edge.
  trees(a, t, k) {
    const s = t.size / 100, out = [];
    let d = '', dark = '';
    scatter(a, t, 21, (x, y, r) => {
      const R = (11 + r(3) * 5) * s, m = 7;
      d += smoothLoop(Array.from({ length: m }, (_, i) => { const g = (i / m) * Math.PI * 2 + r(4) * 6, q = R * (0.88 + r(5 + i) * 0.38); return [x + Math.cos(g) * q, y + Math.sin(g) * q]; }));
      dark += `M${n(x - R * 0.35)} ${n(y + R * 0.5)}q${n(R * 0.55)} ${n(R * 0.25)} ${n(R * 0.95)} ${n(-R * 0.45)}M${n(x - R * 0.45)} ${n(y - R * 0.2)}q${n(R * 0.1)} ${n(-R * 0.35)} ${n(R * 0.45)} ${n(-R * 0.3)}`;
    }, () => { if (d) out.push({ d, fill: k.light, stroke: t.ink, width: 1.5 * s }, { d: dark, stroke: t.ink, width: 1.1 * s, opacity: 0.6 }); d = dark = ''; });
    return out;
  },
  pines(a, t, k) {
    const s = t.size / 100, out = [];
    let d = '', dark = '';
    scatter(a, t, 21, (x, y, r) => {
      const w = (8 + r(3) * 3) * s, h = w * 2.5;
      d += `M${n(x)} ${n(y - h * 0.7)}L${n(x + w * 0.62)} ${n(y - h * 0.25)}L${n(x + w * 0.38)} ${n(y - h * 0.25)}L${n(x + w)} ${n(y + h * 0.3)}L${n(x - w)} ${n(y + h * 0.3)}L${n(x - w * 0.38)} ${n(y - h * 0.25)}L${n(x - w * 0.62)} ${n(y - h * 0.25)}Z`;
      dark += `M${n(x + w * 0.1)} ${n(y - h * 0.5)}L${n(x + w * 0.62)} ${n(y - h * 0.25)}L${n(x + w * 0.38)} ${n(y - h * 0.25)}L${n(x + w)} ${n(y + h * 0.3)}L${n(x + w * 0.2)} ${n(y + h * 0.3)}Z`;
    }, () => { if (d) out.push({ d, fill: k.light, stroke: t.ink, width: 1.4 * s }, { d: dark, fill: t.ink, opacity: 0.45 }); d = dark = ''; });
    return out;
  },
  hills(a, t, k) {
    const s = t.size / 100, out = [];
    let d = '', dark = '';
    scatter(a, t, 62, (x, y, r) => {
      const w = (24 + r(3) * 14) * s, h = w * 0.62;
      d += `M${n(x - w)} ${n(y + h * 0.4)}C${n(x - w * 0.6)} ${n(y - h * 0.7)} ${n(x + w * 0.35)} ${n(y - h * 0.9)} ${n(x + w)} ${n(y + h * 0.4)}`;
      dark += `M${n(x + w * 0.42)} ${n(y - h * 0.2)}l${n(w * 0.1)} ${n(h * 0.36)}M${n(x + w * 0.6)} ${n(y)}l${n(w * 0.08)} ${n(h * 0.28)}M${n(x + w * 0.24)} ${n(y - h * 0.32)}l${n(w * 0.1)} ${n(h * 0.36)}`;
    }, () => { if (d) out.push({ d, fill: k.light, stroke: t.ink, width: 1.8 * s }, { d: dark, stroke: t.ink, width: 1.3 * s, opacity: 0.7 }); d = dark = ''; });
    return out;
  },
  mountains(a, t, k) {
    const s = t.size / 100, out = [];
    let d = '', dark = '', cut = '';
    scatter(a, t, 60, (x, y, r) => {
      const w = (28 + r(3) * 18) * s, h = w * (1.15 + r(4) * 0.4), px = x + (r(5) - 0.5) * w * 0.3, top = y - h * 0.65, foot = y + h * 0.35;
      d += `M${n(x - w)} ${n(foot)}L${n(x - w * 0.45)} ${n(y - h * 0.12)}L${n(px)} ${n(top)}L${n(x + w * 0.5)} ${n(y - h * 0.05)}L${n(x + w)} ${n(foot)}Z`;
      dark += `M${n(px)} ${n(top)}L${n(x + w * 0.5)} ${n(y - h * 0.05)}L${n(x + w)} ${n(foot)}L${n(x + w * 0.2)} ${n(foot)}L${n(px + w * 0.16)} ${n(y)}L${n(px - w * 0.04)} ${n(y - h * 0.22)}Z`;
      cut += `M${n(x - w * 0.42)} ${n(y + h * 0.05)}l${n(-w * 0.16)} ${n(h * 0.18)}M${n(x - w * 0.18)} ${n(y - h * 0.12)}l${n(-w * 0.12)} ${n(h * 0.24)}`;
    }, () => { if (d) out.push({ d, fill: k.light, stroke: t.ink, width: 2 * s }, { d: dark, fill: t.ink, opacity: 0.4 }, { d: cut, stroke: t.ink, width: 1.3 * s, opacity: 0.7 }); d = dark = cut = ''; });
    return out;
  },
  // Lines along the shore, fainter further out, and ripples.
  water(a, t) {
    const s = t.size / 100;
    let d = '';
    scatter(a, t, 52, (x, y, r) => { const w = (7 + r(3) * 7) * s; d += `M${n(x - w)} ${n(y)}q${n(w / 2)} ${n(-3.4 * s)} ${n(w)} 0t${n(w)} 0`; });
    const shore = t.edge ? [[34, 0.16], [21, 0.2], [10, 0.26]].map(([w, opacity]) => ({ d: a.d, stroke: '#ffffff', width: w * s, opacity, inside: true })) : [];
    return [...shore, { d, stroke: t.ink, width: 1.4 * s, opacity: 0.6, inside: true }];
  },
  dots(a, t) {
    const s = t.size / 100;
    let d = '', ring = '';
    scatter(a, t, 13, (x, y, r) => { if (r(4) > 0.93) ring += circle(x, y, (2.2 + r(3) * 2) * s); else d += circle(x, y, (0.5 + r(3) * 0.75) * s); });
    return [{ d, fill: t.ink, opacity: 0.6, inside: true }, { d: ring, stroke: t.ink, width: s, opacity: 0.7, inside: true }];
  },
  drifts(a, t) {
    const s = t.size / 100;
    let d = '';
    scatter(a, t, 46, (x, y, r) => { const w = (9 + r(3) * 12) * s; d += `M${n(x - w)} ${n(y)}q${n(w)} ${n(-w * 0.45)} ${n(w * 2)} 0`; });
    return [{ d, stroke: t.ink, width: 1.4 * s, opacity: 0.8, inside: true }];
  },
  reeds(a, t) {
    const s = t.size / 100;
    let d = '', pool = '';
    scatter(a, t, 38, (x, y, r) => {
      if (r(4) > 0.45) { d += `M${n(x - 7 * s)} ${n(y)}h${n(14 * s)}`; for (const k of [-4, 0, 4]) d += `M${n(x + k * s)} ${n(y)}l${n(k * 0.35 * s)} ${n((-8 - r(5 + k + 4) * 5) * s)}`; }
      else { const w = (9 + r(3) * 8) * s; pool += `M${n(x - w)} ${n(y)}q0 ${n(-w * 0.5)} ${n(w)} ${n(-w * 0.45)}t${n(w)} ${n(w * 0.4)}q${n(-w * 0.2)} ${n(w * 0.5)} ${n(-w)} ${n(w * 0.45)}t${n(-w)} ${n(-w * 0.4)}Z`; }
    });
    return [{ d: pool, fill: '#5e8a8a', stroke: t.ink, width: s, opacity: 0.6, inside: true }, { d, stroke: t.ink, width: 1.4 * s, opacity: 0.85, inside: true }];
  },
  cracks(a, t) {
    const s = t.size / 100;
    let d = '';
    scatter(a, t, 42, (x, y, r) => {
      let g = r(3) * Math.PI * 2, px = x, py = y;
      d += `M${n(x)} ${n(y)}`;
      for (let i = 0; i < 4; i++) { g += (r(5 + i) - 0.5) * 1.6; const l = (7 + r(9 + i) * 9) * s; px += Math.cos(g) * l; py += Math.sin(g) * l; d += `L${n(px)} ${n(py)}`; }
    });
    return [{ d, stroke: t.ink, width: 1.8 * s, opacity: 0.85, inside: true }];
  },
  hatch(a, t) {
    const s = t.size / 100;
    let d = '';
    scatter(a, t, 20, (x, y, r) => { const l = (7 + r(3) * 9) * s; d += `M${n(x)} ${n(y)}l${n(l * 0.5)} ${n(l)}`; });
    return [{ d: a.d, stroke: '#000000', width: 26, opacity: 0.35, inside: true }, { d, stroke: t.ink, width: 2 * s, inside: true }];
  },
  // The rest are laid in courses from where the grid's lines are.
  cobbles(a, t) {
    const s = t.size / 100, w = 14.4 * s, h = 12 * s;
    let d = '';
    courses(a, t, w, h, (x, y, r) => { const q = 1 + r(3) * 1.4, W = w - q * 2, H = h - q * 2, c = Math.min(W, H) * 0.4; d += `M${n(x + q + c)} ${n(y + q)}h${n(W - c * 2)}q${n(c)} 0 ${n(c)} ${n(c)}v${n(H - c * 2)}q0 ${n(c)} ${n(-c)} ${n(c)}h${n(-(W - c * 2))}q${n(-c)} 0 ${n(-c)} ${n(-c)}v${n(-(H - c * 2))}q0 ${n(-c)} ${n(c)} ${n(-c)}Z`; }, 0.5);
    return [{ d, fill: '#ffffff', opacity: 0.14, inside: true }, { d, stroke: t.ink, width: 1.1 * s, opacity: t.density ? Math.min(1, t.density / 125) : 0, inside: true }];
  },
  flags(a, t) {
    const s = t.size / 100, w = 72 * s;
    let d = '', crack = '', shade = '';
    courses(a, t, w, w, (x, y, r) => {
      const h = w / 2;
      d += `M${n(x)} ${n(y)}h${n(w)}M${n(x)} ${n(y)}v${n(w)}`;
      if (r(3) < 0.3) d += `M${n(x + h)} ${n(y)}v${n(w)}M${n(x)} ${n(y + h)}h${n(w)}`;
      else if (r(3) < 0.55) d += `M${n(x + h)} ${n(y)}v${n(w)}`;
      else if (r(3) < 0.8) d += `M${n(x)} ${n(y + h)}h${n(w)}`;
      if (r(4) < 0.35) shade += `M${n(x)} ${n(y)}h${n(w)}v${n(w)}h${n(-w)}Z`;
      if (r(5) < 0.3 * (t.density / 100)) crack += `M${n(x + r(6) * h)} ${n(y)}l${n(h * 0.25)} ${n(h * 0.4)}l${n(-h * 0.15)} ${n(h * 0.3)}l${n(h * 0.35)} ${n(h * 0.35)}`;
    });
    return [{ d: shade, fill: t.ink, opacity: 0.12, inside: true }, { d, stroke: t.ink, width: 1.8 * s, opacity: 0.75, inside: true }, { d: crack, stroke: t.ink, width: 1.1 * s, opacity: 0.6, inside: true }];
  },
  planks(a, t) {
    const s = t.size / 100, h = 14.4 * s, w = 144 * s;
    let d = '', grain = '', shade = '';
    courses(a, t, w, h, (x, y, r, j) => {
      const q = x + hash(j, 3, t.seed) * w * 0.8;
      d += `M${n(x)} ${n(y)}h${n(w)}M${n(q)} ${n(y)}v${n(h)}`;
      if (r(3) < 0.35) shade += `M${n(q)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}Z`;
      if (r(4) < 0.6 * (t.density / 100)) grain += `M${n(q + 10 * s + r(5) * 40 * s)} ${n(y + h * 0.5)}q${n(14 * s)} ${n(-3 * s)} ${n(34 * s)} 0`;
    });
    return [{ d: shade, fill: t.ink, opacity: 0.14, inside: true }, { d, stroke: t.ink, width: 1.4 * s, opacity: 0.8, inside: true }, { d: grain, stroke: t.ink, width: 0.9 * s, opacity: 0.5, inside: true }];
  },
};
function courses(a, t, w, h, fn, shift = 0) {
  const { box } = a, grow = Math.max(1, Math.sqrt((box.w * box.h) / (w * h) / 20000));
  if (grow > 1) { w *= grow; h *= grow; }
  for (let j = Math.floor((box.y - t.o[1]) / h) - 1; j <= (box.y + box.h - t.o[1]) / h; j++) {
    for (let i = Math.floor((box.x - t.o[0]) / w) - 2; i <= (box.x + box.w - t.o[0]) / w; i++) fn(t.o[0] + (i + (j & 1 ? shift : 0)) * w, t.o[1] + j * h, (k) => hash(i * 7 + k, j * 13 + k * 3, t.seed + k * 101), j);
  }
}

export function parts(obj, boards = []) {
  const t = obj.ext.terrain, k = KINDS[t.kind], out = outline(obj, t, boards), all = out.loops.flat();
  if (!all.length) return { d: '', list: [] };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of all) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const area = { d: out.d, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, inside: insideOf(out.loops) };
  const list = MOTIFS[k.motif](area, t, k).filter((p) => p.d);
  const edge = t.edge > 0 ? [{ d: out.d, stroke: t.edgeColor, width: t.edge }] : [];
  // Trees and peaks stand over the edge of their ground.
  return { d: out.d, list: k.light ? [...edge, ...list] : [...list, ...edge] };
}
