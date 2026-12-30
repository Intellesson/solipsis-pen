// What a stamp is says which layer it goes on, and how: floors and walls are tiles,
// one to a square at the bottom; details lie on the floor; objects stand on it;
// what is overhead goes over them. An edge is only colors, for a ground's bubbled
// edge (the map-edges extension).
//
// Tiles: stamps that fill their square edge to edge (tile: true), so a floor is
// put together from pieces that can be picked up, swapped and deleted. Each is a
// group on the map's Terrain layer whose look has ext['map-tile'] ({ ground, stamp, solid? }); one put down
// takes the place of what tiles lie there. fixed: true is one that has a right
// way up (planks), so it isn't turned at random.

import { ed, insertObjects } from '/js/editor.js';
import { groupLooks, isEditable } from '/js/doc.js';
import { bounds, unionBounds } from '/js/geometry.js';
import { CELL, cornersOf } from '/ext/role-play/grid.js';

export const CATEGORIES = [['floor', 'Floor', 'terrain'], ['wall', 'Wall', 'terrain'], ['detail', 'Floor Detail', 'details'], ['object', 'Object', 'objects'], ['overhead', 'Overhead', 'overhead'], ['edge', 'Bubble Edge', null]];
export const isTile = (category) => category === 'floor' || category === 'wall';
export const roleOf = (s) => CATEGORIES.find(([k]) => k === s.category)?.[2] || 'objects';
// The ground a floor is of: versions of one (Basalt, Basalt 2) are the same.
export const groundOf = (s) => s.ground || s.name.toLowerCase().replace(/[\s\d]+$/, '') || 'floor';
export const TILE = 'map-tile';
// What map-edges fills in: use(stamp, place) gives the ground there that edge.
export const edgeHooks = { use: null };
// A hair over its square, so no line shows between two.
export const OVER = 1.008;
export const across = (s, size = 1) => Math.max(1, Math.round(s.size * size)) / s.size;
export const quarter = (turn) => Math.round((turn || 0) / 90) * 90;
export const anyTurn = (s) => (s.fixed ? 0 : Math.floor(Math.random() * 4) * 90);

// A ready-drawn tile on a map of hexes: its ground the hex's shape, the rest drawn in.
const hexes = new Map();
export function shaped(s, kind) {
  if (!s.tile || s.art || kind === 'square') return s;
  const key = `${kind}/${s.id}`;
  if (!hexes.has(key)) {
    const pts = cornersOf(kind, { x: 0, y: 0, width: CELL * 3, height: CELL * 3 }, 0, 0), cx = pts.reduce((n, p) => n + p[0], 0) / 6, cy = pts.reduce((n, p) => n + p[1], 0) / 6, k = 100 / CELL;
    const d = `M${pts.map(([x, y]) => `${((x - cx) * k).toFixed(2)} ${((y - cy) * k).toFixed(2)}`).join('L')}Z`;
    hexes.set(key, { ...s, inset: 0.74, parts: [[d, ...s.parts[0].slice(1)], ...s.parts.slice(1)] });
  }
  return hexes.get(key);
}

export function mark(objs, s) {
  const g = objs[0]?.groups?.[0];
  if (g) groupLooks.set(g, { ...groupLooks.get(g), ext: { [TILE]: { ground: groundOf(s), stamp: s.id, ...(s.category === 'wall' && { solid: true }) } } });
  return objs;
}
export const tileOf = (o) => (o.groups || []).find((g) => groupLooks.get(g)?.ext?.[TILE]);
// Whether anything picked is a tile, or lies on the layer as one: [{ x, y, objs }], x, y its middle.
export function tilesOn(layer) {
  const by = new Map();
  for (const o of layer.objects) { const g = tileOf(o); if (g && isEditable(o, layer)) { if (!by.has(g)) by.set(g, []); by.get(g).push(o); } }
  return [...by.values()].map((objs) => { const b = unionBounds(objs.map(bounds).filter(Boolean)); return b && { x: b.x + b.w / 2, y: b.y + b.h / 2, size: b.w / OVER, objs }; }).filter(Boolean);
}
// What a square is when its floor is taken away: the solid ground nearest to it, if
// the map has any; nothing under solid ground itself. laid is tilesOn()'s list.
export function under(x, y, laid) {
  const of = (t) => groupLooks.get(tileOf(t.objs[0]))?.ext?.[TILE];
  if (laid.some((t) => Math.abs(t.x - x) < t.size / 2 && Math.abs(t.y - y) < t.size / 2 && of(t).solid)) return null;
  let best = null, far = Infinity;
  for (const t of laid) { const d = Math.hypot(t.x - x, t.y - y); if (d < far && of(t).solid) { far = d; best = t; } }
  return best && of(best).stamp;
}
// Puts tiles down and takes away the ones under them: places is [{ x, y, half (half its side), objs }],
// objs left out to only take away. laid is tilesOn()'s list, kept up to date. Gives how many went.
export function layTiles(layer, places, laid = tilesOn(layer)) {
  const gone = new Set();
  let n = 0;
  for (const p of places) {
    for (let i = laid.length - 1; i >= 0; i--) if (Math.abs(laid[i].x - p.x) < p.half - 1 && Math.abs(laid[i].y - p.y) < p.half - 1) { for (const o of laid[i].objs) gone.add(o); laid.splice(i, 1); n++; }
    if (p.objs) laid.push({ x: p.x, y: p.y, objs: p.objs });
  }
  if (gone.size) { layer.objects = layer.objects.filter((o) => !gone.has(o)); for (const o of gone) ed.selection.delete(o.id); }
  const fresh = places.flatMap((p) => p.objs || []).filter((o) => !gone.has(o));
  if (fresh.length) insertObjects(layer, fresh);
  return n;
}
