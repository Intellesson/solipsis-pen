// Recolor Artwork's pure part: the colours of objects, mapping them, merging
// the nearest, and the Edit Colors arithmetic. No DOM (test/recolor.mjs).

const HEX = /^#[0-9a-f]{6}$/;
export const isHex = (c) => typeof c === 'string' && HEX.test(c);
export const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));
export const hexOf = (rgb) => `#${rgb.map((v) => clamp255(v).toString(16).padStart(2, '0')).join('')}`;

// skip(o): o's fill stands for something else (a pattern's fallback colour).
const paints = (o, skip) => [...(skip?.(o) ? [] : [o.fill]), o.stroke, ...(o.text?.runs || []).flatMap((r) => [r.fill, r.stroke])];

// Every colour objs use (fills, strokes, gradient stops, type runs), as
// [hex, count] most used first.
export function colorsOf(objs, skip = null) {
  const n = new Map();
  const add = (c) => { if (isHex(c)) n.set(c, (n.get(c) || 0) + 1); };
  for (const o of objs) {
    for (const p of paints(o, skip)) {
      if (typeof p === 'string') add(p);
      else if (Array.isArray(p?.stops)) for (const s of p.stops) add(s[1]);
    }
  }
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

// Paint p with each colour passed through fn(hex).
export const mapPaint = (p, fn) => (isHex(p) ? fn(p)
  : Array.isArray(p?.stops) ? { ...p, stops: p.stops.map((s) => (isHex(s[1]) ? [s[0], fn(s[1]), s[2]] : s)) } : p);

// The new paint of o: { fill?, stroke?, text? } (only what changes; text a
// new object with its runs recoloured).
export function mappedLook(o, fn, skip = null) {
  const out = {};
  if (!skip?.(o)) { const f = mapPaint(o.fill, fn); if (JSON.stringify(f) !== JSON.stringify(o.fill)) out.fill = f; }
  const s = mapPaint(o.stroke, fn);
  if (JSON.stringify(s) !== JSON.stringify(o.stroke)) out.stroke = s;
  if (o.text?.runs?.some((r) => 'fill' in r || 'stroke' in r)) {
    const runs = o.text.runs.map((r) => ({ ...r, ...('fill' in r && { fill: mapPaint(r.fill, fn) }), ...('stroke' in r && { stroke: mapPaint(r.stroke, fn) }) }));
    if (JSON.stringify(runs) !== JSON.stringify(o.text.runs)) out.text = { ...o.text, runs };
  }
  return out;
}

// How far apart two colours look (redmean, close to how far they read).
export function distance(a, b) {
  const [r1, g1, b1] = rgbOf(a), [r2, g2, b2] = rgbOf(b);
  const rm = (r1 + r2) / 2, dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

// Merges the nearest colours until n are left: Map hex -> the colour it
// becomes, the most used of its group (an existing colour, so inks stay).
export function reduce(colors, n) {
  let groups = colors.map(([hex, count]) => ({ rep: hex, count, members: [hex] }));
  n = Math.max(1, Math.floor(n));
  while (groups.length > n) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const d = distance(groups[i].rep, groups[j].rep);
        if (!best || d < best.d) best = { i, j, d };
      }
    }
    const a = groups[best.i], b = groups[best.j];
    const keep = a.count >= b.count ? a : b;
    const merged = { rep: keep.rep, count: a.count + b.count, members: [...a.members, ...b.members] };
    groups = groups.filter((_, k) => k !== best.i && k !== best.j).concat(merged);
  }
  const out = new Map();
  for (const g of groups) for (const m of g.members) out.set(m, g.rep);
  return out;
}

// list shuffled (Fisher-Yates) with rand() in 0..1; never left as it was when it can change.
export function shuffle(list, rand = Math.random) {
  const out = list.slice();
  for (let tries = 0; tries < 8; tries++) {
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    if (out.some((v, i) => v !== list[i]) || new Set(list).size < 2) break;
  }
  return out;
}

// ---------- Edit Colors ----------

export const invertHex = (hex) => hexOf(rgbOf(hex).map((v) => 255 - v));
export const lightness = (hex) => { const [r, g, b] = rgbOf(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
export const grayHex = (hex) => { const v = lightness(hex) * 255; return hexOf([v, v, v]); };
// Adjust Color Balance in RGB: each channel moved by its percentage of full.
export const balanceRgb = (hex, d) => hexOf(rgbOf(hex).map((v, i) => v + (d[i] || 0) * 2.55));
// …and in CMYK: each ink moved by its percentage, 0..1 kept.
export const balanceInk = (ink, d) => ink.map((v, i) => Math.max(0, Math.min(1, v + (d[i] || 0) / 100)));
