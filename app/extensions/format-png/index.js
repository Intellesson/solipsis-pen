// PNG export: each artboard as a picture, at a scale, on a transparent or
// white background.

import { toSVG, exportReady } from '/js/markup.js';
import { pngOf } from '/js/raster.js';
import { ask } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';

// An artboard as PNG bytes.
async function renderPng(board, scale, background) {
  const { width, height } = board;
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (w * h > 2.6e8 || Math.max(w, h) > 16384) throw new Error(`${w} x ${h} px is too big. Choose a smaller scale.`);
  return pngOf(toSVG(ed.doc, { board, crop: true, size: `width="${w}" height="${h}"` }), w, h, background === 'white');
}

async function exportPng() {
  const v = await ask('Export as PNG', [
    ...boardField(),
    { key: 'scale', label: 'Scale', value: '1', options: [['1', '1x'], ['2', '2x'], ['3', '3x'], ['4', '4x'], ['4.1667', '300 ppi'], ['0.5', '0.5x']] },
    { key: 'bg', label: 'Background', value: 'none', options: [['none', 'Transparent'], ['white', 'White']] },
  ]);
  if (!v) return;
  await exporting('png', () => exportReady(ed.doc));
  await exportBoards('png', boardsFor(v), (board) => renderPng(board, Number(v.scale), v.bg));
}

export function activate(api) {
  api.formats.add({
    id: 'png', name: 'PNG Image', exts: ['png'], order: 50,
    export: { label: '&PNG…', accelerator: 'CmdOrCtrl+Alt+Shift+S', order: 20, run: exportPng },
  });
}
