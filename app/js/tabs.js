// Several documents open in one window, as Illustrator's document tabs: a
// strip above the canvas with a tab for each, its name, * while it has unsaved
// changes and a close button. Clicking a tab brings it to the front,
// middle-clicking closes it, dragging moves it along the strip; Ctrl+Tab and
// Ctrl+F6 (with Shift, backwards) go round them (app.js).
//
// The document in front is live in `ed`, as it always was. Every other tab
// keeps its whole working state as a session (editor.js exportSession, the
// same one reload.js carries across a reload): the document, its pictures and
// group looks, undo and redo, whether it is saved and where, its view, its
// selection and isolation. With it go its document mode's state (which side of
// a print layout shows, boards.js modeStates) and its drawn artwork
// (render.js keepArtwork), so a tab comes back at once, without being parsed
// or drawn again. The tool, the colours for new objects and Smart Guides are
// the window's, not a document's, and stay as they are.
//
// New and Open make a tab (freshTab(), then the caller puts the document in);
// an untitled document nobody has touched is used instead, as Illustrator's
// start. Closing is commands.js's (the save question); closeActive() then takes
// the tab away. A reload keeps every tab (keep() below).
//
// Light tabs: only KEEP tabs stay loaded behind the one in front (fewer when
// their pictures pass PICTURE_BUDGET or the page's memory runs high); the
// least recently used of the rest let their documents go (release()). One
// with no unsaved changes keeps only its name and the file it came from; one
// with unsaved changes is first written, with its pictures and undo history,
// to a file of the main process's (bridge.tabStore, checked against what was
// written). Opening several files at once makes only the first loaded; the
// rest are tabs that have not loaded yet (openLater()). Bringing such a tab to
// the front loads it (loadTab(): from its stored file, back with its unsaved
// changes and still tied to its path, or by opening its file again into the
// same tab), so switchTo() may resolve later: await it. A tab not loaded
// shows in the strip and the Window menu as any other.

import {
  ed, changed, exportSession, importSession, historyMemo, setParkedDocuments, markOf, remark, setDocument, markSaved,
  flushChanges, dropChanges, setBehind, seen, pruneSelection, setAuthor, foldRun,
} from './editor.js';
import { keepArtwork, bringArtwork, drawArtwork, forgetScreenUrls } from './render.js';
import { assets, groupLooks, eachObject, newDocument, parseDocument, serializeParts, pictureBatches, takePictures } from './doc.js';
import { sweep, used, limit } from './memory.js';
import { openBytes, copied, run } from './commands.js';
import { modeStates, restoreModeStates } from './boards.js';
import { tools } from './tools/index.js';
import { finishType, takeTyping, giveTyping } from './tools/type.js';
import { finishPath } from './tools/pen.js';
import { finishCurve, takeCurve, giveCurve } from './tools/curvature.js';
import { tell, notify } from './dialog.js';
import { keep, beforeReload } from './reload.js';
import { pageTextKey } from './page-text.js';
import { refreshMenu } from './menus.js';
import { agentTools, commands, tabMarks } from './registry.js';
import { tightNames } from './tab-names.js';
import * as loading from './loading.js';
import { untilResumed, onReopen, filesDown, onRest } from './pause.js';

// The active tab's session is null: its document is the one in ed. A tab
// that isn't loaded has no session and `later`: { name, path, source, dirty,
// store } (store: the key of its stored file, when it has unsaved changes).
// source is the file its document came from (an Illustrator file opens
// untitled, with no path), used reads it again; used is when it was last in front.
let tabs = [{ id: 1, session: null }];
let active = 0, nextId = 2, untitled = 0;

// How many tabs stay loaded behind the one in front, and how much their
// pictures may come to (characters of data URLs) before fewer do.
const KEEP = 3;
const PICTURE_BUDGET = 256 * 1048576;
// Undo history bigger than this isn't written with a stored tab.
const HISTORY_BUDGET = 192 * 1048576;

// What New calls a document: Untitled-1, Untitled-2…, as Illustrator does;
// from 1 again (afresh) when the last one open was closed.
export const untitledName = (afresh = false) => { if (afresh) untitled = 0; return `Untitled-${++untitled}`; };

const nameOf = (s) => (s.filePath ? String(s.filePath).split(/[\\/]/).pop() : s.docName || 'Untitled');
const dirtyOf = (i) => {
  const t = tabs[i];
  if (t.later) return !!t.later.dirty;
  return t.session ? t.session.version !== t.session.savedVersion : ed.dirty;
};

// The open documents, in the strip's order: { id, name, path, dirty, active,
// loaded, source } (loaded false: it loads when brought to the front; source:
// the file it came from, which an untitled one may have too).
export const documentList = () => tabs.map((t, i) => {
  if (t.later) return { id: t.id, name: t.later.name, path: t.later.path || null, dirty: !!t.later.dirty, active: false, loaded: false, source: t.later.source || null };
  const s = t.session || ed;
  return { id: t.id, name: nameOf(s), path: s.filePath || null, dirty: dirtyOf(i), active: i === active, loaded: true, source: t.source || null };
});
// The document in tab id while it is loaded, else null.
export const documentOf = (id) => {
  const i = tabs.findIndex((t) => t.id === id);
  return i < 0 ? null : i === active ? ed.doc : tabs[i].session?.doc || null;
};
// Whether any open document has unsaved changes (the window's close asks then).
export const anyDirty = () => tabs.some((_, i) => dirtyOf(i));
export const tabCount = () => tabs.length;
export const activeIndex = () => active;
// The documents not in front, for what must keep results for every open document.
setParkedDocuments(() => tabs.filter((t) => t.session).map((t) => t.session.doc));

// Not while a file is loading or a dialog is up: they work on the document in front.
const settled = () => (!loading.busy() || (loading.quiet() && !reading)) && !document.querySelector('dialog[open]');

// Transient drawing state that belongs to the document being left.
function clearTransient() {
  Object.assign(ed.ui, {
    marquee: null, hoverId: null, penId: null, penHandles: [], preview: null, previewD: null,
    segment: null, gradient: null, guides: [], pivot: null, caret: null, key: null, typing: null, touch: null, ring: null,
  });
  ed.drawInside = null;
  if (ed.drawMode === 'inside') ed.drawMode = 'normal';
}

// ---------- working behind the screen ----------

// An agent has a place of its own: the tab it works in, and in each document
// a view, a selection and a side of its own. Each of its calls runs in
// behind(): ed is given the agent's place for as long as the call takes and
// the user's again after it, while the canvas, the panels and the tab strip
// keep showing the user's document (editor.js behindScreen()). So the user can
// look at or work on anything while an agent goes through a whole book. What
// the agent changes in the document in front shows as it is changed.
//
// A call holds the page only while it computes. What takes long and doesn't
// need the document (reading a file, making a picture) goes in aside(), which
// gives the user's place back meanwhile. A dialog that comes up during a call
// needs the user, so then the agent's document does come to the front.
let home = null;     // during a call: { tab, place, ui, changed, … }, the user's
let desk = null;     // the tab the agent works in
// Runs are told apart across reloads too, since the history carries them.
const nextRun = () => Math.max(Date.now(), runNo + 1);
let working = false;
export const agentAtWork = () => working;
let runNo = 0, edited = false, base = null;   // this run; whether it changed anything; where the user was as it began
let stint = null;    // { version, length } of the history as the document was taken up
let reading = false; // a file is being read whose pictures go in the map of the document in front
let loadedOne = false;
let atHome = [];
let shut = 0;        // until when no call begins: the page is about to reload

export const whenHome = () => (home ? new Promise((r) => { atHome.push(r); }) : Promise.resolve());
const cameHome = () => { const all = atHome; atHome = []; for (const r of all) r(); };

const place = () => ({ view: { ...ed.view }, selection: [...ed.selection], isolate: ed.isolate, modes: modeStates() });
function takePlace(p) {
  for (const k of Object.keys(ed.view)) if (!(k in p.view)) delete ed.view[k];
  Object.assign(ed.view, p.view);
  ed.selection.clear();
  ed.anchors.clear();
  for (const id of p.selection) ed.selection.add(id);
  ed.isolate = p.isolate;
  restoreModeStates(p.modes);
  pruneSelection();
}
const where = () => JSON.stringify([tabs[active].id, ed.view, [...ed.selection], ed.isolate, ed.ui.side]);

// What one agent run did to a document undoes as one step, whatever the user
// did in between (editor.js undo()): its calls carry the run's number. Only the
// latest are kept apart, for the agent's own undo.
function startStint() { seen.clear(); stint = { version: ed.version }; }
function endStint() {
  const t = tabs[active];
  if (home && t === home.tab && (ed.version !== stint.version || seen.has('doc') || seen.has('style'))) home.changed = true;
  if (ed.version === stint.version) return;
  edited = true;
  foldRun(ed.undoStack, runNo, 10);
}

// The document in ed goes back into its tab, and tab i's comes out, neither drawn.
function putAside() {
  flushChanges();
  endStint();
  const t = tabs[active], s = exportSession();
  t.agent = place();
  for (const k of ['tool', 'style', 'well', 'snap']) delete s[k];
  s.memo = historyMemo();
  // The user's own place in it is kept for them.
  const own = t === home.tab ? home.place : t.theirs;
  if (own) Object.assign(s, { view: own.view, selection: own.selection, isolate: own.isolate, modes: own.modes });
  else s.modes = t.agent.modes;
  s.artwork = t.art;
  t.theirs = t.art = null;
  t.session = s;
  t.used = Date.now();
}
function takeUp(i) {
  const t = tabs[i], s = t.session;
  active = i;
  t.session = null;
  t.theirs = { view: s.view, selection: s.selection || [], isolate: s.isolate ?? null, modes: s.modes };
  t.art = s.artwork;
  const carried = copiedParts();
  importSession(s, { quiet: true });
  putBack(carried);
  restoreModeStates(s.modes);
  if (t.agent) takePlace(t.agent);
  dropChanges();
  startStint();
}

// Not in the middle of something done with the mouse, nor of a word.
let down = false, lastKey = 0;
window.addEventListener('keydown', (e) => { if (!e.target?.closest?.('#claude')) lastKey = performance.now(); }, true);
window.addEventListener('pointerdown', () => { down = true; }, true);
for (const k of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(k, () => { down = false; }, true);
async function still() {
  for (const end = Date.now() + 60000; (down || ed.ui.dragging) && Date.now() < end;) await new Promise((r) => setTimeout(r, 30));
  for (const end = Date.now() + 3000; performance.now() - lastKey < 300 && Date.now() < end;) await new Promise((r) => setTimeout(r, 30));
}

async function enter() {
  await still();
  flushChanges();
  home = { tab: tabs[active], place: place(), anchors: new Map(ed.anchors), ui: { ...ed.ui }, drawInside: ed.drawInside, drawMode: ed.drawMode, changed: false, held: [], typing: takeTyping(), curve: takeCurve() };
  setBehind(true);
  setAuthor({ run: runNo });
  clearTransient();
  Object.assign(ed.ui, { dragging: false, temp: null, space: false });
  startStint();
}
function leave() {
  if (!home) return;
  const h = home;
  if (tabs[active] === h.tab) {
    flushChanges();
    endStint();
    h.tab.agent = place();
  } else {
    putAside();
    takeUp(tabs.indexOf(h.tab));
    h.tab.theirs = h.tab.art = null;
  }
  for (const k of Object.keys(ed.ui)) if (!(k in h.ui)) delete ed.ui[k];
  Object.assign(ed.ui, h.ui);
  takePlace(h.place);
  for (const [id, set] of h.anchors) if (ed.selection.has(id)) ed.anchors.set(id, set);
  ed.drawInside = h.drawInside;
  ed.drawMode = h.drawMode;
  dropChanges();
  home = null;
  setBehind(false);
  setAuthor(null);
  giveTyping(h.typing);
  giveCurve(h.curve);
  changed(h.changed ? 'doc' : 'selection');
  cameHome();
  again(h.held);
}

// The agent's document comes to the front after all, with the call still going.
export function surface() {
  if (!home) return;
  const h = home, t = tabs[active], followed = base === h.where;
  flushChanges();
  endStint();
  if (t !== h.tab) {
    h.tab.session.artwork = keepArtwork();
    bringArtwork(t.art);
  }
  t.theirs = t.art = null;
  t.undrawn = false;
  home = null;
  desk = t;
  setBehind(false);
  if (followed) base = where();
  changed();
  renderTabs();
  if (t === h.tab) { giveTyping(h.typing); giveCurve(h.curve); }
  cameHome();
}
new MutationObserver((list) => {
  if (home && list.some((m) => m.target.nodeName === 'DIALOG' && m.target.open)) surface();
}).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });

// Runs one of an agent's calls in its place. Rejects if the document it was
// working in has been closed.
export async function behind(fn) {
  if (home) return fn();
  while (Date.now() < shut) await new Promise((r) => setTimeout(r, 200));
  if (desk && !tabs.includes(desk)) {
    desk = null;
    throw new Error(`The user has closed the document you were working in. ${listText()}`);
  }
  if (base === null) base = where();
  const from = where();
  await enter();
  home.where = from;
  const lots = tabs.length;
  try {
    await sitDown();
    return await fn();
  } finally {
    if (home) desk = tabs[active];
    leave();
    setAuthor(null);
    if (tabs.length !== lots || loadedOne) { loadedOne = false; lighten(); tidySoon(); }
  }
}
async function sitDown() {
  if (desk && desk !== tabs[active]) {
    if (!(await switchTo({ id: desk.id }))) throw new Error('The document you were working in can\'t be loaded just now.');
  } else if (tabs[active].agent) takePlace(tabs[active].agent);
}
// Part of a call that takes long and doesn't touch the document.
export async function aside(fn) {
  if (!home) return fn();
  const from = home.where;
  desk = tabs[active];
  leave();
  try {
    return await fn();
  } finally {
    await enter();
    home.where = from;
    await sitDown();
  }
}

// A run (one prompt) begins in the document the user has in front.
export function beginRun() {
  if (home) return;
  runNo = nextRun();
  working = true;
  desk = null;
  edited = false;
  for (const t of tabs) t.agent = null;
  base = where();
}
// As it ends, the user is shown where the agent got to if they haven't moved
// since they asked: what it selected, and the page it went to if going there
// was all it did ("show me page 57"). Otherwise nothing moves.
// on: it may go on from there (an agent elsewhere, which never says it is done).
export async function endRun({ on = false } = {}) {
  await whenHome();
  working = false;
  for (const t of tabs) { const stack = t === tabs[active] ? ed.undoStack : t.session?.undo; if (stack) foldRun(stack, runNo); }
  const d = desk, p = d?.agent, stayed = base === where();
  if (!on) desk = null;
  if (p && stayed && tabs.includes(d)) {
    if (d === tabs[active]) {
      takePlace(edited ? { ...place(), selection: p.selection, isolate: p.isolate } : p);
      changed();
    } else if (!edited && await switchTo({ id: d.id })) {
      takePlace(p);
      changed();
    }
  }
  if (!on) for (const t of tabs) t.agent = null;
  edited = false;
  base = on ? where() : null;
}

// The next call is an undo step of its own.
export function oneStep() { runNo = nextRun(); working = true; }

// While a call holds the page, what the user does waits a moment: it is meant
// for the document they see, not for the one the agent has in hand. Once the
// call is over it is done after all (again()), but for moves and the wheel.
const DROPPED = new Set(['pointermove', 'mousemove', 'wheel']);
const HELD = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'paste', 'drop'];
for (const k of [...HELD, ...DROPPED]) {
  window.addEventListener(k, (e) => {
    if (!home || !e.isTrusted || e.target?.closest?.('#claude, dialog') || pageTextKey(e)) return;
    if (!DROPPED.has(k) && k !== 'paste' && k !== 'drop' && home.held.length < 200) home.held.push(e);
    if (k !== 'pointermove') e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true, passive: false });
}
function again(held) {
  for (const e of held) {
    const target = e.target?.isConnected ? e.target : null;
    if (!target) continue;
    const on = target.dispatchEvent(new e.constructor(e.type, e));
    // What the browser would have done with the key itself.
    if (e.type !== 'keydown' || !on || !target.matches?.('input, textarea, [contenteditable]') || document.activeElement !== target || e.ctrlKey || e.metaKey || e.altKey) continue;
    if (e.key.length === 1) document.execCommand('insertText', false, e.key);
    else if (e.key === 'Enter' && !target.matches('input')) document.execCommand('insertText', false, '\n');
    else if (e.key === 'Backspace') document.execCommand('delete');
  }
}

// Puts the document in front aside into its tab.
function park() {
  tools[ed.tool]?.deactivate?.();
  finishPath();
  finishCurve();
  finishType();
  const s = exportSession();
  // The window's, not the document's.
  for (const k of ['tool', 'style', 'well', 'snap']) delete s[k];
  s.memo = historyMemo();
  s.modes = modeStates();
  s.artwork = keepArtwork();
  // Only the pictures it uses (the map may still hold another document's).
  const used = usedRefs(s.doc, s.undo, s.redo);
  s.assets = s.assets.filter(([k]) => used.has(k));
  tabs[active].session = s;
  tabs[active].used = Date.now();
  clearTransient();
}

// The pictures a document uses, in it or in its undo and redo history.
const REF = /"ref":"([\w-]+)"/g;
// The pictures each undo snapshot names (snapshots are never changed).
const snapRefs = new WeakMap();
function usedRefs(doc, ...stacks) {
  const out = new Set();
  const scan = (text) => { for (const m of text.matchAll(REF)) out.add(m[1]); };
  // A picture extension data names (an image brush's) counts too.
  for (const [o] of eachObject(doc)) { if (o.image?.ref) out.add(o.image.ref); if (o.ext) scan(JSON.stringify(o.ext)); }
  if (doc.ext) scan(JSON.stringify(doc.ext));
  // Each snapshot is looked through once (snapRefs); the strings it shares
  // with the snapshots looked through alongside it, once a call.
  const memo = new Map();
  const refsIn = (text) => {
    let r = memo.get(text);
    if (r === undefined) { r = text.includes('"ref"') ? [...text.matchAll(REF)].map((m) => m[1]) : null; memo.set(text, r); }
    return r;
  };
  for (const stack of stacks) {
    for (const snap of stack || []) {
      let refs = snapRefs.get(snap);
      if (!refs) {
        refs = new Set();
        // Document data (a symbol's art, an image brush) as it was then.
        const ext = snap.doc?.ext;
        if (ext && !memo.has(ext)) memo.set(ext, refsIn(JSON.stringify(ext)));
        for (const k of (ext && memo.get(ext)) || []) refs.add(k);
        for (const l of snap.doc?.layers || []) {
          for (const j of l.objects || []) {
            const r = typeof j === 'string' && refsIn(j);
            if (r) for (const k of r) refs.add(k);
          }
        }
        snapRefs.set(snap, refs);
      }
      for (const k of refs) out.add(k);
    }
  }
  return out;
}

// Leaves in the pictures map only what the document in front uses, and lets
// go of screen copies no loaded document has.
function tidyPictures() {
  const used = usedRefs(ed.doc, ed.undoStack, ed.redoStack);
  // What was copied may yet be pasted here (File > New, then Paste).
  for (const m of JSON.stringify(copied().objects).matchAll(REF)) used.add(m[1]);
  for (const k of [...assets.keys()]) if (!used.has(k)) assets.delete(k);
  const kept = new Set(assets.keys());
  for (const t of tabs) for (const [k] of t.session?.assets || []) kept.add(k);
  forgetScreenUrls((ref) => kept.has(ref));
}

// The pictures and group looks of what was copied, which may yet be pasted
// into the document coming to the front: taken from the maps before they are
// given to that document, then put back with putBack().
function copiedParts() {
  const pictures = [], looks = [];
  const { objects } = copied();
  for (const m of JSON.stringify(objects).matchAll(REF)) {
    const v = assets.get(m[1]);
    if (v) pictures.push([m[1], v]);
  }
  for (const o of objects) for (const g of o.groups || []) if (groupLooks.has(g)) looks.push([g, groupLooks.get(g)]);
  return { pictures, looks };
}
function putBack({ pictures, looks }) {
  for (const [k, v] of pictures) if (!assets.has(k)) assets.set(k, v);
  for (const [k, v] of looks) if (!groupLooks.has(k)) groupLooks.set(k, v);
}

// ---------- letting documents go ----------

// Keeps at most KEEP tabs loaded behind the one in front, the most recently
// used, and fewer while their pictures pass PICTURE_BUDGET or the page's
// memory is more than half full. The rest let their documents go.
function lighten() {
  const mem = globalThis.performance?.memory;
  const tight = mem && mem.jsHeapSizeLimit && mem.usedJSHeapSize > mem.jsHeapSizeLimit * 0.5;
  const loaded = tabs.filter((t) => t.session && !t.writing && !t.closing && t !== home?.tab && t !== desk).sort((a, b) => (b.used || 0) - (a.used || 0));
  let pictures = 0;
  loaded.forEach((t, n) => {
    for (const [, v] of t.session.assets || []) pictures += v.length;
    if (tight || n >= KEEP || (n > 0 && pictures > PICTURE_BUDGET)) release(t);
  });
}

// Before a big document is read: every tab behind lets its document go, one
// at a time, waiting for what has to be written, so that only the document in
// front and the one coming are ever in the page together. big: the file's
// size in bytes, if known.
const BIG_FILE = 48 * 1048576;
export async function makeRoom(big = 0) {
  if (big < BIG_FILE && used() < limit() * 0.25) return;
  let went = false;
  for (const t of tabs.slice()) {
    if (!t.session || t.closing || !tabs.includes(t)) continue;
    if (!t.writing) release(t);
    if (t.writing) await t.writing;
    went = true;
  }
  if (went) tidyPictures();
  await sweep();
}

// Paused (pause.js): every document stays as it is (the user, 2026-12-23: a
// pause lets go of nothing, it only keeps more from building up). Only what
// reading files left behind, which no document uses, is cleared, by
// tidySoon(), never mid-read.
onRest(async (wanted) => {
  tidySoon();
  await new Promise((r) => setTimeout(r, 50));
  if (wanted() && !loading.busy()) await sweep();
});

// Lets tab t's document go. Without unsaved changes it keeps only the file to
// read again; with them (or with no file at all) it is written away first,
// and keeps its document until the writing is done. whole: written away in
// any case, with its view and undo history.
function release(t, whole = false) {
  if (t === home?.tab) return;
  const s = t.session;
  const name = nameOf(s), path = s.filePath || null, dirty = s.version !== s.savedVersion;
  const source = path || t.source || null;
  if (!dirty && source && !whole) {
    t.session = null;
    t.later = { name, path, source, dirty: false };
    dropOld(t);
    tidySoon();
    return;
  }
  const store = window.bridge?.tabStore;
  if (!store) return;
  const key = crypto.randomUUID();
  // In pieces, one at a time: a whole book as one string stopped the page.
  const write = async () => { for (const piece of storePieces(s, source)) await store.write(key, piece); };
  t.writing = write().then(() => {
    t.writing = null;
    // Brought back to the front, or closed, meanwhile: the file isn't needed.
    if (t.session !== s || !tabs.includes(t)) { store.drop(key); return; }
    t.session = null;
    t.later = { name, path, source, dirty, store: key };
    dropOld(t);
    tidySoon();
    renderTabs();
  }, (err) => {
    t.writing = null;
    store.drop(key);
    console.error(`Could not put ${name} away:`, err);
  });
}
// The stored file a tab was last brought back from, no longer needed.
function dropOld(t) {
  if (t.oldStore) window.bridge?.tabStore?.drop(t.oldStore);
  t.oldStore = null;
}
let tidying = false;
function tidySoon() {
  if (tidying) return;
  tidying = true;
  // Not while a document is being read: the pictures read so far are in the
  // map already, and no document uses them yet.
  const go = () => { if (loading.busy()) { setTimeout(go, 500); return; } tidying = false; tidyPictures(); };
  setTimeout(go, 0);
}

// A stored tab, a piece at a time: where it is saved and its undo history,
// each object's text in it a number; the document as our document's text
// (group looks in it, no pictures); then { strings } (those texts) and
// { pictures }, in lots.
const LOT = 8 * 1048576;
function* storePieces(s, source) {
  const strings = [], index = new Map();
  const pack = (stack) => (stack || []).map((snap) => ({
    version: snap.version, by: snap.by, run: snap.run, passed: snap.passed,
    ...(snap.from && { from: pack([snap.from])[0] }),
    doc: {
      ...snap.doc,
      layers: snap.doc.layers.map((l) => ({
        ...l,
        objects: l.objects.map((j) => {
          let n = index.get(j);
          if (n === undefined) { n = strings.length; strings.push(j); index.set(j, n); }
          return n;
        }),
      })),
    },
  }));
  let history = { undo: pack(s.undo), redo: pack(s.redo) };
  if (strings.reduce((n, j) => n + j.length, 0) > HISTORY_BUDGET) { history = null; strings.length = 0; }
  const state = {
    version: s.version, savedVersion: s.savedVersion, undone: s.undone, seq: s.seq, filePath: s.filePath || null, docName: s.docName,
    view: s.view, selection: s.selection, isolate: s.isolate, outline: s.outline, modes: s.modes, source, mark: markOf(s.undo),
  };
  yield JSON.stringify({ v: 2, state, history });
  yield JSON.stringify({ ...s.doc, looks: Object.fromEntries(s.looks || []) });
  for (let i = 0; i < strings.length;) {
    const lot = [];
    for (let n = 0; i < strings.length && n < LOT; i++) { lot.push(strings[i]); n += strings[i].length; }
    yield JSON.stringify({ strings: lot });
  }
  for (const lot of pictureBatches(s.assets || [])) yield JSON.stringify({ pictures: Object.fromEntries(lot) });
}
const unpack = (stack, strings) => (Array.isArray(stack) ? stack.map((snap) => ({
  version: snap.version, ...(snap.by === 'agent' && { by: 'agent', run: Number(snap.run) || 0 }), ...(snap.passed && { passed: true }),
  ...(snap.from && { from: unpack([snap.from], strings)[0] }),
  doc: { ...snap.doc, layers: snap.doc.layers.map((l) => ({ ...l, objects: l.objects.map((n) => strings[n]) })) },
})) : []);

// ---------- bringing them back ----------

let loadingTab = null;
// Loads tab t, which isn't loaded, and brings it to the front. Resolves
// whether it is in front now.
async function loadTab(t, anyway = false) {
  if (loadingTab || !tabs.includes(t) || !t.later || (!anyway && !settled())) return false;
  if (home) return loadBehind(t);
  for (;;) {
    loadingTab = t;
    let ok;
    try {
      ok = await (t.later.store ? fromStore(t) : fromFile(t));
    } finally {
      loadingTab = null;
    }
    if (ok) t.undrawn = false;
    // Paused halfway: again from the start on Resume, if it is still wanted.
    if (ok || !loading.wasPutDown()) return ok;
    if (!(await untilResumed(t.later?.source))) return false;
    if (!tabs.includes(t)) return false;
    if (!t.later) return switchTo({ id: t.id });
    if (loadingTab) return false;
  }
}
// The same for an agent, behind the screen: read while the user carries on
// where they are, and drawn only when they go there (undrawn).
async function loadBehind(t) {
  const from = home.where;
  let ok = false;
  const back = async () => { if (!home) { reading = false; await enter(); home.where = from; } };
  desk = tabs[active];
  leave();
  loadingTab = t;
  try {
    for (;;) {
      ok = await (t.later.store ? fromStore(t, back) : fromFile(t, back));
      // Paused halfway: again from the start on Resume.
      if (ok || !loading.wasPutDown() || home || !(await untilResumed(t.later?.source)) || !tabs.includes(t) || !t.later) break;
    }
  } finally {
    loadingTab = null;
    reading = false;
    await back();
  }
  if (ok) t.undrawn = loadedOne = true;
  return ok;
}
onReopen((path) => {
  openLater(path);
  const d = documentList().find((x) => !x.loaded && [x.path, tabs.find((t) => t.id === x.id)?.later?.source].some((p) => p && p.toLowerCase() === path.toLowerCase()));
  if (d) switchTo({ id: d.id });
});

// From its file, read again and opened into the same tab (commands.js openBytes).
async function fromFile(t, back = null) {
  const { name, source } = t.later;
  if (!source) return false;
  if (back) { loading.begin('Opening', name, { quiet: true }); reading = true; } else loading.expect('Opening');
  let r;
  try {
    r = await window.bridge.reopen(source);
  } catch (err) {
    loading.end();
    notify(`Could not open ${name}:\n${err.message}`);
    return false;
  }
  if (!r || r.missing) {
    loading.end();
    notify(`${name} can't be found at ${source}. It may have been moved or renamed, or its drive isn't connected.`);
    return false;
  }
  try { await openBytes(r.path, r.bytes, { into: t.id, back }); } finally { loading.end(); }
  return tabs[active] === t;
}

// From its stored file, with its unsaved changes and undo history.
async function fromStore(t, back = null) {
  const { name, store } = t.later;
  loading.begin('Opening', name, { cancel: false, quiet: !!back });
  try {
    loading.step('Reading the document');
    await makeRoom();
    const read = (n) => window.bridge.tabStore.read(store, n);
    const head = await read(0);
    let text = await read(1);
    if (!head || !text) throw new Error('Its stored copy has gone.');
    const p = JSON.parse(head), strings = [], pictures = [];
    for (let n = 2; ; n++) {
      const piece = await read(n);
      if (piece === undefined) break;
      if (piece === null) throw new Error('Its stored copy has gone.');
      const lot = JSON.parse(piece);
      if (lot.strings) for (const j of lot.strings) strings.push(j);
      if (lot.pictures) pictures.push(lot.pictures);
      await loading.measure('Reading the document', 0, 0.1, 0, 1);
    }
    await loading.frame();
    await back?.();
    if (back) putAside();
    else park();
    const front = active, bringUp = back ? takeUp : show;
    try {
      const carried = copiedParts();
      assets.clear();
      groupLooks.clear();
      putBack(carried);
      pictures.forEach(takePictures);
      const doc = parseDocument(text);
      text = null;
      const st = p.state && typeof p.state === 'object' ? p.state : {};
      const h = p.history || null;
      t.session = {
        doc, assets: [...assets], looks: [...groupLooks],
        undo: h ? unpack(h.undo, strings) : [], redo: h ? unpack(h.redo, strings) : [],
        version: Number(st.version) || 0, savedVersion: Number(st.savedVersion) || 0, seq: Number(st.seq) || 0, undone: !!st.undone,
        filePath: typeof st.filePath === 'string' ? st.filePath : null, docName: typeof st.docName === 'string' ? st.docName : name,
        view: st.view && typeof st.view === 'object' ? st.view : null,
        selection: Array.isArray(st.selection) ? st.selection : [], isolate: st.isolate, modes: st.modes,
        ...(typeof st.outline === 'boolean' && { outline: st.outline }),
      };
      // Something left unsaved still counts as unsaved.
      if (t.session.version === t.session.savedVersion && t.later.dirty) t.session.version = t.session.savedVersion + 1;
      t.source = typeof st.source === 'string' ? st.source : t.source;
      remark(Number(st.mark) || 0, t.session.undo);
    } catch (err) {
      t.session = null;
      bringUp(front);
      throw err;
    }
    t.later = null;
    // Its stored file stays until the tab is put away again or closed: a
    // reload asked for while this loaded carries the tab as stored.
    t.oldStore = store;
    bringUp(tabs.indexOf(t));
    if (back) return true;
    loading.step('Drawing the artwork');
    await drawArtwork(async () => { await loading.frame(); });
    return true;
  } catch (err) {
    console.error(err);
    if (back) throw err;
    notify(`Could not bring back ${name}:\n${err.message}`);
    return false;
  } finally {
    loading.end();
  }
}

// Brings tab i's document to the front (the one in front already put aside).
function show(i) {
  active = i;
  const s = tabs[i].session;
  tabs[i].session = null;
  clearTransient();
  restoreModeStates(s.modes);
  bringArtwork(s.artwork);
  const carried = copiedParts();
  importSession(s);
  putBack(carried);
  tools[ed.tool]?.activate?.();
  tell('', []);
  renderTabs();
  lighten();
}

// Brings tab i (an index, or a tab's id as { id }) to the front. Returns
// whether it is now in front, or for a tab that isn't loaded a promise of it
// (await it). Not while a file is loading or a dialog is up, unless anyway
// (opening a file that is open already).
export function switchTo(i, anyway = false) {
  if (typeof i === 'object' && i) i = tabs.findIndex((t) => t.id === i.id);
  if (i === active) return true;
  if (!tabs[i] || (!anyway && !home && !settled())) return false;
  if (tabs[i].later) return loadTab(tabs[i], anyway);
  if (home) { putAside(); takeUp(i); return true; }
  park();
  show(i);
  if (tabs[i].undrawn) return drawFirst(tabs[i]);
  return true;
}
// A document an agent had opened behind the screen, drawn for the first time.
async function drawFirst(t) {
  t.undrawn = false;
  if (loading.busy()) return true;
  loading.begin('Opening', nameOf(ed), { cancel: false, text: 'Drawing the artwork' });
  try {
    await drawArtwork(async () => { await loading.frame(); });
  } finally { loading.end(); }
  return true;
}
// The next tab (step 1) or the one before (-1), round the end.
export const cycle = (step) => tabs.length > 1 && switchTo((active + step + tabs.length) % tabs.length);

// Whether the document in front is an untitled one nobody has touched, which
// a document opened now takes the place of.
function pristine() {
  return !ed.filePath && !ed.dirty && !ed.undoStack.length && !ed.redoStack.length
    && /^Untitled(-\d+)?$/.test(ed.docName) && !ed.doc.layers.some((l) => l.objects.length);
}

// A new document's view starts unturned (Rotate View is the document's).
export function plainView() {
  for (const k of Object.keys(ed.view)) if (!['x', 'y', 'zoom'].includes(k)) delete ed.view[k];
}

// Makes room for a document about to be made or opened: a new tab at the end,
// in front, with the document before put aside, unless that is an untouched
// untitled one (reuse), which is used instead. The caller then puts the
// document in (setDocument).
//
// into: the id of a tab that isn't loaded, which takes the document instead,
// keeping its place. source: the file the document comes from, which the
// tab reads again if it lets the document go.
export function freshTab({ reuse = false, into = null, source = null } = {}) {
  const target = into != null ? tabs.find((t) => t.id === into && t.later) : null;
  // Behind the screen only a tab there already is filled; a new one is shown.
  const hush = !!home && !!target;
  if (home && !hush) surface();
  if (!target && reuse && pristine()) {
    tabs[active].source = source;
    Promise.resolve().then(tidyPictures);
    return;
  }
  if (hush) putAside();
  else park();
  if (target) {
    if (target.later.store) window.bridge?.tabStore?.drop(target.later.store);
    target.later = null;
    target.session = null;
    target.source = source;
    active = tabs.indexOf(target);
  } else {
    tabs.push({ id: nextId++, session: null, source });
    active = tabs.length - 1;
  }
  if (hush) { ed.selection.clear(); startStint(); } else bringArtwork(null);
  plainView();
  renderTabs();
  // Once the caller has put the document in: the pictures map keeps only its
  // pictures, and tabs beyond the limit let theirs go.
  Promise.resolve().then(() => { tidyPictures(); lighten(); });
}

// Adds a tab for a file chosen to open (several opened at once) that loads
// when it is brought to the front. The file must be one the main process
// lets the page read again (bridge.reopen). Nothing if it is open already.
export function openLater(path) {
  if (typeof path !== 'string' || !path) return;
  const key = path.replace(/\//g, '\\').toLowerCase();
  const same = (p) => !!p && p.replace(/\//g, '\\').toLowerCase() === key;
  const list = documentList();
  if (tabs.some((t, i) => same(t.later?.source) || same(t.source) || same(list[i].path))) return;
  tabs.push({ id: nextId++, session: null, later: { name: path.split(/[\\/]/).pop(), path, source: path, dirty: false } });
  renderTabs();
}

// Saves tab id's document in our own format where it is: it isn't brought to the
// front, and one put away is written straight from its stored file by the main
// process, so its pictures and artwork are never read into the page (Super
// Saver, for when memory is short). write(data) hands it over ({ store } for
// one put away) and resolves the path it was saved at.
export async function saveTab(id, write) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return null;
  if (t.writing) await t.writing;
  let path;
  if (tabs[active] === t) {
    path = await write(serializeParts(ed.doc));
    markSaved(path);
  } else if (t.session) {
    const s = t.session, version = s.version;
    path = await write(serializeParts(s.doc, { pictures: new Map(s.assets), groups: new Map(s.looks) }));
    s.filePath = path;
    s.savedVersion = version;
  } else if (t.later.store) {
    const { store } = t.later;
    path = await write({ store });
    t.later = { name: path.split(/[\\/]/).pop(), path, source: path, dirty: false };
    window.bridge.tabStore.drop(store);
  } else return t.later.path;
  renderTabs();
  changed('selection');
  return path;
}

// Takes tab id away without asking (its document saved or let go by the
// caller), unless it is the one in front.
export function dropTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0 || i === active || tabs[i] === loadingTab || (home && tabs[i] === home.tab)) return false;
  const [t] = tabs.splice(i, 1);
  if (i < active) active--;
  if (t.later?.store) window.bridge?.tabStore?.drop(t.later.store);
  dropOld(t);
  if (t.session) tidySoon();
  renderTabs();
  return true;
}

// Takes the tab in front away, once its document has been saved or let go
// (commands.js asks), and brings its neighbour to the front: the one to its
// right, else the one to its left, loaded first if it isn't. Resolves false
// if it is the only one (or its neighbour can't load), which the caller
// replaces with a new untitled document instead.
export async function closeActive() {
  if (tabs.length < 2) return false;
  if (home) surface();
  tools[ed.tool]?.deactivate?.();
  finishPath();
  finishCurve();
  finishType();
  const next = tabs[active + 1] || tabs[active - 1];
  if (next.later) {
    const gone = tabs[active];
    gone.closing = true;
    const ok = await loadTab(next, true);
    if (!ok) { gone.closing = false; return false; }
    dropTab(gone.id);
    return true;
  }
  dropOld(tabs.splice(active, 1)[0]);
  show(tabs.indexOf(next));
  tidySoon();
  return true;
}

// Moves tab from to place to, along the strip.
function moveTab(from, to) {
  if (from === to || !tabs[from] || !tabs[to]) return;
  const [t] = tabs.splice(from, 1);
  tabs.splice(to, 0, t);
  if (active === from) active = to;
  else if (from < active && to >= active) active--;
  else if (from > active && to <= active) active++;
  renderTabs();
}

// ---------- the strip ----------

const strip = document.getElementById('doc-tabs');
// + after the last tab, as a browser's: File > New, whoever provides it.
const plus = document.createElement('button');
plus.type = 'button';
plus.className = 'doc-tab-new';
plus.title = 'New (Ctrl+N)';
plus.setAttribute('aria-label', 'New document');
plus.textContent = '+';
plus.addEventListener('click', () => run('file.new'));
let shown = '';

// What extensions mark the tabs with (registry tabMarks): tab id -> [{ icon,
// text, title, name, kind }]; name shows in place of the document's own.
function marksOf(list) {
  const out = new Map();
  for (const [kind, fn] of tabMarks.entries()) {
    let marks = null;
    try { marks = fn(list); } catch (err) { console.error(err); }
    for (const [id, m] of marks || []) if (m) out.set(id, [...(out.get(id) || []), { ...m, kind }]);
  }
  return out;
}

export function renderTabs() {
  if (home) return;
  const list = documentList(), marks = marksOf(list);
  const key = JSON.stringify([list, [...marks]]);
  if (key === shown) return;
  shown = key;
  // The + stays where it is: taken out and put back during a press, it would miss the click.
  if (!plus.isConnected) strip.append(plus);
  for (const el of strip.querySelectorAll('.doc-tab')) el.remove();
  plus.before(...list.map((d) => {
    const tab = document.createElement('div');
    tab.className = `doc-tab${d.active ? ' active' : ''}${d.dirty ? ' dirty' : ''}${d.loaded ? '' : ' unloaded'}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(d.active));
    tab.dataset.tab = d.id;
    const own = marks.get(d.id) || [];
    tab.title = [d.path || d.name, ...own.map((m) => m.title)].filter(Boolean).join('\n');
    const name = document.createElement('span');
    name.className = 'doc-tab-name';
    name.textContent = own.find((m) => m.name)?.name || d.name;
    const star = document.createElement('span');
    star.className = 'doc-tab-dirty';
    star.textContent = d.dirty ? '*' : '';
    const close = document.createElement('button');
    close.className = 'doc-tab-close';
    close.type = 'button';
    close.title = 'Close (Ctrl+W)';
    close.setAttribute('aria-label', `Close ${d.name}`);
    close.textContent = '×';
    tab.append(...own.map((m) => {
      const el = document.createElement('span');
      el.className = 'doc-tab-mark';
      el.dataset.mark = m.kind;
      el.innerHTML = m.icon || '';
      if (m.text) el.append(m.text);
      return el;
    }), name, star, close);
    return tab;
  }));
  squeeze();
  refreshMenu();
}

// Tabs that don't all fit get narrower, as a browser's, and say what tells
// them apart (tab-names.js). Only past the narrowest does the strip scroll.
const ROOMY = 11, TIGHTER = 5;   // rem a tab
function squeeze() {
  const els = [...strip.querySelectorAll('.doc-tab')], rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 12;
  const each = (strip.clientWidth - plus.offsetWidth) / rem / Math.max(1, els.length), tight = strip.clientWidth > 0 && each < ROOMY;
  strip.classList.toggle('tight', tight);
  strip.classList.toggle('tighter', tight && each < TIGHTER);
  const list = documentList(), marks = marksOf(list);
  const full = list.map((d) => (marks.get(d.id) || []).find((m) => m.name)?.name || d.name), say = tight ? tightNames(full) : full;
  els.forEach((el, i) => { const n = el.querySelector('.doc-tab-name'); if (n && say[i] != null && n.textContent !== say[i]) n.textContent = say[i]; });
  strip.querySelector('.doc-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
new ResizeObserver(squeeze).observe(strip);

tabMarks.onChange(() => renderTabs());

const indexOf = (el) => tabs.findIndex((t) => String(t.id) === el?.closest('.doc-tab')?.dataset.tab);

// Closes tab i: brought to the front first if it has unsaved changes, so the
// save question is about the document showing, as in Illustrator; one behind
// with none just goes.
export async function closeTab(i) {
  if (!tabs[i]) return;
  if (i !== active && !dirtyOf(i)) { dropTab(tabs[i].id); return; }
  if (!(await switchTo(i))) return;
  await commands.get('file.close')?.run();
}

let drag = null;   // { id, x, moved }
strip.addEventListener('pointerdown', (e) => {
  const i = indexOf(e.target);
  if (i < 0) return;
  // A middle press would start the browser's autoscroll.
  if (e.button === 1) { e.preventDefault(); return; }
  if (e.button !== 0 || e.target.closest('.doc-tab-close')) return;
  // One that isn't loaded loads; it can be dragged once it has.
  if (tabs[i].later) { switchTo(i); return; }
  if (!switchTo(i)) return;
  drag = { id: tabs[active].id, x: e.clientX, moved: false };
  strip.setPointerCapture(e.pointerId);
});
strip.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
  drag.moved = true;
  const from = tabs.findIndex((t) => t.id === drag.id);
  // Over another tab's far half: take its place.
  for (const el of strip.querySelectorAll('.doc-tab')) {
    const to = indexOf(el), r = el.getBoundingClientRect();
    if (to === from || e.clientX < r.left || e.clientX > r.right) continue;
    if ((to > from && e.clientX > r.left + r.width / 2) || (to < from && e.clientX < r.left + r.width / 2)) moveTab(from, to);
    break;
  }
});
const endDrag = () => { drag = null; };
strip.addEventListener('pointerup', endDrag);
strip.addEventListener('pointercancel', endDrag);
strip.addEventListener('click', (e) => {
  if (!e.target.closest('.doc-tab-close')) return;
  const i = indexOf(e.target);
  if (i >= 0) closeTab(i);
});
strip.addEventListener('auxclick', (e) => {
  if (e.button !== 1) return;
  const i = indexOf(e.target);
  if (i >= 0) { e.preventDefault(); closeTab(i); }
});
// The wheel runs along the strip when the tabs don't all fit.
strip.addEventListener('wheel', (e) => {
  if (strip.scrollWidth <= strip.clientWidth) return;
  e.preventDefault();
  strip.scrollLeft += e.deltaY || e.deltaX;
}, { passive: false });

// ---------- across a reload ----------

// Every tab comes back after a reload (reload.js), the one in front from the
// session itself (app.js importSession). Pictures are kept once however many
// tabs share them; the drawn artwork and history memo stay behind.
// Tabs that aren't loaded go across as they are (their stored files stay with
// the main process), and those beyond the limit let their documents go first.
// A reload hands the open documents to the main process and back. Past PLAIN
// characters or so of them that stopped the page, so they are written away as
// stored tabs instead, the one in front too (an empty document stands in for
// it meanwhile), and bringBack() brings it to the front again.
const PLAIN = 24 * 1048576;
let bring = null;   // the id of the tab to bring back
function weight(s) {
  let n = 0;
  for (const l of s.doc.layers) for (const o of l.objects) n += 300 + (o.nodes?.length || 0) * 120 + (o.text ? 3000 : 0);
  for (const [, v] of s.assets || []) n += v.length;
  const seen = new Set();
  for (const snap of [...(s.undo || []), ...(s.redo || [])]) {
    for (const l of snap.doc.layers) for (const j of l.objects) if (!seen.has(j)) { seen.add(j); n += j.length; }
  }
  return n;
}
beforeReload(async () => {
  await whenHome();
  // No call of an agent's begins from here on (unless the reload is given up).
  shut = Date.now() + 30000;
  // Files put down by Pause wait in tabs of their own.
  for (const path of filesDown()) openLater(path);
  lighten();
  const front = tabs[active], behind = tabs.filter((t) => t.session);
  if (!window.bridge?.tabStore || [exportSession(), ...behind.map((t) => t.session)].reduce((n, s) => n + weight(s), 0) <= PLAIN) return;
  loading.begin('Reloading', nameOf(ed), { cancel: false, text: 'Keeping your work' });
  await loading.show();
  park();
  const blank = { id: nextId++, session: null, source: null };
  tabs.push(blank);
  active = tabs.length - 1;
  const carried = copiedParts();
  assets.clear();
  groupLooks.clear();
  putBack(carried);
  bringArtwork(null);
  plainView();
  setDocument(newDocument());
  bring = front.id;
  for (const t of [front, ...behind]) {
    if (t.writing) await t.writing;
    if (t.session) release(t, t === front);
    if (t.writing) await t.writing;
  }
  if (![front, ...behind].some((t) => t.session)) return;
  // One couldn't be written (a full disk): everything stays as it was.
  if (front.session) { park(); show(tabs.indexOf(front)); dropTab(blank.id); bring = null; } else { loading.end(); await bringBack(); }
  loading.end();
  shut = 0;
  throw new Error('There may be no room left on the disk.');
});

// Brings back the document that was in front before the reload (app.js, once
// the page has started), in place of the empty one standing in for it.
export async function bringBack() {
  const t = tabs.find((x) => x.id === bring), blank = tabs[active];
  if (t?.later && await loadTab(t, true) && blank !== t) dropTab(blank.id);
  bring = null;
}

keep('tabs', {
  save() {
    leave();
    lighten();
    const pictures = {};
    const list = tabs.map((t, i) => {
      if (i === active) return null;
      if (t.later) return { later: t.later, source: t.source || null };
      if (!t.session) return { gone: true };
      const { memo, artwork, assets, ...rest } = t.session;
      for (const [k, v] of assets || []) pictures[k] = v;
      return { ...rest, assets: (assets || []).map(([k]) => k), source: t.source || null };
    });
    return { list, active, untitled, pictures, source: tabs[active].source || null, bring: tabs.findIndex((t) => t.id === bring),
      work: { desk: tabs.indexOf(desk), edited, stayed: base !== null && base === where(), places: tabs.map((t) => t.agent || null), run: runNo, working } };
  },
  restore(saved) {
    if (!saved || !Array.isArray(saved.list) || saved.list[saved.active] !== null) return;
    if (saved.list.filter((s) => s === null).length !== 1) return;
    const pictures = saved.pictures || {};
    const text = (v) => (typeof v === 'string' ? v : null);
    const later = (l) => (l && typeof l === 'object' && typeof l.name === 'string' && (text(l.source) || text(l.store))
      ? { name: l.name, path: text(l.path), source: text(l.source), dirty: !!l.dirty, ...(text(l.store) && { store: l.store }) } : null);
    tabs = saved.list.map((s, i) => {
      if (i === saved.active) return { id: nextId++, session: null, source: text(saved.source), front: true };
      if (!s || typeof s !== 'object') return null;
      if (s.later) { const l = later(s.later); return l && { id: nextId++, session: null, later: l, source: text(s.source) }; }
      if (!s.doc) return null;
      return { id: nextId++, source: text(s.source), session: { ...s, assets: (s.assets || []).filter((k) => typeof pictures[k] === 'string').map((k) => [k, pictures[k]]) } };
    });
    bring = saved.bring >= 0 ? tabs[saved.bring]?.id ?? null : null;
    // An agent carries on where it was.
    const w = saved.work;
    if (w && Array.isArray(w.places)) {
      runNo = Math.max(runNo, Number(w.run) || 0);
      working = !!w.working;
      tabs.forEach((t, i) => {
        if (!t) return;
        t.agent = w.places[i] && !w.places[i].gone ? w.places[i] : null;
      });
      desk = tabs[w.desk] || null;
      edited = !!w.edited;
      base = w.stayed ? null : '';
    }
    // A tab that couldn't come back is left out.
    tabs = tabs.filter(Boolean);
    active = tabs.findIndex((t) => t.front);
    delete tabs[active].front;
    untitled = Math.max(untitled, Number(saved.untitled) || 0);
    shown = '';
    renderTabs();
  },
});

// ---------- for agents ----------

function findTab(name) {
  const want = String(name ?? '').trim(), list = documentList();
  if (/^\d+$/.test(want) && list[Number(want) - 1]) return Number(want) - 1;
  const lower = want.toLowerCase();
  let i = list.findIndex((d) => d.name.toLowerCase() === lower);
  if (i < 0) i = list.findIndex((d) => d.name.toLowerCase().replace(/\.[^.]+$/, '') === lower);
  if (i < 0) i = list.findIndex((d) => d.path && d.path.toLowerCase() === lower);
  if (i < 0) throw new Error(`No open document is called ${want}. ${listText()}`);
  return i;
}
// The open documents as an agent reads them.
export function listText() {
  return `Open documents, one tab each (* is the one in front, which every tool of yours works on${home && tabs[active] !== home.tab ? `; the user is looking at "${nameOf(home.tab.session || ed)}"` : ''}):\n${documentList().map((d, i) => `  ${d.active ? '*' : ' '} ${i + 1}. "${d.name}"${d.path ? ` (${d.path})` : ' (not saved to a file yet)'}${d.dirty ? ', unsaved changes' : ''}${d.loaded ? '' : ', not loaded (it loads when switched to)'}`).join('\n')}`;
}

agentTools.add('documents', {
  description: 'The documents open in the window, one tab each. list (the default) names them, the one in front marked; switch takes you to another (name: its name as listed, or its number from 1), and every other tool then works on that one; the user keeps looking at theirs. To make, open or close a document, run_command file.new, file.open or file.close.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'switch'] },
      name: { type: 'string', description: 'For switch: the document\'s name as listed ("Untitled-2"), or its number (1 is the first tab).' },
    },
  },
  kind: (a) => (a?.action === 'switch' ? 'view' : 'read'),
  label: (a) => (a?.action === 'switch' ? `Switch to ${a.name}` : 'List the open documents'),
  async run({ action = 'list', name } = {}) {
    if (action === 'switch') {
      if (name === undefined) throw new Error('switch needs the name or number of a document.');
      const i = findTab(name);
      if (!(await switchTo(i))) throw new Error('The document in front can\'t be left just now: a file is loading or a dialog is open.');
      changed();
      return `"${documentList()[active].name}" is the one you work on now.\n${listText()}`;
    }
    return listText();
  },
}, 'core');
