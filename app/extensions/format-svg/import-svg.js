// Opens SVG files. The browser does the hard part: the file is put in
// a hidden, script-free frame, and its computed styles and positions are read
// back as our objects.

import { addAsset, newPath, uid, CAPS, JOINS, BLENDS, groupLooks } from '/js/doc.js';
import { node, rectNodes, ellipseNodes, setSubpaths, mapNodes, applyMatrix, multiply, IDENTITY, KAPPA } from '/js/geometry.js';
import { parsePathData } from '/js/paths.js';
import { matchFont } from '/js/fonts.js';

const SVG_NS = 'http://www.w3.org/2000/svg', XLINK = 'http://www.w3.org/1999/xlink';
const toList = (m) => [m.a, m.b, m.c, m.d, m.e, m.f];
const href = (el) => el.getAttribute('href') || el.getAttributeNS(XLINK, 'href') || '';

// Resolves { width, height, layers: [{ name, objects }], warnings }.
export async function importSvg(text) {
  const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg') throw new Error('This is not a valid SVG file.');

  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');   // no scripts
  frame.style.cssText = 'position:fixed;left:0;top:0;width:2000px;height:2000px;visibility:hidden;pointer-events:none;border:0';
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const root = doc.importNode(parsed.documentElement, true);
    doc.body.append(root);
    return await new SvgReader(doc, root).read();
  } finally {
    frame.remove();
  }
}

// A CSS colour as { color, alpha }, or null for none.
function cssColor(value) {
  const m = /^rgba?\(([^)]+)\)/.exec(value);
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { color: `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`, alpha: a };
}

const urlId = (value) => /url\(["']?[^#"')]*#([^"')]+)["']?\)/.exec(value)?.[1];
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const CONTAINERS = new Set(['g', 'a', 'switch', 'svg']);

class SvgReader {
  constructor(doc, root) {
    Object.assign(this, { doc, root, warnings: new Set() });
  }

  async read() {
    const { root } = this;
    this.expandUses();
    const vb = root.viewBox.baseVal;
    const size = (attr, fallback) => {
      const v = root.getAttribute(attr);
      return v && !v.trim().endsWith('%') ? root[attr].baseVal.value || fallback : fallback;
    };
    const width = size('width', vb?.width || 300), height = size('height', vb?.height || 150);
    root.setAttribute('width', width);
    root.setAttribute('height', height);
    root.style.cssText += ';width:auto;height:auto;transform:none;max-width:none;max-height:none';
    this.toRoot = root.getBoundingClientRect();

    const kids = [...root.children].filter((el) => SHAPES.has(el.localName) || CONTAINERS.has(el.localName) || ['text', 'image'].includes(el.localName));
    // Named groups at the top are how Illustrator and we write layers.
    const layered = kids.length && kids.every((el) => el.localName === 'g' && el.id && !el.hasAttribute('transform'));
    const layers = [];
    if (layered) {
      for (const el of kids) {
        this.out = [];
        await this.children(el, [], this.opacity(el));
        layers.push({ name: decodeName(el.getAttribute('data-name') || el.id), visible: this.shown(el), objects: this.out });
      }
    } else {
      this.out = [];
      await this.children(root, [], 1);
      layers.push({ name: 'Layer 1', visible: true, objects: this.out });
    }
    return { width, height, layers: layers.filter((l) => l.objects.length), warnings: this.warnings };
  }

  // Replaces each <use> with a real copy of what it points at.
  expandUses() {
    for (let round = 0; round < 8; round++) {
      const uses = [...this.root.querySelectorAll('use')];
      if (!uses.length) return;
      for (const use of uses) {
        const target = this.byId(href(use).slice(1));
        if (!target || target.contains(use)) { use.remove(); continue; }
        const g = this.doc.createElementNS(SVG_NS, 'g');
        for (const a of use.attributes) if (!['x', 'y', 'width', 'height', 'href', 'xlink:href'].includes(a.name)) g.setAttribute(a.name, a.value);
        const x = use.x.baseVal.value, y = use.y.baseVal.value;
        if (x || y) g.setAttribute('transform', `${g.getAttribute('transform') || ''} translate(${x} ${y})`);
        let copy = target.cloneNode(true);
        if (target.localName === 'symbol') {
          copy = this.doc.createElementNS(SVG_NS, 'svg');
          for (const a of target.attributes) copy.setAttribute(a.name, a.value);
          for (const d of ['width', 'height']) copy.setAttribute(d, use.getAttribute(d) || (target.viewBox.baseVal ? target.viewBox.baseVal[d] : '100%'));
          copy.append(...target.cloneNode(true).childNodes);
        }
        copy.removeAttribute('id');
        g.append(copy);
        use.replaceWith(g);
      }
    }
  }

  byId(id) { return id ? this.root.querySelector(`#${CSS.escape(id)}`) || (this.root.id === id ? this.root : null) : null; }
  shown(el) { return getComputedStyle(el).display !== 'none'; }
  opacity(el) { return Number(getComputedStyle(el).opacity); }

  // From el's own coordinates to the canvas.
  matrix(el) {
    const m = el.getScreenCTM();
    return m ? multiply([1, 0, 0, 1, -this.toRoot.x, -this.toRoot.y], toList(m)) : IDENTITY;
  }

  async children(el, groups, opacity) {
    for (const child of el.children) await this.element(child, groups, opacity);
  }

  async element(el, groups, opacity) {
    const tag = el.localName;
    if (!SHAPES.has(tag) && !CONTAINERS.has(tag) && tag !== 'text' && tag !== 'image') return;
    if (!this.shown(el)) return;
    const cs = getComputedStyle(el);
    let alpha = opacity * Number(cs.opacity);
    if (cs.mask !== 'none' && urlId(cs.maskImage || cs.mask)) this.warnings.add('masks (the artwork is there, unmasked)');
    if (urlId(cs.filter)) this.warnings.add('filter effects');

    const clip = this.clip(el, cs);
    const start = this.out.length;
    if (clip) groups = [...groups, uid()];
    if (CONTAINERS.has(tag)) {
      const many = el.childElementCount > 1, inner = many ? [...groups, uid()] : groups;
      const blend = BLENDS.includes(cs.mixBlendMode) && cs.mixBlendMode !== 'normal' ? cs.mixBlendMode : null;
      if (many && (Number(cs.opacity) < 1 || blend)) {
        groupLooks.set(inner[inner.length - 1], { opacity: Number(cs.opacity), ...(blend && { blend }) });
        alpha = opacity;
      }
      await this.children(el, inner, alpha);
      if (blend && !many) for (const o of this.out.slice(start)) o.blend ??= blend;
    } else if (cs.visibility !== 'hidden') {
      if (tag === 'text') await this.text(el, groups, alpha);
      else if (tag === 'image') await this.image(el, cs, groups, alpha);
      else this.shape(el, cs, groups, alpha);
    }
    if (clip && this.out.length > start) {
      const o = setSubpaths(newPath([], true, { fill: 'none', stroke: 'none' }, 'Clipping Path'), clip.subs);
      if (clip.rule) o.rule = clip.rule;
      this.out.push({ ...o, clip: true, groups });
    }
  }

  add(subs, style, groups, extra = {}) {
    const o = setSubpaths({ ...newPath([], true, style, extra.name), ...extra }, subs);
    o.opacity = style.opacity ?? 1;
    if (groups.length) o.groups = groups;
    if (o.nodes.length) this.out.push(o);
    return o;
  }

  // An element's outline in its own coordinates.
  outline(el) {
    const v = (name) => el[name].baseVal.value;
    switch (el.localName) {
      case 'path': return parsePathData(el.getAttribute('d') || '');
      case 'rect': {
        const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(v);
        if (w <= 0 || h <= 0) return [];
        const auto = (a, b) => (el.hasAttribute(a) ? v(a) : el.hasAttribute(b) ? v(b) : 0);
        const rx = Math.min(auto('rx', 'ry'), w / 2), ry = Math.min(auto('ry', 'rx'), h / 2);
        return [{ nodes: rx > 0 && ry > 0 ? roundedRect(x, y, w, h, rx, ry) : rectNodes(x, y, w, h), closed: true }];
      }
      case 'circle': return v('r') > 0 ? [{ nodes: ellipseNodes(v('cx'), v('cy'), v('r'), v('r')), closed: true }] : [];
      case 'ellipse': return [{ nodes: ellipseNodes(v('cx'), v('cy'), v('rx'), v('ry')), closed: true }];
      case 'line': return [{ nodes: [node(v('x1'), v('y1')), node(v('x2'), v('y2'))], closed: false }];
      case 'polyline':
      case 'polygon': return [{ nodes: [...el.points].map((p) => node(p.x, p.y)), closed: el.localName === 'polygon' }];
      default: return [];
    }
  }

  // Fill and stroke of el as our paints: { fill, fa, stroke, sa, ...line style }.
  paints(el, cs, m) {
    const paint = (value, opacity) => {
      const id = urlId(value);
      if (id) {
        const g = this.gradient(this.byId(id), el, m);
        if (g) return [g, Number(opacity)];
        const spare = cssColor(value.slice(value.indexOf(')') + 1).trim());
        return spare ? [spare.color, spare.alpha * Number(opacity)] : ['none', 1];
      }
      const c = cssColor(value);
      return c && c.alpha > 0 ? [c.color, c.alpha * Number(opacity)] : ['none', 1];
    };
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const [fill, fa] = paint(cs.fill, cs.fillOpacity);
    const width = parseFloat(cs.strokeWidth) * k;
    const [stroke, sa] = width > 0 ? paint(cs.stroke, cs.strokeOpacity) : ['none', 1];
    return {
      fill, fa, stroke, sa,
      strokeWidth: width || 1,
      cap: CAPS.includes(cs.strokeLinecap) ? cs.strokeLinecap : 'butt',
      join: JOINS.includes(cs.strokeLinejoin) ? cs.strokeLinejoin : 'miter',
      miter: parseFloat(cs.strokeMiterlimit) || 4,
      dash: cs.strokeDasharray === 'none' ? [] : cs.strokeDasharray.split(/[\s,]+/).map((v) => parseFloat(v) * k),
    };
  }

  // Adds shapes with paint p. A different opacity for fill and stroke takes two objects.
  painted(subs, p, groups, opacity, extra) {
    const { fa, sa, ...style } = p;
    if (p.fill === 'none' && p.stroke === 'none') return;
    if (p.fill !== 'none' && p.stroke !== 'none' && Math.abs(fa - sa) > 0.005) {
      const g = [...groups, uid()];
      this.add(structuredClone(subs), { ...style, stroke: 'none', opacity: opacity * fa }, g, extra);
      this.add(subs, { ...style, fill: 'none', opacity: opacity * sa }, g, extra);
    } else this.add(subs, { ...style, opacity: opacity * (p.fill !== 'none' ? fa : sa) }, groups, extra);
  }

  shape(el, cs, groups, opacity) {
    const m = this.matrix(el), map = applyMatrix(m);
    const subs = this.outline(el).filter((s) => s.nodes.length > 1).map((s) => ({ nodes: mapNodes(s.nodes, map), closed: s.closed }));
    if (!subs.length) return;
    const extra = { name: decodeName(el.id) || 'Path' };
    if (cs.fillRule === 'evenodd' && (subs.length > 1 || cs.fill !== 'none')) extra.rule = 'evenodd';
    if (BLENDS.includes(cs.mixBlendMode) && cs.mixBlendMode !== 'normal') extra.blend = cs.mixBlendMode;
    this.painted(subs, this.paints(el, cs, m), groups, opacity, extra);
  }

  // ---------- gradients and clips ----------

  bboxMatrix(el) {
    const b = el.getBBox();
    return [b.width || 1e-3, 0, 0, b.height || 1e-3, b.x, b.y];
  }

  gradient(el, user, m) {
    if (!el) return null;
    if (el.localName === 'pattern') {
      this.warnings.add('pattern fills (shown in grey)');
      return '#c8c8c8';
    }
    if (!/Gradient$/.test(el.localName)) return null;
    // Attributes and stops can come from another gradient it refers to.
    const chain = [];
    for (let g = el; g && !chain.includes(g); g = this.byId(href(g).slice(1))) chain.push(g);
    const attr = (name) => chain.find((g) => g.hasAttribute(name))?.getAttribute(name);
    const box = attr('gradientUnits') !== 'userSpaceOnUse';
    const view = this.root.viewBox.baseVal;
    const coord = (name, fallback, whole) => {
      const v = attr(name) ?? fallback;
      return String(v).trim().endsWith('%') ? (parseFloat(v) / 100) * (box ? 1 : whole) : parseFloat(v);
    };
    const W = view?.width || this.toRoot.width, H = view?.height || this.toRoot.height;
    const stops = [...(chain.find((g) => g.querySelector('stop'))?.querySelectorAll('stop') || [])].map((s) => {
      const cs = getComputedStyle(s), c = cssColor(cs.stopColor) || { color: '#000000', alpha: 1 };
      const o = s.getAttribute('offset') || '0';
      return [Math.min(1, Math.max(0, o.trim().endsWith('%') ? parseFloat(o) / 100 : parseFloat(o) || 0)), c.color, c.alpha * Number(cs.stopOpacity)];
    });
    if (!stops.length) return null;
    if (stops.length === 1) return stops[0][1];
    let own;
    const radial = el.localName === 'radialGradient';
    if (radial) {
      const r = coord('r', '50%', Math.hypot(W, H) / Math.SQRT2);
      own = [r, 0, 0, r, coord('cx', '50%', W), coord('cy', '50%', H)];
    } else {
      const x1 = coord('x1', '0%', W), y1 = coord('y1', '0%', H), x2 = coord('x2', '100%', W), y2 = coord('y2', '0%', H);
      own = [x2 - x1, y2 - y1, y1 - y2, x2 - x1, x1, y1];
    }
    const withTransform = chain.find((g) => g.hasAttribute('gradientTransform'));
    const t = withTransform?.gradientTransform.baseVal.consolidate();
    if (t) own = multiply(toList(t.matrix), own);
    if (box) own = multiply(this.bboxMatrix(user), own);
    return { kind: radial ? 'radial' : 'linear', m: multiply(m, own), stops };
  }

  clip(el, cs) {
    const target = this.byId(urlId(cs.clipPath));
    if (target?.localName !== 'clipPath') return null;
    let m = this.matrix(el);
    const own = target.transform.baseVal.consolidate();
    if (target.getAttribute('clipPathUnits') === 'objectBoundingBox') m = multiply(m, this.bboxMatrix(el));
    if (own) m = multiply(m, toList(own.matrix));
    const subs = [];
    let rule = null;
    const collect = (node_, at) => {
      for (const child of node_.children) {
        const t = child.transform?.baseVal.consolidate();
        const cm = t ? multiply(at, toList(t.matrix)) : at;
        if (CONTAINERS.has(child.localName)) collect(child, cm);
        else if (SHAPES.has(child.localName)) {
          if (getComputedStyle(child).clipRule === 'evenodd') rule = 'evenodd';
          for (const s of this.outline(child)) if (s.nodes.length > 1) subs.push({ nodes: mapNodes(s.nodes, applyMatrix(cm)), closed: true });
        }
      }
    };
    collect(target, m);
    return subs.length ? { subs, rule } : null;
  }

  // ---------- images and type ----------

  async image(el, cs, groups, opacity) {
    const url = href(el).replace(/\s+/g, '');
    if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url)) {
      this.warnings.add('linked images (only embedded ones can be opened)');
      return;
    }
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { this.warnings.add('images that could not be read'); return; }
    let [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => el[k].baseVal.value);
    w ||= img.naturalWidth;
    h ||= img.naturalHeight;
    if (!(el.getAttribute('preserveAspectRatio') || '').startsWith('none')) {
      const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
      x += (w - img.naturalWidth * s) / 2;
      y += (h - img.naturalHeight * s) / 2;
      w = img.naturalWidth * s;
      h = img.naturalHeight * s;
    }
    const m = multiply(this.matrix(el), [w, 0, 0, h, x, y]);
    const ref = addAsset(url.replace(/^data:image\/jpg/i, 'data:image/jpeg'));
    this.add([{ nodes: mapNodes(rectNodes(0, 0, 1, 1), applyMatrix(m)), closed: true }], { fill: 'none', stroke: 'none', opacity }, groups, { name: decodeName(el.id) || 'Image', image: { ref, m } });
  }

  // Each stretch of text in one style on one baseline becomes a type object.
  async text(el, groups, opacity) {
    const base = this.matrix(el);
    let index = 0, run = null;
    const runs = [];
    const walker = this.doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const cs = getComputedStyle(t.parentElement);
      for (const ch of addressable(t.data, cs)) {
        if (index >= el.getNumberOfChars()) break;
        const p = el.getStartPositionOfChar(index), end = el.getEndPositionOfChar(index), angle = el.getRotationOfChar(index);
        const size = parseFloat(cs.fontSize);
        const follows = run && run.parent === t.parentElement && Math.abs(p.y - run.y) < size * 0.05 && Math.abs(p.x - run.end) < size * 0.8 && !angle && !run.angle;
        if (!follows) {
          run = { parent: t.parentElement, cs, size, angle, x: p.x, y: p.y, content: '' };
          runs.push(run);
        }
        run.content += ch;
        run.end = end.x;
        index += ch.length;
      }
    }
    for (const r of runs) {
      if (!r.content.trim()) continue;
      const font = await matchFont(r.cs.fontFamily, r.cs.fontWeight, r.cs.fontStyle);
      const a = (r.angle * Math.PI) / 180;
      let m = multiply(base, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), r.x, r.y]);
      const k = Math.hypot(m[0], m[1]) || 1;
      m = [m[0] / k, m[1] / k, m[2] / k, m[3] / k, m[4], m[5]];
      const { fa, sa, ...style } = this.paints(r.parent, r.cs, base);
      const tracking = r.cs.letterSpacing === 'normal' ? 0 : (parseFloat(r.cs.letterSpacing) / r.size) * 1000;
      const content = r.content.replace(/\s+$/, '');
      const o = { ...newPath([], true, style, content.slice(0, 40)), opacity: opacity * (style.fill !== 'none' ? fa : sa) };
      o.text = { content, ...font, size: r.size * k, leading: 0, tracking, align: 'left', w: 0, m, glyphs: [] };
      if (groups.length) o.groups = groups;
      this.out.push(o);
    }
  }
}

// The characters of a text node that SVG lays out, after collapsing spaces.
function addressable(data, cs) {
  const keep = /pre/.test(cs.whiteSpace);
  return [...(keep ? data : data.replace(/[\t\n\r ]+/g, ' '))];
}

// Illustrator writes odd characters in ids as _x20_ and the like.
function decodeName(id) {
  return String(id || '').replace(/_x([0-9A-Fa-f]{2,4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/_/g, ' ').trim();
}

function roundedRect(x, y, w, h, rx, ry) {
  const kx = rx * (1 - KAPPA), ky = ry * (1 - KAPPA), X = x + w, Y = y + h;
  const n = (px, py, ix, iy, ox, oy) => ({ x: px, y: py, ix, iy, ox, oy });
  return [
    n(x + rx, y, x + kx, y, x + rx, y), n(X - rx, y, X - rx, y, X - kx, y),
    n(X, y + ry, X, y + ky, X, y + ry), n(X, Y - ry, X, Y - ry, X, Y - ky),
    n(X - rx, Y, X - kx, Y, X - rx, Y), n(x + rx, Y, x + rx, Y, x + kx, Y),
    n(x, Y - ry, x, Y - ky, x, Y - ry), n(x, y + ry, x, y + ry, x, y + ky),
  ];
}
