// The document model. A document is plain JSON: artboards (the pages,
// { id, name, x, y, width, height }, one of them active) and a stack of layers (index 0 is the bottom), each holding a stack of path
// objects (index 0 is the bottom). See geometry.js for the node format.
//
// A document in Print Pages (app/extensions/print-pages) also has doc.pdf, its page setup and export
// settings, and its artboards may carry: parent (a parent page, whose artwork
// shows on the pages that name it in uses), mirror (a parent that swaps sides
// on left-hand pages), overflow (the one board for spare artwork) and section
// ({ start, style, prefix }: page numbering starts afresh here). Section and
// number (a page's own choice about its automatic page number, see
// doc.pageNumbers below) are kept in artboard documents too.
//
// Optional parts of an object:
//   subs    compound path: [{ n, closed }] per subpath (geometry.js)
//   rule    'evenodd' when holes follow that fill rule
//   groups  ids of the groups it is in, outermost first. Members of a group
//           sit next to each other in one layer.
//   clip    true: this path clips the rest of its innermost group
//   mask    true: part of the opacity mask of its innermost group
//   text    live type: { content, family, style, size, leading, tracking,
//           align, w, m }. The nodes are its outlines, remade by type.js.
//           runs holds the characters that differ from that (runs.js).
//           path ({ nodes, closed, start }) is a path the type runs along,
//           h how tall that box is (absent: as tall as its lines),
//           area ([{ nodes }]) a shape it fills, vertical true for columns.
//           indentLeft/Right/First, spaceBefore/After space its paragraphs;
//           cs (also a run key) and ps name its character and paragraph
//           styles (type-styles); ot (also a run key) its OpenType
//           features (ot-features.js). tabs are its tab stops
//           (tab-stops.js, the Tabs panel).
//           page and pages are what its page number markers currently read
//           (Print Pages keeps them right).
//   mesh    a gradient mesh: { cols, rows, pts } (mesh.js)
//   image   { ref, m }: a picture in `assets`; m maps the unit square onto the
//           canvas and the nodes are its frame.
//   trace   on a picture: it is an Image Trace tracing, with these settings
//           (trace-core.js cleanTrace). Drawn as its traced shapes (trace.js).
//   blend   a CSS blend mode
//   widths  width points of a variable width stroke: [{ t, l, r }] (width.js)
// A group's look (groupLooks) may hold blendSteps (a live blend, blend.js),
// repeat (Object > Repeat, repeat.js) or envelope (Envelope Distort, envelope.js).
// fill and stroke are 'none', '#rrggbb' or a gradient { kind, m, stops }, where
// m maps the unit gradient onto the canvas: linear runs from (0,0) to (1,0),
// radial is the unit circle. stops are [offset, '#rrggbb', alpha].
//
// doc.inks ({ rrggbb: [c, m, y, k] }, values 0..1) holds the CMYK numbers of
// the colours that have them: what the user typed in CMYK, or what an
// Illustrator file said. Colours not in it are RGB. See ink.js.
//
// doc.swatches is the Swatches panel's list (swatches.js), only there once the
// default set has been changed. doc.print holds the print settings
// (print-layout.js), once File > Print has kept some. Both are replaced, never
// changed in place.
//
// Extensions keep their data under `ext`, by key, on an object (obj.ext), a
// group's look (looks[g].ext) or the document (doc.ext). Each key's cleaner
// (registry.js docData) decides what of it stays; a key no extension here
// claims is kept as plain JSON, so a document keeps the data of extensions
// this copy of the app doesn't have. An object carrying extension data still
// has its nodes (or a group its members), which is what shows without the
// extension. Like everything else, ext values are replaced, never changed in place.

import { pruneInks } from './ink.js';
import { cleanTrace } from './trace-core.js';
import { cleanRepeat, GUIDE as REPEAT_GUIDE } from './repeat.js';
import { cleanEnvelope, GUIDE as ENVELOPE_GUIDE } from './envelope.js';
import { cleanPrint } from './print-layout.js';
import { cleanFeatures } from './ot-features.js';
import { cleanTabs } from './tab-stops.js';
import * as brand from './brand.js';
import { docData } from './registry.js';

// Extension data under `ext` (see above). A cleaner that throws drops its key.
// For doc.ext, a cleaner also gets the cleaned document (its layers and
// objects), so it can drop what refers to objects that are gone.
const EXT_KEY = /^[a-z][a-z0-9-]{0,60}$/;
function extData(v, doc) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  for (const [k, val] of Object.entries(v).slice(0, 50)) {
    if (!EXT_KEY.test(k)) continue;
    const clean = docData.get(k);
    let kept;
    try {
      kept = clean ? clean(val, doc) : plainJson(val);
    } catch (err) {
      console.error(`Dropped the ${k} data of an object:`, err);
      kept = undefined;
    }
    if (kept !== undefined) out[k] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}
// doc with its extension data cleaned by the cleaners registered now: a
// session carried across a reload kept data no extension claimed as plain
// JSON, and the extension that claims it may have been turned on since.
// Objects and looks whose data comes out the same are kept as they are.
export function recleanExt(doc, looks) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fresh = (o) => {
    if (!o?.ext) return o;
    const ext = extData(o.ext, doc);
    if (same(ext, o.ext)) return o;
    const { ext: _, ...rest } = o;
    return ext ? { ...rest, ext } : rest;
  };
  let out = doc;
  if (doc.ext) {
    const ext = extData(doc.ext, doc);
    if (!same(ext, doc.ext)) { const { ext: _, ...rest } = doc; out = ext ? { ...rest, ext } : rest; }
  }
  const layers = out.layers.map((l) => {
    const objects = l.objects.map(fresh);
    return objects.some((o, i) => o !== l.objects[i]) ? { ...l, objects } : l;
  });
  if (layers.some((l, i) => l !== out.layers[i])) out = { ...out, layers };
  if (looks) for (const [k, v] of looks) { const n = fresh(v); if (n !== v) looks.set(k, n); }
  return out;
}

// A copy that is plain JSON and not huge, or undefined.
function plainJson(v) {
  const text = JSON.stringify(v);
  return text !== undefined && text.length <= 1_000_000 ? JSON.parse(text) : undefined;
}

// A document says what it is in `format`: the brand's id, or a former one.
export const FORMAT = brand.ID;
export const VERSION = 2;   // 1 had a single artboard at 0, 0

export const uid = () => crypto.randomUUID();

export function newDocument(width = 1920, height = 1080) {
  const layer = newLayer('Layer 1');
  const board = newBoard(width, height);
  return { format: FORMAT, version: VERSION, artboards: [board], activeArtboard: board.id, layers: [layer], activeLayer: layer.id };
}

export const newBoard = (width, height, name = 'Artboard 1', x = 0, y = 0) => ({ id: uid(), name, x, y, width, height });
export const activeBoard = (doc) => doc.artboards.find((b) => b.id === doc.activeArtboard) || doc.artboards[0];

export function newLayer(name) {
  return { id: uid(), name, visible: true, locked: false, objects: [] };
}
// A layer's colour in the Layers panel: its own (color, '#rrggbb'), else by its
// place, in Illustrator's order.
export const LAYER_COLORS = ['#4f80ff', '#ff4f4f', '#4fff4f', '#4f4fff', '#ffff4f', '#ff4fff', '#4fffff', '#808080', '#ff8f1f'];
export const layerColor = (doc, layer) => layer.color || LAYER_COLORS[Math.max(0, doc.layers.indexOf(layer)) % LAYER_COLORS.length];
// Before layers are put in another order: each keeps the colour it shows.
export function keepLayerColors(doc) { doc.layers.forEach((l) => { l.color = layerColor(doc, l); }); }
// The first colour no layer has, for a new one.
export function freshColor(doc) {
  const used = new Set(doc.layers.map((l) => layerColor(doc, l)));
  return LAYER_COLORS.find((c) => !used.has(c)) || LAYER_COLORS[doc.layers.length % LAYER_COLORS.length];
}

export const CAPS = ['butt', 'round', 'square'];
export const JOINS = ['miter', 'round', 'bevel'];
export const BLENDS = [
  'normal', 'darken', 'multiply', 'color-burn', 'lighten', 'screen', 'color-dodge', 'overlay', 'soft-light',
  'hard-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];
export const STROKE_ALIGNS = ['center', 'inside', 'outside'];
export const STYLE_KEYS = [
  'fill', 'stroke', 'strokeWidth', 'cap', 'join', 'miter', 'dash',
  'strokeAlign', 'dashAlign', 'arrowStart', 'arrowEnd', 'arrowStartScale', 'arrowEndScale', 'arrowAlign',
];
export const DEFAULT_STYLE = {
  fill: '#ffffff', stroke: '#000000', strokeWidth: 1, cap: 'butt', join: 'miter', miter: 10, dash: [],
  strokeAlign: 'center', dashAlign: 'exact', arrowStart: 'none', arrowEnd: 'none',
  arrowStartScale: 100, arrowEndScale: 100, arrowAlign: 'beyond',
};
const ARROW_NAME = /^(none|arrow|open|concave|half|circle|dot|square|diamond|bar)$/;

// The Stroke panel's extras (strokes.js) of a stored object.
function strokeExtras(o) {
  const arrow = (v) => (ARROW_NAME.test(v) ? v : 'none');
  const scale = (v) => Math.min(1000, Math.max(1, finite(v, 100)));
  return {
    strokeAlign: STROKE_ALIGNS.includes(o?.strokeAlign) ? o.strokeAlign : 'center',
    dashAlign: o?.dashAlign === 'corners' ? 'corners' : 'exact',
    arrowStart: arrow(o?.arrowStart),
    arrowEnd: arrow(o?.arrowEnd),
    arrowStartScale: scale(o?.arrowStartScale),
    arrowEndScale: scale(o?.arrowEndScale),
    arrowAlign: o?.arrowAlign === 'tip' ? 'tip' : 'beyond',
  };
}

// Just the style of an object (or of ed.style), as a separate copy.
export const styleOf = (o) => structuredClone(Object.fromEntries(STYLE_KEYS.map((k) => [k, o[k] ?? DEFAULT_STYLE[k]])));

// Pictures used by image objects, as data URLs. Kept out of the document so
// that undo snapshots stay small; serialize() adds the ones in use.
export const assets = new Map();
export function addAsset(url) {
  for (const [ref, u] of assets) if (u === url) return ref;
  const ref = uid();
  assets.set(ref, url);
  return ref;
}

// How a group looks as a whole, by group id: { name, opacity, blend, invert,
// spill }, each optional. invert and spill describe its opacity mask: light and
// dark swapped, and artwork beyond the mask left showing. A look never changes
// once made (see restyleGroup in structure.js), so undo has nothing to keep.
export const groupLooks = new Map();

// Artwork that shows, rather than shaping how the rest of its group does: not
// a clipping path or mask, nor the unpainted guide of a repeat or an envelope
// (painting one would break it).
const isGuidePath = (o) => (o.name === REPEAT_GUIDE || o.name === ENVELOPE_GUIDE) && o.fill === 'none' && o.stroke === 'none' && !!o.groups?.length;
export const isArt = (o) => !o.clip && !o.mask && !isGuidePath(o);

export function newPath(nodes, closed, style, name = 'Path') {
  return {
    id: uid(),
    type: 'path',
    name,
    nodes,
    closed,
    ...styleOf(style),
    opacity: 1,
    visible: true,
    locked: false,
  };
}

export function* eachObject(doc) {
  for (const layer of doc.layers) for (const obj of layer.objects) yield [obj, layer];
}

// Where objects were last found: id -> { list, index }. Only a hint, checked
// each time, so that looking up the same few objects many times a frame
// doesn't go through a book's thousands.
const spots = new Map();
export function findObject(doc, id) {
  if (!id) return null;
  const spot = spots.get(id), at = spot && doc.layers.find((l) => l.objects === spot.list);
  if (at && spot.list[spot.index]?.id === id) return { layer: at, index: spot.index, obj: spot.list[spot.index] };
  // From the top down: what is being drawn or edited is mostly there.
  for (let k = doc.layers.length - 1; k >= 0; k--) {
    const layer = doc.layers[k], list = layer.objects;
    for (let index = list.length - 1; index >= 0; index--) {
      if (list[index].id !== id) continue;
      if (spots.size > 2000) spots.clear();
      spots.set(id, { list, index });
      return { layer, index, obj: list[index] };
    }
  }
  spots.delete(id);
  return null;
}

export const isEditable = (obj, layer) => obj.visible && !obj.locked && layer.visible && !layer.locked;

export function activeLayer(doc) {
  return doc.layers.find((l) => l.id === doc.activeLayer) || doc.layers[doc.layers.length - 1];
}

// Copies of objs with new ids. Copied groups stay grouped, as new groups,
// except those in keep, which the copies go on belonging to.
export function cloneObjects(objs, keep = []) {
  const groups = new Map(keep.map((g) => [g, g]));
  const fresh = (g) => {
    if (!groups.has(g)) {
      groups.set(g, uid());
      if (groupLooks.has(g)) groupLooks.set(groups.get(g), groupLooks.get(g));
    }
    return groups.get(g);
  };
  return objs.map((o) => {
    const copy = { ...structuredClone(o), id: uid() };
    if (o.groups) copy.groups = o.groups.map(fresh);
    return copy;
  });
}

// Live text and images have no editable anchors of their own.
export const isLive = (obj) => !!(obj.text || obj.image);

// Nests a layer's flat object list by group: each entry is an object, or
// { group, items } for a run of objects in the same group.
export function groupTree(objects, depth = 0) {
  const out = [];
  let i = 0;
  while (i < objects.length) {
    const g = objects[i].groups?.[depth];
    if (!g) { out.push(objects[i++]); continue; }
    let j = i;
    while (j < objects.length && objects[j].groups?.[depth] === g) j++;
    out.push({ group: g, items: groupTree(objects.slice(i, j), depth + 1) });
    i = j;
  }
  return out;
}

// The pictures in assets a document uses: its picture objects', and those
// extension data names by a "ref" key (on an object or the document: an
// image brush's picture).
const EXT_REF = /"ref":"([\w-]{1,64})"/g;
export function pictureRefs(doc, pictures = assets) {
  const out = new Set();
  const scan = (v) => { if (v) for (const m of JSON.stringify(v).matchAll(EXT_REF)) if (pictures.has(m[1])) out.add(m[1]); };
  for (const [o] of eachObject(doc)) {
    if (o.image && pictures.has(o.image.ref)) out.add(o.image.ref);
    scan(o.ext);
  }
  scan(doc.ext);
  return out;
}

// A document as its file's text. serializeParts() gives it in pieces to be
// written one after another (a book's pictures and artwork as one string are
// more than the page can always hold): the document, then its pictures, last,
// in pieces of about PIECE characters. pictures and groups: the maps of a
// document that isn't the one in front (tabs.js saveTab).
const PIECE = 8 * 1048576;
export const serialize = (doc) => serializeParts(doc).join('');
export function serializeParts(doc, { pictures = assets, groups = groupLooks } = {}) {
  const looks = {}, out = { ...doc };
  delete out.assets;
  for (const [o] of eachObject(doc)) {
    for (const g of o.groups || []) if (groups.has(g)) looks[g] = groups.get(g);
  }
  if (Object.keys(looks).length) out.looks = looks;
  const inks = pruneInks(doc);
  if (inks && Object.keys(inks).length) out.inks = inks;
  else delete out.inks;
  const parts = [JSON.stringify(out)];
  const batches = pictureBatches([...pictureRefs(doc, pictures)].map((ref) => [ref, pictures.get(ref)]));
  if (!batches.length) return parts;
  parts[0] = `${parts[0].slice(0, -1)},"assets":{`;
  batches.forEach((b, i) => parts.push(`${i ? ',' : ''}${JSON.stringify(Object.fromEntries(b)).slice(1, -1)}`));
  parts.push('}}');
  return parts;
}
// Pictures ([ref, url]) in lots of about PIECE characters.
export function pictureBatches(list) {
  const out = [];
  let size = Infinity;
  for (const p of list) {
    if (size + p[1].length > PIECE) { out.push([]); size = 0; }
    out.at(-1).push(p);
    size += p[1].length;
  }
  return out;
}
// Takes pictures from a file ({ ref: data URL }) into the map, those that are.
export function takePictures(raw) {
  for (const [ref, url] of Object.entries(raw || {})) {
    if (ID.test(ref) && typeof url === 'string' && IMAGE_URL.test(url)) assets.set(ref, url);
  }
}

// Files are untrusted: every value is coerced to its expected type, so the
// renderer can put them into SVG markup without further escaping.
const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[\w-]{1,64}$/;
const color = (v) => (v === 'none' || (typeof v === 'string' && HEX.test(v)) ? v.toLowerCase() : 'none');
const finite = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

const matrix = (m) => (Array.isArray(m) && m.length === 6 && m.every(Number.isFinite) ? m.slice() : null);
const IMAGE_URL = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

function paint(v) {
  if (!v || typeof v !== 'object') return color(v);
  const m = matrix(v.m);
  const stops = (Array.isArray(v.stops) ? v.stops : []).filter((s) => Array.isArray(s) && HEX.test(s[1]))
    .map((s) => [Math.min(1, Math.max(0, finite(s[0], 0))), s[1].toLowerCase(), Math.min(1, Math.max(0, finite(s[2], 1)))]);
  if (!m || stops.length < 2) return stops.length ? stops[0][1] : 'none';
  return { kind: v.kind === 'radial' ? 'radial' : 'linear', m, stops };
}

const count = (v) => Math.max(0, Math.round(finite(v, 0)));
function textRun(r) {
  const out = { n: count(r?.n), c: count(r?.c) };
  for (const k of ['family', 'style']) if (typeof r?.[k] === 'string') out[k] = r[k];
  for (const [k, least] of [['size', 0.1], ['tracking', -Infinity], ['shift', -Infinity], ['strokeWidth', 0], ['rot', -Infinity], ['hs', 0.05], ['vs', 0.05], ['kx', -Infinity]]) {
    if (Number.isFinite(r?.[k])) out[k] = Math.max(least, r[k]);
  }
  for (const k of ['fill', 'stroke']) if (r?.[k] !== undefined) out[k] = color(r[k]);
  // '' (no style) is kept too: it overrides the text's own cs.
  if (r?.cs === '' || styleRef(r?.cs)) out.cs = r.cs;
  const ot = cleanFeatures(r?.ot);
  if (ot !== undefined) out.ot = ot;
  return out;
}

// The name of a character or paragraph style (type-styles) a text uses.
const styleRef = (v) => typeof v === 'string' && /^[\w-]{1,60}$/.test(v);
// A paragraph's indents and the space before and after it, in points.
const PARA_SPACES = ['indentLeft', 'indentRight', 'indentFirst', 'spaceBefore', 'spaceAfter'];

// A path that type runs along, or one outline of a shape it fills.
const typePath = (p) => (Array.isArray(p?.nodes) && p.nodes.length > 1 && p.nodes.length <= 5000
  ? { nodes: p.nodes.map(normalizeNode), closed: !!p.closed, ...(finite(p.start, 0) > 0 && { start: p.start }) } : null);

function liveText(t) {
  const m = matrix(t?.m);
  if (!m || typeof t.content !== 'string') return null;
  const runs = (Array.isArray(t.runs) ? t.runs : []).map(textRun);
  const path = typePath(t.path);
  const area = !path && Array.isArray(t.area) ? t.area.slice(0, 200).map(typePath).filter(Boolean) : [];
  return {
    ...(path && { path }),
    ...(area.length && { area }),
    ...(t.vertical && { vertical: true }),
    ...(typeof t.page === 'string' && { page: t.page.slice(0, 40) }),
    ...(typeof t.pages === 'string' && { pages: t.pages.slice(0, 40) }),
    ...(styleRef(t.cs) && { cs: t.cs }),
    ...(styleRef(t.ps) && { ps: t.ps }),
    ...(cleanFeatures(t.ot) && { ot: cleanFeatures(t.ot) }),
    ...(cleanTabs(t.tabs) && { tabs: cleanTabs(t.tabs) }),
    ...Object.fromEntries(PARA_SPACES.filter((k) => Number.isFinite(t[k]) && t[k]).map((k) => [k, Math.max(k === 'indentFirst' ? -5000 : 0, Math.min(5000, t[k]))])),
    ...(runs.length && runs.reduce((sum, r) => sum + r.n, 0) === t.content.length && { runs }),
    content: t.content,
    family: String(t.family ?? 'Arial'),
    style: String(t.style ?? 'Regular'),
    size: Math.max(0.1, finite(t.size, 12)),
    leading: Math.max(0, finite(t.leading, 0)),
    tracking: finite(t.tracking, 0),
    align: ['left', 'center', 'right', 'justify', 'justify-all'].includes(t.align) ? t.align : 'left',
    w: Math.max(0, finite(t.w, 0)),
    ...(finite(t.h, 0) > 0 && finite(t.w, 0) > 0 && { h: t.h }),
    m,
    glyphs: (Array.isArray(t.glyphs) ? t.glyphs : []).map((n) => Math.max(0, Math.round(finite(n, 0)))),
  };
}

// The optional parts of an object, each kept only when it makes sense.
function extras(o, nodeCount, groupIds) {
  const out = {};
  if (Array.isArray(o?.subs)) {
    const subs = o.subs.map((s) => ({ n: Math.max(1, Math.round(finite(s?.n, 1))), closed: !!s?.closed }));
    if (subs.length > 1 && subs.reduce((sum, s) => sum + s.n, 0) === nodeCount) out.subs = subs;
  }
  if (o?.rule === 'evenodd') out.rule = 'evenodd';
  if (Array.isArray(o?.groups) && o.groups.length) out.groups = o.groups.map(groupIds);
  if (o?.clip && out.groups) out.clip = true;
  else if (o?.mask && out.groups) out.mask = true;
  if (BLENDS.includes(o?.blend) && o.blend !== 'normal') out.blend = o.blend;
  // Width points of a variable width stroke (see width.js).
  if (Array.isArray(o?.widths) && o.widths.length) {
    out.widths = o.widths.slice(0, 500).map((w) => ({
      t: Math.min(1, Math.max(0, finite(w?.t, 0))), l: Math.max(0, finite(w?.l, 0.5)), r: Math.max(0, finite(w?.r, 0.5)),
    })).sort((a, b) => a.t - b.t);
  }
  const text = o?.text && liveText(o.text);
  if (text) out.text = text;
  // A gradient mesh (mesh.js): a grid of coloured points.
  const mesh = o?.mesh, cols = Math.round(finite(mesh?.cols, 0)), rows = Math.round(finite(mesh?.rows, 0));
  if (!text && cols >= 1 && rows >= 1 && cols <= 60 && rows <= 60 && Array.isArray(mesh.pts) && mesh.pts.length === (cols + 1) * (rows + 1)) {
    out.mesh = { cols, rows, pts: mesh.pts.map((p) => ({ x: finite(p?.x, 0), y: finite(p?.y, 0), c: /^#[0-9a-f]{6}$/i.test(p?.c) ? p.c.toLowerCase() : '#ffffff' })) };
  }
  const m = o?.image && matrix(o.image.m);
  if (m && assets.has(o.image.ref)) out.image = { ref: o.image.ref, m };
  // An Image Trace tracing's settings (trace.js); its result is made afresh.
  if (out.image && o.trace && typeof o.trace === 'object') out.trace = cleanTrace(o.trace);
  const ext = extData(o?.ext);
  if (ext) out.ext = ext;
  return out;
}

// What a group's look says about the graph it is (graphs.js).
export const GRAPH_KINDS = ['column', 'stacked-column', 'bar', 'stacked-bar', 'line', 'area', 'scatter', 'pie', 'radar'];
function graphOf(g) {
  if (!g || !GRAPH_KINDS.includes(g.kind) || !Array.isArray(g.data)) return null;
  const data = g.data.slice(0, 200).filter(Array.isArray).map((r) => r.slice(0, 50).map((c) => String(c ?? '').slice(0, 100)));
  return data.length ? { kind: g.kind, data } : null;
}

function look(v) {
  const out = {};
  const graph = graphOf(v?.graph);
  if (graph) out.graph = graph;
  if (typeof v?.name === 'string' && v.name) out.name = v.name;
  const opacity = Math.min(1, Math.max(0, finite(v?.opacity, 1)));
  if (opacity < 1) out.opacity = opacity;
  if (BLENDS.includes(v?.blend) && v.blend !== 'normal') out.blend = v.blend;
  for (const k of ['invert', 'spill']) if (v?.[k]) out[k] = true;
  // A blend's spacing (blend.js).
  const b = v?.blendSteps;
  if (b && ['smooth', 'steps', 'distance'].includes(b.spacing)) out.blendSteps = { spacing: b.spacing, value: Math.max(0.1, finite(b.value, 10)) };
  // A repeat's kind and counts (repeat.js).
  const repeat = cleanRepeat(v?.repeat);
  if (repeat) out.repeat = repeat;
  // An envelope's kind and settings (envelope.js).
  const envelope = cleanEnvelope(v?.envelope);
  if (envelope) out.envelope = envelope;
  const ext = extData(v?.ext);
  if (ext) out.ext = ext;
  return out;
}

function normalizeNode(n) {
  const x = finite(n?.x, 0), y = finite(n?.y, 0);
  return { x, y, ix: finite(n?.ix, x), iy: finite(n?.iy, y), ox: finite(n?.ox, x), oy: finite(n?.oy, y) };
}

// One object from a file, every value coerced. id(v) and groupId(g) give the
// ids it ends up with.
function cleanObject(o, id, groupId) {
  return {
    id: id(o?.id),
    type: 'path',
    name: String(o?.name ?? 'Path'),
    nodes: Array.isArray(o?.nodes) ? o.nodes.map(normalizeNode) : [],
    closed: !!o?.closed,
    fill: paint(o?.fill),
    stroke: paint(o?.stroke),
    strokeWidth: Math.max(0, finite(o?.strokeWidth, 1)),
    cap: CAPS.includes(o?.cap) ? o.cap : 'butt',
    join: JOINS.includes(o?.join) ? o.join : 'miter',
    miter: Math.max(1, finite(o?.miter, 10)),
    dash: (Array.isArray(o?.dash) ? o.dash : []).slice(0, 6).map((v) => Math.max(0, finite(v, 0))),
    ...strokeExtras(o),
    opacity: Math.min(1, Math.max(0, finite(o?.opacity, 1))),
    visible: o?.visible !== false,
    locked: !!o?.locked,
    ...extras(o, Array.isArray(o?.nodes) ? o.nodes.length : 0, groupId),
  };
}

export function parseDocument(text) {
  const raw = JSON.parse(text);
  if (!brand.IDS.includes(raw?.format) || !Array.isArray(raw.layers)) throw new Error(`This is not a ${brand.NAME} document.`);
  if (raw.version > VERSION) throw new Error(`This document was saved by a newer version of ${brand.NAME}.`);

  const seen = new Set();
  const id = (v) => {
    const out = typeof v === 'string' && ID.test(v) && !seen.has(v) ? v : uid();
    seen.add(out);
    return out;
  };
  takePictures(raw.assets);
  for (const [g, v] of Object.entries(raw.looks || {})) if (ID.test(g)) groupLooks.set(g, look(v));
  const groupMap = new Map();
  const groupId = (g) => {
    if (!groupMap.has(g)) groupMap.set(g, typeof g === 'string' && ID.test(g) ? g : uid());
    return groupMap.get(g);
  };
  const layers = raw.layers.map((l) => ({
    id: id(l?.id),
    name: String(l?.name ?? 'Layer'),
    visible: l?.visible !== false,
    locked: !!l?.locked,
    ...(/^#[0-9a-f]{6}$/i.test(l?.color) && { color: l.color.toLowerCase() }),
    objects: (Array.isArray(l?.objects) ? l.objects : []).map((o) => cleanObject(o, id, groupId)),
  }));
  if (!layers.length) layers.push(newLayer('Layer 1'));

  const boards = Array.isArray(raw.artboards) && raw.artboards.length ? raw.artboards : [raw.artboard];
  const pdf = pdfSetup(raw.pdf);
  const parents = new Set(pdf ? boards.filter((b) => b?.parent && ID.test(b.id)).map((b) => b.id) : []);
  // Automatic page numbers (app/extensions/page-numbers), and each page's own choice.
  const numbers = pageNumberSetup(raw.pageNumbers);
  const styleIds = new Set(numbers?.styles.map((s) => s.id));
  let spare = false;
  const artboards = boards.map((b, i) => {
    const out = {
      ...newBoard(
        Math.max(1, finite(b?.width, 1920)), Math.max(1, finite(b?.height, 1080)),
        String(b?.name || `Artboard ${i + 1}`), finite(b?.x, 0), finite(b?.y, 0),
      ),
      ...(ID.test(b?.id) && { id: b.id }),
      // An artboard document numbers its artboards too, so it may start a section.
      ...(pdf ? pageExtras(b, parents, () => { const first = !spare; spare = true; return first; }) : sectionExtras(b)),
    };
    const own = !out.parent && !out.overflow && boardNumber(b?.number, styleIds);
    if (own) out.number = own;
    return out;
  });
  const board = artboards[Math.max(0, boards.findIndex((b) => b?.id && b.id === raw.activeArtboard))];
  const active = layers.find((l) => l.id === raw.activeLayer) || layers[layers.length - 1];
  const out = { format: FORMAT, version: VERSION, artboards, activeArtboard: board.id, layers, activeLayer: active.id };
  if (pdf) out.pdf = pdf;
  const ext = extData(raw.ext, out);
  if (ext) out.ext = ext;
  if (numbers) out.pageNumbers = numbers;
  const exp = assetExport(raw.assetExport, new Set(layers.flatMap((l) => l.objects.map((o) => o.id))));
  if (exp) out.assetExport = exp;
  // Slices (tools/viewtools.js): boxes to export on their own.
  const slices = (Array.isArray(raw.slices) ? raw.slices : []).slice(0, 2000).map((s, i) => ({
    id: typeof s?.id === 'string' && ID.test(s.id) ? s.id : uid(),
    name: String(s?.name || `Slice ${i + 1}`).slice(0, 200),
    x: finite(s?.x, 0), y: finite(s?.y, 0), w: Math.max(1, finite(s?.w, 1)), h: Math.max(1, finite(s?.h, 1)),
  }));
  if (slices.length) out.slices = slices;
  // The perspective grid (tools/perspective.js).
  const pg = raw.perspective, pt = (p) => ({ x: finite(p?.x, 0), y: finite(p?.y, 0) });
  if (pg && typeof pg === 'object') out.perspective = { left: pt(pg.left), right: pt(pg.right), origin: pt(pg.origin), height: Math.max(1, finite(pg.height, 300)) };
  // Print settings (print.js), kept as Illustrator keeps them.
  if (raw.print && typeof raw.print === 'object') out.print = cleanPrint(raw.print);
  // CMYK numbers of colours (ink.js).
  const inks = {};
  if (raw.inks && typeof raw.inks === 'object') {
    for (const [k, v] of Object.entries(raw.inks).slice(0, 50000)) {
      if (/^[0-9a-f]{6}$/i.test(k) && Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(n))) {
        inks[k.toLowerCase()] = v.map((n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000);
      }
    }
  }
  if (Object.keys(inks).length) out.inks = inks;
  const swatches = cleanSwatches(raw.swatches);
  if (swatches) out.swatches = swatches;
  return out;
}

// Files are untrusted: only well-formed swatches, with clean values. Returns
// null when there is no list (the document has the default set).
const unitValue = (v) => Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
export function cleanSwatches(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const s of raw.slice(0, 2000)) {
    if (!s || typeof s !== 'object') continue;
    const name = String(s.name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200);
    if (typeof s.color === 'string' && HEX.test(s.color)) {
      const sw = { name, color: s.color.toLowerCase() };
      if (Array.isArray(s.ink) && s.ink.length === 4 && s.ink.every((n) => Number.isFinite(n))) sw.ink = s.ink.map((n) => Math.round(unitValue(n) * 10000) / 10000);
      out.push(sw);
    } else if (s.gradient && typeof s.gradient === 'object') {
      const stops = (Array.isArray(s.gradient.stops) ? s.gradient.stops : []).filter((t) => Array.isArray(t) && HEX.test(t[1]))
        .slice(0, 100).map((t) => [unitValue(t[0]), t[1].toLowerCase(), Array.isArray(t) && t[2] !== undefined ? unitValue(t[2]) : 1]);
      if (stops.length >= 2) out.push({ name, gradient: { kind: s.gradient.kind === 'radial' ? 'radial' : 'linear', stops } });
    }
  }
  return out;
}

// Print Pages' page setup (app/extensions/print-pages): facing pages, bleed, margins, the gap
// between pages on the canvas, and how it was last exported. Lengths are in points.
export const NUMBER_STYLES = ['1', '01', '001', 'i', 'I', 'a', 'A'];
export const PDF_QUALITY = ['max', 'high', 'medium', 'low', 'min'];
const within = (v, lo, hi, fallback) => Math.min(hi, Math.max(lo, finite(v, fallback)));
export function pdfExport(e) {
  return {
    preset: String(e?.preset ?? 'print').slice(0, 40),
    ppi: Math.round(within(e?.ppi, 20, 2400, 300)),
    above: Math.round(within(e?.above, 20, 4800, 450)),
    downsample: e?.downsample !== false,
    quality: PDF_QUALITY.includes(e?.quality) ? e.quality : 'max',
    marks: !!e?.marks,
    useBleed: e?.useBleed !== false,
    spreads: !!e?.spreads,
    range: String(e?.range ?? '').slice(0, 200),
    title: String(e?.title ?? '').slice(0, 300),
    author: String(e?.author ?? '').slice(0, 300),
    view: !!e?.view,
    colour: e?.colour === 'cmyk' ? 'cmyk' : 'rgb',
  };
}
export function pdfSetup(p) {
  if (!p || typeof p !== 'object') return null;
  const m = p.margin || {};
  return {
    facing: !!p.facing,
    bleed: within(p.bleed, 0, 500, 0),
    gap: within(p.gap, 0, 5000, 60),
    // Between the two pages of a spread; never less than both bleeds (layout.js).
    spread: within(p.spread, 0, 5000, 36),
    margin: { top: within(m.top, 0, 5000, 36), bottom: within(m.bottom, 0, 5000, 36), inside: within(m.inside, 0, 5000, 36), outside: within(m.outside, 0, 5000, 36) },
    export: pdfExport(p.export),
  };
}

// What makes an artboard a parent page, the overflow board or a page with
// numbering of its own. spareFree() says whether the overflow is still to come.
function pageExtras(b, parents, spareFree) {
  const out = {};
  if (b?.overflow && spareFree()) return { overflow: true };
  if (b?.parent) {
    out.parent = true;
    if (b.mirror) out.mirror = true;
    return out;
  }
  if (parents.has(b?.uses)) out.uses = b.uses;
  return { ...out, ...sectionExtras(b) };
}

// Where numbering starts afresh: { section } or nothing.
function sectionExtras(b) {
  const s = b?.section;
  if (!s || typeof s !== 'object') return {};
  return { section: { start: Math.round(within(s.start, 1, 99999, 1)), style: NUMBER_STYLES.includes(s.style) ? s.style : '1', prefix: String(s.prefix ?? '').slice(0, 20) } };
}

// ---------- automatic page numbers (app/extensions/page-numbers) ----------
//
// doc.pageNumbers = { on, styles }: styles[0] is the default. A style holds
// the lettering (family, style, size, tracking, color), the badge behind it
// (badge: 'none', 'shape' with shape: { w, h, fill, line, weight, radius,
// square }, or 'art' with art: { w, h, corner, cx, cy, objs }: artwork in its
// own box, made for one corner, the number's middle at cx, cy), where it goes
// (v: top or bottom; h: outside, inside, left, center or right; dx, dy from
// the edges), a nudge of the number inside the badge (nx, ny) and bleed
// (run into the bleed where it touches the page edge). A page's own choice is
// board.number: { hidden } or any of { v, h (left, center, right), style }.
// Both are replaced, never changed in place.
export const NUMBER_SIDES = ['outside', 'inside', 'left', 'center', 'right'];
export const ART_CORNERS = ['bl', 'br', 'tl', 'tr'];
const hexOr = (v, fallback) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : fallback);

// The artwork of a badge: plain shapes, in the badge's own box.
function badgeArt(a) {
  if (!a || typeof a !== 'object' || !Array.isArray(a.objs)) return null;
  const objs = a.objs.slice(0, 200).map((o) => {
    const { groups, clip, mask, text, image, trace, mesh, ...shape } = cleanObject(o, uid, uid);
    return shape;
  }).filter((o) => o.nodes.length > 1 && o.nodes.length <= 20000);
  if (!objs.length) return null;
  const w = within(a.w, 0.1, 10000, 100), h = within(a.h, 0.1, 10000, 100);
  return { w, h, corner: ART_CORNERS.includes(a.corner) ? a.corner : 'bl', cx: within(a.cx, -w, 2 * w, w / 2), cy: within(a.cy, -h, 2 * h, h / 2), objs };
}

export function numberStyle(s, i = 0) {
  const shape = s?.shape && typeof s.shape === 'object' ? s.shape : {};
  const art = badgeArt(s?.art);
  return {
    id: typeof s?.id === 'string' && ID.test(s.id) ? s.id : uid(),
    name: String(s?.name || (i ? `Style ${i + 1}` : 'Default')).slice(0, 60),
    family: String(s?.family || 'Arial').slice(0, 200),
    style: String(s?.style || 'Bold').slice(0, 100),
    size: within(s?.size, 1, 1000, 24),
    tracking: within(s?.tracking, -1000, 10000, 0),
    color: hexOr(s?.color, '#000000'),
    badge: s?.badge === 'none' || (s?.badge === 'art' && art) ? s.badge : 'shape',
    shape: {
      w: within(shape.w, 1, 5000, 60), h: within(shape.h, 1, 5000, 60),
      fill: color(shape.fill ?? '#3fa9f5'), line: color(shape.line ?? '#ffffff'),
      weight: within(shape.weight, 0, 500, 0), radius: within(shape.radius, 0, 2500, 0), square: shape.square !== false,
    },
    ...(art && { art }),
    v: s?.v === 'top' ? 'top' : 'bottom',
    h: NUMBER_SIDES.includes(s?.h) ? s.h : 'outside',
    dx: within(s?.dx, -5000, 5000, 0), dy: within(s?.dy, -5000, 5000, 0),
    nx: within(s?.nx, -1000, 1000, 0), ny: within(s?.ny, -1000, 1000, 0),
    bleed: s?.bleed !== false,
  };
}

export function pageNumberSetup(p) {
  if (!p || typeof p !== 'object') return null;
  const seen = new Set();
  const styles = (Array.isArray(p.styles) ? p.styles : []).slice(0, 50).map(numberStyle).filter((s) => !seen.has(s.id) && seen.add(s.id));
  if (!styles.length) styles.push(numberStyle({}));
  return { on: p.on !== false, styles };
}

// A page's own choice about its number, or null for none.
export function boardNumber(n, styleIds) {
  if (!n || typeof n !== 'object') return null;
  if (n.hidden) return { hidden: true };
  const out = {};
  if (n.v === 'top' || n.v === 'bottom') out.v = n.v;
  if (['left', 'center', 'right'].includes(n.h)) out.h = n.h;
  if (typeof n.style === 'string' && styleIds.has(n.style)) out.style = n.style;
  return Object.keys(out).length ? out : null;
}

// The Asset Export panel's assets and settings (asset-export.js), keeping
// only artwork that is in the document.
export const EXPORT_FORMATS = ['png', 'png8', 'jpg100', 'jpg80', 'jpg50', 'jpg20', 'svg', 'pdf'];
export const SCALE = /^\s*(\d*\.?\d+)\s*(x|w|h|ppi)\s*$/i;
function assetExport(raw, have) {
  if (!raw || typeof raw !== 'object') return null;
  const text = (v, n) => String(v ?? '').slice(0, n);
  const assets = (Array.isArray(raw.assets) ? raw.assets : []).slice(0, 5000).map((a) => ({
    id: typeof a?.id === 'string' && ID.test(a.id) ? a.id : uid(),
    name: text(a?.name, 200) || 'Asset',
    ids: (Array.isArray(a?.ids) ? a.ids : []).filter((i) => have.has(i)),
  })).filter((a) => a.ids.length);
  const scales = (Array.isArray(raw.scales) ? raw.scales : []).slice(0, 20).map((r) => ({
    scale: SCALE.test(r?.scale) ? String(r.scale).trim() : '1x',
    suffix: text(r?.suffix, 100),
    format: EXPORT_FORMATS.includes(r?.format) ? r.format : 'png',
  }));
  return { assets, scales: scales.length ? scales : [{ scale: '1x', suffix: '', format: 'png' }], folders: raw.folders !== false };
}
