// Curvature tool (Shift+~). Click to place points and the path flows
// smoothly through them; Alt-click or double-click makes a corner. Click the
// first point to close, Esc or Enter to stop. On a path already there,
// selected or not: drag a point to move it, click the outline to add one,
// double-click a point to toggle smooth/corner, Delete removes the selected
// point, and clicking an open end carries on drawing from it. Shift starts a
// new path on top of a line instead.

import { ed, changed, checkpoint, select, selectedObjects, drawingLayer, insertObjects } from '../editor.js';
import { findObject, newPath, isLive } from '../doc.js';
import {
  node, offsetNode, isSmooth, splitSegment, reverseNodes, curvatureHandles, curvatureWindow, pathData, snap45,
  nextIndex, prevIndex, subAt, insertNodeAfter, removeNodesAt, showPoint } from '../geometry.js';
import { toScreen } from '../view.js';
import { movedEnough, penCursor, setCursor, setHover } from './common.js';
import { segmentAt, curveSubpath, lineUnder } from './pathedit.js';

const HIT = 6;               // screen px
const DOUBLE_CLICK_MS = 400;

let drawing = null;   // { id, corner: [bool per point] }: the open path growing from its last point
let drag = null;      // { id, idx, start, moved, placed, origin, smooth }
let lastDown = null;  // { t, sx, sy } for double-click detection

const near = (p, n) => {
  const s = toScreen(n.x, n.y);
  return Math.hypot(p.sx - s.x, p.sy - s.y) <= HIT;
};

// A point's kind, read from its handles: an inner point is smooth when its
// handles are collinear; an open end is smooth when its one handle is out.
function inferCorner(obj, i) {
  const n = obj.nodes[i], first = prevIndex(obj, i) < 0;
  if (first || nextIndex(obj, i) < 0) {
    const [hx, hy] = first ? [n.ox, n.oy] : [n.ix, n.iy];
    return hx === n.x && hy === n.y;
  }
  return !isSmooth(n);
}

// While drawing, the tool remembers each point's kind, because an end point
// only shows its kind once the next point makes it an inner one.
export function cornerAt(obj, i) {
  if (drawing?.id === obj.id && i < drawing.corner.length) return drawing.corner[i];
  return inferCorner(obj, i);
}

function drawingPath() {
  if (!drawing) return null;
  const obj = findObject(ed.doc, drawing.id)?.obj;
  if (!obj || obj.closed || !obj.nodes.length) {
    drawing = null;
    return null;
  }
  // Undo and redo can drop or restore points under us.
  const c = drawing.corner;
  c.length = Math.min(c.length, obj.nodes.length);
  while (c.length < obj.nodes.length) c.push(inferCorner(obj, c.length));
  return obj;
}

const windowFor = curvatureWindow;

// overrides: Map of point index -> corner, for kinds that are changing.
function refresh(obj, around, overrides) {
  const kind = (i) => (overrides?.has(i) ? overrides.get(i) : cornerAt(obj, i));
  const { start, n, closed } = subAt(obj, Math.max(0, around[around.length - 1]));
  const update = windowFor(n, closed, around.map((i) => i - start));
  curveSubpath(obj, start, kind, (i, pass) => update(i - start, pass));
}

function selectPoint(id, idx) {
  ed.anchors.clear();
  ed.anchors.set(id, new Set([idx]));
  changed('selection');
}

function selectedPoint() {
  for (const [id, set] of ed.anchors) {
    const obj = findObject(ed.doc, id)?.obj;
    const idx = [...set][0];
    if (obj && set.size === 1 && obj.nodes[idx]) return { obj, idx };
  }
  return null;
}

function anchorAt(p, objs) {
  for (const obj of objs) {
    if (isLive(obj)) continue;
    const idx = obj.nodes.findIndex((n) => near(p, n));
    if (idx >= 0) return { obj, idx };
  }
  return null;
}

// Shift keeps a new point at a 45-degree multiple from the last one.
function constrained(obj, p) {
  if (!p.shift || !obj?.nodes.length) return { x: p.x, y: p.y };
  const last = obj.nodes[obj.nodes.length - 1];
  const [dx, dy] = snap45(p.x - last.x, p.y - last.y);
  return { x: last.x + dx, y: last.y + dy };
}

function startPath(p) {
  const layer = drawingLayer();
  if (!layer) return;
  checkpoint();
  const obj = newPath([node(p.x, p.y)], false, ed.style);
  insertObjects(layer, [obj]);
  select([obj.id]);
  drawing = { id: obj.id, corner: [p.alt] };
  selectPoint(obj.id, 0);
  drag = { id: obj.id, idx: 0, start: p, moved: false, placed: true };
  changed();
}

function placePoint(obj, p) {
  const { x, y } = constrained(obj, p);
  checkpoint();
  obj.nodes.push(node(x, y));
  drawing.corner.push(p.alt);
  const idx = obj.nodes.length - 1;
  refresh(obj, [idx]);
  selectPoint(obj.id, idx);
  drag = { id: obj.id, idx, start: p, moved: false, placed: true };
  changed();
}

function closePath(obj) {
  checkpoint();
  obj.closed = true;
  refresh(obj, [0, obj.nodes.length - 1]);
  drawing = null;
  ed.ui.previewD = null;
  selectPoint(obj.id, 0);
  changed();
}

// Carry on drawing from an open end. The path is turned around if needed so
// it always grows from its last point; that changes nothing visible.
function resume(obj, idx) {
  if (idx === 0) {
    obj.nodes = reverseNodes(obj.nodes);
    idx = obj.nodes.length - 1;
  }
  drawing = { id: obj.id, corner: obj.nodes.map((_, i) => inferCorner(obj, i)) };
  drawing.corner[idx] = false;
  return idx;
}

function insertPoint(obj, hit, p) {
  checkpoint();
  const ai = hit.seg, bi = nextIndex(obj, ai);
  const [a, mid, b] = splitSegment(obj.nodes[ai], obj.nodes[bi], hit.t);
  obj.nodes[ai] = a;
  obj.nodes[bi] = b;
  insertNodeAfter(obj, ai, mid);
  if (!ed.selection.has(obj.id)) select([obj.id]);
  selectPoint(obj.id, ai + 1);
  // Splitting keeps the shape; once dragged, the new point is smooth.
  drag = { id: obj.id, idx: ai + 1, start: p, moved: false, placed: true, smooth: true };
  changed();
}

function toggleCorner(obj, idx) {
  checkpoint();
  const corner = !cornerAt(obj, idx);
  if (drawing?.id === obj.id) drawing.corner[idx] = corner;
  refresh(obj, [idx], new Map([[idx, corner]]));
  selectPoint(obj.id, idx);
  changed();
}

function deletePoint(obj, idx) {
  checkpoint();
  const isDrawing = drawing?.id === obj.id;
  if (obj.subs) {
    removeNodesAt(obj, new Set([idx]));
    select([obj.id]);
    changed();
    return;
  }
  obj.nodes.splice(idx, 1);
  if (isDrawing) drawing.corner.splice(idx, 1);
  const n = obj.nodes.length;
  if (n === 0 || (n === 1 && !isDrawing)) {
    const f = findObject(ed.doc, obj.id);
    f.layer.objects.splice(f.index, 1);
    drawing = null;
    select([]);
    changed();
    return;
  }
  if (obj.closed && n < 3) obj.closed = false;
  refresh(obj, [idx - 1, idx]);
  selectPoint(obj.id, isDrawing ? n - 1 : Math.max(0, idx - 1));
  changed();
}

// The curve the next click would make, as path data for the overlay.
function previewData(obj, p) {
  const n = obj.nodes.length;
  if (n > 1 && near(p, obj.nodes[0])) {
    const nodes = curvatureHandles(obj.nodes, true, (i) => drawing.corner[i], windowFor(n, true, [0, n - 1]));
    return pathData({ nodes, closed: true });
  }
  const { x, y } = constrained(obj, p);
  const nodes = [...obj.nodes, node(x, y)];
  const corner = [...drawing.corner, p.alt];
  const out = curvatureHandles(nodes, false, (i) => corner[i], windowFor(nodes.length, false, [n]));
  // A new point reshapes the three before it.
  return pathData({ nodes: out.slice(-4), closed: false });
}

function setPreview(d) {
  if (ed.ui.previewD === d) return;
  ed.ui.previewD = d;
  changed('overlay');
}

// The path being drawn, put aside while an agent's call has the editor (tabs.js).
export const drawingId = () => drawing?.id || null;
export function takeCurve() { const kept = drawing; drawing = null; return kept; }
export function giveCurve(kept) { drawing = kept && findObject(ed.doc, kept.id) ? kept : null; }

export function finishCurve() {
  if (!drawing) return;
  // A single point stays, as the Pen's does.
  const obj = drawingPath();
  if (obj) showPoint(obj);
  drawing = null;
  ed.ui.previewD = null;
  changed();
}

// What a press would do where the pointer is, as Illustrator's cursor says:
// close the path, drag an anchor, add a point on a path, or draw.
const CURSORS = { draw: penCursor('~'), move: penCursor('move'), close: penCursor('o'), add: penCursor('+') };

// The point or the stretch of line under p: a selected path's first.
function targetAt(p) {
  const hit = anchorAt(p, selectedObjects());
  if (hit) return hit;
  if (p.shift) return null;
  const own = p.id && ed.selection.has(p.id) ? findObject(ed.doc, p.id)?.obj : null;
  const at = own && segmentAt(own, p);
  return at ? { obj: own, at } : lineUnder(p);
}

function cursorAt(p, target) {
  const obj = drawingPath();
  if (obj) {
    const n = obj.nodes.length;
    if (n > 1 && near(p, obj.nodes[0])) return CURSORS.close;
    if (near(p, obj.nodes[n - 1])) return CURSORS.move;
    return CURSORS.draw;
  }
  return !target ? CURSORS.draw : target.at ? CURSORS.add : CURSORS.move;
}

export const curvatureTool = {
  cursor: CURSORS.draw,

  down(p) {
    const now = performance.now();
    const dbl = !!lastDown && now - lastDown.t < DOUBLE_CLICK_MS && Math.hypot(p.sx - lastDown.sx, p.sy - lastDown.sy) <= HIT;
    lastDown = dbl ? null : { t: now, sx: p.sx, sy: p.sy };
    drag = null;
    setPreview(null);

    const obj = drawingPath();
    if (obj) {
      const n = obj.nodes.length;
      if (n > 1 && near(p, obj.nodes[0])) return closePath(obj);
      if (near(p, obj.nodes[n - 1])) {
        if (dbl) toggleCorner(obj, n - 1);
        else drag = { id: obj.id, idx: n - 1, start: p, moved: false };
        return;
      }
      return placePoint(obj, p);
    }

    const hit = targetAt(p);
    if (hit?.at) return insertPoint(hit.obj, hit.at, p);
    if (hit) {
      let { obj: target, idx } = hit;
      if (dbl) return toggleCorner(target, idx);
      if (!ed.selection.has(target.id)) select([target.id]);
      if (!target.subs && !target.closed && (idx === 0 || idx === target.nodes.length - 1)) idx = resume(target, idx);
      selectPoint(target.id, idx);
      drag = { id: target.id, idx, start: p, moved: false };
      return;
    }
    startPath(p);
  },

  move(p) {
    if (!drag) return;
    const obj = findObject(ed.doc, drag.id)?.obj;
    const n = obj?.nodes[drag.idx];
    if (!n) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      drag.origin = { x: n.x, y: n.y };
      if (!drag.placed) checkpoint();
    }
    let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    obj.nodes[drag.idx] = offsetNode(n, drag.origin.x + dx - n.x, drag.origin.y + dy - n.y);
    refresh(obj, [drag.idx], drag.smooth ? new Map([[drag.idx, false]]) : undefined);
    changed();
  },

  up(p) {
    drag = null;
    this.hover(p);
  },

  hover(p) {
    const obj = drawingPath();
    setPreview(obj ? previewData(obj, p) : null);
    const target = obj ? null : targetAt(p);
    setHover(target?.obj.id ?? null);
    setCursor(cursorAt(p, target));
  },

  key(e) {
    if (e.key === 'Escape' || e.key === 'Enter') {
      if (!drawing) return false;
      finishCurve();
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const sel = selectedPoint();
    if (!sel) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      setPreview(null);
      deletePoint(sel.obj, sel.idx);
      return true;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key]) {
      const step = e.shiftKey ? 10 : 1;
      checkpoint();
      sel.obj.nodes[sel.idx] = offsetNode(sel.obj.nodes[sel.idx], arrows[e.key][0] * step, arrows[e.key][1] * step);
      refresh(sel.obj, [sel.idx]);
      changed();
      return true;
    }
    return false;
  },

  deactivate() {
    finishCurve();
    drag = null;
    lastDown = null;
  },
};
