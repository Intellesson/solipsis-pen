// Line: a cut mode that follows outlines.

import { addMode } from '/ext/lasercutting/index.js';

export function activate(api) {
  addMode(api, {
    id: 'line', name: 'Line', paints: 'stroke',
    make(op) {
      const stroked = new Set(op.shapes.filter((s) => s.use === 'stroke').map((s) => s.id));
      return op.shapes.filter((s) => s.use === 'stroke' || !stroked.has(s.id)).flatMap((s) => s.polys);
    },
  });
}
