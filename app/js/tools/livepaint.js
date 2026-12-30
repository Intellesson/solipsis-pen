// Live Paint, after Illustrator's. The Live Paint Bucket (K) fills the
// areas that overlapping shapes enclose as if they were one flat drawing.
// The first click on a selection turns it into a Live Paint group: a face
// for every enclosed area, under the original paths, which stay as edges.
// After that a click fills the face under the pointer with the current
// fill, and a Shift-click gives the edge under it the current stroke. The
// Live Paint Selection tool (Shift+L) picks single faces and edges.
// Unlike Illustrator's, the group is ordinary shapes: moving an edge later
// does not remake the faces.

import { ed, changed, checkpoint, select, selectedObjects, flash } from '../editor.js';
import { isLive, groupLooks } from '../doc.js';
import { subpaths, flatten, pointInPolygon, pathData } from '../geometry.js';
import { livePaint, LIVE_PAINT } from '../paths.js';
import { applyStyle } from '../type.js';
import { editableObjects, selectCursor, BUCKET_CURSOR } from './common.js';

const usable = (o) => !isLive(o) && !o.image && !o.clip && o.nodes.length > 1 && (o.closed || o.fill !== 'none');
const inLivePaint = (o) => !!o.groups?.length && groupLooks.get(o.groups[o.groups.length - 1])?.name === LIVE_PAINT;
const isFace = (o) => inLivePaint(o) && o.stroke === 'none' && o.closed;

// Whether a face covers (x, y): inside an odd number of its outlines.
function covers(obj, x, y) {
  let inside = false;
  for (const s of subpaths(obj)) if (pointInPolygon({ x, y }, flatten({ nodes: s.nodes, closed: true }))) inside = !inside;
  return inside;
}

// The topmost face under p, in any Live Paint group.
const faceUnder = (p) => editableObjects().find((o) => isFace(o) && covers(o, p.x, p.y)) || null;
// The edge under p: the pointer has to be on its stroke.
const edgeUnder = (p) => {
  const o = p.id && editableObjects().find((e) => e.id === p.id);
  return o && inLivePaint(o) && !isFace(o) ? o : null;
};

function highlight(obj) {
  const d = obj ? pathData(obj) : null;
  if ((ed.ui.builder?.d || null) === d) return;
  ed.ui.builder = d ? { d, erase: false } : null;
  changed('overlay');
}

export const livePaintTool = {
  cursor: BUCKET_CURSOR,

  down(p) {
    if (p.shift) {
      const edge = edgeUnder(p);
      if (!edge) return;
      checkpoint();
      applyStyle(edge, { stroke: structuredClone(ed.style.stroke), strokeWidth: ed.style.strokeWidth });
      changed();
      return;
    }
    let face = faceUnder(p);
    if (!face) {
      // Not a Live Paint group yet: make the selection one.
      const objs = selectedObjects().filter((o) => usable(o) && !inLivePaint(o));
      if (objs.length < 1) {
        flash('Select the shapes to paint, then click an area with the Live Paint Bucket.');
        return;
      }
      if (!livePaint(objs)) {
        flash('These shapes enclose no areas to paint.');
        return;
      }
      face = faceUnder(p);
      if (!face) return;
    } else checkpoint();
    applyStyle(face, { fill: structuredClone(ed.style.fill) });
    changed();
  },

  move() {},
  up() {},

  hover(p) { highlight(p.shift ? edgeUnder(p) : faceUnder(p)); },

  deactivate() {
    ed.ui.builder = null;
    changed('overlay');
  },
};

export const livePaintSelectTool = {
  cursor: selectCursor('paint'),

  down(p) {
    const hit = edgeUnder(p) || faceUnder(p);
    if (!hit) {
      if (!p.shift) select([]);
      return;
    }
    if (p.shift && ed.selection.has(hit.id)) {
      ed.selection.delete(hit.id);
      changed('selection');
    } else select([hit.id], p.shift);
  },

  move() {},
  up() {},

  hover(p) { highlight(edgeUnder(p) || faceUnder(p)); },

  deactivate() {
    ed.ui.builder = null;
    changed('overlay');
  },
};
