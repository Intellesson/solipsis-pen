// Kerf: moves closed outlines by half the beam's width before they are
// followed: outwards round a part, inwards round a hole.

import { addField, addStage, toPaper, fromPaper, polysOf, PT } from '/ext/lasercutting/index.js';
import { pointInPolygon } from '/js/geometry.js';

const areaOf = (pts) => { let a = 0; pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; }); return Math.abs(a) / 2; };

export function activate(api) {
  addField(api, { key: 'kerf', label: 'Kerf', unit: 'mm', value: 0, min: 0, max: 5, step: 0.01, modes: ['line'], title: 'The width the beam burns away' });
  addStage(api, {
    id: 'kerf', at: 'shapes',
    run(op, job) {
      if (op.cut.mode !== 'line' || !op.cut.kerf) return;
      const stroked = new Set(op.shapes.filter((s) => s.use === 'stroke').map((s) => s.id)), rings = [];
      op.shapes = op.shapes.filter((s) => s.use === 'stroke' || !stroked.has(s.id));
      for (const s of op.shapes) s.subs.forEach((sub, i) => { if ((sub.closed || s.use === 'fill') && sub.nodes.length > 1) { const [{ pts }] = polysOf([sub], s.board, true); rings.push({ s, i, sub, pts, area: areaOf(pts) }); } });
      const moved = new Map();
      for (const r of rings) {
        // Inside an odd number of others, it is a hole.
        const depth = rings.filter((q) => q !== r && q.area > r.area && pointInPolygon(r.pts[0], q.pts)).length, d = ((op.cut.kerf / 2) * PT) * (depth % 2 ? -1 : 1);
        try {
          const item = toPaper([r.sub]).unite(undefined, { insert: false }), was = Math.abs(item.area);
          const got = window.paperjsOffset.offset(item, d, { join: 'miter', limit: 4, insert: false }), now = Math.abs(got?.area || 0);
          if (!now || now > was !== d > 0) { job.warn(`${op.name}: a hole is smaller than the kerf, and was cut as drawn.`); continue; }
          moved.set(r, fromPaper(got));
        } catch (err) { console.error('Kerf:', err); job.warn(`${op.name}: kerf could not be added to an outline.`); }
      }
      op.shapes = op.shapes.map((s) => s.with(s.subs.flatMap((sub, i) => { const r = rings.find((q) => q.s === s && q.i === i); return moved.get(r) || [sub]; })));
    },
  });
}
