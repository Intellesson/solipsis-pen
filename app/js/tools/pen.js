// Pen tool (P). Click for a corner point, drag for a smooth point,
// click the first point to close. Clicking the last point drops its outgoing
// handle so the next segment starts straight; dragging it pulls out a new
// one. Alt while dragging moves the outgoing handle alone. Shift snaps to 45
// degrees; Enter or Esc ends the path.
// Over a path, selected or not: a click on its outline adds an anchor and on
// an open end continues the path. Over a selected one, a click on an anchor
// deletes it, and Alt over an anchor or handle works as the Anchor Point tool.
// Shift starts a new path on top of a line instead.

import { ed, changed, checkpoint, select, selectedObjects, drawingLayer, insertObjects } from '../editor.js';
import { findObject, newPath, isLive } from '../doc.js';
import { node, snap45, reverseNodes, showPoint } from '../geometry.js';
import { toScreen } from '../view.js';
import { movedEnough, setCursor, setHover, penCursor } from './common.js';
import { anchorAt, handleAt, segmentAt, insertAnchor, deleteAnchor, lineUnder } from './pathedit.js';
import { anchorTool } from './anchors.js';

const HIT = 6;   // screen px

let drag = null;      // { idx, start, moved, closing, outOnly, needsCheckpoint }
let delegate = null;  // anchorTool while an Alt press converts an anchor

const near = (p, n) => {
  const s = toScreen(n.x, n.y);
  return Math.hypot(p.sx - s.x, p.sy - s.y) <= HIT;
};

function current() {
  const obj = ed.ui.penId ? findObject(ed.doc, ed.ui.penId)?.obj : null;
  if (!obj) ed.ui.penId = null;   // undone or deleted under us
  return obj;
}

export function finishPath() {
  // A single point stays, its stroke a dot.
  const obj = ed.ui.penId && findObject(ed.doc, ed.ui.penId)?.obj;
  if (obj) showPoint(obj);
  ed.ui.penId = null;
  ed.ui.penHandles = [];
  ed.ui.preview = null;
  drag = null;
  changed();
}

const isEnd = (obj, idx) => !obj.subs && !obj.closed && (idx === 0 || idx === obj.nodes.length - 1);

// What a click would do when no path is being drawn.
function intent(p) {
  const sel = selectedObjects().filter((o) => !isLive(o));
  if (p.alt && (handleAt(p, sel, 'anchor') || anchorAt(p, sel))) return { act: 'convert' };
  const a = anchorAt(p, sel);
  if (a) return { act: isEnd(a.obj, a.idx) ? 'continue' : 'delete', ...a };
  if (p.shift) return { act: 'new' };
  if (p.id && ed.selection.has(p.id)) {
    const obj = findObject(ed.doc, p.id).obj;
    const at = segmentAt(obj, p);
    if (at) return { act: 'add', obj, at };
  }
  // An anchor of a path that isn't selected is never deleted by a click.
  const under = lineUnder(p);
  if (under?.at) return { act: 'add', ...under };
  if (under && isEnd(under.obj, under.idx)) return { act: 'continue', ...under };
  return { act: 'new' };
}

const CURSORS = { convert: penCursor(), continue: penCursor('/'), delete: penCursor('-'), add: penCursor('+'), new: penCursor('*') };

export const penTool = {
  cursor: penCursor('*'),

  down(p) {
    delegate = null;
    const obj = current();
    if (obj) {
      const nodes = obj.nodes, last = nodes[nodes.length - 1];
      if (nodes.length > 1 && near(p, nodes[0])) {
        checkpoint();
        obj.closed = true;
        drag = { idx: 0, start: p, moved: false, closing: true };
      } else if (near(p, last)) {
        checkpoint();
        last.ox = last.x;
        last.oy = last.y;
        drag = { idx: nodes.length - 1, start: p, moved: false, outOnly: true };
      } else {
        checkpoint();
        let { x, y } = p;
        if (p.shift) {
          const [dx, dy] = snap45(x - last.x, y - last.y);
          x = last.x + dx;
          y = last.y + dy;
        }
        nodes.push(node(x, y));
        drag = { idx: nodes.length - 1, start: p, moved: false };
      }
    } else {
      const it = intent(p);
      if (it.act === 'convert') {
        delegate = anchorTool;
        anchorTool.down(p);
        return;
      }
      if (it.act === 'delete') return deleteAnchor(it.obj, it.idx);
      if (it.act === 'add') {
        insertAnchor(it.obj, it.at);
        return;
      }
      if (it.act === 'continue') {
        // The path always grows from its last point; turning it round changes nothing visible.
        if (it.idx === 0) it.obj.nodes = reverseNodes(it.obj.nodes);
        select([it.obj.id]);
        ed.ui.penId = it.obj.id;
        drag = { idx: it.obj.nodes.length - 1, start: p, moved: false, outOnly: true, needsCheckpoint: true };
      } else {
        const layer = drawingLayer();
        if (!layer) return;
        checkpoint();
        const o = newPath([node(p.x, p.y)], false, ed.style);
        insertObjects(layer, [o]);
        select([o.id]);
        ed.ui.penId = o.id;
        drag = { idx: 0, start: p, moved: false };
      }
    }
    ed.ui.preview = null;
    ed.ui.penHandles = drag ? [drag.idx] : [];
    changed();
  },

  move(p) {
    if (delegate) return delegate.move(p);
    const obj = current();
    if (!obj || !drag) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      if (drag.needsCheckpoint) checkpoint();
    }
    // Dragging pulls the outgoing handle; the incoming one mirrors it unless
    // Alt is held (or this is an existing end, whose curve stays put).
    const n = obj.nodes[drag.idx];
    let dx = p.x - n.x, dy = p.y - n.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    n.ox = n.x + dx;
    n.oy = n.y + dy;
    if (!drag.outOnly && !p.alt) {
      n.ix = n.x - dx;
      n.iy = n.y - dy;
    }
    changed();
  },

  up(p) {
    if (delegate) {
      delegate.up(p);
      delegate = null;
      return;
    }
    if (drag?.closing) return finishPath();
    drag = null;
  },

  hover(p) {
    const obj = current();
    if (obj) {
      setCursor(obj.nodes.length > 1 && near(p, obj.nodes[0]) ? penCursor('o') : penCursor());
      ed.ui.preview = { x: p.x, y: p.y };
      changed('overlay');
      return;
    }
    const it = intent(p);
    setHover(it.obj?.id ?? null);
    setCursor(CURSORS[it.act]);
  },

  key(e) {
    if (e.key === 'Enter' || e.key === 'Escape') {
      finishPath();
      return true;
    }
    return false;
  },

  deactivate() {
    delegate = null;
    finishPath();
  },
};
