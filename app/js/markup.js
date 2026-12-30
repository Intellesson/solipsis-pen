// Turns objects into SVG markup. The canvas and the SVG, PNG and PDF
// exports all draw from here, so they look the same.

import { meshMarkup } from './mesh.js';
import { traceMarkup, drawsPicture } from './trace.js';
import { assets, groupTree, groupLooks, activeBoard } from './doc.js';
import { pathData, bounds, subpaths } from './geometry.js';
import { paintRuns } from './runs.js';
import { hasProfile, widthOutline, reach } from './width.js';
import { blendOf, blendSteps, blendable } from './blend.js';
import { repeatOf, partsOf, copies, copiesMarkup } from './repeat.js';
import { envelopeOf, partsOf as envelopeParts, distorted } from './envelope.js';
import { fancyStroke, aligned, cornerDashed, hasArrows, arrowheads, cornerDashArray } from './strokes.js';
import { objectRenderers, objectArts, objectWrappers, exportLayers, readyHooks, artClips } from './registry.js';

// An object carrying extension data (obj.ext, doc.js) is drawn by the renderer
// its extension registered for that key, if there is one; otherwise, or if the
// renderer gives nothing back, as an ordinary object. Its data is not
// sanitised for markup: renderers escape what they put in.
const reportedRenderers = new Set();
function extensionMarkup(obj, d, extra, shared) {
  for (const key of Object.keys(obj.ext)) {
    const fn = objectRenderers.get(key);
    if (!fn) continue;
    try {
      const out = fn(obj, { d, extra, shared, picture: urlOf });
      if (typeof out === 'string') return out;
    } catch (err) {
      if (!reportedRenderers.has(key)) { reportedRenderers.add(key); console.error(`The ${key} renderer failed:`, err); }
    }
  }
  return null;
}

// An object carrying extension data as plain objects, from its extension's
// art (render.object's opts.art): [objects], or null when no extension says
// (then it is what it is). For .ai files and Expand Appearance. An object a
// wrapper reshapes (render.wrap's shape) is worked out from its new outlines,
// and is that one object, without its extension data, when nothing else says.
export function extensionArt(obj) {
  if (!obj.ext) return null;
  const shaped = shapedObject(obj);
  for (const key of Object.keys(obj.ext)) {
    const fn = objectArts.get(key);
    if (!fn) continue;
    try {
      const out = fn(shaped);
      if (Array.isArray(out)) return out;
    } catch (err) {
      if (!reportedRenderers.has(`${key} art`)) { reportedRenderers.add(`${key} art`); console.error(`The ${key} art failed:`, err); }
    }
  }
  return shaped !== obj ? [{ ...shaped, ext: undefined }] : null;
}

// ---------- wrappers (render.wrap) ----------

const reportedWrappers = new Set();
function wrapperCall(key, what, fn, ...args) {
  try { return fn(...args); } catch (err) {
    if (!reportedWrappers.has(`${key} ${what}`)) { reportedWrappers.add(`${key} ${what}`); console.error(`The ${key} wrapper's ${what} failed:`, err); }
    return null;
  }
}

// obj with the outlines its wrappers give it (drawn, never stored), or obj itself.
export function shapedObject(obj) {
  if (!obj.ext) return obj;
  let out = obj;
  for (const key of Object.keys(obj.ext)) {
    const w = objectWrappers.get(key);
    if (w?.shape) out = wrapperCall(key, 'shape', w.shape, out) || out;
  }
  return out;
}

const attrText = (attrs) => Object.entries(attrs || {})
  .filter(([k, v]) => /^[a-z][a-z-]*$/.test(k) && v !== undefined && v !== null && v !== '')
  .map(([k, v]) => ` ${k}="${String(v).replace(/[&"<]/g, (c) => `&#${c.charCodeAt(0)};`)}"`).join('');

// The { defs, attrs } the wrappers of ext give target, one per key that says.
function wrapsOf(ext, target, ctx) {
  const out = [];
  if (!ext) return out;
  for (const key of Object.keys(ext)) {
    const w = objectWrappers.get(key);
    const r = w?.wrap && wrapperCall(key, 'wrap', w.wrap, target, ctx);
    if (r && typeof r === 'object') out.push({ defs: String(r.defs || ''), attrs: r.attrs || {} });
  }
  return out;
}

const leaves = (items) => items.flatMap((it) => (it.group ? leaves(it.items) : [it]));

// What wraps a group (its look's extension data), as defs plus attributes for
// its own <g>, or null. items: its members as groupTree nests them. Several
// wrappers' attributes are merged, a later one's winning.
export function groupWrap(group, items) {
  const look = groupLooks.get(group);
  if (!look?.ext) return null;
  const wraps = wrapsOf(look.ext, look, { group, look, items: leaves(items) });
  if (!wraps.length) return null;
  return { defs: wraps.map((w) => w.defs).join(''), attrs: Object.assign({}, ...wraps.map((w) => w.attrs)) };
}

// What the native data of formats taking objects (.ai) leaves out of doc's
// wrapped objects and groups: names, each once.
export function leftOut(doc) {
  const out = new Set(), seen = new Set();
  const ask = (ext, target) => {
    for (const key of Object.keys(ext || {})) {
      const w = objectWrappers.get(key);
      const r = w?.lost && wrapperCall(key, 'lost', w.lost, target);
      if (Array.isArray(r)) r.forEach((n) => out.add(String(n)));
    }
  };
  for (const [id, c] of artClips.entries()) for (const n of (c.lost && wrapperCall(id, 'lost', c.lost, doc)) || []) out.add(String(n));
  for (const l of doc.layers) for (const o of l.objects) {
    if (o.ext) ask(o.ext, o);
    for (const g of o.groups || []) if (!seen.has(g)) { seen.add(g); ask(groupLooks.get(g)?.ext, groupLooks.get(g)); }
  }
  return [...out];
}

const num = (v) => String(Math.round(v * 1e5) / 1e5);
const matrixAttr = (m) => `matrix(${m.map(num).join(' ')})`;

// Values were validated by parseDocument() or come from our own controls.
function gradientDef(g, id) {
  const stops = g.stops.map(([o, c, a]) => `<stop offset="${num(o)}" stop-color="${c}"${a < 1 ? ` stop-opacity="${num(a)}"` : ''}/>`).join('');
  const common = `id="${id}" gradientUnits="userSpaceOnUse" gradientTransform="${matrixAttr(g.m)}"`;
  return g.kind === 'radial'
    ? `<radialGradient ${common} cx="0" cy="0" r="1">${stops}</radialGradient>`
    : `<linearGradient ${common} x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient>`;
}

export const isGradient = (paint) => typeof paint === 'object';

// Where a picture's data comes from. A PDF export swaps in smaller copies
// (pdf-export.js) by drawing inside withImages().
let urlOf = (ref) => assets.get(ref);
export function withImages(resolve, draw) {
  const before = urlOf;
  urlOf = resolve;
  try { return draw(); } finally { urlOf = before; }
}

// What goes under an artboard's own artwork: Print Pages draws the artwork of a
// page's parent page here, so the canvas and every export show it.
let underlay = () => '';
export function setUnderlay(fn) { underlay = fn; }

// What goes over it all: the export layers extensions add (api.render.
// exportLayer), each in a group of its own named after it, in the order they
// came; one with `under` goes beneath the artwork and the parent page instead.
// setOverlay() is the older single slot, kept for mods: one more layer.
export function setOverlay(fn) {
  if (typeof fn === 'function') exportLayers.add('overlay', { name: 'Overlay', draw: fn }, 'core');
  else exportLayers.remove('overlay', 'core');
}
const reportedLayers = new Set();
function layerMarkup(fn, what, ...args) {
  try { return fn(...args); } catch (err) {
    if (!reportedLayers.has(what)) { reportedLayers.add(what); console.error(`The ${what} export layer failed:`, err); }
    return null;
  }
}

// art (a document, or a flattened copy of one) with each export layer's
// artwork added as plain objects, for formats that take objects rather than
// markup (.ai). doc: the document the layers are worked out from.
export function exportArt(art, doc = art) {
  let out = art;
  for (const [id, l] of exportLayers.entries()) if (typeof l.art === 'function') out = layerMarkup(l.art, id, out, doc) || out;
  return out;
}

// Waits until everything an export draws is ready (tracings traced, fonts
// in): every ready hook, one after the other in the order they came.
export async function exportReady(doc) {
  for (const [id, fn] of readyHooks.entries()) {
    try { await fn(doc); } catch (err) { console.error(`Getting ready to export (${id}) failed:`, err); }
  }
}

// The visible markup of one object: its gradients (if any), then the shape.
// d is its path data, extra goes onto the drawn element. Wrappers (render.wrap)
// reshape it and go around it; its opacity and blending then go around them all.
export function objectMarkup(obj, d, extra = '', shared = null) {
  if (!obj.ext) return drawObject(obj, d, extra, shared);
  const shaped = shapedObject(obj);
  if (shaped !== obj) d = pathData(shaped);
  const wraps = wrapsOf(obj.ext, shaped, { obj: shaped, items: [shaped] });
  if (!wraps.length) return drawObject(shaped, d, extra, shared);
  let html = drawObject({ ...shaped, opacity: 1, blend: null }, d, extra, shared);
  for (const w of wraps) html = `${w.defs}<g${attrText(w.attrs)}>${html}</g>`;
  if (obj.opacity < 1 || obj.blend) html = `<g${obj.opacity < 1 ? ` opacity="${num(obj.opacity)}"` : ''}${obj.blend ? ` style="mix-blend-mode:${obj.blend}"` : ''}>${html}</g>`;
  return html;
}

function drawObject(obj, d, extra, shared) {
  if (obj.ext) {
    const own = extensionMarkup(obj, d, extra, shared);
    if (own !== null) return own;
  }
  const blend = obj.blend ? ` style="mix-blend-mode:${obj.blend}"` : '';
  const opacity = obj.opacity < 1 ? ` opacity="${num(obj.opacity)}"` : '';
  if (obj.image) {
    const url = urlOf(obj.image.ref);
    // shared: pictures used more than once, already defined in the file.
    const picture = (attrs) => {
      if (shared?.has(obj.image.ref)) return `<use href="#${shared.get(obj.image.ref)}" transform="${matrixAttr(obj.image.m)}"${attrs}/>`;
      return url ? `<image href="${url}" width="1" height="1" preserveAspectRatio="none" transform="${matrixAttr(obj.image.m)}"${attrs}/>` : '';
    };
    // An Image Trace tracing draws its shapes instead, once they are ready (trace.js).
    const traced = obj.trace && traceMarkup(obj, `${opacity}${blend}${extra}`, () => picture(''));
    return traced || picture(`${opacity}${blend}${extra}`);
  }
  const runs = paintRuns(obj);
  if (runs) {
    const subs = subpaths(obj);
    const letters = runs.filter((r) => r.c).map((r, i) => drawObject(
      { ...obj, text: null, opacity: 1, blend: null, ...r.paint, id: `${obj.id}-${i}` },
      subs.slice(r.from, r.from + r.c).map((s) => pathData({ nodes: s.nodes, closed: s.closed })).join(''), '', null,
    ));
    return `<g${opacity}${blend}${extra}>${letters.join('')}</g>`;
  }
  let defs = '';
  const paint = (p, key) => {
    if (!isGradient(p)) return p;
    const id = `${key}-${obj.id}`;
    defs += gradientDef(p, id);
    return `url(#${id})`;
  };
  // A variable width stroke is drawn as a filled outline over the fill.
  if (hasProfile(obj)) {
    const s = paint(obj.stroke, 's');
    const fill = obj.fill === 'none' ? '' : `<path d="${d}" fill="${paint(obj.fill, 'f')}"${obj.rule ? ` fill-rule="${obj.rule}"` : ''}/>`;
    const line = `<path d="${widthOutline(obj)}" fill="${s}"/>`;
    const heads = hasArrows(obj) ? arrowheads(obj, d).arrows.map((a) => `<path d="${a}" fill="${s}"/>`).join('') : '';
    return `${defs ? `<defs>${defs}</defs>` : ''}<g${opacity}${blend}${extra}>${fill}${line}${heads}</g>`;
  }
  if (fancyStroke(obj)) return fancyMarkup(obj, d, extra, paint, () => defs, opacity + blend);
  // A gradient mesh takes the place of the fill; the stroke goes over it.
  if (obj.mesh) {
    const line = obj.stroke !== 'none' && obj.strokeWidth > 0 ? `<path d="${d}" fill="none"${strokeAttrs(obj, paint(obj.stroke, 's'))}/>` : '';
    return `${defs ? `<defs>${defs}</defs>` : ''}<g${opacity}${blend}${extra}>${meshMarkup(obj, d)}${line}</g>`;
  }
  let a = `fill="${paint(obj.fill, 'f')}"`;
  if (obj.rule) a += ` fill-rule="${obj.rule}"`;
  if (obj.stroke !== 'none' && obj.strokeWidth > 0) a += strokeAttrs(obj, paint(obj.stroke, 's'));
  return `${defs ? `<defs>${defs}</defs>` : ''}<path d="${d}" ${a}${opacity}${blend}${extra}/>`;
}

// The stroke attributes of obj, at width w (its own unless given).
function strokeAttrs(obj, s, w = obj.strokeWidth, dash = true) {
  let a = ` stroke="${s}" stroke-width="${num(w)}"`;
  if (obj.cap && obj.cap !== 'butt') a += ` stroke-linecap="${obj.cap}"`;
  if (obj.join && obj.join !== 'miter') a += ` stroke-linejoin="${obj.join}"`;
  else a += ` stroke-miterlimit="${num(obj.miter ?? 10)}"`;
  if (dash && obj.dash?.some((v) => v > 0)) a += ` stroke-dasharray="${obj.dash.map(num).join(' ')}"`;
  return a;
}

// A stroke with the Stroke panel's extras (strokes.js): aligned inside or
// outside, dashes fitted to corners, arrowheads. Fill, stroke and arrows go
// in one group so the object's opacity applies to them together.
function fancyMarkup(obj, d, extra, paint, defsNow, look) {
  const s = paint(obj.stroke, 's'), rule = obj.rule ? ` fill-rule="${obj.rule}"` : '';
  const fill = obj.fill === 'none' ? '' : `<path d="${d}" fill="${paint(obj.fill, 'f')}"${rule}/>`;
  const { d: line, subs, arrows } = hasArrows(obj) ? arrowheads(obj, d) : { d, subs: subpaths(obj), arrows: [] };
  let own = '', wrap = '';
  const w = aligned(obj) ? obj.strokeWidth * 2 : obj.strokeWidth;
  if (aligned(obj)) {
    const id = `sa-${obj.id}`, big = 'x="-100000" y="-100000" width="200000" height="200000"';
    own = obj.strokeAlign === 'inside'
      ? `<clipPath id="${id}"><path d="${d}"${obj.rule ? ` clip-rule="${obj.rule}"` : ''}/></clipPath>`
      : `<mask id="${id}" maskUnits="userSpaceOnUse" ${big}><rect ${big} fill="#fff"/><path d="${d}" fill="#000"${rule}/></mask>`;
    wrap = obj.strokeAlign === 'inside' ? ` clip-path="url(#${id})"` : ` mask="url(#${id})"`;
  }
  const lines = cornerDashed(obj)
    ? subs.map((sp) => {
      const dashes = sp.nodes.length > 1 && cornerDashArray(sp.nodes, sp.closed, obj.dash);
      return `<path d="${pathData({ nodes: sp.nodes, closed: sp.closed })}" fill="none"${strokeAttrs(obj, s, w, false)}${dashes ? ` stroke-dasharray="${dashes}"` : ''}/>`;
    }).join('')
    : `<path d="${line}" fill="none"${strokeAttrs(obj, s, w)}/>`;
  const heads = arrows.map((a) => `<path d="${a}" fill="${s}"/>`).join('');
  const defs = defsNow() + own;
  return `${defs ? `<defs>${defs}</defs>` : ''}<g${look}${extra}>${fill}${wrap ? `<g${wrap}>${lines}</g>` : lines}${heads}</g>`;
}

// Where doc's artwork may show, as extensions say (registry artClips): object
// or group id -> path data, or null for not at all. null when none has a say.
export function artClipsOf(doc, board = null) {
  let out = null;
  for (const [id, c] of artClips.entries()) {
    const got = wrapperCall(id, 'clips', c.clips, doc, board);
    if (got?.size) out = out ? new Map([...out, ...got]) : got;
  }
  return out;
}
export const onlyDef = (d, id) => `<clipPath id="${id}"><path d="${d}" clip-rule="evenodd"/></clipPath>`;
// An object's markup kept to such an area. The clip isolates what is in it, so
// blending goes on the clipped group.
export function clippedMarkup(obj, d, extra, shared, area, id) {
  const art = objectMarkup(obj.blend ? { ...obj, blend: null } : obj, d, extra, shared);
  return `${onlyDef(area, id)}<g clip-path="url(#${id})"${obj.blend ? ` style="mix-blend-mode:${obj.blend}"` : ''}>${art}</g>`;
}

// The path that clips a group's items, if one of them is marked as its clip.
export const clipOf = (items) => items.find((o) => o.clip && o.visible && o.nodes.length) || null;
// within: the id of another clip path it is cut down to.
export const clipDef = (obj, id, d, within = '') => `<clipPath id="${id}"${within ? ` clip-path="url(#${within})"` : ''}><path d="${d}"${obj.rule ? ` clip-rule="${obj.rule}"` : ''}/></clipPath>`;

// A group's opacity mask from the markup of its members marked as mask, or ''.
// Anything outside the mask is hidden, unless the group's look says spill.
export const masksOf = (items) => items.filter((o) => o.mask && o.visible && o.nodes.length);
export function maskDef(html, id, look = {}) {
  const big = 'x="-100000" y="-100000" width="200000" height="200000"';
  const art = look.invert
    ? `<filter id="${id}-i" filterUnits="userSpaceOnUse" ${big} color-interpolation-filters="sRGB"><feColorMatrix values="-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0"/></filter>`
    : '';
  return `${art}<mask id="${id}" maskUnits="userSpaceOnUse" ${big}>${look.spill ? `<rect ${big} fill="#fff"/>` : ''}<g${look.invert ? ` filter="url(#${id}-i)"` : ''}>${html}</g></mask>`;
}

// The attributes that give a group its look: { opacity, style, mask }.
export function groupAttrs(group, maskId) {
  const look = groupLooks.get(group) || {}, out = {};
  if (look.opacity < 1) out.opacity = num(look.opacity);
  if (look.blend) out.style = `mix-blend-mode:${look.blend}`;
  if (maskId) out.mask = `url(#${maskId})`;
  return out;
}

// Whether any of obj could show on the artboard. Bounds are kept while an
// object's outline stays the same, since every page of a document asks.
const boxes = new WeakMap();
function boxOf(obj) {
  const n = obj.nodes, a = n[0], z = n[n.length - 1], hit = boxes.get(n);
  if (hit && hit.n === n.length && hit.ax === a?.x && hit.ay === a?.y && hit.zx === z?.x && hit.zy === z?.y) return hit.b;
  const b = bounds(obj);
  boxes.set(n, { n: n.length, ax: a?.x, ay: a?.y, zx: z?.x, zy: z?.y, b });
  return b;
}
function shows(obj, board) {
  const b = boxOf(obj), m = reach(obj) * 8;
  return !b || (b.x - m <= board.x + board.width && b.x + b.w + m >= board.x && b.y - m <= board.y + board.height && b.y + b.h + m >= board.y);
}

// The markup of a stack of objects (one layer's, or part of one), groups,
// clips, masks and blends included. shared: see objectMarkup.
export const artMarkup = (objects, pad = '', shared = null) => treeMarkup(groupTree(objects), pad, shared);

// The same for items already nested by groupTree, at whatever depth they are.
// clips: where they may show (artClipsOf()).
export function treeMarkup(tree, pad = '', shared = null, clips = null) {
  const draw = (items, pad) => items.map((it) => {
    const area = clips?.get(it.group || it.id);
    if (area === null) return '';
    if (!it.group) {
      const shown = it.visible && it.nodes.length && !it.clip && !it.mask;
      const m = !shown ? '' : area ? clippedMarkup(it, pathData(it), '', shared, area, `o-${it.id}`) : objectMarkup(it, pathData(it), '', shared);
      return m ? `${pad}${m}\n` : '';
    }
    const spec = blendOf(it.group), keys = spec ? it.items.filter(blendable) : [];
    // A repeat draws its source, then the source again under each copy's transform.
    const repeat = !spec && repeatOf(it.group), parts = repeat && partsOf(it.items, repeat);
    // An envelope draws its contents distorted, never its guide.
    const env = !spec && !repeat && envelopeOf(it.group), shape = env && envelopeParts(it.items, env);
    const items = shape ? distorted(it.group, env, shape.guide, shape.source) : it.items;
    let body = spec ? it.items.map((child) => {
      const k = keys.indexOf(child);
      const steps = k >= 0 && k < keys.length - 1 ? blendSteps(child, keys[k + 1], spec).map((o) => `${pad}  ${objectMarkup(o, pathData(o))}\n`).join('') : '';
      return draw([child], `${pad}  `) + steps;
    }).join('') : draw(parts ? parts.source : items, `${pad}  `);
    if (parts && body) body += `${pad}  ${copiesMarkup(body, copies(repeat, parts.guide, parts.source))}\n`;
    if (!body) return '';
    const clip = clipOf(items), masks = masksOf(items), id = `c-${it.group}`, maskId = `m-${it.group}`;
    const only = area ? `o-${it.group}` : '';
    let defs = '', attrs = '';
    if (only) defs += `${pad}${onlyDef(area, only)}\n`;
    if (clip) defs += `${pad}${clipDef(clip, id, pathData(clip), only)}\n`;
    if (clip || only) attrs += ` clip-path="url(#${clip ? id : only})"`;
    if (masks.length) defs += `${pad}${maskDef(masks.map((o) => objectMarkup(o, pathData(o), '', shared)).join(''), maskId, groupLooks.get(it.group))}\n`;
    const wrap = groupWrap(it.group, items);
    if (wrap) { defs += `${pad}${wrap.defs}\n`; attrs += attrText(wrap.attrs); }
    for (const [k, v] of Object.entries(groupAttrs(it.group, masks.length && maskId))) attrs += ` ${k}="${v}"`;
    return `${defs}${pad}<g${attrs}>\n${body}${pad}</g>\n`;
  }).join('');
  return draw(tree, pad);
}

// Standalone SVG of one artboard. size sets how big it says it is; crop leaves
// out artwork that lies wholly off the artboard. A PDF page (boards.js sheetSVG) is an
// artboard widened by its bleed: clip ({ x, y, width, height }) then keeps the
// artwork inside the bleed, and over is markup drawn on top (the crop marks).
// alone: the artwork for itself (an asset), wherever it lies, so no artClips.
export function toSVG(doc, { board = activeBoard(doc), size = `width="${board.width}" height="${board.height}"`, crop = false, clip = null, over = '', alone = false } = {}) {
  const { width, height } = board;
  // A repeat's copies, or an envelope's distorted contents, can show on a
  // board the originals are off, so both are kept whole.
  const keep = (o) => o.clip || o.mask || shows(o, board) || o.groups?.some((g) => repeatOf(g) || envelopeOf(g));
  const layers = doc.layers.filter((l) => l.visible).map((l) => ({ ...l, objects: crop ? l.objects.filter(keep) : l.objects }));
  const clips = alone ? null : artClipsOf(doc, board);
  const uses = new Map(), shared = new Map();
  for (const l of layers) for (const o of l.objects) if (o.image && o.visible && drawsPicture(o)) uses.set(o.image.ref, (uses.get(o.image.ref) || 0) + 1);
  for (const [ref, n] of uses) if (n > 1 && assets.has(ref)) shared.set(ref, `image-${shared.size + 1}`);
  const used = new Set();
  const layerId = (name) => {
    const base = name.replace(/[^\w-]+/g, '_').replace(/^(?=[\d-])/, '_') || 'Layer';
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    return id;
  };
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n';
  out += `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="${num(board.x)} ${num(board.y)} ${width} ${height}">\n`;
  for (const [ref, id] of shared) out += `  <defs><image id="${id}" href="${urlOf(ref)}" width="1" height="1" preserveAspectRatio="none"/></defs>\n`;
  if (clip) out += `  <clipPath id="page-clip"><rect x="${num(clip.x)}" y="${num(clip.y)}" width="${num(clip.width)}" height="${num(clip.height)}"/></clipPath>\n  <g clip-path="url(#page-clip)">\n`;
  const layersOf = (below) => {
    for (const [id, l] of exportLayers.entries()) {
      if (!!l.under !== below) continue;
      const html = layerMarkup(l.draw, id, doc, board);
      if (html) out += `  <g id="${layerId(String(l.name || id))}">\n${html}  </g>\n`;
    }
  };
  if (!alone) layersOf(true);
  const under = underlay(doc, board);
  if (under) out += `  <g id="${layerId('Parent')}">\n${under}  </g>\n`;
  for (const layer of layers) out += `  <g id="${layerId(layer.name)}">\n${treeMarkup(groupTree(layer.objects), '    ', shared, clips)}  </g>\n`;
  layersOf(false);
  if (clip) out += '  </g>\n';
  return `${out}${over}</svg>\n`;
}
