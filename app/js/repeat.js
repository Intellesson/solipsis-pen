// Repeats, as Illustrator makes them (Object > Repeat): Radial, Grid and
// Mirror. A repeat is a group whose look holds repeat: { kind, … }. Its first
// member is an unpainted "Repeat Guide" path that says where the copies go,
// and the rest are the source artwork. Because the guide is an ordinary path
// in the group, moving, rotating or scaling the repeat carries it along, so
// the centre, the axis or the grid follow with no code of their own.
//   radial  guide [the source's middle, the centre]; look { count }
//   mirror  guide [two points on the axis]
//   grid    guide [origin, origin + one column, origin + one row];
//           look { cols, rows, type: 'grid' | 'brickRow' | 'brickCol',
//           flipRows, flipCols }
// The copies are made as the repeat is drawn, never stored, so editing the
// source reshapes them all; Expand makes them real objects. Every copy is a
// rotation, reflection or shift of the source, so the canvas and every export
// draw it as the source's own markup under an SVG transform, which is exact
// for strokes, gradients, clips and masks alike.

import { groupLooks } from './doc.js';
import { node, bounds, unionBounds, matrixOf, rotateAbout, reflectAbout, transformNow } from './geometry.js';

export const GUIDE = 'Repeat Guide';
export const KINDS = ['radial', 'grid', 'mirror'];
export const GRID_TYPES = ['grid', 'brickRow', 'brickCol'];
export const DEFAULTS = {
  radial: { kind: 'radial', count: 8 },
  grid: { kind: 'grid', cols: 3, rows: 3, type: 'grid', flipRows: false, flipCols: false },
  mirror: { kind: 'mirror' },
};
const GUIDE_NODES = { radial: 2, mirror: 2, grid: 3 };

export const repeatOf = (group) => groupLooks.get(group)?.repeat || null;

// Whether o is the guide of a repeat of this kind.
export const isGuide = (o, kind) => !!o && !o.group && o.name === GUIDE && o.fill === 'none' && o.stroke === 'none'
  && o.nodes?.length === GUIDE_NODES[kind];

// Splits a repeat's members (a groupTree list) into its guide and its source,
// or null when the guide is missing or broken (the group then draws as a
// plain group).
export function partsOf(items, spec) {
  const guide = items[0];
  if (!spec || !isGuide(guide, spec.kind)) return null;
  const source = items.slice(1);
  return source.length ? { guide, source } : null;
}

// The flat objects of a groupTree list.
export function flatten(items, out = []) {
  for (const it of items) {
    if (it.group) flatten(it.items, out);
    else out.push(it);
  }
  return out;
}

// The box of the source's visible art; a nested repeat's guide is not art.
const sourceBounds = (source) => unionBounds(flatten(source)
  .filter((o) => o.visible && !o.clip && !o.mask && !(o.name === GUIDE && o.fill === 'none' && o.stroke === 'none'))
  .map(bounds));

// The copies, as point transforms (x, y) => [x, y], not counting the source
// itself.
export function copies(spec, guide, source) {
  const g = guide.nodes, out = [];
  if (spec.kind === 'radial') {
    const n = Math.max(2, Math.min(360, Math.round(spec.count)));
    for (let k = 1; k < n; k++) out.push(rotateAbout(g[1].x, g[1].y, (2 * Math.PI * k) / n));
  } else if (spec.kind === 'mirror') {
    const a = Math.atan2(g[1].y - g[0].y, g[1].x - g[0].x);
    if (Math.hypot(g[1].x - g[0].x, g[1].y - g[0].y) > 1e-9) out.push(reflectAbout(g[0].x, g[0].y, a));
  } else if (spec.kind === 'grid') {
    const col = { x: g[1].x - g[0].x, y: g[1].y - g[0].y }, row = { x: g[2].x - g[0].x, y: g[2].y - g[0].y };
    const b = sourceBounds(source), cx = b ? b.x + b.w / 2 : g[0].x, cy = b ? b.y + b.h / 2 : g[0].y;
    const cols = Math.max(1, Math.min(100, Math.round(spec.cols))), rows = Math.max(1, Math.min(100, Math.round(spec.rows)));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!r && !c) continue;
        // Bricks shift every other row (or column) by half a step.
        const fc = c + (spec.type === 'brickRow' && r % 2 ? 0.5 : 0), fr = r + (spec.type === 'brickCol' && c % 2 ? 0.5 : 0);
        const dx = fc * col.x + fr * row.x, dy = fc * col.y + fr * row.y;
        // Flipped rows mirror the tile top to bottom, flipped columns left to
        // right, each about the tile's own middle and along the grid's axes.
        const flipR = spec.flipRows && r % 2, flipC = spec.flipCols && c % 2;
        const across = Math.atan2(col.y, col.x), down = Math.atan2(row.y, row.x);
        let fn = (x, y) => [x, y];
        if (flipR) { const f = fn, m = reflectAbout(cx, cy, across); fn = (x, y) => m(...f(x, y)); }
        if (flipC) { const f = fn, m = reflectAbout(cx, cy, down); fn = (x, y) => m(...f(x, y)); }
        const flip = fn;
        out.push((x, y) => { const [u, v] = flip(x, y); return [u + dx, v + dy]; });
      }
    }
  }
  return out;
}

// A groupTree list with every object a moved copy (for exports that write
// objects rather than markup).
export function movedTree(items, fn) {
  return items.map((it) => {
    if (it.group) return { group: it.group, items: movedTree(it.items, fn) };
    const c = structuredClone(it);
    transformNow(c, fn);
    return c;
  });
}

const num = (v) => String(Math.round(v * 1e5) / 1e5);
export const transformAttr = (fn) => `matrix(${matrixOf(fn).map(num).join(' ')})`;

// Markup of the copies of a source, given the source's own markup. Ids
// defined in it get a suffix per copy; references to anything else (shared
// pictures) are left alone. attrs goes on each copy's group.
export function copiesMarkup(body, fns, attrs = '') {
  if (!body || !fns.length) return '';
  const ids = [...new Set([...body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = ids.length ? new RegExp(`(id="|#)(${ids.map(esc).join('|')})(?=["')])`, 'g') : null;
  return fns.map((fn, k) => {
    const html = re ? body.replace(re, (_, pre, id) => `${pre}${id}~r${k + 1}`) : body;
    return `<g transform="${transformAttr(fn)}"${attrs}>${html}</g>`;
  }).join('');
}

// The bounds of a repeat's copies (corners of the source's box, moved).
export function copiesBounds(spec, guide, source) {
  const b = sourceBounds(source);
  if (!b) return null;
  const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
  return unionBounds(copies(spec, guide, source).map((fn) => {
    const pts = corners.map(([x, y]) => fn(x, y));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }));
}

// The guide's points for source bounds b. Radial: the centre below the
// source, far enough that the copies clear each other. Mirror: the axis along
// the source's right edge. Grid: one tile plus a gap across and down.
export function guideNodes(kind, b, spec = DEFAULTS[kind]) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, size = Math.max(b.w, b.h, 1);
  if (kind === 'radial') return [node(cx, cy), node(cx, cy + radialRadius(size, spec.count))];
  if (kind === 'mirror') return [node(b.x + b.w, b.y), node(b.x + b.w, b.y + Math.max(b.h, 1))];
  const gap = size * 0.1;
  return [node(cx, cy), node(cx + b.w + gap, cy), node(cx, cy + b.h + gap)];
}

// A ring radius at which count copies of something size across clear each other.
export const radialRadius = (size, count) => Math.max(size, (size * 1.25 * count) / (2 * Math.PI));

// The middle of a repeat's source.
export function sourceMiddle(source) {
  const b = sourceBounds(source);
  return b && { x: b.x + b.w / 2, y: b.y + b.h / 2, w: b.w, h: b.h };
}

// The look's repeat from a file, every value coerced (doc.js).
export function cleanRepeat(v) {
  if (!v || !KINDS.includes(v.kind)) return null;
  const int = (x, lo, hi, d) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d);
  if (v.kind === 'radial') return { kind: 'radial', count: int(v.count, 2, 360, 8) };
  if (v.kind === 'mirror') return { kind: 'mirror' };
  return {
    kind: 'grid', cols: int(v.cols, 1, 100, 3), rows: int(v.rows, 1, 100, 3),
    type: GRID_TYPES.includes(v.type) ? v.type : 'grid', flipRows: !!v.flipRows, flipCols: !!v.flipCols,
  };
}
