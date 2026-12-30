// The program's name for the main process and the build, from app/brand.json.
// app/js/brand.js is the page's copy of the same rules; test/brand.mjs checks
// that the two agree.
//
// name: what people and agents see (window titles, dialogs, PDF Creator).
// id:   what's stored: the document's `format`, the marks in .ai files we
//       write, the user data folder, the app:// host (which is also where the
//       page's localStorage lives) and the MCP server's name. formerIds are
//       ids used before: what they named still opens.
// ext:  our documents' extension (the id if it isn't given); formerExts still
//       open. chainExt: a Document Chain file's (app/extensions/document-chain).
//       packExt: a package of extensions to share (ext-package.js).

const brand = require('../app/brand.json');

const ID_RULE = /^[a-z][a-z0-9]{1,30}$/;
for (const id of [brand.id, ...brand.formerIds]) {
  if (!ID_RULE.test(id)) throw new Error(`app/brand.json: "${id}" won't do as an id (lowercase letters and digits, starting with a letter)`);
}

const EXT_RULE = /^[a-z0-9]{1,12}$/;
const ext = brand.ext || brand.id;
const exts = [...new Set([ext, ...(brand.formerExts || [])])];
for (const e of exts) {
  if (!EXT_RULE.test(e)) throw new Error(`app/brand.json: "${e}" won't do as an extension (lowercase letters and digits, no dot)`);
}

const chainExt = brand.chainExt || `${ext}chain`;
if (!EXT_RULE.test(chainExt) || exts.includes(chainExt)) throw new Error(`app/brand.json: "${chainExt}" won't do as the chain extension`);

const packExt = brand.packExt || `${ext}ex`;
if (!EXT_RULE.test(packExt) || packExt === chainExt || exts.includes(packExt)) throw new Error(`app/brand.json: "${packExt}" won't do as the extension packages' extension`);

const ids = [brand.id, ...brand.formerIds];
// The mark in an .ai we write: a PDF name, and a comment prefix in text form.
const mark = (id) => id[0].toUpperCase() + id.slice(1);

module.exports = {
  name: brand.name,
  formerNames: brand.formerNames || [],
  id: brand.id,
  ids,
  formerIds: brand.formerIds,
  ext,
  exts,
  chainExt,
  packExt,
  docType: `${brand.name} Document`,
  mark: mark(brand.id),
  marks: ids.map(mark),
  mcp: brand.id,
  // Where new versions are: { repo: 'owner/name' on GitHub, tag: what our tags start with }.
  updates: brand.updates || null,
  // The official extension library: { repo: 'owner/name' on GitHub, folder: ours in it }.
  library: brand.library || null,
  // How the Microsoft Store knows us, once we are in it (electron-builder.store.js).
  store: brand.store || null,
  tagline: brand.tagline || '',   // under the name on the title card (splash.js)
  publisher: brand.publisher,
  appId: `${brand.publisherId}.${brand.id}`,
};
