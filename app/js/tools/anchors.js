// The Pen tool's helpers, as in Illustrator:
//   Anchor Point (Shift+C): click an anchor to make it curved or straight,
//     drag from an anchor to pull out smooth handles, drag a handle to move
//     it on its own, drag a segment to bend it.
//   Add Anchor Point (+): click a path's outline to add an anchor there.
//   Delete Anchor Point (-): click an anchor to remove it; the curve refits.
// Also the Scissors tool (C).

import { ed, changed, checkpoint, select, selectedObjects, flash } from '../editor.js';
import { findObject, uid } from '../doc.js';
import { snap45, nextIndex, prevIndex, subAt, subpaths, setSubpaths } from '../geometry.js';
import { movedEnough, editableObjects, setHover, penCursor, ANCHOR_CURSOR, SCISSORS_CURSOR } from './common.js';
import {
  anchorAt, handleAt, segmentAt, dragHandle, dragSegment, insertAnchor, deleteAnchor, toggleSmooth,
} from './pathedit.js';

// Editable objects, selected ones first so their anchors win where they overlap.
const candidates = () => editableObjects().sort((a, b) => ed.selection.has(b.id) - ed.selection.has(a.id));

let drag = null;

export const anchorTool = {
  cursor: ANCHOR_CURSOR,

  down(p) {
    drag = null;
    const h = handleAt(p, selectedObjects(), 'anchor');
    if (h) {
      drag = { mode: 'handle', id: h.obj.id, idx: h.idx, which: h.which, start: p, moved: false };
      return;
    }
    const a = anchorAt(p, candidates());
    if (a) {
      if (!ed.selection.has(a.obj.id)) select([a.obj.id]);
      drag = { mode: 'anchor', id: a.obj.id, idx: a.idx, start: p, moved: false };
      return;
    }
    if (p.id) {
      const obj = findObject(ed.doc, p.id).obj;
      if (!ed.selection.has(obj.id)) select([obj.id]);
      const at = segmentAt(obj, p);
      if (at) drag = { mode: 'segment', id: obj.id, seg: at.seg, t: at.t, start: p, moved: false };
      return;
    }
    select([]);
  },

  move(p) {
    if (!drag) return;
    const obj = findObject(ed.doc, drag.id)?.obj;
    if (!obj) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      checkpoint();
      drag.orig = obj.nodes;
    }
    if (drag.mode === 'handle') {
      dragHandle(obj, drag.orig, drag.idx, drag.which, p, false);
    } else if (drag.mode === 'segment') {
      let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (p.shift) [dx, dy] = snap45(dx, dy);
      dragSegment(obj, drag.orig, drag.seg, drag.t, dx, dy, { moveStraight: false, paired: false });
    } else {
      // Pull symmetric handles out of the anchor: the out handle follows the pointer.
      const n = drag.orig[drag.idx];
      let dx = p.x - n.x, dy = p.y - n.y;
      if (p.shift) [dx, dy] = snap45(dx, dy);
      const pulled = { x: n.x, y: n.y, ix: n.x - dx, iy: n.y - dy, ox: n.x + dx, oy: n.y + dy };
      obj.nodes = drag.orig.map((m, i) => (i === drag.idx ? pulled : m));
      changed();
    }
  },

  up() {
    if (drag?.mode === 'anchor' && !drag.moved) {
      const obj = findObject(ed.doc, drag.id)?.obj;
      if (obj) toggleSmooth(obj, drag.idx);
    }
    drag = null;
  },

  hover(p) {
    setHover(p.id);
  },

  deactivate() {
    drag = null;
  },
};

// Scissors (C): click an outline to cut it there. An open path becomes two.
export const scissorsTool = {
  cursor: SCISSORS_CURSOR,

  down(p) {
    for (const obj of candidates()) {
      const a = anchorAt(p, [obj]);
      const at = a ? null : segmentAt(obj, p);
      if (!a && !at) continue;
      if (a && (nextIndex(obj, a.idx) < 0 || prevIndex(obj, a.idx) < 0)) {
        flash('Use the Scissors on a segment or an anchor that is not an end point.');
        return;
      }
      if (a) checkpoint();
      cutAt(obj, a ? a.idx : insertAnchor(obj, at));
      return;
    }
  },
  move() {},
  up() {},

  hover(p) {
    setHover(p.id);
  },
};

// Cuts obj at the anchor with flat index idx, leaving two ends on that spot.
function cutAt(obj, idx) {
  const s = subAt(obj, idx), i = idx - s.start;
  const subs = subpaths(obj);
  const { nodes, closed } = subs[s.k];
  if (closed) {
    subs[s.k] = { nodes: [...nodes.slice(i), ...nodes.slice(0, i), { ...nodes[i] }], closed: false };
    setSubpaths(obj, subs);
    select([obj.id]);
  } else {
    const f = findObject(ed.doc, obj.id);
    const rest = setSubpaths({ ...structuredClone(obj), id: uid() }, [{ nodes: nodes.slice(i), closed: false }]);
    subs[s.k] = { nodes: nodes.slice(0, i + 1), closed: false };
    setSubpaths(obj, subs);
    f.layer.objects.splice(f.index + 1, 0, rest);
    select([rest.id]);
  }
  changed();
}

export const addAnchorTool = {
  cursor: penCursor('+'),

  down(p) {
    if (!p.id) return;
    const obj = findObject(ed.doc, p.id).obj;
    const at = segmentAt(obj, p);
    if (at) insertAnchor(obj, at);
  },
  move() {},
  up() {},

  hover(p) {
    setHover(p.id);
  },
};

export const deleteAnchorTool = {
  cursor: penCursor('-'),

  down(p) {
    const a = anchorAt(p, candidates());
    if (a) deleteAnchor(a.obj, a.idx);
  },
  move() {},
  up() {},

  hover(p) {
    setHover(p.id);
  },
};
