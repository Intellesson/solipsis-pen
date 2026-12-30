// Search: a bar at the top of the right side, over Properties, that finds a
// tool, a panel or a menu item. While Properties is collapsed the bar is at the
// top of the dock; with the dock down to icons it is a button that opens out.
// find.js ranks what it finds; known-by.js has what the built-in things are for.

import * as registry from '/js/registry.js';
import { TOOLS, chooseTool } from '/js/toolbar.js';
import { showPanel, panelName, panelIcon } from '/js/dock.js';
import { menuTree } from '/js/menus.js';
import { run } from '/js/commands.js';
import { toolOff, panelOff } from '/js/library-state.js';
import { find } from './find.js';
import { known } from './known-by.js';

const GLASS = '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5.5 5.5"/>', ITEM = '<path d="M5 7h14M5 12h14M5 17h9"/>';
const words = (label) => String(label).replace(/&&/g, '\0').replace(/&/g, '').replace(/\0/g, '&');
const keys = (k) => String(k || '').replace(/CmdOrCtrl|CommandOrControl/g, 'Ctrl');

function menuEntries(list, at, out) {
  for (const x of list) {
    if (x.submenu) { menuEntries(x.submenu, [...at, words(x.label)], out); continue; }
    if (!x.id || x.special || x.type === 'separator' || x.id.startsWith('tool.') || x.id.startsWith('window.doc:')) continue;
    // A panel is listed as itself.
    if (x.id.startsWith('window.') && registry.panels.has(x.id.slice(7))) continue;
    out.push({ x, path: at.join(' > ') });
  }
  return out;
}

// Everything there is to find now. exts: id -> what the extension is for.
function everything(exts) {
  const about = (reg, id) => exts.get(reg.ownerOf(id)) || '', out = [];
  for (const [id, t] of registry.tools.entries()) {
    if (toolOff(id) || !TOOLS[id]) continue;
    const [name, shortcut, icon] = TOOLS[id], k = known.tool.get(id);
    out.push({ kind: 'tool', name, key: shortcut, icon, words: [t.description, ...(t.features || []), k?.words, about(registry.tools, id)].join(' '), go: () => chooseTool(id) });
  }
  for (const id of registry.panels.ids()) {
    if (panelOff(id)) continue;
    out.push({ kind: 'panel', name: words(panelName(id)), key: keys(registry.panels.get(id)?.key), icon: panelIcon(id), words: `${known.panel.get(id)?.words || ''} ${about(registry.panels, id)}`, go: () => showPanel(id) });
  }
  const seen = new Set();
  for (const { x, path } of menuEntries(menuTree(), [], [])) {
    if (seen.has(x.id)) continue;
    seen.add(x.id);
    const k = known.command.get(x.id);
    out.push({ kind: 'menu', name: words(x.label), key: keys(x.accelerator), path, icon: k?.icon || ITEM, off: x.enabled === false, on: x.checked, words: `${k?.words || ''} ${about(registry.commands, x.id)}`, go: () => run(x.id) });
  }
  return out;
}

export function activate(api) {
  api.css('search.css');
  const el = (tag, cls) => { const e = document.createElement(tag); e.className = cls; return e; };
  const spot = el('div', 'find-spot'), bar = el('label', 'find-bar'), field = el('input', 'find-field'), list = el('div', 'find-list');
  bar.innerHTML = `<svg viewBox="0 0 24 24">${GLASS}</svg>`;
  Object.assign(field, { type: 'search', placeholder: 'Search tools', spellcheck: false, autocomplete: 'off' });
  field.setAttribute('aria-label', 'Search tools, panels and menus');
  field.setAttribute('role', 'combobox');
  field.setAttribute('aria-controls', 'find-list');
  bar.append(field);
  spot.append(bar);
  Object.assign(list, { id: 'find-list', hidden: true });
  list.setAttribute('role', 'listbox');
  document.body.append(list);

  // Where the bar is follows what is collapsed.
  const settle = () => {
    const { classList: c } = document.body, props = document.getElementById('panels'), dock = document.getElementById('dock');
    const inDock = c.contains('props-collapsed'), home = inDock ? dock : props;
    spot.classList.toggle('small', inDock && c.contains('dock-collapsed'));
    if (home && spot.parentNode !== home) { if (inDock) dock.querySelector('.dock-head')?.after(spot); else props.prepend(spot); }
  };
  settle();
  const watch = new MutationObserver(settle);
  watch.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  let items = null, found = [], at = 0, exts = new Map();
  const place = () => {
    const r = bar.getBoundingClientRect(), w = Math.max(r.width, 300);
    list.style.width = `${w}px`;
    list.style.left = `${Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4))}px`;
    list.style.top = `${r.bottom}px`;
    list.style.maxHeight = `${window.innerHeight - r.bottom - 8}px`;
  };
  const mark = (i) => {
    at = i;
    [...list.children].forEach((row, n) => { row.classList.toggle('at', n === i); row.setAttribute('aria-selected', n === i); });
    list.children[i]?.scrollIntoView({ block: 'nearest' });
  };
  const show = () => {
    const q = field.value.trim();
    list.hidden = !q;
    if (!q) return;
    items ||= everything(exts);
    found = find(items, q);
    list.replaceChildren(...found.map((it, i) => {
      const row = el('div', `find-row${it.off ? ' off' : ''}`), name = el('span', 'find-name'), where = el('span', 'find-where'), key = el('span', 'find-key');
      row.setAttribute('role', 'option');
      row.innerHTML = `<svg viewBox="0 0 24 24">${it.icon || ITEM}</svg>`;
      name.textContent = `${it.on ? '\u2713 ' : ''}${it.name}`;
      where.textContent = it.kind === 'tool' ? 'Tool' : it.kind === 'panel' ? 'Panel' : it.path;
      key.textContent = it.key || '';
      row.append(name, key, where);
      row.addEventListener('pointermove', () => { if (at !== i) mark(i); });
      row.addEventListener('click', () => pick(i));
      return row;
    }));
    if (!found.length) { const none = el('div', 'find-none'); none.textContent = 'Nothing found'; list.append(none); }
    place();
    mark(0);
  };
  const shut = () => { field.value = ''; list.hidden = true; items = null; field.blur(); };
  function pick(i) {
    const it = found[i];
    if (!it || it.off) return;
    shut();
    it.go();
  }
  field.addEventListener('focus', async () => {
    const r = spot.getBoundingClientRect();
    bar.style.setProperty('--find-right', `${window.innerWidth - r.right}px`);
    bar.style.setProperty('--find-top', `${r.top}px`);
    items = null;
    const all = await window.bridge?.workspace?.extensions?.().catch(() => null);
    exts = new Map((all || []).map((e) => [e.id, [e.name, e.description, ...(e.features || [])].join(' ')]));
    items = null;
    if (document.activeElement === field) show();
  });
  field.addEventListener('input', show);
  field.addEventListener('blur', () => { list.hidden = true; items = null; });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { shut(); } else if (e.key === 'Enter') { if (!list.hidden) pick(at); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (found.length) mark((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
    } else { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
  });
  api.commands.add('search.tools', () => setTimeout(() => field.focus()), { label: 'Search Tools', menu: 'Window' });
  // A press on the list keeps the field in use, or the list would go first.
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  list.addEventListener('mousedown', (e) => e.preventDefault());
  const resized = () => { if (!list.hidden) place(); };
  window.addEventListener('resize', resized);
  api.onDispose(() => { watch.disconnect(); window.removeEventListener('resize', resized); spot.remove(); list.remove(); });
}
