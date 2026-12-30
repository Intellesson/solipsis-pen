// Illustrator's Paste in Place (Ctrl+Shift+V) and Paste on All Artboards
// (Ctrl+Alt+Shift+V), for what was copied in the app (commands.js copied()).
// In Place: the copies at the originals' own position, in front (the top of
// the active layer, or where the drawing mode puts new art). On All Artboards:
// a copy on every artboard (every page in print pages), as far from each
// board's top-left as the copied objects were from the board they were on,
// the one under their middle, else the one they overlap most, else the active
// one. Each paste is one undo step and selects what it pasted.

import { ed, checkpoint, changed, select, drawingLayer, insertObjects, boundsOf, flash } from '/js/editor.js';
import { cloneObjects, activeBoard } from '/js/doc.js';
import { translate, transformNow } from '/js/geometry.js';
import { mergeInks } from '/js/ink.js';
import { pagesOf } from '/js/boards.js';
import { copied } from '/js/commands.js';
import { finishType } from '/js/tools/type.js';

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.height) - Math.max(a.y, b.y));

// The board the copied objects (bounds r) sit on.
function homeOf(r, boards) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  return boards.find((b) => cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height)
    || boards.map((b) => [b, overlap(r, b)]).filter(([, a]) => a > 0).sort((p, q) => q[1] - p[1])[0]?.[0]
    || activeBoard(ed.doc);
}

// The copies, made (each call cloneObjects, so fresh ids and group ids), or null.
function start() {
  const { objects, inks } = copied();
  if (!objects.length) { flash('Nothing has been copied.'); return null; }
  const layer = drawingLayer();
  if (!layer) return null;
  finishType();
  checkpoint();
  return { objects, inks, layer };
}

function finish(layer, copies, inks) {
  ed.doc.inks = mergeInks(copies, inks, ed.doc);
  insertObjects(layer, copies);
  select(copies.map((o) => o.id));
  changed();
}

function pasteInPlace() {
  const s = start();
  if (s) finish(s.layer, cloneObjects(s.objects), s.inks);
}

function pasteOnAll() {
  const s = start();
  if (!s) return;
  const boards = ed.doc.pdf ? pagesOf(ed.doc) : ed.doc.artboards;
  const r = boundsOf(s.objects);
  const home = r ? homeOf(r, boards) : activeBoard(ed.doc);
  const all = [];
  for (const b of boards) {
    const copies = cloneObjects(s.objects);
    const dx = b.x - home.x, dy = b.y - home.y;
    if (dx || dy) for (const o of copies) transformNow(o, translate(dx, dy));
    all.push(...copies);
  }
  finish(s.layer, all, s.inks);
}

export function activate(api) {
  api.commands.add('edit.paste-in-place', pasteInPlace, { label: 'Paste in &Place', menu: 'Edit', after: 'edit.paste-back', accelerator: 'CmdOrCtrl+Shift+V' });
  api.commands.add('edit.paste-all-artboards', pasteOnAll, { label: 'Paste on All Ar&tboards', menu: 'Edit', after: 'edit.paste-in-place', accelerator: 'CmdOrCtrl+Alt+Shift+V' });
}
