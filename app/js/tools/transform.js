// Rotate (R), Reflect (O), Scale (S) and Shear tools. Click to place
// the origin (the selection's centre to begin with), then drag. Shift
// constrains; starting the drag with Alt held works on a copy. Alt-click
// places the origin and asks for exact values.

import { ed, changed, checkpoint, selectionBounds, flash } from '../editor.js';
import { matrixOf, applyMatrix, multiply, rotateAbout, scaleAbout, reflectAbout, snap45 } from '../geometry.js';
import { transformFrom, geometrySnapshot, duplicateSelection } from './select.js';
import { transformDialog } from '../transform.js';
import { movedEnough, setCursor, MOVE_CURSOR, COPY_CURSOR } from './common.js';

// Each makes the transform for a drag from s to p about origin o.
const MAKE = {
  rotate(o, s, p) {
    let a = Math.atan2(p.y - o.y, p.x - o.x) - Math.atan2(s.y - o.y, s.x - o.x);
    if (p.shift) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
    return rotateAbout(o.x, o.y, a);
  },
  reflect(o, s, p) {
    let dx = p.x - o.x, dy = p.y - o.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    return reflectAbout(o.x, o.y, Math.atan2(dy, dx));
  },
  scale(o, s, p) {
    const ratio = (a, b) => (Math.abs(b) < 1e-6 ? 1 : a / b);
    let sx = ratio(p.x - o.x, s.x - o.x), sy = ratio(p.y - o.y, s.y - o.y);
    if (p.shift) sx = sy = ratio(Math.hypot(p.x - o.x, p.y - o.y), Math.hypot(s.x - o.x, s.y - o.y));
    return scaleAbout(o.x, o.y, sx || 0.001, sy || 0.001);
  },
  shear(o, s, p) {
    const dx = p.x - s.x, dy = p.y - s.y;
    const rx = s.x - o.x || 1, ry = s.y - o.y || 1;
    const m = Math.abs(dx) >= Math.abs(dy) ? [1, 0, dx / ry, 1, 0, 0] : [1, dy / rx, 0, 1, 0, 0];
    return applyMatrix(multiply([1, 0, 0, 1, o.x, o.y], multiply(m, [1, 0, 0, 1, -o.x, -o.y])));
  },
};

const selectionKey = () => [...ed.selection].join();

function transformTool(kind) {
  let drag = null;

  // Keeps the origin while the selection stays the same; a new selection
  // starts from its own centre.
  const syncPivot = () => {
    const key = selectionKey();
    if (ed.ui.pivot?.key === key) return;
    const b = ed.selection.size ? selectionBounds() : null;
    ed.ui.pivot = b && { x: b.x + b.w / 2, y: b.y + b.h / 2, key };
    setCursor('crosshair');
    changed('overlay');
  };

  return {
    cursor: 'crosshair',
    activate: syncPivot,
    // Cross-hairs to place the origin, an arrowhead once it is placed.
    hover() {
      syncPivot();
      setCursor(ed.ui.pivot?.placed ? MOVE_CURSOR : 'crosshair');
    },

    down(p) {
      syncPivot();
      if (!ed.ui.pivot) {
        flash('Select something first (V).');
        return;
      }
      drag = { start: p, moved: false };
    },

    move(p) {
      if (!drag) return;
      if (!drag.moved) {
        if (!movedEnough(p, drag.start)) return;
        drag.moved = true;
        drag.copy = p.alt;
        checkpoint();
        if (drag.copy) duplicateSelection();
        drag.orig = geometrySnapshot();
        ed.ui.pivot.key = selectionKey();
        setCursor(drag.copy ? COPY_CURSOR : MOVE_CURSOR);
      }
      drag.fn = MAKE[kind](ed.ui.pivot, drag.start, p);
      transformFrom(drag.orig, drag.fn);
    },

    up(p) {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.moved) {
        ed.lastTransform = { m: matrixOf(d.fn), copy: d.copy };
      } else {
        ed.ui.pivot = { x: p.x, y: p.y, key: selectionKey(), placed: true };
        if (p.alt) transformDialog(kind, ed.ui.pivot);
      }
      this.hover();
      changed('overlay');
    },

    deactivate() {
      drag = null;
      ed.ui.pivot = null;
    },
  };
}

export const rotateTool = transformTool('rotate');
export const reflectTool = transformTool('reflect');
export const scaleTool = transformTool('scale');
export const shearTool = transformTool('shear');
