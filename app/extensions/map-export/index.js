// Map Export, for the Role Play medium: File > Export > Map for Virtual Tabletop.
// uvtt.js makes the Universal VTT file; the picture is drawn as every export
// is, at a whole number of pixels a square.

import { ed } from '/js/editor.js';
import { toSVG, exportReady } from '/js/markup.js';
import { pngOf } from '/js/raster.js';
import { ask, notify } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';
import { isMap, gridNow, isGm, exportWith } from '/ext/role-play/index.js';
import { CELL, squaresOf } from '/ext/role-play/grid.js';
import { sightOf, uvttOf } from './uvtt.js';

const KEY = `${ID}.map-export`;
let last = { format: 'uvtt', pixels: 100, grid: 'no', gm: false, quality: 90 };
try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); last = { format: ['uvtt', 'png', 'jpg'].includes(s.format) ? s.format : 'uvtt', pixels: s.pixels >= 10 && s.pixels <= 600 ? Math.round(s.pixels) : 100, grid: s.grid === 'yes' ? 'yes' : 'no', gm: false, quality: s.quality >= 10 && s.quality <= 100 ? s.quality : 90 }; } catch { /* the defaults */ }

const sizeAt = (b, px) => ({ w: Math.round((b.width / CELL) * px), h: Math.round((b.height / CELL) * px) });
const MOST = 16384, AREA = 2.6e8;

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function draw(board, { format, pixels, quality }) {
  const { w, h } = sizeAt(board, pixels);
  if (Math.max(w, h) > MOST || w * h > AREA) throw new Error(`${board.name} would be ${w} × ${h} pixels, which is too big. Use fewer pixels per square.`);
  const png = await pngOf(toSVG(ed.doc, { board, crop: true, size: `width="${w}" height="${h}"` }), w, h, format === 'jpg');
  if (format !== 'jpg') return png;
  const pic = await createImageBitmap(new Blob([png], { type: 'image/png' })), canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(pic, 0, 0);
  pic.close();
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 })).arrayBuffer());
}

export async function exportMap() {
  if (!isMap()) { notify('This is for maps. Choose Medium > Role Play first.'); return; }
  const hex = gridNow().kind !== 'square';
  const told = (v) => {
    const list = boardsFor(v), { w, h } = sizeAt(list[0], v.pixels || last.pixels), q = squaresOf(gridNow().kind, list[0]);
    const over = list.some((b) => { const s = sizeAt(b, v.pixels); return Math.max(s.w, s.h) > MOST || s.w * s.h > AREA; });
    return `${q.cols} × ${q.rows}: ${w} × ${h} pixels${over ? ', too big: use fewer pixels per square' : ''}`;
  };
  const v = await ask('Export Map', [
    ...boardField(),
    { key: 'format', label: 'Format', value: hex && last.format === 'uvtt' ? 'png' : last.format, options: [...(hex ? [] : [['uvtt', 'Universal VTT (grid, walls, lights)']]), ['png', 'PNG'], ['jpg', 'JPEG']] },
    { key: 'pixels', label: hex ? 'Pixels per Hex' : 'Pixels per Square', value: last.pixels, min: 10, max: 600, step: 1 },
    { key: 'grid', label: 'Grid', value: last.grid, options: [['no', 'Left Out'], ['yes', 'Drawn In']] },
    { key: 'quality', label: 'JPEG Quality', value: last.quality, range: true, min: 10, max: 100 },
    { key: 'gm', label: 'GM Only Layers', value: false, check: true },
  ], ['Export'], told({ pixels: last.pixels }), told);
  if (!v) return;
  last = { format: v.format, pixels: Math.round(v.pixels), grid: v.grid, gm: v.gm, quality: v.quality };
  try { localStorage.setItem(KEY, JSON.stringify(last)); } catch { /* full: not kept */ }
  const opts = { ...last };
  await exportWith({ grid: opts.grid === 'yes', gm: opts.gm }, async () => {
    await exporting(opts.format, () => exportReady(ed.doc));
    await exportBoards(opts.format, boardsFor(v), async (board) => {
      const picture = await draw(board, opts);
      if (opts.format !== 'uvtt') return picture;
      // Walls on a GM Only layer (a secret door) go in too: only the GM sees a tabletop's walls.
      const objects = ed.doc.layers.filter((l) => l.visible || isGm(l)).flatMap((l) => l.objects.filter((o) => o.visible));
      return uvttOf({ ...squaresOf('square', board), pixels: opts.pixels, ...sightOf(objects, board, CELL), image: base64(picture) });
    });
  });
}

export function activate(api) {
  api.formats.add({
    id: 'uvtt', name: 'Universal VTT', exts: ['uvtt', 'dd2vtt', 'df2vtt'], order: 70,
    export: { label: '&Map for Virtual Tabletop…', order: 70, run: exportMap },
  });
}
