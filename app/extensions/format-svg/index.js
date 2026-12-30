// SVG: opens and places SVG files (import-svg.js), and exports artboards as SVG.

import { importSvg } from './import-svg.js';
import * as loading from '/js/loading.js';
import { toSVG, exportReady } from '/js/markup.js';
import { ask } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';

async function exportSvg() {
  const fields = boardField(), v = fields.length ? await ask('Export as SVG', fields) : {};
  if (!v) return;
  await exporting('svg', () => exportReady(ed.doc));
  // With one artboard the artwork round it is kept too.
  await exportBoards('svg', boardsFor(v), (board) => toSVG(ed.doc, { board, crop: fields.length > 0 }));
}

export function activate(api) {
  api.formats.add({
    id: 'svg', name: 'SVG Image', exts: ['svg'], order: 20,
    open: {
      priority: 10,
      sniff: (head, ext) => ext === 'svg' || head.includes('<svg'),
      async read(bytes) {
        loading.step('Reading the artwork');
        await loading.frame();
        return importSvg(new TextDecoder().decode(bytes));
      },
    },
    export: { label: '&SVG…', order: 10, run: exportSvg },
  });
}
