// Windows metafiles (EMF, and WMF with or without its placeable header), read
// and EMF written, with no DOM (test/emf.mjs runs it in Node).
//
// A metafile is a list of GDI calls. Reading plays them on a model of a GDI
// device context (Painter): the mapping (map mode, window and viewport
// extents and origins, the world transform), the pen, brush and font
// selected, the fill mode, the current position, the path bracket and the
// clip, saved and restored as a stack. Every point goes straight through the
// whole mapping into points, y down from the artboard's top-left, so curves
// stay exact (the mapping is affine).
//
// readMetafile(bytes) gives { width, height, layers: [{ name, visible, items }],
// warnings, groups, kind }: items are plain objects in points, as the DXF
// reader gives: { name, nodes, closed, subs?, rule?, fill, stroke,
// strokeWidth, cap, join, dash?, groups?, clip?, opacity?, text?, picture? }
// (text: { content, family, style, size, align, m }, set afresh by the app;
// picture: { width, height, rgba } or { mime, bytes } with m, the unit square
// onto the canvas). A clip makes a group whose last member is the clipping
// path (clip: true); groups maps a group key to its name.
// The artboard is the EMF header's frame (0.01 mm), the placeable WMF's box,
// or else what is drawn. EMF+ records (in GDI comments) are skipped: the EMF
// records beside them draw the same.
//
// writeEmf(items, { board }) gives an EMF of one board: 1 logical unit is
// 1/100 pt (MM_ANISOTROPIC, a 96 dpi reference device), each path a path
// bracket of POLYLINETO/POLYBEZIERTO filled and stroked with a brush and a
// geometric pen of its own, clips as SELECTCLIPPATH between SAVEDC and
// RESTOREDC, pictures as 32-bit STRETCHDIBITS under a world transform.

const PT_PER_MM = 72 / 25.4;

// ---------- bytes ----------

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const colorref = (v) => `#${[v & 255, (v >>> 8) & 255, (v >>> 16) & 255].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

export const isEmf = (b) => b.length >= 88 && view(b).getUint32(0, true) === 1 && view(b).getUint32(40, true) === 0x464D4520;
export const isPlaceableWmf = (b) => b.length >= 22 && view(b).getUint32(0, true) === 0x9AC6CDD7;
export const isWmf = (b) => {
  if (isPlaceableWmf(b)) return true;
  if (b.length < 18) return false;
  const d = view(b), t = d.getUint16(0, true), v = d.getUint16(4, true);
  return (t === 1 || t === 2) && d.getUint16(2, true) === 9 && (v === 0x300 || v === 0x100);
};

// ---------- matrices: [a, b, c, d, e, f], x' = ax + cy + e, y' = bx + dy + f ----------

const ID = [1, 0, 0, 1, 0, 0];
const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
const apply = (M, x, y) => ({ x: M[0] * x + M[2] * y + M[4], y: M[1] * x + M[3] * y + M[5] });
const scaleOf = (M) => Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));

// ---------- shapes in points ----------

const node = (p) => ({ x: p.x, y: p.y, ix: p.x, iy: p.y, ox: p.x, oy: p.y });

class Shape {
  constructor() { this.subs = []; this.cur = null; this.start = null; }
  move(p) { this.cur = { nodes: [node(p)], closed: false }; this.subs.push(this.cur); this.start = p; }
  ensure(p) { if (!this.cur) this.move(p); }
  line(p) { this.cur.nodes.push(node(p)); }
  curve(c1, c2, p) {
    const last = this.cur.nodes[this.cur.nodes.length - 1];
    last.ox = c1.x; last.oy = c1.y;
    this.cur.nodes.push({ x: p.x, y: p.y, ix: c2.x, iy: c2.y, ox: p.x, oy: p.y });
  }
  close() {
    const s = this.cur;
    if (!s) return;
    const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
    if (s.nodes.length > 1 && Math.abs(a.x - z.x) < 1e-9 && Math.abs(a.y - z.y) < 1e-9) { a.ix = z.ix; a.iy = z.iy; s.nodes.pop(); }
    s.closed = true;
    this.cur = null;
  }
  add(other) { for (const s of other.subs) this.subs.push(s); this.cur = null; }
  get empty() { return !this.subs.some((s) => s.nodes.length > 1); }
  // Flat nodes plus subs, as the document keeps a compound path.
  flat(minNodes = 2) {
    const subs = this.subs.filter((s) => s.nodes.length >= minNodes);
    if (!subs.length) return null;
    const out = { nodes: subs.flatMap((s) => s.nodes), closed: subs[0].closed };
    if (subs.length > 1) out.subs = subs.map((s) => ({ n: s.nodes.length, closed: s.closed }));
    return out;
  }
}

// An elliptical arc in logical space (angles counterclockwise on screen from
// the x axis, a y-down space), as Béziers through M.
function arcTo(shape, M, cx, cy, rx, ry, a0, sweep, join) {
  const P = (a) => [cx + rx * Math.cos(a), cy - ry * Math.sin(a)];
  const D = (a) => [-rx * Math.sin(a), -ry * Math.cos(a)];
  const start = apply(M, ...P(a0));
  if (join === 'move') shape.move(start); else { shape.ensure(start); shape.line(start); }
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n, k = (4 / 3) * Math.tan(d / 4);
  for (let i = 0; i < n; i++) {
    const t0 = a0 + i * d, t1 = t0 + d, p0 = P(t0), p1 = P(t1), d0 = D(t0), d1 = D(t1);
    shape.curve(apply(M, p0[0] + k * d0[0], p0[1] + k * d0[1]), apply(M, p1[0] - k * d1[0], p1[1] - k * d1[1]), apply(M, ...p1));
  }
}

// ---------- the device context ----------

const STOCK = {
  0: { kind: 'brush', color: '#ffffff' }, 1: { kind: 'brush', color: '#c0c0c0' }, 2: { kind: 'brush', color: '#808080' },
  3: { kind: 'brush', color: '#404040' }, 4: { kind: 'brush', color: '#000000' }, 5: { kind: 'brush', color: null },
  6: { kind: 'pen', color: '#ffffff', width: 0 }, 7: { kind: 'pen', color: '#000000', width: 0 }, 8: { kind: 'pen', color: null, width: 0 },
  18: { kind: 'brush', color: '#ffffff' }, 19: { kind: 'pen', color: '#000000', width: 0 },
};
for (const i of [10, 11, 12, 13, 14, 16, 17]) STOCK[i] = { kind: 'font', height: 0, weight: 400, italic: false, face: 'Arial', escapement: 0 };

// Logical units of the fixed map modes, in millimetres (y up).
const FIXED = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 };

class Painter {
  // devToPt: device units to points. pxPerMm: the reference device's pixels
  // per millimetre, for the fixed map modes. wmf: { box } maps the window
  // onto a placeable WMF's box.
  constructor({ devToPt, pxPerMm = [96 / 25.4, 96 / 25.4], wmf = null, board = null }) {
    this.devToPt = devToPt; this.pxPerMm = pxPerMm; this.wmf = wmf; this.board = board;
    this.s = {
      mapMode: 1, winOrg: [0, 0], winExt: null, vpOrg: [0, 0], vpExt: null, world: ID,
      pen: { kind: 'pen', color: '#000000', width: 0, style: 0, cap: 'round', join: 'round' },
      brush: { kind: 'brush', color: '#ffffff' }, font: STOCK[13], textColor: '#000000', textAlign: 0,
      rule: 'evenodd', pos: [0, 0], ccw: true, clip: [],
    };
    this.stack = []; this.objects = new Map(); this.items = []; this.path = null; this.building = false; this.loose = null;
    this.warnings = new Set(); this.skipped = new Map(); this.clipId = 0;
  }

  skip(what) { this.skipped.set(what, (this.skipped.get(what) || 0) + 1); }

  // Logical units to points: world, then page to device, then device to points.
  get M() {
    if (this._M) return this._M;
    const s = this.s;
    let P;
    if (this.wmf) {
      const box = this.wmf.box;
      if (s.winExt && box && s.winExt[0] && s.winExt[1]) {
        const sx = (box[2] - box[0]) / s.winExt[0], sy = (box[3] - box[1]) / s.winExt[1];
        P = [sx, 0, 0, sy, box[0] - s.winOrg[0] * sx, box[1] - s.winOrg[1] * sy];
      } else P = [1, 0, 0, 1, -s.winOrg[0], -s.winOrg[1]];
    } else {
      let sx = 1, sy = 1;
      if (FIXED[s.mapMode]) { sx = FIXED[s.mapMode] * this.pxPerMm[0]; sy = -FIXED[s.mapMode] * this.pxPerMm[1]; }
      else if ((s.mapMode === 7 || s.mapMode === 8) && s.winExt && s.vpExt && s.winExt[0] && s.winExt[1]) {
        sx = s.vpExt[0] / s.winExt[0]; sy = s.vpExt[1] / s.winExt[1];
        if (s.mapMode === 7) { const m = Math.min(Math.abs(sx), Math.abs(sy)); sx = Math.sign(sx) * m; sy = Math.sign(sy) * m; }
      }
      P = [sx, 0, 0, sy, s.vpOrg[0] - s.winOrg[0] * sx, s.vpOrg[1] - s.winOrg[1] * sy];
    }
    this._M = mul(this.devToPt, mul(P, s.world));
    return this._M;
  }
  T(x, y) { return apply(this.M, x, y); }

  save() { this.stack.push({ ...this.s }); }
  restore(n) {
    const i = n < 0 ? this.stack.length + n : n - 1;
    if (i < 0 || i >= this.stack.length) return;
    this.s = this.stack[i]; this.stack.length = i; this._M = null;
  }
  set(key, v) { this.s = { ...this.s, [key]: v }; this._M = null; }

  create(handle, obj) { this.objects.set(handle, obj); }
  select(handle) {
    const obj = handle & 0x80000000 ? STOCK[handle & 0x7fffffff] : this.objects.get(handle);
    if (!obj) return;
    if (obj.kind === 'pen') this.set('pen', obj);
    else if (obj.kind === 'brush') this.set('brush', obj);
    else if (obj.kind === 'font') this.set('font', obj);
  }
  remove(handle) { this.objects.delete(handle); }

  penWidth() {
    const p = this.s.pen;
    return p.width > 0 ? p.width * scaleOf(this.M) : scaleOf(this.devToPt);
  }

  // A finished shape: into the path bracket, or drawn with the pen and brush.
  emit(shape, fill, stroke) {
    if (this.building) { this.path.add(shape); return; }
    this.paint(shape, fill, stroke);
  }
  paint(shape, fill, stroke, name = 'Path') {
    const s = this.s, pen = s.pen;
    const f = fill && s.brush.color ? s.brush.color : 'none';
    const st = stroke && pen.color && pen.style !== 5 ? pen.color : 'none';
    if (f === 'none' && st === 'none') return;
    const geo = shape.flat(f !== 'none' && st === 'none' ? 3 : 2);
    if (!geo) return;
    const item = { name, ...geo, fill: f, stroke: st, strokeWidth: st === 'none' ? 1 : Math.max(0.01, this.penWidth()), cap: pen.cap || 'round', join: pen.join || 'round', clips: s.clip };
    // A user style's dashes are logical units (device pixels for a cosmetic
    // pen); a named style's are in pen widths.
    if (st !== 'none' && pen.dash) item.dash = pen.dash.map((d) => d * (pen.user ? (pen.width > 0 ? scaleOf(this.M) : scaleOf(this.devToPt)) : item.strokeWidth));
    if (f !== 'none' && geo.subs) item.rule = s.rule;
    if (s.brush.hatch && f !== 'none') this.warnings.add('hatched and pattern brushes, which come in as plain colour');
    this.items.push(item);
  }

  flushLoose() { if (this.loose) { const l = this.loose; this.loose = null; this.paint(l, false, true); } }
  target() {
    if (this.building) return this.path;
    if (!this.loose) this.loose = new Shape();
    return this.loose;
  }

  moveTo(x, y) {
    this.set('pos', [x, y]);
    if (this.building) this.path.cur = null;
    else if (this.loose) this.loose.cur = null;
  }
  lineTo(pts) {
    const sh = this.target(), [x0, y0] = this.s.pos;
    sh.ensure(this.T(x0, y0));
    for (const [x, y] of pts) sh.line(this.T(x, y));
    if (pts.length) this.set('pos', pts[pts.length - 1]);
  }
  bezierTo(pts) {
    const sh = this.target(), [x0, y0] = this.s.pos;
    sh.ensure(this.T(x0, y0));
    for (let i = 0; i + 2 < pts.length; i += 3) sh.curve(this.T(...pts[i]), this.T(...pts[i + 1]), this.T(...pts[i + 2]));
    if (pts.length >= 3) this.set('pos', pts[pts.length - (pts.length % 3) - 1]);
  }
  closeFigure() { if (this.building) this.path.close(); }

  poly(lists, closed, fill) {
    const sh = new Shape();
    for (const pts of lists) {
      if (!pts.length) continue;
      sh.move(this.T(...pts[0]));
      for (let i = 1; i < pts.length; i++) sh.line(this.T(...pts[i]));
      if (closed) sh.close();
    }
    this.emit(sh, fill, true);
  }
  polyBezier(pts) {
    if (pts.length < 4) return;
    const sh = new Shape();
    sh.move(this.T(...pts[0]));
    for (let i = 1; i + 2 < pts.length; i += 3) sh.curve(this.T(...pts[i]), this.T(...pts[i + 1]), this.T(...pts[i + 2]));
    this.emit(sh, false, true);
  }
  polyDraw(pts, types) {
    const sh = this.target();
    for (let i = 0; i < pts.length; i++) {
      const t = types[i] & ~1;
      if (t === 6) { sh.move(this.T(...pts[i])); this.set('pos', pts[i]); }
      else if (t === 4 && i + 2 < pts.length) { this.bezierTo(pts.slice(i, i + 3)); i += 2; }
      else this.lineTo([pts[i]]);
      if (types[i] & 1 && this.building) sh.close();
    }
  }
  rect(l, t, r, b, fill = true) {
    this.poly([[[l, t], [r, t], [r, b], [l, b]]], true, fill);
  }
  ellipse(l, t, r, b) {
    const sh = new Shape();
    arcTo(sh, this.M, (l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2, 0, 2 * Math.PI, 'move');
    sh.close();
    this.emit(sh, true, true);
  }
  roundRect(l, t, r, b, w, h) {
    [l, r] = [Math.min(l, r), Math.max(l, r)]; [t, b] = [Math.min(t, b), Math.max(t, b)];
    const rx = Math.min(Math.abs(w) / 2, (r - l) / 2), ry = Math.min(Math.abs(h) / 2, (b - t) / 2);
    if (!rx || !ry) return this.rect(l, t, r, b);
    const sh = new Shape(), M = this.M, H = Math.PI / 2;
    arcTo(sh, M, r - rx, t + ry, rx, ry, 0, H, 'move');
    arcTo(sh, M, l + rx, t + ry, rx, ry, H, H, 'line');
    arcTo(sh, M, l + rx, b - ry, rx, ry, 2 * H, H, 'line');
    arcTo(sh, M, r - rx, b - ry, rx, ry, 3 * H, H, 'line');
    sh.close();
    this.emit(sh, true, true);
  }
  // kind: 'arc', 'chord', 'pie' or 'arcto'.
  arc(kind, l, t, r, b, xs, ys, xe, ye) {
    const cx = (l + r) / 2, cy = (t + b) / 2, rx = Math.abs(r - l) / 2 || 1e-9, ry = Math.abs(b - t) / 2 || 1e-9;
    const ang = (x, y) => Math.atan2(-(y - cy) / ry, (x - cx) / rx);
    const a0 = ang(xs, ys), a1 = ang(xe, ye);
    let sweep = a1 - a0;
    if (this.s.ccw) { while (sweep <= 1e-12) sweep += 2 * Math.PI; } else { while (sweep >= -1e-12) sweep -= 2 * Math.PI; }
    if (kind === 'arcto') {
      const sh = this.target(), [x0, y0] = this.s.pos;
      sh.ensure(this.T(x0, y0));
      arcTo(sh, this.M, cx, cy, rx, ry, a0, sweep, 'line');
      this.set('pos', [cx + rx * Math.cos(a1), cy - ry * Math.sin(a1)]);
      return;
    }
    const sh = new Shape();
    if (kind === 'pie') { sh.move(this.T(cx, cy)); arcTo(sh, this.M, cx, cy, rx, ry, a0, sweep, 'line'); } else arcTo(sh, this.M, cx, cy, rx, ry, a0, sweep, 'move');
    if (kind !== 'arc') sh.close();
    this.emit(sh, kind !== 'arc', true);
  }
  angleArc(x, y, radius, start, sweep) {
    const sh = this.target(), [x0, y0] = this.s.pos;
    sh.ensure(this.T(x0, y0));
    const a0 = (start * Math.PI) / 180, sw = (sweep * Math.PI) / 180;
    arcTo(sh, this.M, x, y, radius, radius, a0, sw, 'line');
    this.set('pos', [x + radius * Math.cos(a0 + sw), y - radius * Math.sin(a0 + sw)]);
  }

  beginPath() { this.path = new Shape(); this.building = true; }
  endPath() { this.building = false; }
  abortPath() { this.path = null; this.building = false; }
  drawPath(fill, stroke) {
    if (!this.path) return;
    this.building = false;
    const p = this.path;
    this.path = null;
    this.paint(p, fill, stroke);
  }

  // A clip shape in points: { id, ...flat }.
  clipWith(shape, mode) {
    const geo = shape.flat(3);
    if (mode === 5) { this.set('clip', geo ? [{ id: ++this.clipId, ...geo }] : []); return; }
    if (mode !== 1) { this.warnings.add('clipping other than intersecting, taken as replacing the clip'); this.set('clip', geo ? [{ id: ++this.clipId, ...geo }] : []); return; }
    if (!geo || this.covers(geo)) return;
    this.set('clip', [...this.s.clip, { id: ++this.clipId, ...geo }]);
  }
  // A clip rectangle that holds the whole artboard clips nothing.
  covers(geo) {
    const b = this.board;
    if (!b || geo.subs || geo.nodes.length !== 4) return false;
    const xs = geo.nodes.map((n) => n.x), ys = geo.nodes.map((n) => n.y);
    const axis = geo.nodes.every((n, i) => { const m = geo.nodes[(i + 1) % 4]; return Math.abs(n.x - m.x) < 1e-6 || Math.abs(n.y - m.y) < 1e-6; });
    return axis && Math.min(...xs) <= 0.01 && Math.min(...ys) <= 0.01 && Math.max(...xs) >= b.width - 0.01 && Math.max(...ys) >= b.height - 0.01;
  }
  clipRect(l, t, r, b) {
    const sh = new Shape();
    sh.move(this.T(l, t)); sh.line(this.T(r, t)); sh.line(this.T(r, b)); sh.line(this.T(l, b)); sh.close();
    this.clipWith(sh, 1);
  }
  selectClipPath(mode) {
    if (!this.path) return;
    const p = this.path;
    this.path = null; this.building = false;
    this.clipWith(p, mode);
  }
  // Region rectangles in device units.
  regionShape(rects) {
    const sh = new Shape();
    for (const [l, t, r, b] of rects) {
      const P = (x, y) => apply(this.devToPt, x, y);
      sh.move(P(l, t)); sh.line(P(r, t)); sh.line(P(r, b)); sh.line(P(l, b)); sh.close();
    }
    return sh;
  }

  text(x, y, content, opts = {}) {
    content = content.replace(/\0+$/, '').replace(/[\0-\x08\x0b-\x1f]/g, '');
    if (!content.trim()) return;
    const s = this.s, f = s.font, M = this.M;
    if (opts.updateCp || s.textAlign & 1) [x, y] = s.pos;
    const esc = ((f.escapement || 0) / 10) * (Math.PI / 180);
    const at = apply(M, x, y);
    const dirL = [Math.cos(esc), -Math.sin(esc)];
    let vx = M[0] * dirL[0] + M[2] * dirL[1], vy = M[1] * dirL[0] + M[3] * dirL[1];
    const len = Math.hypot(vx, vy) || 1;
    vx /= len; vy /= len;
    const yLen = Math.hypot(M[2], M[3]) || scaleOf(M);
    let size = f.height ? Math.abs(f.height) * yLen : 12;
    if (f.height > 0) size /= 1.149;             // a cell height: Arial's ascent and descent
    const a = s.textAlign;
    const v = (a & 24) === 24 ? 0 : (a & 8) ? -0.212 * size : 0.905 * size;
    const align = (a & 6) === 6 ? 'center' : (a & 6) === 2 ? 'right' : 'left';
    const bold = f.weight >= 600;
    const style = bold && f.italic ? 'Bold Italic' : bold ? 'Bold' : f.italic ? 'Italic' : 'Regular';
    const m = [vx, vy, -vy, vx, at.x - vy * v, at.y + vx * v];
    this.items.push({
      name: content.slice(0, 40), nodes: [], closed: false, fill: s.textColor, stroke: 'none', strokeWidth: 1, clips: s.clip,
      text: { content, family: f.face || 'Arial', style, size: Math.max(0.1, size), align, m },
    });
  }

  // A picture into the logical rectangle x, y, w, h.
  picture(pic, x, y, w, h, opacity) {
    if (!pic) return;
    const p00 = this.T(x, y), p10 = this.T(x + w, y), p01 = this.T(x, y + h), p11 = this.T(x + w, y + h);
    const m = [p10.x - p00.x, p10.y - p00.y, p01.x - p00.x, p01.y - p00.y, p00.x, p00.y];
    const item = { name: 'Picture', nodes: [p00, p10, p11, p01].map(node), closed: true, fill: 'none', stroke: 'none', strokeWidth: 1, picture: pic, m, clips: this.s.clip };
    if (opacity != null && opacity < 1) item.opacity = opacity;
    this.items.push(item);
  }

  // The items with clips made into groups, each closed by its clipping path.
  finish() {
    this.flushLoose();
    const out = [], groups = new Map(), open = [];
    let n = 0;
    const close = () => {
      const g = open.pop();
      out.push({ name: 'Clipping Path', nodes: g.clip.nodes, closed: true, subs: g.clip.subs, fill: 'none', stroke: 'none', strokeWidth: 1, clip: true, groups: [...open.map((o) => o.key), g.key] });
    };
    for (const it of this.items) {
      const chain = it.clips || [];
      let k = 0;
      while (k < open.length && k < chain.length && open[k].clip.id === chain[k].id) k++;
      while (open.length > k) close();
      for (let i = k; i < chain.length; i++) { const key = `c${++n}`; groups.set(key, 'Clip Group'); open.push({ key, clip: chain[i] }); }
      delete it.clips;
      if (open.length) it.groups = open.map((o) => o.key);
      out.push(it);
    }
    while (open.length) close();
    for (const [what, count] of this.skipped) this.warnings.add(`${what}, left out${count > 1 ? ` (${count})` : ''}`);
    return { items: out, groups };
  }
}

// ---------- pictures (DIBs) ----------

// A device-independent bitmap: { width, height, rgba } (top row first),
// { mime, bytes } for one holding a JPEG or PNG, or null.
export function readDib(b, offBmi, cbBmi, offBits, cbBits, crop = null) {
  if (!cbBmi || offBmi + 12 > b.length) return null;
  const d = view(b), hs = d.getUint32(offBmi, true);
  let w, h, bpp, comp = 0, used = 0, masks = null;
  if (hs === 12) { w = d.getUint16(offBmi + 4, true); h = d.getInt16(offBmi + 6, true); bpp = d.getUint16(offBmi + 10, true); }
  else {
    w = d.getInt32(offBmi + 4, true); h = d.getInt32(offBmi + 8, true); bpp = d.getUint16(offBmi + 14, true);
    comp = d.getUint32(offBmi + 16, true); used = d.getUint32(offBmi + 32, true);
    if (comp === 3 || comp === 6) {
      const at = hs >= 52 ? offBmi + 40 : offBmi + hs;
      masks = [d.getUint32(at, true), d.getUint32(at + 4, true), d.getUint32(at + 8, true), comp === 6 || hs >= 56 ? d.getUint32(at + 12, true) : 0];
    }
  }
  if (comp === 4 || comp === 5) return { mime: comp === 4 ? 'image/jpeg' : 'image/png', bytes: b.slice(offBits, offBits + cbBits) };
  if (comp !== 0 && comp !== 3 && comp !== 6) return null;
  const bottomUp = h > 0;
  h = Math.abs(h);
  if (!w || !h || w * h > 1 << 26) return null;
  const palStart = offBmi + hs + (comp === 3 && hs === 40 ? 12 : 0), entry = hs === 12 ? 3 : 4;
  const pal = [];
  if (bpp <= 8) {
    const n = used || 1 << bpp;
    for (let i = 0; i < n && palStart + i * entry + 2 < b.length; i++) { const o = palStart + i * entry; pal.push([b[o + 2], b[o + 1], b[o]]); }
  }
  const stride = Math.ceil((w * bpp) / 32) * 4;
  if (offBits + stride * (h - 1) + Math.ceil((w * bpp) / 8) > b.length) return null;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const field = (v, m) => { if (!m) return 255; let s = 0; while (!((m >>> s) & 1)) s++; const max = m >>> s; return Math.round((((v & m) >>> s) * 255) / max); };
  if (!masks && bpp === 16) masks = [0x7c00, 0x3e0, 0x1f, 0];
  let anyAlpha = false;
  for (let row = 0; row < h; row++) {
    const src = offBits + (bottomUp ? h - 1 - row : row) * stride;
    for (let x = 0; x < w; x++) {
      const o = (row * w + x) * 4;
      let r, g, bl, a = 255;
      if (bpp === 24) { bl = b[src + x * 3]; g = b[src + x * 3 + 1]; r = b[src + x * 3 + 2]; }
      else if (bpp === 32 && !masks) { bl = b[src + x * 4]; g = b[src + x * 4 + 1]; r = b[src + x * 4 + 2]; a = b[src + x * 4 + 3]; if (a) anyAlpha = true; }
      else if (bpp === 32 || bpp === 16) {
        const v = bpp === 32 ? d.getUint32(src + x * 4, true) : d.getUint16(src + x * 2, true);
        r = field(v, masks[0]); g = field(v, masks[1]); bl = field(v, masks[2]); a = masks[3] ? field(v, masks[3]) : 255;
      } else if (bpp <= 8) {
        const bit = x * bpp, byte = b[src + (bit >> 3)], idx = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        [r, g, bl] = pal[idx] || [0, 0, 0];
      } else return null;
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = bl; rgba[o + 3] = a;
    }
  }
  // 32-bit BI_RGB with every alpha byte 0 is opaque.
  if (bpp === 32 && !masks && !anyAlpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  let pic = { width: w, height: h, rgba };
  if (crop) {
    let [sx, sy, sw, sh] = crop;
    if (bottomUp) sy = h - sy - sh;              // source y runs up from the bottom row
    sx = Math.max(0, Math.round(sx)); sy = Math.max(0, Math.round(sy));
    sw = Math.min(w - sx, Math.round(Math.abs(sw))); sh = Math.min(h - sy, Math.round(Math.abs(sh)));
    if (sw > 0 && sh > 0 && (sw !== w || sh !== h)) {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let r = 0; r < sh; r++) out.set(rgba.subarray(((sy + r) * w + sx) * 4, ((sy + r) * w + sx + sw) * 4), r * sw * 4);
      pic = { width: sw, height: sh, rgba: out };
    }
  }
  return pic;
}

const unpremultiply = (pic) => {
  if (!pic?.rgba) return pic;
  const p = pic.rgba;
  for (let i = 0; i < p.length; i += 4) { const a = p[i + 3]; if (a && a < 255) { p[i] = Math.min(255, (p[i] * 255) / a); p[i + 1] = Math.min(255, (p[i + 1] * 255) / a); p[i + 2] = Math.min(255, (p[i + 2] * 255) / a); } }
  return pic;
};

// ---------- EMF ----------

const EMF_NAMES = {
  15: 'pixels', 53: 'flood fills', 66: 'widened paths', 72: 'region frames', 73: 'inverted regions', 78: 'masked pictures',
  79: 'skewed pictures', 80: 'pictures set to the device', 93: 'monochrome pattern brushes', 96: 'ANSI text runs', 97: 'text runs',
  116: 'transparent pictures', 118: 'gradient fills', 29: 'excluded clip rectangles', 26: 'moved clips',
};
const QUIET = new Set([1, 13, 14, 16, 18, 20, 21, 23, 25, 28, 58, 48, 49, 50, 51, 52, 65, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 115, 119, 120, 121, 122]);

function readEmf(b, warnings) {
  const d = view(b);
  const i32 = (o) => d.getInt32(o, true), u32 = (o) => d.getUint32(o, true);
  const frame = [i32(24), i32(28), i32(32), i32(36)];
  const bounds = [i32(8), i32(12), i32(16), i32(20)];
  const hsize = u32(4);
  let dev = [i32(72), i32(76)], mm = [i32(80), i32(84)];
  if (hsize >= 108) { const um = [i32(100), i32(104)]; if (um[0] > 0 && um[1] > 0) mm = [um[0] / 1000, um[1] / 1000]; }
  if (!(dev[0] > 0 && dev[1] > 0 && mm[0] > 0 && mm[1] > 0)) { dev = [96, 96]; mm = [25.4, 25.4]; }
  const pxPerMm = [dev[0] / mm[0], dev[1] / mm[1]];
  const k = [PT_PER_MM / pxPerMm[0], PT_PER_MM / pxPerMm[1]];
  let width, height, ox, oy;
  if (frame[2] >= frame[0] && frame[3] >= frame[1] && frame[2] - frame[0] + frame[3] - frame[1] > 0) {
    // The frame is inclusive, in 0.01 mm.
    width = ((frame[2] - frame[0] + 1) / 100) * PT_PER_MM; height = ((frame[3] - frame[1] + 1) / 100) * PT_PER_MM;
    ox = (frame[0] / 100) * pxPerMm[0]; oy = (frame[1] / 100) * pxPerMm[1];
  } else {
    ox = bounds[0]; oy = bounds[1];
    width = Math.max(1, (bounds[2] - bounds[0] + 1) * k[0]); height = Math.max(1, (bounds[3] - bounds[1] + 1) * k[1]);
  }
  const P = new Painter({ devToPt: [k[0], 0, 0, k[1], -ox * k[0], -oy * k[1]], pxPerMm, board: { width, height } });
  let emfPlus = false, off = 0, guard = 0;
  const pts = (at, n, small) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push(small ? [d.getInt16(at + i * 4, true), d.getInt16(at + i * 4 + 2, true)] : [i32(at + i * 8), i32(at + i * 8 + 4)]);
    return out;
  };
  const rgnRects = (at, size) => {
    if (size < 32) return [];
    const n = u32(at + 8), out = [];
    for (let i = 0; i < n && at + 32 + i * 16 + 16 <= b.length; i++) { const o = at + 32 + i * 16; out.push([i32(o), i32(o + 4), i32(o + 8), i32(o + 12)]); }
    return out;
  };
  while (off + 8 <= b.length && guard++ < 5e6) {
    const type = u32(off), size = u32(off + 4);
    if (size < 8 || off + size > b.length) break;
    const r = off;
    if (![54, 6, 5, 88, 89, 27, 55, 41].includes(type)) P.flushLoose();
    switch (type) {
      case 14: off = b.length; continue;
      case 2: case 85: P.polyBezier(pts(r + 28, u32(r + 24), type === 85)); break;
      case 3: case 86: P.poly([pts(r + 28, u32(r + 24), type === 86)], true, true); break;
      case 4: case 87: P.poly([pts(r + 28, u32(r + 24), type === 87)], false, false); break;
      case 5: case 88: P.bezierTo(pts(r + 28, u32(r + 24), type === 88)); break;
      case 6: case 89: P.lineTo(pts(r + 28, u32(r + 24), type === 89)); break;
      case 7: case 8: case 90: case 91: {
        const n = u32(r + 24), small = type > 8, counts = [];
        for (let i = 0; i < n; i++) counts.push(u32(r + 32 + i * 4));
        let at = r + 32 + n * 4;
        const lists = counts.map((c) => { const p = pts(at, c, small); at += c * (small ? 4 : 8); return p; });
        const closed = type === 8 || type === 91;
        P.poly(lists, closed, closed);
        break;
      }
      case 56: case 92: {
        const n = u32(r + 24), small = type === 92, p = pts(r + 28, n, small);
        P.polyDraw(p, b.subarray(r + 28 + n * (small ? 4 : 8), r + 28 + n * (small ? 5 : 9)));
        break;
      }
      case 9: P.set('winExt', [i32(r + 8), i32(r + 12)]); break;
      case 10: P.set('winOrg', [i32(r + 8), i32(r + 12)]); break;
      case 11: P.set('vpExt', [i32(r + 8), i32(r + 12)]); break;
      case 12: P.set('vpOrg', [i32(r + 8), i32(r + 12)]); break;
      case 31: case 32: {
        const key = type === 31 ? 'vpExt' : 'winExt', e = P.s[key] || [1, 1];
        P.set(key, [(e[0] * i32(r + 8)) / (i32(r + 12) || 1), (e[1] * i32(r + 16)) / (i32(r + 20) || 1)]);
        break;
      }
      case 17: P.set('mapMode', u32(r + 8)); break;
      case 19: P.set('rule', u32(r + 8) === 2 ? 'nonzero' : 'evenodd'); break;
      case 22: P.set('textAlign', u32(r + 8)); break;
      case 24: P.set('textColor', colorref(u32(r + 8))); break;
      case 27: P.moveTo(i32(r + 8), i32(r + 12)); break;
      case 54: P.lineTo([[i32(r + 8), i32(r + 12)]]); break;
      case 57: P.set('ccw', u32(r + 8) !== 2); break;
      case 33: P.save(); break;
      case 34: P.restore(i32(r + 8)); break;
      case 35: case 36: {
        const x = [0, 1, 2, 3, 4, 5].map((i) => d.getFloat32(r + 8 + i * 4, true));
        const mode = type === 35 ? 4 : u32(r + 32);
        const w = P.s.world;
        P.set('world', mode === 1 ? ID : mode === 2 ? mul(w, x) : mode === 3 ? mul(x, w) : x);
        break;
      }
      case 37: P.select(u32(r + 8)); break;
      case 40: P.remove(u32(r + 8)); break;
      case 38: {
        const style = u32(r + 12);
        P.create(u32(r + 8), { kind: 'pen', style: style & 15, width: i32(r + 16), color: (style & 15) === 5 ? null : colorref(u32(r + 24)), cap: 'round', join: 'round', dash: dashOf(style & 15) });
        break;
      }
      case 95: {
        const style = u32(r + 28), width = u32(r + 32), bstyle = u32(r + 36), n = u32(r + 48);
        const geometric = style & 0x10000;
        const cap = ['round', 'square', 'butt'][(style >> 8) & 15] || 'round', join = ['round', 'bevel', 'miter'][(style >> 12) & 15] || 'round';
        let dash = dashOf(style & 15);
        const user = (style & 15) === 7 && n > 0;
        if (user) { dash = []; for (let i = 0; i < n; i++) dash.push(u32(r + 52 + i * 4)); }
        if (bstyle !== 0 && bstyle !== 1) warnings.add('hatched and pattern pens, which come in as plain colour');
        P.create(u32(r + 8), { kind: 'pen', style: style & 15, width: geometric ? width : 0, color: (style & 15) === 5 || bstyle === 1 ? null : colorref(u32(r + 40)), cap, join, dash, user });
        break;
      }
      case 39: {
        const style = u32(r + 12);
        P.create(u32(r + 8), { kind: 'brush', color: style === 1 ? null : colorref(u32(r + 16)), hatch: style === 2 });
        break;
      }
      case 94: case 93:
        P.create(u32(r + 8), { kind: 'brush', color: '#808080', hatch: true });
        break;
      case 82: {
        const at = r + 12, face = new TextDecoder('utf-16le').decode(b.subarray(at + 28, at + 92)).replace(/\0.*$/s, '');
        P.create(u32(r + 8), { kind: 'font', height: i32(at), escapement: i32(at + 8), weight: i32(at + 16), italic: !!b[at + 20], face: face || 'Arial' });
        break;
      }
      case 42: P.ellipse(i32(r + 8), i32(r + 12), i32(r + 16), i32(r + 20)); break;
      case 43: P.rect(i32(r + 8), i32(r + 12), i32(r + 16), i32(r + 20)); break;
      case 44: P.roundRect(i32(r + 8), i32(r + 12), i32(r + 16), i32(r + 20), i32(r + 24), i32(r + 28)); break;
      case 45: case 46: case 47: case 55:
        P.arc({ 45: 'arc', 46: 'chord', 47: 'pie', 55: 'arcto' }[type], i32(r + 8), i32(r + 12), i32(r + 16), i32(r + 20), i32(r + 24), i32(r + 28), i32(r + 32), i32(r + 36));
        break;
      case 41: P.angleArc(i32(r + 8), i32(r + 12), u32(r + 16), d.getFloat32(r + 20, true), d.getFloat32(r + 24, true)); break;
      case 59: P.beginPath(); break;
      case 60: P.endPath(); break;
      case 61: P.closeFigure(); break;
      case 62: P.drawPath(true, false); break;
      case 63: P.drawPath(true, true); break;
      case 64: P.drawPath(false, true); break;
      case 68: P.abortPath(); break;
      case 30: P.clipRect(i32(r + 8), i32(r + 12), i32(r + 16), i32(r + 20)); break;
      case 67: P.selectClipPath(u32(r + 8)); break;
      case 75: {
        const cb = u32(r + 8), mode = u32(r + 12);
        if (mode === 5 && !cb) P.set('clip', []);
        else P.clipWith(P.regionShape(rgnRects(r + 16, cb)), mode);
        break;
      }
      case 71: case 74: {
        const at = type === 71 ? r + 32 : r + 28, cb = u32(r + 24);
        const brush = P.s.brush;
        if (type === 71) P.select(u32(r + 28));
        P.paint(P.regionShape(rgnRects(at, cb)), true, false);
        P.set('brush', brush);
        break;
      }
      case 70: {
        if (size >= 16 && u32(r + 12) === 0x2B464D45) emfPlus = true;
        break;
      }
      case 83: case 84: {
        const n = u32(r + 44), offStr = u32(r + 48), opts = u32(r + 52);
        if (opts & 0x10) { P.skip('type set by glyph number'); break; }
        const bytes = b.subarray(r + offStr, r + offStr + n * (type === 84 ? 2 : 1));
        const text = new TextDecoder(type === 84 ? 'utf-16le' : 'windows-1252').decode(bytes);
        P.text(i32(r + 36), i32(r + 40), text);
        break;
      }
      case 81: {
        const pic = readDib(b, r + u32(r + 48), u32(r + 52), r + u32(r + 56), u32(r + 60), [i32(r + 32), i32(r + 36), i32(r + 40), i32(r + 44)]);
        if (!pic) { if (u32(r + 52)) P.skip('pictures in a form that can\'t be read'); break; }
        P.picture(pic, i32(r + 24), i32(r + 28), i32(r + 72), i32(r + 76));
        break;
      }
      case 76: case 77: case 114: {
        const x = i32(r + 24), y = i32(r + 28), w = i32(r + 32), h = i32(r + 36), rop = u32(r + 40), cbBmi = u32(r + 88);
        if (!cbBmi) {
          if (type === 114 || rop === 0xAA0029) break;   // nothing to draw, or the destination kept
          const brush = P.s.brush;
          if (rop === 0x42) P.set('brush', { kind: 'brush', color: '#000000' });
          else if (rop === 0xFF0062) P.set('brush', { kind: 'brush', color: '#ffffff' });
          else if (rop !== 0xF00021) { P.skip('raster operations'); break; }
          const pen = P.s.pen;
          P.set('pen', STOCK[8]);
          P.rect(x, y, x + w, y + h);
          P.set('pen', pen); P.set('brush', brush);
          break;
        }
        const crop = type === 76 ? [i32(r + 44), i32(r + 48), w, h] : [i32(r + 44), i32(r + 48), i32(r + 100), i32(r + 104)];
        let pic = readDib(b, r + u32(r + 84), cbBmi, r + u32(r + 92), u32(r + 96), crop);
        if (!pic) { P.skip('pictures in a form that can\'t be read'); break; }
        let opacity;
        if (type === 114) { if (b[r + 43] & 1) pic = unpremultiply(pic); opacity = b[r + 42] / 255; }
        P.picture(pic, x, y, w, h, opacity);
        break;
      }
      default:
        if (!QUIET.has(type)) P.skip(EMF_NAMES[type] || `EMF records of type ${type}`);
    }
    off += size;
  }
  if (emfPlus) warnings.add('EMF+ records, skipped: it is drawn from the plain EMF records beside them');
  return { P, width, height };
}

const dashOf = (style) => ({ 1: [18, 6], 2: [3, 3], 3: [9, 6, 3, 6], 4: [9, 3, 3, 3, 3, 3] })[style] || null;

// ---------- WMF ----------

function readWmf(b, warnings) {
  const d = view(b);
  const i16 = (o) => d.getInt16(o, true), u16 = (o) => d.getUint16(o, true), u32 = (o) => d.getUint32(o, true);
  let box = null, inch = 96, off = 0;
  if (isPlaceableWmf(b)) {
    box = [i16(6), i16(8), i16(10), i16(12)];
    inch = u16(14) || 1440;
    off = 22;
    if (box[2] < box[0]) [box[0], box[2]] = [box[2], box[0]];
    if (box[3] < box[1]) [box[1], box[3]] = [box[3], box[1]];
  }
  const headerWords = u16(off + 2);
  off += headerWords * 2;
  const k = 72 / inch;
  const width = box ? (box[2] - box[0]) * k : 0, height = box ? (box[3] - box[1]) * k : 0;
  const P = new Painter({ devToPt: box ? [k, 0, 0, k, -box[0] * k, -box[1] * k] : [k, 0, 0, k, 0, 0], wmf: { box }, board: box ? { width, height } : null });
  // WMF objects take the lowest free slot.
  const slots = [];
  const create = (obj) => { let i = 0; while (slots[i]) i++; slots[i] = true; P.create(i, obj); };
  const remove = (i) => { slots[i] = false; P.remove(i); };
  const pts = (at, n) => { const out = []; for (let i = 0; i < n; i++) out.push([i16(at + i * 4), i16(at + i * 4 + 2)]); return out; };
  const ansi = (at, n) => new TextDecoder('windows-1252').decode(b.subarray(at, at + n));
  let guard = 0;
  while (off + 6 <= b.length && guard++ < 5e6) {
    const words = u32(off), fn = u16(off + 4), p = off + 6, size = words * 2;
    if (fn === 0 || words < 3 || off + size > b.length) break;
    if (fn !== 0x0213) P.flushLoose();
    switch (fn) {
      case 0x0103: P.set('mapMode', u16(p)); break;
      case 0x020B: P.set('winOrg', [i16(p + 2), i16(p)]); break;
      case 0x020C: P.set('winExt', [i16(p + 2), i16(p)]); break;
      case 0x020D: P.set('vpOrg', [i16(p + 2), i16(p)]); break;
      case 0x020E: P.set('vpExt', [i16(p + 2), i16(p)]); break;
      case 0x020F: { const o = P.s.winOrg; P.set('winOrg', [o[0] + i16(p + 2), o[1] + i16(p)]); break; }
      case 0x0410: { const e = P.s.winExt || [1, 1]; P.set('winExt', [(e[0] * i16(p + 6)) / (i16(p + 4) || 1), (e[1] * i16(p + 2)) / (i16(p) || 1)]); break; }
      case 0x0106: P.set('rule', u16(p) === 2 ? 'nonzero' : 'evenodd'); break;
      case 0x0209: P.set('textColor', colorref(u32(p))); break;
      case 0x012E: P.set('textAlign', u16(p)); break;
      case 0x001E: P.save(); break;
      case 0x0127: P.restore(i16(p)); break;
      case 0x012D: P.select(u16(p)); break;
      case 0x01F0: remove(u16(p)); break;
      case 0x02FA: { const style = u16(p); create({ kind: 'pen', style: style & 15, width: i16(p + 2), color: (style & 15) === 5 ? null : colorref(u32(p + 6)), cap: ['round', 'square', 'butt'][(style >> 8) & 15] || 'round', join: ['round', 'bevel', 'miter'][(style >> 12) & 15] || 'round', dash: dashOf(style & 15) }); break; }
      case 0x02FC: { const style = u16(p); create({ kind: 'brush', color: style === 1 ? null : colorref(u32(p + 2)), hatch: style === 2 }); break; }
      case 0x02FB: {
        const face = ansi(p + 18, Math.min(32, size - 24)).replace(/\0.*$/s, '');
        create({ kind: 'font', height: i16(p), escapement: i16(p + 4), weight: i16(p + 8), italic: !!b[p + 10], face: face || 'Arial' });
        break;
      }
      case 0x0142: case 0x01F9: case 0x00F7: case 0x06FF:
        create(fn === 0x0142 || fn === 0x01F9 ? { kind: 'brush', color: '#808080', hatch: true } : { kind: 'other' });
        break;
      case 0x0214: P.moveTo(i16(p + 2), i16(p)); break;
      case 0x0213: P.lineTo([[i16(p + 2), i16(p)]]); break;
      case 0x0325: P.poly([pts(p + 2, i16(p))], false, false); break;
      case 0x0324: P.poly([pts(p + 2, i16(p))], true, true); break;
      case 0x0538: {
        const n = u16(p), counts = [];
        for (let i = 0; i < n; i++) counts.push(u16(p + 2 + i * 2));
        let at = p + 2 + n * 2;
        P.poly(counts.map((c) => { const q = pts(at, c); at += c * 4; return q; }), true, true);
        break;
      }
      case 0x041B: P.rect(i16(p + 6), i16(p + 4), i16(p + 2), i16(p)); break;
      case 0x0418: P.ellipse(i16(p + 6), i16(p + 4), i16(p + 2), i16(p)); break;
      case 0x061C: P.roundRect(i16(p + 10), i16(p + 8), i16(p + 6), i16(p + 4), i16(p + 2), i16(p)); break;
      case 0x0817: case 0x0830: case 0x081A:
        P.arc({ 0x0817: 'arc', 0x0830: 'chord', 0x081A: 'pie' }[fn], i16(p + 14), i16(p + 12), i16(p + 10), i16(p + 8), i16(p + 6), i16(p + 4), i16(p + 2), i16(p));
        break;
      case 0x0416: P.clipRect(i16(p + 6), i16(p + 4), i16(p + 2), i16(p)); break;
      case 0x0521: { const n = i16(p), at = p + 2 + ((n + 1) & ~1); P.text(i16(at + 2), i16(at), ansi(p + 2, n)); break; }
      case 0x0A32: {
        const n = i16(p + 4), opts = u16(p + 6), at = p + 8 + (opts & 6 ? 8 : 0);
        P.text(i16(p + 2), i16(p), ansi(at, n));
        break;
      }
      case 0x0F43: {   // STRETCHDIB
        const pic = readDib(b, p + 22, size - 28, p + 22 + dibHeader(b, p + 22), size - 28, [i16(p + 12), i16(p + 10), i16(p + 8), i16(p + 6)]);
        if (pic) P.picture(pic, i16(p + 20), i16(p + 18), i16(p + 16), i16(p + 14)); else P.skip('pictures in a form that can\'t be read');
        break;
      }
      case 0x0B41: case 0x0940: {   // DIBSTRETCHBLT, DIBBITBLT
        const stretch = fn === 0x0B41, fixed = stretch ? 20 : 16;
        if (words * 2 - 6 <= fixed + 2) { P.skip('raster operations'); break; }
        const at = p + fixed;
        const crop = stretch ? [i16(p + 10), i16(p + 8), i16(p + 6), i16(p + 4)] : [i16(p + 6), i16(p + 4), i16(p + 10), i16(p + 8)];
        const pic = readDib(b, at, size - 6 - fixed, at + dibHeader(b, at), size - 6 - fixed, crop);
        if (!pic) { P.skip('pictures in a form that can\'t be read'); break; }
        if (stretch) P.picture(pic, i16(p + 18), i16(p + 16), i16(p + 14), i16(p + 12));
        else P.picture(pic, i16(p + 14), i16(p + 12), i16(p + 10), i16(p + 8));
        break;
      }
      case 0x0102: case 0x0201: case 0x0104: case 0x0107: case 0x0626: case 0x0234: case 0x0035: case 0x0231: case 0x0037:
      case 0x0108: case 0x020A: case 0x0211: case 0x0412: case 0x0139: case 0x0436: break;
      case 0x012C: case 0x0415: case 0x0220: P.skip('clipping regions'); break;
      default: P.skip(`WMF records of kind 0x${fn.toString(16).padStart(4, '0')}`);
    }
    off += size;
  }
  return { P, width, height };
}

// How many bytes a DIB's header and colour table take.
function dibHeader(b, at) {
  const d = view(b), hs = d.getUint32(at, true);
  if (hs === 12) { const bpp = d.getUint16(at + 10, true); return 12 + (bpp <= 8 ? 3 << bpp : 0); }
  const bpp = d.getUint16(at + 14, true), comp = d.getUint32(at + 16, true), used = d.getUint32(at + 32, true);
  return hs + (comp === 3 && hs === 40 ? 12 : 0) + (bpp <= 8 ? (used || 1 << bpp) * 4 : used * 4);
}

// ---------- reading ----------

export function readMetafile(input, { name = 'Drawing' } = {}) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const warnings = new Set();
  const emf = isEmf(b);
  if (!emf && !isWmf(b)) throw new Error(`${name} is not a Windows metafile.`);
  let { P, width, height } = emf ? readEmf(b, warnings) : readWmf(b, warnings);
  const { items, groups } = P.finish();
  for (const w of P.warnings) warnings.add(w);
  if (!width || !height) {
    // A WMF with no placeable header: the board fits what is drawn.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of items) for (const n of it.nodes.length ? it.nodes : [{ x: it.text.m[4], y: it.text.m[5] }]) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
    if (!Number.isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 100; }
    for (const it of items) shift(it, -x0, -y0);
    width = Math.max(1, x1 - x0); height = Math.max(1, y1 - y0);
  }
  if (!items.length) warnings.add('nothing that could be drawn');
  return { kind: emf ? 'emf' : 'wmf', width, height, warnings, groups, layers: [{ name: 'Layer 1', visible: true, items }] };
}

function shift(it, dx, dy) {
  for (const n of it.nodes) { n.x += dx; n.y += dy; n.ix += dx; n.iy += dy; n.ox += dx; n.oy += dy; }
  if (it.m) it.m = [...it.m.slice(0, 4), it.m[4] + dx, it.m[5] + dy];
  if (it.text) it.text.m = [...it.text.m.slice(0, 4), it.text.m[4] + dx, it.text.m[5] + dy];
}

// ---------- writing ----------

class Out {
  constructor() { this.buf = new Uint8Array(1 << 16); this.d = view(this.buf); this.n = 0; this.records = 0; }
  room(k) {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const nb = new Uint8Array(size);
    nb.set(this.buf.subarray(0, this.n));
    this.buf = nb; this.d = view(nb);
  }
  // A record: type, then 32-bit values (ints, or { f } floats), then raw bytes.
  rec(type, values = [], raw = null) {
    const size = 8 + values.length * 4 + (raw ? (raw.length + 3) & ~3 : 0);
    this.room(size);
    const at = this.n;
    this.d.setUint32(at, type, true); this.d.setUint32(at + 4, size, true);
    values.forEach((v, i) => {
      if (typeof v === 'object') this.d.setFloat32(at + 8 + i * 4, v.f, true);
      else if (v < 0) this.d.setInt32(at + 8 + i * 4, v, true);
      else this.d.setUint32(at + 8 + i * 4, v >>> 0, true);
    });
    if (raw) this.buf.set(raw, at + 8 + values.length * 4);
    this.n += size; this.records++;
    return at;
  }
}

const rgbOf = (hex) => { const v = parseInt(String(hex).slice(1), 16) || 0; return ((v >> 16) & 255) | (v & 0xff00) | ((v & 255) << 16); };
const NULL_BRUSH = 0x80000005, NULL_PEN = 0x80000008, WHITE_BRUSH = 0x80000000, BLACK_PEN = 0x80000007;

// items: [{ subpaths: [{ nodes, closed }], fill, stroke, strokeWidth, cap,
// join, dash, rule, clips: [[{ nodes, closed }]] }] or { picture: { width,
// height, rgba }, m, clips }, in the document's points; board: { x, y,
// width, height }. Gives the EMF's bytes.
export function writeEmf(items, { board, description = '' }) {
  const o = new Out();
  const W = board.width, H = board.height;
  const L = (v) => Math.round(v * 100);                       // points to logical units
  const X = (x) => L(x - board.x), Y = (y) => L(y - board.y);
  const devOf = (v) => Math.round((v * 96) / 7200);           // logical units to device pixels
  const desc = description ? new Uint8Array(new Uint16Array([...`${description}\0\0`].map((c) => c.charCodeAt(0))).buffer) : null;
  // The header, filled in at the end.
  o.rec(1, new Array(25).fill(0), desc);
  o.rec(17, [8]);                                                // MM_ANISOTROPIC
  o.rec(9, [7200, 7200]);                                        // 72 pt in logical units...
  o.rec(11, [96, 96]);                                           // ...is 96 pixels
  o.rec(18, [1]);                                                // TRANSPARENT
  const boundsOf = (pts) => {
    if (!pts.length) return [0, 0, -1, -1];
    const xs = pts.map((p) => devOf(p[0])), ys = pts.map((p) => devOf(p[1]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  // A path bracket of subpaths; gives its points for the bounds.
  const path = (subpaths) => {
    const all = [];
    o.rec(59);
    for (const s of subpaths) {
      const ns = s.nodes;
      if (!ns.length) continue;
      const P = (x, y) => { const p = [X(x), Y(y)]; all.push(p); return p; };
      o.rec(27, P(ns[0].x, ns[0].y));
      const segs = [];
      for (let i = 1; i <= ns.length; i++) {
        if (i === ns.length && !s.closed) break;
        const a = ns[i - 1], z = ns[i % ns.length];
        const straight = a.ox === a.x && a.oy === a.y && z.ix === z.x && z.iy === z.y;
        segs.push(straight ? { line: P(z.x, z.y) } : { curve: [P(a.ox, a.oy), P(z.ix, z.iy), P(z.x, z.y)] });
      }
      for (let i = 0; i < segs.length;) {
        const line = !!segs[i].line, run = [];
        while (i < segs.length && !!segs[i].line === line) run.push(segs[i++]);
        const pts = line ? run.map((g) => g.line) : run.flatMap((g) => g.curve);
        o.rec(line ? 6 : 5, [...boundsOf(pts), pts.length, ...pts.flat()]);
      }
      if (s.closed) o.rec(61);
    }
    o.rec(60);
    return all;
  };
  const xform = (m) => m.map((v) => ({ f: v }));
  for (const it of items) {
    if (it.clips?.length) {
      o.rec(33);
      it.clips.forEach((c, i) => { path(c); o.rec(67, [i ? 1 : 5]); });   // RGN_COPY, then RGN_AND
    }
    if (it.picture) {
      const { width: w, height: h, rgba } = it.picture, m = it.m;
      const bits = new Uint8Array(w * h * 4);
      for (let r = 0; r < h; r++) {
        for (let x = 0; x < w; x++) {
          const s = (r * w + x) * 4, t = ((h - 1 - r) * w + x) * 4, a = rgba[s + 3] / 255;
          // GDI draws 32-bit BI_RGB opaque, so see-through pixels go over white.
          bits[t] = Math.round(rgba[s + 2] * a + 255 * (1 - a)); bits[t + 1] = Math.round(rgba[s + 1] * a + 255 * (1 - a)); bits[t + 2] = Math.round(rgba[s] * a + 255 * (1 - a));
        }
      }
      const bmi = new Uint8Array(40), bd = view(bmi);
      bd.setUint32(0, 40, true); bd.setInt32(4, w, true); bd.setInt32(8, h, true); bd.setUint16(12, 1, true); bd.setUint16(14, 32, true); bd.setUint32(20, bits.length, true);
      o.rec(35, xform([(100 * m[0]) / w, (100 * m[1]) / w, (100 * m[2]) / h, (100 * m[3]) / h, 100 * (m[4] - board.x), 100 * (m[5] - board.y)]));
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [L(m[0] * u + m[2] * v + m[4] - board.x), L(m[1] * u + m[3] * v + m[5] - board.y)]);
      const raw = new Uint8Array(40 + bits.length);
      raw.set(bmi); raw.set(bits, 40);
      o.rec(81, [...boundsOf(corners), 0, 0, 0, 0, w, h, 80, 40, 120, bits.length, 0, 0x00CC0020, w, h], raw);
      o.rec(36, [...xform([1, 0, 0, 1, 0, 0]), 1]);
    } else {
      const fill = it.fill && it.fill !== 'none', stroke = it.stroke && it.stroke !== 'none' && it.strokeWidth > 0;
      if (fill || stroke) {
        if (fill) { o.rec(39, [1, 0, rgbOf(it.fill), 0]); o.rec(37, [1]); } else o.rec(37, [NULL_BRUSH]);
        if (stroke) {
          const dash = it.dash?.length ? it.dash.map((v) => Math.max(1, L(v))) : [];
          const style = 0x10000 | (dash.length ? 7 : 0) | ({ round: 0, square: 0x100 }[it.cap] ?? 0x200) | ({ round: 0, bevel: 0x1000 }[it.join] ?? 0x2000);
          o.rec(95, [2, 0, 0, 0, 0, style, Math.max(1, L(it.strokeWidth)), 0, rgbOf(it.stroke), 0, dash.length, ...dash]);
          o.rec(37, [2]);
        } else o.rec(37, [NULL_PEN]);
        o.rec(19, [it.rule === 'evenodd' ? 1 : 2]);
        const pts = path(it.subpaths);
        o.rec(fill && stroke ? 63 : fill ? 62 : 64, boundsOf(pts));
        o.rec(37, [WHITE_BRUSH]); o.rec(37, [BLACK_PEN]);
        if (fill) o.rec(40, [1]);
        if (stroke) o.rec(40, [2]);
      }
    }
    if (it.clips?.length) o.rec(34, [-1]);
  }
  o.rec(14, [0, 16, 20]);
  const bytes = o.buf.slice(0, o.n), d = view(bytes);
  const pxW = Math.max(1, Math.round((W * 96) / 72)), pxH = Math.max(1, Math.round((H * 96) / 72));
  const header = [
    0, 0, pxW - 1, pxH - 1,                                      // bounds, device pixels (inclusive)
    0, 0, Math.round((W / PT_PER_MM) * 100) - 1, Math.round((H / PT_PER_MM) * 100) - 1,   // frame, 0.01 mm (inclusive)
    0x464D4520, 0x10000, bytes.length, o.records, 3, desc ? desc.length / 2 : 0, desc ? 108 : 0, 0,
    960, 960, 254, 254, 0, 0, 0, 254000, 254000,
  ];
  header.forEach((v, i) => (i === 12 ? d.setUint32(8 + i * 4, v, true) : d.setInt32(8 + i * 4, v, true)));
  return bytes;
}
