// The pure part of Map Export: a Universal VTT file (the .dd2vtt format
// Dungeondraft writes; Roll20 reads it itself, Foundry through a module).
// No DOM (test/role-play.mjs). Every place in one is in squares from the map's top
// left. Walls that lie under a door or window are cut there, since the door
// takes the wall's place.

import { subpaths, flatten } from '/js/geometry.js';

const r = (v) => Math.round(v * 1e4) / 1e4;

// The walls, doors and lights of a board, from the objects' own data, so it
// works whether or not Map Walls is on: { walls: [[{x,y}…]], portals, lights }.
export function sightOf(objects, box, cell) {
  const at = (p) => ({ x: (p.x - box.x) / cell, y: (p.y - box.y) / cell }), W = box.width / cell, H = box.height / cell;
  const on = (pts) => Math.max(...pts.map((p) => p.x)) >= -0.01 && Math.min(...pts.map((p) => p.x)) <= W + 0.01 && Math.max(...pts.map((p) => p.y)) >= -0.01 && Math.min(...pts.map((p) => p.y)) <= H + 0.01;
  const doors = [], lines = [], lights = [];
  for (const o of objects) {
    const w = o.ext?.wall, l = o.ext?.light;
    if (l) {
      const xs = o.nodes.map((n) => n.x), ys = o.nodes.map((n) => n.y), p = at({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 });
      if (on([p])) lights.push({ position: { x: r(p.x), y: r(p.y) }, range: r(l.range), intensity: r(l.intensity), color: `ff${l.color.slice(1).toLowerCase()}`, shadows: !!l.shadows });
    } else if (w && (w.type === 'door' || w.type === 'window')) {
      if (o.nodes.length < 2) continue;
      const a = at(o.nodes[0]), b = at(o.nodes.at(-1));
      if (on([a, b])) doors.push({ a, b, window: w.type === 'window' });
    } else if (w) {
      for (const s of subpaths(o)) {
        const pts = flatten({ nodes: s.nodes, closed: s.closed }, 8).map(at);
        if (pts.length > 1 && on(pts)) lines.push(pts);
      }
    }
  }
  const walls = lines.flatMap((pts) => cut(pts, doors));
  const portals = doors.map(({ a, b, window }) => ({
    position: { x: r((a.x + b.x) / 2), y: r((a.y + b.y) / 2) }, bounds: [{ x: r(a.x), y: r(a.y) }, { x: r(b.x), y: r(b.y) }],
    rotation: r(Math.atan2(b.y - a.y, b.x - a.x)), closed: !window, freestanding: false,
  }));
  return { walls, portals, lights };
}

// A run of wall without the stretches doors lie on, as runs.
function cut(pts, doors) {
  const out = [];
  let run = [pts[0]];
  const end = () => { if (run.length > 1) out.push(run); run = []; };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, gaps = [];
    for (const d of doors) {
      const t = [d.a, d.b].map((p) => ({ t: (p.x - a.x) * ux + (p.y - a.y) * uy, off: Math.abs((p.y - a.y) * ux - (p.x - a.x) * uy) }));
      if (t.some((k) => k.off > 0.15)) continue;
      const from = Math.max(0, Math.min(t[0].t, t[1].t)), to = Math.min(len, Math.max(t[0].t, t[1].t));
      if (to - from > 0.01) gaps.push([from, to]);
    }
    gaps.sort((p, q) => p[0] - q[0]);
    const p = (t) => ({ x: a.x + ux * t, y: a.y + uy * t });
    let t = 0;
    for (const [from, to] of gaps) {
      if (from > t + 1e-6) { if (!run.length) run = [p(t)]; run.push(p(from)); }
      if (from >= t - 1e-6) end();
      t = Math.max(t, to);
      run = [];
    }
    if (len - t > 1e-6) { if (!run.length) run = [p(t)]; run.push(b); } else if (!gaps.length) run.push(b);
  }
  end();
  // A closed run that began in the middle of a stretch of wall joins up again.
  const first = out[0], last = out.at(-1), near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
  if (out.length > 1 && near(first[0], last.at(-1))) { out.pop(); out[0] = [...last, ...first.slice(1)]; }
  return out.map((l) => l.map((p) => ({ x: r(p.x), y: r(p.y) })));
}

// The file. image: the picture as base64.
export function uvttOf({ cols, rows, pixels, walls, portals, lights, image }) {
  return JSON.stringify({
    format: 0.3,
    resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: cols, y: rows }, pixels_per_grid: pixels },
    line_of_sight: walls, objects_line_of_sight: [], portals,
    environment: { baked_lighting: false, ambient_light: 'ffffffff' }, lights, image,
  });
}
