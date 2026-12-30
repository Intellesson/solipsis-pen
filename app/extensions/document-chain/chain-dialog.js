// The New Chain… and Edit Chain… dialog: its name and its documents in
// order, chosen in the system's file explorer (several at once, with Ctrl or
// Shift) or dropped on it from Explorer, reordered by dragging or the arrows,
// or removed. OK applies.

import { esc } from '/js/fields.js';
import { formats } from '/js/registry.js';
import { EXTS, CHAIN_EXT } from '/js/brand.js';
import * as chain from './chain.js';

const byName = (a, b) => chain.fileName(a).localeCompare(chain.fileName(b), undefined, { numeric: true, sensitivity: 'base' });
const { keyOf } = chain;
const folderOf = (p) => String(p).split(/[\\/]/).slice(0, -1).join('\\');

// The kinds of file the app can open, for the explorer's filter.
const accept = () => [...new Set([...EXTS, ...formats.values().filter((f) => f.open && !f.open.instead).flatMap((f) => f.exts)])].map((e) => `.${e}`).join(',');

// The paths of files picked in the explorer or dropped from it, through the
// main process (the page isn't told a file's path itself), which lets the
// page read them later. Nothing is read now.
export async function pathsOf(files, progress = () => {}) {
  const out = [];
  for (let i = 0; i < files.length; i++) {
    progress(i, files.length);
    const got = await window.bridge.laterDropped?.(files[i]).catch(() => null);
    if (typeof got === 'string' && got) out.push(got);
  }
  return out;
}

// Opens the system's file explorer to pick several files. Must run from a
// click (the page may only open it then). Resolves the File objects picked.
export function pickFiles() {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: accept() });
    input.hidden = true;
    document.body.append(input);
    let done = false;
    const finish = (files) => { if (done) return; done = true; input.remove(); resolve(files); };
    input.addEventListener('change', () => finish([...input.files]));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}
// Whether the explorer can be opened now (only straight after a click or key).
export const canPick = () => navigator.userActivation?.isActive !== false;

// The dialog. c: the chain to change, or none for a new one. Resolves the
// chain made or changed, or null. Its file (if it has one) is the caller's to
// write.
export function chainDialog(c = null) {
  return new Promise((resolve) => {
    let paths = c ? c.members.map((m) => m.path) : [];
    const dlg = document.createElement('dialog');
    dlg.className = 'dchain-dialog';
    dlg.innerHTML = `<form method="dialog">
      <h2>${c ? 'Edit Chain' : 'New Document Chain'}</h2>
      <label>Name: <input type="text" maxlength="120" data-k="name"></label>
      <div class="dchain-files-head"><span>Documents, in order</span><span data-k="count"></span></div>
      <div class="dchain-files" data-k="files" tabindex="-1"></div>
      <div class="dchain-files-tools">
        <button type="button" data-k="pick">Add Files…</button>
      </div>
      <p class="note" data-k="note">Select several files at once with Ctrl or Shift, or drop them here from Explorer. They go in order of their names; drag them, or use the arrows, to change the order.</p>
      <div class="buttons">
        <button type="button" data-k="cancel">Cancel</button>
        <button value="ok" class="default" data-k="ok">${c ? 'OK' : 'Make Chain'}</button>
      </div>
    </form>`;
    const q = (k) => dlg.querySelector(`[data-k="${k}"]`);
    const name = q('name'), list = q('files'), note = q('note');
    name.value = c ? c.name : `Chain ${chain.chains().length + 1}`;

    const draw = () => {
      q('count').textContent = paths.length ? `${paths.length} document${paths.length === 1 ? '' : 's'}` : '';
      list.innerHTML = paths.length ? paths.map((p, i) => `<div class="dchain-file" draggable="true" data-i="${i}" title="${esc(p)}">
          <span class="dchain-num">${i + 1}</span>
          <span class="dchain-fname">${esc(chain.stem(p))}<small>${esc(folderOf(p))}</small></span>
          <button type="button" data-act="up" title="Move Up"${i ? '' : ' disabled'}>▲</button>
          <button type="button" data-act="down" title="Move Down"${i < paths.length - 1 ? '' : ' disabled'}>▼</button>
          <button type="button" data-act="remove" title="Remove">×</button>
        </div>`).join('')
        : '<div class="dchain-files-empty">No documents yet. Add Files… opens the file explorer: select the files there, several at once with Ctrl or Shift.</div>';
      q('ok').disabled = !paths.length && !c;
    };
    // New ones go in by name, after those already there, or before row at.
    const add = (more, at = null) => {
      const have = new Set(paths.map(keyOf));
      const fresh = [...new Set(more)].filter((p) => !have.has(keyOf(p)) && !p.toLowerCase().endsWith(`.${CHAIN_EXT}`)).sort(byName);
      if (at == null) paths.push(...fresh); else paths.splice(at, 0, ...fresh);
      draw();
    };
    const reading = async (files, at) => {
      if (!files.length) return;
      const was = note.textContent;
      const got = await pathsOf(files, (i, n) => { note.textContent = `Reading ${i + 1} of ${n}…`; });
      note.textContent = was;
      if (!got.length) note.textContent = 'Those files can\'t be opened here, so they weren\'t added.';
      add(got, at);
    };

    q('pick').addEventListener('click', async () => reading(await pickFiles()));
    q('cancel').addEventListener('click', () => dlg.close());
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'), row = e.target.closest('[data-i]');
      if (!b || !row) return;
      const i = Number(row.dataset.i);
      if (b.dataset.act === 'remove') paths.splice(i, 1);
      else {
        const j = b.dataset.act === 'up' ? i - 1 : i + 1;
        if (paths[j] === undefined) return;
        [paths[i], paths[j]] = [paths[j], paths[i]];
      }
      draw();
    });

    // Dragging a row reorders; files dropped from Explorer are added.
    let from = null;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const clearMarks = () => list.querySelectorAll('.drop-before').forEach((el) => el.classList.remove('drop-before'));
    list.addEventListener('dragstart', (e) => {
      const row = e.target.closest('[data-i]');
      if (!row) return;
      from = Number(row.dataset.i);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(from));
    });
    dlg.addEventListener('dragover', (e) => {
      if (!hasFiles(e) && from == null) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'move';
      clearMarks();
      e.target.closest?.('[data-i]')?.classList.add('drop-before');
      list.classList.toggle('dropping', hasFiles(e));
    });
    dlg.addEventListener('dragleave', (e) => { if (!dlg.contains(e.relatedTarget)) { clearMarks(); list.classList.remove('dropping'); } });
    dlg.addEventListener('dragend', () => { from = null; clearMarks(); });
    dlg.addEventListener('drop', (e) => {
      if (!hasFiles(e) && from == null) return;
      e.preventDefault();
      e.stopPropagation();
      clearMarks();
      list.classList.remove('dropping');
      const row = e.target.closest?.('[data-i]'), at = row ? Number(row.dataset.i) : null;
      if (from != null && !hasFiles(e)) {
        const [p] = paths.splice(from, 1);
        const to = at == null ? paths.length : at > from ? at - 1 : at;
        paths.splice(to, 0, p);
        from = null;
        draw();
        return;
      }
      reading([...e.dataTransfer.files], at);
    });

    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === name) { e.preventDefault(); if (!q('ok').disabled) dlg.querySelector('form').requestSubmit(q('ok')); }
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (dlg.returnValue !== 'ok') { resolve(null); return; }
      const title = name.value.trim() || 'Chain';
      let made = c;
      if (!made) made = chain.makeChain(title, []);
      else chain.renameChain(made, title);
      const kept = new Map(made.members.map((m) => [keyOf(m.path), m]));
      made.members = paths.map((p) => kept.get(keyOf(p)) || { path: p, pages: null, first: null, last: null });
      chain.use(made);
      chain.sync(made);
      resolve(made);
    });
    draw();
    document.body.append(dlg);
    dlg.showModal();
    name.focus();
    name.select();
  });
}
