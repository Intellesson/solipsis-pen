// Opens Illustrator files from their native data (see ai-file.js), so
// layers, groups, compound paths, clipping masks, live type and artwork off
// the artboard all come back as they were made.
// Artwork with effects is stored twice: first expanded into plain shapes,
// then, on lines marked %_, as the original. pick() chooses between them.

import { addAsset, newPath, uid, BLENDS, groupLooks } from '/js/doc.js';
import { node, setSubpaths, mapNodes, applyMatrix, multiply, invert, bounds, flatten } from '/js/geometry.js';
import { nativeParts, unpack, LineReader, words, decodeText } from './ai-file.js';
import { TextDocument, liveText, fontNamed } from './ai-text.js';
import { gather } from '/js/runs.js';
import { blobUrl } from '/js/raster.js';
import { inkToHex, claimInk } from '/js/ink.js';

const CAPS = ['butt', 'round', 'square'], JOINS = ['miter', 'round', 'bevel'];
const BLEND_CODES = [
  'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'color-dodge', 'color-burn', 'darken',
  'lighten', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];
const MAX_TILES = 400;

// ---------- colour ----------

const channel = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
const rgb = (r, g, b) => `#${channel(r)}${channel(g)}${channel(b)}`;

// Ink colours keep their numbers: each is claimed in inks, the file's own
// table (hex -> [c, m, y, k], see ink.js), under the hex it is shown in.
const cmyk = (inks, c, m, y, k) => claimInk([c, m, y, k], inks);

const tinted = (hex, t) => (t > 0 && t <= 1 ? rgb(...[1, 3, 5].map((i) => {
  const v = parseInt(hex.slice(i, i + 2), 16) / 255;
  return v + (1 - v) * t;
})) : hex);

// Named colours: ink or screen values, name, how much lighter, which kind
// (0 ink, 1 screen, when both are given). A tint of an ink scales its numbers.
function named(a, inks) {
  const at = a.findIndex((v) => v?.s !== undefined), v = a.slice(0, at), tint = a[at + 1], kind = a[at + 2];
  if (v.length === 3 || (v.length >= 7 && kind !== 0)) return tinted(rgb(...v.slice(-3)), tint);
  const t = tint > 0 && tint <= 1 ? tint : 0;
  return claimInk(v.slice(0, 4).map((n) => n * (1 - t)), inks, tinted(v.length >= 7 ? rgb(...v.slice(4, 7)) : inkToHex(...v), tint));
}

const gray = (a) => rgb(a[0], a[0], a[0]), ink = (a, inks) => cmyk(inks, ...a), screen = (a) => rgb(...a.slice(-3));
const FILLS = { g: gray, k: ink, x: named, Xa: screen, Xx: named, Xk: named, Xz: named };
const STROKES = { G: gray, K: ink, X: named, XA: screen, XX: named, XK: named, XZ: named };

// A stop's colour sits before its kind: grey, ink, both, named, or any of
// those followed by an opacity.
function stopColor(a, kind, inks) {
  if (kind === 6) {
    const [hex] = stopColor(a.slice(0, -2), a[a.length - 2], inks);
    return [hex, a[a.length - 1]];
  }
  if (kind === 0) return [rgb(a[a.length - 1], a[a.length - 1], a[a.length - 1]), 1];
  if (kind === 1) return [cmyk(inks, ...a.slice(-4)), 1];
  if (kind === 2) return [rgb(...a.slice(-3)), 1];
  return [named(a, inks), 1];
}

// ---------- artwork ----------

const START = {
  fill: '#000000', stroke: '#000000', lw: 1, cap: 'butt', join: 'miter', miter: 10, dash: [],
  opacity: 1, blend: 'normal', rule: 0, locked: false, hidden: false,
};

const isGroup = (n) => n.kind === 'group';
const same = (a, b) => Math.abs(a - b) < 0.01;
const sameShape = (a, b) => a.length === b.length
  && a.every((s, i) => s.nodes.length === b[i].nodes.length && s.nodes.every((p, k) => same(p.x, b[i].nodes[k].x) && same(p.y, b[i].nodes[k].y)));

// Turns the lines of an artwork section into a tree of nodes:
//   { kind: 'group', clips, items }, { kind: 'path', subs, ...style },
//   { kind: 'text' }, { kind: 'image' }, with name, opacity, blend, locked.
// doc is the Reader, for what the setup section defined.
class Artist {
  constructor(doc, root) {
    this.doc = doc;
    this.st = { ...START };
    this.open = [root];
    this.subs = [];
    this.compound = null;
    this.clipNext = false;
    this.gradient = null;
    this.block = null;       // a /Name : ... ; structure being gathered
    this.raster = null;
    this.place = null;
    this.alternate = false;
    this.legacy = null;      // legacy type being read: To ... TO
  }

  get top() { return this.open[this.open.length - 1]; }

  add(item, marked) {
    this.settle();
    const { opacity, blend, locked, hidden } = this.st;
    const n = { opacity, blend, locked, hidden, marked, ...item };
    this.top.items.push(n);
    return n;
  }

  // A marked original with no style to apply is only a note of how the
  // artwork before it was made.
  settle() {
    const { items, marked } = this.top, last = items[items.length - 1];
    if (last?.marked && !marked && !last.kept) {
      if (items.length > 1) items.pop();
      else last.kept = true;
    }
  }

  line(raw) {
    const marked = raw.startsWith('%_');
    const line = marked ? raw.slice(2) : raw;
    if (this.block && raw.startsWith('%AI5_EndLayer')) this.block = null;
    if (this.block) { this.gather(line); return; }
    // Parts written differently for newer versions come first; skip the other.
    if (this.alternate) { this.alternate = !line.startsWith('%AI17_End_Versioned'); return; }
    if (this.xp) {
      if (!marked && /^%[0-9A-Fa-f]+$/.test(line)) { this.xp.hex += line.slice(1); return; }
      this.xp = null;
    }
    if (!marked && line[0] === '%') { this.comment(line); return; }
    if (this.place) { this.placed(line); return; }
    if (!line) return;
    if (this.legacy) { this.legacyLine(line, marked); return; }

    // Most lines draw, so those are read the quick way.
    const op = line.slice(line.lastIndexOf(' ') + 1);
    if (op.length === 1 && 'mlLcCvVyY'.includes(op)) { this.draw(op, line); return; }
    if (line[0] === '/' && /^\/\w+ ?:/.test(line)) {
      this.block = { lines: [], depth: 0, marked, pictures: [] };
      this.gather(line);
      return;
    }
    this.run(op, line, marked);
  }

  draw(op, line) {
    const v = line.split(' ', 6).map(Number);
    const { x: ox, y: oy, k } = this.doc.origin;
    const X = (n) => (n - ox) * k, Y = (n) => (oy - n) * k;
    if (op === 'm') {
      this.subs.push({ nodes: [node(X(v[0]), Y(v[1]))], closed: false });
      return;
    }
    const nodes = this.subs[this.subs.length - 1]?.nodes;
    if (!nodes) return;
    const from = nodes[nodes.length - 1];
    if (op === 'l' || op === 'L') { nodes.push(node(X(v[0]), Y(v[1]))); return; }
    const full = op === 'c' || op === 'C', out = full || op === 'y' || op === 'Y', into = full || op === 'v' || op === 'V';
    const end = full ? 4 : 2, x = X(v[end]), y = Y(v[end + 1]);
    if (out) { from.ox = X(v[0]); from.oy = Y(v[1]); }
    const at = full ? 2 : 0;
    nodes.push({ x, y, ix: into ? X(v[at]) : x, iy: into ? Y(v[at + 1]) : y, ox: x, oy: y });
  }

  // Ends the path being drawn. how is the PostScript paint operator.
  paint(how, marked) {
    const closed = 'bfsn'.includes(how), fill = 'bBfF'.includes(how), stroke = 'bBsS'.includes(how);
    for (const s of this.subs) {
      const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
      if (s.nodes.length > 2 && same(a.x, z.x) && same(a.y, z.y) && (closed || fill)) {
        a.ix = z.ix;
        a.iy = z.iy;
        s.nodes.pop();
        s.closed = true;
      }
      if (closed) s.closed = true;
    }
    const { subs, clipNext, st } = this;
    this.subs = [];
    this.clipNext = false;
    if (!subs.length) return;
    const g = this.gradient;
    const looks = {
      fill: fill ? g?.fill || st.fill : 'none', stroke: stroke ? g?.stroke || st.stroke : 'none',
      lw: st.lw, cap: st.cap, join: st.join, miter: st.miter, dash: st.dash, rule: st.rule,
    };
    if (this.compound) {
      const c = this.compound;
      if (!c.looks || fill || stroke) c.looks = looks;
      c.subs.push(...subs);
      c.clips ||= clipNext;
    } else this.drawn = this.add({ kind: 'path', subs, clips: clipNext, ...looks }, marked);
  }

  run(op, line, marked) {
    const st = this.st;
    if (op === 'To') { this.startLegacy(line); return; }
    switch (op) {
      case 'f': case 'F': case 'b': case 'B': case 's': case 'S': case 'n': case 'N':
        if (line === op) this.paint(op, marked);
        return;
      case 'h': case 'H': return;
      case 'W': this.clipNext = true; return;
      case '*u': this.settle(); this.compound = { subs: [], looks: null, clips: false }; return;
      case '*U': {
        const c = this.compound;
        this.compound = null;
        if (c?.subs.length) this.drawn = this.add({ kind: 'path', subs: c.subs, clips: c.clips, ...c.looks, rule: st.rule }, marked);
        return;
      }
      case 'u': case 'q': {
        if (line !== op) return;
        const g = this.add({ kind: 'group', clipping: op === 'q', items: [] }, marked);
        g.opacity = 1;
        g.blend = 'normal';
        this.open.push(g);
        return;
      }
      case 'U': case 'Q':
        if (line !== op) return;
        this.settle();
        if (this.open.length > 1 && isGroup(this.top)) this.open.pop();
        return;
      case 'LB':
        this.settle();
        if (this.open.length > 1) this.open.pop();
        return;
      case '*': this.subs = []; return;   // a guide
      default:
    }
    if (op === 'd') {
      const list = /\[([^\]]*)\]/.exec(line);
      st.dash = list ? list[1].trim().split(/\s+/).filter(Boolean).map((v) => Number(v) * this.doc.origin.k).filter(Number.isFinite) : [];
      if (st.dash.every((v) => !v)) st.dash = [];
      const before = /(-?[\d.]+) w\b/.exec(line), caps = /(\d) J/.exec(line), joins = /(\d) j/.exec(line), miter = /([\d.]+) M/.exec(line);
      if (before) st.lw = Number(before[1]) * this.doc.origin.k;
      if (caps) st.cap = CAPS[caps[1]] || 'butt';
      if (joins) st.join = JOINS[joins[1]] || 'miter';
      if (miter) st.miter = Number(miter[1]);
      return;
    }
    const a = words(line);
    const color = FILLS[op] || STROKES[op];
    if (color) {
      if (a.length > 1) st[FILLS[op] ? 'fill' : 'stroke'] = color(a.slice(0, -1), this.doc.inks);
      return;
    }
    // Short settings often share a line, as in "0 J 0 j 1 w 10 M".
    if (/^[JjwM]$/.test(op)) {
      for (let i = 0; i + 1 < a.length; i += 2) {
        if (a[i + 1] === 'w') st.lw = a[i] * this.doc.origin.k;
        else if (a[i + 1] === 'J') st.cap = CAPS[a[i]] || 'butt';
        else if (a[i + 1] === 'j') st.join = JOINS[a[i]] || 'miter';
        else if (a[i + 1] === 'M') st.miter = a[i];
      }
      return;
    }
    a.pop();
    switch (op) {
      case 'Xy':
        st.blend = BLEND_CODES[a[0]] || 'normal';
        if (typeof a[1] === 'number') st.opacity = Math.min(1, Math.max(0, a[1]));
        return;
      case 'XR': st.rule = a[0]; return;
      case 'A': st.locked = !!a[0]; return;
      case 'Xw': st.hidden = !!a[0]; return;
      case 'p': st.fill = { pattern: a[0]?.s, m: a.slice(a.indexOf('[') + 1, a.indexOf(']')) }; return;
      case 'P': st.stroke = this.doc.patternColor(a[0]?.s); return;
      case 'XW': this.apply(a[0], a[1]?.s ?? ''); return;
      case 'XP': this.plugin(a[0]?.s); return;
      case 'Lb': this.layerSettings(a); return;
      case 'Ln': this.top.name = decodeText(a[0]?.s ?? 'Layer'); return;

      // Gradients: Bb ... Bg ... (matrices) ... paint ... BB
      case 'Bb': this.gradient = { on: a[0] === 1 ? 'stroke' : 'fill' }; return;
      case 'Bg': if (this.gradient) this.gradient.name = a.find((v) => v?.s !== undefined)?.s; return;
      case 'Xm': if (this.gradient) this.useGradient(a); return;
      case 'Bm': if (this.gradient && !this.gradient.linear) this.useGradient(a); return;
      case 'BB': {
        // 1 and 2 also stroke the path that was just filled.
        const g = this.gradient, on = this.compound?.looks || this.drawn;
        this.gradient = null;
        if (g && a[0] && on) Object.assign(on, { stroke: g.stroke || st.stroke, lw: st.lw, cap: st.cap, join: st.join, miter: st.miter, dash: st.dash });
        return;
      }

      // Pictures
      case 'XN': if (this.raster) this.raster.space = a[0]; return;
      case 'Xh': return;
      case 'X!': if (a[0] === '/Mesh') this.doc.warnings.add('gradient meshes (left out)'); return;
      default:
    }
  }

  // ---------- legacy type ----------
  // Type as Illustrator 10 and older wrote it, which is also how we write
  // it (export-ai.js): "kind To", "matrix start Tp", the shape it fills or runs
  // along, "TP", then settings and strings (Tx shown, TX not) up to "TO".

  startLegacy(line) {
    const [kind] = words(line);
    this.subs = [];
    this.legacy = {
      type: kind === 1 || kind === 2 ? kind : 0, m: [1, 0, 0, 1, 0, 0], start: 0, shape: null, closed: true, align: 0, leading: 0, pieces: [],
      cur: { mode: 0, fill: '#000000', stroke: 'none', lw: 1, font: 'ArialMT', size: 12, tracking: 0, shift: 0 },
    };
  }

  legacyLine(line, marked) {
    const t = this.legacy, op = line.slice(line.lastIndexOf(' ') + 1);
    if (op.length === 1 && 'mlLcCvVyY'.includes(op)) { this.draw(op, line); return; }
    if (line === op && 'nNfFsSbB'.includes(op)) {
      t.closed = op === op.toLowerCase();
      // A closed shape comes back to its start, as paint() reads it.
      for (const s of this.subs) {
        const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
        if (t.closed && s.nodes.length > 2 && same(a.x, z.x) && same(a.y, z.y)) {
          a.ix = z.ix;
          a.iy = z.iy;
          s.nodes.pop();
        }
      }
      t.shape = this.subs;
      this.subs = [];
      return;
    }
    const a = words(line);
    const color = FILLS[op] || STROKES[op];
    if (color) {
      if (a.length > 1) t.cur[FILLS[op] ? 'fill' : 'stroke'] = color(a.slice(0, -1), this.doc.inks);
      return;
    }
    const width = / w\b|^(-?[\d.]+) w/.test(line) && /(-?[\d.]+) w\b/.exec(line);
    if (width && op !== 'Tf') t.cur.lw = Number(width[1]) * this.doc.origin.k;
    switch (op) {
      case 'Tp': t.m = a.slice(0, 6); t.start = Number(a[6]) || 0; return;
      case 'Tr': t.cur.mode = a[0]; return;
      case 'Tf': t.cur.font = String(a[0]).replace(/^\/_?/, ''); t.cur.size = Number(a[1]) || 12; return;
      case 'Ta': t.align = a[0]; return;
      case 'Tl': t.leading = Number(a[0]) || 0; return;
      case 'Tt': t.cur.tracking = Number(a[0]) || 0; return;
      case 'Ts': t.cur.shift = Number(a[0]) || 0; return;
      case 'Tx': case 'TX': t.pieces.push({ s: fromCp1252(a[0]?.s ?? ''), look: { ...t.cur } }); return;
      case 'TO':
        this.legacy = null;
        this.subs = [];
        this.drawn = this.add({ kind: 'legacy', ...t }, marked);
        this.drawn.opacity = this.st.opacity;
        return;
      default:
    }
  }

  useGradient(a) {
    const g = this.gradient, def = this.doc.gradients.get(g.name);
    if (!def || a.length < 6) return;
    if (def.kind === 'linear') g.linear = true;
    g[g.on] = { kind: def.kind, m: multiply(this.doc.toCanvas, a.slice(0, 6)), stops: def.stops };
  }

  layerSettings(a) {
    const n = this.top;
    n.visible = !!a[0];
    n.locked = !a[2];
    const rgb = a.slice(8, 11);
    if (rgb.length === 3 && rgb.every((v) => v >= 0 && v <= 255)) n.color = `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  }

  // "n (style) XW" puts an appearance on what came before it.
  apply(how, name) {
    const { items } = this.top, last = items[items.length - 1];
    if (how === 2 || how === 7) {
      if (this.open.length > 1) { this.top.opacity = this.st.opacity; this.top.blend = this.st.blend; }
      return;
    }
    if (!last) return;
    if (how === 6) {
      if (last.kind !== 'path') { last.opacity = this.st.opacity; last.blend = this.st.blend; }
    } else if (how === 9) {
      last.opacity = 1;
      last.blend = 'normal';
    } else if (how === 1 && last.marked && !this.top.marked && items.length > 1) {
      const original = items.pop(), expanded = items.pop();
      items.push(this.pick(expanded, original, name));
    }
  }

  // "(tool) … XP" and hex lines: a plugin group's data. A brushed path (Illustrator
  // 8's way, still written) is a group of the original path, marked, then the
  // brush's artwork expanded, then this, whose data ends with the brush's name.
  // The original goes; the group keeps the path and brush for the read hooks
  // (art.native.brushed), as pick() does for a brush in an appearance.
  plugin(tool) {
    const g = this.top;
    if (!/ Brush Tool$/.test(tool || '') || g.kind !== 'group') return;
    const original = g.items.find((k) => k.marked);
    let path = original;
    while (path?.kind === 'group') path = path.items.find((k) => k.kind === 'path' || k.kind === 'group');
    if (path?.kind !== 'path' || path.stroke === 'none') return;
    g.items = g.items.filter((k) => k !== original);
    g.brushed = { path: { ...path, marked: false, opacity: 1, blend: 'normal' }, brush: { tool: decodeText(tool), name: '' }, opacity: 1, blend: 'normal', hex: '' };
    this.xp = g.brushed;
  }

  comment(line) {
    if (line.startsWith('%AI5_BeginLayer')) {
      this.settle();
      const l = { kind: 'layer', name: 'Layer', visible: true, locked: false, opacity: 1, blend: 'normal', items: [] };
      this.top.items.push(l);
      this.open.push(l);
    } else if (line.startsWith('%AI17_Alternate')) this.alternate = true;
    else if (line.startsWith('%AI5_BeginRaster')) this.raster = { space: '/DeviceRGB' };
    else if (line.startsWith('%AI5_EndRaster')) this.raster = null;
    else if (line.startsWith('%AI5_BeginPlace')) this.place = { lines: [] };
    else if (line.startsWith('%AI5_EndPlace')) {
      const p = this.place;
      this.place = null;
      if (p?.m) this.add({ kind: 'image', m: p.m, file: p.path, preview: p.preview }, false);
    }
  }

  // Inside %AI5_BeginPlace: a matrix with the picture's bounds, then its path.
  placed(line) {
    const p = this.place;
    if (p.m && p.path === undefined) {
      const [s] = words(line);
      if (s?.s !== undefined) p.path = decodeText(s.s);
      return;
    }
    const a = words(line);
    if (p.m || a[0] !== '[' || a.length < 12) return;
    const [x0, y0, x1, y1] = a.slice(8, 12);
    p.m = multiply(this.doc.toCanvas, multiply(a.slice(1, 7), [x1 - x0, 0, 0, y1 - y0, x0, y0]));
  }

  // Pixels of an embedded picture: "[matrix] x0 y0 x1 y1 w h bits channels alpha ..."
  picture(a, pixels, marked) {
    if (this.block) {
      this.block.pictures.push([a, pixels]);
      this.block.lines.push(`%PICTURE ${this.block.pictures.length - 1}`);
      return;
    }
    const m = a.slice(1, 7), w = a[12], h = a[13], channels = a[15], alpha = a[16] > 0;
    // Image rows run down the page; Illustrator's axis runs up it.
    const on = multiply(this.doc.pictureCanvas || this.doc.toCanvas, multiply(m, [w, 0, 0, -h, 0, 0]));
    // Its pixels go to a worker, so one drawn again (patternArt) keeps the first's.
    const asset = pixels.asset ||= this.doc.encode(pixels, w, h, channels, alpha, on);
    this.add({ kind: 'image', asset, m: on }, marked);
  }

  // ---------- /Name : ... ; structures ----------

  gather(line) {
    const b = this.block;
    if (b.binary) {
      if (line.includes('~>')) b.binary = false;
      return;
    }
    b.lines.push(line);
    const bare = line.includes('(') ? line.replace(/\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)/g, '()') : line;
    for (const w of bare.split(/\s+/)) {
      if (w === ':' || /^\/\w+:$/.test(w)) b.depth++;
      else if (w === ';') b.depth--;
    }
    if (bare.includes('/ASCII85Decode')) b.binary = true;
    if (b.depth > 0) return;
    this.block = null;
    this.structure(b.lines, b.marked, b.pictures);
  }

  structure(lines, marked, pictures) {
    const [head] = lines;
    if (head.startsWith('/AI11Text')) {
      const number = (key) => Number(lines.map((l) => /^(\d+) \/(\w+)/.exec(l)).find((m) => m?.[2] === key)?.[1] ?? 0);
      const n = this.add({ kind: 'text', story: number('StoryIndex'), frame: number('FrameIndex'), second: !!number('FreeUndo') }, marked);
      n.opacity = 1;
      n.blend = 'normal';
      // The frame's outline is drawn in here, and the settings it leaves
      // behind still hold for what comes after.
      for (const l of lines) if (/ (X[aAkKxXzZyR]|Xw|[AgGkKxXwjJMdpP])$/.test(l)) this.run(l.slice(l.lastIndexOf(' ') + 1), l, marked);
      return;
    }
    if (!head.startsWith('/ArtDictionary')) return;
    const { items } = this.top, target = items[items.length - 1] || (this.top.kind === 'layer' ? null : this.top);
    if (!target || target.kind === 'layer') return;
    // The artwork of an opacity mask (X= to X+) has dictionaries of its own.
    for (let i = 0, inMask = false; i < lines.length; i++) {
      if (lines[i] === 'X=' || lines[i] === 'X+') inMask = lines[i] === 'X=';
      if (inMask) continue;
      const id = /\/XMLUID : \((.*)\) ; \(AI10_ArtUID\)/.exec(lines[i]);
      if (id) target.name = objectName(id[1]);
      // Illustrator 9's name (what we first wrote, before Illustrator showed it ignores it).
      if (/^\(.*\) \/String \(AIArtName\) ,$/.test(lines[i])) target.name = decodeText(words(lines[i])[0]?.s ?? '') || target.name;
    }
    const end = lines.findIndex((l) => l.includes('(AI9_Mask)'));
    if (end > 0) this.mask(items, target, lines.slice(lines.findIndex((l) => l.startsWith('/Mask')), end), pictures);
  }

  // An opacity mask: settings, and the mask's artwork between X= and X+.
  mask(items, target, lines, pictures) {
    const is = (name) => lines.some((l) => l.startsWith(`1 /Bool (${name})`));
    const from = lines.indexOf('X='), to = lines.lastIndexOf('X+');
    if (is('Disabled') || from < 0 || to < from) return;
    const root = { kind: 'root', items: [] }, artist = new Artist(this.doc, root);
    artist.plain(lines.slice(from + 1, to), pictures);
    if (!root.items.length) return;
    let n = target;
    if (!isGroup(n)) {
      n = { kind: 'group', items: [target], opacity: 1, blend: 'normal', locked: false, hidden: false, marked: target.marked };
      items[items.indexOf(target)] = n;
    }
    n.mask = { items: root.items, invert: is('Inverted'), spill: !is('Clipping') };
  }

  // Draws lines kept from earlier, with their pictures.
  plain(lines, pictures) {
    let inPicture = false;
    for (const raw of lines) {
      const l = raw.replace(/^%_/, '');
      if (l.startsWith('%AI5_BeginRaster')) inPicture = true;
      const picture = /^%PICTURE (\d+)$/.exec(l);
      if (picture) this.picture(...pictures[picture[1]], false);
      else if (!inPicture && !l.startsWith('%AI')) this.line(l);
      if (l.startsWith('%AI5_EndRaster')) inPicture = false;
    }
    this.settle();
  }

  // Chooses between the expanded copy of some artwork and the original.
  pick(expanded, original, styleName) {
    const plain = unwrap(expanded);
    const keep = { name: original.name ?? plain.name, locked: original.locked, hidden: original.hidden };
    const style = this.doc.styles.get(styleName);
    // A brushed path: the expanded art, which knows the path and its brush
    // (art.native.brushed), so a brushes extension may put the path back.
    if (style?.brush && original.kind === 'path' && style.strokes.length === 1 && style.fills.length <= 1) {
      const [fill] = style.fills, [stroke] = style.strokes;
      const path = {
        ...original, marked: false, opacity: 1, blend: 'normal', fill: fill && !fill.gradient ? fill.fill : 'none', rule: fill?.rule,
        stroke: stroke.gradient ? '#000000' : stroke.stroke, lw: stroke.lw, cap: stroke.cap, join: stroke.join, miter: stroke.miter, dash: stroke.dash,
      };
      const out = Object.assign(plain.kind === 'group' ? plain : { kind: 'group', items: [plain], opacity: 1, blend: 'normal' }, keep);
      out.brushed = { path, brush: style.brush, opacity: style.opacity, blend: style.blend };
      return out;
    }
    if (plain.kind !== 'group' || original.kind !== 'path') return Object.assign(plain, keep);
    if (!style || style.effects || style.fills.length > 1 || style.strokes.length > 1) return Object.assign(plain, keep);
    // A single fill and stroke: the original can wear them itself.
    const [fill] = style.fills, [stroke] = style.strokes;
    const twin = (paint) => plain.items.find((n) => n.kind === 'path' && typeof n[paint] === 'object' && n[paint].kind)?.[paint];
    const out = {
      ...original, marked: false, opacity: style.opacity, blend: style.blend, fill: 'none', stroke: 'none',
    };
    if (fill) Object.assign(out, { fill: fill.gradient ? twin('fill') : fill.fill, rule: fill.rule });
    if (stroke) {
      Object.assign(out, {
        stroke: stroke.gradient ? twin('stroke') : stroke.stroke,
        lw: stroke.lw, cap: stroke.cap, join: stroke.join, miter: stroke.miter, dash: stroke.dash,
      });
    }
    return out.fill === undefined || out.stroke === undefined ? Object.assign(plain, keep) : out;
  }
}

// Legacy type is set in Windows-1252.
const CP1252_HIGH = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
const fromCp1252 = (s) => [...s].map((c) => {
  const b = c.charCodeAt(0) & 255;
  return b === 13 ? '\n' : b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b);
}).join('');

// How long each segment of a path is.
function segmentLengths(nodes, closed) {
  const out = [];
  for (let i = 0; i < (closed ? nodes.length : nodes.length - 1); i++) {
    const pts = flatten({ nodes: [nodes[i], nodes[(i + 1) % nodes.length]], closed: false }, 32);
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    out.push(len);
  }
  return out;
}

// Ids are made from names: a space becomes _, other awkward characters _x20_
// (so _x5F_ is an underscore), and repeats get _1_, _2_ ... on the end (only
// the last is taken off: "Box 2" repeated is Box_2_1_). One pass, or a
// decoded underscore would turn into a space.
const objectName = (id) => {
  const name = decodeText(id).replace(/_\d+_$/, '').replace(/_x([0-9A-Fa-f]{2,6})_|_/g, (m, h) => (!h ? ' ' : parseInt(h, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(h, 16)) : m)).trim();
  return name || undefined;
};

// The name at the end of a brushed path's plugin data (hex): the last run of
// bytes before the final zero, in UTF-8.
function pluginName(hex) {
  const bytes = Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16));
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  let start = end;
  while (start > 0 && bytes[start - 1] !== 0) start--;
  return new TextDecoder().decode(bytes.subarray(start, end));
}

// Peels off groups that only hold one thing, and puts a stroke drawn over its
// own fill back on the one object.
// How many things are in node n, for the loading bar.
const count = (n) => (n.items || []).reduce((s, k) => s + 1 + count(k), 0) + (n.mask ? count(n.mask) : 0);

function unwrap(n) {
  if (!isGroup(n)) return n;
  n.items = n.items.map(unwrap).filter((k) => !isGroup(k) || k.items.length);
  if (n.mask) n.mask.items = n.mask.items.map(unwrap);
  const out = [];
  for (const k of n.items) {
    const under = out[out.length - 1];
    if (under?.kind === 'path' && k.kind === 'path' && under.stroke === 'none' && k.fill === 'none' && k.stroke !== 'none' && under.fill !== 'none'
      && under.opacity === 1 && k.opacity === 1 && under.blend === k.blend && !under.clips && !k.clips && sameShape(under.subs, k.subs)) {
      out[out.length - 1] = { ...k, fill: under.fill, rule: under.rule, name: under.name ?? k.name };
    } else out.push(k);
  }
  n.items = out;
  if (n.items.length !== 1 || n.clipping || n.mask || n.brushed) return n;
  const [only] = n.items;
  if (only.blend !== 'normal' && n.blend !== 'normal') return n;
  return {
    ...only, name: n.name ?? only.name, opacity: only.opacity * n.opacity, blend: n.blend !== 'normal' ? n.blend : only.blend,
    locked: only.locked || n.locked, hidden: only.hidden || n.hidden, marked: n.marked,
  };
}

// ---------- the file ----------

class Reader {
  constructor(linked) {
    this.linked = linked;        // async (path) => picture bytes or null
    this.warnings = new Set();
    this.inks = {};              // hex -> [c, m, y, k] of the ink colours (ink.js)
    this.gradients = new Map();
    this.patterns = new Map();
    this.brushPatterns = new Map();   // name -> { lines, pictures }: the artwork brushes use
    this.plugins = [];                // { tool, name, data }: plugin objects (brush definitions)
    this.brushed = [];                // brushed paths: { objects, path, brush: { tool, name } }
    this.styles = new Map();
    this.boards = [];
    this.origin = { x: 0, y: 0, k: 1 };
    this.toCanvas = [1, 0, 0, -1, 0, 0];
    this.ruler = [0, 0];
    this.pictures = new Map();
    this.waiting = new Set();
    this.press = new Press();
    this.lines = new LineReader((l) => this.line(l));
    this.section = null;
    this.root = { kind: 'root', items: [] };
    this.artist = null;
  }

  async push(chunk) {
    this.lines.push(chunk);
    while (this.waiting.size > 12) await Promise.race(this.waiting);
  }

  line(line) {
    // Pictures come as "%%BeginData: n", "XI", the pixels, then any alpha.
    const at = line.startsWith('%_') ? 2 : 0;
    if (line.startsWith('%%BeginData:', at)) { this.data(parseInt(line.slice(at + 12), 10), at > 0); return; }
    if (line.endsWith(' 0') && line[at] === '[') this.header = words(line.slice(at));
    if (line.startsWith('%AI26_BeginPlacedObjectPreview')) { this.preview(); return; }
    if (this.artist) { this.artist.line(line); return; }
    this.setup(line);
  }

  data(size, marked) {
    const a = this.header, artist = this.artist, section = !artist && this.section?.pictures ? this.section : null;
    this.header = null;
    const w = a?.[12], h = a?.[13], bits = a?.[14], channels = a?.[15], alpha = a?.[16] > 0;
    const n = w * h * channels;
    if (!(n > 0 && bits === 8 && n <= size && n + 8 >= size)) { this.lines.take(size, () => {}); return; }
    this.lines.take(4, (b) => {
      const early = b[2] === 13 && b[3] === 10 ? 0 : 1;   // "XI" and one or two line-end bytes
      this.lines.take(n + (alpha ? w * h : 0) - early, (all) => {
        if (!artist && !section) return;
        const pixels = { color: all.subarray(0, n), alpha: alpha && all.subarray(n) };
        if (artist) artist.picture(a, pixels, marked);
        else section.lines.push(`%PICTURE ${section.pictures.push([a, pixels]) - 1}`);
      }, early ? b.subarray(3) : null);
    });
  }

  // A small picture of a linked file: "w h rowbytes bits flags " and then its
  // pixels, as alpha, red, green, blue. Shown when the file itself is gone.
  preview() {
    this.lines.take(32, (start) => {
      const head = /^\s*(\d+) (\d+) (\d+) (\d+) (\d+) /.exec(String.fromCharCode(...start));
      if (!head) return;
      const [w, h, row, bits] = head.slice(1).map(Number), own = start.subarray(head[0].length);
      const place = this.artist?.place;
      this.lines.take(row * h - own.length, (rest) => {
        if (!place || bits !== 32 || row < w * 4) return;
        const all = new Uint8Array(row * h), color = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
        all.set(own);
        all.set(rest, own.length);
        for (let y = 0, i = 0; y < h; y++) {
          for (let x = 0; x < w; x++, i++) {
            const p = y * row + x * 4;
            alpha[i] = all[p];
            color.set(all.subarray(p + 1, p + 4), i * 3);
          }
        }
        place.preview = () => this.encode({ color, alpha }, w, h, 3, true);
      });
    });
  }

  setup(line) {
    const clean = line.startsWith('%_') ? line.slice(2) : line;
    if (this.section) {
      if (this.section.end.test(line)) {
        const s = this.section;
        this.section = null;
        s.done(s.lines);
      } else if (this.section.keep) this.section.lines.push(this.section.raw ? line : clean);
      return;
    }
    const open = (end, done, raw = false) => { this.section = { end, done, raw, keep: !!done, lines: [] }; this.section.done ||= () => {}; };
    if (line[0] !== '%') return;
    if (line.startsWith('%AI24_LargeCanvasScale:')) this.origin.k = Number(line.split(':')[1]) || 1;
    else if (line.startsWith('%AI3_Cropmarks:')) this.crop = line.split(':')[1].trim().split(/\s+/).map(Number);
    else if (line.startsWith('%AI3_TemplateBox:')) this.template = line.split(':')[1].trim().split(/\s+/).map(Number);
    else if (line.startsWith('%AI5_ArtSize:')) this.artSize = line.split(':')[1].trim().split(/\s+/).map(Number);
    else if (line.startsWith('%AI5_BeginGradient')) open(/^%AI5_EndGradient/, (l) => this.gradientDef(l), true);
    else if (line.startsWith('%AI3_BeginPattern')) {
      const pictures = [];
      open(/^%AI3_EndPattern/, (l) => this.patternDef(l, words(line.slice(line.indexOf('(')))[0]?.s, pictures), true);
      this.section.pictures = pictures;
    }
    else if (/^%AI8_BeginBrushPattern/.test(line)) {
      const pictures = [];
      open(/^%AI8_EndBrushPattern/, (l) => this.brushPatternDef(l, pictures), true);
      this.section.pictures = pictures;
    }
    else if (line.startsWith('%AI8_BeginPluginObject')) open(/^%AI8_EndPluginObject/, (l) => this.pluginDef(l), true);
    else if (/^%AI10_BeginSVGFilter/.test(line)) open(/^%AI10_EndSVGFilter/);
    else if (/^%AI1\d_BeginSymbol\b/.test(line)) open(/^%AI1\d_EndSymbol/);
    else if (line.startsWith('%AI9_BeginArtStyles')) open(/^%AI9_EndArtStyles/, (l) => this.styleDefs(l));
    else if (line.startsWith('%AI9_BeginDocumentData')) open(/^%AI9_EndDocumentData/, (l) => this.documentData(l));
    else if (line.startsWith('%AI11_BeginTextDocument')) open(/^%AI11_EndTextDocument/, (l) => this.textDocument(l), true);
    else if (line.startsWith('%%EndSetup')) this.begin();
  }

  begin() {
    if (!this.boards.length) {
      let [x0, y0, x1, y1] = this.crop || [];
      if (!(Math.abs(x1 - x0) > 0)) {
        const [w, h] = this.artSize || [612, 792], [cx, cy] = this.template || [w / 2, h / 2];
        // The template box is the middle of the page, rounded up.
        const left = Math.floor(cx - w / 2), top = Math.ceil(cy + h / 2);
        [x0, y0, x1, y1] = [left, top - h, left + w, top];
      }
      this.boards = [{ name: 'Artboard 1', x0, y0: Math.max(y0, y1), x1, y1: Math.min(y0, y1) }];
    }
    const [first] = this.boards, { k } = this.origin;
    this.origin = { x: first.x0, y: first.y0, k };
    this.toCanvas = [k, 0, 0, -k, -first.x0 * k, first.y0 * k];
    this.artist = new Artist(this, this.root);
  }

  gradientDef(lines) {
    let head = null;
    const stops = [];
    for (const l of lines) {
      if (l.endsWith(' Bd') && !head) head = words(l);
      else if (l.endsWith(' Bs') || l.endsWith(' %_Bs')) {
        const a = words(l.replace(/^%_/, ''));
        a.pop();
        const ramp = a.pop(), mid = a.pop(), kind = a.pop();
        const [hex, alpha] = stopColor(a, kind, this.inks);
        stops.push({ at: Math.min(1, Math.max(0, ramp / 100)), mid: mid / 100, hex, alpha: alpha ?? 1 });
      }
    }
    if (!head || !stops.length) return;
    stops.sort((p, q) => p.at - q.at);
    const out = [];
    stops.forEach((s, i) => {
      out.push([s.at, s.hex, s.alpha]);
      const next = stops[i + 1];
      if (!next || Math.abs(s.mid - 0.5) < 0.02 || next.at - s.at < 0.001) return;
      // A midpoint off centre bends the blend into a power curve that is
      // halfway there at the midpoint, changing fastest at the end nearest to
      // it. A few stops follow it closely.
      const early = s.mid < 0.5, bend = Math.log(Math.min(0.98, early ? 1 - s.mid : s.mid)) / Math.log(0.5);
      for (const v of early ? [0.25, 0.5, 0.75, 0.9, 0.97] : [0.03, 0.1, 0.25, 0.5, 0.75]) {
        const mix = [1, 3, 5].map((c) => (parseInt(s.hex.slice(c, c + 2), 16) * (1 - v) + parseInt(next.hex.slice(c, c + 2), 16) * v) / 255);
        // Between two inks the numbers are mixed too.
        const p = this.inks[s.hex.slice(1)], q = this.inks[next.hex.slice(1)];
        const hex = p && q ? claimInk(p.map((n, i) => n * (1 - v) + q[i] * v), this.inks, rgb(...mix)) : rgb(...mix);
        out.push([s.at + (early ? 1 - (1 - v) ** bend : v ** bend) * (next.at - s.at), hex, s.alpha + (next.alpha - s.alpha) * v]);
      }
    });
    if (out.length === 1) out.push([1, out[0][1], out[0][2]]);
    this.gradients.set(head[0].s, { kind: head[1] === 1 ? 'radial' : 'linear', stops: out });
  }

  patternDef(lines, name, pictures) {
    if (name !== undefined && !this.patterns.has(name)) this.patterns.set(name, { lines, pictures });
  }

  // A brush's artwork: "(name)0 A", then its drawing.
  brushPatternDef(lines, pictures) {
    const name = words(lines[0] || '')[0]?.s;
    if (name !== undefined && !this.brushPatterns.has(name)) this.brushPatterns.set(name, { lines: lines.slice(1), pictures });
  }

  // A plugin object: its plugin's name, its own name, then its data as
  // strings ("(…) -" carries on, "(…) ." ends).
  pluginDef(lines) {
    if (this.plugins.length >= 5000) return;
    const [tool, name] = lines.map((l) => words(l)[0]?.s);
    if (tool === undefined || name === undefined) return;
    let data = '';
    for (const l of lines.slice(2)) data += words(l)[0]?.s ?? '';
    this.plugins.push({ tool: decodeText(tool), name: decodeText(name), data });
  }

  // A brush's artwork as the reader's tree (y down, as drawn): its items, the
  // first of them its unpainted bounding box. Kept per name.
  brushPatternArt(name) {
    const p = this.brushPatterns.get(name);
    if (!p) return null;
    if (p.art && p.ruler === this.ruler) return p.art;
    p.ruler = this.ruler;
    const own = Object.create(this);
    own.origin = { x: 0, y: 0, k: 1 };
    own.toCanvas = [1, 0, 0, -1, 0, 0];
    const root = { kind: 'root', items: [] }, artist = new Artist(own, root);
    own.pictureCanvas = [1, 0, 0, 1, this.ruler[0], -this.ruler[1]];
    artist.plain(p.lines, p.pictures);
    p.art = { items: root.items.map(unwrap) };
    return p.art;
  }

  // The colour that stands in for a pattern where one can't be drawn.
  patternColor(name) {
    this.warnings.add('patterns on strokes (shown in one colour)');
    const art = this.patternArt(name);
    let color = null;
    const walk = (n) => { for (const k of n.items) { if (isGroup(k)) walk(k); else if (k.kind === 'path' && typeof k.fill === 'string' && k.fill !== 'none') color = k.fill; } };
    if (art) walk(art);
    return color || '#808080';
  }

  // A pattern's tile, drawn in its own space (y up): { box, items }. Drawn
  // again if the ruler has been read since: a style may name a pattern before
  // then, when its pictures can't be placed yet.
  patternArt(name) {
    const p = this.patterns.get(name);
    if (!p) return null;
    if (p.art && p.ruler === this.ruler) return p.art;
    p.ruler = this.ruler;
    const head = words(p.lines.find((l) => /\) -?[\d.]+ /.test(l)) || '');
    const own = Object.create(this);
    own.origin = { x: 0, y: 0, k: 1 };
    own.toCanvas = [1, 0, 0, -1, 0, 0];
    const root = { kind: 'root', items: [] }, artist = new Artist(own, root);
    // Unlike the paths, pictures here are placed from the corner of the canvas.
    own.pictureCanvas = [1, 0, 0, 1, this.ruler[0], -this.ruler[1]];
    artist.plain(p.lines, p.pictures);
    p.art = { items: root.items.map(unwrap), box: head.slice(1, 5).map(Number) };
    return p.art;
  }

  // Named appearances: what they paint, and whether they do anything more.
  styleDefs(lines) {
    let style = null, filter = null, def = null;
    const finish = () => {
      if (!def) return;
      const { st, flags } = def;
      if (def.kind === 'FillStyle' && flags[1]) style.fills.push({ fill: st.fill, gradient: def.gradient, rule: 0 });
      if (def.kind === 'StrokeStyle' && flags[0]) {
        style.strokes.push({ stroke: st.stroke, gradient: def.gradient, lw: st.lw, cap: st.cap, join: st.join, miter: st.miter, dash: st.dash });
        if (filter === 'Adobe Stroke Offset') style.effects = true;
      }
      if (st.opacity !== 1 || st.blend !== 'normal') {
        if (def.kind === 'BlendStyle') { style.opacity = st.opacity; style.blend = st.blend; } else style.effects = true;
      }
      def = null;
    };
    for (const l of lines) {
      const name = /^\((.*)\) \/Name/.exec(l);
      const brush = /^\/GObjRef : (\(.*\)) (\(.*\)) \/PluginObject ; \(Brush\)/.exec(l);
      if (l.startsWith('/KnownStyle')) style = { fills: [], strokes: [], opacity: 1, blend: 'normal', effects: false };
      else if (name && style) this.styles.set(words(l)[0].s, style);
      else if (!style) continue;
      else if (brush) style.brush ||= { name: decodeText(words(brush[1])[0]?.s ?? ''), tool: decodeText(words(brush[2])[0]?.s ?? '') };
      else if (/ \/Filter/.test(l)) {
        filter = words(l)[0]?.s;
        if (!/^(Chain|Stack|Fill|Stroke|Blend) Style Filter$|^Conduit Filter$|^Adobe Stroke Offset$/.test(filter)) style.effects = true;
      } else if (/^0 \/Visible/.test(l)) style.effects = true;
      else if (/^1 \/Bool \(UseEvenOdd\)/.test(l)) style.evenodd = true;
      else {
        const open = /^\/(FillStyle|StrokeStyle|BlendStyle|SimpleStyle) ?: ?(.*)/.exec(l);
        if (open) def = { kind: open[1], artist: new Artist(this, { kind: 'root', items: [] }), flags: [0, 0] };
        if (!def) continue;
        if (l.startsWith('/Def') || l.startsWith('/Paint')) { def.st = def.artist.st; finish(); continue; }
        const rest = open ? open[2] : l;
        if (rest.endsWith(' Xd')) def.flags = rest.split(' ').map(Number);
        else if (rest === 'Bb' || rest.endsWith(' Bb')) def.gradient = true;
        else if (rest) def.artist.line(rest);
      }
    }
  }

  documentData(lines) {
    const end = lines.findIndex((l) => /\(ArtboardArray\)/.test(l));
    if (end < 0) return;
    let point = null, board = {};
    for (const l of lines.slice(0, end)) {
      const p = /^(-?[\d.]+) (-?[\d.]+) \/RealPointRelToROrigin/.exec(l);
      if (p) point = [Number(p[1]), Number(p[2])];
      else if (/\(PositionPoint1\)/.test(l) && point) [board.x0, board.y0] = point;
      else if (/\(PositionPoint2\)/.test(l) && point) [board.x1, board.y1] = point;
      else if (/\/UnicodeString \(Name\)/.test(l)) board.name = decodeText(words(l)[0]?.s ?? '');
      else if (l.startsWith('; ,')) {
        if (board.x1 !== undefined && board.x0 !== undefined) this.boards.push(board);
        board = {};
      }
    }
  }

  textDocument(lines) {
    // Type expanded from a styled original lives in a document of its own.
    this.text = this.textStore(lines, '/AI11TextDocument');
    this.secondText = this.textStore(lines, '/AI11UndoFreeTextDocument');
  }

  textStore(lines, heading) {
    const open = lines.findIndex((l) => l.startsWith(heading));
    if (open < 0) return null;
    const body = [];
    let i = open + 1;
    for (; i < lines.length; i++) {
      const l = lines[i].replace(/^%/, '');
      const end = l.indexOf('~>');
      body.push(end < 0 ? l : l.slice(0, end));
      if (end >= 0) break;
    }
    for (; i < lines.length && !lines[i].startsWith('/AI11'); i++) {
      const r = /^(-?[\d.]+) (-?[\d.]+) \/RulerOrigin/.exec(lines[i]);
      if (r) { this.ruler = [Number(r[1]), Number(r[2])]; break; }
    }
    try {
      return new TextDocument(body.join(''), (...v) => cmyk(this.inks, ...v), rgb);
    } catch (err) {
      console.error(err);
      this.warnings.add('some of its type');
      return null;
    }
  }

  // ---------- pictures ----------

  // Starts compressing a picture; resolves its asset. The same picture used
  // twice is only done once.
  // on: where it goes on the canvas, which says how fine it needs to be.
  encode(pixels, w, h, channels, hasAlpha, on = null) {
    const ppi = this.opening?.maxPpi || 0;
    const fine = ppi && on ? Math.max((Math.hypot(on[0], on[1]) / 72) * ppi / w, (Math.hypot(on[2], on[3]) / 72) * ppi / h) : 1;
    const k = fine > 0 && fine < 0.67 ? fine : 1;
    const key = `${w}x${h}x${channels}:${hash(pixels.color)}:${hasAlpha ? hash(pixels.alpha) : ''}${k < 1 ? `:${k.toFixed(3)}` : ''}`;
    if (this.pictures.has(key)) return this.pictures.get(key);
    const job = this.press.run(pixels, w, h, channels, k);
    this.pictures.set(key, job);
    this.waiting.add(job);
    job.finally(() => this.waiting.delete(job)).catch(() => {});
    return job;
  }

  // ---------- result ----------

  async finish() {
    this.lines.end();
    this.artist?.settle();
    // The pictures still being compressed.
    const jobs = [...this.pictures.values()];
    for (let i = 0; i < jobs.length; i++) {
      await this.report?.('pictures', i, jobs.length);
      await jobs[i].catch(() => {});
    }
    this.built = 0;
    this.toBuild = count(this.root);
    const layers = [];
    for (const l of this.root.items) {
      if (l.kind !== 'layer') continue;
      const objects = [];
      for (const n of l.items.map(unwrap)) await this.emit(n, objects, [], { opacity: l.opacity, blend: l.blend, hidden: false, locked: false });
      layers.push({ name: l.name, visible: l.visible, locked: l.locked, color: l.color, objects });
    }
    const { k } = this.origin, [first] = this.boards;
    const artboards = this.boards.map((b) => ({
      name: b.name || 'Artboard', x: (b.x0 - first.x0) * k, y: (first.y0 - b.y0) * k, width: Math.abs(b.x1 - b.x0) * k, height: Math.abs(b.y0 - b.y1) * k,
    }));
    if (this.missing?.size) this.warnings.add(`linked pictures that aren't where the file says: ${[...this.missing].slice(0, 5).join(', ')}${this.missing.size > 5 ? ` and ${this.missing.size - 5} more` : ''}`);
    // What else Illustrator's data holds, for the extensions' read hooks
    // (formats.js): brush definitions (plugin objects), their artwork, and
    // the brushed paths, drawn expanded in layers unless a hook puts them back.
    const native = { plugins: this.plugins, brushPattern: (name) => this.brushPatternArt(name), brushed: this.brushed };
    return { width: artboards[0].width, height: artboards[0].height, artboards, layers, warnings: this.warnings, inks: this.inks, native };
  }

  // Adds node n to out as our objects.
  async emit(n, out, groups, given) {
    await this.report?.('build', this.built++, this.toBuild);
    const opacity = given.opacity * (n.opacity ?? 1);
    const pass = {
      opacity, blend: n.blend && n.blend !== 'normal' ? n.blend : given.blend,
      hidden: given.hidden || !!n.hidden || n.visible === false, locked: given.locked || !!n.locked,
    };
    const push = (o, inside = groups) => {
      o.opacity = pass.opacity;
      if (BLENDS.includes(pass.blend) && pass.blend !== 'normal') o.blend = pass.blend;
      if (pass.hidden) o.visible = false;
      if (pass.locked) o.locked = true;
      if (inside.length) o.groups = inside;
      out.push(o);
      return o;
    };

    if (n.kind === 'group' || n.kind === 'layer') {
      const items = n.kind === 'layer' ? n.items.map(unwrap) : n.items;
      const clip = n.clipping && items.some((k) => k.kind === 'path' && k.clips);
      const faded = n.kind === 'group' && ((n.opacity ?? 1) < 1 || (n.blend && n.blend !== 'normal'));
      const inside = items.length > 1 || clip || faded || n.mask ? [...groups, uid()] : groups;
      if (inside !== groups) {
        // The group keeps its own opacity and blending, so overlaps inside it don't show.
        if (faded) Object.assign(pass, { opacity: given.opacity, blend: given.blend });
        const look = { ...(n.name && { name: n.name }), ...(faded && { opacity: n.opacity ?? 1 }), ...(faded && BLENDS.includes(n.blend) && n.blend !== 'normal' && { blend: n.blend }) };
        if (n.mask?.invert) look.invert = true;
        if (n.mask?.spill) look.spill = true;
        if (Object.keys(look).length) groupLooks.set(inside[inside.length - 1], look);
      }
      const from = out.length;
      for (const k of items) await this.emit(k, out, inside, pass);
      if (n.brushed?.hex !== undefined) n.brushed.brush.name = pluginName(n.brushed.hex);
      if (n.brushed?.brush.name) {
        const path = [];
        await this.emit({ ...n.brushed.path, opacity: n.brushed.opacity, blend: n.brushed.blend, name: n.name }, path, groups, given);
        if (path.length === 1) this.brushed.push({ objects: out.slice(from), path: path[0], brush: n.brushed.brush });
      }
      if (clip && out.length === from + 1 && out[from].clip) out.pop();   // clips nothing
      if (n.mask && out.length > from) {
        const part = [];
        for (const k of n.mask.items) await this.emit(k, part, inside, { opacity: 1, blend: 'normal', hidden: false, locked: pass.locked });
        for (const o of part) if (!o.clip) out.push({ ...o, mask: true, groups: inside });
      }
      return;
    }

    if (n.kind === 'path') {
      const make = (extra) => {
        const o = newPath([], true, {
          fill: typeof n.fill === 'object' && !n.fill.kind ? 'none' : n.fill, stroke: n.stroke, strokeWidth: n.lw,
          cap: n.cap, join: n.join, miter: Math.max(1, n.miter), dash: n.dash,
        }, n.name || (n.subs.length > 1 ? 'Compound Path' : 'Path'));
        setSubpaths(o, n.subs);
        if (n.rule && n.subs.length > 1) o.rule = 'evenodd';
        return Object.assign(o, extra);
      };
      if (n.clips) {
        // A clip with paint of its own shows as well as clips.
        const o = push(make({ clip: true }));
        o.fill = o.stroke = 'none';
        o.name = n.name || 'Clipping Path';
        o.opacity = 1;
        delete o.blend;
        if (!groups.length) delete o.clip;
        return;
      }
      if (n.fill?.pattern !== undefined) { await this.tile(n, make, out, groups, push, pass); return; }
      push(make());
      return;
    }

    if (n.kind === 'image') {
      let ref = null, box = [0, 0, 1, 1];
      if (n.asset) ({ ref, box } = await n.asset.catch(() => ({ ref: null, box })));
      else if (n.file) {
        ref = await this.link(n.file);
        if (!ref && n.preview) ({ ref, box } = await n.preview());
      }
      const o = newPath(mapNodes([node(0, 0), node(1, 0), node(1, 1), node(0, 1)], applyMatrix(n.m)), true, { fill: 'none', stroke: 'none' }, n.name || 'Image');
      if (ref) o.image = { ref, m: multiply(n.m, [box[2], 0, 0, box[3], box[0], box[1]]) };
      else {
        // Keeps the place of a picture that can't be found.
        o.fill = '#e6e6e6';
        o.stroke = '#999999';
        o.name = n.file ? `Missing: ${n.file.split(/[\\/]/).pop()}` : 'Missing picture';
      }
      push(o);
      return;
    }

    if (n.kind === 'legacy') {
      const text = await this.legacyText(n);
      if (!text) return;
      const o = newPath([], true, { fill: text.paint.fill, stroke: text.paint.stroke, strokeWidth: text.paint.strokeWidth }, n.name || text.content.trim().split('\n')[0].slice(0, 40) || 'Type');
      delete text.paint;
      o.text = text;
      push(o);
      return;
    }

    if (n.kind === 'text') {
      const f = (n.second ? this.secondText : this.text)?.frame(n.story, n.frame);
      if (!f) return;
      if (f.kind === 2) this.warnings.add('type on a path (kept as separate pieces of type)');
      const { x, y, k } = this.origin;
      // The text document measures from the corner of the whole canvas.
      const place = [k, 0, 0, k, (-this.ruler[0] - x) * k, (y - this.ruler[1]) * k];
      const inside = f.pieces.length > 1 ? [...groups, uid()] : groups;
      for (const p of f.pieces) {
        const { text } = await liveText(p, place, f.kind);
        const o = newPath([], true, { fill: p.fill, stroke: p.stroke, strokeWidth: p.strokeWidth * k }, n.name || text.content.trim().split('\n')[0].slice(0, 40) || 'Type');
        o.text = text;
        push(o, inside).opacity = pass.opacity * p.opacity;
      }
    }
  }

  // Legacy type as our obj.text (with its paint as text.paint), or null.
  async legacyText(n) {
    const looks = [];
    let content = '';
    for (const p of n.pieces) {
      content += p.s;
      for (let i = 0; i < p.s.length; i++) looks.push(p.look);
    }
    // The paragraph mark at the end is not part of the wording.
    if (content.endsWith('\n')) { content = content.slice(0, -1); looks.pop(); }
    if (!content) return null;
    const k = this.origin.k, made = new Map();
    const runOf = async (look) => {
      if (made.has(look)) return made.get(look);
      const { missing, ...font } = await fontNamed({ name: look.font });
      const fill = look.mode === 0 || look.mode === 2 || look.mode >= 4 ? look.fill : 'none';
      const stroke = look.mode === 1 || look.mode === 2 ? look.stroke : 'none';
      const run = { ...font, size: look.size * k, tracking: look.tracking, shift: look.shift * k, fill, stroke, strokeWidth: look.lw };
      made.set(look, run);
      return run;
    };
    const list = [];
    for (const look of looks) list.push(await runOf(look));
    const base = list[0];
    const runs = gather(list, base);
    // Illustrator's type space runs up the page; ours down it.
    const m = multiply(this.toCanvas, multiply(n.m, [1, 0, 0, -1, 0, 0]));
    const back = applyMatrix(invert(m));
    const text = {
      content, family: base.family, style: base.style, size: base.size, tracking: base.tracking,
      leading: Math.abs(n.leading * k - base.size * 1.2) < 0.01 ? 0 : n.leading * k,
      align: ['left', 'center', 'right', 'justify', 'justify-all'][n.align] || 'left', w: 0, m, glyphs: [],
      ...(runs && { runs }),
      paint: { fill: base.fill, stroke: base.stroke, strokeWidth: base.strokeWidth },
    };
    const shape = n.shape?.[0];
    if (n.type === 1 && shape?.nodes.length > 2) {
      const nodes = mapNodes(shape.nodes, back);
      const xs = nodes.map((p) => p.x), ys = nodes.map((p) => p.y);
      const box = nodes.length === 4 && nodes.every((p) => p.ix === p.x && p.ox === p.x && p.iy === p.y && p.oy === p.y)
        && nodes.every((p) => [Math.min(...xs), Math.max(...xs)].some((v) => Math.abs(p.x - v) < 0.01) && [Math.min(...ys), Math.max(...ys)].some((v) => Math.abs(p.y - v) < 0.01));
      if (box && Math.abs(Math.min(...xs)) < 0.01 && Math.abs(Math.min(...ys)) < 0.01) text.w = Math.max(...xs);
      else text.area = [{ nodes, closed: true }];
    } else if (n.type === 2 && shape?.nodes.length > 1) {
      const nodes = mapNodes(shape.nodes, back);
      const lengths = segmentLengths(nodes, n.closed), whole = Math.floor(n.start);
      const start = lengths.slice(0, whole).reduce((s, v) => s + v, 0) + (lengths[whole] || 0) * (n.start - whole);
      text.path = { nodes, closed: n.closed, ...(start > 1e-6 && { start }) };
    }
    return text;
  }

  // A pattern fill, as its real tiles clipped to the shape.
  async tile(n, make, out, groups, push, pass) {
    const art = this.patternArt(n.fill.pattern);
    const stroke = n.stroke !== 'none' ? n.stroke : null;
    n = { ...n, stroke: 'none' };
    const [x0, y0, x1, y1] = art?.box || [], w = x1 - x0, h = y1 - y0;
    const shape = Object.assign(make(), { stroke: 'none' });
    const m = multiply(this.toCanvas, n.fill.m.length === 6 ? n.fill.m : [1, 0, 0, 1, 0, 0]);
    let tiles = [];
    if (w > 0 && h > 0) {
      const inv = new DOMMatrix(m).inverse(), b = bounds(shape);
      const c = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => inv.transformPoint({ x, y }));
      const range = (v, lo, size) => [Math.floor((Math.min(...v) - lo) / size), Math.ceil((Math.max(...v) - lo) / size) - 1];
      const [i0, i1] = range(c.map((p) => p.x), x0, w), [j0, j1] = range(c.map((p) => p.y), y0, h);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) <= MAX_TILES) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) tiles.push([i * w, j * h]);
    }
    if (!tiles.length || !art.items.length) {
      this.warnings.add('pattern fills (shown in one colour)');
      push(shape).fill = this.patternColor(n.fill.pattern);
    } else {
      const inside = [...groups, uid()];
      for (const [dx, dy] of tiles) {
        // The tile was drawn with y flipped, so flip it back before placing.
        const move = multiply(multiply(m, [1, 0, 0, 1, dx, dy]), [1, 0, 0, -1, 0, 0]);
        const to = applyMatrix(move), scale = Math.sqrt(Math.abs(move[0] * move[3] - move[1] * move[2]));
        const part = [], nest = [...inside, uid()];
        for (const k of art.items) await this.emit(k, part, nest, { ...pass });
        for (const o of part) {
          o.nodes = mapNodes(o.nodes, to);
          o.strokeWidth *= scale;
          for (const key of ['fill', 'stroke']) if (o[key]?.m) o[key] = { ...o[key], m: multiply(move, o[key].m) };
          if (o.image) o.image.m = multiply(move, o.image.m);
          out.push(o);
        }
      }
      const clip = push(make({ clip: true }), inside);
      clip.fill = clip.stroke = 'none';
      clip.opacity = 1;
      delete clip.blend;
    }
    if (stroke) {
      const line = push(make());
      line.stroke = stroke;
    }
  }

  async link(path) {
    this.links ??= new Map();
    if (!this.links.has(path)) {
      const found = await this.linked?.(path);
      const type = found && { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[path.split('.').pop().toLowerCase()];
      this.links.set(path, type ? addAsset(await blobUrl(new Blob([found], { type }))) : null);
      if (!type) (this.missing ??= new Set()).add(path.split(/[\\/]/).pop());
    }
    return this.links.get(path);
  }
}

function hash(bytes) {
  const n = bytes.length >> 2;
  const v = bytes.byteOffset % 4 ? new Uint32Array(bytes.slice(0, n * 4).buffer) : new Uint32Array(bytes.buffer, bytes.byteOffset, n);
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < n; i++) {
    a = Math.imul(a ^ v[i], 0x01000193);
    b = Math.imul(b + v[i], 0x85ebca6b) ^ (b >>> 13);
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}${bytes.length}`;
}

// A few workers that compress pictures side by side.
class Press {
  constructor() {
    this.jobs = new Map();
    this.next = 0;
    this.workers = Array.from({ length: Math.min(6, Math.max(1, navigator.hardwareConcurrency - 2)) }, () => {
      const w = new Worker(new URL('./picture-worker.js', import.meta.url));
      w.load = 0;   // pixels waiting
      w.onmessage = ({ data }) => {
        const { resolve, reject, size } = this.jobs.get(data.id);
        this.jobs.delete(data.id);
        w.load -= size;
        if (data.url) resolve({ ref: addAsset(data.url), box: data.box }); else reject(new Error(data.error));
      };
      return w;
    });
  }

  // Resolves the new asset's id, and the part of the picture it holds (see the
  // worker). The pixels are handed over, not copied.
  // k: the scale to keep it at, 1 for all of it.
  run({ color, alpha }, w, h, channels, k = 1) {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      const worker = this.workers.reduce((a, b) => (b.load < a.load ? b : a));
      worker.load += w * h;
      this.jobs.set(id, { resolve, reject, size: w * h });
      const job = { id, color, alpha: alpha || null, w, h, channels, k };
      worker.postMessage(job, [...new Set([color.buffer, ...(alpha ? [alpha.buffer] : [])])]);
    });
  }

  close() { for (const w of this.workers) w.terminate(); }
}

// Resolves { width, height, artboards, layers, warnings, inks }, or null when the
// file has no native data to read. linked(path) fetches a linked picture.
// report(part, done, total), awaited, hears how far it has got: part is
// 'scan' (finding the data), 'read' (unpacked bytes), 'pictures' (compressed)
// or 'build' (things made); throwing from it stops the reading.
// opening.maxPpi, which may be set while it reads, is the finest pictures are kept.
export async function importAi(bytes, linked, report, opening = null) {
  // A plain-text .ai (Illustrator 8 and older, or our text form) is all native data.
  const plain = String.fromCharCode(...bytes.subarray(0, 4)) === '%!PS';
  const parts = plain ? [{ bytes, deflated: false }] : await nativeParts(bytes, report && ((done, total) => report('scan', done, total)));
  if (!parts) return null;
  const reader = new Reader(linked);
  reader.report = report;
  reader.opening = opening;
  try {
    await unpack(parts, (chunk) => reader.push(chunk), report && ((done, total) => report('read', done, total)));
    return reader.artist ? await reader.finish() : null;
  } finally {
    reader.press.close();
  }
}
