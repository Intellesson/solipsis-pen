// PSD: opens and places Photoshop files, and exports artboards as layered PSD.
//
// Opening: a document the canvas's size (by its resolution, as Illustrator
// does: 300 ppi is a quarter the size in points), one artboard, and each
// pixel layer a picture at its own bounds in a layer of its own, named after
// it (inside groups: "Group / Layer"), bottom first, with its opacity, blend
// mode and visibility. Type layers, smart objects and shape layers come in as
// the pixels Photoshop keeps for them. What can't be drawn that way
// (adjustment layers, layer effects, vector masks on pixels, clipping masks,
// blend modes CSS lacks) is said, and
// the flattened picture comes along as a hidden layer on top.
// Placing: the flattened picture alone.
// Exporting: each layer of the document drawn at the artboard's size to a
// Photoshop layer (the parent page and export layers such as page numbers
// each their own), plus the flattened picture; 8-bit RGB with alpha.
// The parts of the file are in psd-file.js.

import { readPsd, writePsd, isBlank, rgbaPlanes, mattePlanes, BLEND_KEYS } from './psd-file.js';
import { newPath, addAsset } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { blobUrl, svgImage } from '/js/raster.js';
import { toSVG, exportReady } from '/js/markup.js';
import { ask } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { boardField, boardsFor, exportBoards, exporting, baseName } from '/js/formats.js';

const EXTS = ['psd', 'psb'];
const FLATTENED = 'Flattened Image';

// ---------- opening ----------

function canvasOf(img) {
  const canvas = new OffscreenCanvas(img.width, img.height);
  canvas.getContext('2d').putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
  return canvas;
}

// A picture object of img, at x, y (points) and k points a pixel.
async function picture(img, x, y, k, name) {
  const url = await blobUrl(await canvasOf(img).convertToBlob({ type: 'image/png' }));
  const w = img.width * k, h = img.height * k;
  const o = newPath(rectNodes(x, y, w, h), true, { fill: 'none', stroke: 'none' }, name);
  o.image = { ref: addAsset(url), m: [w, 0, 0, h, x, y] };
  return o;
}

const drawable = (L) => L.rgba && L.width > 0 && L.height > 0;

// The flattened picture: the file's own, or, when it has none (Maximize
// Compatibility off), the visible pixel layers drawn over each other.
function flattened(psd) {
  if (psd.composite && !(psd.layers.length && isBlank(psd.composite))) return psd.composite;
  if (!psd.layers.some(drawable)) return psd.composite;
  const canvas = new OffscreenCanvas(psd.width, psd.height), c = canvas.getContext('2d');
  for (const L of psd.layers) {
    if (L.hidden || !drawable(L)) continue;
    c.globalAlpha = L.opacity;
    c.globalCompositeOperation = BLEND_KEYS[L.blend] && L.blend !== 'norm' ? BLEND_KEYS[L.blend] : 'source-over';
    c.drawImage(canvasOf({ width: L.width, height: L.height, rgba: L.rgba }), L.left, L.top);
  }
  return { width: psd.width, height: psd.height, rgba: c.getImageData(0, 0, psd.width, psd.height).data };
}

const listed = (names) => {
  const u = [...new Set(names)];
  return u.length > 4 ? `${u.slice(0, 4).join(', ')} and ${u.length - 4} more` : u.join(', ');
};

async function readPsdArt(bytes, { name, report, purpose }) {
  const file = String(name).split(/[\\/]/).pop();
  await report('scan', 0, 1);
  const placing = purpose === 'place';
  let psd = await readPsd(bytes, { layers: !placing });
  // Placing a file without its own flattened picture needs the layers.
  if (placing && (!psd.composite || (psd.layers.length && isBlank(psd.composite)))) psd = await readPsd(bytes, { layers: true });
  const k = 72 / psd.ppi;
  const width = psd.width * k, height = psd.height * k;
  const warnings = new Set();
  const flat = () => {
    const img = flattened(psd);
    if (!img) throw new Error(`${file} has no picture in it.`);
    return img;
  };
  if (placing || !psd.layers.length) {
    const o = await picture(flat(), 0, 0, k, baseName(name));
    return { width, height, layers: [{ name: 'Layer 1', objects: [o] }], warnings };
  }
  const layers = [];
  const left = [], effects = [], vmasks = [], clips = [], blends = [], type = [], smart = [], shapes = [];
  const n = psd.layers.length;
  for (let i = 0; i < n; i++) {
    await report('pictures', i, n);
    const L = psd.layers[i];
    const full = [...L.path, L.name].join(' / ');
    if (L.kind === 'adjustment' || (L.kind === 'fill' && !drawable(L))) { left.push(L.name); continue; }
    if (!drawable(L)) continue;
    if (L.effects) effects.push(L.name);
    if (L.vectorMask && L.kind !== 'fill') vmasks.push(L.name);
    if (L.clipping) clips.push(L.name);
    const blend = BLEND_KEYS[L.blend];
    if (!blend || L.groupBlend) blends.push(L.name);
    if (L.kind === 'type') type.push(L.name);
    if (L.kind === 'smart') smart.push(L.name);
    if (L.kind === 'fill') shapes.push(L.name);
    const o = await picture(L, L.left * k, L.top * k, k, L.name);
    if (L.opacity < 1) o.opacity = Math.round(L.opacity * 1000) / 1000;
    if (blend && blend !== 'normal') o.blend = blend;
    layers.push({ name: full, visible: !L.hidden, objects: [o] });
    psd.layers[i].rgba = null;                     // done with its pixels
  }
  if (left.length) warnings.add(`adjustment and fill layers, left out: ${listed(left)}`);
  if (effects.length) warnings.add(`layer effects, left out: ${listed(effects)}`);
  if (vmasks.length) warnings.add(`vector masks, left out: ${listed(vmasks)}`);
  if (clips.length) warnings.add(`clipping masks, left out: ${listed(clips)}`);
  if (blends.length) warnings.add(`blend modes that can't be matched: ${listed(blends)}`);
  if (type.length) warnings.add(`type layers, which come in as pictures: ${listed(type)}`);
  if (smart.length) warnings.add(`smart objects, which come in as pictures: ${listed(smart)}`);
  if (shapes.length) warnings.add(`shape and fill layers, which come in as pictures: ${listed(shapes)}`);
  if (left.length || effects.length || vmasks.length || clips.length || blends.length || !layers.length) {
    const img = psd.composite && !isBlank(psd.composite) ? psd.composite : null;
    if (img) {
      layers.push({ name: FLATTENED, visible: !layers.length, objects: [await picture(img, 0, 0, k, FLATTENED)] });
      if (layers.length > 1) warnings.add(`the hidden layer ${FLATTENED} is the picture as Photoshop shows it`);
    }
  }
  if (!layers.length) throw new Error(`${file} has no picture in it.`);
  return { width, height, layers, warnings };
}

const sniff = (head, ext) => head.startsWith('8BPS') || EXTS.includes(ext);

// ---------- exporting ----------

async function pixels(svg, w, h) {
  const img = await svgImage(svg);
  const c = new OffscreenCanvas(w, h).getContext('2d');
  c.drawImage(img, 0, 0, w, h);
  return c.getImageData(0, 0, w, h).data;
}

// The board's SVG split into its top-level layers: { head, parts: [{ id,
// text }] }. Each part drawn alone is one Photoshop layer.
function splitLayers(svg) {
  const lines = svg.split('\n');
  const head = [], parts = [];
  let part = null;
  for (const line of lines) {
    const m = /^ {2}<g id="([^"]*)">$/.exec(line);
    if (!part && m) { part = { id: m[1], text: [line] }; continue; }
    if (part) {
      part.text.push(line);
      if (line === '  </g>') { parts.push({ id: part.id, text: part.text.join('\n') }); part = null; }
      continue;
    }
    if (line !== '</svg>' && line !== '') head.push(line);
  }
  return { head: head.join('\n'), parts };
}

async function psdOf(board, scale, compression) {
  const doc = ed.doc;
  const w = Math.round(board.width * scale), h = Math.round(board.height * scale);
  if (w * h > 1.2e8 || Math.max(w, h) > 16384) throw new Error(`${w} x ${h} px is too big. Choose a lower resolution.`);
  const size = `width="${w}" height="${h}"`;
  // Every layer drawn (hidden ones too, to go in hidden), each under a name
  // that tells it apart from the parent page and the export layers.
  const tag = `psd${Math.random().toString(36).slice(2, 8)}x`;
  const all = { ...doc, layers: doc.layers.map((l, i) => ({ ...l, visible: true, name: `${tag}${i}` })) };
  const { head, parts } = splitLayers(toSVG(all, { board, crop: true, size }));
  const layers = [];
  for (const p of parts) {
    const own = p.id.startsWith(tag) ? doc.layers[Number(p.id.slice(tag.length))] : null;
    const rgba = await pixels(`${head}\n${p.text}\n</svg>\n`, w, h);
    const [r, g, b, a] = rgbaPlanes(rgba, w * h);
    layers.push({
      name: own ? own.name : p.id.replace(/_/g, ' ').trim(), left: 0, top: 0, width: w, height: h,
      channels: [{ id: -1, data: a }, { id: 0, data: r }, { id: 1, data: g }, { id: 2, data: b }],
      hidden: own ? !own.visible : false,
    });
  }
  const composite = mattePlanes(await pixels(toSVG(doc, { board, crop: true, size }), w, h), w * h);
  return writePsd({ width: w, height: h, compression, ppi: 72 * scale, layers, composite, mergedAlpha: true });
}

async function exportPsd() {
  const v = await ask('Export as PSD', [
    ...boardField(),
    { key: 'scale', label: 'Resolution', value: '1', options: [['1', 'Screen (72 ppi)'], ['2', 'Medium (144 ppi)'], ['4.1667', 'High (300 ppi)']] },
    { key: 'comp', label: 'Compression', value: '1', options: [['1', 'PackBits'], ['0', 'None']] },
  ]);
  if (!v) return;
  await exporting('psd', () => exportReady(ed.doc));
  await exportBoards('psd', boardsFor(v), (board) => psdOf(board, Number(v.scale), Number(v.comp)));
}

export function activate(api) {
  api.formats.add({
    id: 'psd', name: 'Photoshop', exts: EXTS, order: 14,
    open: { priority: 18, sniff, read: readPsdArt },
    export: { label: 'P&SD…', order: 17, run: exportPsd },
  });
}
