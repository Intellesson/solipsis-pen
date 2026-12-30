// The Free Transform tool (E), as in Illustrator. Drag inside the
// bounding box to move, a handle to scale, outside a corner to rotate. Start
// dragging a side handle and hold Ctrl to shear; a corner handle with Ctrl
// distorts freely, and with Ctrl+Alt+Shift in perspective. The little widget
// by the box picks the same modes with the mouse: Constrain, Free Transform,
// Perspective Distort and Free Distort.

import { ed, changed, checkpoint, selectedObjects, selectionBounds } from '../editor.js';
import { isLive } from '../doc.js';
import { mapNodes, translate, rotateAbout, snap45 } from '../geometry.js';
import { toScreen } from '../view.js';
import {
  hitHandle, scaleFn, geometrySnapshot, transformFrom, RESIZE_CURSORS, ROTATE_CURSOR,
} from './select.js';
import { movedEnough, setCursor, setHover, selectCursor } from './common.js';

let drag = null;
const state = { mode: 'free', constrain: false };   // the widget's settings

// The mapping that takes the unit square onto the quad q (nw, ne, se, sw),
// keeping straight lines straight (Heckbert's projective square-to-quad).
function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-12) return null;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w];
  };
}

const CORNERS = ['nw', 'ne', 'se', 'sw'];

// Distorts the box b so that its corners land on the quad: (x, y) -> (x, y).
function distortFn(b, quad) {
  const map = squareToQuad(quad);
  if (!map || !b.w || !b.h) return null;
  return (x, y) => map((x - b.x) / b.w, (y - b.y) / b.h);
}

// Applies a distortion to the paths. Type and pictures can't bend, so they
// stay put; a gradient follows the shape round its middle.
function distortFrom(orig, fn) {
  for (const o of selectedObjects()) {
    const from = orig.get(o.id);
    if (!from || isLive(o)) continue;
    o.nodes = mapNodes(from.nodes, fn);
    const b = drag.b, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const [ex, ey] = fn(cx, cy), [ax, ay] = fn(cx + 1, cy), [bx, by] = fn(cx, cy + 1);
    const m = [ax - ex, ay - ey, bx - ex, by - ey, ex - (ax - ex) * cx - (bx - ex) * cy, ey - (ay - ey) * cx - (by - ey) * cy];
    const paint = (p) => (typeof p === 'object' ? { ...p, m: [
      m[0] * p.m[0] + m[2] * p.m[1], m[1] * p.m[0] + m[3] * p.m[1],
      m[0] * p.m[2] + m[2] * p.m[3], m[1] * p.m[2] + m[3] * p.m[3],
      m[0] * p.m[4] + m[2] * p.m[5] + m[4], m[1] * p.m[4] + m[3] * p.m[5] + m[5],
    ] } : p);
    o.fill = paint(from.fill);
    o.stroke = paint(from.stroke);
  }
  changed();
}

// Shears from side handle k, moving it by (dx, dy).
function shearFn(b, k, dx, dy, centred) {
  if (k === 'n' || k === 's') {
    const fixed = centred ? b.y + b.h / 2 : k === 'n' ? b.y + b.h : b.y;
    const moving = k === 'n' ? b.y : b.y + b.h, f = dx / (moving - fixed || 1);
    return (x, y) => [x + f * (y - fixed), y];
  }
  const fixed = centred ? b.x + b.w / 2 : k === 'w' ? b.x + b.w : b.x;
  const moving = k === 'w' ? b.x : b.x + b.w, f = dy / (moving - fixed || 1);
  return (x, y) => [x, y + f * (x - fixed)];
}

// The corners of box b, nw ne se sw, with corner k moved by (dx, dy). In
// perspective the neighbour along the way it moves goes the opposite way.
function movedQuad(b, k, dx, dy, perspective) {
  const q = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  const i = CORNERS.indexOf(k);
  q[i] = [q[i][0] + dx, q[i][1] + dy];
  if (perspective) {
    if (Math.abs(dy) >= Math.abs(dx)) {
      const j = [3, 2, 1, 0][i];   // same side, up or down
      q[i] = [q[i][0] - dx, q[i][1]];
      q[j] = [q[j][0], q[j][1] - dy];
    } else {
      const j = [1, 0, 3, 2][i];   // same side, left or right
      q[i] = [q[i][0], q[i][1] - dy];
      q[j] = [q[j][0] - dx, q[j][1]];
    }
  }
  return q;
}

export const freeTool = {
  cursor: selectCursor(),

  down(p) {
    const b = selectionBounds();
    if (!b) return;
    const h = hitHandle(p);
    const inside = p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
    if (h) drag = { ...h, start: p, moved: false };
    else if (inside || ed.selection.has(p.id)) drag = { mode: 'move', b, start: p, moved: false };
    else drag = null;
  },

  move(p) {
    if (!drag) {
      this.hover(p);
      return;
    }
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      checkpoint();
      drag.orig = geometrySnapshot();
    }
    const { b, handle, start: s } = drag;
    const shift = p.shift || state.constrain;
    let dx = p.x - s.x, dy = p.y - s.y;
    const corner = handle?.length === 2;
    const mode = drag.mode !== 'scale' ? drag.mode
      : corner && (state.mode === 'perspective' || (p.ctrl && p.alt && p.shift)) ? 'perspective'
        : corner && (state.mode === 'distort' || p.ctrl) ? 'distort'
          : !corner && p.ctrl ? 'shear' : 'scale';
    if (mode === 'move') {
      if (shift) [dx, dy] = snap45(dx, dy);
      transformFrom(drag.orig, translate(dx, dy));
    } else if (mode === 'rotate') {
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      let a = Math.atan2(p.y - cy, p.x - cx) - Math.atan2(s.y - cy, s.x - cx);
      if (shift) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
      transformFrom(drag.orig, rotateAbout(cx, cy, a));
    } else if (mode === 'scale') {
      transformFrom(drag.orig, scaleFn({ ...p, shift }, drag));
    } else if (mode === 'shear') {
      transformFrom(drag.orig, shearFn(b, handle, dx, dy, p.alt));
    } else {
      if (mode === 'distort' && shift) [dx, dy] = snap45(dx, dy);
      const fn = distortFn(b, movedQuad(b, handle, dx, dy, mode === 'perspective'));
      if (fn) distortFrom(drag.orig, fn);
    }
  },

  up(p) {
    drag = null;
    this.hover(p);
    changed('overlay');
  },

  hover(p) {
    setHover(p.id);
    const h = ed.selection.size ? hitHandle(p) : null;
    setCursor(!h ? selectCursor() : h.mode === 'rotate' ? ROTATE_CURSOR : RESIZE_CURSORS[h.handle]);
  },

  deactivate() {
    drag = null;
    freeWidget(false);
  },
};

// ---------- the widget ----------

const MODES = [
  ['constrain', 'Constrain', '<path d="M8 11V8a4 4 0 0 1 8 0v3"/><rect x="6" y="11" width="12" height="9"/>'],
  ['free', 'Free Transform', '<path d="M4 4h16v16H4z" stroke-dasharray="2 2"/><path d="M14 10l6-6M16 4h4v4"/>'],
  ['perspective', 'Perspective Distort', '<path d="M7 4h10l4 16H3z"/>'],
  ['distort', 'Free Distort', '<path d="M4 6l15-3 2 16-17-3z"/>'],
];

let widget = null;
function makeWidget() {
  widget = document.createElement('div');
  widget.id = 'ft-widget';
  widget.innerHTML = MODES.map(([k, title, svg]) => `<button type="button" data-ft="${k}" title="${title}"><svg viewBox="0 0 24 24">${svg}</svg></button>`).join('');
  widget.addEventListener('pointerdown', (e) => e.stopPropagation());
  widget.addEventListener('click', (e) => {
    const k = e.target.closest('[data-ft]')?.dataset.ft;
    if (!k) return;
    if (k === 'constrain') state.constrain = !state.constrain;
    else state.mode = k;
    changed('overlay');
  });
  document.getElementById('stage').append(widget);
}

// Shows the widget beside the selection while the tool is in use, or hides it.
export function freeWidget(show = true) {
  const b = show && ed.tool === 'free' ? selectionBounds() : null;
  if (!b) {
    if (widget) widget.hidden = true;
    return;
  }
  if (!widget) makeWidget();
  const p = toScreen(b.x + b.w, b.y);
  widget.hidden = false;
  widget.style.left = `${Math.round(p.x + 14)}px`;
  widget.style.top = `${Math.round(p.y)}px`;
  for (const btn of widget.querySelectorAll('[data-ft]')) {
    const k = btn.dataset.ft;
    btn.classList.toggle('on', k === 'constrain' ? state.constrain : k === state.mode);
    btn.disabled = k === 'constrain' && state.mode !== 'free';
  }
}
