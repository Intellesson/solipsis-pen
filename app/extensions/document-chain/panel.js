// Document Chain's commands (Extensions > Document Chain): New Chain…, Open
// Chain…, Edit Chain…, Save All in Chain, Update Numbering, and File > Save asking
// Save or Save All in Chain on a chained document. Export Chain PDF… is export.js's,
// Move Pages… move.js's.

import { flash } from '/js/editor.js';
import { ask, choose, confirm, notify } from '/js/dialog.js';
import { pickRecent } from '/js/recent.js';
import { documentList } from '/js/tabs.js';
import { openHook } from '/js/formats.js';
import { EXT, CHAIN_EXT } from '/js/brand.js';
import * as loading from '/js/loading.js';
import { whilePaused } from '/js/halt.js';
import * as chain from './chain.js';
import { chainDialog } from './chain-dialog.js';

// Runs a chain action, telling the user what went wrong.
export async function act(fn) {
  try { return await whilePaused(fn); } catch (err) {
    if (err instanceof loading.Cancelled) return null;
    console.error(err);
    notify(String(err?.message || err));
    return null;
  }
}

const missingNote = (names) => (names.length ? notify(`${names.length === 1 ? 'This document of the chain is' : 'These documents of the chain are'} missing:`, names.join('\n')) : null);

// New Chain…: its files, picked in the file explorer, in order; then where
// the chain's own file goes. Its first document opens.
export const newChain = () => act(async () => {
  const c = await chainDialog();
  if (!c?.members.length) return;
  if (!(await chain.saveChainFile(c))) flash(`"${c.name}" has no file yet: Save All in Chain gives it one.`);
  await openIt(c);
});

async function openIt(c) {
  chain.use(c);
  const i = chain.frontMember(c);
  await chain.bring(c, i >= 0 ? i : 0);
  await chain.trim(c);
}

// Opens a chain file (File > Open, Open Recent and dropped files come here too).
export const openFile = (path) => act(async () => {
  const opening = { name: path.split(/[\\/]/).pop() }, open = new Set(documentList().filter((d) => d.loaded).map((d) => d.id));
  await openHook('before', opening);
  const { chain: c, missing } = await chain.openChainFile(path);
  // Its documents are in the medium they were saved in; the user may want theirs (the medium extension).
  if (!open.has(chain.frontTab()?.id)) { await openHook('opened', opening); chain.keepOpening(c, opening); }
  missingNote(missing);
});

// Which chain, asked only when there is more than one. Null if cancelled.
async function pickChain(title, button) {
  const list = chain.chains().filter((c) => c.members.length);
  if (list.length < 2) return list[0] || null;
  const r = await ask(title, [{ key: 'chain', label: 'Chain:', value: chain.current()?.id, options: list.map((x) => [x.id, `${x.name} (${x.members.length} documents)`]) }], [button]);
  return r ? list.find((x) => x.id === r.chain) || null : null;
}

// Open Chain…: the recent chains to click (any made before chains had files
// first), with Browse… for the system's open window; straight to that window
// when there are none.
export const openChain = () => act(async () => {
  const isChain = (f) => f.path.toLowerCase().endsWith(`.${CHAIN_EXT}`);
  const loose = chain.chains().filter((c) => c.members.length && !c.file).map((c) => ({
    name: c.name, dir: `${c.members.length} document${c.members.length === 1 ? '' : 's'}, no file yet`, c,
    async remove() {
      if (!(await confirm(`Remove "${c.name}" from the list?`, { detail: 'Its documents are left alone.', ok: 'Remove' }))) return false;
      chain.deleteChain(c);
      return true;
    },
  }));
  if (loose.length || (await window.bridge.recentFiles()).some(isChain)) {
    const r = await pickRecent({ filter: isChain, extra: loose, search: 'Search recent chains', browse: 'Browse…' });
    if (!r) return;
    if (r.file?.c) { await openIt(r.file.c); return; }
    if (!r.browse) {
      // Through Open Recent's way in, which lets the page read the chain.
      const got = await window.bridge.openRecent(r.path);
      if (!got || got.missing) notify(`"${r.file.name}" isn't there any more.`, r.path);
      else await openFile(got.path);
      return;
    }
  }
  const r = await window.bridge.openFile('chain');
  if (r) await openFile(r.path);
});

// Edit Chain…: its name, its documents and their order. OK writes the chain
// file and carries the numbering on from the first member that moved.
export const editChain = () => act(async () => {
  if (!chain.chains().some((c) => c.members.length)) return newChain();
  const c = await pickChain('Edit Chain', 'Edit');
  if (!c) return;
  const was = c.members.map((m) => chain.keyOf(m.path));
  if (!(await chainDialog(c))) return;
  await chain.keepChain(c);
  await chain.trim(c);
  const now = c.members.map((m) => chain.keyOf(m.path));
  let from = now.findIndex((k, i) => k !== was[i]);
  if (from < 0 && now.length === was.length) return;
  if (from < 0) from = now.length;
  await numberFrom(c, from);
  // What it learnt of each document's pages goes in the chain's file too.
  await chain.keepChain(c);
});

// Carries the numbering on through the chain after a change at member from.
export async function numberFrom(c, from, join = []) {
  const r = await chain.updateNumbering(c, { from, join });
  if (r.failed.length) notify('These documents could not be numbered:', r.failed.join('\n'));
  else if (r.changed.length) flash(`Numbering carried on in ${r.changed.length} document${r.changed.length === 1 ? '' : 's'}: Save All in Chain saves them.`);
  return r;
}

// Update Numbering: every member, opened in turn.
export const updateNumbering = () => act(async () => {
  const c = await pickChain('Update Numbering', 'Update');
  if (!c) return;
  const r = await chain.updateNumbering(c, { all: true });
  if (r.failed.length) notify(`Numbered ${c.members.length - r.failed.length}. These could not be:`, r.failed.join('\n'));
  else flash(r.changed.length ? `Numbering carried on in ${r.changed.length} document${r.changed.length === 1 ? '' : 's'}: Save All in Chain saves them.` : `The numbering of "${c.name}" was right.`);
});

// Save All in Chain: every document with unsaved changes, each to its own file, and
// the chain's own file (asked for, for a chain that has none).
// Documents with no file of their own (from Illustrator files) are asked
// about once, for all of them: beside the originals, or a place for each.
export const saveChain = () => act(async () => {
  const c = chain.current();
  if (!c?.members.length) throw new Error('There is no document chain to save. Make one with Extensions > Document Chain > New Chain….');
  // A chain a member has left is written after the member that took its pages.
  if (!c.unwritten && !(await chain.saveChainFile(c))) return;
  const todo = chain.unsaved(c);
  if (!todo.length) { if (c.unwritten) await chain.saveChainFile(c); flash(`Every document in "${c.name}" is saved.`); return; }
  const fresh = todo.filter((x) => x.fresh);
  let beside = false;
  if (fresh.length) {
    const pick = await choose(`Save ${fresh.length === 1 ? 'this document as a' : `these ${fresh.length} documents as`} .${EXT} file${fresh.length === 1 ? '' : 's'} beside the original${fresh.length === 1 ? '' : 's'}?`, {
      // As the document is called, so a downsized copy says it is one.
      detail: fresh.map((x) => x.name).join('\n'),
      buttons: ['Save', 'Choose Each…', 'Cancel'], defaultId: 0, cancelId: 2,
    });
    if (pick === 2) return;
    beside = pick === 0;
  }
  const r = await chain.saveAll(c, { beside });
  if (!c.unwritten || !chain.unsaved(c).length) await chain.saveChainFile(c);
  if (r.failed.length) notify(`Saved ${r.saved.length}. These were not saved:`, r.failed.join('\n'));
  else flash(r.cancelled ? `Saved ${r.saved.length}; the rest were left unsaved.` : `Saved ${r.saved.length} document${r.saved.length === 1 ? '' : 's'} in "${c.name}".`);
});

// File > Save (Ctrl+S) on a document in the chain in use, while others in
// it have unsaved changes too: asks Save (this one) or Save All in Chain (all of
// them, each to its own file). Otherwise it is the app's own Save.
export async function chainedSave() {
  const c = chain.current(), i = chain.frontMember(c);
  const others = i >= 0 ? chain.unsaved(c).filter((x) => x.i !== i) : [];
  if (!others.length) {
    const ok = await chain.plainSave();
    if (ok && i >= 0) { chain.sync(c); await chain.writeLeft(c); }
    return ok;
  }
  const name = chain.stem(c.members[i].path);
  const pick = await choose(`Save "${name}" only, or the whole chain "${c.name}"?`, {
    detail: `${others.length} other document${others.length === 1 ? '' : 's'} in the chain ${others.length === 1 ? 'has' : 'have'} unsaved changes too:\n${others.map((x) => chain.stem(c.members[x.i].path)).join('\n')}`,
    buttons: ['Save All in Chain', 'Save', 'Cancel'], defaultId: 0, cancelId: 2,
  });
  if (pick === 1) return chain.plainSave();
  if (pick === 0) { await saveChain(); return !chain.unsaved(c).length; }
  return false;
}
