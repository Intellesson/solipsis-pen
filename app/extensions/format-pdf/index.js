// PDF: opens and places PDF files, a page per artboard (import-pdf.js), and
// exports them (pdf-export.js: the dialog, presets and picture compression).
// The main process prints the pages and finishes the file.

import { importPdf } from './import-pdf.js';
import { exportPdfDialog } from './pdf-export.js';
import { finishType } from '/js/tools/type.js';
import { docName } from '/js/formats.js';

async function readPdf(bytes, { report }) {
  const art = await importPdf(bytes, report);
  // Illustrator puts a page saying this in files saved without a PDF copy.
  const words = art.layers.flatMap((l) => l.objects).map((o) => o.text?.content || '').join(' ');
  if (/saved without PDF Content/i.test(words)) {
    throw new Error('This .ai file was saved without "Create PDF Compatible File", so only the program that made it can read it. Open it there and save it again with that option ticked.');
  }
  return art;
}

export function activate(api) {
  api.formats.add({
    id: 'pdf', name: 'PDF', exts: ['pdf'], order: 30,
    open: { priority: 20, sniff: (head) => head.includes('%PDF-'), read: readPdf },
    export: {
      label: 'P&DF…', order: 30,
      run: () => { finishType(); return exportPdfDialog(docName()); },
    },
  });
}
