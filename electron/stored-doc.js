// A tab put away (app/js/tabs.js storePieces) as the file its document saves to,
// made a piece at a time, so a big document is saved without being loaded
// again. No Electron; test/super-saver.mjs runs it.

'use strict';

const REF = /"ref":"([\w-]{1,64})"/g;

// read(n) resolves piece n as bytes, undefined past the last, null when it is
// damaged. Piece 0 is the tab's state and undo history, 1 the document
// without its pictures; the rest are { strings } (the history's) and { pictures }.
// Nothing is made of a damaged one.
async function* storedDocument(read) {
  const piece = async (n) => {
    const p = await read(n);
    if (p === null || (n < 2 && !p)) throw new Error('Its stored copy is damaged.');
    return p;
  };
  const doc = await piece(1);
  if (doc.subarray(0, 10).toString('latin1') !== '{"format":' || doc.at(-1) !== 0x7d) throw new Error('Its stored copy is damaged.');
  // Pictures only the undo history uses stay out of the file.
  const refs = new Set();
  for (const m of doc.toString('latin1').matchAll(REF)) refs.add(m[1]);
  yield doc.subarray(0, -1);
  let any = false;
  for (let n = 2; ; n++) {
    const p = await piece(n);
    if (!p) break;
    if (p.subarray(0, 12).toString('latin1') !== '{"pictures":') continue;
    for (const [ref, url] of Object.entries(JSON.parse(p.toString('utf8')).pictures)) {
      if (!refs.has(ref)) continue;
      yield `${any ? ',' : ',"assets":{'}${JSON.stringify(ref)}:${JSON.stringify(url)}`;
      any = true;
    }
  }
  yield any ? '}}' : '}';
}

// A name typed for a new file as one the system takes, without the extension.
function fileStem(name, ext = '') {
  let s = String(name ?? '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (ext && s.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) s = s.slice(0, -ext.length - 1);
  s = s.slice(0, 120).replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
  return s || 'Untitled';
}

module.exports = { storedDocument, fileStem };
