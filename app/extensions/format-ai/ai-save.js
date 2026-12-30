// File > Save As > Adobe Illustrator (*.ai). Puts together what the
// main process writes (electron/ai-container.js):
//
// - Illustrator's native data (export-ai.js), in blocks.
// - In the PDF form, the PDF that is the file itself: the pages as our PDF
//   export makes them (pdf-export.js), so the file previews and opens
//   anywhere. The native data goes inside it where Illustrator keeps its own,
//   in /PieceInfo /Illustrator /Private: the header comments as AIMetaData,
//   the artwork's bounds as AIPrivateData1, then the whole data in deflated
//   blocks as AIPrivateData2 and on (the layout of Illustrator 9's own saves).
// - Our own document and a hash of the native data (ai-own.js), so we
//   reopens its own file with nothing lost.
//
// AI_FORM says which form Save As writes. 'pdf' is the safe one: whatever
// Illustrator makes of the native data, every program (Illustrator included)
// can open the PDF. 'text' is the native data as a plain PostScript-style
// file, as Illustrator 8 and older saved, with nothing to fall back on.
// Which form Illustrator reads as its own is still to be tried in it.
//
// Pictures: the native data carries their pixels, deflated (Illustrator's own
// way); our part carries the PNG or JPEG bytes as they are (not base64);
// the PDF page carries them as the PDF export makes them, which shrinks those
// with more detail than 300 ppi needs.

import * as loading from '/js/loading.js';
import { writeNative } from './export-ai.js';
import { ownPart, ownText, hashParts, deflate } from './ai-own.js';
import { makePdf, settingsOf } from '/ext/format-pdf/pdf-export.js';
import { pdfExport } from '/js/doc.js';
import { pagesOf, modeOf } from '/js/boards.js';
import { exportReady, exportArt } from '/js/markup.js';
import { NAME } from '/js/brand.js';

export const AI_FORM = 'pdf';

const ascii = (s) => new TextEncoder().encode(s);

// Everything the main process needs to write doc as an .ai: resolves
// { form, pdf, meta, blocks, hash, own: { json, pictures }, text, versions }.
// opts: { title, form, dialect, own (false leaves our part out) }.
export async function aiPayload(doc, { title = 'Untitled', form = AI_FORM, dialect, own = true } = {}) {
  await exportReady(doc);
  loading.step('Writing the Illustrator data');
  // The export layers (automatic page numbers) go to Illustrator as artwork.
  const art = exportArt(modeOf(doc)?.flatten?.(doc) || doc, doc);
  const blocks = [];
  const native = await writeNative(art, async (bytes) => {
    blocks.push(form === 'text' ? bytes : await deflate(bytes));
  }, {
    title: `${title}.ai`, dialect,
    progress: (done, total) => loading.measure('Writing the Illustrator data', 0, 0.6, Math.min(done, total), total),
  });
  const out = { form, versions: { container: native.dialect.container, roundtrip: native.dialect.roundtrip } };
  if (form === 'text') {
    out.blocks = blocks;
    out.hash = await hashParts([concat(blocks)]);
    if (own) {
      loading.step(`Keeping the ${NAME} document`);
      out.text = await ownText(doc, out.hash);
    }
    return out;
  }
  // As Illustrator 9 does: the bounds in a plain first block, then the data.
  const box = native.box.map((v) => Math.round(v * 1e4) / 1e4);
  const first = ascii(`%%BoundingBox: ${Math.floor(box[0])} ${Math.floor(box[1])} ${Math.ceil(box[2])} ${Math.ceil(box[3])}\r\n%%HiResBoundingBox: ${box.join(' ')}\r\n`);
  out.meta = ascii(native.header);
  out.blocks = [first, ...blocks];
  out.hash = await hashParts(out.blocks);
  if (own) {
    loading.step(`Keeping the ${NAME} document`);
    out.own = await ownPart(doc);
  }
  loading.step('Laying out the pages');
  const s = pdfExport({ ...settingsOf(doc), marks: false, spreads: false, range: '', view: false });
  out.pdf = await makePdf(doc, s, pagesOf(doc), title);
  return out;
}

function concat(list) {
  const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of list) { out.set(b, at); at += b.length; }
  return out;
}
