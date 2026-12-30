// Tools that work a path by brushing over it, as in Illustrator:
//   Blob Brush (Shift+B): paints filled shapes, merged with touching shapes
//     of the same colour. [ and ] change its size.
//   Smooth: drag along a selected path to smooth it out.
//   Path Eraser: drag along a selected path to rub that part out.
//   Join: scrub across the gap (or overlap) between two open ends to join them.
//   Reshape: drag a point on a selected path; the rest of it follows, less
//     and less further away, and its ends stay put.

import { ed, changed, checkpoint, selectedObjects, flash } from '../editor.js';
import { isLive } from '../doc.js';
import { subAt } from '../geometry.js';
import { blob, smoothPaths, erasePaths, joinScrub } from '../paths.js';
import { editableObjects, setCursor, circleCursor, directCursor, pencilCursor } from './common.js';
import { anchorAt, segmentAt, insertAnchor } from './pathedit.js';

const isPath = (o) => !isLive(o) && !o.image && !o.clip && o.nodes.length > 1;

// Whether (x, y) is within r of the segment a-b.
function nearSegment(a, b, r) {
  return (x, y) => {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t)) <= r;
  };
}

// ---------- Blob Brush ----------

let blobSize = 10;   // diameter in points
let stroke = null;

const blobPaint = () => {
  const s = ed.style;
  return s.stroke !== 'none' ? s.stroke : s.fill !== 'none' ? s.fill : '#000000';
};

// As large as it paints; past the largest a cursor can be, a ring on the canvas.
function sized(p) {
  const c = circleCursor(blobSize * ed.view.zoom);
  setCursor(c.cursor);
  ed.ui.ring = c.whole ? null : { x: p.x, y: p.y, r: blobSize / 2 };
  if (ed.ui.ring) changed('overlay');
}

export const blobTool = {
  get cursor() { return circleCursor(blobSize * ed.view.zoom).cursor; },

  hover: sized,

  down(p) {
    stroke = [p];
    this.move(p);
  },

  move(p) {
    if (!stroke) return;
    if (stroke[stroke.length - 1] !== p) stroke.push(p);
    sized(p);
    const paint = blobPaint();
    ed.ui.blob = { pts: stroke.map((q) => [q.x, q.y]), size: blobSize, color: typeof paint === 'string' ? paint : '#888888' };
    changed('overlay');
  },

  up() {
    const pts = stroke;
    this.deactivate();
    if (!pts) return;
    blob(pts, blobSize, blobPaint(), editableObjects().filter(isPath));
  },

  key(e) {
    if (e.key !== '[' && e.key !== ']') return false;
    blobSize = Math.max(1, Math.min(1296, blobSize + (e.key === ']' ? 1 : -1) * (blobSize >= 10 ? Math.round(blobSize / 10) : 1)));
    const c = circleCursor(blobSize * ed.view.zoom);
    setCursor(c.cursor);
    if (c.whole) ed.ui.ring = null;
    else if (ed.ui.ring) ed.ui.ring.r = blobSize / 2;
    changed('overlay');
    flash(`Blob Brush size ${blobSize} pt`);
    return true;
  },

  deactivate() {
    stroke = null;
    ed.ui.blob = null;
    ed.ui.ring = null;
    changed('overlay');
  },
};

// ---------- Smooth and Path Eraser ----------

// A tool that works the selected paths under a brush r screen px across,
// along the whole drag, when the mouse is let go.
function brushTool(name, r, work, mark) {
  let trail = null;
  return {
    cursor: pencilCursor(mark),
    down(p) {
      if (!selectedObjects().some(isPath)) {
        flash(`Select a path to use the ${name} on.`);
        trail = null;
        return;
      }
      trail = [p];
    },
    move(p) {
      if (!trail) return;
      trail.push(p);
      ed.ui.previewD = `M${trail.map((q) => `${q.x} ${q.y}`).join('L')}`;
      changed('overlay');
    },
    up() {
      const pts = trail;
      this.deactivate();
      if (!pts) return;
      const reach = r / ed.view.zoom;
      const parts = pts.length > 1 ? pts.slice(1).map((q, i) => nearSegment(pts[i], q, reach)) : [nearSegment(pts[0], pts[0], reach)];
      work(selectedObjects().filter(isPath), (x, y) => parts.some((near) => near(x, y)));
    },
    deactivate() {
      trail = null;
      ed.ui.previewD = null;
      changed('overlay');
    },
  };
}

export const smoothTool = brushTool('Smooth tool', 8, (objs, near) => smoothPaths(objs, near, 2 / ed.view.zoom, 12 / ed.view.zoom), 'smooth');
export const pathEraserTool = brushTool('Path Eraser', 4, (objs, near) => erasePaths(objs, near, 0.5 / ed.view.zoom), 'erase');

// ---------- Join ----------

let scrub = null;
export const joinTool = {
  cursor: pencilCursor('join'),
  down(p) { scrub = [p]; },
  move(p) {
    if (!scrub) return;
    scrub.push(p);
    ed.ui.previewD = `M${scrub.map((q) => `${q.x} ${q.y}`).join('L')}`;
    changed('overlay');
  },
  up() {
    const pts = scrub;
    this.deactivate();
    if (!pts) return;
    const objs = selectedObjects().length ? selectedObjects() : editableObjects();
    if (!joinScrub(objs.filter(isPath), pts, 20 / ed.view.zoom)) flash('Scrub across the gap or overlap between two open ends to join them.');
  },
  deactivate() {
    scrub = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};

// ---------- Reshape ----------

let shaping = null;

// How much each node of obj's subpath holding idx follows a drag of idx:
// 1 there, falling smoothly to 0 at an open path's ends or halfway round a
// closed one. With other anchors selected, only those follow.
function followWeights(obj, idx) {
  const { start, n, closed } = subAt(obj, idx);
  const nodes = obj.nodes.slice(start, start + n), at = idx - start;
  const s = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(nodes[i].x - nodes[i - 1].x, nodes[i].y - nodes[i - 1].y));
  const total = closed ? s[n - 1] + Math.hypot(nodes[0].x - nodes[n - 1].x, nodes[0].y - nodes[n - 1].y) : s[n - 1];
  const ease = (w) => (w <= 0 ? 0 : w >= 1 ? 1 : w * w * (3 - 2 * w));
  const chosen = ed.anchors.get(obj.id);
  const only = chosen && chosen.size > 1 ? chosen : null;
  const weights = new Map();
  for (let i = 0; i < n; i++) {
    if (only && !only.has(start + i) && i !== at) continue;
    let w;
    if (closed) {
      const d = Math.min(Math.abs(s[i] - s[at]), total - Math.abs(s[i] - s[at]));
      w = 1 - d / (total / 2 || 1);
    } else if (i <= at) w = s[at] > 0 ? s[i] / s[at] : 1;
    else w = total - s[at] > 0 ? (total - s[i]) / (total - s[at]) : 1;
    weights.set(start + i, i === at ? 1 : ease(w));
  }
  return weights;
}

export const reshapeTool = {
  cursor: directCursor('curve'),

  down(p) {
    const objs = selectedObjects().filter(isPath);
    if (!objs.length) {
      flash('Select a path to reshape.');
      return;
    }
    let obj = null, idx = -1;
    const a = anchorAt(p, objs);
    if (a) ({ obj, idx } = a);
    else {
      for (const o of objs) {
        const at = segmentAt(o, p);
        if (at) {
          obj = o;
          idx = insertAnchor(o, at);
          break;
        }
      }
    }
    if (!obj) return;
    // Shift-click adds anchors that should follow the drag.
    const set = ed.anchors.get(obj.id) || new Set();
    if (p.shift) set.add(idx); else if (!set.has(idx)) set.clear();
    set.add(idx);
    ed.anchors.set(obj.id, set);
    shaping = { obj, idx, start: p, moved: false };
    changed('overlay');
  },

  move(p) {
    if (!shaping) return;
    const s = shaping;
    if (!s.moved) {
      if (Math.hypot(p.sx - s.start.sx, p.sy - s.start.sy) < 3) return;
      s.moved = true;
      checkpoint();
      s.orig = s.obj.nodes;
      s.weights = followWeights(s.obj, s.idx);
    }
    const dx = p.x - s.start.x, dy = p.y - s.start.y;
    s.obj.nodes = s.orig.map((n, i) => {
      const w = s.weights.get(i);
      if (!w) return n;
      const mx = dx * w, my = dy * w;
      return { x: n.x + mx, y: n.y + my, ix: n.ix + mx, iy: n.iy + my, ox: n.ox + mx, oy: n.oy + my };
    });
    changed();
  },

  up() { shaping = null; },
};
