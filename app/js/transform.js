// Transforms by number: the Object > Transform dialogs, Transform
// Again, and Align / Distribute.

import { ed, changed, checkpoint, selectedObjects, selectionBounds, boundsOf, unitRuns, keyObjects } from './editor.js';
import { withoutShades } from './shades.js';
import {
  transformNow, translate, scaleAbout, rotateAbout, reflectAbout, matrixOf, applyMatrix, multiply,
} from './geometry.js';
import { duplicateSelection } from './tools/select.js';
import { activeBoard } from './doc.js';
import { ask } from './dialog.js';

// Transforms the selection (or a copy of it) as one undo step.
export function transformSelection(fn, copy = false) {
  if (!ed.selection.size) return;
  checkpoint();
  if (copy) duplicateSelection();
  for (const o of selectedObjects()) transformNow(o, fn);
  ed.lastTransform = { m: matrixOf(fn), copy };
  changed();
}

export function transformAgain() {
  if (ed.lastTransform) transformSelection(applyMatrix(ed.lastTransform.m), ed.lastTransform.copy);
}

const RAD = Math.PI / 180;
const DIALOGS = {
  move: ['Move', [{ key: 'dx', label: 'Horizontal', value: 0 }, { key: 'dy', label: 'Vertical', value: 0 }],
    (v) => translate(v.dx, v.dy)],
  rotate: ['Rotate', [{ key: 'a', label: 'Angle °', value: 0 }],
    (v, o) => rotateAbout(o.x, o.y, -v.a * RAD)],
  scale: ['Scale', [{ key: 'sx', label: 'Horizontal %', value: 100 }, { key: 'sy', label: 'Vertical %', value: 100 }],
    (v, o) => v.sx && v.sy && scaleAbout(o.x, o.y, v.sx / 100, v.sy / 100)],
  reflect: ['Reflect', [{ key: 'axis', label: 'Axis', value: 'v', options: [['v', 'Vertical'], ['h', 'Horizontal']] }],
    (v, o) => reflectAbout(o.x, o.y, v.axis === 'v' ? Math.PI / 2 : 0)],
  shear: ['Shear', [{ key: 'a', label: 'Angle °', value: 0, min: -89, max: 89 }],
    (v, o) => applyMatrix(multiply([1, 0, -Math.tan(v.a * RAD), 1, o.x, o.y], [1, 0, 0, 1, -o.x, -o.y]))],
};

export async function transformDialog(kind, origin) {
  const b = selectionBounds();
  if (!b) return;
  const [title, fields, make] = DIALOGS[kind];
  const v = await ask(title, fields, ['OK', 'Copy']);
  const fn = v && make(v, origin || { x: b.x + b.w / 2, y: b.y + b.h / 2 });
  if (fn) transformSelection(fn, v.button === 'Copy');
}

// Aligns the selected objects (groups count as one) to the key object, which
// stays put, else to the selection, or to the artboard when that is chosen or
// only one thing is selected. gap: distribute with exactly this much space
// between neighbours, counted from the key object.
export function align(how, toArtboard, { gap: wanted = null } = {}) {
  const units = ed.doc.layers.flatMap((l) => unitRuns(l.objects.filter((o) => ed.selection.has(o.id))))
    .map((objs) => ({ objs, b: boundsOf(objs) })).filter((u) => u.b);
  if (!units.length) return;
  const board = activeBoard(ed.doc);
  const key = toArtboard ? null : keyObjects(), isKey = (u) => !!key && u.objs.some((o) => key.includes(o));
  const exact = key && Number.isFinite(wanted) ? wanted : null;
  const to = key ? boundsOf(key) : toArtboard || units.length === 1 ? { x: board.x, y: board.y, w: board.width, h: board.height } : selectionBounds();
  const edges = {
    left: (b) => [to.x - b.x, 0],
    hcenter: (b) => [to.x + to.w / 2 - (b.x + b.w / 2), 0],
    right: (b) => [to.x + to.w - (b.x + b.w), 0],
    top: (b) => [0, to.y - b.y],
    vcenter: (b) => [0, to.y + to.h / 2 - (b.y + b.h / 2)],
    bottom: (b) => [0, to.y + to.h - (b.y + b.h)],
  };
  if (!edges[how] && units.length < (exact === null ? 3 : 2)) return;
  checkpoint();
  const move = (u, dx, dy) => { for (const o of u.objs) transformNow(o, translate(dx, dy)); };
  if (edges[how]) {
    for (const u of units) if (!isKey(u)) move(u, ...edges[how](u.b));
  } else {
    // Distribute: equal gaps between neighbours, the outer two staying put (or
    // the key object).
    const [p, s] = how === 'hspace' ? ['x', 'w'] : ['y', 'h'];
    units.sort((a, b) => a.b[p] + a.b[s] / 2 - (b.b[p] + b.b[s] / 2));
    const first = units[0].b, last = units[units.length - 1].b;
    const gap = exact ?? (last[p] + last[s] - first[p] - units.reduce((sum, u) => sum + u.b[s], 0)) / (units.length - 1);
    let at = first[p];
    const by = units.map((u) => { const d = at - u.b[p]; at += u.b[s] + gap; return d; });
    const still = by[units.findIndex(isKey)] || 0;
    units.forEach((u, i) => { const d = by[i] - still; if (d) move(u, p === 'x' ? d : 0, p === 'y' ? d : 0); });
  }
  changed();
}
