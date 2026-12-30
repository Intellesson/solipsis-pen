// Drawing tools. Rectangle (M), Rounded Rectangle and Ellipse (L) drag
// from a corner: Shift makes a square or circle, Alt draws from the centre.
// Polygon and Star drag from the centre: Shift keeps them upright, and the up
// and down arrows change the number of sides or points while dragging. Line
// (\) drags from end to end. A plain click with a shape tool asks for sizes.
// Pencil (N) draws freehand and fits a smooth curve to the stroke; Paintbrush
// (B) does the same with stroke only. Arc and Spiral drag out from a point;
// the up and down arrows change a spiral's turns. The grid tools drag out a
// box: up and down arrows change the rows (or rings), left and right the columns
// (or spokes).

import { ed, changed, checkpoint, select, drawingLayer, insertObjects, flash } from '../editor.js';
import { findObject, newPath, uid } from '../doc.js';
import { node, rectNodes, ellipseNodes, snap45, KAPPA, pathData } from '../geometry.js';
import { beginSnap, snapPoint, endSnap } from '../snap.js';
import { ask } from '../dialog.js';
import { fitCurve } from '../paths.js';
import { movedEnough, pencilCursor, BRUSH_CURSOR } from './common.js';

// Remembered between shapes, as in Illustrator.
const options = { radius: 12, sides: 6, points: 5, inner: 0.5, turns: 10, rows: 5, columns: 5, rings: 5, spokes: 5 };
const NAMES = { rect: 'Rectangle', round: 'Rounded Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', star: 'Star' };

function roundRectNodes(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  if (r <= 0) return rectNodes(x, y, w, h);
  const k = r * (1 - KAPPA), X = x + w, Y = y + h;
  const n = (px, py, ix, iy, ox, oy) => ({ x: px, y: py, ix, iy, ox, oy });
  return [
    n(x + r, y, x + k, y, x + r, y), n(X - r, y, X - r, y, X - k, y),
    n(X, y + r, X, y + k, X, y + r), n(X, Y - r, X, Y - r, X, Y - k),
    n(X - r, Y, X - k, Y, X - r, Y), n(x + r, Y, x + r, Y, x + k, Y),
    n(x, Y - r, x, Y - k, x, Y - r), n(x, y + r, x, y + r, x, y + k),
  ];
}

function boxNodes(kind, x, y, w, h) {
  if (kind === 'ellipse') return ellipseNodes(x + w / 2, y + h / 2, w / 2, h / 2);
  return roundRectNodes(x, y, w, h, kind === 'round' ? options.radius : 0);
}

// Points of a polygon or star around (cx, cy); the first is at (dx, dy) from it.
function radialNodes(kind, cx, cy, dx, dy) {
  const star = kind === 'star';
  const n = star ? options.points * 2 : options.sides;
  return Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n, r = star && i % 2 ? options.inner : 1;
    const c = Math.cos(a) * r, s = Math.sin(a) * r;
    return node(cx + dx * c - dy * s, cy + dx * s + dy * c);
  });
}

function addShape(layer, nodes, closed, name, style = ed.style) {
  checkpoint();
  const o = newPath(nodes, closed, style, name);
  insertObjects(layer, [o]);
  select([o.id]);
  changed();
  return o;
}

// The press-drag-release shared by the shape tools. draw(start, p) gives the
// nodes for a drag; click(p, layer) handles a press that never moved.
function dragTool({ name, closed = true, draw, click, key, style }) {
  let drag = null;
  const redraw = (p) => {
    const obj = findObject(ed.doc, drag.id)?.obj;
    if (!obj) return;
    drag.last = p;
    obj.nodes = draw(drag.start, p);
    changed();
  };
  return {
    cursor: 'crosshair',

    down(p) {
      const layer = drawingLayer();
      if (!layer) return;
      beginSnap();
      drag = { layer, start: snapPoint(p), press: p, id: null };
    },

    move(p) {
      if (!drag) return;
      if (!drag.id) {
        if (!movedEnough(p, drag.press)) return;
        drag.id = addShape(drag.layer, [], closed, name, style?.()).id;
      }
      redraw(snapPoint(p));
    },

    up(p) {
      const d = drag;
      drag = null;
      endSnap();
      changed('overlay');
      if (d && !d.id) click?.(p, d.layer);
    },

    key(e) {
      if (!drag?.id || !key?.(e)) return false;
      redraw(drag.last);
      return true;
    },

    deactivate() {
      drag = null;
      endSnap();
    },
  };
}

function boxTool(kind) {
  return dragTool({
    name: NAMES[kind],

    draw(s, p) {
      let w = p.x - s.x, h = p.y - s.y;
      if (p.shift) {
        const size = Math.max(Math.abs(w), Math.abs(h));
        w = Math.sign(w || 1) * size;
        h = Math.sign(h || 1) * size;
      }
      let { x, y } = s;
      if (p.alt) {
        x -= w;
        y -= h;
        w *= 2;
        h *= 2;
      }
      return boxNodes(kind, Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h));
    },

    async click(p, layer) {
      const fields = [{ key: 'w', label: 'Width', value: 100, min: 0 }, { key: 'h', label: 'Height', value: 100, min: 0 }];
      if (kind === 'round') fields.push({ key: 'r', label: 'Corner radius', value: options.radius, min: 0 });
      const v = await ask(NAMES[kind], fields);
      if (!v || !v.w || !v.h) return;
      if (kind === 'round') options.radius = v.r;
      addShape(layer, boxNodes(kind, p.x, p.y, v.w, v.h), true, NAMES[kind]);
    },
  });
}

export const rectTool = boxTool('rect');
export const roundRectTool = boxTool('round');
export const ellipseTool = boxTool('ellipse');

function radialTool(kind) {
  const star = kind === 'star';
  const count = star ? 'points' : 'sides';
  return dragTool({
    name: NAMES[kind],

    draw(s, p) {
      const dx = p.x - s.x, dy = p.y - s.y;
      return p.shift ? radialNodes(kind, s.x, s.y, 0, -Math.hypot(dx, dy)) : radialNodes(kind, s.x, s.y, dx, dy);
    },

    async click(p, layer) {
      const v = await ask(NAMES[kind], [
        { key: 'r', label: star ? 'Outer radius' : 'Radius', value: 50, min: 0 },
        ...(star ? [{ key: 'inner', label: 'Inner radius', value: 50 * options.inner, min: 0 }] : []),
        { key: 'n', label: star ? 'Points' : 'Sides', value: options[count], min: 3, max: 200, step: 1 },
      ]);
      if (!v || !v.r) return;
      options[count] = v.n;
      if (star) options.inner = v.inner / v.r;
      addShape(layer, radialNodes(kind, p.x, p.y, 0, -v.r), true, NAMES[kind]);
    },

    key(e) {
      const step = { ArrowUp: 1, ArrowDown: -1 }[e.key];
      if (!step) return false;
      options[count] = Math.max(3, options[count] + step);
      flash(`${options[count]} ${count}`);
      return true;
    },
  });
}

export const polygonTool = radialTool('polygon');
export const starTool = radialTool('star');

export const lineTool = dragTool({
  name: 'Line',
  closed: false,
  draw(s, p) {
    let dx = p.x - s.x, dy = p.y - s.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    return [p.alt ? node(s.x - dx, s.y - dy) : node(s.x, s.y), node(s.x + dx, s.y + dy)];
  },
});

// The stroke colour a paintbrush stroke gets: the stroke, or else the fill.
const brushStyle = () => ({
  ...ed.style, fill: 'none', stroke: ed.style.stroke !== 'none' ? ed.style.stroke : ed.style.fill !== 'none' ? ed.style.fill : '#000000',
});

export const arcTool = dragTool({
  name: 'Arc',
  closed: false,
  style: () => ({ ...ed.style, fill: 'none' }),
  // A quarter ellipse from the press to the pointer.
  draw(s, p) {
    let w = p.x - s.x, h = p.y - s.y;
    if (p.shift) {
      const size = Math.max(Math.abs(w), Math.abs(h));
      w = Math.sign(w || 1) * size;
      h = Math.sign(h || 1) * size;
    }
    const a = node(s.x, s.y), b = node(s.x + w, s.y + h);
    a.oy = s.y + KAPPA * h;
    b.ix = b.x - KAPPA * w;
    return [a, b];
  },
});

// A spiral winding in from the pointer to the press, a quarter turn per
// segment, each 80% the size of the last.
export const spiralTool = dragTool({
  name: 'Spiral',
  closed: false,
  style: () => ({ ...ed.style, fill: 'none' }),
  draw(s, p) {
    const r = Math.hypot(p.x - s.x, p.y - s.y), a0 = Math.atan2(p.y - s.y, p.x - s.x);
    return Array.from({ length: options.turns + 1 }, (_, i) => {
      const a = a0 + (i * Math.PI) / 2, ri = r * 0.8 ** i, k = KAPPA * ri;
      const x = s.x + ri * Math.cos(a), y = s.y + ri * Math.sin(a), tx = -Math.sin(a), ty = Math.cos(a);
      return { x, y, ix: x - tx * k, iy: y - ty * k, ox: x + tx * k, oy: y + ty * k };
    });
  },
  key(e) {
    const step = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!step) return false;
    options.turns = Math.max(2, Math.min(100, options.turns + step));
    flash(`${options.turns} segments`);
    return true;
  },
});

// The parts of a grid in box b: [{ nodes, closed, name }].
function gridParts(kind, b) {
  const { x, y, w, h } = b, out = [];
  if (kind === 'rect') {
    out.push({ nodes: rectNodes(x, y, w, h), closed: true, name: 'Rectangle' });
    for (let i = 1; i <= options.rows; i++) {
      const yy = y + (h * i) / (options.rows + 1);
      out.push({ nodes: [node(x, yy), node(x + w, yy)], closed: false, name: 'Line' });
    }
    for (let i = 1; i <= options.columns; i++) {
      const xx = x + (w * i) / (options.columns + 1);
      out.push({ nodes: [node(xx, y), node(xx, y + h)], closed: false, name: 'Line' });
    }
  } else {
    const cx = x + w / 2, cy = y + h / 2;
    for (let i = options.rings + 1; i >= 1; i--) {
      const f = i / (options.rings + 1);
      out.push({ nodes: ellipseNodes(cx, cy, (w / 2) * f, (h / 2) * f), closed: true, name: 'Ellipse' });
    }
    for (let i = 0; i < options.spokes; i++) {
      const a = (i * 2 * Math.PI) / options.spokes - Math.PI / 2;
      out.push({ nodes: [node(cx, cy), node(cx + (w / 2) * Math.cos(a), cy + (h / 2) * Math.sin(a))], closed: false, name: 'Line' });
    }
  }
  return out;
}

function gridTool(kind) {
  let drag = null;
  const box = (s, p) => {
    let w = p.x - s.x, h = p.y - s.y;
    if (p.shift) {
      const size = Math.max(Math.abs(w), Math.abs(h));
      w = Math.sign(w || 1) * size;
      h = Math.sign(h || 1) * size;
    }
    let { x, y } = s;
    if (p.alt) { x -= w; y -= h; w *= 2; h *= 2; }
    return { x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) };
  };
  const preview = () => {
    ed.ui.previewD = gridParts(kind, box(drag.start, drag.last)).map((part) => pathData(part)).join('');
    changed('overlay');
  };
  const [down, across] = kind === 'rect' ? ['rows', 'columns'] : ['rings', 'spokes'];
  return {
    cursor: 'crosshair',
    down(p) {
      const layer = drawingLayer();
      drag = layer && { layer, start: p, last: p };
    },
    move(p) {
      if (!drag) return;
      drag.last = p;
      if (movedEnough(p, drag.start)) preview();
    },
    up(p) {
      const d = drag;
      this.deactivate();
      if (!d || !movedEnough(p, d.start)) return;
      const b = box(d.start, p);
      if (!b.w || !b.h) return;
      checkpoint();
      const g = [uid()];
      const style = { ...ed.style, fill: 'none' };
      const objs = gridParts(kind, b).map((part) => Object.assign(newPath(part.nodes, part.closed, style, part.name), { groups: g }));
      insertObjects(d.layer, objs);
      select(objs.map((o) => o.id));
      changed();
    },
    key(e) {
      const step = { ArrowUp: [down, 1], ArrowDown: [down, -1], ArrowRight: [across, 1], ArrowLeft: [across, -1] }[e.key];
      if (!step) return false;
      options[step[0]] = Math.max(0, Math.min(200, options[step[0]] + step[1]));
      flash(`${options[down]} ${down}, ${options[across]} ${across}`);
      if (drag && movedEnough(drag.last, drag.start)) preview();
      return true;
    },
    deactivate() {
      drag = null;
      ed.ui.previewD = null;
      changed('overlay');
    },
  };
}

export const rectGridTool = gridTool('rect');
export const polarGridTool = gridTool('polar');

let stroke = null;   // { layer, pts }: the freehand stroke so far
export const pencilTool = freehand(false);
export const paintbrushTool = freehand(true);

function freehand(brush) { return {
  cursor: brush ? BRUSH_CURSOR : pencilCursor(),

  down(p) {
    const layer = drawingLayer();
    stroke = layer ? { layer, pts: [p] } : null;
  },

  move(p) {
    if (!stroke) return;
    stroke.pts.push(p);
    ed.ui.previewD = `M${stroke.pts.map((q) => `${q.x} ${q.y}`).join('L')}`;
    changed('overlay');
  },

  up(p) {
    const s = stroke;
    this.deactivate();
    if (!s || !s.pts.some((q) => movedEnough(q, s.pts[0]))) return;
    // Ending near the start closes the path.
    const closed = !brush && s.pts.length > 10 && Math.hypot(p.sx - s.pts[0].sx, p.sy - s.pts[0].sy) < 8;
    const nodes = fitCurve(s.pts, closed, 2.5 / ed.view.zoom);
    if (nodes.length > 1) addShape(s.layer, nodes, closed, 'Path', brush ? brushStyle() : ed.style);
  },

  deactivate() {
    stroke = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
}; }
