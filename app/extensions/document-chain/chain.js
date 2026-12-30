// Document Chain: the model. A chain is an ordered list of files that read as
// one continuous document, as an InDesign book: chain page 1 is the first page
// of the first file, and the next file carries on where the one before ends
// (Update Numbering sets each file's first page to carry on). The files stay
// separate and each opens in a tab of its own (tabs.js), so only the one in
// front is live and drawn.
//
// A chain is its own small file (CHAIN_EXT, from brand.json): the members'
// paths, relative to it where they can be, and its settings. The main process
// reads and writes it (bridge.chain), and opening one lets the page read the
// files it lists. Chains made before chains had files, and chains an agent
// makes, live in the page's storage (KEY) until Save All in Chain gives them a file.
// A member is linked to its tab while open: by the tab it was opened into,
// else by path, else by name (an Illustrator file opens untitled, with no
// path, under its file's name). A member saved under a new path (Save As)
// follows its tab there.
//
// Members open only as needed: a member opens when it is gone to, in a tab
// that loads then (tabs.js openLater), and the least recently used ones that
// have no unsaved changes are closed, keeping `keep` open. Each member's page
// count and first and last page numbers are remembered (pages, first, last),
// so numbering and chain page numbers need open only what changed.

import { ID, EXT, CHAIN_EXT } from '/js/brand.js';
import { ed, changed, markSaved, checkpoint, flushChanges } from '/js/editor.js';
import { saveFormats, saveFormatFor } from '/js/formats.js';
import { commands } from '/js/registry.js';
import { openHook } from '/js/formats.js';
import { documentList, switchTo, closeTab, openLater, dropTab, saveTab } from '/js/tabs.js';
import { run, saveOptions } from '/js/commands.js';
import { working } from '/js/working.js';
import { pagesOf, numbering } from '/js/boards.js';
import { runTool, agentNames } from '/js/claude-tools.js';
import { keep as keepOnReload } from '/js/reload.js';
import * as loading from '/js/loading.js';
import { checkHalt, stepGate } from '/js/halt.js';

const KEY = `${ID}.document-chains`;
const MAX_MEMBERS = 500;

// ---------- paths ----------

export const fileName = (p) => String(p).split(/[\\/]/).pop();
export const stem = (p) => fileName(p).replace(/\.[a-z0-9]{1,12}$/i, '');
export const keyOf = (p) => String(p).replace(/\//g, '\\').toLowerCase();
const sameName = (a, b) => stem(a).toLowerCase() === stem(b).toLowerCase();
const byName = (a, b) => fileName(a).localeCompare(fileName(b), undefined, { numeric: true, sensitivity: 'base' });
const folderOf = (p) => String(p).split(/[\\/]/).slice(0, -1).join('\\');
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

// ---------- storage ----------

const cleanMember = (m) => (m && typeof m.path === 'string' && m.path.trim()
  ? { path: m.path.trim(), pages: count(m.pages), first: count(m.first), last: count(m.last), sure: m.sure !== false }
  : null);
// A member as it is kept: its numbers only when they were measured on the
// file as saved (sure), since unsaved changes may never reach the file.
const kept = (m) => (m.sure ? { path: m.path, pages: m.pages ?? undefined, first: m.first ?? undefined, last: m.last ?? undefined } : { path: m.path });
function cleanChain(c) {
  if (!c || typeof c !== 'object' || typeof c.id !== 'string') return null;
  return {
    id: c.id.slice(0, 40),
    name: String(c.name || 'Chain').slice(0, 120),
    file: typeof c.file === 'string' && c.file ? c.file : null,
    members: (Array.isArray(c.members) ? c.members : []).map(cleanMember).filter(Boolean).slice(0, MAX_MEMBERS),
    keep: Math.max(1, Math.min(50, Math.round(Number(c.keep) || 3))),
    pdf: c.pdf && typeof c.pdf === 'object' ? c.pdf : null,
    ...(c.unwritten === true && { unwritten: true }),
  };
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && Array.isArray(s.chains)) return { chains: s.chains.map(cleanChain).filter((c) => c && !c.file), current: typeof s.current === 'string' ? s.current : null };
  } catch { /* unreadable: start afresh */ }
  return { chains: [], current: null };
}

let state = load();
const listeners = new Set();
export const onChainChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// Keeps the chains with no file of their own in the page's storage (those
// with a file are written to it: saveChainFile()).
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ chains: state.chains.filter((c) => !c.file).map((c) => ({ ...c, members: c.members.map(kept) })), current: state.current })); } catch { /* storage full or refused */ }
  for (const fn of [...listeners]) { try { fn(); } catch (err) { console.error(err); } }
}

// A reload keeps the chains opened from files.
keepOnReload('document-chain', {
  save: () => ({ chains: state.chains.filter((c) => c.file), current: state.current }),
  restore(s) {
    if (!s || !Array.isArray(s.chains)) return;
    for (const c of s.chains.map(cleanChain).filter((x) => x?.file)) if (!state.chains.some((x) => x.file && keyOf(x.file) === keyOf(c.file))) state.chains.push(c);
    if (typeof s.current === 'string') state.current = s.current;
  },
});

// ---------- chains ----------

export const chains = () => state.chains;
export const current = () => state.chains.find((c) => c.id === state.current) || state.chains[0] || null;
export function use(c) { state.current = c.id; save(); }
const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function makeChain(name, paths = []) {
  const c = cleanChain({ id: newId(), name, members: [] });
  state.chains.push(c);
  state.current = c.id;
  addPaths(c, paths);
  save();
  return c;
}
export function renameChain(c, name) { c.name = String(name || c.name).slice(0, 120); save(); }
export function deleteChain(c) {
  state.chains = state.chains.filter((x) => x !== c);
  if (state.current === c.id) state.current = state.chains[0]?.id || null;
  save();
}
export function setOpening(c, keep) {
  if (keep !== undefined) c.keep = Math.max(1, Math.min(50, Math.round(Number(keep) || c.keep)));
  save();
}

// Adds files to the end, leaving out those already in. Several at once go in
// by name, numbers counted as numbers (Chapter 2 before Chapter 10). Returns how
// many went in.
export function addPaths(c, paths) {
  const have = new Set(c.members.map((m) => keyOf(m.path)));
  const fresh = [...new Set(paths.map((p) => String(p || '').trim()).filter(Boolean))]
    .filter((p) => !have.has(keyOf(p))).sort(byName);
  for (const p of fresh) if (c.members.length < MAX_MEMBERS) c.members.push(cleanMember({ path: p }));
  save();
  return fresh.length;
}
export function removeMember(c, i) { c.members.splice(i, 1); save(); }
export function moveMember(c, from, to) {
  if (from === to || !c.members[from] || to < 0 || to >= c.members.length) return;
  const [m] = c.members.splice(from, 1);
  c.members.splice(to, 0, m);
  save();
}

// A member by its number from 1, or its file's name (whole, or a part that
// only one member's name has: "Chapter 3").
export function findMember(c, s) {
  const want = String(s ?? '').trim(), lower = want.toLowerCase();
  if (/^\d+$/.test(want) && c.members[Number(want) - 1]) return Number(want) - 1;
  const i = c.members.findIndex((m) => stem(m.path).toLowerCase() === lower || fileName(m.path).toLowerCase() === lower || keyOf(m.path) === keyOf(want));
  if (i >= 0) return i;
  const some = c.members.map((m, k) => (stem(m.path).toLowerCase().includes(lower) ? k : -1)).filter((k) => k >= 0);
  if (some.length === 1) return some[0];
  throw new Error(`No member of the chain is ${some.length ? 'only' : ''} called "${want}". The members: ${c.members.map((m, k) => `${k + 1}. ${stem(m.path)}`).join(', ') || 'none'}.`);
}

// ---------- chain files ----------

// What goes in a chain file.
const fileData = (c) => ({ name: c.name, keep: c.keep, pdf: c.pdf || undefined, members: c.members.map(kept) });

// Writes chain c to its file, asking where first if it has none (it then
// leaves the page's storage). Resolves whether it was written.
export async function saveChainFile(c) {
  if (!c.file) {
    const beside = c.members[0] ? `${folderOf(c.members[0].path)}\\` : '';
    const file = await window.bridge.chain.chooseSave(`${beside}${c.name.replace(/[\\/:*?"<>|]/g, '-')}.${CHAIN_EXT}`);
    if (!file) return false;
    await window.bridge.chain.write(file, fileData(c));
    c.file = file;
    save();
    return true;
  }
  await window.bridge.chain.write(c.file, fileData(c));
  delete c.unwritten;
  return true;
}

// Keeps a change to chain c: in its file, or the page's storage.
export async function keepChain(c) {
  save();
  if (c.file && !c.unwritten) await saveChainFile(c);
}

// Opens a chain file the main process has let the page read (File > Open,
// Open Recent, a dropped file): puts the chain in use and brings its first
// member that is there to the front. Resolves the chain and the members that
// are missing.
export async function openChainFile(path) {
  const data = await window.bridge.chain.read(path);
  if (!data) throw new Error(`${fileName(path)} can't be read.`);
  let c = state.chains.find((x) => x.file && keyOf(x.file) === keyOf(data.path));
  const fresh = cleanChain({ id: c?.id || newId(), name: data.name, file: data.path, keep: data.keep, pdf: data.pdf, members: data.members });
  if (c) Object.assign(c, fresh); else state.chains.push(c = fresh);
  use(c);
  const missing = data.members.filter((m) => m.missing).map((m) => fileName(m.path));
  const first = data.members.findIndex((m) => !m.missing);
  if (first >= 0) await bring(c, first);
  return { chain: c, missing };
}

// ---------- members and their tabs ----------

const links = new Map();      // member path key -> tab id
const lastUsed = new Map();   // tab id -> when it was last in front

// The open tab holding member m, or null.
export function tabOf(m, list = documentList()) {
  const k = keyOf(m.path), linked = links.get(k);
  let t = linked != null ? list.find((d) => d.id === linked) : null;
  if (!t) t = list.find((d) => d.path && keyOf(d.path) === k);
  if (!t) t = list.find((d) => !d.path && d.name.toLowerCase() === stem(m.path).toLowerCase());
  // Saved as another kind of file under the same name.
  if (!t) t = list.find((d) => d.path && sameName(d.path, m.path));
  if (t) links.set(k, t.id); else links.delete(k);
  return t || null;
}
export const frontTab = () => documentList().find((d) => d.active) || null;
export const frontMember = (c) => (c ? c.members.findIndex((m) => tabOf(m)?.active) : -1);
// The chain the document in front is in, and its member number: { c, i } or null.
export function chainInFront() {
  const c = current(), i = frontMember(c);
  return i >= 0 ? { c, i } : null;
}

// What member m's numbers are while it is in front.
export function measure(m) {
  const nums = numbering(ed.doc);
  const was = `${m.pages}|${m.first}|${m.last}|${m.sure}`;
  m.pages = nums.length;
  m.first = nums[0]?.n ?? 1;
  m.last = nums.at(-1)?.n ?? 0;
  m.sure = !ed.dirty;
  return was !== `${m.pages}|${m.first}|${m.last}|${m.sure}`;
}

// Brings what is known up to date: a member saved under a new path takes it,
// the member in front has its numbers taken. Saves only when something changed.
export function sync(c = current()) {
  if (!c) return;
  const list = documentList();
  let dirty = false;
  for (const m of c.members) {
    const t = tabOf(m, list);
    if (!t) continue;
    if (t.path && keyOf(t.path) !== keyOf(m.path) && !c.members.some((x) => x !== m && keyOf(x.path) === keyOf(t.path))) {
      links.delete(keyOf(m.path));
      m.path = t.path;
      links.set(keyOf(m.path), t.id);
      dirty = true;
    }
    if (t.active && t.loaded) {
      lastUsed.set(t.id, Date.now());
      if (measure(m)) dirty = true;
    }
  }
  if (dirty) save();
}

// Brings member i to the front, opening its file in a tab of its own when it
// isn't open (a missing file is named, not fatal to the rest). Resolves its tab.
export async function bring(c, i) {
  // An agent's way through the chain ends here once the user stops it.
  checkHalt();
  const m = c.members[i];
  if (!m) throw new Error(`The chain has no member ${i + 1}.`);
  let t = tabOf(m);
  if (!t) {
    const [st] = await window.bridge.chain.status([m.path]);
    if (st?.missing) throw new Error(`${fileName(m.path)} can't be found at ${m.path}. It may have been moved or renamed, or its drive isn't connected.`);
    if (!st?.ok) throw new Error(`${fileName(m.path)} hasn't been opened here before, so it can't be read. Add it again with Extensions > Document Chain > Edit Chain….`);
    openLater(m.path);
    t = tabOf(m);
    if (!t) throw new Error(`${fileName(m.path)} didn't open.`);
  }
  if (!t.active) {
    if (loading.busy()) throw new Error('Another file is opening. Try again once it has.');
    const ok = await switchTo({ id: t.id });
    if (!ok) {
      const now = documentList().find((d) => d.id === t.id);
      if (now && !now.loaded) dropTab(t.id);
      // Cancel pressed while it opened stops whatever was going through the chain.
      if (loading.history.at(-1)?.text === 'Cancelling…') throw new loading.Cancelled();
      throw new Error(`Can't bring ${stem(m.path)} to the front just now: it didn't load, or a dialog is open.`);
    }
    changed();
  }
  links.set(keyOf(m.path), frontTab().id);
  sync(c);
  return tabOf(m);
}

// The medium the user chose as they opened a chain, when it isn't the one its
// documents are saved in (the medium extension asks): theirs for each document
// they go to, for as long as the chain is open here. Never kept in its file, and
// work that goes through the documents by itself takes them as saved.
const openings = new Map();   // chain id -> what its question was, and the answer
export const keepOpening = (c, opening) => { if (opening.to) openings.set(c.id, opening); else openings.delete(c.id); };
// bring(), for the user going there.
export async function visit(c, i) {
  const m = c.members[i], was = m && tabOf(m), t = await bring(c, i), opening = openings.get(c.id);
  if (!was && opening) { await openHook('opened', opening); sync(c); }
  return t;
}

// Closes a tab without asking (only one with no unsaved changes), leaving the
// one in front in front.
async function closeQuietly(id) {
  const list = documentList(), i = list.findIndex((d) => d.id === id);
  if (i < 0 || list[i].dirty || list[i].active || list.length < 2) return false;
  await closeTab(i);
  return !documentList().some((d) => d.id === id);
}

// Closes the least recently used members with no unsaved changes until at
// most keep are open (never the one in front).
export async function trim(c = current(), spareId = null) {
  if (!c) return 0;
  const open = c.members.map((m) => tabOf(m)).filter(Boolean);
  let extra = open.length - c.keep, closed = 0;
  if (extra <= 0) return 0;
  const spare = open.filter((t) => !t.active && !t.dirty && t.id !== spareId).sort((a, b) => (lastUsed.get(a.id) || 0) - (lastUsed.get(b.id) || 0));
  for (const t of spare) {
    if (extra <= 0) break;
    if (await closeQuietly(t.id)) { extra--; closed++; }
  }
  return closed;
}

// Takes member i out of chain c, its pages having moved to another member,
// closing its tab if it has no unsaved changes. Its file is left alone, and
// the chain's own is only written with the member that has the pages now
// (Save, Save All in Chain): until then, the files on disk are the book as it was.
export async function leave(c, i) {
  const t = tabOf(c.members[i]);
  removeMember(c, i);
  if (t && !t.dirty) await closeQuietly(t.id);
  c.unwritten = true;
}
// Writes the chain's file after a save, if a member has left it since.
export async function writeLeft(c) {
  if (c?.unwritten && c.file) await saveChainFile(c);
}

// Closes every member that has no unsaved changes. Returns those left open.
export async function closeAll(c) {
  for (const m of c.members) {
    const t = tabOf(m);
    if (t && !t.dirty) await closeQuietly(t.id);
  }
  return c.members.filter((m) => tabOf(m)).map((m) => stem(m.path));
}

// Runs fn(i) with each member i of which in front in turn, then brings back
// the document that was in front. Members are closed again as it goes. A
// member that can't be brought is named in the result's failed, and the rest
// go on: { failed: [notes] }.
export async function eachMember(c, which, fn) {
  const before = frontTab()?.id, failed = [], step = stepGate();
  try {
    for (const i of which) {
      await step();
      try {
        await bring(c, i);
      } catch (err) {
        if (err instanceof loading.Cancelled) throw err;
        failed.push(`${stem(c.members[i].path)}: ${err.message}`);
        continue;
      }
      await fn(i);
      await trim(c, before);
    }
  } finally {
    if (before != null && documentList().some((d) => d.id === before) && frontTab()?.id !== before) await switchTo({ id: before });
    changed();
    sync(c);
    await trim(c);
  }
  return { failed };
}

// ---------- saving ----------

// The app's own File > Save, which ours (asking Save or Save All in Chain) stands in
// front of while this extension is on (index.js).
let appSave = null;
export function setPlainSave(fn) { appSave = fn; }
export const plainSave = () => (appSave ? appSave() : commands.get('file.save')?.run());

// The members with unsaved changes: [{ i, fresh }], fresh when it has no file
// of its own to save to yet (it came from an Illustrator file, which opens
// untitled).
export function unsaved(c) {
  const list = documentList();
  return c.members.map((m, i) => ({ i, t: tabOf(m, list) })).filter((x) => x.t?.dirty).map(({ i, t }) => ({ i, name: t.name, fresh: !t.path }));
}

// Saves every member with unsaved changes, each to its own file, where it is:
// none is brought to the front, and one put away to save memory is written
// from its stored copy without being loaded (saveTab(), tabs.js). Only an .ai
// file has to be in front to be written. One that has no file yet: with
// beside, it goes beside the file it came from as our document of the same
// name (the main process picks a free name, so nothing is ever replaced);
// else a Save dialog asks, starting there. After that it saves without
// asking. Resolves { saved: [names], failed: [notes], cancelled }.
export async function saveAll(c, { beside = false } = {}) {
  const out = { saved: [], failed: [], cancelled: false }, { bridge } = window;
  const before = frontTab()?.id, todo = unsaved(c);
  const toFile = (path) => (data) => bridge.writeFile(path, data, saveOptions());
  // In front, as File > Save does (an .ai): done(), then back at the end.
  const inFront = async (i, done) => { await bring(c, i); return done(); };
  const one = async (i, t, m) => {
    if (t.path) {
      if (t.active || saveFormatFor(t.path)) return inFront(i, plainSave);
      return !!(await saveTab(t.id, toFile(t.path)));
    }
    if (beside) return !!(await saveTab(t.id, (data) => bridge.chain.saveBeside(m.path, data, saveOptions())));
    const kinds = ['doc', ...saveFormats().map((f) => f.id)];
    const r = await bridge.chooseSave({ defaultPath: m.path.replace(/\.[a-z0-9]{1,12}$/i, '') + `.${EXT}`, first: 'doc', kinds });
    if (!r) { out.cancelled = true; return false; }
    if (r.kind === 'doc') return !!(await saveTab(t.id, toFile(r.path)));
    return inFront(i, async () => {
      const ok = await saveFormats().find((f) => f.id === r.kind)?.save.write(r.path, { title: ed.docName });
      if (ok) markSaved(r.path);
      return ok;
    });
  };
  const each = async (list) => {
    for (const [k, i] of list.entries()) {
      const m = c.members[i], name = stem(m.path), t = tabOf(m);
      if (out.cancelled) return;
      if (!t?.dirty) continue;
      try {
        await loading.measure(name, 0, 1, k, list.length);
        const ok = await one(i, t, m);
        if (out.cancelled) return;   // its Save dialog was
        if (ok) { out.saved.push(name); if (m.first != null) m.sure = true; } else out.failed.push(`${name}: not saved`);
      } catch (err) {
        if (err instanceof loading.Cancelled) { out.cancelled = true; return; }
        out.failed.push(`${name}: ${err?.message || err}`);
      }
      sync(c);
    }
  };
  // Those that need neither a question nor the front go under one bar.
  const quick = todo.filter(({ i, fresh }) => (fresh ? beside : !saveFormatFor(tabOf(c.members[i])?.path))).map(({ i }) => i);
  const others = todo.map(({ i }) => i).filter((i) => !quick.includes(i));
  try {
    if (quick.length) await working('Saving', c.name, () => each(quick), { text: 'Writing the files', cancel: true, now: true });
    await each(others);
  } finally {
    if (before != null && before !== frontTab()?.id && documentList().some((d) => d.id === before)) await switchTo({ id: before });
    changed('selection');
    sync(c);
    save();
    await trim(c);
  }
  return out;
}

// ---------- numbering ----------

// Makes the document in front's first page start at next (a section keeping
// its style and prefix), unless it does already. join: as part of the undo
// step just made. Returns whether it changed.
export function carryOn(next, join = false) {
  const doc = ed.doc, first = pagesOf(doc)[0];
  if (next == null || !first || (first.section && numbering(doc)[0]?.n === next)) return false;
  if (!join) checkpoint();
  const live = ed.doc.artboards.find((b) => b.id === first.id);
  live.section = { start: next, style: first.section?.style || '1', prefix: first.section?.prefix || '' };
  changed();
  flushChanges();
  return true;
}

// Update Numbering, as an InDesign book's: each member's first page carries
// on from the previous member's last page (its first page starts a section
// at that number, keeping the section's style and prefix). The first member
// keeps its own start. Members whose numbers are already right are left
// alone, and are only opened when their numbers aren't known (or always,
// with all, for numbers changed outside the app). Each member changed is one
// undo step there and is left unsaved (or part of the step just made, for
// the members in join: Move Pages' own). Resolves { changed: [names], failed }.
export async function updateNumbering(c, { all = false, from = 0, join = [], progress = () => {} } = {}) {
  const out = { changed: [], failed: [] };
  let next = null;
  const before = frontTab()?.id, step = stepGate();
  try {
    for (let i = 0; i < c.members.length; i++) {
      const m = c.members[i];
      progress(i, c.members.length);
      const known = m.last != null && m.first != null;
      // Nothing before `from` changed: what is known of it stands.
      if (known && (!all || i < from) && (i === 0 || i < from || m.first === next)) { next = m.last + 1; continue; }
      await step();
      try {
        await bring(c, i);
      } catch (err) {
        if (err instanceof loading.Cancelled) throw err;
        out.failed.push(`${stem(m.path)}: ${err.message}`);
        next = null;
        // The rest can't be known to carry on from it: go on from the next one that is known.
        continue;
      }
      if (i > 0 && carryOn(next, join.includes(i))) out.changed.push(stem(m.path));
      measure(m);
      next = m.last + 1;
      await trim(c, before);
    }
  } finally {
    if (before != null && documentList().some((d) => d.id === before) && frontTab()?.id !== before) await switchTo({ id: before });
    changed();
    sync(c);
    await trim(c);
    save();
  }
  return out;
}

// ---------- pages ----------

// Each member's stretch of chain pages: { from, to } (to null while the pages
// of it or a member before it are not known yet: it hasn't been opened).
export function ranges(c) {
  let at = 1;
  return c.members.map((m) => {
    if (at == null || m.pages == null) { const r = { from: at, to: null }; at = null; return r; }
    const r = { from: at, to: at + m.pages - 1 };
    at += m.pages;
    return r;
  });
}
export const total = (c) => { const r = ranges(c).at(-1); return r && r.to != null ? r.to : null; };

// Opens members whose page count isn't known, up to member upTo.
export async function learnPages(c, upTo = c.members.length - 1) {
  const step = stepGate();
  for (let i = 0; i <= upTo; i++) if (c.members[i].pages == null) { await step(); await bring(c, i); }
}

// Chain page n -> { member, index } (index from 0 within the member's pages).
export async function locate(c, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`There is no chain page ${n}.`);
  let at = 1;
  const step = stepGate();
  for (let i = 0; i < c.members.length; i++) {
    if (c.members[i].pages == null) { await step(); await bring(c, i); }
    const p = c.members[i].pages;
    if (n < at + p) return { member: i, index: n - at };
    at += p;
  }
  throw new Error(`The chain has ${at - 1} pages; there is no page ${n}.`);
}

// The page in front as a chain page, or null.
export function pageInFront(c) {
  const i = frontMember(c);
  if (i < 0) return null;
  const k = pagesOf(ed.doc).findIndex((b) => b.id === ed.doc.activeArtboard);
  const r = ranges(c)[i];
  return k < 0 || r.from == null ? null : r.from + k;
}

// Shows page index of the document in front, as the Pages panel would.
export async function showPage(index) {
  const b = pagesOf(ed.doc)[index];
  if (!b) return;
  const r = ed.doc.pdf ? await runTool('pages', { op: 'go_to', board: agentNames().short(b.id, 'b') }) : { isError: true };
  if (r.isError) {
    ed.doc.activeArtboard = b.id;
    changed('view');
    run('view.fit');
  }
}

export async function goToPage(c, n) {
  const at = await locate(c, n);
  await visit(c, at.member);
  await showPage(at.index);
  await trim(c);
  return at;
}
