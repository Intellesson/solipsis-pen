// The program's name for the page, from app/brand.json. electron/brand.js is
// the main process's copy of the same rules; test/brand.mjs checks that the
// two agree.
//
// NAME: what people and agents see. Never write the name out anywhere else.
// ID:   what's stored (the document's `format`, the marks in .ai files we
//       write, the MCP server's name). IDS adds the ids used before, so
//       whatever they named still opens.
// EXT:  our documents' extension; EXTS adds the ones used before.
// CHAIN_EXT: a Document Chain file's extension (app/extensions/document-chain).
// PACK_EXT: an extension package's (app/extensions/extension-sharing).

import brand from '../brand.json' with { type: 'json' };

export const NAME = brand.name;
export const ID = brand.id;
export const IDS = [brand.id, ...brand.formerIds];
export const EXT = brand.ext || brand.id;
export const EXTS = [...new Set([EXT, ...(brand.formerExts || [])])];
export const CHAIN_EXT = brand.chainExt || `${EXT}chain`;
export const PACK_EXT = brand.packExt || `${EXT}ex`;
export const DOC_TYPE = `${NAME} Document`;
const mark = (id) => id[0].toUpperCase() + id.slice(1);
export const MARK = mark(ID);
export const MARKS = IDS.map(mark);
export const MCP = ID;

// Static markup names the program with <span data-brand></span> in text, and
// with {app} in a title, placeholder or aria-label. Runs once at start
// (app.js), before anything is shown.
export function fillBrand(root = document) {
  for (const el of root.querySelectorAll('[data-brand]')) el.textContent = NAME;
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    for (const el of root.querySelectorAll(`[${attr}*="{app}"]`)) el.setAttribute(attr, el.getAttribute(attr).replaceAll('{app}', NAME));
  }
  if (!document.title) document.title = NAME;
}
