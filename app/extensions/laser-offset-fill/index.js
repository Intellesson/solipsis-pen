// Offset Fill: a cut mode that fills an area with its own outline, over and
// over, smaller each time. Every one is made from the area itself, so nothing
// drifts.

import { addMode, toPaper, fromPaper, polysOf, PT } from '/ext/lasercutting/index.js';
import { breathe } from '/js/loading.js';

const MOST = 800;   // outlines, one inside the other

export function activate(api) {
  addMode(api, {
    id: 'offset-fill', name: 'Offset Fill', paints: 'fill', purposes: ['engrave'],
    fields: [
      { key: 'interval', label: 'Interval', unit: 'mm', value: 0.1, min: 0.02, max: 10, step: 0.01 },
      { key: 'offsetFrom', label: 'Order', value: 'out', options: [['out', 'Outside In'], ['in', 'Inside Out']] },
    ],
    async make(op, job) {
      const out = [];
      for (const s of op.shapes) {
        const a = s.area();
        if (!a.subs.length) continue;
        const rings = [];
        try {
          const item = toPaper(a.subs, a.rule).unite(undefined, { insert: false }), full = Math.abs(item.area);
          for (let k = 0; k < MOST; k++) {
            const d = (k + 0.5) * op.cut.interval * PT, ring = window.paperjsOffset.offset(item, -d, { join: 'miter', limit: 4, insert: false });
            if (!ring || Math.abs(ring.area) < 1e-3 || Math.abs(ring.area) >= full) break;
            // Past the middle an outline can turn inside out; none of it may be outside.
            if (!item.bounds.expand(0.01).contains(ring.bounds)) break;
            rings.push(...polysOf(fromPaper(ring), s.board, true));
            if (k === MOST - 1) job.warn(`${op.name}: the middle of a shape was left, use a wider interval.`);
            if (k % 10 === 0) await breathe();
          }
        } catch (err) {
          console.error('Offset Fill:', err);
          job.warn(`${op.name}: a shape could not be filled all the way in.`);
        }
        if (op.cut.offsetFrom === 'in') rings.reverse();
        out.push(...rings.map((r) => ({ ...r, raster: true })));
      }
      return out;
    },
  });
}
