// ICO export: each artboard as a Windows icon, holding several sizes in one
// file. Each size is drawn from the vector artwork at that size (not shrunk
// from a big picture), and kept inside the .ico as a PNG, which Windows Vista
// and later read at every size.

import { toSVG, exportReady } from '/js/markup.js';
import { svgImage } from '/js/raster.js';
import { ask } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';

const SETS = {
  standard: [16, 24, 32, 48, 64, 128, 256],
  basic: [16, 32, 48, 256],
  large: [256],
};

// The artboard drawn into a size x size square, fitted and centred.
async function pngAt(img, board, size) {
  const canvas = new OffscreenCanvas(size, size), c = canvas.getContext('2d');
  c.imageSmoothingQuality = 'high';
  const k = size / Math.max(board.width, board.height);
  const w = board.width * k, h = board.height * k;
  c.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

// The .ico container: a 6-byte header, a 16-byte entry per picture, then the
// pictures themselves.
function icoOf(images) {
  const head = 6 + 16 * images.length;
  const total = head + images.reduce((n, { png }) => n + png.length, 0);
  const out = new Uint8Array(total), v = new DataView(out.buffer);
  v.setUint16(0, 0, true); v.setUint16(2, 1, true); v.setUint16(4, images.length, true);
  let at = head;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    v.setUint8(e, size >= 256 ? 0 : size);      // width (0 means 256)
    v.setUint8(e + 1, size >= 256 ? 0 : size);  // height
    v.setUint8(e + 2, 0);                        // palette size
    v.setUint8(e + 3, 0);                        // reserved
    v.setUint16(e + 4, 1, true);                 // colour planes
    v.setUint16(e + 6, 32, true);                // bits per pixel
    v.setUint32(e + 8, png.length, true);
    v.setUint32(e + 12, at, true);
    out.set(png, at);
    at += png.length;
  });
  return out;
}

async function renderIco(board, sizes) {
  const big = Math.max(...sizes);
  const k = big / Math.max(board.width, board.height);
  const w = Math.round(board.width * k), h = Math.round(board.height * k);
  const img = await svgImage(toSVG(ed.doc, { board, crop: true, size: `width="${w}" height="${h}"` }));
  const images = [];
  for (const size of sizes) images.push({ size, png: await pngAt(img, board, size) });
  return icoOf(images);
}

async function exportIco() {
  const v = await ask('Export as ICO', [
    ...boardField(),
    { key: 'sizes', label: 'Sizes', value: 'standard', options: [
      ['standard', '16 – 256 px (all 7)'],
      ['basic', '16, 32, 48, 256 px'],
      ['large', '256 px only'],
    ] },
  ]);
  if (!v) return;
  await exporting('ico', () => exportReady(ed.doc));
  await exportBoards('ico', boardsFor(v), (board) => renderIco(board, SETS[v.sizes] || SETS.standard));
}

export function activate(api) {
  api.formats.add({
    id: 'ico', name: 'Windows Icon', exts: ['ico'], order: 55,
    export: { label: '&ICO…', order: 25, run: exportIco },
  });
}
