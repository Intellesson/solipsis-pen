// Direct Selection tool (A): select and drag individual anchors,
// handles and segments. Dragging one handle of a smooth point turns the other
// with it; Alt breaks the pair. Dragging a curved segment bends it, a straight
// one moves it. Double-click an anchor to make it curved or straight. Shift
// adds to the selection and constrains.

import { ed, changed, checkpoint, select, selectedObjects } from '../editor.js';
import { withoutLoneShades } from '../shades.js';
import { findObject, isLive } from '../doc.js';
import {
  offsetNode, inRect, snap45, geometryOf, transformObject, translate, intersectsRect,
} from '../geometry.js';
import { beginSnap, snapPoint, endSnap } from '../snap.js';
import { movedEnough, rectFrom, editableObjects, setHover, setCursor, isDoubleClick, directCursor } from './common.js';
import { anchorAt, handleAt, segmentAt, dragHandle, dragSegment, toggleSmooth } from './pathedit.js';

let drag = null;

// Keeps ed.selection in step with which objects have selected anchors.
function syncSelection() {
  ed.selection.clear();
  ed.ui.segment = null;
  for (const [id, set] of ed.anchors) {
    if (set.size) ed.selection.add(id);
    else ed.anchors.delete(id);
  }
  changed('selection');
}

// Editable objects, selected ones first so their anchors win where they overlap.
const candidates = () => editableObjects().sort((a, b) => ed.selection.has(b.id) - ed.selection.has(a.id));

const snapshot = () => new Map(selectedObjects().map((o) => [o.id, geometryOf(o)]));

// orig maps object ids to geometryOf() snapshots.
export function moveSelectedAnchors(orig, dx, dy) {
  for (const [id, from] of orig) {
    const obj = findObject(ed.doc, id)?.obj;
    const set = ed.anchors.get(id);
    if (!obj || !set) continue;
    if (set.size >= from.nodes.length) transformObject(obj, from, translate(dx, dy));
    else obj.nodes = from.nodes.map((n, i) => (set.has(i) ? offsetNode(n, dx, dy) : n));
  }
  changed();
}

const CURSORS = { none: directCursor(), hollow: directCursor('hollow'), solid: directCursor('solid') };

export const directTool = {
  cursor: CURSORS.none,

  down(p) {
    const dbl = isDoubleClick(p);
    const h = handleAt(p, selectedObjects(), 'direct');
    if (h) {
      drag = { mode: 'handle', id: h.obj.id, idx: h.idx, which: h.which, start: p, moved: false };
      return;
    }

    const a = anchorAt(p, candidates());
    if (a) {
      const { obj, idx } = a;
      if (dbl) {
        toggleSmooth(obj, idx);
        drag = null;
        return;
      }
      const selected = ed.anchors.get(obj.id)?.has(idx);
      if (p.shift && selected) {
        ed.anchors.get(obj.id).delete(idx);
        syncSelection();
        drag = null;
        return;
      }
      if (!selected) {
        if (!p.shift) ed.anchors.clear();
        if (!ed.anchors.has(obj.id)) ed.anchors.set(obj.id, new Set());
        ed.anchors.get(obj.id).add(idx);
        syncSelection();
      }
      drag = { mode: 'anchors', start: p, moved: false, grabbed: { x: obj.nodes[idx].x, y: obj.nodes[idx].y } };
      return;
    }

    if (p.id) {
      const obj = findObject(ed.doc, p.id).obj;
      const at = segmentAt(obj, p);
      if (at) {
        // A segment: the path is selected with no anchors, showing that segment's handles.
        if (!p.shift) {
          ed.anchors.clear();
          ed.selection.clear();
        }
        ed.selection.add(obj.id);
        ed.ui.segment = { id: obj.id, seg: at.seg };
        changed('selection');
        drag = { mode: 'segment', id: obj.id, seg: at.seg, t: at.t, start: p, moved: false };
        return;
      }
      // The fill: the whole path, all anchors.
      if (!p.shift) ed.anchors.clear();
      ed.anchors.set(p.id, new Set(obj.nodes.map((_, i) => i)));
      syncSelection();
      drag = { mode: 'anchors', start: p, moved: false };
      return;
    }

    if (!p.shift) select([]);
    drag = { mode: 'marquee', start: p, moved: false };
  },

  move(p) {
    if (!drag) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      if (drag.mode !== 'marquee') {
        checkpoint();
        drag.orig = snapshot();
        if (drag.grabbed) beginSnap(new Set(ed.selection));
      }
    }
    const s = drag.start;
    let dx = p.x - s.x, dy = p.y - s.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    else if (drag.grabbed) {
      const g = drag.grabbed, q = snapPoint({ ...p, x: g.x + dx, y: g.y + dy });
      dx = q.x - g.x;
      dy = q.y - g.y;
    }
    if (drag.mode === 'marquee') {
      ed.ui.marquee = rectFrom(s, p);
      changed('overlay');
    } else if (drag.mode === 'anchors') {
      moveSelectedAnchors(drag.orig, dx, dy);
    } else {
      const obj = findObject(ed.doc, drag.id)?.obj;
      const orig = drag.orig.get(drag.id)?.nodes;
      if (!obj || !orig) return;
      if (drag.mode === 'handle') dragHandle(obj, orig, drag.idx, drag.which, p, !p.alt);
      else dragSegment(obj, orig, drag.seg, drag.t, dx, dy, { moveStraight: true, paired: true });
    }
  },

  up(p) {
    if (drag?.mode === 'marquee' && drag.moved) {
      const r = ed.ui.marquee;
      if (!p.shift) ed.anchors.clear();
      const caught = editableObjects().filter((o) => (isLive(o) ? intersectsRect(o, r) : o.nodes.some((n) => inRect(n, r))));
      for (const o of withoutLoneShades(ed.doc, caught)) {
        if (isLive(o)) {
          ed.anchors.set(o.id, new Set(o.nodes.map((_, i) => i)));
          continue;
        }
        o.nodes.forEach((n, i) => {
          if (!inRect(n, r)) return;
          if (!ed.anchors.has(o.id)) ed.anchors.set(o.id, new Set());
          ed.anchors.get(o.id).add(i);
        });
      }
      syncSelection();
    }
    ed.ui.marquee = null;
    drag = null;
    endSnap();
    changed('overlay');
  },

  // As Illustrator's: a hollow square over an anchor, a handle or a
  // selected path (what a drag moves), a solid one over an unselected path.
  hover(p) {
    setHover(p.id);
    const sel = selectedObjects();
    const over = handleAt(p, sel, 'direct') || anchorAt(p, candidates()) ? 'hollow' : p.id ? (ed.selection.has(p.id) ? 'hollow' : 'solid') : 'none';
    setCursor(CURSORS[over]);
  },

  deactivate() {
    drag = null;
    ed.ui.marquee = null;
  },
};
