// What pushes lines of type aside (the Text Wrap extension), worked out for
// type.js. An obstacle is { polys: [[[x, y], …], …], offset, invert } in the
// text's own space (y downwards). A line from top to bottom keeps clear of
// each polygon's extent across that band, widened by offset; an inverted one
// keeps the line inside it instead (inset by offset). No DOM: test/text-wrap.mjs.

// The stretch [x0, x1] the polygons cover between top and bottom, or null.
export function extentIn(polys, top, bottom) {
  let x0 = Infinity, x1 = -Infinity;
  const add = (x) => { if (x < x0) x0 = x; if (x > x1) x1 = x; };
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[j], [bx, by] = poly[i];
      if (ay >= top && ay <= bottom) add(ax);
      // Where the edge crosses the band's top and bottom.
      for (const v of [top, bottom]) if ((ay < v) !== (by < v) && ay !== by) add(ax + ((v - ay) / (by - ay)) * (bx - ax));
    }
  }
  return x1 >= x0 ? [x0, x1] : null;
}

// The stretches of the scan line at v inside the polygons (even-odd).
function insideAt(polys, v) {
  const hits = [];
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[i], [bx, by] = poly[j];
      if ((ay > v) !== (by > v)) hits.push(ax + ((v - ay) / (by - ay)) * (bx - ax));
    }
  }
  hits.sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
  return out;
}

const meet = (A, B) => A.flatMap(([a0, a1]) => B.map(([b0, b1]) => [Math.max(a0, b0), Math.min(a1, b1)])).filter(([a, b]) => b > a);
const minus = (spans, [c0, c1]) => spans.flatMap(([a, b]) => (c1 <= a || c0 >= b ? [[a, b]] : [[a, Math.min(b, c0)], [Math.max(a, c1), b]].filter(([p, q]) => q - p > 1e-6)));

// spans ([[from, to], …]: the room a line has between top and bottom) with
// the obstacles taken out.
export function freeSpans(spans, obstacles, top, bottom) {
  let out = spans;
  for (const ob of obstacles || []) {
    const off = Math.max(0, Number(ob.offset) || 0);
    if (ob.invert) {
      const inside = [top, (top + bottom) / 2, bottom].map((v) => insideAt(ob.polys, v)).reduce(meet);
      out = meet(out, inside.map(([a, b]) => [a + off, b - off]).filter(([a, b]) => b > a));
    } else {
      const e = extentIn(ob.polys, top - off, bottom + off);
      if (e) out = minus(out, [e[0] - off, e[1] + off]);
    }
    if (!out.length) break;
  }
  return out;
}
