// Shrink Originals (Window > Shrink Originals): the pictures that make the
// document larger than it needs to be (oversized.js says which), each with its
// size in the file now and after, and Resize, which puts the smaller ones in
// their place (resize.js). They are found by really making them, in the
// background while the panel is open.
//
// This changes the document for good, so the file as it was is backed up
// first: the main process copies it to an Originals folder beside it
// (bridge.backUp, which never writes over a file there), and nothing is
// resized if that fails. Unsaved changes are saved before the copy, so every
// full-size picture is in it. Back Up First is on until the user turns it off,
// past a warning that the full sizes can't be got back.
//
// A whole chain can be done in one go: chainHooks.scope, which the
// document-chain extension fills in. Each document is opened, resized and
// saved in turn.

import { ed, flash, select } from '/js/editor.js';
import { notify, confirm, choose } from '/js/dialog.js';
import { bounds } from '/js/geometry.js';
import { findObject } from '/js/doc.js';
import { fit } from '/js/view.js';
import { isOpen, showPanel, onPanel } from '/js/dock.js';
import { esc, part } from '/js/fields.js';
import { docName } from '/js/formats.js';
import { ID, NAME } from '/js/brand.js';
import { run } from '/js/commands.js';
import * as loading from '/js/loading.js';
import { gate } from '/js/halt.js';
import { working } from '/js/working.js';
import { find, replace, forget } from './resize.js';
import { sizeText } from './oversized.js';

// scope() is null or { name, count, unsaved, each(fn(name)), save() }: the
// documents that can be done in one go.
export const chainHooks = { scope: null };

const STORE = `${ID}.shrink-originals`;
const PPI = [['300', '300 ppi'], ['220', '220 ppi'], ['150', '150 ppi'], ['72', '72 ppi'], ['0', 'As They Are']];
const QUALITIES = [['max', 'Maximum'], ['high', 'High'], ['medium', 'Medium']];
const ICON = '<rect x="4.5" y="4.5" width="15" height="15" rx="1.5" stroke-dasharray="2 2"/><rect x="4.500" y="11.500" width="8" height="8" rx="1"/><path d="M17 7l-4 4M13 7.800V11h3.200"/>';

let settings = { ppi: '300', quality: 'max', jpeg: true, backup: true };
try {
  const s = JSON.parse(localStorage.getItem(STORE) || '{}');
  settings = { ppi: PPI.some(([k]) => k === s.ppi) ? s.ppi : '300', quality: QUALITIES.some(([k]) => k === s.quality) ? s.quality : 'max', jpeg: s.jpeg !== false, backup: s.backup !== false };
} catch { /* the defaults */ }
const options = () => ({ ppi: Number(settings.ppi), quality: settings.quality, jpeg: settings.jpeg });

let root = null, found = [], off = new Set(), looking = 0, timer = 0, whole = false;
const chosen = () => found.filter((f) => !off.has(f.ref));
const chain = () => chainHooks.scope?.() || null;
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// ---------- resizing ----------

const LOST = 'Resizing changes the document permanently. Without a backup you can\'t get the original sizes back, and you may need them for print, above all ultra-large print.';

// Backs up the file of the document in front, as it is on disk.
async function backUp() {
  if (!settings.backup) return;
  if (typeof window.bridge?.backUp !== 'function') throw new Error(`Restart ${NAME} first: it can't make backups until then.`);
  await window.bridge.backUp(ed.filePath);
}

// Whether the document in front can be backed up whole: it has a file with
// everything in it. Asks to save when it doesn't.
async function readyToBackUp() {
  if (!settings.backup || (ed.filePath && !ed.dirty)) return true;
  if (!(await confirm('Save this document first?', { ok: 'Save', detail: 'The backup is a copy of the saved file.' }))) return false;
  await run('file.save');
  return !!ed.filePath && !ed.dirty;
}

const tried = (i, n) => loading.measure(`Picture ${i + 1} of ${n}`, 0, 1, i, n);

// The document in front: those ticked in the panel, or all there are.
async function resizeThis(only = null) {
  try {
    if (!(await readyToBackUp())) return;
    const list = await working('Resizing', 'Pictures', async () => {
      const all = only || await find(ed.doc, options(), tried);
      if (all.length) await backUp();
      return all;
    }, { cancel: true });
    if (!list.length) { flash('No oversized pictures.'); return; }
    const saved = replace(list);
    found = found.filter((f) => !list.some((x) => x.ref === f.ref));
    draw();
    flash(`${count(list.length, 'picture')} resized: ${sizeText(saved)} smaller once saved.${settings.backup ? ' The backup is in Originals.' : ''}`);
  } catch (err) {
    if (err instanceof loading.Cancelled) return;
    console.error(err);
    notify(`Could not resize the pictures:\n${err.message}`);
  }
}

async function resizeChain() {
  const c = chain();
  if (!c) { flash('Open a document chain first.'); return; }
  if (c.unsaved) { notify('Save the chain first (Extensions > Document Chain > Save All in Chain).'); return; }
  if (!(await confirm(`Resize the oversized pictures in all ${c.count} documents of "${c.name}"?`, {
    ok: 'Resize', detail: settings.backup ? 'Each document is backed up to an Originals folder beside it, then resized and saved.' : `Each document is resized and saved, with no backup. ${LOST}`,
  }))) return;
  const done = [], failed = [];
  let total = 0, cancelled = false;
  try {
    const r = await c.each(async (name) => {
      try {
        if (!ed.filePath) { failed.push(`${name}: it has no file of its own yet`); return; }
        const list = await working('Resizing', name, async () => {
          const all = await find(ed.doc, options(), tried);
          if (all.length) await backUp();
          return all;
        }, { cancel: true });
        if (!list.length) return;
        const saved = replace(list);
        if (!(await c.save())) { failed.push(`${name}: not saved`); return; }
        total += saved;
        done.push(`${name}: ${sizeText(saved)} smaller`);
      } catch (err) {
        if (err instanceof loading.Cancelled) throw err;
        failed.push(`${name}: ${err.message}`);
      } finally { forget(); }
    });
    failed.push(...r.failed);
  } catch (err) {
    if (!(err instanceof loading.Cancelled)) { notify(`Could not resize the pictures:\n${err.message}`); return; }
    cancelled = true;
  }
  const lines = [...done, ...(failed.length ? ['', 'Not done:', ...failed] : [])];
  if (lines.length) notify(`${cancelled ? 'Stopped. ' : ''}${sizeText(total)} smaller in all.`, lines.join('\n'));
  else flash(cancelled ? 'Stopped.' : 'No oversized pictures.');
}

// ---------- the panel ----------

const pick = (key, label, list) => `<label class="prop-row"><span>${label}</span><select data-k="${key}">${list.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;

function mount(el) {
  root = el;
  el.classList.add('shrink-panel');
  el.innerHTML = `<div class="busy-bar" data-k="busy" hidden></div><div class="ovp-list" data-k="list"></div>
    <div class="ovp-total" data-k="total"></div>
    ${pick('ppi', 'Resolution', PPI)}${pick('quality', 'Quality', QUALITIES)}
    <label class="check"><input type="checkbox" data-k="jpeg"> Solid PNGs to JPEG</label>
    <label class="check"><input type="checkbox" data-k="backup"> Back Up First</label>
    <label class="prop-row" data-k="scope-row" hidden><span>Resize</span><select data-k="scope"><option value="doc">This Document</option><option value="chain"></option></select></label>
    <div class="asset-foot"><span></span><button class="small" data-k="go">Resize</button></div>`;
  for (const k of ['ppi', 'quality']) {
    part(el, k).value = settings[k];
    part(el, k).addEventListener('change', (e) => set({ [k]: e.target.value }));
  }
  part(el, 'jpeg').checked = settings.jpeg;
  part(el, 'jpeg').addEventListener('change', (e) => set({ jpeg: e.target.checked }));
  part(el, 'backup').checked = settings.backup;
  part(el, 'backup').addEventListener('change', async (e) => {
    if (e.target.checked) { store({ backup: true }); return; }
    e.target.checked = true;   // until the warning is answered
    if (await choose('Turn off backups?', { detail: LOST, buttons: ['Keep Backups', 'Turn Off'], defaultId: 0, cancelId: 0 }) !== 1) return;
    store({ backup: false });
    e.target.checked = false;
  });
  part(el, 'scope').addEventListener('change', (e) => { whole = e.target.value === 'chain'; draw(); });
  part(el, 'go').addEventListener('click', () => (whole && chain() ? resizeChain() : resizeThis(chosen())));
  const list = part(el, 'list');
  list.addEventListener('change', (e) => {
    const ref = e.target.closest('[data-ref]')?.dataset.ref;
    if (!ref) return;
    if (e.target.checked) off.delete(ref); else off.add(ref);
    draw();
  });
  list.addEventListener('click', (e) => {
    const f = !e.target.matches('input') && found.find((x) => x.ref === e.target.closest('[data-ref]')?.dataset.ref);
    if (f) goTo(f);
  });
  draw();
}

function store(change) {
  settings = { ...settings, ...change };
  try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* full */ }
}
function set(change) { store(change); look(0); }

function goTo(f) {
  const o = f.ids.map((id) => findObject(ed.doc, id)?.obj).find(Boolean), b = o && bounds(o);
  if (!b) return;
  select([o.id]);
  fit({ x: b.x, y: b.y, width: b.w, height: b.h });
}

function draw() {
  if (!root?.isConnected) return;
  const c = chain(), list = chosen(), sum = (k) => list.reduce((n, f) => n + f[k], 0);
  if (!c) whole = false;
  part(root, 'scope-row').hidden = !c;
  if (c) part(root, 'scope').options[1].textContent = `Whole Chain (${c.count} documents)`;
  part(root, 'scope').value = whole ? 'chain' : 'doc';
  part(root, 'busy').hidden = !looking;
  const at = part(root, 'list').scrollTop;
  part(root, 'list').innerHTML = found.map((f) => `<div class="ovp-row" data-ref="${esc(f.ref)}">
    <input type="checkbox" aria-label="Resize ${esc(f.name)}"${off.has(f.ref) ? '' : ' checked'}><img src="${f.thumb}" alt="">
    <span class="ovp-name">${esc(f.name)}${f.ids.length > 1 ? ` × ${f.ids.length}` : ''}<small>${f.from.join(' × ')}${f.to.join() === f.from.join() ? '' : ` → ${f.to.join(' × ')}`} px</small></span>
    <span class="ovp-size">${sizeText(f.before)}<small>→ ${sizeText(f.after)}</small></span></div>`).join('')
    || `<div class="ovp-none">${looking ? '' : 'No oversized pictures'}</div>`;
  part(root, 'list').scrollTop = at;
  part(root, 'total').textContent = list.length ? `${count(list.length, 'picture')}, ${sizeText(sum('before'))} → ${sizeText(sum('after'))}` : '';
  part(root, 'go').disabled = whole ? false : !list.length || !!looking;
}

// Looks through the document in front a moment from now, giving up when it
// changes meanwhile or the panel closes.
class Stale extends Error {}
let turn = 0;
function look(after = 600) {
  clearTimeout(timer);
  const mine = ++turn;
  if (!isOpen('shrink-originals')) { looking = 0; return; }
  looking = mine;
  draw();
  timer = setTimeout(async () => {
    try {
      const doc = ed.doc;
      const list = await find(doc, options(), async () => {
        await loading.breathe();
        await gate();
        if (mine !== turn || loading.busy()) throw new Stale();
      });
      if (mine !== turn) return;
      found = list;
      off = new Set([...off].filter((ref) => found.some((f) => f.ref === ref)));
    } catch (err) {
      // Another job has the page: this looks again once it is done.
      if (err instanceof Stale) { if (mine === turn) again = true; return; }
      console.error(err);
    }
    if (mine === turn) { looking = 0; draw(); }
  }, after);
}
let again = false;

export function activate(api) {
  api.css('shrink.css');
  api.panels.add({ id: 'shrink-originals', name: 'Shrink Originals', label: 'S&hrink Originals', icon: ICON, group: 'layers', mount, render: () => {} });
  const MENU = 'Extensions/Shrink Originals';
  api.commands.add('shrink.find', () => showPanel('shrink-originals'), { label: '&Find Oversized Pictures', menu: MENU });
  api.commands.add('shrink.resize', () => resizeThis(), { label: '&Resize All in This Document', menu: MENU });
  api.commands.add('shrink.resize-chain', () => resizeChain(), { label: 'Resize All in the &Chain…', menu: MENU, dialog: true, enabled: () => !!chain() });
  let last = null;
  api.onChange((kinds) => {
    if (!isOpen('shrink-originals') || !(kinds.has('doc') || last !== ed.doc)) return;
    last = ed.doc;
    look();
  });
  api.onDispose(onPanel((name, on) => {
    if (name !== 'shrink-originals') return;
    if (on) look(0); else { turn++; looking = 0; found = []; forget(); }
  }) || (() => {}));
  api.onDispose(loading.onIdle(() => { if (again) { again = false; look(); } }));
  api.onDispose(() => { clearTimeout(timer); turn++; forget(); root = null; });
}
