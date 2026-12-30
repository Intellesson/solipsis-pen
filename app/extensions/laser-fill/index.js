// Fill: a cut mode that sweeps an area with lines. The outlines are turned so
// that the lines lie flat, their edges put in the row they cross, and each row
// is burned where it is inside.

import { addMode } from '/ext/lasercutting/index.js';
import { breathe } from '/js/loading.js';

const turned = (p, c, s) => ({ x: p.x * c + p.y * s, y: p.y * c - p.x * s });
const MOST = 100000;   // rows in one go

// Where one shape is inside, row by row: Map(row -> [[from, to], …]).
function rowsOf(shape, step, c, s) {
  const hits = new Map();
  for (const { pts } of shape.polys) {
    for (let i = 0; i < pts.length; i++) {
      let a = turned(pts[i], c, s), b = turned(pts[(i + 1) % pts.length], c, s), dir = 1;
      if (a.y === b.y) continue;
      if (a.y > b.y) { [a, b] = [b, a]; dir = -1; }
      const slope = (b.x - a.x) / (b.y - a.y);
      for (let k = Math.ceil(a.y / step - 0.5); (k + 0.5) * step < b.y; k++) {
        if (!hits.has(k)) hits.set(k, []);
        hits.get(k).push([a.x + ((k + 0.5) * step - a.y) * slope, dir]);
      }
    }
  }
  const evenodd = shape.rule === 'evenodd', out = new Map();
  for (const [k, list] of hits) {
    list.sort((p, q) => p[0] - q[0]);
    const spans = [];
    let wind = 0, from = 0;
    for (const [x, dir] of list) {
      const was = evenodd ? wind & 1 : wind;
      wind += dir;
      const now = evenodd ? wind & 1 : wind;
      if (!was && now) from = x; else if (was && !now && x > from) spans.push([from, x]);
    }
    if (spans.length) out.set(k, spans);
  }
  return out;
}

// The spans of a row put together: everywhere any shape is, or (holes) where
// an odd number of them are.
function joined(spans, holes) {
  const ends = spans.flatMap(([a, b]) => [[a, 1], [b, -1]]).sort((p, q) => p[0] - q[0] || q[1] - p[1]), out = [];
  let n = 0, from = 0;
  for (const [x, d] of ends) {
    const was = holes ? n & 1 : n;
    n += d;
    const now = holes ? n & 1 : n;
    if (!was && now) { if (out.length && x - out.at(-1)[1] < 1e-4) from = out.pop()[0]; else from = x; } else if (was && !now && x > from) out.push([from, x]);
  }
  return out;
}

async function sweep(shapes, cut, angle, job) {
  const step = cut.interval, rad = (angle * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad), rows = new Map();
  for (const shape of shapes) {
    for (const [k, spans] of rowsOf(shape, step, c, s)) { if (!rows.has(k)) rows.set(k, []); rows.get(k).push(...spans); }
    await breathe();
  }
  const keys = [...rows.keys()].sort((a, b) => a - b), out = [];
  if (keys.length > MOST) { job.warn(`An engraving needs ${keys.length} lines: use a wider interval.`); return []; }
  let back = false;
  for (const k of keys) {
    const spans = joined(rows.get(k), cut.overlaps === 'holes'), y = (k + 0.5) * step;
    if (!spans.length) continue;
    const at = (x) => turned({ x, y }, c, -s), over = cut.overscan || 0, flat = [];
    for (const [a, b] of spans) flat.push([a, 0], [b, 1]);
    if (over) { flat.unshift([spans[0][0] - over, 0]); flat.push([spans.at(-1)[1] + over, 0]); }
    // Backwards, what is burned on the way to a point is what was burned on the way from it.
    const line = back ? flat.map(([x], i) => [x, i === flat.length - 1 ? 0 : flat[i + 1][1]]).reverse() : flat;
    out.push({ pts: line.map(([x, p]) => ({ ...at(x), s: p })), raster: true });
    if (cut.bothWays) back = !back;
  }
  return out;
}

export function activate(api) {
  addMode(api, {
    id: 'fill', name: 'Fill', paints: 'fill', purposes: ['engrave'],
    fields: [
      { key: 'interval', label: 'Interval', unit: 'mm', value: 0.1, min: 0.01, max: 10, step: 0.01 },
      { key: 'angle', label: 'Angle', unit: '°', value: 0, min: -360, max: 360 },
      { key: 'overscan', label: 'Overscan', unit: 'mm', value: 2.5, min: 0, max: 100, title: 'How far the head runs past each line, laser off' },
      { key: 'overlaps', label: 'Overlaps', value: 'join', options: [['join', 'Join'], ['holes', 'Make Holes']] },
      { key: 'fillOrder', label: 'Order', value: 'all', options: [['all', 'All in One'], ['shape', 'Shape by Shape']] },
      { key: 'crosshatch', label: 'Crosshatch', value: false, check: true },
      { key: 'bothWays', label: 'Both Ways', value: true, check: true },
    ],
    async make(op, job) {
      const areas = op.shapes.map((s) => s.area()).filter((s) => s.polys.length), out = [];
      let sets = [areas];
      if (op.cut.fillOrder === 'shape') { const by = new Map(); for (const a of areas) { if (!by.has(a.id)) by.set(a.id, []); by.get(a.id).push(a); } sets = [...by.values()]; }
      for (const set of sets) for (const extra of op.cut.crosshatch ? [0, 90] : [0]) out.push(...await sweep(set, op.cut, op.cut.angle + extra, job));
      return out;
    },
  });
}
