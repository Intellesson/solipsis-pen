// Pattern swatches' pure part: tiling and cleaning, no DOM (test/patterns.mjs).
//
// A pattern is { id, name, kind, w, h, hex, art }: art is plain objects in
// the tile's own space, where the tile is 0..w by 0..h with the art centred
// in it; hex is the fallback colour objects filled with it carry as their
// fill. Tiles repeat on a lattice: Grid steps (w, 0) and (0, h); Brick by Row
// shifts every other row by half a tile, Brick by Column every other column.

export const KINDS = [['grid', 'Grid'], ['brick-row', 'Brick by Row'], ['brick-col', 'Brick by Column']];
const KIND_IDS = KINDS.map(([k]) => k);
const HEX = /^#[0-9a-f]{6}$/;
const ID = /^[\w-]{1,80}$/;

const finite = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const within = (v, lo, hi, d) => Math.min(hi, Math.max(lo, finite(v, d)));

// The lattice's two steps, and the cell an SVG <pattern> repeats (the
// smallest box the lattice repeats on).
export function lattice(kind, w, h) {
  if (kind === 'brick-row') return { a: [w, 0], b: [w / 2, h], cw: w, ch: 2 * h };
  if (kind === 'brick-col') return { a: [w, h / 2], b: [0, h], cw: 2 * w, ch: h };
  return { a: [w, 0], b: [0, h], cw: w, ch: h };
}

const hits = (b, x, y, r) => b.x + x < r.x + r.w && b.x + b.w + x > r.x && b.y + y < r.y + r.h && b.y + b.h + y > r.y;

// The lattice offsets [x, y] at which a copy of art (its box, box) touches
// region ({ x, y, w, h }, in the pattern's space), or null past max of them.
export function tilesOver(kind, w, h, box, region, max = 5000) {
  if (!box || !(w > 0) || !(h > 0)) return [];
  const { a, b } = lattice(kind, w, h);
  const det = a[0] * b[1] - a[1] * b[0];
  // The offsets that could matter make a box; its corners in lattice steps.
  const x0 = region.x - (box.x + box.w), x1 = region.x + region.w - box.x;
  const y0 = region.y - (box.y + box.h), y1 = region.y + region.h - box.y;
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    const i = (x * b[1] - y * b[0]) / det, j = (a[0] * y - a[1] * x) / det;
    i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
  }
  i0 = Math.floor(i0) - 1; i1 = Math.ceil(i1) + 1; j0 = Math.floor(j0) - 1; j1 = Math.ceil(j1) + 1;
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > max * 4 + 64) return null;
  const out = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const x = i * a[0] + j * b[0], y = i * a[1] + j * b[1];
      if (hits(box, x, y, region)) { out.push([x, y]); if (out.length > max) return null; }
    }
  }
  return out;
}

// What one SVG <pattern> cell draws: its size and the offsets of the copies
// of the art that show in it (art that spills over the tile included).
export function cellOf(kind, w, h, box) {
  const { cw, ch } = lattice(kind, w, h);
  return { cw, ch, offsets: tilesOver(kind, w, h, box, { x: 0, y: 0, w: cw, h: ch }, 400) || [[0, 0]] };
}

// The box region (in document space) covers in the pattern's space, for the
// pattern matrix m ([a, b, c, d, e, f], pattern space to document space).
export function regionIn(m, r) {
  const d = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(d) < 1e-12) return null;
  const inv = [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]
    .map(([x, y]) => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// The colour most of art is painted with (fills first), for the fallback.
export function mainColor(art) {
  const n = new Map();
  for (const o of art) {
    for (const [p, wgt] of [[o.fill, 2], [o.stroke, 1]]) {
      const c = typeof p === 'string' ? p : p?.stops?.[0]?.[1];
      if (typeof c === 'string' && HEX.test(c)) n.set(c, (n.get(c) || 0) + wgt);
    }
  }
  let best = '#808080', most = 0;
  for (const [c, k] of n) if (k > most) { best = c; most = k; }
  return best;
}

// hex, or the nearest hex to it that taken(key without #) says is free.
export function freeHex(hex, taken) {
  const key = hex.slice(1), v = [0, 2, 4].map((i) => parseInt(key.slice(i, i + 2), 16));
  if (!taken(key)) return hex;
  for (let d = 1; d < 256; d++) {
    for (const ch of [2, 1, 0]) {
      for (const sign of [1, -1]) {
        const w = v.slice();
        w[ch] += sign * d;
        if (w[ch] < 0 || w[ch] > 255) continue;
        const k = w.map((x) => x.toString(16).padStart(2, '0')).join('');
        if (!taken(k)) return `#${k}`;
      }
    }
  }
  return hex;
}

// One pattern from a file. cleanArt(list) cleans its objects (the page hands
// it the document's own cleaner); null when nothing drawable is left.
export function cleanPattern(p, cleanArt) {
  if (!p || typeof p !== 'object' || !ID.test(String(p.id || ''))) return null;
  const art = cleanArt(Array.isArray(p.art) ? p.art.slice(0, 2000) : []);
  if (!art.length) return null;
  return {
    id: String(p.id),
    name: String(p.name || 'Pattern').slice(0, 200),
    kind: KIND_IDS.includes(p.kind) ? p.kind : 'grid',
    w: within(p.w, 0.1, 16000, 100),
    h: within(p.h, 0.1, 16000, 100),
    hex: typeof p.hex === 'string' && HEX.test(p.hex.toLowerCase()) ? p.hex.toLowerCase() : '#808080',
    art,
  };
}

// An object's pattern fill, obj.ext.pattern: { id, m, hex }.
export function cleanFill(v) {
  if (!v || typeof v !== 'object' || !ID.test(String(v.id || ''))) return undefined;
  const m = Array.isArray(v.m) && v.m.length === 6 && v.m.every((n) => Number.isFinite(n)) ? v.m.slice() : [1, 0, 0, 1, 0, 0];
  const hex = typeof v.hex === 'string' && HEX.test(v.hex.toLowerCase()) ? v.hex.toLowerCase() : null;
  return hex ? { id: String(v.id), m, hex } : undefined;
}
