// The Stroke panel's extras, as in Illustrator, which SVG can't draw
// by itself:
//   strokeAlign  'center', 'inside' or 'outside' (closed paths only). Drawn
//                twice as wide and clipped to the inside, or masked to the outside.
//   dashAlign    'exact', or 'corners': dashes lengthen or shorten a little so
//                each corner and path end gets a whole dash.
//   arrowStart, arrowEnd  arrowhead names (ARROWS), on open paths, in the
//                stroke's paint; arrowStartScale, arrowEndScale in percent;
//                arrowAlign 'beyond' (tip past the end) or 'tip' (tip at the end).

import { subpaths, pathData } from './geometry.js';
import { walk } from './width.js';

const { paper } = window;
if (!paper.project) paper.setup(new paper.Size(1, 1));

// Arrowhead shapes, in stroke widths: the path ends at x = 0 and the tip
// points along +x to x = len. poly is a polygon, circle [cx, r].
export const ARROWS = {
  arrow: { label: 'Arrow', len: 4, poly: [[0, -2], [4, 0], [0, 2]] },
  open: { label: 'Open Arrow', len: 1.8, poly: [[-2.2, -3], [1.8, 0], [-2.2, 3], [-2.2, 1.6], [0, 0], [-2.2, -1.6]] },
  concave: { label: 'Concave Arrow', len: 3.8, poly: [[-1.2, -2.5], [3.8, 0], [-1.2, 2.5], [0, 0]] },
  half: { label: 'Half Arrow', len: 4, poly: [[0, -2.5], [4, 0], [0, 0]] },
  circle: { label: 'Circle', len: 3.5, circle: [1.75, 1.75] },
  dot: { label: 'Dot', len: 1.2, circle: [0, 1.2] },
  square: { label: 'Square', len: 3.5, poly: [[0, -1.75], [3.5, -1.75], [3.5, 1.75], [0, 1.75]] },
  diamond: { label: 'Diamond', len: 4.5, poly: [[0, 0], [2.25, -2.25], [4.5, 0], [2.25, 2.25]] },
  bar: { label: 'Bar', len: 1, poly: [[0, -3], [1, -3], [1, 3], [0, 3]] },
};

const num = (v) => String(Math.round(v * 1000) / 1000);
const stroked = (o) => o.stroke !== 'none' && o.strokeWidth > 0;
const allClosed = (o) => subpaths(o).every((s) => s.closed);

export const aligned = (o) => stroked(o) && !!o.strokeAlign && o.strokeAlign !== 'center' && allClosed(o);
export const cornerDashed = (o) => stroked(o) && o.dashAlign === 'corners' && !!o.dash?.some((v) => v > 0);
const arrowAt = (o, end) => {
  const name = end ? o.arrowEnd : o.arrowStart;
  return name && name !== 'none' && ARROWS[name] ? ARROWS[name] : null;
};
export const hasArrows = (o) => stroked(o) && (!!arrowAt(o, false) || !!arrowAt(o, true)) && subpaths(o).some((s) => !s.closed && s.nodes.length > 1);

// Whether obj's stroke needs more than one plain SVG <path>.
export const fancyStroke = (o) => !o.text && !o.image && (aligned(o) || cornerDashed(o) || hasArrows(o));

// ---------- dashes fitted to corners ----------

// An SVG dasharray for one subpath that puts half a dash either side of every
// corner (so each corner has a whole dash bent round it) and a whole dash at
// each open end, stretching the pattern a little to fit.
export function cornerDashArray(nodes, closed, dash) {
  const pattern = dash.length % 2 ? [...dash, ...dash] : dash;
  const base = pattern.reduce((a, b) => a + b, 0), first = pattern[0];
  const { pts, length } = walk(nodes, closed);
  if (!(base > 0) || length <= 0) return null;
  const cuts = [0, ...pts.filter((p) => p.corner).map((p) => p.s), length].filter((s, i, a) => i === 0 || s - a[i - 1] > 1e-6);
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const L = cuts[i + 1] - cuts[i];
    const e0 = i === 0 && !closed ? 1 : 0.5, e1 = i + 2 === cuts.length && !closed ? 1 : 0.5;
    const extra = (e0 + e1 - 1) * first;
    const k = Math.max(1, Math.round((L - extra) / base)), s = L / (k * base + extra);
    const part = [e0 * first * s, ...pattern.slice(1).map((v) => v * s)];
    for (let r = 1; r < k; r++) part.push(...pattern.map((v) => v * s));
    part.push(e1 * first * s);
    // The dash ending one stretch and the one starting the next are one dash.
    if (out.length) out[out.length - 1] += part.shift();
    out.push(...part);
  }
  out.push(1e6);   // a long gap after the end, so the pattern never repeats
  if (out.length % 2) out.push(0);
  return out.map(num).join(' ');
}

// ---------- arrowheads ----------

function toPaper(nodes) {
  return new paper.Path({ segments: nodes.map((n) => [[n.x, n.y], [n.ix - n.x, n.iy - n.y], [n.ox - n.x, n.oy - n.y]]), insert: false });
}

// One arrowhead as path data: shape a at point p pointing along unit (tx, ty), s per stroke width.
function arrowPath(a, p, tx, ty, s, tipAtEnd) {
  const shift = tipAtEnd ? -a.len : 0;
  const at = (x, y) => [p.x + (tx * (x + shift) - ty * y) * s, p.y + (ty * (x + shift) + tx * y) * s];
  if (a.circle) {
    const [cx, cy] = at(a.circle[0], 0), r = a.circle[1] * s;
    return `M${num(cx - r)} ${num(cy)}A${num(r)} ${num(r)} 0 1 0 ${num(cx + r)} ${num(cy)}A${num(r)} ${num(r)} 0 1 0 ${num(cx - r)} ${num(cy)}Z`;
  }
  return `${a.poly.map(([x, y], i) => `${i ? 'L' : 'M'}${at(x, y).map(num).join(' ')}`).join('')}Z`;
}

const toNodes = (path) => path.segments.map(({ point: p, handleIn: i, handleOut: o }) => ({
  x: p.x, y: p.y, ix: p.x + i.x, iy: p.y + i.y, ox: p.x + o.x, oy: p.y + o.y,
}));

// The arrowheads of obj, and its subpaths and path data with open ends cut
// back where an arrow's tip sits at the end: { d, subs, arrows: [path data] }.
export function arrowheads(obj, d) {
  const sw = obj.strokeWidth, tip = obj.arrowAlign === 'tip', arrows = [];
  const subs = subpaths(obj);
  const parts = subs.map((s) => {
    if (s.closed || s.nodes.length < 2) return null;
    const path = toPaper(s.nodes), L = path.length;
    if (!(L > 0)) return null;
    let from = 0, to = L;
    for (const end of [false, true]) {
      const a = arrowAt(obj, end);
      if (!a) continue;
      const scale = (end ? obj.arrowEndScale : obj.arrowStartScale) ?? 100;
      const k = (sw * scale) / 100;
      const loc = end ? L : 0, t = path.getTangentAt(loc), p = path.getPointAt(loc);
      if (!t || !p) continue;
      const [tx, ty] = end ? [t.x, t.y] : [-t.x, -t.y];
      arrows.push(arrowPath(a, p, tx, ty, k, tip));
      // With the tip at the end, the line stops where the arrow starts.
      if (tip) {
        const back = Math.min(L / 2, Math.max(0, a.len - 0.5) * k);
        if (end) to = L - back; else from = back;
      }
    }
    if (!tip) return null;
    const piece = path.clone({ insert: false });
    if (to < L - 1e-6) piece.splitAt(to);
    const kept = from > 1e-6 ? piece.splitAt(from) : piece;
    return kept ? { nodes: toNodes(kept), closed: false } : null;
  });
  if (!tip) return { d, subs, arrows };
  const cut = parts.map((p, i) => p ?? subs[i]);
  return { d: cut.map(pathData).join(''), subs: cut, arrows };
}
