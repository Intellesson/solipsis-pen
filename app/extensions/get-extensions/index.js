// Verified Extensions: Extensions > Verified Extensions… lists the official library
// (electron/ext-library.js) in the libraries' window. Get takes one down and
// hands it to Extension Sharing's window, which says what it is and asks.
// The list is read each time the window opens, also at one of them when the
// Creative Suite asks for it (--extension=<id>, main.js). The same file in all the apps.

import { notify } from '/js/dialog.js';
import { keep } from '/js/reload.js';
import { extensionsStarted } from '/js/extensions.js';
import { busy } from '/js/loading.js';
import { el, makeCard, openWindow } from '/js/library.js';
import { commands, menuItems } from '/js/registry.js';

const bridge = window.bridge?.sharing;
const FILTERS = [['all', 'All'], ['new', 'Not Installed'], ['have', 'Installed'], ['update', 'Updates']];
let open = null, all = null;   // the window, and the library as last read

// Whether a is a newer version than b (1.10.0 is newer than 1.9.0).
export function newer(a, b) {
  const of = (v) => String(v || '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0), x = of(a), y = of(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
// 'core' for one that has since become part of the app.
export const stateOf = (e, here) => (!here ? 'new' : here.source === 'base' || here.forked ? 'core' : newer(e.version, here.version) ? 'update' : 'have');

const picture = (e) => {
  if (e.icon) return Object.assign(el('img'), { src: e.icon, alt: '' });
  return el('span', 'ge-none', e.name.slice(0, 1).toUpperCase());
};

async function load() {
  if (!all) {
    const r = await bridge.library().catch((err) => ({ error: String(err?.message || err) }));
    if (r?.error) { open?.close(); notify('Could not open the library.', r.error); return []; }
    all = r || [];
  }
  const here = new Map((await window.bridge.workspace.extensions()).map((e) => [e.id, e]));
  return all.map((e) => ({ ...e, state: stateOf(e, here.get(e.id)), had: here.get(e.id)?.version })).sort((a, b) => a.name.localeCompare(b.name));
}

async function get(e, button) {
  button.disabled = true;
  button.textContent = 'Getting…';
  await commands.get('extensions.install')?.run(e.id);
  open?.refresh();
}

const card = (e) => makeCard({
  id: e.id, name: e.name, kind: e.state === 'core' ? 'Core' : e.state === 'new' ? 'Library' : 'Installed', core: e.state === 'core', picture: picture(e),
  tags: e.state === 'update' ? [['Update', 'lib-pending']] : [],
  by: e.author ? `Created by ${e.author}` : 'No author given', about: e.category, description: e.description, features: e.features,
  needs: e.with.length ? `Comes with ${e.with.join(', ')}` : '',
  note: [`v${e.version}`, `${Math.max(1, Math.round(e.size / 1024)).toLocaleString()} KB`].filter(Boolean).join(' · '),
  act: { new: ['Get…', (b) => get(e, b)], update: ['Update…', (b) => get(e, b)], have: ['Installed', null], core: ['Built In', null] }[e.state],
});

function show(state = {}) {
  if (open) { open.search.focus(); return; }
  all = null;
  open = openWindow({
    command: 'extensions.get', placeholder: 'Search the library', none: 'Nothing here yet.', filters: FILTERS, load,
    passes: (e, filter) => filter === 'all' || (filter === 'have' ? e.state !== 'new' : e.state === filter),
    text: (e) => [e.name, e.id, e.description, e.author, e.category, ...e.features].join(' '),
    card, groups: (e) => [e.category],
    count: (list) => `${list.length} ${list.length === 1 ? 'extension' : 'extensions'}, ${list.filter((e) => e.state !== 'new').length} installed`,
    closed: () => { open = null; },
  }, state);
}

// The one the app was asked for, once the app is up and nothing is loading.
let off = false;
async function showWanted() {
  await extensionsStarted;
  while (busy()) await new Promise((r) => setTimeout(r, 200));
  const id = off ? '' : await bridge.wanted?.();
  if (!id) return;
  open?.close();
  show({ query: id });
}

export function activate(api) {
  // The main process may be older than the page until the app restarts.
  if (!bridge?.library) return;
  api.css('get.css');
  api.commands.add('extensions.get', () => show(), { label: 'Verified Extensions', dialog: true });
  menuItems.add('extensions.get', { path: 'E&xtensions', label: '&Verified Extensions…', command: 'extensions.get', top: true }, 'get-extensions');
  // Installing one reloads the page: the library is there again after it.
  keep('get-extensions', {
    save: () => (open ? { query: open.search.value, filter: open.filter, group: open.group } : null),
    restore: (s) => { if (s) show(s); },
  });
  bridge.onWanted?.(showWanted);
  showWanted();
  api.onDispose(() => { off = true; open?.close(); });
}
