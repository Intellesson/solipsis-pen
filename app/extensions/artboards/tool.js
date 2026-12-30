// Artboard tool (Shift+O): drag an artboard to move it with its
// artwork (Alt-drag copies both), drag its handles to resize it, drag on empty
// canvas to draw a new one. Delete removes the active artboard; Esc goes back
// to the Selection tool.

import { ed, changed, checkpoint, select } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { geometryOf, transformObject, translate } from '/js/geometry.js';
import { boardAt, activateBoard, artOn, copyBoard, addBoard, deleteBoard } from '/js/artboards.js';
import { bboxHandles } from '/js/render.js';
import { planeBox, onPlane } from '/js/plane.js';
import { movedEnough, rectFrom, setCursor, crossCursor } from '/js/tools/common.js';

const CURSORS = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
};
const boxOf = (b) => ({ x: b.x, y: b.y, w: b.width, h: b.height });

let drag = null, leave = () => {};
export const onLeaveArtboards = (fn) => { leave = fn; };

const handleAt = (p) => bboxHandles(boxOf(activeBoard(ed.doc))).find((h) => Math.abs(p.sx - h.x) <= 6 && Math.abs(p.sy - h.y) <= 6)?.k || null;

function resize(p) {
  p = onPlane(p, drag.plane);
  const { handle, box } = drag, b = activeBoard(ed.doc);
  let { x, y } = box, X = box.x + box.w, Y = box.y + box.h;
  if (handle.includes('w')) x = Math.min(p.x, X - 1);
  if (handle.includes('e')) X = Math.max(p.x, x + 1);
  if (handle.includes('n')) y = Math.min(p.y, Y - 1);
  if (handle.includes('s')) Y = Math.max(p.y, y + 1);
  Object.assign(b, { x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(X - x)), height: Math.max(1, Math.round(Y - y)) });
}

export const artboardTool = {
  cursor: crossCursor('board'),
  activate() { select([]); },

  down(p) {
    const handle = handleAt(p), board = boardAt(p.x, p.y);
    if (!handle && board) activateBoard(board.id);
    drag = { start: p, handle, board, moved: false, box: boxOf(activeBoard(ed.doc)), plane: planeBox() };
  },

  move(p) {
    if (!drag) return;
    if (!drag.moved) {
      if (!movedEnough(drag.start, p)) return;
      drag.moved = true;
      if (drag.handle) checkpoint();
      else if (drag.board) {
        checkpoint();
        // The copy stays behind; what is dragged is the original's artwork.
        const art = artOn(drag.board);
        if (p.alt) copyBoard(drag.board);
        const b = p.alt ? activeBoard(ed.doc) : ed.doc.artboards.find((k) => k.id === drag.board.id);
        const objs = p.alt ? artOn(b).flatMap((u) => u.objs).filter((o) => !art.some((u) => u.objs.includes(o))) : art.flatMap((u) => u.objs);
        drag.moving = { board: b, objs: objs.map((o) => ({ o, from: geometryOf(o) })) };
      }
    }
    if (drag.handle) resize(p);
    else if (drag.moving) {
      let dx = Math.round(p.x - drag.start.x), dy = Math.round(p.y - drag.start.y);
      if (p.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      const e = drag.plane, k = drag.box;   // not past the canvas's edges
      if (e) {
        dx = Math.max(Math.min(0, e.x - k.x), Math.min(Math.max(0, e.x + e.width - k.x - k.w), dx));
        dy = Math.max(Math.min(0, e.y - k.y), Math.min(Math.max(0, e.y + e.height - k.y - k.h), dy));
      }
      drag.moving.board.x = drag.box.x + dx;
      drag.moving.board.y = drag.box.y + dy;
      const fn = translate(dx, dy);
      for (const { o, from } of drag.moving.objs) transformObject(o, from, fn);
    } else ed.ui.marquee = rectFrom(drag.start, p);
    changed(drag.handle || drag.moving ? 'doc' : 'overlay');
  },

  up(p) {
    const d = drag;
    drag = null;
    ed.ui.marquee = null;
    if (d?.moved && !d.handle && !d.board) {
      const r = rectFrom(d.start, p);
      if (r.w >= 1 && r.h >= 1) addBoard({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) });
    }
    changed('overlay');
  },

  hover(p) {
    const h = handleAt(p);
    setCursor(h ? CURSORS[h] : boardAt(p.x, p.y) ? 'move' : crossCursor('board'));
  },

  key(e) {
    if (e.key === 'Delete' || e.key === 'Backspace') { deleteBoard(); return true; }
    if (e.key === 'Escape') { leave(); return true; }
    return false;
  },
};
