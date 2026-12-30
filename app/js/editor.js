// Editor state, undo history and change notification. Every change to
// the document calls checkpoint() first, then changed(); undo is a stack of
// JSON snapshots.

import { confirm } from './dialog.js';
import { newDocument, findObject, eachObject, isEditable, activeLayer, DEFAULT_STYLE, assets, groupLooks, recleanExt } from './doc.js';
import { withoutShades, onShades } from './shades.js';
import { bounds, unionBounds } from './geometry.js';
import { repeatOf, isGuide, copiesBounds, GUIDE } from './repeat.js';
import { splitEnvelopes, envelopeBounds } from './envelope.js';
import { changeOf, carry } from './history.js';

const HISTORY_LIMIT = 200;
let versionSeq = 0;
let pending = null;
const listeners = [];

export const ed = {
  doc: newDocument(),
  selection: new Set(),   // selected object ids
  anchors: new Map(),     // object id -> Set of selected node indices (Direct Selection, Curvature)
  view: { x: 0, y: 0, zoom: 1 },
  tool: 'select',
  style: { ...DEFAULT_STYLE },  // for new objects
  well: 'fill',           // which colour the well and the / key act on
  outline: false,
  drawMode: 'normal',     // 'normal', 'behind' or 'inside' (Shift+D)
  drawInside: null,       // the group drawn into in Draw Inside mode
  snap: true,             // Smart Guides (Ctrl+U)
  isolate: null,          // id of the group being edited in isolation
  lastTransform: null,    // { m, copy }, for Transform Again (Ctrl+D)
  docName: 'Untitled',    // shown until the document has a file
  filePath: null,
  // Transient drawing state the overlay shows: marquee, hover, pen preview.
  ui: {
    marquee: null, hoverId: null, penId: null, penHandles: [], preview: null, previewD: null, cursor: 'default', space: false,
    segment: null,  // { id, seg }: segment clicked with Direct Selection
    temp: null,     // tool standing in while a modifier is held ('direct' under Ctrl)
    gradient: null, // Gradient tool line being dragged: { from, to }
    guides: [],     // Smart Guide lines: { x1, y1, x2, y2 } in document units
    pivot: null,    // origin of the Rotate, Scale, Reflect and Shear tools
    caret: null,    // Type tool: { lines, boxes } in document units
    key: null,      // the key object: the id of the thing selected that Align works from (keyObjects)
    typing: null,   // Type tool: { id, from, to, next }, the letters selected (type.js)
  },
  version: 0,
  savedVersion: 0,
  // Undo snapshots, oldest first: { doc, version }, and by: 'agent', run for an
  // agent's steps. Those to redo also have from: the document they were undone to.
  undoStack: [],
  redoStack: [],
  undone: false,   // the document is as undo or redo left it
  turns: [],       // Rotate View's turns, undone in their place among the document's steps
  turnsBack: [],   // (see undoTurn): { version, from, to }, in radians
  get dirty() { return this.version !== this.savedVersion; },
};

// always: also while an agent works behind the screen (tabs.js behind()), for
// what puts the document right rather than showing it.
export function onChange(fn, { always = false } = {}) { listeners.push({ fn, always }); }

// Behind the screen: ed holds the document an agent works in, while the
// canvas and the panels keep showing the user's. seen: the kinds of change
// made meanwhile.
let hidden = false;
export const seen = new Set();
export const behindScreen = () => hidden;
export function setBehind(on) { hidden = !!on; }

// Batches notifications into one render per frame. Listeners get the set of
// change kinds: 'doc', 'selection', 'style', 'tool', 'view', 'overlay'.
let frame = 0;
export function changed(kind = 'doc') {
  boundsMemo = null;
  if (!pending) {
    pending = new Set();
    frame = requestAnimationFrame(deliver);
  }
  pending.add(kind);
}
let limiter = null;
export const setLimiter = (fn) => { limiter = fn; };   // view.js keepOnPlane()
function deliver() {
  if (pending?.has('view')) limiter?.();
  const kinds = pending;
  pending = null;
  if (!kinds) return;
  if (hidden) for (const k of kinds) seen.add(k);
  for (const l of listeners) if (!hidden || l.always) l.fn(kinds);
}
// Forgets the waiting change: another document is taking this one's place.
export function dropChanges() {
  if (pending) cancelAnimationFrame(frame);
  pending = null;
}

// Delivers the waiting change now instead of at the next frame. The Agent
// Backdoor's tools need the page numbers and page layout put right (boards.js
// does that on change) before they answer, and a window that is hidden or
// minimised gets no frames at all.
export function flushChanges() {
  if (!pending) return;
  cancelAnimationFrame(frame);
  deliver();
}

// A snapshot holds one JSON string per object. Strings that match the last
// snapshot are shared, so history costs memory only for what changed.
let lastJson = new Map();

// An object's JSON, kept while the object stays as it was: writing every
// object of a book out again took half a second at each click. Its points,
// nearly all of the text, are known by their list and a sum over them (a tool
// may move points within the list); its other settings are compared, those
// that are lists or objects as text.
const jsonOf = new WeakMap();   // object -> { nodes, sum, keys, values, json }
function sameRest(o, hit) {
  let i = 0;
  for (const k in o) {
    if (k === 'nodes') continue;
    const v = o[k];
    if (hit.keys[i] !== k || hit.values[i] !== (v !== null && typeof v === 'object' ? JSON.stringify(v) : v)) return false;
    i++;
  }
  return i === hit.keys.length;
}
function sumOf(nodes) {
  let s = nodes.length;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    s = s * 1.0000019 + n.x + n.y * 3 + n.ix * 5 + n.iy * 7 + n.ox * 11 + n.oy * 13;
  }
  return s;
}
function textOf(o) {
  // Selected ones, which are the ones being edited, are always written afresh.
  if (!Array.isArray(o.nodes) || ed.selection.has(o.id)) { jsonOf.delete(o); return JSON.stringify(o); }
  const nodes = o.nodes, sum = sumOf(nodes), hit = jsonOf.get(o);
  if (hit && hit.nodes === nodes && hit.sum === sum && sameRest(o, hit)) return hit.json;
  let json = JSON.stringify(o);
  // The same string as the last snapshot's, so that it is held once.
  const last = lastJson.get(o.id), keys = Object.keys(o).filter((k) => k !== 'nodes');
  if (last === json) json = last;
  jsonOf.set(o, { nodes, sum, keys, values: keys.map((k) => (o[k] !== null && typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k])), json });
  return json;
}

function snapshot() {
  const next = new Map();
  const layers = ed.doc.layers.map((l) => ({
    ...l,
    objects: l.objects.map((o) => {
      let json = textOf(o);
      const last = lastJson.get(o.id);
      if (last === json) json = last;
      next.set(o.id, json);
      return json;
    }),
  }));
  lastJson = next;
  return { doc: { ...ed.doc, artboards: ed.doc.artboards.map((b) => ({ ...b })), layers }, version: ed.version };
}

// The document of a snapshot. Objects that are the same in the current one
// (just snapshotted, so lastJson describes it) are carried over as they are.
function revive(doc) {
  const now = new Map();
  for (const [o] of eachObject(ed.doc)) now.set(lastJson.get(o.id), o);
  return {
    ...doc,
    artboards: doc.artboards.map((b) => ({ ...b })),
    layers: doc.layers.map((l) => ({ ...l, objects: l.objects.map((j) => now.get(j) || JSON.parse(j)) })),
  };
}

// Whose steps these are: an agent's while one of its calls runs (tabs.js), else
// the user's. Each has an undo of their own.
let author = null;   // { run } for an agent
export function setAuthor(a) { author = a; }

export function checkpoint() {
  ed.undoStack.push(author ? { ...snapshot(), by: 'agent', run: author.run } : snapshot());
  if (ed.undoStack.length > HISTORY_LIMIT) ed.undoStack.shift();
  // What the same one had undone can't come back; the other's still can, by
  // its own Redo.
  const by = author ? 'agent' : undefined;
  for (let i = ed.redoStack.length - 1; i >= 0; i--) if (ed.redoStack[i].by === by) ed.redoStack.splice(i, 1);
  if (!author) { for (const s of ed.redoStack) s.passed = true; ed.turnsBack.length = 0; }
  ed.undone = false;
  ed.version = ++versionSeq;
}

function restore(snap) {
  const inks = ed.doc.inks;
  ed.doc = revive(snap.doc);
  ed.undone = true;
  // The colours for new objects aren't undone, so neither are their ink numbers (ink.js).
  for (const c of [ed.style.fill, ed.style.stroke]) {
    const k = typeof c === 'string' && c.slice(1);
    if (k && inks?.[k] && !ed.doc.inks?.[k]) ed.doc.inks = { ...ed.doc.inks, [k]: inks[k] };
  }
  ed.version = snap.version;
  // Turns made at steps no longer there (a run folded into one step).
  ed.turns = ed.turns.filter((t) => t.version <= ed.version);
  ed.turnsBack = ed.turnsBack.filter((t) => t.version >= ed.version);
  pruneSelection();
  changed();
}

// A whole agent run (Agent Backdoor) undoes as one step: historyMark() before it, then
// squashHistory(mark) keeps only the first snapshot taken since. The history
// marked is remembered, so a run is squashed in its own document's history
// even when another document's tab is in front by then (tabs.js).
let markedStack = null, markNo = 0;
export const historyMark = () => { markedStack = ed.undoStack; markNo++; return ed.undoStack.length; };
// For a tab that lets its document go and takes it back (tabs.js): which mark
// a history carries (0: none), and taking the mark over onto the history it
// comes back with, so the run is still squashed in its own document.
export const markOf = (stack) => (stack && stack === markedStack ? markNo : 0);
export function remark(no, stack) { if (no && no === markNo) markedStack = stack; }
export function squashHistory(mark) {
  const stack = markedStack || ed.undoStack;
  if (stack.length < HISTORY_LIMIT) fold(stack, mark);
}
// Steps of one author next to each other become one, from there on. keep: the
// last so many stay (an agent may take its latest back by itself).
function fold(stack, from, keep = 0) {
  for (let i = stack.length - 1 - keep; i > Math.max(0, from); i--) {
    const a = stack[i - 1], b = stack[i];
    if (a.by === b.by && a.run === b.run) stack.splice(i, 1);
  }
}
// The same for what one agent run did, in any document's history.
export function foldRun(stack, run, keep = 0) {
  const from = stack.findIndex((s) => s.run === run);
  if (from < 0) return;
  for (let i = stack.length - 1 - keep; i > from; i--) if (stack[i].run === run && stack[i - 1].run === run) stack.splice(i, 1);
}

// Everything since the history was at that long as one step (tabs.js).
export function squashFrom(at) {
  if (at < ed.undoStack.length - 1 && ed.undoStack.length < HISTORY_LIMIT) ed.undoStack.splice(at + 1);
}

// Turning the view (Rotate View) is a step too, though it changes nothing in
// the document, which stays saved: each turn is kept with the version of the
// document it was made on, and undone when the document is back at that one.
let turner = null;
export const setTurner = (fn) => { turner = fn; };   // view.js rotateView()
export function noteTurn(from, to) {
  if (Math.abs(from - to) < 1e-6) return;
  ed.turns.push({ version: ed.version, from, to });
  if (ed.turns.length > HISTORY_LIMIT) ed.turns.shift();
  ed.turnsBack.length = 0;
}
function undoTurn(from, to, key) {
  const t = from.at(-1);
  if (!t || t.version !== ed.version || !turner) return false;
  from.pop();
  to.push(t);
  turner(t[key]);
  return true;
}

// Which steps an undo takes back: by 'user' their last one, by 'agent' all of
// what its last run did here, neither what came last. An agent's own undo
// takes back only its latest call.
function stepsOf(by) {
  const all = ed.undoStack, last = (test) => { for (let i = all.length - 1; i >= 0; i--) if (test(all[i])) return i; return -1; };
  if (author) { const k = last((s) => s.run === author.run); return k >= 0 ? [k] : all.length ? [all.length - 1] : []; }
  const k = by === 'user' ? last((s) => !s.by) : by === 'agent' ? last((s) => s.by === 'agent') : all.length - 1;
  if (k < 0 || !all[k].by) return k < 0 ? [] : [k];
  return all.flatMap((s, i) => (s.by && s.run === all[k].run ? [i] : [])).reverse();
}

// by: whose ('user', 'agent'), or whatever came last. A step others came after
// is taken out from under them (history.js): theirs stay. Whether it undid any.
export function undo(by = null) {
  const steps = stepsOf(by), stack = ed.undoStack, turn = ed.turns.at(-1);
  if (by !== 'agent' && !author) {
    // Turns of the view are the user's; one with an agent's steps since is still their last.
    if (undoTurn(ed.turns, ed.turnsBack, 'from')) return true;
    if (by === 'user' && turn && turner && (!steps.length || stack[steps[0]].version < turn.version)) { ed.turns.pop(); turner(turn.from); return true; }
  }
  if (!steps.length) return false;
  const was = snapshot(), top = stack[steps[0]];
  let now = was;
  for (const k of steps) {
    const before = stack[k], after = stack[k + 1];
    if (!after) now = { doc: before.doc, version: before.version };
    else {
      const change = changeOf(after.doc, before.doc);
      now = { doc: carry(now.doc, change), version: ++versionSeq };
      for (let i = k + 2; i < stack.length; i++) stack[i] = { ...stack[i], doc: carry(stack[i].doc, change), version: ++versionSeq };
      stack[k + 1] = { ...after, doc: before.doc, version: before.version };
    }
    stack.splice(k, 1);
  }
  ed.redoStack.push({ ...was, ...(top.by && { by: top.by, run: top.run }), from: now });
  restore(now);
  return true;
}

function toRedo(by) {
  for (let i = ed.redoStack.length - 1; i >= 0; i--) {
    const s = ed.redoStack[i];
    if (author || by === 'agent' ? s.by === 'agent' : by === 'user' ? !s.by : !s.passed) return i;
  }
  return -1;
}
export function redo(by = null) {
  if (by !== 'agent' && !author && undoTurn(ed.turnsBack, ed.turns, 'to')) return true;
  const i = toRedo(by);
  if (i < 0) return false;
  const [s] = ed.redoStack.splice(i, 1), was = snapshot();
  ed.undoStack.push({ ...was, ...(s.by && { by: s.by, run: s.run }) });
  if (ed.undoStack.length > HISTORY_LIMIT) ed.undoStack.shift();
  restore(!s.from || s.from.version === ed.version ? s : { doc: carry(was.doc, changeOf(s.from.doc, s.doc)), version: ++versionSeq });
  return true;
}
export const canUndo = (by = null) => stepsOf(by).length > 0 || (by !== 'agent' && ed.turns.length > 0);
export const canRedo = (by = null) => toRedo(by) >= 0 || (by !== 'agent' && ed.turnsBack.at(-1)?.version === ed.version);

// Whether the user and an agent were both at it: its change came last, and it
// is still working or the user changed something during its run.
export function undoClash(working) {
  const all = ed.undoStack, last = all.at(-1);
  if (last?.by !== 'agent' || !canUndo('user')) return false;
  const began = all.findIndex((s) => s.run === last.run);
  return working || all.some((s, i) => i > began && !s.by);
}

export function setDocument(doc, filePath = null, name = 'Untitled') {
  ed.doc = doc;
  ed.filePath = filePath;
  ed.docName = name;
  ed.isolate = null;
  ed.undoStack = [];
  ed.redoStack = [];
  ed.turns = [];
  ed.turnsBack = [];
  ed.undone = false;
  ed.version = ed.savedVersion = ++versionSeq;
  ed.selection.clear();
  ed.anchors.clear();
  changed();
}

// The whole session, as plain data, to carry the work across a reload of the
// page (an extension or app file changed, a version restored): the document
// with its pictures and group looks, the undo and redo history, whether it is
// saved, and the view, tool, style and selection. importSession() puts it back.
export function exportSession(extra = {}) {
  return {
    doc: ed.doc, assets: [...assets], looks: [...groupLooks],
    undo: ed.undoStack, redo: ed.redoStack, turns: ed.turns, turnsBack: ed.turnsBack, undone: ed.undone, version: ed.version, savedVersion: ed.savedVersion, seq: versionSeq,
    filePath: ed.filePath, docName: ed.docName,
    view: { ...ed.view }, tool: ed.tool, style: { ...ed.style }, well: ed.well, outline: ed.outline, snap: ed.snap,
    selection: [...ed.selection], isolate: ed.isolate,
    ...extra,
  };
}
// quiet: only taken up to be worked on, so nothing is cleaned again or drawn.
export function importSession(s, { quiet = false } = {}) {
  assets.clear();
  for (const [k, v] of s.assets || []) assets.set(k, v);
  groupLooks.clear();
  for (const [k, v] of s.looks || []) groupLooks.set(k, v);
  ed.doc = quiet ? s.doc : recleanExt(s.doc, groupLooks);
  ed.filePath = s.filePath ?? null;
  ed.docName = s.docName || 'Untitled';
  ed.isolate = typeof s.isolate === 'string' ? s.isolate : null;
  ed.undoStack = Array.isArray(s.undo) ? s.undo : [];
  ed.redoStack = Array.isArray(s.redo) ? s.redo : [];
  ed.turns = Array.isArray(s.turns) ? s.turns : [];
  ed.turnsBack = Array.isArray(s.turnsBack) ? s.turnsBack : [];
  versionSeq = Math.max(versionSeq, s.seq || 0, s.version || 0, s.savedVersion || 0);
  ed.version = s.version || 0;
  ed.undone = !!s.undone;
  ed.savedVersion = s.savedVersion || 0;
  // A tab put aside keeps what its history shares (historyMemo()).
  lastJson = s.memo instanceof Map ? s.memo : new Map();
  if (s.view) {
    // Rotate View and the like go with the view they belong to.
    for (const k of Object.keys(ed.view)) if (!(k in s.view)) delete ed.view[k];
    Object.assign(ed.view, s.view);
  }
  if (s.style) ed.style = { ...ed.style, ...s.style };
  for (const k of ['well', 'outline', 'snap']) if (s[k] !== undefined) ed[k] = s[k];
  if (typeof s.tool === 'string') ed.tool = s.tool;
  ed.selection.clear();
  ed.anchors.clear();
  for (const id of Array.isArray(s.selection) ? s.selection : []) ed.selection.add(id);
  pruneSelection();
  if (quiet) boundsMemo = null;
  else changed();
}

// The strings the last undo snapshot shares with the document, for a tab put
// aside (tabs.js) to hand back to importSession() as memo. Not plain data, so
// never part of what a reload carries.
export const historyMemo = () => lastJson;

// Every open document: the one in front first, then those in the other tabs
// (tabs.js tells, setParkedDocuments()). What keeps results for a document's
// objects (trace.js) keeps them for all of these.
let parkedDocs = () => [];
export const openDocuments = () => [ed.doc, ...parkedDocs()];
export function setParkedDocuments(fn) { parkedDocs = fn; }

// Asked before the open document is replaced (or left for a copy): true to go on.
// Asks before unsaved changes are left behind (dialog.js). Resolves whether to go on.
export const confirmDiscard = async (message = 'Discard unsaved changes to this document?') => !ed.dirty || confirm(message);

// The document has something in it no file has, though nothing can be undone
// (a copy made smaller as it opened).
export function markUnsaved() {
  ed.savedVersion = -1;
  changed('selection');
}
export function markSaved(filePath) {
  ed.filePath = filePath;
  ed.savedVersion = ed.version;
  changed('selection');
}

export function selectedObjects() {
  const out = [];
  if (!ed.selection.size) return out;
  // Asked many times a frame, of thousands of objects: a few are looked up.
  if (ed.selection.size <= 40) {
    const found = [];
    for (const id of ed.selection) {
      const f = findObject(ed.doc, id);
      if (f) found.push(f);
    }
    const at = (f) => ed.doc.layers.indexOf(f.layer);
    return found.sort((a, b) => at(a) - at(b) || a.index - b.index).map((f) => f.obj);
  }
  for (const layer of ed.doc.layers) for (const obj of layer.objects) if (ed.selection.has(obj.id)) out.push(obj);
  return out;
}

export function select(ids, add = false) {
  if (!add) {
    ed.selection.clear();
    ed.anchors.clear();
    ed.ui.segment = null;
    ed.ui.key = null;
  }
  for (const id of ids) ed.selection.add(id);
  changed('selection');
}

// ---------- groups ----------

// The id of the group a click on obj should select: its outermost one, or the
// next one in while a group is isolated. Null for a loose object.
export function unitOf(obj) {
  const g = obj.groups;
  if (!g) return null;
  return g[ed.isolate ? g.indexOf(ed.isolate) + 1 : 0] || null;
}

// The key object: one of several things selected that the others are aligned
// to and that stays where it is. Clicking one of them again with the Selection
// tool makes it the key, and once more undoes that. A group counts as one.
const thingOf = (obj) => unitOf(obj) || obj.id;
export function keyObjects() {
  if (!ed.ui.key) return null;
  const all = selectedObjects(), key = all.filter((o) => thingOf(o) === ed.ui.key);
  if (!key.length) ed.ui.key = null;
  return key.length && key.length < all.length ? key : null;
}
export function setKeyObject(obj) {
  const id = obj && thingOf(obj);
  ed.ui.key = id && selectedObjects().some((o) => thingOf(o) !== id) ? id : null;
  changed('selection');
}
export const isKeyObject = (obj) => !!keyObjects() && ed.ui.key === thingOf(obj);

// The groups that are selected whole, and the selected objects outside them.
export function selectedUnits() {
  const groups = new Map(), objs = [];
  for (const [o, layer] of eachObject(ed.doc)) {
    const g = unitOf(o);
    if (!g) { if (ed.selection.has(o.id)) objs.push(o); continue; }
    if (!groups.has(g)) groups.set(g, { picked: [], whole: true });
    if (ed.selection.has(o.id)) groups.get(g).picked.push(o);
    else if (isEditable(o, layer)) groups.get(g).whole = false;
  }
  const out = { groups: [], objs };
  for (const [g, { picked, whole }] of groups) {
    if (picked.length && whole) out.groups.push(g);
    else objs.push(...picked);
  }
  return out;
}

// Every editable object selected along with ids, because they share a group.
export function expandUnits(ids) {
  const units = new Set(), out = new Set(ids);
  for (const [o] of eachObject(ed.doc)) {
    const u = out.has(o.id) && unitOf(o);
    if (u) units.add(u);
  }
  if (units.size) for (const [o, layer] of eachObject(ed.doc)) if (units.has(unitOf(o)) && isEditable(o, layer)) out.add(o.id);
  return [...out];
}

// The ids of the isolated group and the groups around it.
export function isolationPath() {
  if (!ed.isolate) return [];
  for (const [o] of eachObject(ed.doc)) {
    const i = o.groups ? o.groups.indexOf(ed.isolate) : -1;
    if (i >= 0) return o.groups.slice(0, i + 1);
  }
  return [];
}

// The clipping path of the group being drawn into, or null.
export function insideClip() {
  if (!ed.drawInside) return null;
  for (const [o] of eachObject(ed.doc)) if (o.clip && o.groups?.[o.groups.length - 1] === ed.drawInside) return o;
  return null;
}

// Adds objects on top of layer, or of the isolated group. Draw Behind puts
// them just under the selection (or at the bottom of the layer); Draw Inside
// into the group of the shape being drawn into.
export function insertObjects(layer, objs) {
  const clip = ed.drawMode === 'inside' && insideClip();
  if (clip) {
    const f = findObject(ed.doc, clip.id), g = ed.drawInside;
    for (const o of objs) o.groups = [...clip.groups, ...(o.groups || [])];
    f.layer.objects.splice(f.layer.objects.findLastIndex((o) => o.groups?.includes(g)) + 1, 0, ...objs);
    return;
  }
  if (ed.drawMode === 'behind') {
    const under = ed.selection.size && [...eachObject(ed.doc)].find(([o]) => ed.selection.has(o.id));
    if (under) {
      const [o, home] = under;
      if (o.groups) for (const n of objs) n.groups = [...o.groups, ...(n.groups || [])];
      home.objects.splice(home.objects.indexOf(o), 0, ...objs);
      return;
    }
    const path = isolationPath();
    const at = path.length ? layer.objects.findIndex(inIsolation) : 0;
    if (path.length) for (const o of objs) o.groups = [...path, ...(o.groups || [])];
    layer.objects.splice(Math.max(0, at), 0, ...objs);
    return;
  }
  const path = isolationPath();
  const home = path.length && ed.doc.layers.find((l) => l.objects.some(inIsolation));
  if (!home) {
    layer.objects.push(...objs);
    return;
  }
  for (const o of objs) o.groups = [...path, ...(o.groups || [])];
  home.objects.splice(home.objects.findLastIndex(inIsolation) + 1, 0, ...objs);
}

// Splits a layer's objects into the runs that are picked and stacked as one:
// a group, or a single loose object.
export function unitRuns(objects) {
  const runs = [];
  let last = null;
  for (const o of objects) {
    const u = unitOf(o);
    if (u && u === last) runs[runs.length - 1].push(o);
    else runs.push([o]);
    last = u;
  }
  return runs;
}

// In isolation only the isolated group can be picked or edited.
export const inIsolation = (obj) => !ed.isolate || !!obj.groups?.includes(ed.isolate);

export function isolate(group) {
  ed.isolate = group;
  select([]);
  changed();
}

// Drops selected ids that no longer exist or can no longer be edited.
export function pruneSelection() {
  if (ed.isolate && ![...eachObject(ed.doc)].some(([o]) => o.groups?.includes(ed.isolate))) ed.isolate = null;
  const usable = new Set();
  for (const [o, layer] of eachObject(ed.doc)) if (isEditable(o, layer)) usable.add(o.id);
  for (const id of [...ed.selection]) {
    if (usable.has(id)) continue;
    ed.selection.delete(id);
    ed.anchors.delete(id);
  }
  if (ed.ui.segment && !ed.selection.has(ed.ui.segment.id)) ed.ui.segment = null;
  for (const [id, set] of ed.anchors) {
    const f = findObject(ed.doc, id);
    if (!f) continue;
    for (const i of set) if (i >= f.obj.nodes.length) set.delete(i);
  }
}

// Bounds of objs as one thing. Artwork whose clipping path is also in objs
// doesn't count, since only what shows through the clip matters.
export function boundsOf(objs) {
  const clips = new Map();
  if (objs.some((o) => !o.mask)) objs = objs.filter((o) => !o.mask);
  // An envelope's box is its outline's, not its contents' (envelope.js).
  const envelopes = splitEnvelopes(objs, ed.doc);
  const all = objs;
  objs = envelopes.plain;
  for (const o of objs) if (o.clip) clips.set(o.groups[o.groups.length - 1], o);
  const clipped = (o) => o.groups.some((g) => clips.has(g) && clips.get(g) !== o);
  return unionBounds([
    ...(clips.size ? objs.filter((o) => !o.groups || !clipped(o)) : objs).map(bounds), ...repeatBounds(all), envelopeBounds(envelopes),
  ]);
}

// The copies of each repeat in objs whose guide is there too, so the whole
// repeat is (its source alone, edited in isolation, doesn't count them).
function repeatBounds(objs) {
  const out = [];
  for (const guide of objs) {
    const g = guide.name === GUIDE && guide.groups?.[guide.groups.length - 1], spec = g && repeatOf(g);
    if (!spec || !isGuide(guide, spec.kind)) continue;
    out.push(copiesBounds(spec, guide, objs.filter((o) => o !== guide && o.groups?.includes(g))));
  }
  return out;
}

let boundsMemo = null;
onShades(() => changed('selection'));
// Type in a box is measured by its box (type.js says how), not by its letters.
let typeBounds = () => null;
export function onTypeBounds(fn) { typeBounds = fn; }
function handledBounds(objs) {
  const boxes = objs.some((o) => o.clip) ? [] : objs.map((o) => (o.text ? typeBounds(o) : null));
  if (!boxes.some(Boolean)) return boundsOf(objs);
  const rest = objs.filter((_o, i) => !boxes[i]);
  return unionBounds([...boxes.filter(Boolean), ...(rest.length ? [boundsOf(rest)].filter(Boolean) : [])]);
}
export function selectionBounds() {
  // A shadow that is a picture isn't measured, only what casts it (shades.js).
  boundsMemo ??= { b: handledBounds(withoutShades(selectedObjects())) };
  return boundsMemo.b;
}

// The layer new objects go into, or null (with a message) if it is locked or hidden.
export function drawingLayer() {
  const layer = activeLayer(ed.doc);
  if (layer.visible && !layer.locked) return layer;
  flash(`"${layer.name}" is ${layer.locked ? 'locked' : 'hidden'}. Unlock or show it to draw.`);
  return null;
}

let flashTimer = 0;
export function flash(message) {
  const el = document.getElementById('status-msg');
  el.textContent = message;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.textContent = ''; }, 4000);
}
