// Commands: everything the menu (and some keys) can do.

import {
  ed, changed, checkpoint, undo, redo, canUndo, undoClash, behindScreen, select, selectedObjects, setDocument, markSaved, markUnsaved, drawingLayer, flash,
  inIsolation, isolate, isolationPath, insertObjects, boundsOf,
} from './editor.js';
import { newDocument, newLayer, parseDocument, serializeParts, cloneObjects, findObject, eachObject, isEditable, uid, isLive, newBoard, activeBoard, newPath, DEFAULT_STYLE } from './doc.js';
import { fontFamilies } from './fonts.js';
import { translate, scaleAbout, transformNow, geometryOf, subpaths, setSubpaths, subAt, removeNodesAt, bounds, unionBounds } from './geometry.js';
import { viewCenter, zoomMenu, zoomTo, fitArtboard, fitAll, fit } from './view.js';
import { ask, tell, notify, confirm, choose } from './dialog.js';
import { pathfinder, offsetPath, outlineStroke, join } from './paths.js';
import {
  group, ungroup, makeClip, makeMask, releaseMask, releaseClip, makeCompound, releaseCompound, createOutlines, arrange,
  makeBlend, releaseBlend, expandBlend, blendOptions,
  makeRepeat, releaseRepeat, expandRepeat, repeatOptions,
  makeWarpEnvelope, makeMeshEnvelope, makeTopEnvelope, releaseEnvelope, expandEnvelope, editEnvelopeContents,
  resetWithWarp, resetWithMesh,
} from './structure.js';
import { transformAgain, transformDialog } from './transform.js';
import { prepareText, relayout, typeStyle } from './type.js';
import { finishType, reloadType } from './tools/type.js';
import { readersFor, readWith, ownIn, saveFormats, saveFormatFor, baseName, docName, openerFor, openHook } from './formats.js';
import { stepBoard } from './artboards.js';
import { finishPath } from './tools/pen.js';
import { finishCurve } from './tools/curvature.js';
import { moveSelectedAnchors } from './tools/direct.js';
import { collectAssets, exportAssets } from './asset-export.js';
import { pickRecent } from './recent.js';
import { exportSlices, resetRotateView } from './tools/viewtools.js';
import { typeText } from './tools/type.js';
import { togglePanel, setPropertiesShown, panelName, collapseAll } from './dock.js';
import { boardsShown, onShownSide, resetModes, sectionDialog, addPageNumber, PAGE_MARK, PAGES_MARK } from './boards.js';
import { printDialog, togglePrintTiling } from './print.js';
import { mergeInks, inksFor, pruneInks } from './ink.js';
import * as loading from './loading.js';
import { working } from './working.js';
import { drawArtwork } from './render.js';
import { toggleBackdoor } from './claude.js';
import { preferencesDialog } from './prefs.js';
import { makeTracing, expandTracing, makeAndExpand, releaseTracing } from './trace.js';
import { traceSettings } from './trace-panel.js';
import { NAME, EXT } from './brand.js';
import { commands as commandRegistry, away, extensionNames } from './registry.js';
import { whenTight } from './memory.js';
import { untilResumed, togglePause, stopEverything, PAUSE, STOP_ALL } from './pause.js';
import { isPacked, unpacked } from './packed.js';
import { freshTab, closeActive, untitledName, switchTo, cycle, tabCount, documentList, plainView, openLater, dropTab, makeRoom, agentAtWork } from './tabs.js';
import { onPageText } from './page-text.js';
import { commandOff } from './library-state.js';

// Copied objects, and the CMYK numbers of their colours (ink.js), so they
// paste the same into another document.
let clipboard = [], clipInks = {};
// What was last copied, for other ways of pasting (paste-in-place). Not to be changed.
export const copied = () => ({ objects: clipboard, inks: clipInks });



// Before the document is closed or replaced (New, Open, Open Recent, closing
// the window): Save, Don't Save or Cancel, as Illustrator asks. Resolves
// whether to go on; Save goes on only once the document is saved.
export async function saveFirst() {
  if (!ed.dirty) return true;
  const n = await choose(`Save changes to the ${NAME} document "${docName()}" before closing?`, { buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2 });
  if (n === 0) return save();
  return n === 1;
}

// File > New: a new untitled document in a tab of its own (tabs.js).
function newDoc() {
  if (loading.busy()) return;
  finishType();
  freshTab();
  tell('', []);
  resetModes();
  setDocument(newDocument(), null, untitledName());
  fitArtboard();
}

// Once nothing is open, fn() is called: the New Document extension shows its page then. Returns what takes it back.
let onNoneOpen = null;
export function whenNoneOpen(fn) {
  onNoneOpen = fn;
  return () => { if (onNoneOpen === fn) onNoneOpen = null; };
}

// Nothing is open but the untitled document the app keeps: at the start, and
// after the last one closes.
export function noneOpen() {
  if (!agentAtWork() && !document.querySelector('dialog[open]')) onNoneOpen?.();
}

// File > Close (Ctrl+W): the document in front, after the save question. The
// last one leaves a new untitled document, as the app starts with. Resolves
// whether it closed.
const closeDoc = async () => !loading.busy() && (await saveFirst()) && closeFront();
async function closeFront() {
  finishType();
  if (!(await closeActive())) {
    tell('', []);
    resetModes();
    plainView();
    setDocument(newDocument(), null, untitledName(true));
    fitArtboard();
    noneOpen();
  }
  return true;
}

// Closing with several documents unsaved can ask about them all together: fn()
// resolves whether to go on, every document saved or let go (the Super Saver
// extension). Without it each is asked about in turn. Returns what takes it back.
let savesMany = null;
export function saveManyWith(fn) {
  savesMany = fn;
  return () => { if (savesMany === fn) savesMany = null; };
}
const asksTogether = () => !!savesMany && documentList().filter((d) => d.dirty).length > 1;

// The save question for a tab that isn't loaded (tabs.js), asked from what it
// keeps: Save loads it and saves it. Resolves 'saved', 'drop' or false (Cancel).
async function saveLater(d) {
  const n = await choose(`Save changes to the ${NAME} document "${d.name}" before closing?`, { buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2 });
  if (n === 2) return false;
  if (n === 1) return 'drop';
  return (await switchTo({ id: d.id })) && (await save()) ? 'saved' : false;
}

// File > Close All: each in turn, until one is cancelled. Tabs that aren't
// loaded go first, without loading those with nothing unsaved.
async function closeAll() {
  if (loading.busy()) return false;
  if (asksTogether()) {
    if (!(await savesMany())) return false;
    for (const d of documentList()) if (!d.active) dropTab(d.id);
    return closeFront();
  }
  for (const d of documentList()) {
    if (d.active || d.loaded) continue;
    const how = d.dirty ? await saveLater(d) : 'drop';
    if (!how) return false;
    if (how === 'drop') dropTab(d.id);
  }
  for (let n = tabCount(); n > 0; n--) if (!(await closeDoc())) return false;
  return true;
}

// The window is closing (the main process asks, app.js): every document with
// unsaved changes is brought to the front in turn and asked about (one that
// isn't loaded is asked about by name, and loaded only to be saved).
// Resolves whether to close; Cancel on any keeps the window.
// What has to be asked before the window goes (a laser at work): fn() resolves
// false to keep it open.
const closers = new Set();
export function beforeClosing(fn) { closers.add(fn); return () => closers.delete(fn); }
export async function closingWindow() {
  for (const fn of closers) if (await fn() === false) return false;
  if (asksTogether()) return !!(await savesMany());
  for (const d of documentList()) {
    if (!d.dirty) continue;
    if (!d.loaded) {
      if (!(await saveLater(d))) return false;
      continue;
    }
    if (!(await switchTo({ id: d.id }))) return false;
    if (!(await saveFirst())) return false;
  }
  return true;
}

async function open() {
  if (loading.busy()) return;
  loading.expect('Opening');
  try {
    const r = await window.bridge.openFile('open');
    if (r) await openBytes(r.path, r.bytes);
    // Several chosen: the rest wait in tabs that load when brought to the front.
    for (const p of r?.more || []) openLater(p);
  } catch (err) {
    loading.end();
    notify(`Could not open the file:\n${err.message}`);
  } finally {
    loading.end();
  }
}

// Opens a file from the recent list (kept by the main process), here or in a
// window of its own.
async function openRecent(path, newWindow) {
  const name = path.split(/[\\/]/).pop();
  try {
    if (newWindow) {
      await window.bridge.openRecentWindow(path);
      return;
    }
    if (loading.busy()) return;
    loading.expect('Opening');
    const r = await window.bridge.openRecent(path);
    if (r?.missing) {
      loading.end();
      flash(`${name} can't be found. It may have been moved or renamed, or its drive isn't connected.`);
    } else if (r) await openBytes(r.path, r.bytes);
  } catch (err) {
    loading.end();
    notify(`Could not open ${name}:\n${err.message}`);
  } finally {
    loading.end();
  }
}

async function openRecentPicker() {
  const pick = await pickRecent();
  if (pick) await openRecent(pick.path, pick.newWindow);
}

async function clearRecent() {
  if (await confirm('Clear the list of recently opened files?', { ok: 'Clear' })) await window.bridge.clearRecent();
}

// ---------- other file formats ----------

// What each part of reading a file says on the loading bar, and the stretch of
// the bar it fills. Counted parts say which one of how many they are at.
const PARTS = {
  scan: ['Reading the file', 0, 0.05],
  read: ['Reading the artwork', 0.05, 0.75],
  pictures: ['Pictures', 0.75, 0.8, true],
  build: ['Building the artwork', 0.8, 0.87],
  page: ['Page', 0, 0.9, true],
  type: ['Setting type', 0.87, 0.95, true],
  draw: ['Drawing the artwork', 0.95, 1],
  // Our own document has nothing else to wait for.
  drawOwn: ['Drawing the artwork', 0.1, 1],
};
const report = (part, done, total) => {
  const [text, from, to, counted] = PARTS[part];
  return loading.measure(counted ? `${text} ${Math.min(done + 1, total)} of ${total}` : text, from, to, done, total);
};

// A file in another format (formats.js) as { width, height, layers, warnings }.
async function importFile(name, bytes, purpose = 'open') {
  const readers = readersFor(name, bytes, purpose);
  if (readers === 'doc') throw new Error(`${NAME} documents can't be placed.`);
  return readWith(readers, name, bytes, { report, readLinked: window.bridge.readLinked, purpose });
}

// Finishes type that came without outlines. Resolves a function that tells
// what could not be kept.
async function settle(art) {
  const objs = art.layers.flatMap((l) => l.objects);
  if (objs.some((o) => o.text)) loading.step('Loading fonts');
  const missing = await prepareText(objs);
  // Type from a PDF or SVG brings its outlines along; the rest is set here.
  const drawn = objs.some((o) => o.text && o.nodes.length);
  const unset = objs.filter((o) => o.text && !o.nodes.length);
  for (let i = 0; i < unset.length; i++) {
    await report('type', i, unset.length);
    await relayout(unset[i], true);
  }
  const notes = [...art.warnings];
  if (missing.length) notes.push(`fonts that aren't installed: ${missing.join(', ')} (${drawn ? 'the type looks right until you edit it' : 'another font stands in for them; install them and open the file again'})`);
  return () => tell('Not quite the same as in the file', notes.map((n) => n[0].toUpperCase() + n.slice(1)));
}

// A file whose artwork all lies off its artboards would look empty, so zoom
// out until the artwork shows.
function showStrays() {
  const boxes = [...eachObject(ed.doc)].filter(([o, l]) => o.visible && l.visible).map(([o]) => bounds(o)).filter(Boolean);
  const boards = ed.doc.artboards.map((b) => ({ x: b.x, y: b.y, w: b.width, h: b.height }));
  const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  if (!boxes.length || boxes.some((a) => boards.some((b) => meets(a, b)))) return;
  const { x, y, w, h } = unionBounds([...boxes, ...boards]);
  fit({ x, y, width: w, height: h });
  flash('All the artwork is off the artboard.');
}

// Whether two paths name the same file (Windows doesn't mind the case).
const samePath = (a, b) => !!a && !!b && a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();

// Opens a file's bytes as a document in a tab of its own (tabs.js), with the
// loading bar up meanwhile. Cancel (while it is offered) leaves everything as
// it was. A document already open in a tab is brought to the front instead.
// into: a tab that isn't loaded (tabs.js), which takes the document, keeping
// its place; so does one already open for this file with nothing unsaved.
// Paused halfway (pause.js), a file is opened again from the start on Resume;
// one for a tab of its own (into) is tabs.js's to open again.
// back: for a document an agent opens behind the screen (tabs.js): no loading
// box, nothing drawn, and back() is awaited before it goes into its tab.
export async function openBytes(path, bytes, { into = null, back = null } = {}) {
  await openOnce(path, bytes, into, back);
  while (into == null && loading.wasPutDown()) {
    const real = /[\\/]/.test(path) && window.bridge.reopen;
    if (real) bytes = null;
    if (!(await untilResumed(real ? path : ''))) return;
    if (real) {
      loading.expect('Opening');
      const r = await window.bridge.reopen(path);
      if (!r || r.missing) { loading.end(); notify(`${path} can't be found. It may have been moved or renamed, or its drive isn't connected.`); return; }
      bytes = r.bytes;
    }
    await openOnce(path, bytes, null);
  }
}
async function openOnce(path, bytes, into, back = null) {
  // A file that opens something else (formats.js open.instead).
  const instead = /[\\/]/.test(path) && openerFor(path);
  if (instead) {
    loading.end();
    try { await instead(path); } catch (err) { notify(`Could not open ${path}:\n${err.message}`); }
    return;
  }
  const already = into == null && documentList().find((d) => samePath(d.path, path));
  if (already && !already.loaded && !already.dirty) into = already.id;
  else if (already && (await switchTo({ id: already.id }, true))) { loading.end(); return; }
  const source = /[\\/]/.test(path) ? path : null;
  loading.begin('Opening', path.split(/[\\/]/).pop(), { quiet: !!back });
  if (!back) flash('Opening…');
  if (bytes.length > 8 * 1048576) await loading.show();
  let failed = null;
  const opening = { name: path.split(/[\\/]/).pop(), size: bytes.length, maxPpi: 0 }, asked = into == null && !back;
  if (asked) await openHook('before', opening);
  try {
    loading.check();
    if (isPacked(bytes)) {
      loading.step('Reading the document');
      bytes = await unpacked(bytes, (done, total) => loading.measure('Reading the document', 0, 0.1, done, total));
      opening.size = bytes.length;
    }
    await makeRoom(bytes.length);
    await openHook('start', opening);
    whenTight(() => openHook('pressure', opening));
    const readers = readersFor(path, bytes);
    // A format may carry our whole document (an .ai that we wrote does, while
    // Illustrator's part is still the one we wrote beside it).
    const own = readers === 'doc' ? new TextDecoder().decode(bytes) : await ownIn(readers, bytes);
    if (own != null) {
      loading.step('Reading the document');
      await loading.frame();
      await back?.();
      const doc = parseDocument(own);
      const copy = await openHook('document', doc, opening);
      if (!back) await drawing();
      loading.noCancel();
      freshTab({ reuse: true, into, source });
      if (!back) tell('', []);
      resetModes();
      setDocument(doc, !copy && /[\\/]/.test(path) ? path : null, opening.title || baseName(path));
      if (copy) markUnsaved();
      fitArtboard();
      prepareText([...eachObject(ed.doc)].map(([o]) => o));
      if (!back) {
        await drawn('drawOwn');
        flash('');
      }
    } else {
      const art = await readWith(readers, path, bytes, { report, readLinked: window.bridge.readLinked, purpose: 'open', opening });
      // Type is set before the document is swapped in, so Cancel still works.
      const say = await settle(art);
      const doc = newDocument(art.width, art.height);
      if (art.layers.length) doc.layers = art.layers.map((l) => ({ ...newLayer(l.name), visible: l.visible !== false, locked: !!l.locked, ...(l.color && { color: l.color }), objects: l.objects }));
      // The top layer that can be drawn on (a file's hidden layers may be on top).
      doc.activeLayer = (doc.layers.findLast((l) => l.visible && !l.locked) || doc.layers[doc.layers.length - 1]).id;
      if (art.inks && Object.keys(art.inks).length) {
        doc.inks = art.inks;
        doc.inks = pruneInks(doc);
      }
      // Extension data a read hook gave the document (formats.onRead).
      if (art.ext && typeof art.ext === 'object' && Object.keys(art.ext).length) doc.ext = { ...doc.ext, ...art.ext };
      if (art.artboards) {
        doc.artboards = art.artboards.map((b) => newBoard(b.width, b.height, b.name, b.x, b.y));
        doc.activeArtboard = doc.artboards[0].id;
      }
      const copy = await openHook('document', doc, opening);
      if (back) await back();
      else await drawing();
      loading.noCancel();
      freshTab({ reuse: true, into, source });
      if (!back) tell('', []);
      resetModes();
      setDocument(doc, null, opening.title || baseName(path));
      if (copy) markUnsaved();
      fitArtboard();
      if (!back) {
        await drawn('draw');
        say();
        flash('');
        showStrays();
      }
    }
  } catch (err) {
    failed = err;
  }
  whenTight(null);
  loading.end();
  if (failed instanceof loading.Cancelled) flash('');
  else if (failed) {
    console.error(failed);
    if (back) throw failed;
    flash('');
    notify(`Could not open ${path}:\n${failed.message}`);
  } else if (asked) await openHook('opened', opening);
}

// The bar says the artwork is being drawn before the document is swapped in
// (drawing()). Drawing a big file takes seconds, so it goes in slices that
// fill the bar's last part, and the page gets a frame after each (drawn()).
// The bar stays up until the last slice has been painted. Placed artwork is
// drawn with the next render, along with the document it joins.
async function drawing() {
  loading.step('Drawing the artwork');
  await loading.frame();
}
async function drawn(part) {
  if (!part) {
    await loading.frame();
    await loading.frame();
    return;
  }
  await drawArtwork(async (done, total) => {
    await report(part, done, total);
    await loading.frame();
  });
}

// File > Place, and files dropped on the canvas: adds the artwork as a group,
// centred on `at` (or the view) and no bigger than the artboard. Resolves
// false if Cancel was pressed.
export async function placeBytes(name, bytes, at = viewCenter()) {
  const layer = drawingLayer();
  if (!layer) { loading.end(); return true; }
  loading.begin('Placing', name.split(/[\\/]/).pop());
  flash('Placing…');
  let failed = null;
  try {
    loading.check();
    const art = await importFile(name, bytes, 'place');
    const objs = art.layers.filter((l) => l.visible !== false).flatMap((l) => l.objects);
    if (!objs.length) throw new Error('There is no artwork in it.');
    loading.noCancel();
    checkpoint();
    ed.doc.inks = mergeInks(objs, art.inks, ed.doc);
    if (objs.length > 1) {
      const g = uid();
      for (const o of objs) o.groups = [g, ...(o.groups || [])];
    }
    insertObjects(layer, objs);
    const b = boundsOf(objs), { width, height } = activeBoard(ed.doc);
    const k = Math.min(1, width / b.w, height / b.h);
    for (const o of objs) {
      if (k < 1) transformNow(o, scaleAbout(b.x + b.w / 2, b.y + b.h / 2, k, k));
      transformNow(o, translate(at.x - b.x - b.w / 2, at.y - b.y - b.h / 2));
    }
    select(objs.map((o) => o.id));
    changed();
    await drawing();
    const say = await settle(art);
    await drawn();
    say();
    flash('');
  } catch (err) {
    failed = err;
  }
  loading.end();
  if (failed instanceof loading.Cancelled) {
    flash('');
    return false;
  }
  if (failed) {
    console.error(failed);
    flash('');
    notify(`Could not place ${name}:\n${failed.message}`);
  }
  return true;
}

async function place() {
  if (loading.busy()) return;
  loading.expect('Placing');
  try {
    const r = await window.bridge.openFile('place');
    if (r) await placeBytes(r.path, r.bytes);
  } catch (err) {
    loading.end();
    notify(`Could not place the file:\n${err.message}`);
  } finally {
    loading.end();
  }
}

// Whether our documents are saved compressed: fn() says so at each save (the
// Compressed Saving extension). Returns what takes it back.
let compresses = null;
export function compressWhen(fn) {
  compresses = fn;
  return () => { if (compresses === fn) compresses = null; };
}

// Writes the document in front in our own format through write(pieces, opts),
// which hands them to the main process.
export const saveOptions = () => ({ compress: !!compresses?.() });
export const writeOwn = (path, write = (pieces, opts) => window.bridge.writeFile(path, pieces, opts)) =>
  working('Saving', path.split(/[\\/]/).pop(), () => write(serializeParts(ed.doc), saveOptions()), { text: 'Writing the file' });

// Save As: our own document or another format that can be saved as (an
// Adobe Illustrator file), whichever the document was last saved as listed first.
async function saveAs() {
  try {
    const other = saveFormatFor(ed.filePath), kinds = ['doc', ...saveFormats().map((f) => f.id)];
    const first = other?.id || 'doc';
    const r = await window.bridge.chooseSave({ defaultPath: `${docName()}.${other ? other.exts[0] : EXT}`, first, kinds });
    if (!r) return false;
    if (r.kind !== 'doc') {
      const f = saveFormats().find((x) => x.id === r.kind);
      if (!f || !(await f.save.write(r.path, { title: docName() }))) return false;
    } else await writeOwn(r.path);
    markSaved(r.path);
    return true;
  } catch (err) {
    notify(`Could not save:\n${err.message}`);
    return false;
  }
}

async function save() {
  if (!ed.filePath) return saveAs();
  try {
    const other = saveFormatFor(ed.filePath);
    if (other) {
      const r = await other.save.write(ed.filePath, { title: docName() });
      if (r === null) return saveAs();
      if (!r) return false;
      markSaved(ed.filePath);
      return true;
    }
    await writeOwn(ed.filePath);
    markSaved(ed.filePath);
    return true;
  } catch (err) {
    notify(`Could not save ${ed.filePath}:\n${err.message}`);
    return false;
  }
}

// Type > Insert Special Character: into the type being edited, or as a new
// piece of type at the foot of the page.
function insertMark(mark) {
  if (!typeText(mark)) addPageNumber(mark);
}

// Cuts the segment that starts at node seg out of obj: a closed path opens
// there, an open one splits in two. Returns what is left of it.
function cutSegment(obj, seg) {
  const at = subAt(obj, seg), i = seg - at.start;
  const subs = subpaths(obj);
  const { nodes, closed } = subs[at.k];
  if (closed) {
    subs[at.k] = { nodes: [...nodes.slice(i + 1), ...nodes.slice(0, i + 1)], closed: false };
    return [setSubpaths(obj, subs)];
  }
  const parts = [nodes.slice(0, i + 1), nodes.slice(i + 1)].filter((n) => n.length > 1).map((n) => ({ nodes: n, closed: false }));
  if (obj.subs) {
    subs.splice(at.k, 1, ...parts);
    return [setSubpaths(obj, subs)].filter((o) => o.nodes.length);
  }
  return parts.map((s, k) => setSubpaths(k ? { ...structuredClone(obj), id: uid() } : obj, [s]));
}

function deleteSelection() {
  if (!ed.selection.size) return;
  checkpoint();
  const partial = ed.tool === 'direct';
  for (const layer of ed.doc.layers) {
    layer.objects = layer.objects.flatMap((o) => {
      if (!ed.selection.has(o.id)) return [o];
      if (!partial || isLive(o)) return [];
      // Direct Selection deletes only the chosen anchors (refitting the curve
      // around each gap) or the chosen segment.
      const set = ed.anchors.get(o.id);
      if (set?.size) {
        if (set.size >= o.nodes.length) return [];
        removeNodesAt(o, set);
        return o.nodes.length > 1 ? [o] : [];
      }
      if (ed.ui.segment?.id === o.id) return cutSegment(o, ed.ui.segment.seg);
      return [];
    });
  }
  select([]);
  changed();
}

export function nudge(dx, dy) {
  if (!ed.selection.size) return;
  checkpoint();
  if (ed.tool === 'direct' && ed.anchors.size) {
    moveSelectedAnchors(new Map(selectedObjects().map((o) => [o.id, geometryOf(o)])), dx, dy);
    return;
  }
  for (const o of selectedObjects()) transformNow(o, translate(dx, dy));
  changed();
}

function copy() {
  // Copies leave the groups around an isolated one behind.
  const depth = isolationPath().length;
  clipboard = selectedObjects().map((o) => {
    const c = structuredClone(o);
    if (c.groups) c.groups = c.groups.slice(depth);
    if (!c.groups?.length) { delete c.groups; delete c.clip; delete c.mask; }
    return c;
  });
  clipInks = inksFor(clipboard, ed.doc);
  if (clipboard.length) window.bridge?.markClip?.();
}

// Paste, Paste in Front and Paste in Back ask for a paste event, which
// onPaste answers (Ctrl+V gives one by itself): our own copy while the system
// clipboard still holds it, else what another program copied, as Illustrator
// takes it: a file copied in Explorer or a picture is placed, SVG markup is
// placed as artwork, other text becomes point type. Without an event (nothing
// that can take one has the focus), our own copy.
let pasteAsked = null;
function paste(where) {
  if (!window.bridge?.pasteEvent) return pasteOwn(where);
  const asked = pasteAsked = { where };
  window.bridge.pasteEvent();
  setTimeout(() => { if (pasteAsked === asked) { pasteAsked = null; pasteOwn(where); } }, 500);
}

const SVG_TEXT = /^\s*(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i;
export function onPaste(e) {
  if (isTyping(e.target) || ed.ui.typing || document.querySelector('dialog[open]') || (loading.busy() && !loading.quiet())) return;
  e.preventDefault();
  const where = pasteAsked?.where ?? 'center';
  pasteAsked = null;
  // A paste event's data is only readable while it is handled.
  const d = e.clipboardData;
  const files = [...(d?.files || [])];
  const text = d?.getData('text/plain') || '';
  pasteFrom(files, text, where);
}

async function pasteFrom(files, text, where) {
  const mine = await window.bridge?.clipIsMine?.().catch(() => false);
  if (mine || (!files.length && !text.trim())) return pasteOwn(where);
  // Words copied in Word or Excel come with a picture of them: the words are
  // what is wanted. A picture's own address beside it isn't.
  if (files.length === 1 && files[0].name === 'image.png' && text.trim() && !/^\s*(https?|file|data):\S+\s*$/i.test(text)) files = [];
  loading.expect('Placing');
  try {
    if (files.length) {
      const f = files[0];
      await placeBytes(f.name || `Pasted Image.${(f.type.split('/')[1] || 'png').replace('svg+xml', 'svg').replace('jpeg', 'jpg')}`, new Uint8Array(await f.arrayBuffer()));
    } else if (SVG_TEXT.test(text)) await placeBytes('Pasted Artwork.svg', new TextEncoder().encode(text));
    else await pasteText(text);
  } catch (err) {
    notify(`Could not paste:\n${err.message}`);
  } finally {
    loading.end();
  }
}

// Text from another program, as point type in the middle of the view.
async function pasteText(text) {
  const layer = drawingLayer();
  if (!layer) return;
  await fontFamilies().catch(() => {});
  finishType();
  checkpoint();
  const c = viewCenter();
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: '#000000', stroke: 'none' }, 'Type');
  const content = text.replace(/\r\n?/g, '\n').replaceAll(PAGE_MARK, '').replaceAll(PAGES_MARK, '').slice(0, 100000);
  o.text = { content, ...typeStyle, w: 0, m: [1, 0, 0, 1, c.x, c.y], glyphs: [] };
  insertObjects(layer, [o]);
  select([o.id]);
  changed();
  await relayout(o, true);
  const b = boundsOf([o]);
  if (b) transformNow(o, translate(c.x - (b.x + b.w / 2), c.y - (b.y + b.h / 2)));
  changed();
}

// where: 'center' (of the view), 'front' or 'back' (in place, top or bottom of the active layer).
function pasteOwn(where) {
  if (!clipboard.length) return;
  const layer = drawingLayer();
  if (!layer) return;
  checkpoint();
  const copies = cloneObjects(clipboard);
  ed.doc.inks = mergeInks(copies, clipInks, ed.doc);
  if (where === 'center') {
    const b = boundsOf(copies);
    const c = viewCenter();
    if (b) for (const o of copies) transformNow(o, translate(c.x - (b.x + b.w / 2), c.y - (b.y + b.h / 2)));
  }
  if (where === 'back' && !ed.isolate) layer.objects.unshift(...copies);
  else insertObjects(layer, copies);
  select(copies.map((o) => o.id));
  changed();
}

async function askOffset() {
  if (!ed.selection.size) return;
  const v = await ask('Offset Path', [
    { key: 'd', label: 'Offset', value: 10 },
    { key: 'join', label: 'Joins', value: 'miter', options: [['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']] },
    { key: 'limit', label: 'Miter limit', value: 4, min: 1 },
  ]);
  if (v) offsetPath(v.d, v.join, v.limit);
}

// Lock or hide the selection (prop 'locked' / 'visible' set to value).
function setFlag(prop, value) {
  const objs = selectedObjects();
  if (!objs.length) return;
  checkpoint();
  for (const o of objs) o[prop] = value;
  select([]);
  changed();
}

// Unlock All / Show All, selecting what was revealed.
function clearFlag(prop, cleared) {
  const ids = [];
  for (const [o, layer] of eachObject(ed.doc)) {
    if (o[prop] === cleared || !layer.visible || layer.locked) continue;
    ids.push(o.id);
  }
  if (!ids.length) return;
  checkpoint();
  for (const id of ids) findObject(ed.doc, id).obj[prop] = cleared;
  select(ids.filter((id) => {
    const f = findObject(ed.doc, id);
    return isEditable(f.obj, f.layer);
  }));
  changed();
}

function selectAll() {
  finishPath();
  finishCurve();
  const ids = [];
  // In a PDF document, only what is on the side being shown.
  for (const [o, layer] of eachObject(ed.doc)) if (isEditable(o, layer) && inIsolation(o) && onShownSide(bounds(o))) ids.push(o.id);
  select(ids);
  if (ed.tool === 'direct') {
    for (const o of selectedObjects()) ed.anchors.set(o.id, new Set(o.nodes.map((_, i) => i)));
  }
}

const commands = {
  'file.new': newDoc,
  'file.open': open,
  'file.close': closeDoc,
  'file.close-all': closeAll,
  // The open documents (tabs.js): Ctrl+F6 and Ctrl+Tab, with Shift backwards (app.js).
  'window.next-document': () => cycle(1),
  'window.previous-document': () => cycle(-1),
  'file.open-recent': openRecentPicker,
  'file.clear-recent': clearRecent,
  'file.save': save,
  'file.save-as': saveAs,
  'file.save-and-close': async () => { if (await save() && await closingWindow()) window.bridge.closeWindow(); },
  'file.place': place,
  'file.export-slices': exportSlices,
  'file.print': printDialog,
  // An artboard document numbers its artboards too, so it may start a section.
  // The rest of the pdf.* commands are Print Pages' (app/extensions/print-pages).
  'pdf.section': () => sectionDialog(),
  'type.page-number': () => insertMark(PAGE_MARK),
  'type.page-count': () => insertMark(PAGES_MARK),
  // Automatic page numbers (type.page-numbers and the rest) are an extension's
  // (app/extensions/page-numbers).
  'view.guides': () => { ed.guides = ed.guides === false; flash(`Bleed and margin guides ${ed.guides ? 'on' : 'off'}`); changed('overlay'); },
  // The dock's panels (dock.js): each opens, or closes if open.
  'window.pages': () => togglePanel('pages'),
  'view.reset-rotate': resetRotateView,
  'view.print-tiling': togglePrintTiling,
  'edit.undo': () => { finishPath(); finishType(); return undoEither(); },
  'edit.redo': () => { finishType(); redo(); },
  // One's own, whatever the other has done since (editor.js).
  'edit.undo-mine': () => { finishPath(); finishType(); undo('user'); },
  'edit.redo-mine': () => { finishType(); redo('user'); },
  'edit.undo-agent': () => { finishPath(); finishType(); if (!undo('agent')) flash('The agent has changed nothing in this document.'); },
  'edit.redo-agent': () => { finishType(); redo('agent'); },
  'edit.cut': () => { copy(); deleteSelection(); },
  'edit.copy': copy,
  'edit.paste': () => paste('center'),
  'edit.paste-front': () => paste('front'),
  'edit.paste-back': () => paste('back'),
  'edit.delete': deleteSelection,
  'edit.select-all': selectAll,
  'edit.deselect': () => { finishPath(); finishCurve(); finishType(); select([]); },
  'edit.preferences': () => preferencesDialog(),
  'object.front': () => arrange('front'),
  'object.forward': () => arrange('forward'),
  'object.backward': () => arrange('backward'),
  'object.back': () => arrange('back'),
  'object.lock': () => setFlag('locked', true),
  'object.unlock-all': () => clearFlag('locked', false),
  'object.hide': () => setFlag('visible', false),
  'object.show-all': () => clearFlag('visible', true),
  'object.group': group,
  'object.ungroup': ungroup,
  'object.isolate': () => {
    const g = selectedObjects().find((o) => o.groups)?.groups;
    if (ed.isolate) isolate(null);
    else if (g) isolate(g[0]);
  },
  'object.clip': makeClip,
  'object.release-clip': releaseClip,
  'object.mask': makeMask,
  'object.release-mask': releaseMask,
  'object.compound': makeCompound,
  'object.blend-make': makeBlend,
  'object.blend-release': releaseBlend,
  'object.blend-expand': expandBlend,
  'object.blend-options': blendOptions,
  'object.repeat-radial': () => makeRepeat('radial'),
  'object.repeat-grid': () => makeRepeat('grid'),
  'object.repeat-mirror': () => makeRepeat('mirror'),
  'object.repeat-release': releaseRepeat,
  'object.repeat-expand': expandRepeat,
  'object.repeat-options': repeatOptions,
  'object.envelope-warp': makeWarpEnvelope,
  'object.envelope-mesh': makeMeshEnvelope,
  'object.envelope-top': makeTopEnvelope,
  'object.envelope-release': releaseEnvelope,
  'object.envelope-expand': expandEnvelope,
  'object.envelope-edit': editEnvelopeContents,
  'object.envelope-reset-warp': resetWithWarp,
  'object.envelope-reset-mesh': resetWithMesh,
  'trace.make': () => makeTracing(traceSettings()),
  'trace.make-expand': () => makeAndExpand(traceSettings()),
  'trace.release': () => releaseTracing(),
  'trace.expand': () => expandTracing(),
  // Object > Expand: tracings, else envelopes, repeats, blends.
  'object.expand': () => (selectedObjects().some((o) => o.image && o.trace) ? expandTracing() : expandEnvelope() || expandRepeat() || expandBlend()),
  'window.image-trace': () => togglePanel('trace'),
  'assets.add-single': () => collectAssets(false),
  'assets.add-multiple': () => collectAssets(true),
  'assets.export': exportAssets,
  'window.asset-export': () => togglePanel('assets'),
  'window.layers': () => togglePanel('layers'),
  'window.properties': () => setPropertiesShown(),
  'window.backdoor': () => toggleBackdoor(),
  'object.release-compound': releaseCompound,
  'object.join': join,
  'object.offset': askOffset,
  'object.outline-stroke': outlineStroke,
  'object.transform-again': transformAgain,
  'type.outlines': createOutlines,
  'view.smart-guides': () => { ed.snap = !ed.snap; flash(`Smart Guides ${ed.snap ? 'on' : 'off'}`); },
  'view.outline': () => { ed.outline = !ed.outline; flash(ed.outline ? 'Outline view' : 'Preview'); changed(); },
  'view.zoom-in': () => zoomMenu(1),
  'view.zoom-out': () => zoomMenu(-1),
  'view.fit': fitArtboard,
  'view.fit-all': () => fitAll(boardsShown()),
  'view.prev-board': () => { stepBoard(-1); fitArtboard(); },
  'view.next-board': () => { stepBoard(1); fitArtboard(); },
  'view.actual': () => zoomTo(1),
  'view.collapse-all': collapseAll,
};
for (const k of ['move', 'rotate', 'reflect', 'scale', 'shear']) commands[`transform.${k}`] = () => transformDialog(k);
for (const k of ['color', 'swatches', 'stroke', 'gradient', 'transparency', 'align', 'pathfinder', 'character', 'paragraph']) commands[`window.${k}`] = () => togglePanel(k);
for (const k of ['unite', 'minusFront', 'intersect', 'exclude', 'divide', 'trim', 'merge', 'crop', 'minusBack']) commands[`pathfinder.${k}`] = () => pathfinder(k);
// The built-in commands go in the registry, where extensions add theirs (and
// may shadow these).
for (const [id, fn] of Object.entries(commands)) commandRegistry.add(id, { run: fn }, 'core');

// Menu accelerators reach us even while a field has focus; there the text
// field should get the edit, not the document.
const TEXT_EDITS = {
  'edit.undo': 'undo', 'edit.redo': 'redo', 'edit.cut': 'cut',
  'edit.copy': 'copy', 'edit.paste': 'paste', 'edit.select-all': 'selectAll',
};

// True when el takes typed text (not for checkboxes or colour inputs).
export function isTyping(el = document.activeElement) {
  if (!el) return false;
  if (el.tagName === 'INPUT') return ['text', 'number', 'search'].includes(el.type);
  return el.tagName === 'TEXTAREA' || el.isContentEditable;
}

// Chromium keeps one undo list for the whole page, so in a field nothing was
// typed in, Undo would take back what was typed in another: only the field last
// typed in has an undo of its own, and anywhere else it is the document's.
let typedIn = null;
window.addEventListener('input', (e) => { typedIn = e.target; }, true);
export const undoesItself = (el = document.activeElement) => isTyping(el) && el === typedIn;

// Ctrl+Z takes back what came last. With an agent's change last while the user
// was changing things too, it asks whose; pressed again soon after, the same.
let picked = null;   // { by, at }
async function undoEither() {
  if (behindScreen() || !undoClash(agentAtWork())) { undo(); return; }
  let by = picked && performance.now() - picked.at < 4000 ? picked.by : null;
  if (!by) by = ['user', 'agent'][await choose('Undo whose change?', { buttons: ['Undo Mine', 'Undo Agent', 'Cancel'], defaultId: 0, cancelId: 2 })];
  if (!by) return;
  picked = { by, at: performance.now() };
  undo(by);
}

const LIBRARY = /^(extensions|tools|themes)\.library$/;
const FILES = /^file\./;
export function run(id) {
  // Always works: over a file loading, a dialog, anything (pause.js).
  if (id === PAUSE) { togglePause(); return; }
  if (id === STOP_ALL) { stopEverything(); return; }
  // Nothing else happens while a file is loading (loading.js), but for one an
  // agent opens behind the screen: then only what opens, closes or writes files waits.
  if (loading.busy() && (!loading.quiet() || FILES.test(id))) {
    if (loading.quiet()) flash(`${loading.what()} for the agent. Try again once it has.`);
    return;
  }
  if (ed.ui.typing && (id === 'edit.undo' || id === 'edit.redo')) {
    // What is being typed is the user's, whatever an agent does meanwhile.
    if (id === 'edit.undo') undo(canUndo('user') ? 'user' : null);
    else redo('user');
    reloadType();
    return;
  }
  if (isTyping() && TEXT_EDITS[id] && (undoesItself() || !/\.(un|re)do$/.test(id))) {
    document.execCommand(TEXT_EDITS[id]);
    return;
  }
  // Text highlighted in the Agent Backdoor's chat (page-text.js).
  if (TEXT_EDITS[id] && onPageText(id)) return;
  // From one library straight to the other (library.js), but nothing else past a dialog.
  if ([...document.querySelectorAll('dialog[open]')].some((d) => !(LIBRARY.test(id) && d.classList.contains('lib')))) return;
  // A file picked from File > Open Recent carries its path.
  if (id.startsWith('file.recent:')) {
    openRecent(id.slice('file.recent:'.length), false);
    return;
  }
  // An open document picked from the foot of the Window menu (menus.js).
  if (id.startsWith('window.doc:')) {
    switchTo({ id: Number(id.slice('window.doc:'.length)) });
    return;
  }
  const fn = commandRegistry.get(id)?.run;
  if (!fn) {
    const medium = commandRegistry.allOwners(id).map(away).find(Boolean);
    if (medium) flash(`That works in ${extensionNames.get(medium) || medium} documents.`);
    return;
  }
  const off = commandOff(id);
  if (off) { flash(`${off.name || (off.panel ? panelName(off.panel) : 'That tool')} is off in the Tools Library.`); return; }
  const out = fn();
  for (const heard of runListeners) { try { heard(id, out); } catch (e) { console.error(e); } }
  return out;
}

// Listeners hear every registered command run, with what it returned (a
// promise for one that asks), for the Actions panel's recording.
const runListeners = new Set();
export function onRun(fn) { runListeners.add(fn); return () => runListeners.delete(fn); }

// Every command id, for the Agent Backdoor's run_command.
export const commandIds = () => commandRegistry.ids();
