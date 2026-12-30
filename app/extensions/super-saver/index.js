// Super Saver: every document with unsaved changes in one window, each with
// Save or Don't Save, in place of a question for each. It comes up when the
// window closes or with File > Close All while more than one is unsaved
// (saveManyWith(), commands.js), and as File > Super Saver… without closing.
//
// Our own documents are saved where they are (saveTab(), tabs.js): none is
// brought to the front, and one put away is written from its stored file
// without being loaded, since this is for when memory is short. An .ai file
// has to be in front to be written. A document with no file yet gets the name
// typed here, beside the file it came from or in the folder at the top, never
// over another file; its place, clicked, asks as Save As does.

import { ed, markSaved, flash } from '/js/editor.js';
import { saveManyWith, saveOptions } from '/js/commands.js';
import { documentList, saveTab, switchTo } from '/js/tabs.js';
import { saveFormats, saveFormatFor } from '/js/formats.js';
import { working } from '/js/working.js';
import * as loading from '/js/loading.js';
import { EXT } from '/js/brand.js';

const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const button = (text, onclick, cls = '') => Object.assign(el('button', cls, text), { type: 'button', onclick });
const fileName = (p) => p.split(/[\\/]/).pop();
const dirOf = (p) => p.slice(0, Math.max(0, p.length - fileName(p).length - 1));
const joined = (dir, name) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`;
const same = (a, b) => !!a && !!b && a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
const unsaved = () => documentList().filter((d) => d.dirty);

// A document's row: path where it will be saved; with none, dir and name.
// own: it is in a folder of its own, not the one at the top.
async function rowFor(d) {
  const row = { id: d.id, name: d.name, path: d.path, save: true, error: '' };
  if (d.path) return row;
  row.dir = await window.bridge.saver.folder(d.source);
  row.own = !!d.source && same(dirOf(d.source), row.dir);
  return row;
}

// Shows the rows; resolves true to go ahead, false for Cancel.
function show(rows, closing) {
  return new Promise((resolve) => {
    const dlg = el('dialog', 'super-saver'), form = el('form'), list = el('ul', 'ss-list');
    form.method = 'dialog';
    let answer = false;
    const go = el('button', 'default');
    const pickAll = (save) => { for (const r of rows) r.save = save; draw(); };
    const folder = button('', async () => {
      const dir = await window.bridge.saver.chooseFolder(folder.title);
      if (!dir) return;
      for (const r of rows) if (!r.path && !r.own) r.dir = dir;
      draw();
    }, 'ss-folder');
    const label = () => {
      const n = rows.filter((r) => r.save).length;
      go.textContent = closing ? (n ? 'Save and Close' : 'Close Without Saving') : 'Save';
      go.disabled = !closing && !n;
    };

    // Where one goes, as Save As asks.
    const place = async (r) => {
      const r2 = await window.bridge.chooseSave({
        defaultPath: r.path || joined(r.dir, `${r.name}.${EXT}`), first: saveFormatFor(r.path)?.id || 'doc', kinds: ['doc', ...saveFormats().map((f) => f.id)],
      });
      if (!r2) return;
      if (rows.some((x) => x !== r && same(x.path, r2.path)) || documentList().some((d) => d.id !== r.id && same(d.path, r2.path))) r.error = `${fileName(r2.path)} is another open document.`;
      else Object.assign(r, { path: r2.path, name: fileName(r2.path), save: true, error: '' });
      draw();
    };

    const rowEl = (r) => {
      const li = el('li', `ss-row${r.save ? '' : ' leave'}`);
      let name;
      if (r.path) name = el('span', 'ss-name', r.name);
      else {
        name = Object.assign(el('input', 'ss-name'), { type: 'text', value: r.name, maxLength: 120, spellcheck: false });
        name.setAttribute('aria-label', 'Name');
        name.addEventListener('input', () => { r.name = name.value; });
      }
      name.title = r.name;
      const where = button(r.path ? dirOf(r.path) : r.dir, () => place(r), 'ss-place');
      where.title = joined(where.textContent, r.path ? r.name : '');
      const pick = el('div', 'ss-pick');
      for (const [save, text] of [[true, 'Save'], [false, closing ? "Don't Save" : 'Leave']]) {
        const l = el('label', save ? 'save' : ''), input = Object.assign(el('input'), { type: 'radio', name: `ss-${r.id}`, checked: r.save === save });
        input.addEventListener('change', () => { r.save = save; li.classList.toggle('leave', !save); label(); });
        l.append(input, text);
        pick.append(l);
      }
      li.append(name, where, pick);
      if (r.error) li.append(el('p', 'ss-error', r.error));
      return li;
    };
    const draw = () => {
      const at = list.scrollTop, shared = rows.find((r) => !r.path && !r.own);
      list.replaceChildren(...rows.map(rowEl));
      list.scrollTop = at;
      folder.hidden = !shared;
      if (shared) { folder.textContent = `New files: ${fileName(shared.dir) || shared.dir}`; folder.title = shared.dir; }
      label();
    };

    const top = el('div', 'ss-top'), foot = el('div', 'buttons');
    top.append(button('Save All', () => pickAll(true)), button(closing ? "Don't Save Any" : 'Leave All', () => pickAll(false)), el('span', 'grow'), folder);
    foot.append(button('Cancel', () => dlg.close()), go);
    form.append(el('h2', '', closing ? `Save before closing? ${rows.length === 1 ? 'One document has' : `${rows.length} documents have`} unsaved changes.` : 'Super Saver'), top, list, foot);
    form.addEventListener('submit', () => { answer = true; });
    // Enter goes ahead, not whichever button comes first.
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); if (!go.disabled) form.requestSubmit(go); }
    });
    dlg.append(form);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
    draw();
    document.body.append(dlg);
    dlg.showModal();
    go.focus();
  });
}

const { bridge } = window;
const saveOwn = (r) => saveTab(r.id, (data) => (r.path ? bridge.writeFile(r.path, data, saveOptions()) : bridge.saver.saveNew(r.dir, r.name, data, saveOptions())));

// As the format of its file (an .ai): in front, as File > Save does.
async function saveInFront(r, format) {
  if (!(await switchTo({ id: r.id }))) throw new Error('It could not be loaded.');
  const done = await format.save.write(r.path, { title: ed.docName });
  if (done === null) throw new Error('Another program has changed this file. Choose another place for it.');
  if (!done) throw new Error('It was not saved.');
  markSaved(r.path);
}

// Why the system wouldn't write a file, in plain words.
const REASONS = [[/\bENOENT\b/, 'Its folder can\'t be found. Click the folder to choose another.'], [/\bENOSPC\b/, 'The disk is full.'], [/\b(EPERM|EACCES|EROFS|EBUSY)\b/, 'It can\'t be written there: the file is open in another program, or the folder is protected.']];
const plainly = (text) => REASONS.find(([re]) => re.test(text))?.[1] || text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Saves the rows chosen; what went wrong is noted on each. Resolves false if stopped.
async function saveRows(rows) {
  const jobs = rows.filter((r) => r.save), own = jobs.filter((r) => !saveFormatFor(r.path)), others = jobs.filter((r) => saveFormatFor(r.path));
  const attempt = async (r, fn) => {
    r.error = '';
    try { await fn(); } catch (err) {
      if (err instanceof loading.Cancelled) throw err;
      console.error(err);
      r.error = plainly(String(err?.message || err));
    }
  };
  try {
    // Cancel is heard between documents: a save under way always finishes.
    if (own.length) {
      await working('Saving', own.length > 1 ? `${own.length} documents` : own[0].name, async () => {
        for (const [i, r] of own.entries()) {
          await loading.measure(r.name, 0, 1, i, own.length);
          await attempt(r, () => saveOwn(r));
        }
      }, { cancel: true, text: 'Writing the files' });
    }
    for (const r of others) await attempt(r, () => saveInFront(r, saveFormatFor(r.path)));
  } catch (err) {
    if (err instanceof loading.Cancelled) return false;
    throw err;
  }
  return true;
}

// The whole of it. Resolves whether every document is saved or let go. What
// could not be saved (or was changed meanwhile) is asked about again.
let open = false;
async function superSave(closing) {
  if (open || loading.busy()) return false;
  open = true;
  try {
    let rows = await Promise.all(unsaved().map(rowFor)), saved = 0;
    for (;;) {
      if (!rows.length) return true;
      if (!(await show(rows, closing))) return false;
      const going = rows.filter((r) => r.save).length;
      if (!(await saveRows(rows))) return false;
      const left = unsaved();
      saved += going - rows.filter((r) => r.save && left.some((d) => d.id === r.id)).length;
      const next = [];
      let again = false;
      for (const d of left) {
        const r = rows.find((x) => x.id === d.id) || await rowFor(d);
        if (r.save) again = true;
        next.push(r);
      }
      if (!again) {
        if (!closing && saved) flash(`Saved ${saved} document${saved === 1 ? '' : 's'}.`);
        return true;
      }
      rows = next;
    }
  } finally {
    open = false;
  }
}

export function activate(api) {
  // The main process may be older than the page until the app restarts.
  if (!bridge?.saver) return;
  api.css('super-saver.css');
  api.commands.add('file.super-saver', () => superSave(false), {
    label: 'S&uper Saver…', menu: 'File', after: 'file.save-as', dialog: true, enabled: () => documentList().some((d) => d.dirty),
  });
  api.onDispose(saveManyWith(() => superSave(true)));
}
