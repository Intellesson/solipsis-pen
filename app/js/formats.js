// File formats: what the app can open, place, save as and export, other than
// our own document. Each is an entry in the formats registry (registry.js),
// added by a format extension (app/extensions/format-*) through
// api.formats.add(). An entry:
//
//   { id, name, exts, order?,
//     open?: { priority, sniff(head, ext), read(bytes, ctx), own?(bytes), instead?(path) },
//     place?: false,
//     save?: { write(path, { title }) },
//     export?: { label, accelerator?, order?, run() } }
//
// - open: sniff() says whether the file may be this format, from its first
//   1024 bytes (as text) and its extension. The formats that say yes are tried
//   highest priority first: read() resolves { width, height, layers, warnings,
//   inks?, artboards? }, or null to let the next one try. ctx is { name,
//   report(part, done, total), readLinked(path), purpose }: purpose is 'open'
//   (a document of its own) or 'place' (artwork going into one, so a format
//   may give less, such as a flattened picture). own(bytes), if given,
//   resolves our own document's text kept inside such a file, or null.
//   instead(path), if given, is for a file with that extension that isn't
//   artwork but opens something else (a Document Chain file opens its first
//   document): every way of opening hands it the file's path instead.
// - place: false keeps the format out of File > Place.
// - save: Save As offers it beside our own document; write() resolves true,
//   false if cancelled, or null when the file may no longer be written (Save
//   As is offered instead). Only kinds the main process can write are
//   offered (the .ai container lives there).
// - export: an item in File > Export, command file.export-<id>.
//
// Whatever reads, the extensions' read hooks (api.formats.onRead, registry
// readHooks) see the result next and may add to it: art.ext becomes the opened
// document's extension data (the brushes extension puts an .ai's brushes there).
//
// The main process hears the list (bridge.setFormats) for its dialogs.

import { notify } from './dialog.js';
import { formats, readHooks, openHooks } from './registry.js';
import { ed, flash } from './editor.js';
import { pagesOf, boardTitle, modeOf } from './boards.js';
import { NAME, EXTS } from './brand.js';
import * as loading from './loading.js';
import { working, writing } from './working.js';

export const POSTSCRIPT = `This is a PostScript file (EPS, or Illustrator 8 and older), which ${NAME} cannot read. Save it from Illustrator as .ai, .svg or .pdf.`;

const ascii = (bytes, n) => String.fromCharCode(...bytes.subarray(0, n));
export const extOf = (name) => String(name).split('.').pop().toLowerCase();
export const baseName = (p) => String(p).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
export const docName = () => (ed.filePath ? baseName(ed.filePath) : ed.docName);

const byOrder = (a, b) => (a.order ?? 50) - (b.order ?? 50);
const list = () => formats.entries().map(([id, f]) => ({ ...f, id }));
export const formatOf = (id) => { const f = formats.get(id); return f ? { ...f, id } : null; };

// What a file is, going by its content first: 'doc' (our own document), or the
// formats that may read it, the likeliest first. Throws if none would.
export function readersFor(name, bytes, purpose = 'open') {
  const ext = extOf(name), head = ascii(bytes, 1024);
  if (EXTS.includes(ext) || head.trimStart().startsWith('{')) return 'doc';
  const found = list().filter((f) => f.open && (purpose !== 'place' || f.place !== false) && safely(() => f.open.sniff(head, ext)))
    .sort((a, b) => (b.open.priority || 0) - (a.open.priority || 0));
  if (found.length) return found;
  if (head.startsWith('%!PS') || ext === 'eps') throw new Error(POSTSCRIPT);
  throw new Error(`${NAME} does not know this kind of file.`);
}
const safely = (fn) => { try { return fn(); } catch { return false; } };

// What opens a file of this name in place of reading it as artwork
// (open.instead), or null.
export function openerFor(name) {
  const ext = extOf(name);
  const f = list().find((x) => typeof x.open?.instead === 'function' && x.exts.includes(ext));
  return f ? f.open.instead : null;
}

// Reads a file with the first of the formats that will.
export async function readWith(readers, name, bytes, ctx) {
  for (const f of readers) {
    const art = await f.open.read(bytes, { name, ...ctx });
    if (art) return afterRead(art, f.id, name, ctx.purpose);
  }
  throw new Error(`${NAME} could not read ${String(name).split(/[\\/]/).pop()}.`);
}

// Our own document kept inside a file of another format, or null.
export async function ownIn(readers, bytes) {
  for (const f of readers) {
    const text = f.open.own ? await f.open.own(bytes) : null;
    if (text != null) return text;
  }
  return null;
}

// Reads some artwork in a format, for agents and scripts: art, as read() gives it.
export async function readFormat(id, bytes, name = `artwork.${id}`) {
  const f = formatOf(id);
  if (!f?.open) throw new Error(`Reading ${id.toUpperCase()} is not available: its extension is off.`);
  const art = await f.open.read(bytes, { name, report: async () => {}, readLinked: async () => null, purpose: 'place' });
  if (!art) throw new Error(`That is not ${f.name}.`);
  return afterRead(art, id, name, 'place');
}

// The extensions' read hooks (formats.onRead), each in turn; one that fails
// is left out.
async function afterRead(art, format, name, purpose = 'open') {
  for (const [id, fn] of readHooks.entries()) {
    try { await fn(art, { format, name, purpose }); } catch (err) { console.error(`The read hook ${id} failed:`, err); }
  }
  return art;
}

// The extensions' open hooks (formats.onOpen), one part of them. before(opening)
// and opened(opening), once it is drawn, are only for what the user opens, not a
// tab loaded again; the others are for every reading. Resolves
// whether any said yes. Cancel goes through; a hook that fails is left out.
export async function openHook(part, ...args) {
  let yes = false;
  for (const [id, hook] of openHooks.entries()) {
    try { if (await hook[part]?.(...args)) yes = true; } catch (err) {
      if (err instanceof loading.Cancelled) throw err;
      console.error(`The open hook ${id} failed:`, err);
    }
  }
  return yes;
}

// The formats Save As offers beside our own document, and the one a path is in.
export const saveFormats = () => list().filter((f) => f.save).sort(byOrder);
export const saveFormatFor = (path) => (path ? saveFormats().find((f) => f.exts.includes(extOf(path))) : null) || null;

// File > Export's items, in order.
export const exportFormats = () => list().filter((f) => f.export).sort((a, b) => byOrder(a.export, b.export));

// What the main process needs for its dialogs.
export function dialogFormats() {
  return list().sort(byOrder).map((f) => ({
    id: f.id, name: f.name, exts: f.exts, open: !!f.open, place: !!f.open && f.place !== false, export: !!f.export, save: !!f.save,
  }));
}
let sent = '', queued = false;
function sendFormats() {
  queued = false;
  const text = JSON.stringify(dialogFormats());
  if (text === sent) return;
  sent = text;
  window.bridge?.setFormats?.(JSON.parse(text));
}
formats.onChange(() => { if (!queued) { queued = true; queueMicrotask(sendFormats); } });

// ---------- exporting boards ----------

// The boards to export: the only one there is, or whichever are asked for.
// A page layout exports its pages; its parents and overflow are not pages.
export const boardField = () => (pagesOf().length < 2 ? [] : [
  { key: 'boards', label: modeOf()?.boardsName || 'Artboards', value: 'all', options: [['all', `All ${pagesOf().length}`], ...pagesOf().map((b) => [b.id, boardTitle(ed.doc, b)])] },
]);
export const boardsFor = (v) => (!v?.boards || v.boards === 'all' ? pagesOf() : pagesOf().filter((b) => b.id === v.boards));

// Runs fn(), a part of exporting in a format, with the loading bar up.
const exportName = (kind) => `${docName()}.${formatOf(kind)?.exts[0] || kind}`;
export const exporting = (kind, fn, opts) => working('Exporting', exportName(kind), fn, { text: 'Preparing the artwork', ...opts });

// Exports each board as a file of its own, made by make(board). kind: the
// format's id, whose name and extensions the save dialog offers.
export async function exportBoards(kind, boards, make) {
  try {
    const files = [];
    await exporting(kind, async () => {
      for (const [i, b] of boards.entries()) {
        await loading.measure(boards.length > 1 ? `${boardTitle(ed.doc, b)} (${i + 1} of ${boards.length})` : 'Drawing the artwork', 0, 1, i, boards.length);
        if (boards.length < 2) loading.step('Drawing the artwork');
        files.push({ suffix: `-${b.name}`, data: await make(b) });
      }
      loading.check();
    }, { cancel: true });
    await writing('Exporting', () => window.bridge.saveAs({ kind, defaultPath: exportName(kind), ...(files.length > 1 ? { files } : { data: files[0].data }) }));
  } catch (err) {
    if (err instanceof loading.Cancelled) return;
    notify(`Could not export:\n${err.message}`);
  }
}
