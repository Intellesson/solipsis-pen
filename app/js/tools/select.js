// Selection tool (V): select, move, scale and rotate whole objects.
// Shift adds to the selection and constrains; Alt-drag duplicates, and scales
// from the centre. Grouped objects act as one; double-click a group to work
// inside it (isolation), and double-click outside it or press Esc to leave.
// Double-click type to edit it. With several things selected, clicking one of
// them again makes it the key object, which Align works from.

import {
  ed, changed, checkpoint, select, selectedObjects, selectionBounds, expandUnits, unitRuns, unitOf, isolate, isolationPath, setKeyObject, isKeyObject,
} from '../editor.js';
import { withoutLoneShades } from '../shades.js';
import { cloneObjects, eachObject, findObject } from '../doc.js';
import {
  geometryOf, transformObject, matrixOf, intersectsRect, translate, scaleAbout, rotateAbout, snap45,
} from '../geometry.js';
import { beginSnap, snapBounds, snapPoint, endSnap } from '../snap.js';
import { bboxHandles } from '../render.js';
import { movedEnough, rectFrom, editableObjects, setHover, setCursor, isDoubleClick, selectCursor, MOVE_CURSOR, COPY_CURSOR } from './common.js';
import { canvasLayers } from '../registry.js';

// An item on a canvas layer (render.js) is picked as one thing: the layer
// gets the press and the drag (its gesture: down(p, dbl), move(p), up(p),
// key(e), drop()).
const gestureOf = (id) => canvasLayers.get(id)?.gesture || null;
const gestures = () => canvasLayers.values().map((l) => l.gesture).filter(Boolean);
const dropPicks = () => { for (const g of gestures()) { try { g.drop?.(); } catch (err) { console.error(err); } } };

export const RESIZE_CURSORS = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
};
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" stroke-linecap="round">'
  + '<path d="M6 15a7 7 0 1 0 1-8" stroke="#fff" stroke-width="4"/><path d="M6 15a7 7 0 1 0 1-8" stroke="#000" stroke-width="1.5"/>'
  + '<path d="M3 4l5 3-4 3z" fill="#000" stroke="#fff"/></svg>',
)}") 12 12, crosshair`;

let drag = null;

// Hooks filled in by the Type tool, so this module needn't import it.
export const typeHooks = { edit: null, relayout: null, resize: null, height: null };

// A bounding-box handle (scale) or the zone just outside a corner (rotate).
export function hitHandle(p) {
  const b = selectionBounds();
  if (!b) return null;
  const handles = bboxHandles(b);
  for (const h of handles) {
    if (Math.abs(p.sx - h.x) <= 5 && Math.abs(p.sy - h.y) <= 5) return { mode: 'scale', handle: h.k, b };
  }
  const outside = p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h;
  if (outside) {
    for (const h of handles) {
      if (h.k.length === 2 && Math.hypot(p.sx - h.x, p.sy - h.y) < 22) return { mode: 'rotate', handle: h.k, b };
    }
  }
  return null;
}

export const geometrySnapshot = () => new Map(selectedObjects().map((o) => [o.id, geometryOf(o)]));

// Transforms the objects in snapshot orig, from the state they had then, so
// nothing accumulates over a drag.
export function transformFrom(orig, fn) {
  for (const [o] of eachObject(ed.doc)) {
    const from = orig.get(o.id);
    if (from) transformObject(o, from, fn);
  }
  changed();
}

function apply(fn) {
  drag.fn = fn;
  transformFrom(drag.orig, fn);
}

// Scaling a lone text box changes the box and sets its lines again; the
// letters keep their size. Returns false for anything else.
function scaleTextBox(fn) {
  const [o, more] = selectedObjects(), from = !more && o && drag.orig.get(o.id)?.text;
  if (!from || !typeHooks.resize(o, from, drag.tall, fn, /[ns]/.test(drag.handle))) return false;
  changed();
  return true;
}

// Double-clicking the handle at the foot of a text box makes it as tall as its lines.
function fitTextBox() {
  const [o, more] = selectedObjects();
  if (more || !o?.text?.h) return false;
  checkpoint();
  const { h, ...text } = o.text;
  o.text = text;
  typeHooks.relayout(o);
  changed();
  return true;
}

// Alt-drag: copies go directly above their originals and become the selection.
export function duplicateSelection() {
  const ids = [], keep = isolationPath();
  for (const layer of ed.doc.layers) {
    layer.objects = unitRuns(layer.objects).flatMap((run) => {
      const copies = cloneObjects(run.filter((o) => ed.selection.has(o.id)), keep);
      ids.push(...copies.map((o) => o.id));
      return [...run, ...copies];
    });
  }
  select(ids);
}

// The scaling a drag on bounding-box handle `handle` of box b makes.
export function scaleFn(p, { b, handle } = drag) {
  const west = handle.includes('w'), east = handle.includes('e');
  const north = handle.includes('n'), south = handle.includes('s');
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let fx = p.alt ? cx : west ? b.x + b.w : b.x;
  let fy = p.alt ? cy : north ? b.y + b.h : b.y;
  const hx = west ? b.x : b.x + b.w, hy = north ? b.y : b.y + b.h;
  let sx = (west || east) && b.w && hx !== fx ? (p.x - fx) / (hx - fx) : 1;
  let sy = (north || south) && b.h && hy !== fy ? (p.y - fy) / (hy - fy) : 1;
  if (p.shift) {
    if ((west || east) && (north || south)) {
      const s = Math.max(Math.abs(sx), Math.abs(sy));
      sx = Math.sign(sx || 1) * s;
      sy = Math.sign(sy || 1) * s;
    } else if (west || east) {
      sy = Math.abs(sx);
      fy = cy;
    } else {
      sx = Math.abs(sy);
      fx = cx;
    }
  }
  return scaleAbout(fx, fy, sx, sy);
}

export const selectTool = {
  cursor: selectCursor(),

  down(p) {
    const dbl = isDoubleClick(p);
    const h = ed.selection.size ? hitHandle(p) : null;
    if (h) {
      if (dbl && h.handle === 's' && fitTextBox()) { drag = null; return; }
      drag = { ...h, start: p, moved: false };
      return;
    }
    // An item on a canvas layer is the layer's.
    if (p.pick && gestureOf(p.pick.layer)) {
      drag = { mode: 'pick', layer: p.pick.layer };
      gestureOf(p.pick.layer).down(p, dbl);
      return;
    }
    dropPicks();
    if (p.id) {
      const obj = findObject(ed.doc, p.id).obj;
      const group = unitOf(obj);
      if (dbl && (group || obj.text)) {
        // Acts on release, so a quick drag straight after a click still drags.
        const open = () => {
          if (!group) return typeHooks.edit(obj, p);
          isolate(group);
          select(expandUnits([p.id]));
        };
        drag = { mode: 'move', start: p, moved: false, open };
        return;
      }
      const unit = expandUnits([p.id]);
      if (p.shift && ed.selection.has(p.id)) {
        for (const id of unit) ed.selection.delete(id);
        changed('selection');
        drag = null;
        return;
      }
      const again = !dbl && !p.shift && !p.alt && ed.selection.has(p.id) && obj;
      if (!ed.selection.has(p.id)) select(unit, p.shift);
      drag = { mode: 'move', start: p, moved: false, again };
      return;
    }
    if (dbl && ed.isolate) isolate(null);
    if (!p.shift) select([]);
    drag = { mode: 'marquee', start: p, moved: false };
  },

  move(p) {
    if (!drag) return;
    if (drag.mode === 'pick') { gestureOf(drag.layer)?.move?.(p); return; }
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      if (drag.mode !== 'marquee') {
        checkpoint();
        drag.copy = drag.mode === 'move' && p.alt;
        if (drag.copy) duplicateSelection();
        if (drag.mode === 'move') setCursor(drag.copy ? COPY_CURSOR : MOVE_CURSOR);
        drag.orig = geometrySnapshot();
        drag.box = selectionBounds();
        const [lone, more] = selectedObjects();
        if (lone?.text && !more) drag.tall = typeHooks.height(lone);
        if (drag.mode !== 'rotate') beginSnap(new Set(ed.selection));
      }
    }
    const s = drag.start;
    if (drag.mode === 'marquee') {
      ed.ui.marquee = rectFrom(s, p);
      changed('overlay');
    } else if (drag.mode === 'move') {
      let dx = p.x - s.x, dy = p.y - s.y;
      if (p.shift) [dx, dy] = snap45(dx, dy);
      else {
        const { x, y, w, h } = drag.box;
        const [mx, my] = snapBounds({ x: x + dx, y: y + dy, w, h });
        dx += mx;
        dy += my;
      }
      apply(translate(dx, dy));
    } else if (drag.mode === 'scale') {
      const fn = scaleFn(snapPoint(p));
      if (!scaleTextBox(fn)) apply(fn);
    } else if (drag.mode === 'rotate') {
      const { b } = drag;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      let a = Math.atan2(p.y - cy, p.x - cx) - Math.atan2(s.y - cy, s.x - cx);
      if (p.shift) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
      apply(rotateAbout(cx, cy, a));
    }
  },

  up(p) {
    if (drag?.mode === 'pick') {
      const g = gestureOf(drag.layer);
      drag = null;
      g?.up?.(p);
      return;
    }
    if (drag?.mode === 'marquee' && drag.moved) {
      const r = ed.ui.marquee;
      const hits = withoutLoneShades(ed.doc, editableObjects().filter((o) => intersectsRect(o, r))).map((o) => o.id);
      select(expandUnits(hits), p.shift);
    }
    const open = !drag?.moved && drag?.open, again = !drag?.moved && drag?.again;
    if (again) setKeyObject(isKeyObject(again) ? null : again);
    if (drag?.fn) ed.lastTransform = { m: matrixOf(drag.fn), copy: !!drag.copy };
    ed.ui.marquee = null;
    drag = null;
    endSnap();
    changed('overlay');
    if (open) open();
    else this.hover(p);
  },

  hover(p) {
    setHover(p.id);
    const h = ed.selection.size ? hitHandle(p) : null;
    // A square beside the arrow over what a press would pick.
    setCursor(!h ? selectCursor(p.id && !ed.selection.has(p.id) ? 'solid' : '') : h.mode === 'rotate' ? ROTATE_CURSOR : RESIZE_CURSORS[h.handle]);
  },

  key(e) {
    if (gestures().some((g) => g.key?.(e))) return true;
    if (e.key !== 'Escape' || !ed.isolate) return false;
    isolate(null);
    return true;
  },

  deactivate() {
    drag = null;
    ed.ui.marquee = null;
    dropPicks();
  },
};
