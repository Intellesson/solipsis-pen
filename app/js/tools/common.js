// Helpers shared by the tools. A tool gets pointer events as points:
// { sx, sy } in canvas pixels, { x, y } in document units, the modifier keys,
// and id, the object under the pointer (on press and hover only).

import { ed, changed, inIsolation } from '../editor.js';
import { isEditable } from '../doc.js';

const DRAG_THRESHOLD = 3;   // screen px before a press becomes a drag

export const movedEnough = (a, b) => Math.hypot(a.sx - b.sx, a.sy - b.sy) >= DRAG_THRESHOLD;

export const rectFrom = (a, b) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
});

// Visible, unlocked objects, topmost first.
export function editableObjects() {
  const out = [];
  for (const layer of ed.doc.layers) for (const obj of layer.objects) if (isEditable(obj, layer) && !obj.mask && inIsolation(obj)) out.push(obj);
  return out.reverse();
}

export function setHover(id) {
  if (ed.ui.hoverId === id) return;
  ed.ui.hoverId = id;
  changed('overlay');
}

// Two presses within this time and distance are a double-click. Pointer
// events carry no click count, so tools ask here on each press.
const DOUBLE_CLICK_MS = 400;
let lastPress = null;
export function isDoubleClick(p) {
  const now = performance.now();
  const dbl = !!lastPress && now - lastPress.t < DOUBLE_CLICK_MS && Math.hypot(p.sx - lastPress.sx, p.sy - lastPress.sy) <= 5;
  lastPress = dbl ? null : { t: now, sx: p.sx, sy: p.sy };
  return dbl;
}

// The tools' cursors, drawn in cursors.js.
export * from './cursors.js';

export function setCursor(cursor) {
  if (ed.ui.cursor === cursor) return;
  ed.ui.cursor = cursor;
  changed('overlay');
}
