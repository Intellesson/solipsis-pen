// Cut Order: a step after the paths are made. A path waits until everything
// inside it is cut, and the nearest that isn't waiting goes next.

import { addField, addStage, home } from '/ext/lasercutting/index.js';
import { pointInPolygon } from '/js/geometry.js';
import { breathe } from '/js/loading.js';

const MANY = 4000;   // past this it goes by where things are, not one by one
const ends = new WeakMap();   // job -> where the last op finished

const boxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1, size: (x1 - x0) * (y1 - y0) };
};
const holds = (a, b) => a.x0 <= b.x0 && a.y0 <= b.y0 && a.x1 >= b.x1 && a.y1 >= b.y1 && a.size > b.size;
const far = (p, q) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;

// The path begun at its point nearest p.
function from(path, p) {
  const { pts } = path;
  if (path.closed) {
    let best = 0;
    pts.forEach((q, i) => { if (far(q, p) < far(pts[best], p)) best = i; });
    return best ? { ...path, pts: [...pts.slice(best), ...pts.slice(0, best)] } : path;
  }
  return far(pts.at(-1), p) < far(pts[0], p) && !pts.some((q) => q.s !== undefined) ? { ...path, pts: [...pts].reverse() } : path;
}

export function activate(api) {
  addField(api, { key: 'cutOrder', label: 'Order', value: 'inside', options: [['inside', 'Inside First'], ['near', 'Shortest Travel'], ['drawn', 'As Drawn']], modes: ['line'] });
  addStage(api, {
    id: 'order', at: 'paths', order: 50,
    async run(op, job) {
      let p = ends.get(job) || home(job);
      if (op.cut.mode === 'line' && op.cut.cutOrder !== 'drawn' && op.paths.length) {
        const items = op.paths.map((path) => { const outline = path.outline || (path.closed ? path.pts : null); return { path, outline, box: boxOf(outline || path.pts), waits: 0, over: [], done: false }; });
        if (op.cut.cutOrder === 'inside') {
          for (const [i, a] of items.entries()) {
            if (!a.outline) continue;
            for (const b of items) if (b !== a && b.path.outline !== a.outline && holds(a.box, b.box) && pointInPolygon(b.path.pts[0], a.outline)) { a.waits++; b.over.push(a); }
            if (i % 200 === 0) await breathe();
          }
        }
        const out = [];
        if (items.length > MANY) {
          // A path always holds more than what is inside it has.
          const row = (it) => Math.floor(it.box.y0 / 20);
          items.sort((a, b) => a.waits - b.waits || row(a) - row(b) || (row(a) % 2 ? b.box.x0 - a.box.x0 : a.box.x0 - b.box.x0));
          for (const it of items) { const path = from(it.path, p); out.push(path); p = path.closed ? path.pts[0] : path.pts.at(-1); }
        } else {
          for (let n = 0; n < items.length; n++) {
            let best = null, least = Infinity;
            for (const it of items) {
              if (it.done || it.waits) continue;
              const b = it.box, dx = Math.max(b.x0 - p.x, 0, p.x - b.x1), dy = Math.max(b.y0 - p.y, 0, p.y - b.y1);
              if (dx * dx + dy * dy >= least) continue;
              const list = it.path.closed ? it.path.pts : [it.path.pts[0], it.path.pts.at(-1)];
              for (const q of list) { const d = far(q, p); if (d < least) { least = d; best = it; } }
            }
            best ||= items.find((it) => !it.done);
            best.done = true;
            for (const a of best.over) a.waits--;
            const path = from(best.path, p);
            out.push(path);
            p = path.closed ? path.pts[0] : path.pts.at(-1);
            if (n % 200 === 0) await breathe();
          }
        }
        op.paths = out;
      }
      const last = op.paths.at(-1);
      if (last) p = last.closed ? last.pts[0] : last.pts.at(-1);
      ends.set(job, p);
    },
  });
}
