// The panel dock, as Illustrator's: a narrow column between the canvas
// and the Properties panel, of buttons with an icon and the panel's name, in
// groups. A button opens its panel as a flyout to the left of the dock, level
// with the button and kept inside the window; pressing it again closes it.
// Panels stay open while you work. One panel per group is open at a time:
// opening another in the same group takes its place. The » at the top
// collapses the dock to icons and back.
//
// Dragging a panel by its header pulls it out: it then floats wherever it is
// put, whatever else of its group is open, and is there again when it is next
// opened. Dropped on the dock, or with a double-click on its header, it goes
// back beside its button; its » puts it away there.
//
// Which panels are open, where the floating ones are, whether the dock is
// collapsed, and the Properties
// panel's reference point belong to the user, not the document: they are kept
// in prefs.json with the interface settings (electron/prefs.js) and come back
// next time. The Window menu shows a tick by each open panel (menus.js).
//
// The panels' contents are built elsewhere (panels.js); a panel that is closed
// is hidden, and nothing renders into it. onPanel(fn) hears of each panel
// opening or closing, so one can catch up when it opens.
//
// The panels are in the panels registry (registry.js): the built-in ones from
// here, an extension's through its api (extensions.js). An extension's panel
// joins the group of the panel named by its `group`, or makes a group of its
// own at the end; its flyout is made here and handed to its mount(), and its
// render() runs when it opens and after each change while it is open.

import { ed } from './editor.js';
import { panels as panelRegistry, foreign, unlend } from './registry.js';
import { refreshMenu } from './menus.js';
import { mark, onReview, waitingNote } from './review.js';
import { modeOf } from './boards.js';
import { panelOff, agentOff, onOff } from './library-state.js';

const CORE_GROUPS = [
  ['color', 'swatches'],
  ['stroke', 'gradient', 'transparency'],
  ['layers', 'assets', 'pages'],
  ['align', 'pathfinder', 'trace'],
  ['character', 'paragraph'],
];
const NAMES = {
  color: 'Color', swatches: 'Swatches', stroke: 'Stroke', gradient: 'Gradient', transparency: 'Transparency',
  layers: 'Layers', assets: 'Asset Export', pages: 'Artboards',
  align: 'Align', pathfinder: 'Pathfinder', trace: 'Image Trace', character: 'Character', paragraph: 'Paragraph',
};
// Window menu shortcuts, for the buttons' tooltips (electron/menu.js has the real ones).
const KEYS = {
  color: 'F6', layers: 'F7', align: 'Shift+F7', stroke: 'Ctrl+F10', gradient: 'Ctrl+F9', transparency: 'Shift+Ctrl+F10',
  pathfinder: 'Shift+Ctrl+F9', character: 'Ctrl+T', paragraph: 'Alt+Ctrl+T', pages: 'F12',
};
// Icons on a 24 x 24 grid, drawn as the toolbar's are.
const ICONS = {
  color: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-.9 2-1.9s-1-1.4-1-2.4 1-1.7 2.2-1.7H17a3.5 3.5 0 0 0 3.5-3.6c0-4.2-3.8-7.4-8.5-7.4z"/><circle cx="7.5" cy="11.5" r="1.4" class="solid"/><circle cx="9.8" cy="7.4" r="1.4" class="solid"/><circle cx="14.6" cy="7.2" r="1.4" class="solid"/>',
  swatches: '<rect x="3.5" y="5.5" width="17" height="13"/><path d="M3.5 12h17M9.2 5.5v13M14.8 5.5v13"/><rect x="3.5" y="5.5" width="5.7" height="6.5" class="solid"/>',
  stroke: '<path d="M3.5 6h17" stroke-width="1"/><path d="M3.5 11.5h17" stroke-width="2"/><path d="M3.5 17.5h17" stroke-width="3.4"/>',
  gradient: '<defs><linearGradient id="dock-ramp"><stop offset="0" stop-color="#eee"/><stop offset="1" stop-color="#222"/></linearGradient></defs><rect x="4" y="4" width="16" height="16" fill="url(#dock-ramp)"/>',
  transparency: '<circle cx="9.5" cy="10" r="6" class="solid" fill-opacity=".45"/><circle cx="14.5" cy="14" r="6"/>',
  layers: '<path d="M12 4l8.5 4.3L12 12.6 3.5 8.3z"/><path d="M3.5 12.2l8.5 4.3 8.5-4.3M3.5 16l8.5 4.3 8.5-4.3"/>',
  assets: '<path d="M13.5 4h6.5v6.5M20 4l-8 8"/><path d="M17 14v6H4V7h6"/>',
  pages: '<rect x="3.5" y="7.5" width="11" height="13"/><path d="M8.5 7.5v-4h12v13h-6"/>',
  align: '<path d="M4 3v18"/><rect x="7" y="6" width="12" height="4.5"/><rect x="7" y="13.5" width="7" height="4.5"/>',
  pathfinder: '<rect x="3.5" y="3.5" width="11" height="11" class="solid" fill-opacity=".45"/><rect x="9.5" y="9.5" width="11" height="11"/>',
  trace: '<rect x="3.5" y="4.5" width="17" height="15"/><path d="M5.5 17l4.5-5.5 3 3.5 2-2 3.5 4"/><circle cx="15.5" cy="8.5" r="1.5"/>',
  character: '<path d="M4 19L9.5 5 15 19M6 14.5h7"/><path d="M19 4v16"/>',
  paragraph: '<path d="M16.5 4.5v15M12.5 4.5v15M19 4.5h-9a4 4 0 0 0 0 8h2.5"/>',
};
// Elements hidden with each panel, so code that looks at them can tell it is closed.
const PARTS = { layers: ['layers', 'layer-tools'], assets: ['asset-export'], pages: ['pages-panel'], trace: ['trace-panel'] };

for (const name of CORE_GROUPS.flat()) panelRegistry.add(name, { name: NAMES[name], core: true }, 'core');

// The groups as they are now: the built-in ones without panels that went,
// then each extension panel in the group of its `group` panel, or on its own
// (below the group of its `after` panel, else at the end).
// The app's own group (Agent Backdoor, Extensions Library, Versions) is first.
function groups() {
  const have = new Set(panelRegistry.ids());
  const out = CORE_GROUPS.map((g) => g.filter((n) => have.has(n)));
  // Those in no group of another's first, since who joins them may have been added before them.
  const added = panelRegistry.entries().filter(([, p]) => !p.core);
  for (const [id, p] of [...added.filter(([, q]) => !q.group), ...added.filter(([, q]) => q.group)]) {
    const g = p.group && out.find((x) => x.includes(p.group));
    if (g) g.push(id);
    else if (p.after && out.some((x) => x.includes(p.after))) out.splice(out.findIndex((x) => x.includes(p.after)) + 1, 0, [id]);
    else out.push([id]);
  }
  const own = out.findIndex((g) => g.includes('versions'));
  if (own > 0) out.unshift(...out.splice(own, 1));
  return out.map((g) => g.filter((n) => !panelOff(n) && suits(n))).filter((g) => g.length);
}
// Which panels the document's medium has no use for: its mode's sidePanels
// (boards.js), or those of the view that is on (setViewPanels(), Page Previews).
// The app's own group is always there.
let rule = null, viewRule = null;
function suits(name) {
  const p = panelRegistry.get(name);
  if (name === 'versions' || p?.group === 'versions') return true;
  if (foreign(panelRegistry.ownerOf(name))) return false;
  return !rule || (rule.only ? rule.only.includes(name) : !rule.hide?.includes(name));
}
// Panels open though the medium has no use for them: floating, with no button.
const guests = new Set();
// Off in the Tools Library, or not for this medium and not opened all the same.
function available(name) { return !panelOff(name) && (suits(name) || guests.has(name)); }
// The icon the dock draws for a panel, for the Tools Library.
export const panelIcon = (name) => iconOf(name);
let GROUPS = groups();
let order = GROUPS.flat();
const groupOf = (name) => GROUPS.find((g) => g.includes(name)) || [name];
const known = (name) => panelRegistry.has(name);
const nameOf = (name) => panelRegistry.get(name)?.name || NAMES[name] || name;
const iconOf = (name) => ICONS[name] || panelRegistry.get(name)?.icon || '';
const keyOf = (name) => KEYS[name] || String(panelRegistry.get(name)?.key || '').replace(/CmdOrCtrl/g, 'Ctrl');

const $ = (id) => document.getElementById(id);
const panelEl = (name) => document.querySelector(`.dock-panel[data-panel="${name}"]`);
const buttonEl = (name) => document.querySelector(`.dock-btn[data-dock="${name}"]`);

const open = new Set();
const floats = new Map();   // name -> { x, y }, the panels pulled out
let collapsed = false;
let refPoint = 4;   // the Properties panel's reference point, 0..8 left to right, top to bottom
const listeners = [];
const menus = {};   // panel name -> () => popup items

// A document mode may have its own Artboards panel (a page layout's Pages).
export const panelName = (name) => (name === 'pages' && modeOf()?.panel?.name) || nameOf(name);
export const isOpen = (name) => open.has(name) && available(name);
export const openPanels = () => [...order.filter(isOpen), ...(propsCollapsed ? [] : ['properties'])];

// The Properties panel collapses, as Illustrator's does, with the » in its
// tab: its column goes, and a Properties button at the top of the dock
// brings it back. Window > Properties does either.
let propsCollapsed = false;
export function setPropertiesShown(on = propsCollapsed) {
  propsCollapsed = !on;
  document.body.classList.toggle('props-collapsed', propsCollapsed);
  requestAnimationFrame(layout);
  save();
}
export function onPanel(fn) { listeners.push(fn); }
export function setPanelMenu(name, fn) { menus[name] = fn; }

export const referencePoint = () => refPoint;
export function setReferencePoint(i) { refPoint = Math.min(8, Math.max(0, Math.round(i))); save(); }

function apply(name) {
  const on = isOpen(name), el = panelEl(name);
  if (el) el.hidden = !on;
  for (const id of PARTS[name] || []) { const p = $(id); if (p) p.hidden = !on; }
  buttonEl(name)?.classList.toggle('active', on);
  const x = el?.querySelector('.dp-close'), guest = !suits(name);
  if (x && x.classList.contains('guest') !== guest) {
    x.classList.toggle('guest', guest);
    x.title = guest ? 'Close' : 'Collapse to icon';
    x.innerHTML = guest ? CLOSE : TUCK;
  }
}
const TUCK = '<svg viewBox="0 0 16 16"><path d="M4 4l4 4-4 4M9 4l4 4-4 4"/></svg>', CLOSE = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

// Opens a panel floating, whatever the document's medium (the Extensions Library).
export function floatPanel(name) {
  const el = panelEl(name);
  if (!known(name) || panelOff(name) || !el) return;
  if (!suits(name)) { guests.add(name); order = [...new Set([...GROUPS.flat(), ...guests])]; }
  if (!floats.has(name)) {
    el.hidden = false;
    const main = document.getElementById('stage').getBoundingClientRect(), r = el.getBoundingClientRect();
    floats.set(name, { x: Math.round(Math.max(4, main.left + (main.width - r.width) / 2)), y: Math.round(main.top + 40) });
    el.classList.add('floating');
  }
  showPanel(name);
}

// Opens a panel, closing the other in its group.
export function showPanel(name) {
  if (!known(name) || panelOff(name)) return;
  if (!available(name)) { floatPanel(name); return; }
  const was = isOpen(name);
  for (const other of floats.has(name) ? [] : groupOf(name)) {
    if (other !== name && open.has(other) && !floats.has(other)) {
      const shown = isOpen(other);
      open.delete(other);
      apply(other);
      if (shown) tell(other, false);
    }
  }
  open.add(name);
  apply(name);
  raise(name);
  layout();
  if (!was) tell(name, true);
  save();
}

// Whether another panel holds name's place beside the dock.
const taken = (name) => !floats.has(name) && groupOf(name).some((o) => o !== name && open.has(o) && !floats.has(o));
// Character, as type starts being edited; not in the place of another panel
// for type.
export function showForType() {
  if (!taken('character')) showPanel('character');
}

export function closePanel(name) {
  if (!open.has(name)) return;
  const was = isOpen(name);
  open.delete(name);
  if (guests.delete(name)) {
    order = [...new Set([...GROUPS.flat(), ...guests])];
    floats.delete(name);
    panelEl(name)?.classList.remove('floating');
  }
  apply(name);
  layout();
  if (was) tell(name, false);
  save();
  // One lent for this panel goes back with the last of its panels.
  const owner = panelRegistry.ownerOf(name);
  if (owner && ![...open].some((n) => panelRegistry.ownerOf(n) === owner)) unlend(owner);
}

export const togglePanel = (name) => (isOpen(name) ? closePanel(name) : showPanel(name));

function tell(name, on) {
  for (const fn of listeners) fn(name, on);
  if (on) renderOne(name);
}

// An extension panel's render(), kept from breaking the app.
function renderOne(name) {
  const p = panelRegistry.get(name);
  if (p?.core || typeof p?.render !== 'function') return;
  try { p.render(); } catch (err) { console.error(`The ${nameOf(name)} panel failed to draw:`, err); }
}
// After each change: the open extension panels draw again (app.js).
export function renderExtensionPanels() {
  for (const name of order) if (isOpen(name)) renderOne(name);
}

export function setCollapsed(on) {
  collapsed = !!on;
  document.body.classList.toggle('dock-collapsed', collapsed);
  $('dock-collapse').title = collapsed ? 'Expand Panels' : 'Collapse to Icons';
  requestAnimationFrame(layout);
  save();
}

// View > Collapse All: every panel away and the dock to icons. The next time, what
// was open comes back.
let before = null;
export const allCollapsed = () => collapsed && !openPanels().length;
export function collapseAll() {
  if (allCollapsed()) {
    const was = before || { open: [], wide: true };
    before = null;
    setCollapsed(!was.wide);
    for (const n of was.open) if (n === 'properties') setPropertiesShown(true); else showPanel(n);
    return;
  }
  before = { open: openPanels(), wide: !collapsed };
  for (const n of before.open) if (n === 'properties') setPropertiesShown(false); else closePanel(n);
  setCollapsed(true);
}

// Remembers the dock for next time, and ticks the Window menu.
let loaded = false;
// Saved open panels whose extension hasn't been loaded (yet): they open when it is.
let waiting = new Set();
function save() {
  if (!loaded) return;
  const kept = [...open, ...waiting].filter((name) => panelRegistry.get(name)?.remember !== false && !guests.has(name));
  window.bridge?.prefs?.setDock?.({ open: kept, collapsed, propsCollapsed, ref: refPoint, floats: Object.fromEntries([...floats].filter(([name]) => !guests.has(name))) });
  refreshMenu();
}

// Places the open flyouts: each to the left of the dock, level with its
// button, inside the window; one that would cover another moves further left.
// A flyout whose contents grow (a list filling in) is placed again, so it
// stays inside the window instead of running off the bottom.
let sized = null;
function followSize(el) {
  if (!el) return;
  sized ||= new ResizeObserver(() => requestAnimationFrame(layout));
  sized.observe(el);
}

export function layout() {
  const dock = $('dock');
  if (!dock) return;
  const d = dock.getBoundingClientRect(), H = window.innerHeight, W = window.innerWidth;
  const placed = [];
  for (const name of order) {
    const el = panelEl(name);
    if (!el || el.hidden) continue;
    el.style.maxHeight = `${Math.max(120, H - 8)}px`;
    const at = floats.get(name);
    if (at) {
      // Its header stays where it can be taken hold of.
      el.style.left = `${Math.max(60 - el.offsetWidth, Math.min(at.x, W - 60))}px`;
      el.style.top = `${Math.max(0, Math.min(at.y, H - 24))}px`;
      continue;
    }
    const r = el.getBoundingClientRect(), b = buttonEl(name).getBoundingClientRect();
    const top = Math.max(4, Math.min(b.top - 1, H - r.height - 4));
    let right = d.left - 1;
    for (let tries = 0; tries < 20; tries++) {
      const hit = placed.find((p) => p.left < right && p.right > right - r.width && p.top < top + r.height && p.bottom > top);
      if (!hit) break;
      right = hit.left - 3;
    }
    const left = Math.max(4, Math.min(right - r.width, W - r.width - 4));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    placed.push({ left, right: left + r.width, top, bottom: top + r.height });
  }
}

let front = 0;
function raise(name) { const el = panelEl(name); if (el) el.style.zIndex = ++front; }

// Puts a floating panel back beside its button.
function tuck(name) {
  if (!suits(name)) { layout(); save(); return; }
  guests.delete(name);
  floats.delete(name);
  panelEl(name)?.classList.remove('floating');
  showPanel(name);
}

function dragPanel(name, el, head) {
  let from = null, moved = false;
  const over = (e) => { const d = $('dock').getBoundingClientRect(); return e.clientX >= d.left && e.clientX <= d.right && e.clientY >= d.top && e.clientY <= d.bottom; };
  const end = () => { from = null; $('dock').classList.remove('taking'); };
  el.addEventListener('pointerdown', () => raise(name), true);
  head.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button')) return;
    const r = el.getBoundingClientRect();
    from = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top };
    moved = false;
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener('pointermove', (e) => {
    if (!from || (!moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4)) return;
    moved = true;
    floats.set(name, { x: Math.round(e.clientX - from.dx), y: Math.round(e.clientY - from.dy) });
    el.classList.add('floating');
    $('dock').classList.toggle('taking', over(e));
    layout();
  });
  head.addEventListener('pointerup', (e) => {
    const drop = from && moved;
    end();
    if (!drop) return;
    if (over(e)) tuck(name); else save();
  });
  head.addEventListener('pointercancel', () => { end(); save(); });
  head.addEventListener('dblclick', (e) => { if (!e.target.closest('button') && floats.has(name)) tuck(name); });
}

// After each change: labels that follow the document, panels that came or went.
let lastKey = '';
let lastRule = '';
export function setViewPanels(r) { viewRule = r || null; refreshDock(); }
function regroup() {
  const was = panelRegistry.ids().filter(isOpen);
  rule = viewRule || modeOf()?.sidePanels || null;
  drawButtons();
  // Two of one group, one of them opened while the other had no button: the later stays.
  for (const g of GROUPS) for (const n of [...open].filter((o) => g.includes(o) && !floats.has(o)).slice(0, -1)) open.delete(n);
  for (const n of panelRegistry.ids()) { apply(n); if (was.includes(n) !== isOpen(n)) tell(n, isOpen(n)); }
  refreshMenu();
}
export function refreshDock() {
  const now = JSON.stringify(viewRule || modeOf()?.sidePanels || null);
  if (now !== lastRule) { lastRule = now; regroup(); }
  const own = modeOf()?.panel, key = own ? `${own.name}|${own.icon}` : '';
  if (key !== lastKey) {
    lastKey = key;
    const pages = buttonEl('pages');
    if (pages) {
      pages.querySelector('span').textContent = panelName('pages');
      pages.querySelector('svg').innerHTML = own?.icon || ICONS.pages;
      pages.title = `${panelName('pages')} (F12)`;
    }
    const head = panelEl('pages')?.querySelector('.dp-title');
    if (head) head.textContent = panelName('pages');
    const before = !panelEl('pages').hidden;
    apply('pages');
    if (before !== isOpen('pages')) tell('pages', isOpen('pages'));
    refreshMenu();
  }
  layout();
}

const PROPS_ICON = '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>';
const svg = (inner) => `<svg viewBox="0 0 24 24">${inner}</svg>`;

// The Agent Backdoor isn't a flyout (it has a column of its own beside the
// canvas), but it has a button here too, above Versions, so it is at hand.
const BACKDOOR_ICON = '<path d="M4 5h16v11H10l-4.5 3.5V16H4z"/><path d="M8.5 8.5l2.5 2-2.5 2M13 12.5h3"/>';
// The Extensions Library (a modal, extensions-library.js) sits under it.
const LIBRARY_ICON = '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13v7M13 16.5h7"/>';
// And the Tools Library (tools-library.js) under that.
const TOOLS_ICON = '<path d="M14.5 5.5a4 4 0 0 0-5 5L4 16l4 4 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-3-1-1-3z"/>';
// The colours of a bismuth crystal, for the Agent Backdoor's icon (styles.css .dock-home).
const BISMUTH = '<defs><linearGradient id="bismuth" gradientUnits="userSpaceOnUse" x1="3" y1="3" x2="21" y2="21"><stop offset="0" stop-color="#f2c35b"/><stop offset=".35" stop-color="#f0709c"/><stop offset=".65" stop-color="#a77bf5"/><stop offset="1" stop-color="#35c6d4"/></linearGradient></defs>';
const backdoorButton = () => (agentOff() ? '' : `<button class="dock-btn" id="dock-backdoor" title="Agent Backdoor (Ctrl+Shift+L)">${svg(BISMUTH + BACKDOOR_ICON)}<span>Agent Backdoor</span></button>`)
  + `<button class="dock-btn" id="dock-library" title="Extensions Library">${svg(LIBRARY_ICON)}<span>Extensions Library</span></button>`
  + `<button class="dock-btn" id="dock-tools" title="Tools Library">${svg(TOOLS_ICON)}<span>Tools Library</span></button>`;

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Boxes an extension puts under the app's own group, coloured as it is (Medium's).
// fn() gives { name, rows: [{ id, label, title, icon, active, run() }] }, icon
// drawn on the 24 grid; dockBox() returns { draw(), remove() }: draw() after a
// change in what fn() says.
const boxes = new Set();
export function dockBox(fn) {
  const box = { fn, rows: [], el: null };
  boxes.add(box);
  drawBox(box);
  return { draw: () => drawBox(box), remove: () => { boxes.delete(box); box.el?.remove(); requestAnimationFrame(layout); } };
}
function drawBox(box) {
  const after = [...boxes][[...boxes].indexOf(box) - 1]?.el || document.querySelector('#dock .dock-home');
  if (!after) return;   // before the dock is made; drawButtons() comes back to it
  const { name, rows } = box.fn();
  box.rows = rows;
  const html = `<div class="dock-grip"></div><h4>${esc(name)}</h4>` + rows.map((r) => `<button class="dock-btn${r.active ? ' active' : ''}" data-row="${esc(r.id)}" title="${esc(r.title || r.label)}" aria-pressed="${!!r.active}">${svg(r.icon || '')}<span>${esc(r.label)}</span></button>`).join('');
  box.el ||= Object.assign(document.createElement('div'), { className: 'dock-group dock-box' });
  if (box.html !== html) box.el.innerHTML = box.html = html;
  box.el.hidden = !rows.length;
  if (box.el.previousElementSibling !== after) after.after(box.el);
  requestAnimationFrame(layout);
}

// The buttons, in their groups. Run again whenever panels come or go.
function drawButtons() {
  const dock = $('dock');
  GROUPS = groups();
  order = [...new Set([...GROUPS.flat(), ...guests])];
  dock.querySelectorAll('.dock-group').forEach((g) => g.remove());
  const home = GROUPS.find((g) => g.includes('versions'));
  const group = (g, html) => `<div class="dock-group${g === home || !g.length ? ' dock-home' : ''}"><div class="dock-grip"></div>${html}</div>`;
  dock.insertAdjacentHTML('beforeend', (home ? '' : group([], backdoorButton())) + GROUPS.map((g) => group(g, (g === home ? backdoorButton() : '') + g.map((name) => {
    const key = keyOf(name);
    return `<button class="dock-btn" data-dock="${esc(name)}" title="${esc(nameOf(name))}${key ? ` (${esc(key)})` : ''}">${svg(iconOf(name))}<span>${esc(panelName(name))}</span></button>`;
  }).join(''))).join(''));
  for (const name of panelRegistry.ids()) apply(name);
  for (const box of boxes) drawBox(box);
  markPanels();
}

// Marks the buttons and flyouts of panels whose extension has a change waiting (review.js).
function markPanels() {
  for (const name of order) {
    const owner = panelRegistry.ownerOf(name) === 'core' ? `panel:${name}` : panelRegistry.ownerOf(name);
    mark(buttonEl(name), owner);
    mark(panelEl(name), owner);
  }
  // Changes glows while something waits to be approved or updated.
  const b = buttonEl('changes'), note = waitingNote();
  if (b) {
    b.toggleAttribute('data-flag', !!note);
    b.title = note ? `${nameOf('changes')}: ${note}` : nameOf('changes');
  }
}

// An extension panel's flyout, made when it is registered and handed to its mount().
function makePanel(name) {
  const el = document.createElement('section');
  const fill = !!panelRegistry.get(name).fill;
  el.className = fill ? 'dock-panel list' : 'dock-panel';
  el.dataset.panel = name;
  el.hidden = true;
  el.innerHTML = `<div class="dp-body${fill ? ' dp-fill' : ''}"></div>`;
  $('flyouts').append(el);
  addHeader(name, el);
  followSize(el);
  try {
    panelRegistry.get(name).mount?.(el.querySelector('.dp-body'));
  } catch (err) {
    console.error(`The ${nameOf(name)} panel failed to start:`, err);
  }
}

// Brings the dock up to date with the registry: flyouts for new extension
// panels, none for ones that went, and the buttons drawn again.
function syncPanels() {
  for (const el of document.querySelectorAll('#flyouts .dock-panel')) {
    const name = el.dataset.panel;
    if (known(name)) continue;
    if (open.delete(name) && !guests.delete(name)) waiting.add(name);
    el.remove();
  }
  for (const [name, p] of panelRegistry.entries()) {
    if (p.core || panelEl(name)) continue;
    makePanel(name);
    if (typeof p.menu === 'function') menus[name] = p.menu;
    // A panel registered with remember: false always starts closed.
    if (waiting.delete(name) && p.remember !== false && !taken(name)) open.add(name);
  }
  drawButtons();
  showMenus();
  layout();
}

// Each flyout's header: its name, its menu if it has one, and » to close it.
function addHeader(name, el) {
  const head = document.createElement('header');
    head.className = 'dp-head';
    head.innerHTML = `<span class="dp-title">${esc(nameOf(name))}</span><span class="grow"></span>`
      + `<button class="ic dp-menu" title="Panel menu" hidden>${'<svg viewBox="0 0 16 16"><path d="M3 4.5h10M3 8h10M3 11.5h10"/></svg>'}</button>`
      + `<button class="ic dp-close" title="Collapse to icon">${TUCK}</button>`;
    el.prepend(head);
    head.querySelector('.dp-close').addEventListener('click', () => {
      floats.delete(name);
      el.classList.remove('floating');
      closePanel(name);
    });
    el.classList.toggle('floating', floats.has(name));
    dragPanel(name, el, head);
    head.querySelector('.dp-menu').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      import('./popup.js').then(({ popup }) => popup(r.left, r.bottom + 2, menus[name]()));
    });
}

let redraw = false;
export function bindDock() {
  const dock = $('dock');
  dock.innerHTML = `<div class="dock-head"><button id="dock-collapse" title="Collapse to Icons">${svg('<path d="M10 7l-5 5 5 5M17 7l-5 5 5 5"/>')}</button></div>
    <div class="dock-props"><button class="dock-btn" id="dock-props" title="Properties">${svg(PROPS_ICON)}<span>Properties</span></button></div>`;
  $('dock-props').addEventListener('click', () => setPropertiesShown(true));
  document.querySelector('#properties .props-tab').insertAdjacentHTML('beforeend',
    `<button id="props-collapse" title="Collapse Properties">${svg('<path d="M7 7l5 5-5 5M14 7l5 5-5 5"/>')}</button>`);
  $('props-collapse').addEventListener('click', () => setPropertiesShown(false));
  drawButtons();
  dock.addEventListener('click', (e) => {
    const b = e.target.closest('.dock-btn');
    if (b?.dataset.row) { for (const box of boxes) if (box.el?.contains(b)) box.rows.find((r) => r.id === b.dataset.row)?.run(); }
    else if (b?.id === 'dock-backdoor') import('./claude.js').then((m) => m.toggleBackdoor());
    else if (b?.id === 'dock-library') import('./commands.js').then((m) => m.run('extensions.library'));
    else if (b?.id === 'dock-tools') import('./commands.js').then((m) => m.run('tools.library'));
    else if (b?.dataset.dock) togglePanel(b.dataset.dock);
  });
  $('dock-collapse').addEventListener('click', () => setCollapsed(!collapsed));
  // What the user had last time; Layers alone the first time, as before the dock.
  const start = window.bridge?.prefs?.dock || {};
  for (const [name, at] of Object.entries(start.floats || {})) if (Number.isFinite(at?.x) && Number.isFinite(at?.y)) floats.set(name, { x: at.x, y: at.y });
  for (const name of order) { addHeader(name, panelEl(name)); followSize(panelEl(name)); }
  for (const name of Array.isArray(start.open) ? start.open : ['layers']) {
    if (typeof name !== 'string') continue;
    if (!known(name)) { waiting.add(name); continue; }
    if (!open.has(name) && !taken(name)) open.add(name);
  }
  if (Number.isInteger(start.ref)) refPoint = Math.min(8, Math.max(0, start.ref));
  collapsed = !!start.collapsed;
  document.body.classList.toggle('dock-collapsed', collapsed);
  propsCollapsed = !!start.propsCollapsed;
  document.body.classList.toggle('props-collapsed', propsCollapsed);
  $('dock-collapse').title = collapsed ? 'Expand Panels' : 'Collapse to Icons';
  for (const name of order) apply(name);
  loaded = true;
  panelRegistry.onChange(() => {
    if (redraw) return;
    redraw = true;
    queueMicrotask(() => { redraw = false; syncPanels(); });
  });
  if (panelRegistry.values().some((p) => !p.core)) syncPanels();
  onReview(markPanels);
  // Turned off or on in the Tools Library: a panel that was open is again when it comes back.
  onOff(() => {
    const was = order.filter((n) => open.has(n));
    drawButtons();
    for (const n of panelRegistry.ids()) if (open.has(n) && was.includes(n) !== order.includes(n)) { apply(n); tell(n, order.includes(n)); }
    layout();
    refreshMenu();
  });
  window.addEventListener('resize', layout);
  // A scroll bar, and room for it, while the buttons don't all fit (styles.css
  // body.dock-scrolls): whenever the dock, or what is in it, changes size.
  const fits = new ResizeObserver(() => document.body.classList.toggle('dock-scrolls', dock.scrollHeight > dock.clientHeight + 1));
  const watch = () => { fits.disconnect(); for (const el of [dock, ...dock.children]) fits.observe(el); };
  new MutationObserver(watch).observe(dock, { childList: true });
  watch();
  // The dock is as wide as its names, so a new interface font or size moves it.
  new ResizeObserver(() => layout()).observe(dock);
  // The dock moves when a column beside it opens or closes (Properties, the
  // Agent Backdoor) without changing size: the canvas does change size.
  new ResizeObserver(() => layout()).observe(document.querySelector('main'));
}

// Shows the menu buttons of panels that have menus (after panels.js set them).
export function showMenus() {
  for (const name of Object.keys(menus)) {
    const b = panelEl(name)?.querySelector('.dp-menu');
    if (b) b.hidden = false;
  }
}
