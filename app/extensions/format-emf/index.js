// Windows metafiles: opens and places EMF and WMF, and exports artboards as EMF.
//
// Opening and placing: emf-file.js plays the file's GDI records into paths
// (pens as strokes, brushes as fills), point type (the font's face, size,
// weight and slant), pictures (the DIBs, made PNGs here) and clip groups,
// in points on one artboard: the EMF's frame or the placeable WMF's box.
// EMF+ records are skipped; the EMF records beside them draw the same.
// Exporting: an EMF of each board, 1/100 pt a logical unit: paths with a pen
// and brush each (a gradient as its middle colour), type as its outlines,
// clipping as clip paths, pictures as 32-bit DIBs over white. Opacity,
// blending and opacity masks can't go, and the user is told.

import { readMetafile, writeEmf } from './emf-file.js';
import { newPath, groupLooks, uid, isArt, addAsset, assets, DEFAULT_STYLE } from '/js/doc.js';
import { subpaths, pointDots } from '/js/geometry.js';
import { typeStyle } from '/js/type.js';
import { exportReady, exportArt, extensionArt } from '/js/markup.js';
import { blobUrl } from '/js/raster.js';
import { ask, notify } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { pagesOf, modeOf, artOf } from '/js/boards.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';
import { expandedPaths } from '/js/trace.js';

// ---------- opening ----------

async function pictureUrl(pic) {
  if (pic.mime) return blobUrl(new Blob([pic.bytes], { type: pic.mime }));
  const canvas = new OffscreenCanvas(pic.width, pic.height);
  canvas.getContext('2d').putImageData(new ImageData(pic.rgba, pic.width, pic.height), 0, 0);
  return blobUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

async function readEmfArt(bytes, { name, report }) {
  const file = String(name).split(/[\\/]/).pop();
  await report?.('scan', 0, 1);
  const art = readMetafile(bytes, { name: file });
  const ids = new Map();
  const groupId = (key) => {
    if (!ids.has(key)) { const id = uid(); ids.set(key, id); groupLooks.set(id, { name: art.groups.get(key) || 'Group' }); }
    return ids.get(key);
  };
  const objectOf = async (it) => {
    const style = { ...DEFAULT_STYLE, fill: it.fill, stroke: it.stroke, strokeWidth: it.strokeWidth, cap: it.cap || 'round', join: it.join || 'round', dash: it.dash || [] };
    const o = newPath(it.nodes, it.closed, style, it.name);
    if (it.text) {
      const t = it.text;
      o.text = { ...typeStyle, family: t.family, style: t.style, content: t.content, size: t.size, align: t.align, leading: 0, tracking: 0, w: 0, m: t.m, glyphs: [] };
    }
    if (it.picture) o.image = { ref: addAsset(await pictureUrl(it.picture)), m: it.m };
    if (it.subs) o.subs = it.subs;
    if (it.rule) o.rule = it.rule;
    if (it.clip) o.clip = true;
    if (it.opacity != null) o.opacity = it.opacity;
    if (it.groups?.length) o.groups = it.groups.map(groupId);
    return o;
  };
  const layers = [];
  for (const l of art.layers) {
    const objects = [];
    for (const it of l.items) objects.push(await objectOf(it));
    layers.push({ name: l.name, visible: l.visible, objects });
  }
  return { width: art.width, height: art.height, warnings: art.warnings, layers };
}

// EMF: record type 1 at 0 and " EMF" at 40; WMF: the placeable key, or a
// standard header (type 1 or 2, 9 words, version 1 or 3).
const sniff = (head) => {
  const c = (i) => head.charCodeAt(i);
  if (c(0) === 1 && !c(1) && !c(2) && !c(3) && head.slice(40, 44) === ' EMF') return true;
  if (c(0) === 0xD7 && c(1) === 0xCD && c(2) === 0xC6 && c(3) === 0x9A) return true;
  return (c(0) === 1 || c(0) === 2) && !c(1) && c(2) === 9 && !c(3) && !c(4) && (c(5) === 3 || c(5) === 1);
};

// ---------- exporting ----------

const hexMix = (a, b, t) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`;
// A gradient's colour halfway along it.
function middle(stops) {
  if (!stops?.length) return null;
  for (let i = 1; i < stops.length; i++) {
    const [o0, c0] = stops[i - 1], [o1, c1] = stops[i];
    if (o1 >= 0.5) return o1 > o0 ? hexMix(c0, c1, Math.min(1, Math.max(0, (0.5 - o0) / (o1 - o0)))) : c1;
  }
  return stops[stops.length - 1][1];
}

// A picture's pixels, at most 4000 on a side. The page can't fetch data:
// URLs, so the bytes are decoded by hand.
async function pixelsOf(url) {
  const [head, data] = String(url).split(',');
  const bin = /;base64/.test(head) ? atob(data) : decodeURIComponent(data);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: head.slice(5).split(';')[0] }));
  const k = Math.min(1, 4000 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h).getContext('2d');
  c.drawImage(bmp, 0, 0, w, h);
  return { width: w, height: h, rgba: c.getImageData(0, 0, w, h).data };
}

// The EMF of one board (one of pagesOf(doc)), and what it had to leave out
// or simplify. Exports must have awaited exportReady(doc).
export async function emfOf(board, doc = ed.doc, lost = new Set()) {
  const art = exportArt(modeOf(doc)?.flatten?.(doc) || doc, doc);
  const pages = pagesOf(doc), pictures = new Map();
  const paint = (p) => {
    if (!p || p === 'none') return null;
    if (typeof p === 'string') return p;
    lost.add('gradients (each drawn as its middle colour)');
    if (p.stops?.some((s) => s[2] != null && s[2] < 1)) lost.add('opacity');
    return middle(p.stops);
  };
  // Single points go out as the dots they show.
  const shapeOf = (o) => subpaths(o).filter((s) => s.nodes.length > 1).map((s) => ({ nodes: s.nodes, closed: s.closed }));
  const own = art.artboards[pages.indexOf(board)] || board;
  // One board takes everything; several, each its own artwork.
  const only = pages.length > 1 ? new Set(artOf(own, art).map((o) => o.id)) : null;
  const items = [];
  for (const l of art.layers) {
    if (l.visible === false) continue;
    const clipOf = new Map();
    for (const o of l.objects) if (o.clip && o.groups?.length) clipOf.set(o.groups[o.groups.length - 1], o);
    const add = async (o, clips) => {
      if (o.visible === false) return;
      if (o.mask) { lost.add('opacity masks'); return; }
      if (!isArt(o)) return;
      if (o.ext) {
        const parts = extensionArt(o);
        if (parts) { for (const p of parts) if (!p.clip) await add({ ...p, ext: undefined }, clips); return; }
      }
      if ((o.opacity ?? 1) < 1 || (o.partOpacity != null && o.partOpacity < 1)) lost.add('opacity');
      if (o.blend && o.blend !== 'normal') lost.add('blending modes');
      if (o.trace) { for (const p of expandedPaths(o).filter(Boolean)) await add(p, clips); return; }
      if (o.image) {
        const url = assets.get(o.image.ref);
        if (!url) return;
        try {
          if (!pictures.has(url)) pictures.set(url, await pixelsOf(url));
          items.push({ picture: pictures.get(url), m: o.image.m, clips });
        } catch { lost.add('pictures that could not be read'); }
        return;
      }
      if (!o.nodes?.length) return;
      const fill = paint(o.fill), stroke = paint(o.stroke);
      if (!fill && !stroke) return;
      const dots = pointDots(o);
      if (dots.length) items.push({ subpaths: dots, fill: stroke, stroke: null, strokeWidth: 0, rule: 'nonzero', clips });
      if (!shapeOf(o).length) return;
      items.push({
        subpaths: shapeOf(o), fill, stroke, strokeWidth: o.strokeWidth ?? 1, cap: o.cap, join: o.join, dash: o.dash,
        rule: o.rule === 'evenodd' ? 'evenodd' : 'nonzero', clips,
      });
    };
    for (const o of l.objects) {
      if (only && !only.has(o.id)) continue;
      if ((o.groups || []).some((g) => (groupLooks.get(g)?.opacity ?? 1) < 1)) lost.add('opacity');
      await add(o, (o.groups || []).map((g) => clipOf.get(g)).filter((c) => c && c !== o).map(shapeOf));
    }
  }
  return { bytes: writeEmf(items, { board: own }), lost };
}

async function exportEmf() {
  const fields = boardField();
  const v = fields.length ? await ask('Export as EMF', fields) : {};
  if (!v) return;
  const doc = ed.doc, lost = new Set();
  await exporting('emf', () => exportReady(doc));
  await exportBoards('emf', boardsFor(v), async (board) => (await emfOf(board, doc, lost)).bytes);
  if (lost.size) notify(`EMF has no place for some of this, so it was left out or simplified: ${[...lost].join(', ')}.`);
}

export function activate(api) {
  api.formats.add({
    id: 'emf', name: 'Windows Metafile', exts: ['emf', 'wmf'], order: 17,
    open: { priority: 13, sniff, read: readEmfArt },
    export: { label: 'E&MF…', order: 19, run: exportEmf },
  });
}
