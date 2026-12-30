// The pure part of Natural Edges (test/role-play.mjs): the squares of a floor grown
// outwards into a bumpy outline. It only ever goes outside them, so they stay
// whole, and each bump comes from its place on the map alone: adding a square
// changes the outline there and nowhere else.

import { CELL, loopsOf } from '/ext/role-play/grid.js';

const REACH = 0.4 * CELL;
// 0 to 1, the same for the same place.
export function chance(x, y) {
  let h = Math.imul(Math.round(x * 4) ^ 0x5bd1e995, 0x27d4eb2f) ^ Math.imul(Math.round(y * 4) + 0x165667b1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
// A loop of corners (grid.js loopsOf()) as smooth nodes: bulge 0 to 1 how far it goes out,
// bumps how many to a square. It stays on the board. necks: the corners
// ('x,y') where two squares touch at that corner only.
export function bubble(loop, box, { bulge = 0.6, bumps = 2 } = {}, necks = new Set()) {
  const far = (x, y) => bulge * REACH * (0.35 + 0.65 * chance(x - box.x, y - box.y)), out = [];
  const put = (x, y, nx, ny, by) => out.push([Math.min(box.x + box.width, Math.max(box.x, x + nx * by)), Math.min(box.y + box.height, Math.max(box.y, y + ny * by))]);
  const n = loop.length, side = (i) => { const a = loop[i % n], b = loop[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return { a, b, l, nx: (b[1] - a[1]) / l, ny: -(b[0] - a[0]) / l }; };
  for (let i = 0; i < n; i++) {
    const was = side(i + n - 1), s = side(i), [x, y] = s.a, mx = was.nx + s.nx, my = was.ny + s.ny, m = Math.hypot(mx, my) || 1;
    // A corner that sticks out is rounded off, one that goes in is filled a little.
    const inward = was.nx * s.ny - was.ny * s.nx < 0;
    put(x, y, mx / m, my / m, necks.has(`${x},${y}`) ? bulge * REACH : far(x, y) * (inward ? 0.7 : 0.95));
    const steps = Math.max(1, Math.round((s.l / CELL) * bumps));
    // Bumps too near a neck would run into it.
    const clear = (p, along) => !necks.has(`${p[0]},${p[1]}`) || along > bulge * REACH * 1.2;
    for (let k = 1; k < steps; k++) if (clear(s.a, (s.l * k) / steps) && clear(s.b, s.l - (s.l * k) / steps)) { const px = x + ((s.b[0] - x) * k) / steps, py = y + ((s.b[1] - y) * k) / steps; put(px, py, s.nx, s.ny, far(px, py)); }
  }
  const c = out.length, keep = (v, lo, size) => Math.min(lo + size, Math.max(lo, v));
  return out.map(([x, y], i) => {
    const [ax, ay] = out[(i + c - 1) % c], [bx, by] = out[(i + 1) % c], tx = (bx - ax) / 6, ty = (by - ay) / 6;
    return { x, y, ix: keep(x - tx, box.x, box.width), iy: keep(y - ty, box.y, box.height), ox: keep(x + tx, box.x, box.width), oy: keep(y + ty, box.y, box.height) };
  });
}
// The outline round squares: where two touch at a corner only it runs through it, a neck
// between them. Each outlined by itself, the two bulged over one another there.
export function outlines(kind, box, cells, set) {
  const loops = loopsOf(kind, box, cells, true), seen = new Set(), necks = new Set();
  for (const p of loops.flat()) { const k = `${p[0]},${p[1]}`; if (seen.has(k)) necks.add(k); seen.add(k); }
  return loops.map((l) => bubble(l, box, set, necks));
}
// Which ground lies over which: what is solid lowest, then the one there is most of.
export const ranked = (grounds) => [...grounds].sort((a, b) => !!b.solid - !!a.solid || b.cells.length - a.cells.length || (a.ground < b.ground ? -1 : 1));
export const darker = (hex, by = 0.5) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * by).toString(16).padStart(2, '0')).join('')}`;
