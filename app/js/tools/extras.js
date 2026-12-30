// Flare, Shaper (Shift+N) and Dimension.
// Flare: drag out from where the light is to size its halo; the rings trail
// off the way you drag. A click afterwards moves the far end of the rings.
// Shaper: draw a rough line, rectangle, ellipse, triangle or polygon and it is
// replaced by a clean one.
// Dimension: drag from one point to another (anchors are snapped to) to draw a
// measured dimension line with its length. Alt puts it on the other side.

import { ed, changed, checkpoint, select, drawingLayer, insertObjects, flash } from '../editor.js';
import { findObject, newPath, uid, groupLooks, DEFAULT_STYLE } from '../doc.js';
import { node, ellipseNodes, rectNodes, setSubpaths, snap45 } from '../geometry.js';
import { beginSnap, snapPoint, endSnap } from '../snap.js';
import { relayout, typeStyle } from '../type.js';
import { ask } from '../dialog.js';
import { movedEnough, editableObjects, crossCursor, pencilCursor } from './common.js';
import { anchorAt } from './pathedit.js';

// ---------- Flare ----------

const flareOptions = { rays: 15, rings: 10, brightness: 30 };
let flare = null;       // the drag: { layer, start, seed, ids }
let lastFlare = null;   // the flare just drawn, for the click that moves its end

// Repeatable random numbers, so a flare doesn't flicker while it is dragged.
function dice(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const glow = (cx, cy, r, stops) => ({ kind: 'radial', m: [r, 0, 0, r, cx, cy], stops });
const RING_COLOURS = ['#ffd27f', '#7fd4ff', '#ff9fd0', '#b6ff9f', '#c9a6ff', '#ffffff'];

// The objects of a flare with its light at c, a halo of radius r and rings
// trailing to `end`.
function flareParts(c, r, end, seed) {
  const rnd = dice(seed), plain = { ...DEFAULT_STYLE, stroke: 'none' };
  const part = (name, nodes, fill) => newPath(nodes, true, { ...plain, fill }, name);
  const out = [];
  const bright = flareOptions.brightness / 100;
  out.push(part('Halo', ellipseNodes(c.x, c.y, r, r), glow(c.x, c.y, r, [[0, '#ffffff', 0.25 + bright], [0.5, '#fff4d6', 0.12 + bright / 3], [1, '#ffffff', 0]])));
  // Rays: thin slivers of light of uneven length.
  if (flareOptions.rays > 0) {
    const rays = newPath([], true, { ...plain }, 'Rays');
    const far = r * 1.6, list = [];
    for (let i = 0; i < flareOptions.rays; i++) {
      const a = rnd() * Math.PI * 2, len = r * (0.5 + rnd() * 1.1), half = 0.012 + rnd() * 0.02;
      list.push({ closed: true, nodes: [node(c.x, c.y), node(c.x + Math.cos(a - half) * len, c.y + Math.sin(a - half) * len), node(c.x + Math.cos(a + half) * len, c.y + Math.sin(a + half) * len)] });
    }
    setSubpaths(rays, list);
    rays.fill = glow(c.x, c.y, far, [[0, '#ffffff', 0.6], [1, '#ffffff', 0]]);
    out.push(rays);
  }
  // Rings: soft discs and hoops along the line the light travels.
  const dx = end.x - c.x, dy = end.y - c.y;
  for (let i = 0; i < flareOptions.rings; i++) {
    const t = (i + 0.4 + rnd() * 0.5) / flareOptions.rings, size = r * (0.06 + rnd() * rnd() * 0.5);
    const x = c.x + dx * t, y = c.y + dy * t, colour = RING_COLOURS[Math.floor(rnd() * RING_COLOURS.length)];
    const hoop = rnd() < 0.4;
    out.push(part('Ring', ellipseNodes(x, y, size, size), glow(x, y, size, hoop
      ? [[0, colour, 0], [0.75, colour, 0.02], [0.92, colour, 0.3], [1, colour, 0]]
      : [[0, colour, 0.22], [0.8, colour, 0.14], [1, colour, 0]])));
  }
  out.push(part('Centre', ellipseNodes(c.x, c.y, r * 0.28, r * 0.28), glow(c.x, c.y, r * 0.28, [[0, '#ffffff', 1], [0.3, '#ffffff', 0.85], [1, '#ffffff', 0]])));
  return out;
}

// Draws the flare afresh, in place of the one drawn for the last mouse move.
function setFlare(f, r, end) {
  const parts = flareParts(f.start, r, end, f.seed);
  // The parts sit together, wherever insertObjects first put them.
  const was = f.ids.length ? findObject(ed.doc, f.ids[0]) : null;
  for (const o of parts) o.groups = was ? [...was.obj.groups] : [f.group];
  if (was) was.layer.objects.splice(was.index, f.ids.length, ...parts);
  else insertObjects(f.layer, parts);
  f.ids = parts.map((o) => o.id);
  f.r = r;
  select(f.ids);
  changed();
}

export const flareTool = {
  cursor: crossCursor('flare'),

  down(p) {
    const layer = drawingLayer();
    flare = layer && { layer, start: { x: p.x, y: p.y }, press: p, seed: Math.floor(Math.random() * 1e9), ids: [], group: uid(), drawn: false };
  },

  move(p) {
    if (!flare) return;
    if (!flare.drawn) {
      if (!movedEnough(p, flare.press)) return;
      checkpoint();
      flare.drawn = true;
      groupLooks.set(flare.group, { name: 'Flare', blend: 'screen' });
    }
    const r = Math.hypot(p.x - flare.start.x, p.y - flare.start.y);
    // The rings run on past the pointer, three halos long.
    setFlare(flare, r, { x: flare.start.x + (p.x - flare.start.x) * 3.5, y: flare.start.y + (p.y - flare.start.y) * 3.5 });
  },

  up(p) {
    const f = flare;
    flare = null;
    if (f?.drawn) { lastFlare = f; return; }
    // A click moves the end of the flare just drawn.
    const live = lastFlare && lastFlare.ids.every((id) => findObject(ed.doc, id));
    if (!live) { if (f) flash('Drag to draw a flare.'); return; }
    checkpoint();
    setFlare(lastFlare, lastFlare.r, { x: p.x, y: p.y });
  },

  async options() {
    const v = await ask('Flare Tool Options', [
      { key: 'brightness', label: 'Brightness (%)', value: flareOptions.brightness, min: 0, max: 100, step: 1 },
      { key: 'rays', label: 'Rays', value: flareOptions.rays, min: 0, max: 50, step: 1 },
      { key: 'rings', label: 'Rings', value: flareOptions.rings, min: 0, max: 50, step: 1 },
    ]);
    if (v) Object.assign(flareOptions, { brightness: v.brightness, rays: Math.round(v.rays), rings: Math.round(v.rings) });
  },

  deactivate() { flare = null; lastFlare = null; },
};

// ---------- Shaper ----------

// The corners of a closed rough outline: the points furthest from the lines
// between the others (Douglas-Peucker), starting from the point furthest from
// the middle so the seam of the loop doesn't count as a corner.
function cornersOf(pts, tolerance) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  let first = 0;
  pts.forEach((p, i) => { if (Math.hypot(p.x - cx, p.y - cy) > Math.hypot(pts[first].x - cx, pts[first].y - cy)) first = i; });
  const loop = [...pts.slice(first), ...pts.slice(0, first), pts[first]];
  const keep = new Set([0, loop.length - 1]);
  const split = (a, b) => {
    let worst = -1, far = tolerance;
    const A = loop[a], B = loop[b], len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = len > 1e-6 ? Math.abs((loop[i].x - A.x) * (B.y - A.y) - (loop[i].y - A.y) * (B.x - A.x)) / len : Math.hypot(loop[i].x - A.x, loop[i].y - A.y);
      if (d > far) { far = d; worst = i; }
    }
    if (worst < 0) return;
    keep.add(worst);
    split(a, worst);
    split(worst, b);
  };
  // Halve the loop first: its two ends are the same point.
  let mid = 0;
  loop.forEach((p, i) => { if (Math.hypot(p.x - loop[0].x, p.y - loop[0].y) > Math.hypot(loop[mid].x - loop[0].x, loop[mid].y - loop[0].y)) mid = i; });
  keep.add(mid);
  split(0, mid);
  split(mid, loop.length - 1);
  let out = [...keep].sort((a, b) => a - b).slice(0, -1).map((i) => loop[i]);
  // Drop what isn't really a corner: the outline barely turns there, or it
  // sits on top of the corner before it.
  for (let again = true; again && out.length > 3;) {
    again = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const turn = Math.abs(Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)));
      if (turn < 0.4 || Math.hypot(b.x - a.x, b.y - a.y) < tolerance) {
        out = out.filter((_, k) => k !== i);
        again = true;
        break;
      }
    }
  }
  return out;
}

// What a rough stroke was meant to be: { nodes, closed, name }, or null.
export function recognise(pts) {
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const a = pts[0], z = pts[pts.length - 1], gap = Math.hypot(z.x - a.x, z.y - a.y);
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = x1 - x0, h = y1 - y0, diagonal = Math.hypot(w, h);
  if (gap > length * 0.25) {
    // Open: a line, if it is straight enough.
    const off = Math.max(...pts.map((p) => Math.abs((p.x - a.x) * (z.y - a.y) - (p.y - a.y) * (z.x - a.x)) / (gap || 1)));
    if (off > gap * 0.12) return null;
    let dx = z.x - a.x, dy = z.y - a.y;
    // Nearly level or upright lines are made exactly so.
    const angle = Math.abs(Math.atan2(dy, dx)) * 180 / Math.PI;
    if (angle < 5 || angle > 175) dy = 0;
    else if (Math.abs(angle - 90) < 5) dx = 0;
    return { nodes: [node(a.x, a.y), node(a.x + dx, a.y + dy)], closed: false, name: 'Line' };
  }
  if (w < 2 || h < 2) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  // How round it is: how far the points stray from the ellipse in its box.
  const stray = pts.reduce((s, p) => s + Math.abs(Math.hypot((p.x - cx) / (w / 2), (p.y - cy) / (h / 2)) - 1), 0) / pts.length;
  const corners = cornersOf(pts, diagonal * 0.07);
  // And how straight-sided: how far they stray from the polygon through its
  // corners. Both as a share of the diagonal, so they can be compared.
  const toSide = (p, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
  };
  const sided = pts.reduce((sum, p) => sum + Math.min(...corners.map((c, i) => toSide(p, c, corners[(i + 1) % corners.length]))), 0) / pts.length / diagonal;
  if (corners.length > 8 || corners.length < 3 || stray * 0.35 <= sided) {
    if (stray > 0.2) return null;
    const round = Math.abs(w - h) < Math.max(w, h) * 0.15, r = (w + h) / 4;
    return { nodes: round ? ellipseNodes(cx, cy, r, r) : ellipseNodes(cx, cy, w / 2, h / 2), closed: true, name: 'Ellipse' };
  }
  if (corners.length === 3) return { nodes: corners.map((c) => node(c.x, c.y)), closed: true, name: 'Triangle' };
  if (corners.length === 4) {
    // A rectangle, turned the way its longest side runs unless that is nearly level.
    let long = 0, turn = 0;
    corners.forEach((c, i) => {
      const n = corners[(i + 1) % 4], l = Math.hypot(n.x - c.x, n.y - c.y);
      if (l > long) { long = l; turn = Math.atan2(n.y - c.y, n.x - c.x); }
    });
    turn = ((turn % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (turn > Math.PI / 4) turn -= Math.PI / 2;
    if (Math.abs(turn) < 0.14) {
      const square = Math.abs(w - h) < Math.max(w, h) * 0.12, side = (w + h) / 2;
      return { nodes: square ? rectNodes(cx - side / 2, cy - side / 2, side, side) : rectNodes(x0, y0, w, h), closed: true, name: 'Rectangle' };
    }
    const cos = Math.cos(-turn), sin = Math.sin(-turn);
    const turned = pts.map((p) => [(p.x - cx) * cos - (p.y - cy) * sin, (p.x - cx) * sin + (p.y - cy) * cos]);
    const u0 = Math.min(...turned.map((t) => t[0])), u1 = Math.max(...turned.map((t) => t[0]));
    const v0 = Math.min(...turned.map((t) => t[1])), v1 = Math.max(...turned.map((t) => t[1]));
    const back = ([u, v]) => node(cx + u * cos + v * sin, cy - u * sin + v * cos);
    return { nodes: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(back), closed: true, name: 'Rectangle' };
  }
  // Five to eight corners: a regular polygon of that many sides.
  const mx = corners.reduce((s, c) => s + c.x, 0) / corners.length, my = corners.reduce((s, c) => s + c.y, 0) / corners.length;
  const r = corners.reduce((s, c) => s + Math.hypot(c.x - mx, c.y - my), 0) / corners.length;
  const n = corners.length, step = (Math.PI * 2) / n;
  // Turned to fit the corners drawn, and upright when that is near enough.
  let start = corners.reduce((s, c) => {
    const t = Math.atan2(c.y - my, c.x - mx) + Math.PI / 2;
    return s + (((t % step) + step + step / 2) % step) - step / 2;
  }, 0) / n;
  if (Math.abs(start) < 0.12) start = 0;
  return { nodes: Array.from({ length: n }, (_, i) => node(mx + r * Math.cos(start - Math.PI / 2 + i * step), my + r * Math.sin(start - Math.PI / 2 + i * step))), closed: true, name: 'Polygon' };
}

let rough = null;
export const shaperTool = {
  cursor: pencilCursor('shape'),

  down(p) {
    const layer = drawingLayer();
    rough = layer ? { layer, pts: [p] } : null;
  },

  move(p) {
    if (!rough) return;
    rough.pts.push(p);
    ed.ui.previewD = `M${rough.pts.map((q) => `${q.x} ${q.y}`).join('L')}`;
    changed('overlay');
  },

  up() {
    const s = rough;
    this.deactivate();
    if (!s || s.pts.length < 4 || !s.pts.some((q) => movedEnough(q, s.pts[0]))) return;
    const shape = recognise(s.pts);
    if (!shape) { flash('Shaper draws lines, rectangles, ellipses, triangles and polygons.'); return; }
    checkpoint();
    // Illustrator's Shaper shapes start out light grey with a black outline.
    const style = { ...DEFAULT_STYLE, fill: shape.closed ? '#d9d9d9' : 'none', stroke: '#000000', strokeWidth: 1 };
    const o = newPath(shape.nodes, shape.closed, style, shape.name);
    insertObjects(s.layer, [o]);
    select([o.id]);
    changed();
  },

  deactivate() {
    rough = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};

// ---------- Dimension ----------

const dimOptions = { offset: 24, size: 10, decimals: 2 };
let dim = null;

// The lines of a dimension from a to b, set `off` to the side, and where its
// number goes.
function dimensionParts(a, b, off) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const nx = uy, ny = -ux;   // to the left of a -> b on screen
  const A = { x: a.x + nx * off, y: a.y + ny * off }, B = { x: b.x + nx * off, y: b.y + ny * off };
  const over = Math.sign(off || 1) * 5, start = Math.sign(off || 1) * 3;
  const ext = (p) => [node(p.x + nx * start, p.y + ny * start), node(p.x + nx * (off + over), p.y + ny * (off + over))];
  return { line: [node(A.x, A.y), node(B.x, B.y)], ext: [ext(a), ext(b)], mid: { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }, ux, uy, nx, ny, len };
}

// Where a dimension starts and ends: on an anchor if one is under the pointer,
// else lined up by Smart Guides; with Shift, at 45 degrees from the start.
const dimPoint = (p) => {
  // Other dimensions' own lines don't count: their ends sit just off the corners.
  const own = (o) => o.groups?.some((g) => groupLooks.get(g)?.name === 'Dimension');
  const hit = anchorAt(p, editableObjects().filter((o) => !own(o)));
  return hit ? { x: hit.obj.nodes[hit.idx].x, y: hit.obj.nodes[hit.idx].y } : snapPoint(p);
};
const dimEnd = (p, start) => {
  if (!p.shift) return dimPoint(p);
  const [dx, dy] = snap45(p.x - start.x, p.y - start.y);
  return { x: start.x + dx, y: start.y + dy };
};

export const dimensionTool = {
  cursor: crossCursor('dimension'),

  down(p) {
    const layer = drawingLayer();
    if (!layer) return;
    beginSnap();
    dim = { layer, start: dimPoint(p), press: p };
  },

  move(p) {
    if (!dim || !movedEnough(p, dim.press)) return;
    const end = dimEnd(p, dim.start), d = dimensionParts(dim.start, end, dimOptions.offset * (p.alt ? -1 : 1));
    const seg = (n) => `M${n[0].x} ${n[0].y}L${n[1].x} ${n[1].y}`;
    ed.ui.previewD = seg(d.line) + d.ext.map(seg).join('');
    flash(`${Math.round(d.len * 100) / 100} px`);
    changed('overlay');
  },

  async up(p) {
    const d0 = dim, end = d0 && dimEnd(p, d0.start);
    this.deactivate();
    if (!d0) return;
    if (!movedEnough(p, d0.press)) { flash('Drag between the two points to measure.'); return; }
    const d = dimensionParts(d0.start, end, dimOptions.offset * (p.alt ? -1 : 1));
    if (d.len < 0.5) return;
    checkpoint();
    const g = [uid()];
    groupLooks.set(g[0], { name: 'Dimension' });
    const stroke = { ...DEFAULT_STYLE, fill: 'none', stroke: '#000000', strokeWidth: 0.75 };
    const line = Object.assign(newPath(d.line, false, { ...stroke, arrowStart: 'arrow', arrowEnd: 'arrow', arrowStartScale: 150, arrowEndScale: 150, arrowAlign: 'tip' }, 'Dimension Line'), { groups: g });
    const exts = d.ext.map((n) => Object.assign(newPath(n, false, stroke, 'Extension Line'), { groups: g }));
    // The number reads along the line, the right way up, just clear of it.
    let cos = d.ux, sin = d.uy;
    if (cos < -1e-9 || (Math.abs(cos) <= 1e-9 && sin > 0)) { cos = -cos; sin = -sin; }
    const lift = 3, at = { x: d.mid.x + sin * lift, y: d.mid.y - cos * lift };
    const label = Object.assign(newPath([], true, { ...DEFAULT_STYLE, fill: '#000000', stroke: 'none' }, 'Dimension'), { groups: g });
    const value = d.len.toFixed(dimOptions.decimals).replace(/\.?0+$/, '');
    label.text = { content: `${value} px`, family: typeStyle.family, style: typeStyle.style, size: dimOptions.size, leading: 0, tracking: 0, align: 'center', w: 0, m: [cos, sin, -sin, cos, at.x, at.y], glyphs: [] };
    label.name = label.text.content;
    insertObjects(d0.layer, [...exts, line, label]);
    select([...exts, line, label].map((o) => o.id));
    changed();
    if (!await relayout(label, true)) flash('Could not load a font for the dimension.');
  },

  async options() {
    const v = await ask('Dimension Tool Options', [
      { key: 'offset', label: 'Distance from the object', value: dimOptions.offset, min: 0, max: 500 },
      { key: 'size', label: 'Text size', value: dimOptions.size, min: 1, max: 200 },
      { key: 'decimals', label: 'Decimal places', value: dimOptions.decimals, min: 0, max: 4, step: 1 },
    ]);
    if (v) Object.assign(dimOptions, { offset: v.offset, size: v.size, decimals: Math.round(v.decimals) });
  },

  deactivate() {
    dim = null;
    endSnap();
    ed.ui.previewD = null;
    changed('overlay');
  },
};
