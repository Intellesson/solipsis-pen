// Adobe Illustrator: opens and places .ai files (import-ai.js reads
// Illustrator's own data; a file without it falls to the PDF reader), and
// saves documents as .ai (ai-save.js: Illustrator's data, the PDF pages, and
// our whole document, ai-own.js). The main process wraps the parts
// (electron/ai-container.js) and keeps the .ai paths the page may write.

import { notify } from '/js/dialog.js';
import { importAi } from './import-ai.js';
import { aiPayload } from './ai-save.js';
import { ownDocument } from './ai-own.js';
import * as loading from '/js/loading.js';
import { bigDoc } from '/js/working.js';
import { ed, flash } from '/js/editor.js';
import { leftOut } from '/js/markup.js';
import { POSTSCRIPT, baseName } from '/js/formats.js';
import { NAME } from '/js/brand.js';

const MARKERS = /%%Creator: Adobe Illustrator|%AI5_FileFormat/;

// Illustrator's own data, if it can be read. A PDF without it (or that it
// can't make sense of) is left to the PDF reader; plain PostScript has no
// such fallback.
async function readAi(bytes, { readLinked, report, opening }) {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  try {
    const native = await importAi(bytes, readLinked, report, opening);
    if (native) return native;
  } catch (err) {
    if (err instanceof loading.Cancelled) throw err;
    console.error(err);
  }
  if (!head.includes('%PDF-')) throw new Error(POSTSCRIPT);
  return null;
}

// Writes the document as .ai, titled title. False if cancelled, null if the file on disk is
// no longer one we wrote (then Save As is offered instead).
async function writeAi(path, { title }) {
  loading.begin('Saving', baseName(path));
  try {
    if (bigDoc()) await loading.show();
    const payload = await aiPayload(ed.doc, { title });
    loading.noCancel();
    loading.step('Writing the file');
    const r = await window.bridge.writeAi(path, payload);
    if (r?.refused) {
      loading.end();
      await notify(`${path.split(/[\\/]/).pop()} has been changed by another program since ${NAME} saved it, so ${NAME} won't save over it. Choose where to save instead.`);
      return null;
    }
    // What Illustrator's data can't carry (raster effects) is still in the
    // file's PDF pages and our own copy, but Illustrator won't show it.
    const lost = leftOut(ed.doc);
    if (lost.length) flash(`Illustrator won't show ${lost.join(', ').toLowerCase()}: its data leaves them out (they're kept for ${NAME}).`);
    return true;
  } catch (err) {
    if (err instanceof loading.Cancelled) return false;
    throw err;
  } finally {
    loading.end();
  }
}

export function activate(api) {
  api.formats.add({
    id: 'ai', name: 'Adobe Illustrator', exts: ['ai'], order: 10,
    open: {
      priority: 30,
      sniff: (head, ext) => head.includes('%PDF-') || (head.startsWith('%!PS') && ext === 'ai' && MARKERS.test(head)),
      read: readAi,
      own: ownDocument,
    },
    save: { write: writeAi },
  });
}
