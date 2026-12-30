// Emergency Downsize: files too large for the memory there is, opened as a
// lighter copy (downsize.js): pictures no finer than a chosen ppi where they
// are used, and dense paths with fewer points.
//
// It offers itself, through the open hooks (api.formats.onOpen):
// - before a file is read, when it would need more memory than is left (a
//   file takes up to about NEED times its size), or when the app stopped while
//   opening it last time (its name is kept while a file opens);
// - while one is read, when memory runs short (memory.js): the pictures still
//   to come are made smaller as they are read, the rest before it is shown;
// - and while working, when memory runs short with nothing left to put away.
// What comes out is an untitled copy with unsaved changes, never the file.

import { ed, setDocument, markUnsaved, flash } from '/js/editor.js';
import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import * as loading from '/js/loading.js';
import { run } from '/js/commands.js';
import { makeRoom } from '/js/tabs.js';
import { baseName, docName } from '/js/formats.js';
import { paused } from '/js/halt.js';
import { used, limit, room, tight } from '/js/memory.js';
import { downsize } from './downsize.js';

const NEED = 3.5;
const KEY = `${ID}.emergency-downsize.opening`;
const LOOK = 10000, REST = 15 * 60000;
const SIZES = [['300', '300 ppi'], ['150', '150 ppi'], ['72', '72 ppi']];
const titled = (name) => `${name.replace(/ \(Downsized\)$/, '')} (Downsized)`;
const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

let wanted = 0, stopped = '', rested = 0, watching = 0;

// The ppi chosen, 0 to leave it as it is, null for Cancel.
async function offer(note, buttons) {
  const v = await ask('Emergency Downsize', [{ key: 'ppi', label: 'Pictures', value: '150', options: SIZES }], buttons, note, null, { waits: !!note });
  return v ? (v.button === buttons[0] ? Number(v.ppi) : 0) : null;
}

// What an open file may still take, in bytes.
async function left() {
  const m = await room();
  return Math.max(0, Math.min(limit() - used(), m ? m.free : Infinity));
}

async function decide(opening, note) {
  opening.asked = true;
  const ppi = await offer(note, ['Downsize', 'Open in Full']);
  if (ppi === null) throw new loading.Cancelled();
  opening.maxPpi = ppi;
}

const hook = {
  async start(opening) {
    const again = stopped === opening.name;
    stopped = '';
    if (wanted) { opening.maxPpi = wanted; opening.asked = true; }
    else {
      const free = await left();
      if (again) await decide(opening, `${opening.name} (${size(opening.size)}) did not finish opening last time.`);
      else if (opening.size * NEED > free) await decide(opening, `${opening.name} is ${size(opening.size)}. ${size(free)} of memory is free.`);
    }
    localStorage.setItem(KEY, opening.name);
    clearInterval(watching);
    watching = setInterval(() => { if (!loading.busy()) done(); }, 500);
  },
  async pressure(opening) {
    if (!opening.asked) await decide(opening, `Memory is running out while opening ${opening.name}.`);
  },
  async document(doc, opening) {
    if (!opening.maxPpi) return false;
    await downsize(doc, opening.maxPpi);
    opening.title = titled(baseName(opening.name));
    return true;
  },
};
function done() {
  clearInterval(watching);
  localStorage.removeItem(KEY);
}

async function openDownsized() {
  const ppi = await offer('', ['Open…']);
  if (!ppi) return;
  wanted = ppi;
  try { await run('file.open'); } finally { wanted = 0; }
}

// The document in front, as an untitled copy in the same tab. Its undo
// history goes, since that holds the full-size pictures.
async function downsizeThis(ppi) {
  const doc = { ...ed.doc, layers: ed.doc.layers.map((l) => ({ ...l, objects: l.objects.map((o) => ({ ...o })) })) };
  const name = docName();
  loading.begin('Downsizing', name);
  let r = null;
  try {
    r = await downsize(doc, ppi);
    setDocument(doc, null, titled(name));
    markUnsaved();
  } catch (err) {
    if (!(err instanceof loading.Cancelled)) throw err;
  } finally { loading.end(); }
  if (r) {
    await makeRoom(Infinity);
    flash(`${r.pictures} picture${r.pictures === 1 ? '' : 's'} and ${r.paths} path${r.paths === 1 ? '' : 's'} made smaller.`);
  }
}
async function askThis(note = '') {
  const ppi = await offer(note, ['Downsize']);
  if (ppi) await downsizeThis(ppi);
  return !!ppi;
}

// While working: tabs behind go first, and it only asks when that isn't enough.
async function look() {
  if (paused() || loading.busy() || Date.now() < rested || ed.ui.dragging || ed.ui.typing || document.querySelector('dialog[open]')) return;
  if (!(await tight())) return;
  await makeRoom(Infinity);
  if (loading.busy() || !(await tight())) return;
  rested = Date.now() + REST;
  await askThis('Memory is running out.');
}

export function activate(api) {
  stopped = localStorage.getItem(KEY) || '';
  localStorage.removeItem(KEY);
  api.formats.onOpen('downsize', hook);
  const MENU = 'Extensions/Emergency Downsize';
  api.commands.add('downsize.open', openDownsized, { label: '&Open Downsized…', menu: MENU, dialog: true });
  api.commands.add('downsize.this', () => askThis(), { label: '&Downsize This Document…', menu: MENU, dialog: true });
  const timer = setInterval(() => look().catch((err) => console.error(err)), LOOK);
  api.onDispose(() => { clearInterval(timer); clearInterval(watching); });
}
