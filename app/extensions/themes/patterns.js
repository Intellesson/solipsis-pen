// What a theme may have behind the artwork: tiles that repeat without a seam,
// drawn once on a small canvas and then only a picture, so they cost nothing
// while working. Each draws with g (a 2D context, SIZE square, already filled
// with the canvas's colour), k (the look's colours in full) and r (random
// numbers, the same every time). The names are what the theme maker lists.

export const SIZE = 512;

// Clouds are the exception, a new sky each day (sky.js). A pattern may be drawn
// smaller than it is shown (size, shown).
import { field, tint } from './sky.js';

// The same numbers every time, so a theme always looks the same.
export function numbers(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Draws at x, y and again over each edge it reaches past.
function wrapped(x, y, reach, draw, size = SIZE) {
  for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
    const px = x + ox, py = y + oy;
    if (px > -reach && px < size + reach && py > -reach && py < size + reach) draw(px, py);
  }
}
const see = (hex, a) => hex + Math.round(a * 255).toString(16).padStart(2, '0');
const SOFT = [[0, 1], [0.35, 0.62], [0.7, 0.18], [1, 0]], PUFF = [[0, 1], [0.62, 0.92], [0.85, 0.4], [1, 0]];
function cloud(g, x, y, r, colour, a, edge = SOFT, size = SIZE) {
  wrapped(x, y, r, (px, py) => {
    const f = g.createRadialGradient(px, py, 0, px, py, r);
    for (const [t, k] of edge) f.addColorStop(t, see(colour, a * k));
    g.fillStyle = f;
    g.fillRect(px - r, py - r, r * 2, r * 2);
  }, size);
}

// Stars are round, most of them faint and small, the largest in a soft glow:
// the far ones, those that drift and those that twinkle ([how many, how large]).
const WIDE = 1024, FIELDS = [[560, 0.7], [250, 1.1], [150, 1.35]];
function nebulae(g, k, r) {
  for (let i = 0; i < 16; i++) cloud(g, r() * WIDE, r() * WIDE, 110 + r() * 210, i % 2 ? k.accent : k.pattern, 0.08 + r() * 0.09, SOFT, WIDE);
}
function stars(g, k, r, n, big) {
  for (let i = 0; i < n; i++) {
    const x = r() * WIDE, y = r() * WIDE, bright = r() ** 4, size = 0.3 + bright * big, tint = r();
    const colour = tint < 0.14 ? k.accent : tint < 0.24 ? k.pattern : '#ffffff';
    if (bright > 0.45) cloud(g, x, y, size * 5, colour, 0.28, SOFT, WIDE);
    g.fillStyle = see(colour, 0.3 + r() * 0.35 + bright * 0.35);
    wrapped(x, y, 3, (px, py) => { g.beginPath(); g.arc(px, py, size, 0, 7); g.fill(); }, WIDE);
  }
}

// The sky: a still haze, high thin cloud, and heaps of cloud nearer by. The
// shapes are kept while only the colours change (the theme maker).
const SKY = [
  { size: 160, cells: [2, 3], cover: 0.6, detail: 4, paint: { soft: 0.9, most: 0.3 } },
  { size: 320, cells: [2, 5], cover: 0.36, detail: 6, warp: 0.6, paint: { soft: 0.7, most: 0.5 } },
  { size: 640, cells: [3, 5], cover: 0.27, detail: 7, warp: 0.3, paint: { soft: 0.24, most: 0.97 } },
];
const shapes = new Map();
function heavens(g, k, r, i) {
  const size = SKY[i].size, full = PATTERNS.clouds.size, key = `${day()} ${i}`;
  if (!shapes.has(key)) {
    for (const old of shapes.keys()) if (!old.startsWith(`${day()} `)) shapes.delete(old);
    shapes.set(key, field(size, numbers(day() * 31 + i), SKY[i]));
  }
  const rgb = (hex) => hex.match(/[0-9a-f]{2}/gi).map((v) => parseInt(v, 16)), lit = rgb(k.pattern), under = rgb(k.canvas);
  const shade = lit.map((v, c) => v * 0.35 + under[c] * 0.65 * 0.9);
  const cv = Object.assign(document.createElement('canvas'), { width: size, height: size });
  cv.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(tint(shapes.get(key), size, { lit, shade, ...SKY[i].paint }), size, size), 0, 0);
  g.drawImage(cv, 0, 0, full, full);
}
// A new sky every day; the same one all day, so a start or a reload shows no change.
const day = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);

export const PATTERNS = {
  dots: { name: 'Dots', draw(g, k) {
    g.fillStyle = k.pattern;
    for (let y = 8; y < SIZE; y += 16) for (let x = 8; x < SIZE; x += 16) { g.beginPath(); g.arc(x, y, 1.3, 0, 7); g.fill(); }
  } },
  grid: { name: 'Grid', draw(g, k) {
    g.fillStyle = see(k.pattern, 0.7);
    for (let i = 0; i < SIZE; i += 32) { g.fillRect(i, 0, 1, SIZE); g.fillRect(0, i, SIZE, 1); }
  } },
  diagonals: { name: 'Diagonals', draw(g, k) {
    g.strokeStyle = see(k.pattern, 0.6);
    g.lineWidth = 5;
    for (let i = -SIZE; i < SIZE * 2; i += 32) { g.beginPath(); g.moveTo(i, -8); g.lineTo(i + SIZE + 16, SIZE + 8); g.stroke(); }
  } },
  // Drawn at half the size it is shown: clouds are soft, and it is a quarter of the memory.
  clouds: { name: 'Clouds', size: 640, shown: 1280, draw(g, k, r) { for (let i = 0; i < 3; i++) heavens(g, k, r, i); }, moves: 'drift', moving: [0, 1, 2].map((i) => (g, k, r) => heavens(g, k, r, i)) },
  stars: { name: 'Stars', size: WIDE, shown: WIDE, draw(g, k, r) { nebulae(g, k, r); for (const [n, big] of FIELDS) stars(g, k, r, n, big); }, moves: 'twinkle', moving: [
    (g, k, r) => { nebulae(g, k, r); stars(g, k, r, ...FIELDS[0]); },
    (g, k, r) => stars(g, k, r, ...FIELDS[1]),
    (g, k, r) => stars(g, k, r, ...FIELDS[2]),
  ] },
  brushwork: { name: 'Brushwork', draw(g, k, r) {
    const paints = [k.pattern, k.canvas, k.background, k.pattern, k.canvas, k.selected, k.accent];
    g.lineCap = 'butt';
    for (let i = 0; i < 260; i++) {
      const x = r() * SIZE, y = r() * SIZE, long = 40 + r() * 90, wide = 8 + r() * 20, turn = -0.9 + r() * 0.7 + (r() < 0.2 ? 1.5 : 0);
      const colour = paints[Math.floor(r() ** 1.6 * paints.length)], hairs = Math.round(wide / 1.6), bend = (r() - 0.5) * 24;
      const set = Array.from({ length: hairs }, () => [r() * 0.22, 0.75 + r() * 0.25, 0.05 + r() * 0.2]);
      wrapped(x, y, long, (px, py) => {
        g.save();
        g.translate(px, py);
        g.rotate(turn);
        g.lineWidth = 1.8;
        set.forEach(([from, to, a], j) => {
          const h = (j / hairs - 0.5) * wide;
          g.strokeStyle = see(colour, a);
          g.beginPath();
          g.moveTo(long * (from - 0.5), h);
          g.quadraticCurveTo(0, h + bend, long * (to - 0.5), h);
          g.stroke();
        });
        g.restore();
      });
    }
  } },
};

// A pattern in a look's colours, as a picture's address; part: one of a moving
// pattern's layers, the first with the canvas's colour behind it, the others
// see-through. The last few are kept, since the theme maker asks at every change.
const drawn = new Map();
export const shownSize = (name) => PATTERNS[name].shown || SIZE;
const keyOf = (name, k, part) => JSON.stringify([name, k, part, day()]);
// The pictures the last start drew, taken as they are if they are today's:
// tiles: what tilesOf() gave, urls: their addresses in the same order.
export const tilesOf = (name, k, parts) => parts.map((p) => keyOf(name, k, p));
export function takeDrawn(tiles, urls) { if (tiles.length === urls.length) tiles.forEach((key, i) => drawn.set(key, urls[i])); }
export function patternUrl(name, k, part = -1) {
  const key = keyOf(name, k, part);
  if (!drawn.has(key)) {
    const size = PATTERNS[name].size || SIZE, cv = Object.assign(document.createElement('canvas'), { width: size, height: size }), g = cv.getContext('2d', { willReadFrequently: true });
    if (part < 1) { g.fillStyle = k.canvas; g.fillRect(0, 0, size, size); }
    (part < 0 ? PATTERNS[name].draw : PATTERNS[name].moving[part])(g, k, numbers(7 + Math.max(0, part)));
    if (drawn.size > 12) drawn.delete(drawn.keys().next().value);
    drawn.set(key, cv.toDataURL('image/webp', 0.9));
  }
  return drawn.get(key);
}
