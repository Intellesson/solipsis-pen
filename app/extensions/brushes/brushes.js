// Brushes: the brush definitions, their cleaning, how a brushed path is
// drawn, and applying and expanding them. brush-geometry.js is the pure
// geometry.
//
// A brushed path carries its whole brush in obj.ext.brush (so it draws the
// same pasted anywhere, and in any export), and the document's own brushes
// are doc.ext.brushes; the Brushes panel lists the default set, then those.
// A document brush with a default's id is the default as edited. Both are
// replaced, never changed in place. Without this extension the path draws
// as its ordinary stroke and the brush data stays.
//
// An image brush's picture is one of the document's pictures (assets), named
// by the brush's ref, so the brush stays plain data; doc.js pictureRefs()
// keeps a picture extension data names by "ref" when saving, and tabs.js when
// tidying. For .ai and Expand Appearance an image-brushed stroke is one
// picture, drawn from the strips beforehand (the ready hook, rasterFor()).

import { ed, changed, checkpoint, selectedObjects, select, flash } from '/js/editor.js';
import { newPath, findObject, groupLooks, uid, isArt, assets, addAsset, eachObject } from '/js/doc.js';
import { subpaths, setSubpaths, ellipseNodes, rectNodes } from '/js/geometry.js';
import { objectMarkup } from '/js/markup.js';
import { pngOf, blobUrl } from '/js/raster.js';
import { brushPaths, pathD, artFrom, track, imageSlices, BRISTLE_SHAPES } from './brush-geometry.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const KINDS = ['calligraphic', 'scatter', 'art', 'pattern', 'bristle', 'image'];
export const KIND_NAMES = { calligraphic: 'Calligraphic Brush', scatter: 'Scatter Brush', art: 'Art Brush', pattern: 'Pattern Brush', bristle: 'Bristle Brush', image: 'Image Brush' };
export const SHAPE_NAMES = { 'round-point': 'Round Point', 'round-blunt': 'Round Blunt', 'round-curve': 'Round Curve', 'round-angle': 'Round Angle', 'flat-point': 'Flat Point', 'flat-blunt': 'Flat Blunt', 'flat-curve': 'Flat Curve', 'flat-angle': 'Flat Angle', fan: 'Fan' };
export const TILES = ['side', 'outer', 'inner', 'start', 'end'];

// ---------- the default set ----------

const poly = (pts) => ({ closed: true, pts: pts.flatMap(([x, y]) => [x, y, x, y, x, y]) });
const shape = (subs, fill = '#000000') => ({ subs, fill, stroke: 'none', sw: 0 });
const ellipse = (cx, cy, rx, ry) => ({ closed: true, pts: ellipseNodes(cx, cy, rx, ry).flatMap((n) => [n.x, n.y, n.ix, n.iy, n.ox, n.oy]) });
const star = (r, k = 0.45) => poly(Array.from({ length: 10 }, (_, i) => {
  const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? r * k : r;
  return [r + q * Math.cos(a), q * Math.sin(a)];
}));

export const DEFAULTS = [
  { id: 'round-3', name: '3 pt. Round', kind: 'calligraphic', angle: 0, roundness: 100, size: 3 },
  { id: 'flat-5', name: '5 pt. Flat', kind: 'calligraphic', angle: 45, roundness: 25, size: 5 },
  {
    id: 'tapered', name: 'Tapered Stroke', kind: 'art', colorize: 'tints', stretch: 'stretch', width: 100, flipAlong: false, flipAcross: false,
    art: { w: 100, h: 4, paths: [shape([{ closed: true, pts: [0, 0, 0, 0, 30, -2, 100, 0, 70, -2, 70, 2] }])] },
  },
  {
    id: 'arrow', name: 'Arrow', kind: 'art', colorize: 'tints', stretch: 'stretch', width: 100, flipAlong: false, flipAcross: false,
    art: { w: 60, h: 8, paths: [shape([poly([[0, -1], [48, -1], [48, -4], [60, 0], [48, 4], [48, 1], [0, 1]])])] },
  },
  {
    id: 'dots', name: 'Dots', kind: 'scatter', colorize: 'tints', art: { w: 4, h: 4, paths: [shape([ellipse(2, 0, 2, 2)])] },
    size: [70, 130], spacing: [120, 180], scatter: [-80, 80], rotation: [0, 0], relative: 'path', seed: 7,
  },
  {
    id: 'stars', name: 'Stars', kind: 'scatter', colorize: 'tints', art: { w: 10, h: 10, paths: [shape([star(5)])] },
    size: [50, 120], spacing: [90, 150], scatter: [-100, 100], rotation: [-180, 180], relative: 'path', seed: 11,
  },
  {
    id: 'rope', name: 'Rope', kind: 'pattern', colorize: 'tints', scale: 100, fit: 'stretch', flipAlong: false, flipAcross: false,
    tiles: { side: { w: 6, h: 6, paths: [shape([poly([[0, 3], [3, -3], [5.2, -3], [2.2, 3]])])] } },
  },
  {
    id: 'double-line', name: 'Double Line', kind: 'pattern', colorize: 'tints', scale: 100, fit: 'stretch', flipAlong: false, flipAcross: false,
    tiles: {
      side: { w: 10, h: 6, paths: [shape([poly([[0, -3], [10, -3], [10, -2], [0, -2]]), poly([[0, 2], [10, 2], [10, 3], [0, 3]])])] },
      outer: { w: 6, h: 6, paths: [shape([poly([[0, -3], [6, -3], [6, 3], [5, 3], [5, -2], [0, -2]]), poly([[0, 2], [1, 2], [1, 3], [0, 3]])])] },
      inner: { w: 6, h: 6, paths: [shape([poly([[0, 3], [6, 3], [6, -3], [5, -3], [5, 2], [0, 2]]), poly([[0, -3], [1, -3], [1, -2], [0, -2]])])] },
    },
  },
];

// ---------- cleaning (files are untrusted) ----------

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[\w-]{1,64}$/;
const numIn = (v, lo, hi, d) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const paint = (v) => (v === 'none' || (typeof v === 'string' && HEX.test(v)) ? v.toLowerCase() : 'none');
const range = (v, lo, hi, d) => {
  if (!Array.isArray(v) || v.length !== 2) return d;
  const a = numIn(v[0], lo, hi, d[0]), b = numIn(v[1], lo, hi, d[1]);
  return a <= b ? [a, b] : [b, a];
};

export function cleanArt(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.paths)) return null;
  const w = numIn(v.w, 0.001, 1e5, 0), h = numIn(v.h, 0.001, 1e5, 0);
  if (!(w > 0.001) || !(h > 0)) return null;
  let budget = 120000;
  const paths = v.paths.slice(0, 500).map((p) => {
    if (!p || !Array.isArray(p.subs)) return null;
    const subs = p.subs.slice(0, 500).map((sp) => {
      if (!sp || !Array.isArray(sp.pts) || sp.pts.length < 6 || sp.pts.length % 6) return null;
      if ((budget -= sp.pts.length) < 0) return null;
      if (!sp.pts.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6)) return null;
      return { closed: !!sp.closed, pts: sp.pts.slice() };
    }).filter(Boolean);
    if (!subs.length) return null;
    return { subs, fill: paint(p.fill), stroke: paint(p.stroke), sw: numIn(p.sw, 0, 1000, 0), ...(p.rule === 'evenodd' && { rule: 'evenodd' }) };
  }).filter(Boolean);
  return paths.length ? { w, h, paths } : null;
}

export function cleanBrush(v) {
  if (!v || typeof v !== 'object' || !ID.test(v.id) || !KINDS.includes(v.kind)) return undefined;
  const out = { id: v.id, name: String(v.name || KIND_NAMES[v.kind]).slice(0, 60), kind: v.kind, colorize: oneOf(v.colorize, ['none', 'tints'], 'none') };
  if (v.kind === 'calligraphic') {
    Object.assign(out, { angle: numIn(v.angle, -180, 180, 0), roundness: numIn(v.roundness, 0, 100, 100), size: numIn(v.size, 0, 1296, 3) });
  } else if (v.kind === 'bristle') {
    Object.assign(out, {
      shape: oneOf(v.shape, BRISTLE_SHAPES, 'round-point'), size: numIn(v.size, 1, 10, 3), length: numIn(v.length, 25, 300, 150),
      density: numIn(v.density, 1, 100, 20), thickness: numIn(v.thickness, 1, 100, 50), opacity: numIn(v.opacity, 1, 100, 75),
      stiffness: numIn(v.stiffness, 1, 100, 50), seed: Math.floor(numIn(v.seed, 0, 2 ** 31, 1)),
    });
  } else if (v.kind === 'image') {
    if (!ID.test(v.ref)) return undefined;
    Object.assign(out, {
      ref: v.ref, w: numIn(v.w, 0.01, 1e5, 10), h: numIn(v.h, 0.01, 1e5, 10), width: numIn(v.width, 1, 1000, 100),
      fit: oneOf(v.fit, ['stretch', 'proportional', 'tile'], 'stretch'), flipAlong: !!v.flipAlong, flipAcross: !!v.flipAcross,
    });
  } else if (v.kind === 'pattern') {
    const tiles = {};
    for (const k of TILES) { const a = v.tiles && cleanArt(v.tiles[k]); if (a) tiles[k] = a; }
    if (!Object.keys(tiles).length) return undefined;
    Object.assign(out, { tiles, scale: numIn(v.scale, 1, 10000, 100), fit: oneOf(v.fit, ['stretch', 'space'], 'stretch'), flipAlong: !!v.flipAlong, flipAcross: !!v.flipAcross });
  } else {
    const art = cleanArt(v.art);
    if (!art) return undefined;
    out.art = art;
    if (v.kind === 'art') {
      Object.assign(out, { stretch: oneOf(v.stretch, ['stretch', 'proportional', 'guides'], 'stretch'), width: numIn(v.width, 1, 1000, 100), flipAlong: !!v.flipAlong, flipAcross: !!v.flipAcross });
      if (out.stretch === 'guides') out.guides = [numIn(v.guides?.[0], 0, art.w, 0), numIn(v.guides?.[1], 0, art.w, 0)];
    }
    else {
      Object.assign(out, {
        size: range(v.size, 1, 1000, [100, 100]), spacing: range(v.spacing, 1, 10000, [100, 100]),
        scatter: range(v.scatter, -1000, 1000, [0, 0]), rotation: range(v.rotation, -360, 360, [0, 0]),
        relative: oneOf(v.relative, ['path', 'page'], 'path'), seed: Math.floor(numIn(v.seed, 0, 2 ** 31, 1)),
      });
    }
  }
  return out;
}

export const cleanBrushes = (v) => (Array.isArray(v) ? v.slice(0, 500).map(cleanBrush).filter(Boolean) : undefined);

// ---------- the list ----------

const docBrushes = (doc = ed.doc) => doc.ext?.brushes || [];

// The defaults (as edited in this document), then the document's own.
export function brushList(doc = ed.doc) {
  const own = docBrushes(doc);
  return [...DEFAULTS.map((d) => own.find((b) => b.id === d.id) || d), ...own.filter((b) => !DEFAULTS.some((d) => d.id === b.id))];
}
export const brushById = (id, doc = ed.doc) => brushList(doc).find((b) => b.id === id) || null;
export const isDefault = (id) => DEFAULTS.some((d) => d.id === id);

// Replaces the document's own brush list (one undo step, the caller's).
function setDocBrushes(list) {
  const { brushes, ...rest } = ed.doc.ext || {};
  const ext = list.length ? { ...rest, brushes: list } : rest;
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}

// ---------- drawing ----------

// What a brush draws, per object, kept while its nodes, stroke and brush stay
// the same: by reference first, then by a JSON key (undo makes new copies).
const cache = new Map();
const baseOf = (stroke) => (typeof stroke === 'string' ? (HEX.test(stroke) ? stroke : null) : stroke?.stops?.[0]?.[1] || null);

export function brushedPaths(obj) {
  const b = obj.ext.brush;
  let c = cache.get(obj.id);
  if (c && c.nodes === obj.nodes && c.brush === b && c.sw === obj.strokeWidth && c.stroke === obj.stroke && c.subs === obj.subs && c.closed === obj.closed) return c;
  const key = JSON.stringify([obj.nodes, obj.subs, obj.closed, obj.strokeWidth, obj.stroke, b]);
  if (!c || c.key !== key) {
    const subs = subpaths(obj).map((s) => ({ nodes: s.nodes, closed: s.closed }));
    const paths = brushPaths(subs, b, obj.strokeWidth, baseOf(obj.stroke));
    const slices = b.kind === 'image' ? subs.flatMap((s) => (s.nodes.length > 1 ? imageSlices(track(s.nodes, s.closed), b, obj.strokeWidth).slices : [])) : null;
    if (cache.size > 3000) cache.clear();
    c = { key, paths, slices, html: null, raster: null };
  }
  Object.assign(c, { nodes: obj.nodes, brush: b, sw: obj.strokeWidth, stroke: obj.stroke, subs: obj.subs, closed: obj.closed });
  cache.set(obj.id, c);
  return c;
}
export const forgetDrawings = () => cache.clear();

// Whether obj is a path a brush can be on.
export const brushable = (o) => !o.text && !o.image && !o.mesh && isArt(o) && o.nodes.length > 0;
const brushOf = (obj) => (obj.ext?.brush && KINDS.includes(obj.ext.brush.kind) ? obj.ext.brush : null);
const shows = (obj) => brushOf(obj) && brushable(obj) && obj.stroke !== 'none' && obj.strokeWidth > 0 && (obj.ext.brush.kind !== 'image' || assets.has(obj.ext.brush.ref));

// An image brush's strips as markup: the picture once (its address left as
// URL_MARK, put in at each drawing), then each strip as a use of it, clipped
// to its piece. ids start with key, which must be unique on the page.
const URL_MARK = '\u0000picture\u0000';
export function sliceMarkup(key, slices) {
  const id = `bi-${key}`, n4 = (v) => String(Math.round(v * 1e4) / 1e4);
  const quad = (q) => `M${q.map(([x, y]) => `${n4(x)} ${n4(y)}`).join('L')}Z`;
  return `<defs><image id="${id}" href="${URL_MARK}" width="1" height="1" preserveAspectRatio="none"/>${slices.map((s, i) => `<clipPath id="${id}-${i}"><path d="${quad(s.quad)}"/></clipPath>`).join('')}</defs>`
    + slices.map((s, i) => `<g clip-path="url(#${id}-${i})"><use href="#${id}" transform="matrix(${s.m.map(n4).join(' ')})"/></g>`).join('');
}
export const withPicture = (html, url) => html.split(URL_MARK).join(esc(url || ''));

const n2 = (v) => String(Math.round(v * 1e4) / 1e4);
// The renderer: the fill as usual, then the brush's artwork in place of the stroke.
export function brushMarkup(obj, { d, extra, picture }) {
  if (!shows(obj)) return null;
  const c = brushedPaths(obj);
  if (c.html === null && c.slices?.length) c.html = sliceMarkup(obj.id, c.slices);
  else if (c.html === null) {
    const strokePaint = baseOf(obj.stroke) || '#000000';
    const p = (v) => (v === 'stroke' ? strokePaint : v);
    c.html = c.paths.map((q) => {
      const dd = pathD(q.subs);
      if (!dd) return '';
      let a = `fill="${esc(p(q.fill))}"`;
      if (q.rule) a += ` fill-rule="${q.rule}"`;
      if (q.stroke !== 'none' && q.sw > 0) a += ` stroke="${esc(p(q.stroke))}" stroke-width="${n2(q.sw)}"`;
      if (q.cap) a += ` stroke-linecap="${q.cap}" stroke-linejoin="round"`;
      if (q.opacity < 1) a += ` opacity="${n2(q.opacity)}"`;
      return `<path d="${dd}" ${a}/>`;
    }).join('');
  }
  const html = obj.ext.brush.kind === 'image' ? withPicture(c.html, (picture || ((r) => assets.get(r)))(obj.ext.brush.ref)) : c.html;
  const fill = obj.fill === 'none' ? '' : objectMarkup({ ...obj, ext: undefined, stroke: 'none', opacity: 1, blend: null }, d);
  const opacity = obj.opacity < 1 ? ` opacity="${n2(obj.opacity)}"` : '';
  const blend = obj.blend ? ` style="mix-blend-mode:${esc(obj.blend)}"` : '';
  return `<g${opacity}${blend}${extra}>${fill}${html}</g>`;
}

// A brushed path as plain objects: its fill, then the brush's paths
// (render.object's art, for .ai and Expand Appearance). null when no brush
// shows. Bristles keep their own opacity (out.partOpacity says so); an image
// brush gives one picture, once rasterFor() has drawn it (null before).
export function brushArt(obj) {
  if (!shows(obj)) return null;
  const c = brushedPaths(obj);
  if (c.slices?.length && !(c.raster && assets.has(c.raster.ref))) return null;
  const out = [];
  const base = { opacity: 1, visible: obj.visible, locked: obj.locked };
  if (obj.fill !== 'none') {
    const { ext, stroke, ...rest } = obj;
    out.push({ ...structuredClone(rest), ...base, id: uid(), stroke: 'none', strokeWidth: 0 });
  }
  if (c.raster) {
    const { ref, x, y, w, h } = c.raster;
    const o = newPath(rectNodes(x, y, w, h), true, { fill: 'none', stroke: 'none' }, obj.ext.brush.name);
    o.image = { ref, m: [w, 0, 0, h, x, y] };
    out.push(Object.assign(o, base));
    return out;
  }
  for (const q of c.paths) {
    const pnt = (v) => (v === 'stroke' ? structuredClone(obj.stroke) : v);
    const o = newPath([], true, { fill: pnt(q.fill), stroke: pnt(q.stroke), strokeWidth: q.sw || 1 }, q.subs.length > 1 ? 'Compound Path' : 'Path');
    setSubpaths(o, q.subs.map((s) => ({ nodes: s.nodes.map((n) => ({ ...n })), closed: s.closed })));
    if (q.rule) o.rule = q.rule;
    Object.assign(o, base);
    if (q.cap) Object.assign(o, { cap: q.cap, join: 'round' });
    if (q.opacity < 1) o.opacity = q.opacity;
    if (o.nodes.length) out.push(o);
  }
  if (obj.ext.brush.kind === 'bristle') out.partOpacity = true;
  return out;
}

// An image-brushed stroke drawn as one picture (a PNG at about the picture's
// own resolution, at most 4096 pixels a side), kept with what it draws.
export async function rasterFor(obj) {
  if (!shows(obj) || obj.ext.brush.kind !== 'image') return;
  const c = brushedPaths(obj), b = obj.ext.brush;
  if ((c.raster && assets.has(c.raster.ref)) || !c.slices.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of c.slices) for (const [x, y] of s.quad) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const w = x1 - x0, h = y1 - y0;
  if (!(w > 0 && h > 0)) return;
  const img = new Image();
  img.src = assets.get(b.ref);
  await img.decode().catch(() => {});
  const across = c.slices.length ? Math.hypot(c.slices[0].m[2], c.slices[0].m[3]) : 1;
  const k = Math.min(Math.max(1, (img.naturalHeight || across) / across, 2), 4096 / Math.max(w, h));
  const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${x0} ${y0} ${w} ${h}">${withPicture(sliceMarkup('r', c.slices), assets.get(b.ref))}</svg>`;
  const url = await blobUrl(new Blob([await pngOf(svg, W, H)], { type: 'image/png' }));
  c.raster = { ref: addAsset(url), x: x0, y: y0, w, h };
}

// What exports wait for: every image-brushed stroke drawn as a picture.
export async function brushesReady(doc) {
  for (const [o] of eachObject(doc)) if (o.ext?.brush?.kind === 'image') await rasterFor(o);
}

// ---------- applying ----------

export const brushedSelection = () => selectedObjects().filter(brushable);

// Puts brush b on the selected paths' strokes (or takes it off, b null).
// A path with no stroke gets the current stroke colour, or black.
export function applyBrush(b, objs = brushedSelection()) {
  if (!objs.length) return false;
  checkpoint();
  for (const o of objs) {
    if (b) {
      o.ext = { ...(o.ext || {}), brush: b };
      if (o.stroke === 'none') o.stroke = ed.style.stroke !== 'none' ? ed.style.stroke : '#000000';
      if (!(o.strokeWidth > 0)) o.strokeWidth = 1;
    } else if (o.ext?.brush) {
      const { brush, ...rest } = o.ext;
      if (Object.keys(rest).length) o.ext = rest; else delete o.ext;
    }
  }
  changed();
  return true;
}

// Edits a brush: in the document's list, and on every path that has it.
export function saveBrush(b) {
  checkpoint();
  const own = docBrushes();
  const at = own.findIndex((x) => x.id === b.id);
  setDocBrushes(at >= 0 ? own.map((x, i) => (i === at ? b : x)) : [...own, b]);
  for (const layer of ed.doc.layers) for (const o of layer.objects) if (o.ext?.brush?.id === b.id) o.ext = { ...o.ext, brush: b };
  changed();
}

// Adds brushes to the document's list (from a library), one undo step.
export function saveBrushes(list) {
  if (!list.length) return;
  checkpoint();
  setDocBrushes([...docBrushes(), ...list]);
  changed();
}

// Takes a brush out of the document. A default only loses its edits.
export function deleteBrush(id) {
  const own = docBrushes();
  if (!own.some((b) => b.id === id)) return false;
  checkpoint();
  setDocBrushes(own.filter((b) => b.id !== id));
  changed();
  return true;
}

export const newBrushId = () => `brush-${uid().slice(0, 8)}`;

// An image brush's picture: the selected picture object's (at its size on
// the canvas), else null.
export function pictureFromSelection() {
  const o = selectedObjects().find((x) => x.image && assets.has(x.image.ref));
  if (!o) return null;
  const m = o.image.m;
  return { ref: o.image.ref, w: Math.hypot(m[0], m[1]), h: Math.hypot(m[2], m[3]) };
}

// An image brush's picture from a file (PNG, JPEG, GIF or WebP), at its size
// at 72 ppi but at most 24 pt high. null if it isn't a picture.
const PICTURES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export async function pictureFromFile(name, bytes) {
  const type = PICTURES[String(name).split('.').pop().toLowerCase()];
  if (!type) return null;
  const url = await blobUrl(new Blob([bytes], { type }));
  const img = new Image();
  img.src = url;
  await img.decode();
  const k = Math.min(1, 24 / img.naturalHeight);
  return { ref: addAsset(url), w: img.naturalWidth * k, h: img.naturalHeight * k };
}

// The selected artwork as a brush's art: its paths, with solid paint (a
// gradient gives its first colour).
export function artFromSelection() {
  const objs = selectedObjects().filter((o) => !o.text && !o.image && isArt(o) && o.nodes.length > 1 && o.visible !== false);
  const solid = (v) => (typeof v === 'string' ? v : baseOf(v) || 'none');
  return artFrom(objs.map((o) => ({
    subs: subpaths(o).map((s) => ({ nodes: s.nodes, closed: s.closed })),
    fill: solid(o.fill), stroke: solid(o.stroke), sw: o.stroke === 'none' ? 0 : o.strokeWidth, rule: o.rule,
  })));
}

// ---------- Expand Appearance ----------

// Brushed paths become their artwork: a group named after the path, in its
// place, with its opacity and blending.
export async function expandAppearance(objs = selectedObjects()) {
  for (const o of objs) await rasterFor(o);
  const list = objs.filter((o) => brushArt(o));
  if (!list.length) { flash('Select a path with a brush stroke to expand.'); return false; }
  checkpoint();
  const ids = [];
  for (const obj of list) {
    const f = findObject(ed.doc, obj.id);
    if (!f) continue;
    const parts = brushArt(obj), g = uid();
    groupLooks.set(g, { name: obj.name && obj.name !== 'Path' ? obj.name : `${obj.ext.brush.name}`, ...(obj.opacity < 1 && { opacity: obj.opacity }), ...(obj.blend && { blend: obj.blend }) });
    for (const p of parts) p.groups = [...(obj.groups || []), g];
    f.layer.objects.splice(f.index, 1, ...parts);
    ids.push(...parts.map((p) => p.id));
  }
  select(ids);
  changed();
  return true;
}
