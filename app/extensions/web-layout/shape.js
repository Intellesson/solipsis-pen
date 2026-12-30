// What a path is to a web page: a box (with rounded corners), an ellipse or a
// straight rule, all of which CSS can draw, or artwork. No DOM
// (test/web-layout.mjs).

const at = (a, b, t) => {
  const s = 1 - t, p = [[a.x, a.y], [a.ox ?? a.x, a.oy ?? a.y], [b.ix ?? b.x, b.iy ?? b.y], [b.x, b.y]];
  const w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return [0, 1].map((k) => p.reduce((n, q, i) => n + q[k] * w[i], 0));
};

// { x, y, w, h, r: [tl, tr, br, bl] }, r 'ellipse' for one, or null.
export function boxShape(o) {
  const n = o.nodes;
  if (!n?.length || o.subs?.length > 1) return null;
  if (n.length === 2) {
    const [a, b] = n, straight = [a.ox ?? a.x, b.ix ?? b.x].every((v, i) => Math.abs(v - (i ? b.x : a.x)) < 0.01) && [a.oy ?? a.y, b.iy ?? b.y].every((v, i) => Math.abs(v - (i ? b.y : a.y)) < 0.01);
    if (o.closed || !straight) return null;
    const w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
    if (w > 0.01 && h > 0.01) return null;
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h, r: [0, 0, 0, 0], line: true };
  }
  if (!o.closed || n.length > 12) return null;
  const pts = n.flatMap((a, i) => [0.25, 0.5, 0.75, 1].map((t) => at(a, n[(i + 1) % n.length], t)));
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  const w = x1 - x0, h = y1 - y0, tol = 0.05 + Math.min(w, h) * 0.004;
  if (w < 0.01 || h < 0.01) return null;
  // How far each corner is cut back along its two sides.
  const on = (v, edge) => Math.abs(v - edge) <= tol;
  const reach = (vertical, edge, from, dir) => {
    const list = n.filter((p) => on(vertical ? p.x : p.y, edge)).map((p) => (vertical ? p.y : p.x));
    return list.length ? Math.min(...list.map((v) => (v - from) * dir)) : Infinity;
  };
  const pairs = [
    [reach(false, y0, x0, 1), reach(true, x0, y0, 1)], [reach(false, y0, x1, -1), reach(true, x1, y0, 1)],
    [reach(false, y1, x1, -1), reach(true, x1, y1, -1)], [reach(false, y1, x0, 1), reach(true, x0, y1, -1)],
  ];
  if (pairs.every(([a, b]) => Number.isFinite(a) && Math.abs(a - b) <= tol * 2 + 0.05)) {
    const r = pairs.map(([a, b]) => ((a + b) / 2 < tol ? 0 : (a + b) / 2));
    // Every point of it on the outline of that rounded box.
    const off = ([x, y]) => {
      const right = x > x0 + w / 2, low = y > y0 + h / 2, c = r[low ? (right ? 2 : 3) : (right ? 1 : 0)];
      const qx = Math.abs(x - (x0 + w / 2)) - w / 2 + c, qy = Math.abs(y - (y0 + h / 2)) - h / 2 + c;
      return Math.abs(Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - c);
    };
    // Four corners at least: what doubles back along one side is no box.
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(([x, y], i) => r[i] || n.some((p) => on(p.x, x) && on(p.y, y)));
    if (corners && pts.every((p) => off(p) <= tol)) return { x: x0, y: y0, w, h, r };
  }
  const round = pts.every(([x, y]) => Math.abs(Math.hypot((x - x0 - w / 2) / (w / 2), (y - y0 - h / 2) / (h / 2)) - 1) < 0.01);
  return round ? { x: x0, y: y0, w, h, r: 'ellipse' } : null;
}

// Puts a box's points at a new place and size, its corners keeping their
// radius while they fit.
export function resizeBox(nodes, from, to) {
  const most = Array.isArray(from.r) ? Math.max(...from.r) : 0;
  const cx = from.x + from.w / 2, cy = from.y + from.h / 2, sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const k = most ? Math.min(1, to.w / (2 * most), to.h / (2 * most)) : 1;
  const fx = (x) => (!most ? to.x + (x - from.x) * sx : Math.abs(x - cx) < 1e-6 ? to.x + to.w / 2 : x < cx ? to.x + (x - from.x) * k : to.x + to.w - (from.x + from.w - x) * k);
  const fy = (y) => (!most ? to.y + (y - from.y) * sy : Math.abs(y - cy) < 1e-6 ? to.y + to.h / 2 : y < cy ? to.y + (y - from.y) * k : to.y + to.h - (from.y + from.h - y) * k);
  return nodes.map((p) => {
    const out = { ...p, x: fx(p.x), y: fy(p.y) };
    for (const [a, b] of [['ix', 'iy'], ['ox', 'oy']]) if (p[a] != null) { out[a] = fx(p[a]); out[b] = fy(p[b]); }
    return out;
  });
}
