// Opens PDF files, and Illustrator .ai files through the PDF copy of
// the artwork they carry. pdf.js (app/vendor) decodes the file into drawing
// commands; this turns those into our objects.
// What a PDF doesn't record can't come back: groups, and live effects. Type
// keeps its exact outlines until it is edited.

import { addAsset, newPath, uid } from '/js/doc.js';
import { node, setSubpaths, mapNodes, applyMatrix, multiply, bounds, unionBounds, IDENTITY } from '/js/geometry.js';
import { fontByPostScript } from '/js/fonts.js';
import { blobUrl } from '/js/raster.js';

const VENDOR = new URL('/vendor/pdfjs/', import.meta.url).href;
let pdfjs = null;

async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}pdf.worker.min.mjs`;
  }
  return pdfjs;
}

const ARTBOARD_GAP = 50;   // between pages laid side by side

// Resolves { width, height, layers, pages, warnings }. report('page', done,
// total), awaited, hears how many pages are read; throwing from it stops.
export async function importPdf(bytes, report) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data: bytes, disableFontFace: true, fontExtraProperties: true, isEvalSupported: false,
    cMapUrl: `${VENDOR}cmaps/`, cMapPacked: true, standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`, iccUrl: `${VENDOR}iccs/`, verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    const out = { width: 0, height: 0, layers: [], pages: pdf.numPages, warnings: new Set() };
    // Each page is an artboard, side by side.
    if (pdf.numPages > 1) out.artboards = [];
    const config = await pdf.getOptionalContentConfig();
    let x = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      await report?.('page', i - 1, pdf.numPages);
      const page = await pdf.getPage(i);
      const view = page.getViewport({ scale: 1 });
      if (i === 1) { out.width = whole(view.width); out.height = whole(view.height); }
      const reader = new PageReader(lib, page, config, multiply([1, 0, 0, 1, x, 0], view.transform), { x, y: 0, w: view.width, h: view.height }, out.warnings);
      const layers = await reader.read();
      const prefix = pdf.numPages > 1 ? `Artboard ${i}: ` : '';
      for (const l of layers) out.layers.push({ ...l, name: prefix + l.name });
      out.artboards?.push({ x, y: 0, width: whole(view.width), height: whole(view.height), name: `Artboard ${i}` });
      x += whole(view.width) + ARTBOARD_GAP;
      page.cleanup();
    }
    return out;
  } finally {
    task.destroy();
  }
}

// Page sizes a hair off a whole number are rounding left by whatever wrote them.
const whole = (v) => (Math.abs(v - Math.round(v)) < 0.1 ? Math.round(v) : v);

// ---------- paths ----------

const DRAW = { move: 0, line: 1, curve: 2, quad: 3, close: 4 };
const same = (a, b) => Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3;

// pdf.js path data, through matrix m, as [{ nodes, closed }].
function readPath(data, m) {
  const subs = [];
  if (!data) return subs;
  const map = applyMatrix(m);
  let cur = null;
  const last = () => cur.nodes[cur.nodes.length - 1];
  const curve = (c1, c2, p) => {
    const a = last();
    a.ox = c1[0];
    a.oy = c1[1];
    cur.nodes.push({ x: p[0], y: p[1], ix: c2[0], iy: c2[1], ox: p[0], oy: p[1] });
  };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === DRAW.close) {
      if (cur) cur.closed = true;
      continue;
    }
    const pt = () => map(data[i++], data[i++]);
    if (op === DRAW.move) {
      cur = { nodes: [node(...pt())], closed: false };
      subs.push(cur);
      continue;
    }
    if (!cur) break;
    if (cur.closed) {
      // Drawing on after a close starts again from the same point.
      const s = cur.nodes[0];
      cur = { nodes: [node(s.x, s.y)], closed: false };
      subs.push(cur);
    }
    if (op === DRAW.line) cur.nodes.push(node(...pt()));
    else if (op === DRAW.curve) curve(pt(), pt(), pt());
    else if (op === DRAW.quad) {
      const a = last(), q = pt(), p = pt();
      const third = (v, w) => v + (w - v) * (2 / 3);
      curve([third(a.x, q[0]), third(a.y, q[1])], [third(p[0], q[0]), third(p[1], q[1])], p);
    } else break;
  }
  for (const s of subs) {
    // An end that returns to the start is really a closed path.
    const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
    if (s.nodes.length > 2 && same(a, z)) {
      a.ix = a.x + z.ix - z.x;
      a.iy = a.y + z.iy - z.y;
      s.nodes.pop();
      s.closed = true;
    }
  }
  return subs.filter((s) => s.nodes.length > 1);
}

const sameNodes = (a, b) => a.length === b.length && a.every((n, i) => same(n, b[i]));
const sameSubs = (a, b) => a.length === b.length && a.every((s, i) => sameNodes(s.nodes, b[i].nodes));

// The rectangle a path draws, if that is all it is.
function asRect(subs) {
  if (subs.length !== 1 || subs[0].nodes.length !== 4) return null;
  const n = subs[0].nodes;
  const straight = n.every((p) => p.ix === p.x && p.iy === p.y && p.ox === p.x && p.oy === p.y);
  const b = bounds({ nodes: n, closed: true });
  const corner = (p) => [b.x, b.x + b.w].some((v) => Math.abs(v - p.x) < 0.01) && [b.y, b.y + b.h].some((v) => Math.abs(v - p.y) < 0.01);
  return straight && n.every(corner) ? b : null;
}

const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

// ---------- colours ----------

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// pdf.js samples gradients finely. Keeps only the stops that bend the ramp.
function simplifyStops(stops) {
  const keep = [0];
  const walk = (a, b) => {
    const [oa, ca] = stops[a], [ob, cb] = stops[b];
    const ra = rgbOf(ca), rb = rgbOf(cb);
    let worst = 3, at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = ob > oa ? (stops[i][0] - oa) / (ob - oa) : 0;
      const off = Math.max(...rgbOf(stops[i][1]).map((v, k) => Math.abs(v - (ra[k] + (rb[k] - ra[k]) * t))));
      if (off > worst) { worst = off; at = i; }
    }
    if (at >= 0) { walk(a, at); walk(at, b); } else keep.push(b);
  };
  if (stops.length > 1) walk(0, stops.length - 1);
  return keep.map((i) => stops[i]);
}

// A pdf.js shading as our gradient. m maps the shading's space to the canvas.
function toGradient(ir, m, warnings) {
  if (ir?.[0] !== 'RadialAxial') {
    if (ir?.[0] !== 'Mesh') return 'none';
    warnings.add('mesh or freeform gradients (shown in one flat colour)');
    const c = ir[3], n = c.length / 4, sum = [0, 0, 0];
    for (let i = 0; i < c.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += c[i + k];
    return n ? `#${sum.map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('')}` : 'none';
  }
  const [, type, , raw, p0, p1, r0, r1] = ir;
  let stops = simplifyStops(raw.filter(([, c]) => /^#[0-9a-f]{6}$/i.test(c))).map(([o, c]) => [o, c.toLowerCase(), 1]);
  if (stops.length < 2) return stops.length ? stops[0][1] : 'none';
  if (type === 'axial') {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    return { kind: 'linear', m: multiply(m, [dx, dy, -dy, dx, p0[0], p0[1]]), stops };
  }
  let [inner, outer, centre] = [r0, r1, p1];
  if (r0 > r1) {
    [inner, outer, centre] = [r1, r0, p0];
    stops = stops.map(([o, c, a]) => [1 - o, c, a]).reverse();
  }
  stops = stops.map(([o, c, a]) => [(inner + o * (outer - inner)) / outer, c, a]);
  return { kind: 'radial', m: multiply(m, [outer, 0, 0, outer, centre[0], centre[1]]), stops };
}

// ---------- page ----------

const CAPS = ['butt', 'round', 'square'], JOINS = ['miter', 'round', 'bevel'];
const BLEND = { 'source-over': null, normal: null };
const MAX_TILES = 400;

const START = {
  ctm: IDENTITY, fill: '#000000', stroke: '#000000', lw: 1, cap: 'butt', join: 'miter', miter: 10, dash: [],
  fa: 1, sa: 1, ga: 1, blend: null, clip: null, masked: false,
  font: null, fontSize: 0, dir: 1, tm: IDENTITY, x: 0, y: 0, lineX: 0, lineY: 0, cs: 0, ws: 0, hs: 1, leading: 0, rise: 0, mode: 0,
};

// Whether an object is a plain path with only a fill, or only a stroke.
const isBare = (o, paint) => !o.image && !o.text && !o.blend && o.opacity === 1
  && (o.fill !== 'none') === (paint === 'fill') && (o.stroke !== 'none') === (paint === 'stroke');

class PageReader {
  constructor(lib, page, config, base, frame, warnings) {
    Object.assign(this, { OPS: lib.OPS, page, config, base, frame, warnings });
    this.st = { ...START, ctm: base };
    this.stack = [];
    this.marks = [];         // marked content: a layer name, or null
    this.layers = new Map(); // name -> { name, visible, entries: [{ obj, subs, clip }] }
    this.skip = 0;           // depth inside a soft mask, whose content is not artwork
    this.pendingClip = null;
    this.clips = new Map();  // the newest clip made inside each clip
    this.lastText = null;
  }

  async read() {
    const list = await this.page.getOperatorList({ annotationMode: 0 });
    await this.run(list.fnArray, list.argsArray, this.base);
    this.page.commonObjs.clear?.();
    const out = [...this.layers.values()].map((l) => ({ name: l.name, visible: l.visible, objects: finish(l.entries) }));
    return out.filter((l) => l.objects.length);
  }

  get(id) {
    const store = String(id).startsWith('g_') ? this.page.commonObjs : this.page.objs;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 10000);
      store.get(id, (v) => { clearTimeout(timer); resolve(v); });
    });
  }

  layer() {
    const name = this.marks.find((m) => m) ?? null;
    const key = name?.id ?? '';
    if (!this.layers.has(key)) {
      this.layers.set(key, { name: name?.name || 'Layer 1', visible: name ? name.visible : true, entries: [] });
    }
    return this.layers.get(key);
  }

  emit(subs, style, extra = {}, clip = this.st.clip) {
    if (this.st.masked) this.warnings.add('opacity masks (the artwork is there, unmasked)');
    const obj = { ...newPath([], true, style, extra.name), opacity: style.opacity ?? 1, ...extra };
    if (this.st.blend) obj.blend = this.st.blend;
    const entry = { obj, subs, clip }, { entries } = this.layer();
    const under = entries[entries.length - 1];
    if (under && isBare(under.obj, 'fill') && isBare(obj, 'stroke') && under.clip === clip && sameSubs(under.subs, subs)) {
      // A stroke drawn right on top of its own fill: one object, as it was made.
      entry.obj = Object.assign(obj, { fill: under.obj.fill }, under.obj.rule && { rule: under.obj.rule });
      entries.pop();
    }
    entries.push(entry);
    return entry;
  }

  style(fill, stroke) {
    const s = this.st, k = scaleOf(s.ctm);
    return {
      fill: fill ? s.fill : 'none', stroke: stroke ? s.stroke : 'none', strokeWidth: stroke ? Math.max(0.1, s.lw * k) : 1,
      cap: s.cap, join: s.join, miter: s.miter, dash: s.dash.map((v) => v * k), opacity: s.ga * (fill ? s.fa : s.sa),
    };
  }

  save() { this.stack.push({ ...this.st }); }
  restore() { if (this.stack.length) this.st = this.stack.pop(); }

  async run(fns, args, patternBase) {
    const { OPS } = this;
    const names = this.names ??= Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));
    for (let i = 0; i < fns.length; i++) {
      const op = names[fns[i]], a = args[i] || [];
      if (this.skip) {
        // Inside a soft mask only its own nesting matters.
        if (op === 'beginGroup') this.skip++;
        else if (op === 'endGroup') this.skip--;
        continue;
      }
      const s = this.st;
      switch (op) {
        case 'save': this.save(); break;
        case 'restore': this.restore(); break;
        case 'transform': s.ctm = multiply(s.ctm, a); break;
        case 'setLineWidth': s.lw = a[0]; break;
        case 'setLineCap': s.cap = CAPS[a[0]] || 'butt'; break;
        case 'setLineJoin': s.join = JOINS[a[0]] || 'miter'; break;
        case 'setMiterLimit': s.miter = a[0]; break;
        case 'setDash': s.dash = [...(a[0] || [])]; break;
        case 'setGState': this.setGState(a[0]); break;
        case 'setFillRGBColor': s.fill = a[0]; break;
        case 'setStrokeRGBColor': s.stroke = a[0]; break;
        case 'setFillTransparent': s.fill = 'none'; break;
        case 'setStrokeTransparent': s.stroke = 'none'; break;
        case 'setFillColorN': s.fill = await this.pattern(a, patternBase); break;
        case 'setStrokeColorN': s.stroke = await this.pattern(a, patternBase); break;
        case 'clip': this.pendingClip = 'nonzero'; break;
        case 'eoClip': this.pendingClip = 'evenodd'; break;
        case 'constructPath': await this.path(names[a[0]], a[1]?.[0]); break;
        case 'shadingFill': await this.shading(a[0]); break;
        case 'beginMarkedContent': this.marks.push(null); break;
        case 'beginMarkedContentProps': this.marks.push(a[0] === 'OC' ? this.optional(a[1]) : null); break;
        case 'endMarkedContent': this.marks.pop(); break;
        case 'paintFormXObjectBegin':
          this.save();
          if (a[0]) this.st.ctm = multiply(this.st.ctm, [...a[0]]);
          if (a[1]) {
            const [x0, y0, x1, y1] = a[1];
            this.addClip(readPath([0, x0, y0, 1, x1, y0, 1, x1, y1, 1, x0, y1, 4], this.st.ctm), 'nonzero');
          }
          break;
        case 'paintFormXObjectEnd': this.restore(); break;
        case 'beginGroup':
          if (a[0]?.smask) { this.skip = 1; break; }
          // A group's own opacity applies to everything in it.
          this.save();
          this.st.ga *= this.st.fa;
          this.st.fa = this.st.sa = 1;
          break;
        case 'endGroup': this.restore(); break;
        case 'paintImageXObject': await this.image(await this.get(a[0]), s.ctm); break;
        case 'paintInlineImageXObject': await this.image(a[0], s.ctm); break;
        case 'paintImageXObjectRepeat': {
          const img = await this.get(a[0]), at = a[3];
          for (let k = 0; k < at.length; k += 2) await this.image(img, multiply(s.ctm, [a[1], 0, 0, a[2], at[k], at[k + 1]]));
          break;
        }
        case 'paintImageMaskXObject': await this.mask(a[0]); break;
        case 'paintSolidColorImageMask': this.emit(readPath([0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 4], s.ctm), this.style(true, false)); break;
        case 'paintInlineImageXObjectGroup':
        case 'paintImageMaskXObjectGroup':
        case 'paintImageMaskXObjectRepeat': this.warnings.add('some small repeated images'); break;
        case 'beginText': s.tm = IDENTITY; s.x = s.y = s.lineX = s.lineY = 0; break;
        case 'setCharSpacing': s.cs = a[0]; break;
        case 'setWordSpacing': s.ws = a[0]; break;
        case 'setHScale': s.hs = a[0] / 100; break;
        case 'setLeading': s.leading = -a[0]; break;
        case 'setTextRise': s.rise = a[0]; break;
        case 'setTextRenderingMode': s.mode = a[0]; break;
        case 'setFont': await this.setFont(a[0], a[1]); break;
        case 'moveText': s.x = s.lineX += a[0]; s.y = s.lineY += a[1]; break;
        case 'setLeadingMoveText': s.leading = a[1]; s.x = s.lineX += a[0]; s.y = s.lineY += a[1]; break;
        case 'nextLine': s.x = s.lineX; s.y = s.lineY += s.leading; break;
        case 'setTextMatrix': s.tm = [...(a.length === 1 ? a[0] : a)]; s.x = s.y = s.lineX = s.lineY = 0; break;
        case 'showText': this.text(a[0]); break;
        default: break;
      }
    }
  }

  optional(props) {
    const id = props?.id ?? props?.ids?.[0];
    const g = id && this.config.getGroup(id);
    return g ? { id, name: g.name || 'Layer', visible: g.visible !== false } : null;
  }

  setGState(states) {
    const s = this.st;
    for (const [key, v] of states) {
      if (key === 'LW') s.lw = v;
      else if (key === 'LC') s.cap = CAPS[v] || 'butt';
      else if (key === 'LJ') s.join = JOINS[v] || 'miter';
      else if (key === 'ML') s.miter = v;
      else if (key === 'D') s.dash = [...v[0]];
      else if (key === 'ca') s.fa = v;
      else if (key === 'CA') s.sa = v;
      else if (key === 'BM') s.blend = v in BLEND ? null : v;
      else if (key === 'SMask') s.masked = !!v;
    }
  }

  addClip(subs, rule) {
    // Files often set the same clip again for each object: that is one group.
    const parent = this.st.clip, last = this.clips.get(parent);
    if (last && last.rule === rule && sameSubs(last.subs, subs)) {
      this.st.clip = last;
      return;
    }
    this.st.clip = { parent, subs, rule, rect: asRect(subs) };
    this.clips.set(parent, this.st.clip);
  }

  async path(op, data) {
    const s = this.st;
    const close = /^close/.test(op), eo = /EO|eo/.test(op);
    const stroke = /stroke/i.test(op), fill = /fill/i.test(op);
    const subs = readPath(data, s.ctm);
    if (close && subs.length) subs[subs.length - 1].closed = true;
    if ((fill || stroke) && subs.length) {
      // A fill ignores whether the outline was closed; a bare fill is a shape.
      if (fill && !stroke) for (const sub of subs) sub.closed = true;
      if (fill && s.fill?.tiling) {
        await this.tile(s.fill, subs, eo);
        if (stroke) this.emit(subs, this.style(false, true));
      } else this.emit(subs, this.style(fill, stroke), eo && subs.length > 1 ? { rule: 'evenodd' } : {});
    }
    if (this.pendingClip) {
      this.addClip(subs.map((x) => ({ nodes: x.nodes.map((n) => ({ ...n })), closed: true })), this.pendingClip);
      this.pendingClip = null;
    }
  }

  async pattern(a, base) {
    if (a[0] === 'Shading') {
      const m = a[2] ? multiply(base, [...a[2]]) : base;
      return toGradient(await this.get(a[1]), m, this.warnings);
    }
    if (a[0] === 'TilingPattern') {
      const [, color, ops, matrix, bbox, xstep, ystep] = a;
      return { tiling: true, color, ops, m: multiply(base, matrix ? [...matrix] : IDENTITY), bbox, xstep, ystep };
    }
    return 'none';
  }

  // Draws a pattern fill as its real tiles, clipped to the shape.
  async tile(p, subs, eo) {
    const inv = new DOMMatrix(p.m).inverse();
    const b = bounds(setSubpaths({}, subs.map((s) => ({ nodes: s.nodes, closed: true }))));
    const c = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => inv.transformPoint({ x, y }));
    const range = (vals, lo, hi, step) => [Math.floor((Math.min(...vals) - hi) / step) + 1, Math.ceil((Math.max(...vals) - lo) / step) - 1];
    const w = Math.abs(p.xstep), h = Math.abs(p.ystep);
    const [x0, x1] = range(c.map((q) => q.x), p.bbox[0], p.bbox[2], w), [y0, y1] = range(c.map((q) => q.y), p.bbox[1], p.bbox[3], h);
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= MAX_TILES)) {
      this.warnings.add('very fine pattern fills (shown in grey)');
      this.emit(subs, { ...this.style(false, false), fill: '#c8c8c8' }, eo ? { rule: 'evenodd' } : {});
      return;
    }
    const outer = this.stack;
    this.stack = [];
    this.save();
    const keep = this.st.clip;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const m = multiply(p.m, [1, 0, 0, 1, x * w, y * h]);
        this.st = { ...START, ctm: m, ga: this.stack[0].ga * this.stack[0].fa, clip: keep };
        if (typeof p.color === 'string') this.st.fill = this.st.stroke = p.color;
        this.addClip(subs, eo ? 'evenodd' : 'nonzero');
        await this.run(p.ops.fnArray, p.ops.argsArray, m);
        this.st = { ...this.stack[0] };
        this.stack.length = 1;
      }
    }
    this.stack = outer;
  }

  async shading(id) {
    const s = this.st;
    const fill = toGradient(await this.get(id), s.ctm, this.warnings);
    const { x, y, w, h } = this.frame;
    const subs = s.clip ? s.clip.subs : [{ nodes: [node(x, y), node(x + w, y), node(x + w, y + h), node(x, y + h)], closed: true }];
    this.emit(
      subs.map((q) => ({ nodes: q.nodes.map((n) => ({ ...n })), closed: true })),
      { ...this.style(true, false), fill }, s.clip?.rule === 'evenodd' ? { rule: 'evenodd' } : {}, s.clip?.parent || null,
    );
  }

  // ---------- images ----------

  async image(img, ctm) {
    if (!img || !img.width) return;
    const canvas = new OffscreenCanvas(img.width, img.height), c = canvas.getContext('2d');
    if (img.bitmap) c.drawImage(img.bitmap, 0, 0);
    else if (img.data) c.putImageData(toImageData(img), 0, 0);
    else return;
    await this.place(canvas, ctm);
  }

  // A one-colour stencil, painted in the fill colour.
  async mask(arg) {
    const img = typeof arg?.data === 'string' ? await this.get(arg.data) : arg;
    if (!img?.width) return;
    const { width: w, height: h } = img;
    const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
    if (img.bitmap) c.drawImage(img.bitmap, 0, 0);
    else {
      const d = c.createImageData(w, h), row = (w + 7) >> 3;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) if (!((img.data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1)) d.data[(y * w + x) * 4 + 3] = 255;
      }
      c.putImageData(d, 0, 0);
    }
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = typeof this.st.fill === 'string' && this.st.fill !== 'none' ? this.st.fill : '#000000';
    c.fillRect(0, 0, w, h);
    await this.place(canvas, this.st.ctm);
  }

  async place(canvas, ctm) {
    // PNG for small pictures, high-quality WebP (which keeps transparency) for big ones.
    const big = canvas.width * canvas.height > 1e6;
    const ref = addAsset(await blobUrl(await canvas.convertToBlob(big ? { type: 'image/webp', quality: 0.95 } : { type: 'image/png' })));
    // PDF images fill the unit square with their top at y = 1.
    const m = multiply(ctm, [1, 0, 0, -1, 0, 1]);
    const frame = [node(0, 0), node(1, 0), node(1, 1), node(0, 1)];
    this.emit([{ nodes: mapNodes(frame, applyMatrix(m)), closed: true }], { ...this.style(false, false), opacity: this.st.ga * this.st.fa }, { name: 'Image', image: { ref, m } });
  }

  // ---------- type ----------

  async setFont(id, size) {
    const s = this.st;
    const font = await this.get(id);
    s.dir = size < 0 ? -1 : 1;
    s.fontSize = Math.abs(size);
    s.font = font;
    if (font && !font.mapped) {
      const name = String(font.name || 'Arial').replace(/^[A-Z]{6}\+/, '');
      font.mapped = await fontByPostScript(name) || { family: name, style: 'Regular' };
    }
  }

  glyph(font, char) {
    const id = `${font.loadedName}_path_${char}`;
    const store = this.page.commonObjs;
    return store.has(id) ? store.get(id)?.path : null;
  }

  text(glyphs) {
    const s = this.st, { font, fontSize } = s;
    if (!font || !fontSize) return;
    if (font.isType3Font) { this.warnings.add('type in bitmap (Type 3) fonts'); return; }
    const unit = fontSize * (font.fontMatrix?.[0] || 0.001);
    const frame = multiply(multiply(s.ctm, s.tm), [s.hs * s.dir, 0, 0, s.dir, s.x, s.y + s.rise]);
    const subs = [], counts = [];
    let x = 0, content = '';
    for (const g of glyphs) {
      if (typeof g === 'number') {
        x -= (g * fontSize) / 1000;
        continue;
      }
      const data = this.glyph(font, g.fontChar);
      const outline = data ? readPath(data, multiply(frame, [fontSize, 0, 0, fontSize, x, 0])) : [];
      for (const o of outline) o.closed = true;
      subs.push(...outline);
      if (outline.length) counts.push(outline.length);
      content += g.unicode || '';
      x += g.width * unit + s.cs + (g.isSpace ? s.ws : 0);
    }
    s.x += x * s.hs * s.dir;
    const fill = s.mode % 4 === 0 || s.mode % 4 === 2, stroke = s.mode % 4 === 1 || s.mode % 4 === 2;
    if (!fill && !stroke) return;

    // The type's own space: y down, letters `size` high with no scaling left in m.
    const k = Math.hypot(frame[0], frame[1]) || 1;
    const m = multiply(frame, [1 / k, 0, 0, -1 / k, 0, 0]);
    const size = fontSize * k;
    const line = { content, m, size, width: x * k, subs, counts, tracking: Math.round((s.cs / fontSize) * 1000), style: this.style(fill, stroke), clip: s.clip };
    if (this.extendText(line)) return;
    if (!content.trim() && !subs.length) return;
    const readable = content.trim() && !/[\u0000-\u0008\ue000-\uf8ff\ufffd]/.test(content);
    if (!readable) {
      this.emit(subs, line.style);
      this.lastText = null;
      return;
    }
    const entry = this.emit(subs, line.style, {
      name: content.trim().slice(0, 40),
      text: { content, ...font.mapped, size, leading: 0, tracking: line.tracking, align: 'left', w: 0, m, glyphs: counts },
    });
    this.lastText = { entry, line, end: multiply(m, [1, 0, 0, 1, line.width, 0]), start: m, layer: this.layer() };
  }

  // Adds a run of type to the text before it, when it carries on the same
  // line or starts the next one. Returns false if it is something new.
  extendText(line) {
    const t = this.lastText;
    if (!t || t.layer.entries[t.layer.entries.length - 1] !== t.entry || t.line.clip !== line.clip) return false;
    const { obj } = t.entry;
    const alike = Math.abs(obj.text.size - line.size) < 0.01 && [0, 1, 2, 3].every((i) => Math.abs(obj.text.m[i] - line.m[i]) < 1e-3)
      && obj.text.family === this.st.font.mapped.family && obj.text.style === this.st.font.mapped.style
      && obj.text.tracking === line.tracking && JSON.stringify(t.line.style) === JSON.stringify(line.style);
    if (!alike) return false;
    const inv = new DOMMatrix(t.end).inverse().transformPoint({ x: line.m[4], y: line.m[5] });
    const from = new DOMMatrix(t.start).inverse().transformPoint({ x: line.m[4], y: line.m[5] });
    let join = null;
    if (Math.abs(inv.y) < 0.01 * line.size && inv.x > -0.3 * line.size && inv.x < 1.5 * line.size) {
      join = inv.x > 0.15 * line.size && !/\s$/.test(obj.text.content) && !/^\s/.test(line.content) ? ' ' : '';
    } else if (Math.abs(from.x) < 0.02 * line.size && from.y > 0.6 * line.size && from.y < 3 * line.size) {
      if (obj.text.leading && Math.abs(obj.text.leading - from.y) > 0.02 * line.size) return false;
      obj.text.leading = Math.round(from.y * 1000) / 1000;
      obj.text.content = obj.text.content.replace(/ +$/, '');
      join = '\n';
      t.start = line.m;
    }
    if (join === null) return false;
    obj.text.content += join + line.content;
    obj.text.glyphs.push(...line.counts);
    t.entry.subs.push(...line.subs);
    t.end = multiply(line.m, [1, 0, 0, 1, line.width, 0]);
    obj.name = obj.text.content.trim().split('\n')[0].slice(0, 40) || 'Type';
    return true;
  }
}

function toImageData(img) {
  const { width: w, height: h, data, kind } = img;
  const out = new ImageData(w, h), d = out.data;
  if (kind === 3) d.set(data.subarray(0, d.length));
  else if (kind === 2) {
    for (let i = 0, j = 0; j < d.length; i += 3, j += 4) { d[j] = data[i]; d[j + 1] = data[i + 1]; d[j + 2] = data[i + 2]; d[j + 3] = 255; }
  } else {
    const row = (w + 7) >> 3;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0, j = (y * w + x) * 4;
        d[j] = d[j + 1] = d[j + 2] = v;
        d[j + 3] = 255;
      }
    }
  }
  return out;
}

// ---------- tidying up ----------

// Turns entries into a layer's object list. Clips become clip groups, except
// the many that make no difference, such as ones the size of the page.
function finish(entries) {
  for (const e of entries) {
    setSubpaths(e.obj, e.subs);
    if (e.obj.nodes.length) {
      const b = bounds(e.obj);
      const pad = e.obj.stroke !== 'none' ? e.obj.strokeWidth / 2 : 0;
      e.box = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
    }
  }
  entries = entries.filter((e) => e.box);

  const members = new Map();
  for (const e of entries) {
    for (let c = e.clip; c; c = c.parent) {
      if (!members.has(c)) members.set(c, []);
      members.get(c).push(e);
    }
  }
  const useless = (c) => {
    const list = members.get(c);
    if (c.rect) {
      // What shows of each object once the other clips around it have cut it.
      const shown = list.map((e) => {
        let { x, y, w, h } = e.box;
        for (let k = e.clip; k; k = k.parent) {
          if (k === c || k.drop || !k.box) continue;
          const x1 = Math.min(x + w, k.box.x + k.box.w), y1 = Math.min(y + h, k.box.y + k.box.h);
          x = Math.max(x, k.box.x);
          y = Math.max(y, k.box.y);
          w = Math.max(0, x1 - x);
          h = Math.max(0, y1 - y);
        }
        return { x, y, w, h };
      });
      const u = unionBounds(shown), r = c.rect, t = 0.05;
      return u.x >= r.x - t && u.y >= r.y - t && u.x + u.w <= r.x + r.w + t && u.y + u.h <= r.y + r.h + t;
    }
    // A shape clipped by itself.
    const a = list[0].obj.nodes, b = c.subs.flatMap((s) => s.nodes);
    return list.length === 1 && list[0].obj.stroke === 'none' && sameNodes(a, b);
  };
  for (const c of members.keys()) c.box = c.subs.length ? bounds(setSubpaths({}, c.subs)) : null;
  for (const c of members.keys()) c.drop = !c.subs.length || useless(c);

  const out = [];
  let open = [];   // [{ clip, group }], outermost first
  const closeTo = (depth) => {
    while (open.length > depth) {
      const { clip } = open[open.length - 1];
      const o = setSubpaths(newPath([], true, { fill: 'none', stroke: 'none' }, 'Clipping Path'), clip.subs);
      if (clip.rule === 'evenodd') o.rule = 'evenodd';
      out.push({ ...o, clip: true, groups: open.map((g) => g.group) });
      open.pop();
    }
  };
  for (const e of entries) {
    const chain = [];
    for (let c = e.clip; c; c = c.parent) if (!c.drop) chain.unshift(c);
    let shared = 0;
    while (shared < open.length && shared < chain.length && open[shared].clip === chain[shared]) shared++;
    closeTo(shared);
    for (const c of chain.slice(shared)) open.push({ clip: c, group: uid() });
    if (open.length) e.obj.groups = open.map((g) => g.group);
    out.push(e.obj);
  }
  closeTo(0);
  return out;
}
