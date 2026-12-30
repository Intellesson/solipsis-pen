// DXF, read and written, with no DOM (test/dxf.mjs runs it in Node).
//
// An ASCII DXF is pairs of lines: a group code, then its value. It comes in
// sections: HEADER ($INSUNITS, the drawing's unit), TABLES (LAYER: names,
// colours, off and frozen), BLOCKS (named drawings, each with a base point)
// and ENTITIES (the drawing, model space). Binary DXF is not read.
//
// Reading (readDxf) gives { width, height, layers: [{ name, visible, items }],
// warnings, groups }: items are plain objects in points, y down, from the
// drawing's top-left: { name, nodes, closed, subs?, rule?, fill, stroke,
// strokeWidth, opacity?, visible?, groups?, text? } (text: { content, size,
// align, m }, set afresh by the app since nodes is empty). groups maps a
// group key to its name: an INSERT is a group named after its block.
// Curves become cubic Béziers: arcs and bulges exactly, ellipses exactly,
// splines of degree 1 to 3 exactly (knots inserted until each span is a
// Bézier), any other spline sampled and passed through smoothly.
//
// Writing (writeDxf) gives AutoCAD 2000 (AC1015) ASCII: a layer per document
// layer, LWPOLYLINE for straight paths, and for curves either SPLINE (exact,
// degree 3, a knot of multiplicity 3 per node) or LWPOLYLINE flattened to a
// tolerance; fills as SOLID HATCH; colours as true colour (420) with the
// nearest ACI (62).

// ---------- the pairs ----------

const decodeText = (bytes) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};

export const isBinaryDxf = (bytes) => String.fromCharCode(...bytes.subarray(0, 18)) === 'AutoCAD Binary DXF';

export function dxfPairs(text) {
  const lines = text.split(/\r\n|\r|\n/), out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10);
    if (Number.isNaN(code)) throw new Error('This DXF is damaged: a group code is missing.');
    out.push([code, lines[i + 1].replace(/^\s+|\s+$/g, '')]);
  }
  return out;
}

// An entity or table record: { type, codes: [[code, value]], subs: [] }.
const get = (e, code, d) => { const p = e.codes.find((c) => c[0] === code); return p ? p[1] : d; };
const num = (e, code, d = 0) => { const v = parseFloat(get(e, code)); return Number.isFinite(v) ? v : d; };
const nums = (e, code) => e.codes.filter((c) => c[0] === code).map((c) => parseFloat(c[1]) || 0);

// { header, layers: Map, styles, blocks: Map, entities }.
export function parseDxf(input) {
  const text = typeof input === 'string' ? input : decodeText(input);
  const pairs = dxfPairs(text);
  const header = {}, layers = new Map(), blocks = new Map(), entities = [];
  let section = null, list = null, block = null, last = null, header9 = null;
  const records = [];
  for (const [code, value] of pairs) {
    if (code === 0 && value === 'SECTION') { section = ''; list = null; last = null; continue; }
    if (section === '' && code === 2) { section = value; continue; }
    if (code === 0 && value === 'ENDSEC') { section = null; continue; }
    if (code === 0 && value === 'EOF') break;
    if (section === 'HEADER') {
      if (code === 9) { header9 = value.replace(/^\$/, ''); continue; }
      if (header9 && !(header9 in header)) header[header9] = value;
      continue;
    }
    if (section === 'TABLES') {
      if (code === 0) { last = { type: value, codes: [] }; if (!/^(TABLE|ENDTAB)$/.test(value)) records.push(last); continue; }
      last?.codes.push([code, value]);
      continue;
    }
    if (section !== 'BLOCKS' && section !== 'ENTITIES') continue;
    if (code === 0) {
      if (value === 'BLOCK') { block = { type: 'BLOCK', codes: [], entities: [] }; last = block; list = block.entities; continue; }
      if (value === 'ENDBLK') {
        if (block) blocks.set(get(block, 2, get(block, 3, '')), block);
        block = null; last = { type: 'ENDBLK', codes: [] }; list = null; continue;
      }
      const e = { type: value, codes: [], subs: [] };
      const owner = list || (section === 'ENTITIES' ? entities : null);
      const prev = owner?.[owner.length - 1];
      if ((value === 'VERTEX' || value === 'ATTRIB' || value === 'SEQEND') && prev?.open) {
        if (value === 'SEQEND') prev.open = false; else prev.subs.push(e);
      } else {
        if (value === 'POLYLINE' || value === 'INSERT') e.open = value === 'POLYLINE';
        owner?.push(e);
      }
      last = e;
      continue;
    }
    if (last) {
      last.codes.push([code, value]);
      // An INSERT is followed by attributes (and a SEQEND) only with 66 = 1.
      if (last.type === 'INSERT' && code === 66 && value === '1') last.open = true;
    }
  }
  const styles = new Map();
  for (const r of records) {
    if (r.type === 'LAYER') layers.set(get(r, 2, ''), r);
    if (r.type === 'STYLE') styles.set(get(r, 2, ''), r);
  }
  return { header, layers, styles, blocks, entities };
}

// ---------- colours ----------

// AutoCAD's colour index (ACI): 1-9 named, 10-249 24 hues in 5 shades, each
// full and half saturated, 250-255 greys.
export const ACI = (() => {
  const out = Array(256).fill('#000000');
  const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.floor(v))).toString(16).padStart(2, '0')).join('')}`;
  ['#000000', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff', '#808080', '#c0c0c0'].forEach((c, i) => { out[i] = c; });
  const shades = [255, 165, 127, 76, 38];
  for (let c = 10; c < 250; c++) {
    const h = Math.floor((c - 10) / 10) * 15, j = c % 10, v = shades[j >> 1], s = j & 1 ? 0.5 : 1;
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    out[c] = hex(f(5), f(3), f(1));
  }
  [51, 80, 105, 130, 190, 255].forEach((g, i) => { out[250 + i] = hex(g, g, g); });
  return out;
})();

const trueColor = (v) => `#${(Number(v) & 0xffffff).toString(16).padStart(6, '0')}`;

// The nearest ACI to a colour (7 for black, which CAD shows black on white).
export function nearestAci(hex) {
  if (hex === '#000000') return 7;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = rgb(hex);
  let best = 1, d = Infinity;
  for (let i = 1; i < 256; i++) {
    if (i === 7) continue;
    const [R, G, B] = rgb(ACI[i]);
    const e = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2;
    if (e < d) { d = e; best = i; }
  }
  return best;
}

// ---------- matrices: [a, b, c, d, e, f], x' = a x + c y + e ----------

const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const vec = (m, x, y) => [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
const move = (x, y) => [1, 0, 0, 1, x, y];
const turn = (a) => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
const scale = (x, y) => [x, 0, 0, y, 0, 0];
// An entity's object coordinate system, for extrusion (0, 0, ±1) only: a
// downward one mirrors x (AutoCAD's arbitrary axis algorithm).
const ocs = (e) => (num(e, 230, 1) < 0 ? [-1, 0, 0, 1, 0, 0] : I);

// ---------- paths ----------

// Builds subpaths of nodes { x, y, ix, iy, ox, oy } (absolute handles).
class Pen {
  constructor() { this.subs = []; this.cur = null; }
  move(x, y) { this.end(); this.cur = { nodes: [{ x, y, ix: x, iy: y, ox: x, oy: y }], closed: false }; }
  get last() { return this.cur?.nodes[this.cur.nodes.length - 1]; }
  line(x, y) {
    if (!this.cur) return this.move(x, y);
    const l = this.last;
    if (Math.abs(l.x - x) < 1e-9 && Math.abs(l.y - y) < 1e-9) return;
    this.cur.nodes.push({ x, y, ix: x, iy: y, ox: x, oy: y });
  }
  curve(ax, ay, bx, by, x, y) {
    if (!this.cur) this.move(ax, ay);
    const l = this.last;
    l.ox = ax; l.oy = ay;
    this.cur.nodes.push({ x, y, ix: bx, iy: by, ox: x, oy: y });
  }
  // From the current point, or moving there first.
  to(x, y) {
    const l = this.last;
    if (!l) this.move(x, y); else if (Math.hypot(l.x - x, l.y - y) > 1e-9) this.line(x, y);
  }
  close() { if (this.cur) this.cur.closed = true; this.end(); }
  end() {
    const s = this.cur;
    this.cur = null;
    if (!s || s.nodes.length < 2) return;
    const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
    const size = Math.max(...s.nodes.map((n) => Math.abs(n.x) + Math.abs(n.y)), 1);
    if (Math.hypot(a.x - z.x, a.y - z.y) <= size * 1e-9 && s.nodes.length > 2) {
      a.ix = z.ix; a.iy = z.iy;
      s.nodes.pop();
      s.closed = true;
    }
    this.subs.push(s);
  }
  done() { this.end(); return this.subs; }
}

// An elliptical arc C + U cos t + V sin t from t0 to t1, as Béziers.
function ellipseArc(pen, C, U, V, t0, t1, join = true) {
  const P = (t) => [C[0] + U[0] * Math.cos(t) + V[0] * Math.sin(t), C[1] + U[1] * Math.cos(t) + V[1] * Math.sin(t)];
  const D = (t) => [-U[0] * Math.sin(t) + V[0] * Math.cos(t), -U[1] * Math.sin(t) + V[1] * Math.cos(t)];
  const [x0, y0] = P(t0);
  if (join) pen.to(x0, y0); else pen.move(x0, y0);
  const n = Math.max(1, Math.ceil(Math.abs(t1 - t0) / (Math.PI / 2) - 1e-9)), dt = (t1 - t0) / n, k = (4 / 3) * Math.tan(dt / 4);
  for (let i = 0; i < n; i++) {
    const a = t0 + i * dt, b = a + dt, [ax, ay] = P(a), [bx, by] = P(b), da = D(a), db = D(b);
    pen.curve(ax + k * da[0], ay + k * da[1], bx - k * db[0], by - k * db[1], bx, by);
  }
}

// A segment of a polyline with a bulge (tan of a quarter of the arc's
// angle, positive anticlockwise).
function bulgeTo(pen, p, q, bulge) {
  if (!bulge || Math.abs(bulge) < 1e-12) return pen.line(q[0], q[1]);
  const th = 4 * Math.atan(bulge), dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy);
  if (L < 1e-12) return;
  const h = L / 2 / Math.tan(th / 2), cx = (p[0] + q[0]) / 2 - (dy / L) * h, cy = (p[1] + q[1]) / 2 + (dx / L) * h;
  const r = Math.hypot(p[0] - cx, p[1] - cy), a0 = Math.atan2(p[1] - cy, p[0] - cx);
  ellipseArc(pen, [cx, cy], [r, 0], [0, r], a0, a0 + th);
}

function polyline(pen, pts, closed) {
  if (!pts.length) return;
  pen.move(pts[0].x, pts[0].y);
  const n = pts.length;
  for (let i = 1; i < n + (closed ? 1 : 0); i++) {
    const p = pts[i - 1], q = pts[i % n];
    bulgeTo(pen, [p.x, p.y], [q.x, q.y], p.b);
  }
  if (closed) pen.close(); else pen.end();
}

// A smooth curve through points (Catmull-Rom as Béziers).
function through(pen, pts, closed) {
  const n = pts.length;
  if (n < 2) return;
  const P = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  pen.move(pts[0][0], pts[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = P(i - 1), b = P(i), c = P(i + 1), d = P(i + 2);
    pen.curve(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) pen.close(); else pen.end();
}

// A point of a B-spline (rational when w is given), by de Boor.
function deBoor(p, U, P, w, u) {
  const n = P.length;
  let k = p;
  while (k < n - 1 && U[k + 1] <= u) k++;
  const d = [];
  for (let j = 0; j <= p; j++) { const q = P[k - p + j], ww = w ? w[k - p + j] : 1; d.push([q[0] * ww, q[1] * ww, ww]); }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j, den = U[i + p - r + 1] - U[i], a = den ? (u - U[i]) / den : 0;
      d[j] = d[j].map((v, c) => (1 - a) * d[j - 1][c] + a * v);
    }
  }
  return [d[p][0] / d[p][2], d[p][1] / d[p][2]];
}

// A spline of degree 1-3 cut into Béziers: each knot inside its range
// inserted (Boehm) until it is there p times; then span j's points are
// P[j-p..j].
function bezierSpans(p, knots, ctrl) {
  const U = knots.slice(), P = ctrl.map((q) => q.slice());
  const a = U[p], b = U[P.length], eps = Math.abs(b - a) * 1e-10;
  for (let i = 1; i < U.length; i++) if (Math.abs(U[i] - U[i - 1]) <= eps) U[i] = U[i - 1];
  const values = [...new Set(U.filter((u) => u >= a && u <= b))];
  for (const u of values) {
    for (let m = U.filter((v) => v === u).length; m < p; m++) {
      const n = P.length;
      let k;
      if (u < b) { k = p; while (k < n - 1 && U[k + 1] <= u) k++; } else { k = n - 1; while (k > p && U[k] >= u) k--; }
      const Q = [];
      for (let i = 0; i <= n; i++) {
        if (i <= k - p) Q.push(P[i]);
        else if (i >= k + 1) Q.push(P[i - 1]);
        else {
          const den = U[i + p] - U[i], al = den ? (u - U[i]) / den : 0;
          Q.push([(1 - al) * P[i - 1][0] + al * P[i][0], (1 - al) * P[i - 1][1] + al * P[i][1]]);
        }
      }
      U.splice(k + 1, 0, u);
      P.splice(0, P.length, ...Q);
    }
  }
  const spans = [];
  for (let j = p; j < P.length; j++) if (U[j] < U[j + 1] && U[j] >= a && U[j + 1] <= b) spans.push(P.slice(j - p, j + 1));
  return spans;
}

// SPLINE: { p, knots, ctrl, w, fit, closed } onto the pen.
export function splinePath(pen, { p, knots, ctrl, w, fit, closed }) {
  const okKnots = ctrl.length > p && p >= 1 && knots.length === ctrl.length + p + 1 && knots.every((k, i) => !i || k >= knots[i - 1]);
  const rational = w && w.length === ctrl.length && w.some((v) => Math.abs(v - w[0]) > 1e-12);
  if (okKnots && p <= 3 && !rational) {
    const spans = bezierSpans(p, knots, ctrl);
    if (spans.length) {
      pen.move(spans[0][0][0], spans[0][0][1]);
      for (const s of spans) {
        if (p === 1) pen.line(s[1][0], s[1][1]);
        else if (p === 2) pen.curve(s[0][0] + (2 / 3) * (s[1][0] - s[0][0]), s[0][1] + (2 / 3) * (s[1][1] - s[0][1]),
          s[2][0] + (2 / 3) * (s[1][0] - s[2][0]), s[2][1] + (2 / 3) * (s[1][1] - s[2][1]), s[2][0], s[2][1]);
        else pen.curve(s[1][0], s[1][1], s[2][0], s[2][1], s[3][0], s[3][1]);
      }
      if (closed) pen.close(); else pen.end();
      return 'exact';
    }
  }
  if (okKnots) {
    const a = knots[p], b = knots[ctrl.length], spans = new Set(knots.filter((k) => k > a && k <= b)).size;
    const n = Math.min(4000, Math.max(16, spans * 8)), pts = [];
    for (let i = 0; i <= n; i++) pts.push(deBoor(p, knots, ctrl, rational ? w : null, a + ((b - a) * i) / n));
    through(pen, pts, false);
    return 'sampled';
  }
  if (fit.length >= 2) { through(pen, fit, closed); return 'fit'; }
  if (ctrl.length >= 2) { through(pen, ctrl, closed); return 'sampled'; }
  return null;
}

// ---------- text ----------

const SPECIAL = { c: '\u2300', d: '\u00b0', p: '\u00b1', '%': '%' };
export function plainText(s) {
  return String(s)
    .replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(+n))
    .replace(/%%([cdp%])/gi, (_, c) => SPECIAL[c.toLowerCase()])
    .replace(/%%[uok]/gi, '')
    .replace(/\\U\+([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
export function mtextPlain(s) {
  return plainText(String(s)
    .replace(/\\\\/g, '\u0001').replace(/\\\{/g, '\u0002').replace(/\\\}/g, '\u0003')
    .replace(/\\P/g, '\n').replace(/\\~/g, '\u00a0')
    .replace(/\\S([^;]*?)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\[ACcFfHhQqTtWwp][^;]*;/g, '')
    .replace(/\\[LlOoKkNX]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\u0001/g, '\\').replace(/\u0002/g, '{').replace(/\u0003/g, '}'));
}

// ---------- reading a drawing ----------

const UNITS = {
  1: 72, 2: 864, 3: 4561920, 4: 72 / 25.4, 5: 720 / 25.4, 6: 72000 / 25.4, 7: 72e6 / 25.4, 8: 72e-6, 9: 0.072, 10: 2592,
  11: 72e-7 / 25.4, 12: 72e-6 / 25.4, 13: 72e-3 / 25.4, 14: 7200 / 25.4, 15: 720000 / 25.4, 16: 7.2e6 / 25.4,
  17: 72e12 / 25.4, 18: 1.495978707e11 * 72000 / 25.4, 19: 9.4607e15 * 72000 / 25.4, 20: 3.0857e16 * 72000 / 25.4,
};
// Points per drawing unit: $INSUNITS, or unitless as millimetres (inches
// when the drawing says it is imperial, $MEASUREMENT 0).
export function pointsPerUnit(header) {
  const u = parseInt(header.INSUNITS, 10);
  if (UNITS[u]) return UNITS[u];
  return header.MEASUREMENT === '0' ? 72 : 72 / 25.4;
}

// What objects are called, by entity.
const NAMES = { LWPOLYLINE: 'Polyline', POLYLINE: 'Polyline', '3DFACE': 'Face' };
const MAX_SIZE = 16383;     // points, as Illustrator's canvas
const MAX_ITEMS = 300000;
const HAIRLINE = 0.5;

export function readDxf(input, { name = 'Drawing' } = {}) {
  if (typeof input !== 'string' && isBinaryDxf(input)) throw new Error('This is a binary DXF, which can\'t be read. Save it as ASCII DXF in the program that made it.');
  const dxf = parseDxf(input);
  const warnings = new Set(), skipped = new Map(), groups = new Map();
  const skip = (t) => skipped.set(t, (skipped.get(t) || 0) + 1);
  const layerOf = (n) => dxf.layers.get(n);
  const layerColor = (n) => {
    const l = layerOf(n);
    if (!l) return '#000000';
    if (get(l, 420) != null) return trueColor(get(l, 420));
    const c = Math.abs(parseInt(get(l, 62, '7'), 10)) || 7;
    return c === 7 ? '#000000' : ACI[c] || '#000000';
  };
  const layerHidden = (n) => { const l = layerOf(n); return !!l && (parseInt(get(l, 62, '7'), 10) < 0 || (parseInt(get(l, 70, '0'), 10) & 1) === 1); };
  const mmToPt = 72 / 25.4;
  const weightOf = (e, layer) => {
    const own = parseInt(get(e, 370, '-1'), 10), l = layerOf(layer), lw = l ? parseInt(get(l, 370, '-3'), 10) : -3;
    const v = own > 0 ? own : lw > 0 ? lw : 0;
    return v > 0 ? Math.max(0.25, (v / 100) * mmToPt) : HAIRLINE;
  };

  // Every item in drawing units, then mapped to points at the end.
  const out = [];       // { layer, item, world: true }
  let count = 0, stopped = false, sampled = false;

  // ctx: { m, layer (for layer 0 in blocks), color (for ByBlock), docLayer, groups, depth, stack }
  const colorOf = (e, ctx) => {
    if (get(e, 420) != null) return trueColor(get(e, 420));
    const c = parseInt(get(e, 62, '256'), 10);
    if (c === 0) return ctx.color || '#000000';
    if (c === 256 || Number.isNaN(c)) return layerColor(effLayer(e, ctx));
    return c === 7 ? '#000000' : ACI[Math.abs(c)] || '#000000';
  };
  const effLayer = (e, ctx) => { const l = get(e, 8, '0'); return l === '0' && ctx.layer ? ctx.layer : l; };

  const add = (e, ctx, subs, how) => {
    if (!subs.length || stopped) return;
    if (++count > MAX_ITEMS) { stopped = true; warnings.add(`only the first ${MAX_ITEMS} objects`); return; }
    const layer = effLayer(e, ctx), color = colorOf(e, ctx);
    const item = { name: how.name || NAMES[e.type] || e.type[0] + e.type.slice(1).toLowerCase(), subs, fill: 'none', stroke: color, strokeWidth: weightOf(e, layer) };
    if (how.fill) { item.fill = color; item.stroke = 'none'; }
    if (how.opacity) item.opacity = how.opacity;
    if (how.rule) item.rule = how.rule;
    if (ctx.docLayer && layer !== ctx.docLayer && layerHidden(layer)) item.visible = false;
    if (ctx.groups.length) item.groups = ctx.groups;
    out.push({ layer: ctx.docLayer || layer, item, m: ctx.m });
  };
  const addText = (e, ctx, t) => {
    if (!t.content.trim() || stopped) return;
    count++;
    const layer = effLayer(e, ctx);
    const item = { name: t.content.split('\n')[0].slice(0, 40), fill: colorOf(e, ctx), stroke: 'none', strokeWidth: 1, text: t };
    if (ctx.docLayer && layer !== ctx.docLayer && layerHidden(layer)) item.visible = false;
    if (ctx.groups.length) item.groups = ctx.groups;
    out.push({ layer: ctx.docLayer || layer, item, m: ctx.m });
  };

  const pt = (e, x, y) => [num(e, x), num(e, y)];
  const draw = (e, ctx) => {
    if (num(e, 60) === 1) return;                       // invisible
    const t = e.type, o = mul(ctx.m, ocs(e)), pen = new Pen();
    const c = { ...ctx, m: o };
    const wcs = { ...ctx };
    switch (t) {
      case 'LINE': {
        pen.move(...pt(e, 10, 20)); pen.line(...pt(e, 11, 21));
        return add(e, wcs, pen.done(), {});
      }
      case 'LWPOLYLINE': {
        const pts = [];
        for (const [code, v] of e.codes) {
          if (code === 10) pts.push({ x: parseFloat(v) || 0, y: 0, b: 0 });
          else if (code === 20 && pts.length) pts[pts.length - 1].y = parseFloat(v) || 0;
          else if (code === 42 && pts.length) pts[pts.length - 1].b = parseFloat(v) || 0;
        }
        polyline(pen, pts, (num(e, 70) & 1) === 1);
        return add(e, c, pen.done(), {});
      }
      case 'POLYLINE': {
        const f = num(e, 70);
        if (f & 80) return skip(f & 64 ? 'polyface meshes' : '3D meshes');
        const vs = e.subs.filter((v) => v.type === 'VERTEX' && !(num(v, 70) & 16));
        const pts = vs.map((v) => ({ x: num(v, 10), y: num(v, 20), b: num(v, 42) }));
        polyline(pen, pts, (f & 1) === 1);
        return add(e, f & 8 ? wcs : c, pen.done(), {});
      }
      case 'CIRCLE': {
        const r = num(e, 40);
        if (!(r > 0)) return;
        ellipseArc(pen, pt(e, 10, 20), [r, 0], [0, r], 0, 2 * Math.PI, false);
        pen.close();
        return add(e, c, pen.done(), {});
      }
      case 'ARC': {
        const r = num(e, 40), a0 = (num(e, 50) * Math.PI) / 180;
        let a1 = (num(e, 51) * Math.PI) / 180;
        while (a1 <= a0) a1 += 2 * Math.PI;
        if (!(r > 0)) return;
        ellipseArc(pen, pt(e, 10, 20), [r, 0], [0, r], a0, a1, false);
        pen.end();
        return add(e, c, pen.done(), {});
      }
      case 'ELLIPSE': {
        const C = pt(e, 10, 20), U = pt(e, 11, 21), k = num(e, 40, 1), nz = num(e, 230, 1) < 0 ? -1 : 1;
        const V = [-U[1] * k * nz, U[0] * k * nz];
        const t0 = num(e, 41, 0);
        let t1 = num(e, 42, 2 * Math.PI);
        while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
        ellipseArc(pen, C, U, V, t0, t1, false);
        if (Math.abs(t1 - t0 - 2 * Math.PI) < 1e-9) pen.close(); else pen.end();
        return add(e, wcs, pen.done(), {});
      }
      case 'SPLINE': {
        const xs = nums(e, 10), ys = nums(e, 20), fx = nums(e, 11), fy = nums(e, 21), flags = num(e, 70);
        const how = splinePath(pen, {
          p: num(e, 71, 3), knots: nums(e, 40), ctrl: xs.map((x, i) => [x, ys[i] || 0]), w: nums(e, 41),
          fit: fx.map((x, i) => [x, fy[i] || 0]), closed: (flags & 1) === 1,
        });
        if (how && how !== 'exact') sampled = true;
        return add(e, wcs, pen.done(), {});
      }
      case 'SOLID': case 'TRACE': {
        const p = [pt(e, 10, 20), pt(e, 11, 21), pt(e, 13, 23), pt(e, 12, 22)];
        if (get(e, 13) == null) p[2] = p[3];
        pen.move(...p[0]);
        for (const q of p.slice(1)) pen.line(...q);
        pen.close();
        return add(e, c, pen.done(), { fill: true });
      }
      case '3DFACE': {
        pen.move(...pt(e, 10, 20));
        for (const [x, y] of [[11, 21], [12, 22], [13, 23]]) pen.line(...pt(e, x, y));
        pen.close();
        return add(e, wcs, pen.done(), {});
      }
      case 'LEADER': {
        const xs = nums(e, 10), ys = nums(e, 20);
        xs.forEach((x, i) => (i ? pen.line(x, ys[i]) : pen.move(x, ys[i])));
        return add(e, wcs, pen.done(), {});
      }
      case 'HATCH': return hatch(e, c, pen);
      case 'TEXT': case 'ATTRIB': {
        if (t === 'ATTRIB' && num(e, 70) & 1) return;
        const h = num(e, 40, 1), h72 = num(e, 72), v73 = num(e, 73), aligned = (h72 && h72 !== 3 && h72 !== 5) || v73;
        const [x, y] = aligned && get(e, 11) != null ? pt(e, 11, 21) : pt(e, 10, 20);
        const up = h72 === 4 || v73 === 2 ? -h / 2 : v73 === 3 ? -h : 0;
        return addText(e, c, textAt(o, x, y, (num(e, 50) * Math.PI) / 180, h, up, plainText(get(e, 1, '')), h72 === 1 || h72 === 4 ? 'center' : h72 === 2 ? 'right' : 'left'));
      }
      case 'MTEXT': {
        const h = num(e, 40, 1), a = Math.min(9, Math.max(1, num(e, 71, 1)));
        const content = mtextPlain(e.codes.filter(([code]) => code === 3 || code === 1).map(([, v]) => v).join(''));
        const lines = content.split('\n').length, gap = (5 / 3) * h * num(e, 44, 1), row = Math.floor((a - 1) / 3), col = (a - 1) % 3;
        const blockH = (lines - 1) * gap + h, up = [0, blockH / 2, blockH][row] - h;
        const dir = get(e, 11) != null ? Math.atan2(num(e, 21), num(e, 11)) : num(e, 50);
        // The direction vector is in world space, the rest in the OCS.
        return addText(e, get(e, 11) != null ? wcs : c, textAt(get(e, 11) != null ? ctx.m : o, num(e, 10), num(e, 20), dir, h, up, content, ['left', 'center', 'right'][col]));
      }
      case 'INSERT': case 'DIMENSION': return insert(e, ctx);
      case 'POINT': case 'ATTDEF': case 'VIEWPORT': case 'SEQEND': case 'VERTEX': return;
      case 'IMAGE': case 'WIPEOUT': return skip('pictures');
      case 'REGION': case '3DSOLID': case 'BODY': case 'SURFACE': return skip('solids and regions');
      case 'XLINE': case 'RAY': return skip('construction lines');
      default: return skip(`${t} entities`);
    }
  };

  // Point type at x, y (in m's space), turned by angle, h high (capitals);
  // up moves its baseline along the type's up direction.
  function textAt(m, x, y, angle, h, up, content, align) {
    const ux = [Math.cos(angle), Math.sin(angle)], uy = [-Math.sin(angle), Math.cos(angle)];
    return { content, align, h, at: at(m, x + uy[0] * up, y + uy[1] * up), wx: vec(m, ...ux), wy: vec(m, ...uy) };
  }

  function hatch(e, c, pen) {
    const cs = e.codes;
    let i = cs.findIndex(([code]) => code === 91);
    if (i < 0) return;
    const loops = parseInt(cs[i][1], 10) || 0;
    i++;
    const take = (code) => { while (i < cs.length && cs[i][0] !== code) i++; return i < cs.length ? parseFloat(cs[i++][1]) || 0 : 0; };
    const peek = () => cs[i]?.[0];
    for (let l = 0; l < loops && i < cs.length; l++) {
      const flags = take(92);
      if (flags & 2) {
        const bulges = take(72), n = (take(73), take(93)), pts = [];
        for (let k = 0; k < n; k++) {
          const x = take(10), y = take(20);
          pts.push({ x, y, b: bulges && peek() === 42 ? take(42) : 0 });
        }
        polyline(pen, pts, true);
      } else {
        const n = take(93);
        let started = false;
        for (let k = 0; k < n; k++) {
          const kind = take(72);
          if (kind === 1) {
            const a = [take(10), take(20)], b = [take(11), take(21)];
            if (!started) pen.move(...a); else pen.to(...a);
            pen.line(...b);
          } else if (kind === 2 || kind === 3) {
            const C = [take(10), take(20)];
            let U, V;
            if (kind === 2) { const r = take(40); U = [r, 0]; V = [0, r]; } else { U = [take(11), take(21)]; const k2 = take(40); V = [-U[1] * k2, U[0] * k2]; }
            let s = (take(50) * Math.PI) / 180, t = (take(51) * Math.PI) / 180;
            const ccw = take(73);
            if (!ccw) { s = -s; t = -t; }
            if (ccw) { while (t <= s) t += 2 * Math.PI; } else { while (t >= s) t -= 2 * Math.PI; }
            ellipseArc(pen, C, U, V, s, t, started);
          } else if (kind === 4) {
            const p = take(94), rational = take(73);
            take(74);
            const nk = take(95), nc = take(96), knots = [], ctrl = [], w = [];
            for (let q = 0; q < nk; q++) knots.push(take(40));
            for (let q = 0; q < nc; q++) { ctrl.push([take(10), take(20)]); if (rational) w.push(take(42)); }
            const fit = [];
            if (peek() === 97) { const nf = take(97); for (let q = 0; q < nf; q++) fit.push([take(11), take(21)]); }
            const sub = new Pen();
            if (splinePath(sub, { p, knots, ctrl, w: rational ? w : null, fit, closed: false }) !== 'exact') sampled = true;
            for (const s of sub.done()) {
              const [f0, ...rest] = s.nodes;
              if (!started) pen.move(f0.x, f0.y); else pen.to(f0.x, f0.y);
              pen.last.ox = f0.ox; pen.last.oy = f0.oy;
              for (const nd of rest) pen.cur.nodes.push({ ...nd });
            }
          } else break;
          started = true;
        }
        pen.close();
      }
      // The boundary's source objects.
      if (peek() === 97) { const ns = take(97); for (let q = 0; q < ns && peek() === 330; q++) i++; }
    }
    const solid = num(e, 70) === 1;
    if (!solid) warnings.add('patterned hatches, filled see-through instead');
    add(e, c, pen.done(), { fill: true, rule: 'evenodd', opacity: solid ? 0 : 0.3, name: 'Hatch' });
  }

  let groupCount = 0;
  function insert(e, ctx) {
    const name = get(e, 2, ''), block = dxf.blocks.get(name);
    if (!block) { if (e.type === 'INSERT') warnings.add(`blocks that aren't in the file: ${name}`); return; }
    if (ctx.stack.includes(name) || ctx.depth > 24) return;
    const base = pt(block, 10, 20), layer = effLayer(e, ctx), color = colorOf(e, ctx);
    const key = `g${++groupCount}`;
    groups.set(key, e.type === 'DIMENSION' ? 'Dimension' : name.startsWith('*') ? 'Block' : name);
    const kids = { layer, color, docLayer: ctx.docLayer || layer, groups: [...ctx.groups, key], depth: ctx.depth + 1, stack: [...ctx.stack, name] };
    if (e.type === 'DIMENSION') {
      for (const b of block.entities) draw(b, { ...kids, m: ctx.m });
      return;
    }
    const sx = num(e, 41, 1), sy = num(e, 42, 1), rot = (num(e, 50) * Math.PI) / 180;
    const cols = Math.max(1, Math.min(1000, num(e, 70, 1))), rows = Math.max(1, Math.min(1000, num(e, 71, 1)));
    const cs = num(e, 44), rs = num(e, 45);
    const o = mul(ctx.m, ocs(e));
    for (let r = 0; r < rows; r++) {
      for (let q = 0; q < cols; q++) {
        const m = [o, move(...pt(e, 10, 20)), turn(rot), move(q * cs, r * rs), scale(sx, sy), move(-base[0], -base[1])].reduce(mul);
        for (const b of block.entities) draw(b, { ...kids, m });
      }
    }
    for (const a of e.subs) if (a.type === 'ATTRIB') draw(a, { ...ctx, groups: kids.groups, docLayer: kids.docLayer });
  }

  let ents = dxf.entities.filter((e) => num(e, 67) !== 1);
  if (!ents.length) ents = dxf.entities;
  const top = { m: I, layer: null, color: null, docLayer: null, groups: [], depth: 0, stack: [] };
  for (const e of ents) { draw(e, top); if (stopped) break; }
  for (const [what, n] of skipped) warnings.add(`${what} (${n}), left out`);
  if (sampled) warnings.add('splines that are rational or of a high degree, drawn through points along them');

  // ---------- into points, y down ----------
  const world = (m, x, y) => at(m, x, y);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; };
  for (const r of out) {
    if (r.item.text) {
      const t = r.item.text, len = Math.max(...t.content.split('\n').map((s) => s.length)) * 0.6 * t.h, lines = t.content.split('\n').length;
      const { at: a, wx, wy } = t;
      for (const [p, q] of [[0, 0], [len, 0], [0, t.h], [len, t.h], [0, -(lines - 1) * 1.67 * t.h]]) grow(a[0] + wx[0] * p + wy[0] * q, a[1] + wx[1] * p + wy[1] * q);
      continue;
    }
    for (const s of r.item.subs) {
      for (const n of s.nodes) {
        const [x, y] = world(r.m, n.x, n.y);
        grow(x, y);
        n.x = x; n.y = y;
        [n.ix, n.iy] = world(r.m, n.ix, n.iy);
        [n.ox, n.oy] = world(r.m, n.ox, n.oy);
      }
      // A curve's handles reach past its points only a little: take them in
      // at half their reach.
      for (const n of s.nodes) { grow((n.x + n.ix) / 2, (n.y + n.iy) / 2); grow((n.x + n.ox) / 2, (n.y + n.oy) / 2); }
    }
  }
  if (!out.length || !Number.isFinite(minX)) throw new Error(`${name} has no drawing in it that can be shown.`);
  let k = pointsPerUnit(dxf.header);
  const w0 = (maxX - minX) * k, h0 = (maxY - minY) * k;
  if (Math.max(w0, h0) > MAX_SIZE) {
    const f = MAX_SIZE / Math.max(w0, h0);
    k *= f;
    warnings.add(`its size: it was scaled to ${+(f * 100).toPrecision(3)}% to fit the largest artboard`);
  }
  const X = (x) => (x - minX) * k, Y = (y) => (maxY - y) * k;
  const byLayer = new Map();
  const order = [...dxf.layers.keys()];
  for (const r of out) {
    const it = r.item;
    if (it.text) {
      const t = it.text, { wx, wy, at: a } = t;
      const lx = Math.hypot(...wx) || 1, ly = Math.hypot(...wy) || 1;
      it.text = { content: t.content, align: t.align, size: (t.h * ly * k) / 0.716, m: [wx[0] / lx, -wx[1] / lx, -wy[0] / ly, wy[1] / ly, X(a[0]), Y(a[1])] };
      it.nodes = []; it.closed = true;
    } else {
      const subs = it.subs.map((s) => ({ closed: s.closed, nodes: s.nodes.map((n) => ({ x: X(n.x), y: Y(n.y), ix: X(n.ix), iy: Y(n.iy), ox: X(n.ox), oy: Y(n.oy) })) }));
      delete it.subs;
      it.nodes = subs.flatMap((s) => s.nodes);
      it.closed = subs[0].closed;
      if (subs.length > 1) it.subs = subs.map((s) => ({ n: s.nodes.length, closed: s.closed }));
      if (subs.length > 1 && it.name === 'Hatch' && !it.rule) it.rule = 'evenodd';
    }
    if (!byLayer.has(r.layer)) byLayer.set(r.layer, []);
    byLayer.get(r.layer).push(it);
  }
  const names = [...byLayer.keys()].sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9));
  const layers = names.map((n) => ({ name: n, visible: !layerHidden(n), items: byLayer.get(n) }));
  return { width: Math.max(1, (maxX - minX) * k), height: Math.max(1, (maxY - minY) * k), layers, warnings, groups, unitsPerPoint: 1 / k };
}

// ---------- writing ----------

// A cubic flattened to within tol: the points after its start.
function flattenCubic(p0, p1, p2, p3, tol, out, depth = 0) {
  const dx = p3[0] - p0[0], dy = p3[1] - p0[1], L = Math.hypot(dx, dy) || 1e-12;
  const d1 = Math.abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / L, d2 = Math.abs((p2[0] - p0[0]) * dy - (p2[1] - p0[1]) * dx) / L;
  const far = L < 1e-9 ? Math.max(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), Math.hypot(p2[0] - p0[0], p2[1] - p0[1])) : Math.max(d1, d2);
  if (far <= tol || depth > 16) { out.push(p3); return; }
  const m = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const a = m(p0, p1), b = m(p1, p2), c = m(p2, p3), ab = m(a, b), bc = m(b, c), mid = m(ab, bc);
  flattenCubic(p0, a, ab, mid, tol, out, depth + 1);
  flattenCubic(mid, bc, c, p3, tol, out, depth + 1);
}

const straight = (a, b) => a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
const segments = (nodes, closed) => {
  const out = [];
  for (let i = 1; i < nodes.length + (closed ? 1 : 0); i++) out.push([nodes[i - 1], nodes[i % nodes.length]]);
  return out;
};

const LAYER_BAD = /[<>/\\":;?*|=`,]/g;
const fmt = (v) => { const r = Math.round(v * 1e6) / 1e6; return String(Object.is(r, -0) ? 0 : r); };

// layers: [{ name, hidden, items: [{ subpaths: [{ nodes, closed }], stroke, fill }] }]
// (document points, y down); board: { x, y, width, height }; units: an
// $INSUNITS code (1 inches, 4 millimetres, 0 points as unitless); curves:
// 'spline' or 'polyline'; tolerance: points.
export function writeDxf(layers, { board, units = 4, curves = 'spline', tolerance = 0.1, hatch = true }) {
  const k = units === 1 ? 72 : units === 4 ? 72 / 25.4 : units === 5 ? 720 / 25.4 : units === 6 ? 72000 / 25.4 : 1;
  const P = (x, y) => [(x - board.x) / k, (board.y + board.height - y) / k];
  let handle = 0x20;
  const h = () => (handle++).toString(16).toUpperCase();
  const lines = [];
  const put = (...pairs) => { for (let i = 0; i < pairs.length; i += 2) lines.push(String(pairs[i]), typeof pairs[i + 1] === 'number' ? fmt(pairs[i + 1]) : String(pairs[i + 1])); };
  const MS = '1F';     // *Model_Space's block record
  let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  const grow = ([x, y]) => { min = [Math.min(min[0], x), Math.min(min[1], y)]; max = [Math.max(max[0], x), Math.max(max[1], y)]; };

  // Layer names, cleaned and unique.
  const used = new Set(['0']), names = layers.map((l) => {
    let n = (String(l.name || 'Layer').replace(LAYER_BAD, '_').trim() || 'Layer').slice(0, 255), base = n, i = 2;
    while (used.has(n.toUpperCase())) n = `${base} ${i++}`;
    used.add(n.toUpperCase());
    return n;
  });

  const ents = [];
  const ent = (type, layer, color, sub) => {
    const aci = nearestAci(color);
    const out = [0, type, 5, h(), 330, MS, 100, 'AcDbEntity', 8, layer, 62, aci];
    if (color !== '#000000') out.push(420, parseInt(color.slice(1), 16));
    out.push(100, sub);
    return out;
  };
  const flat = (nodes, closed) => {
    const pts = [[nodes[0].x, nodes[0].y]];
    for (const [a, b] of segments(nodes, closed)) {
      if (straight(a, b)) pts.push([b.x, b.y]);
      else flattenCubic([a.x, a.y], [a.ox, a.oy], [b.ix, b.iy], [b.x, b.y], tolerance, pts);
    }
    if (closed && pts.length > 1) pts.pop();
    return pts;
  };
  const lwpoly = (pts, closed, layer, color) => {
    const e = ent('LWPOLYLINE', layer, color, 'AcDbPolyline');
    e.push(90, pts.length, 70, closed ? 1 : 0, 43, 0);
    for (const p of pts) { const q = P(...p); grow(q); e.push(10, q[0], 20, q[1]); }
    ents.push(e);
  };
  layers.forEach((l, li) => {
    for (const it of l.items) {
      if (hatch && it.fill) {
        const loops = it.subpaths.filter((s) => s.nodes.length > 2 || (s.nodes.length > 1 && !segments(s.nodes, true).every(([a, b]) => straight(a, b))))
          .map((s) => flat(s.nodes, true)).filter((p) => p.length > 2);
        if (loops.length) {
          const e = ent('HATCH', names[li], it.fill, 'AcDbHatch');
          e.push(10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, loops.length);
          for (const pts of loops) {
            e.push(92, 2, 72, 0, 73, 1, 93, pts.length);
            for (const p of pts) { const q = P(...p); grow(q); e.push(10, q[0], 20, q[1]); }
            e.push(97, 0);
          }
          e.push(75, 0, 76, 1, 98, 0);
          ents.push(e);
        }
      }
      for (const s of it.subpaths) {
        const { nodes, closed } = s;
        if (nodes.length < 2) continue;
        const color = it.stroke || it.fill;
        if (!color) continue;
        const segs = segments(nodes, closed);
        if (segs.every(([a, b]) => straight(a, b))) lwpoly(nodes.map((n) => [n.x, n.y]), closed, names[li], color);
        else if (curves === 'polyline') lwpoly(flat(nodes, closed), closed, names[li], color);
        else {
          const ctrl = [[nodes[0].x, nodes[0].y]];
          for (const [a, b] of segs) ctrl.push([a.ox, a.oy], [b.ix, b.iy], [b.x, b.y]);
          const n = segs.length, knots = [0, 0, 0, 0];
          for (let i = 1; i < n; i++) knots.push(i, i, i);
          knots.push(n, n, n, n);
          const e = ent('SPLINE', names[li], color, 'AcDbSpline');
          e.push(210, 0, 220, 0, 230, 1, 70, 8, 71, 3, 72, knots.length, 73, ctrl.length, 74, 0, 42, 1e-10, 43, 1e-10);
          for (const v of knots) e.push(40, v);
          for (const p of ctrl) { const q = P(...p); grow(q); e.push(10, q[0], 20, q[1], 30, 0); }
          ents.push(e);
        }
      }
    }
  });
  if (!Number.isFinite(min[0])) { min = [0, 0]; max = P(board.x + board.width, board.y); }

  // Tables.
  const tables = [];
  const table = (name, entries, extra = []) => {
    const th = h();
    tables.push([0, 'TABLE', 2, name, 5, th, 330, 0, 100, 'AcDbSymbolTable', 70, entries.length, ...extra]);
    for (const make of entries) tables.push(make(th));
    tables.push([0, 'ENDTAB']);
  };
  const rec = (type, sub, th, name, rest = [], key = 5) => [0, type, key, h(), 330, th, 100, 'AcDbSymbolTableRecord', 100, sub, 2, name, 70, 0, ...rest];
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, vh = Math.max(1, max[1] - min[1]) * 1.1, vw = Math.max(1, max[0] - min[0]) * 1.1;
  table('VPORT', [(th) => rec('VPORT', 'AcDbViewportTableRecord', th, '*ACTIVE', [10, 0, 20, 0, 11, 1, 21, 1, 12, cx, 22, cy, 13, 0, 23, 0, 14, 10, 24, 10, 15, 10, 25, 10,
    16, 0, 26, 0, 36, 1, 17, 0, 27, 0, 37, 0, 40, vh, 41, vw / vh, 42, 50, 43, 0, 44, 0, 50, 0, 51, 0, 71, 0, 72, 100, 73, 1, 74, 3, 75, 0, 76, 0, 77, 0, 78, 0])]);
  const lt = (name, text) => (th) => rec('LTYPE', 'AcDbLinetypeTableRecord', th, name, [3, text, 72, 65, 73, 0, 40, 0]);
  table('LTYPE', [lt('ByBlock', ''), lt('ByLayer', ''), lt('Continuous', 'Solid line')]);
  const layerRec = (name, hidden) => (th) => rec('LAYER', 'AcDbLayerTableRecord', th, name, [62, hidden ? -7 : 7, 6, 'Continuous', 370, -3]);
  table('LAYER', [layerRec('0', false), ...layers.map((l, i) => layerRec(names[i], l.hidden))]);
  table('STYLE', [(th) => rec('STYLE', 'AcDbTextStyleTableRecord', th, 'Standard', [40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'arial.ttf', 4, ''])]);
  table('VIEW', []);
  table('UCS', []);
  table('APPID', [(th) => rec('APPID', 'AcDbRegAppTableRecord', th, 'ACAD')]);
  table('DIMSTYLE', [(th) => rec('DIMSTYLE', 'AcDbDimStyleTableRecord', th, 'Standard', [], 105)], [100, 'AcDbDimStyleTable', 71, 0]);
  const brTable = h(), psRecord = h();
  tables.push([0, 'TABLE', 2, 'BLOCK_RECORD', 5, brTable, 330, 0, 100, 'AcDbSymbolTable', 70, 2]);
  tables.push([0, 'BLOCK_RECORD', 5, MS, 330, brTable, 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space']);
  tables.push([0, 'BLOCK_RECORD', 5, psRecord, 330, brTable, 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space']);
  tables.push([0, 'ENDTAB']);
  const blocks = [];
  for (const [rec2, name, paper] of [[MS, '*Model_Space', false], [psRecord, '*Paper_Space', true]]) {
    blocks.push([0, 'BLOCK', 5, h(), 330, rec2, 100, 'AcDbEntity', ...(paper ? [67, 1] : []), 8, '0', 100, 'AcDbBlockBegin', 2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, '']);
    blocks.push([0, 'ENDBLK', 5, h(), 330, rec2, 100, 'AcDbEntity', ...(paper ? [67, 1] : []), 8, '0', 100, 'AcDbBlockEnd']);
  }
  const root = h(), groupDict = h();
  const objects = [[0, 'DICTIONARY', 5, root, 330, 0, 100, 'AcDbDictionary', 281, 1, 3, 'ACAD_GROUP', 350, groupDict],
    [0, 'DICTIONARY', 5, groupDict, 330, root, 100, 'AcDbDictionary', 281, 1]];

  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$DWGCODEPAGE', 3, 'ANSI_1252', 9, '$INSUNITS', 70, units,
    9, '$MEASUREMENT', 70, units === 1 ? 0 : 1, 9, '$EXTMIN', 10, min[0], 20, min[1], 30, 0, 9, '$EXTMAX', 10, max[0], 20, max[1], 30, 0,
    9, '$HANDSEED', 5, (handle + 1).toString(16).toUpperCase(), 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'CLASSES', 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES'); for (const t of tables) put(...t); put(0, 'ENDSEC');
  put(0, 'SECTION', 2, 'BLOCKS'); for (const b of blocks) put(...b); put(0, 'ENDSEC');
  put(0, 'SECTION', 2, 'ENTITIES'); for (const e of ents) put(...e); put(0, 'ENDSEC');
  put(0, 'SECTION', 2, 'OBJECTS'); for (const o of objects) put(...o); put(0, 'ENDSEC');
  put(0, 'EOF');
  // ANSI_1252, as the header says; anything outside it becomes \U+XXXX.
  const text = `${lines.join('\r\n')}\r\n`.replace(/[^\x00-\xff]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}`);
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}
