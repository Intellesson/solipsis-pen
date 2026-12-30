// EPS: opens and places Encapsulated PostScript, and exports artboards as EPS.
//
// Opening: an EPS Illustrator made carries Illustrator's native data, read
// as an .ai is (format-ai's import-ai.js). Any other EPS is PostScript,
// which we don't draw: it opens as the preview picture it carries (TIFF in a
// DOS EPS header, or EPSI hex), the size its %%BoundingBox gives.
// Exporting: Illustrator's native data (format-ai's export-ai.js) with an
// EPSF-3.0 header, the artboard as its bounding box, in a DOS EPS header
// with a TIFF preview at 72 ppi. EPS is an export, not a Save As: the main
// process writes only our own document and .ai as documents.
// The parts of the file are in eps-file.js.

import { importAi } from '/ext/format-ai/import-ai.js';
import { writeNative } from '/ext/format-ai/export-ai.js';
import { epsParts, epsInfo, nativeData, epsiPreview, decodeTiff, encodeTiff, asEps, wrapEps, concat } from './eps-file.js';
import { newPath, addAsset } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { blobUrl, svgImage } from '/js/raster.js';
import { toSVG, exportReady, exportArt } from '/js/markup.js';
import { ask } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { pagesOf, modeOf } from '/js/boards.js';
import { boardField, boardsFor, exportBoards, exporting, baseName, docName } from '/js/formats.js';
import * as loading from '/js/loading.js';
import { NAME } from '/js/brand.js';

const EXTS = ['eps', 'epsf', 'epsi'];
const DOS = '\xc5\xd0\xd3\xc6';
const MAX_PREVIEW = 1200;   // px on the longer side

// ---------- opening ----------

async function readEps(bytes, { name, readLinked, report }) {
  const file = String(name).split(/[\\/]/).pop();
  const { ps, tiff } = epsParts(bytes);
  if (!ps) throw new Error(`${file} is damaged: its PostScript part is missing.`);
  const native = nativeData(ps);
  if (native) {
    try {
      const art = await importAi(native.bytes, readLinked, report);
      if (art && (native.sure || art.layers.some((l) => l.objects.length))) return art;
    } catch (err) {
      if (err instanceof loading.Cancelled) throw err;
      console.error(err);
    }
  }
  let pic = null;
  if (tiff) pic = await decodeTiff(tiff).catch((err) => { console.error(err); return null; });
  pic ||= epsiPreview(ps);
  if (!pic) throw new Error(`${file} is PostScript with no preview picture, and ${NAME} can't draw PostScript. Save it as PDF or SVG in the program that made it.`);
  const { box } = epsInfo(ps);
  const w = box ? box[2] - box[0] : pic.width, h = box ? box[3] - box[1] : pic.height;
  const canvas = new OffscreenCanvas(pic.width, pic.height);
  canvas.getContext('2d').putImageData(new ImageData(pic.rgba, pic.width, pic.height), 0, 0);
  const url = await blobUrl(await canvas.convertToBlob({ type: 'image/png' }));
  const o = newPath(rectNodes(0, 0, w, h), true, { fill: 'none', stroke: 'none' }, baseName(name));
  o.image = { ref: addAsset(url), m: [w, 0, 0, h, 0, 0] };
  return {
    width: w, height: h, layers: [{ name: 'Layer 1', objects: [o] }],
    warnings: new Set(['its PostScript artwork: this is the preview picture the file carries']),
  };
}

const sniff = (head, ext) => head.startsWith(DOS) || EXTS.includes(ext) || (ext !== 'ai' && /^%!PS-Adobe-\d\.\d EPSF/.test(head));

// ---------- exporting ----------

// A board in the native data's drawing space ([llx, lly, urx, ury], y up,
// from the first artboard's top-left, as export-ai.js writes it).
function boxOf(b, first) {
  return [b.x - first.x, first.y - b.y - b.height, b.x + b.width - first.x, first.y - b.y];
}

// The board drawn as a TIFF preview at 72 ppi, at most MAX_PREVIEW px.
async function previewOf(board) {
  const k = Math.min(1, MAX_PREVIEW / Math.max(board.width, board.height));
  const w = Math.max(1, Math.round(board.width * k)), h = Math.max(1, Math.round(board.height * k));
  const img = await svgImage(toSVG(ed.doc, { board, crop: true, size: `width="${w}" height="${h}"` }));
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, w, h);
  c.drawImage(img, 0, 0, w, h);
  return encodeTiff(c.getImageData(0, 0, w, h).data, w, h);
}

async function exportEps() {
  const v = await ask('Export as EPS', [
    ...boardField(),
    { key: 'preview', label: 'Preview', value: 'tiff', options: [['tiff', 'TIFF (8-bit Color)'], ['none', 'None']] },
  ]);
  if (!v) return;
  const doc = ed.doc;
  await exporting('eps', () => exportReady(doc));
  // As for .ai: a mode's own layout flattened to artboards (pages first),
  // and the export layers (automatic page numbers) as artwork.
  const art = exportArt(modeOf(doc)?.flatten?.(doc) || doc, doc);
  const blocks = [];
  await exporting('eps', () => writeNative(art, async (bytes) => { blocks.push(bytes); }, { title: `${docName()}.eps` }));
  const native = concat(blocks), pages = pagesOf(doc);
  await exportBoards('eps', boardsFor(v), async (board) => {
    const own = art.artboards[pages.indexOf(board)] || board;
    const ps = asEps(native, boxOf(own, art.artboards[0]));
    return wrapEps(ps, v.preview === 'tiff' ? await previewOf(board) : null);
  });
}

export function activate(api) {
  api.formats.add({
    id: 'eps', name: 'Encapsulated PostScript', exts: EXTS, order: 12,
    open: { priority: 25, sniff, read: readEps },
    export: { label: '&EPS…', order: 15, run: exportEps },
  });
}
