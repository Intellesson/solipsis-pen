// The Cuts panel: the material, the layers as a table edited in place, the rest
// of the picked layers' settings, and the colours to put artwork on.

import { ed, changed, select, flash } from '/js/editor.js';
import { ask } from '/js/dialog.js';
import { popup } from '/js/popup.js';
import { cutModes, purposes, sources, fieldsFor, useSource, make, control, show, form } from '/ext/lasercutting/index.js';
import { stateOf, edit, setMode, cutOf, useSetup, setups, setupOf, firstSetup, makeFirst, saveSetup, dropSetup, assign, inLayer, colourName, PALETTE } from './layers.js';

const BASIC = ['speed', 'power', 'passes'];
const picked = new Set();
let ui = null, last = null;

const shown = () => { const s = stateOf(); return s.list.filter((l) => s.used.has(l.color)); };
const targets = (color) => (picked.has(color) ? new Set(picked) : new Set([color]));
// fn(layer) on every layer given, as one step.
const change = (colors, fn) => edit((s) => { for (const l of s.list) if (colors.has(l.color)) fn(l); });
const setOwn = (l, key, v) => { if (v === null || v === undefined) delete l.own[key]; else l.own[key] = v; };

export function mount(el) {
  el.classList.add('lz-cuts');
  ui = {
    el,
    tops: make('div', { className: 'lz-top' }),
    head: make('div', { className: 'lz-row lz-head' }),
    rows: make('div', { className: 'lz-rows' }),
    more: make('div', { className: 'lz-more' }),
    strip: make('div', { className: 'lz-strip' }),
    key: '', made: new Map(),
  };
  ui.head.innerHTML = '<span></span><span></span><span></span><span>Layer</span><span>For</span><span>Mode</span><span title="mm/s">Speed</span><span title="%">Power</span><span>Passes</span>';
  ui.form = form(ui.more, (key, v) => change(new Set(picked), (l) => setOwn(l, key, v)));
  ui.empty = make('div', { className: 'lz-empty', textContent: 'No artwork' });
  el.append(ui.tops, ui.head, ui.rows, ui.empty, ui.more, ui.strip);
  ui.strip.addEventListener('click', (e) => { const c = e.target.closest('[data-c]')?.dataset.c; if (c) assign(c); });
  ui.rows.addEventListener('pointerdown', grab);
  ui.rows.addEventListener('click', pick);
  ui.rows.addEventListener('dblclick', (e) => { const c = e.target.closest('.lz-chip') && rowColour(e); if (c) selectArt([c]); });
  ui.rows.addEventListener('contextmenu', (e) => {
    const c = rowColour(e);
    if (!c) return;
    e.preventDefault();
    if (!picked.has(c)) { picked.clear(); picked.add(c); render(); }
    popup(e.clientX, e.clientY, rowMenu());
  });
  render();
}
export const unmount = () => { ui = null; };

const rowColour = (e) => e.target.closest('.lz-row')?.dataset.c;
const selectArt = (colors) => {
  const ids = colors.flatMap((c) => inLayer(c).map((o) => o.id));
  if (ids.length) select(ids); else flash('Nothing on this layer can be selected.');
};

function pick(e) {
  const c = rowColour(e);
  if (!c || e.target.closest('input, select, .lz-grip')) return;
  if (e.shiftKey && last) {
    const list = shown().map((l) => l.color), a = list.indexOf(last), b = list.indexOf(c);
    if (a >= 0) { picked.clear(); for (const x of list.slice(Math.min(a, b), Math.max(a, b) + 1)) picked.add(x); }
  } else if (e.ctrlKey || e.metaKey) {
    if (picked.has(c) && picked.size > 1) picked.delete(c); else picked.add(c);
    last = c;
  } else { picked.clear(); picked.add(c); last = c; }
  render();
}

// Dragging a row by its grip: the picked ones go with it.
function grab(e) {
  const grip = e.target.closest('.lz-grip');
  if (!grip || e.button) return;
  const color = rowColour(e), moving = targets(color);
  let before;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  const clear = () => { for (const r of ui?.rows.children || []) r.classList.remove('lz-before', 'lz-after'); };
  const move = (ev) => {
    clear();
    const rows = [...ui.rows.children], at = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    before = at < 0 ? null : rows[at].dataset.c;
    if (at < 0) rows.at(-1).classList.add('lz-after'); else rows[at].classList.add('lz-before');
  };
  const done = (ev) => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', done);
    grip.removeEventListener('pointercancel', done);
    clear();
    if (ev.type !== 'pointerup' || before === undefined || moving.has(before)) return;
    edit((s) => reorder(s, moving, before));
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', done);
  grip.addEventListener('pointercancel', done);
}
export function reorder(s, moving, before) {
  const go = s.list.filter((l) => moving.has(l.color)), stay = s.list.filter((l) => !moving.has(l.color));
  const at = before ? stay.findIndex((l) => l.color === before) : -1;
  stay.splice(at < 0 ? stay.length : at, 0, ...go);
  s.list = stay;
}

// ---------- drawing ----------

const modeOptions = (now) => { const l = cutModes.values().map((m) => [m.id, m.name]); return l.some(([k]) => k === now) ? l : [...l, [now, `${now} (off)`]]; };
const purposeOptions = () => purposes.values().map((p) => [p.id, p.name]);

function rowOf(l) {
  const row = make('div', { className: 'lz-row' }), c = l.color, cells = {};
  row.dataset.c = c;
  const put = (key, f, set) => { cells[key] = { f, el: control(f, set) }; return cells[key].el; };
  const all = (fn) => change(targets(c), fn);
  const fields = Object.fromEntries(fieldsFor(l.mode).map((f) => [f.key, f]));
  row.append(
    make('span', { className: 'lz-grip', title: 'Drag to change the burning order', textContent: '⠿' }),
    put('output', { key: 'output', label: 'Output', check: true, title: 'Output' }, (v) => all((x) => { x.output = v; })),
    make('button', { className: 'lz-chip', title: `${colourName(c)}: double-click to select its artwork` }),
    put('name', { key: 'name', label: 'Layer', text: true }, (v) => change(new Set([c]), (x) => { x.name = v; })),
    put('purpose', { key: 'purpose', label: 'For', options: purposeOptions() }, (v) => all((x) => { x.purpose = v; })),
    put('mode', { key: 'mode', label: 'Mode', options: modeOptions(l.mode) }, (v) => all((x) => setMode(x, v))),
    ...BASIC.map((k) => (fields[k] ? put(k, fields[k], (v) => all((x) => setOwn(x, k, v))) : make('span'))),
  );
  if (c !== 'picture') row.querySelector('.lz-chip').style.background = c; else row.querySelector('.lz-chip').classList.add('lz-picture');
  return { row, cells };
}

export function render() {
  if (!ui) return;
  const list = shown(), colors = list.map((l) => l.color);
  for (const c of [...picked]) if (!colors.includes(c)) picked.delete(c);
  if (!picked.size && colors.length) picked.add(colors[0]);

  const key = JSON.stringify([list.map((l) => [l.color, modeOptions(l.mode)]), purposeOptions()]);
  if (key !== ui.key) {
    ui.key = key;
    ui.made = new Map(list.map((l) => [l.color, rowOf(l)]));
    ui.rows.replaceChildren(...[...ui.made.values()].map((m) => m.row));
  }
  for (const l of list) {
    const { row, cells } = ui.made.get(l.color), cut = cutOf(l);
    row.classList.toggle('active', picked.has(l.color));
    row.classList.toggle('lz-off', !l.output);
    for (const [k, { f, el }] of Object.entries(cells)) {
      show(el, f, k in l ? l[k] : cut[k]);
      if (BASIC.includes(k)) el.classList.toggle('lz-typed', k in l.own);
    }
    cells.name.el.placeholder = colourName(l.color);
  }
  ui.empty.hidden = !!list.length;
  ui.head.hidden = !list.length;

  // What the picked layers have in common.
  const chosen = list.filter((l) => picked.has(l.color)), cuts = chosen.map((l) => cutOf(l));
  const same = chosen.length ? fieldsFor(chosen[0].mode).filter((f) => !BASIC.includes(f.key) && chosen.every((l) => fieldsFor(l.mode).some((g) => g.key === f.key))) : [];
  ui.more.hidden = !same.length;
  ui.form.draw(same, (k) => ({ value: cuts.every((c) => c[k] === cuts[0][k]) ? cuts[0]?.[k] : undefined, own: chosen.some((l) => k in l.own) }));

  drawTops();
  const state = stateOf(), strip = [...new Set([...state.list.map((l) => l.color), ...PALETTE])].filter((c) => c !== 'picture');
  const stripKey = JSON.stringify([strip, state.list.map((l) => l.name)]);
  if (stripKey !== ui.stripKey) {
    ui.stripKey = stripKey;
    ui.strip.replaceChildren(...strip.map((c) => {
      const b = make('button', { title: state.list.find((l) => l.color === c)?.name || colourName(c) });
      b.dataset.c = c;
      b.style.background = c;
      return b;
    }));
  }
}

function drawTops() {
  const state = stateOf(), menus = [
    { label: 'Setup', now: setupOf(state.setup)?.id || '', list: setups(), use: (id) => useSetup(setupOf(id)) },
    ...sources.values().map((s) => ({ label: s.name, now: s.current(ed.doc) || '', list: s.list(), use: (id) => useSource(s.id, id) })),
  ];
  const key = JSON.stringify(menus.map((m) => [m.label, m.now, m.list.map((x) => [x.id, x.name])]));
  if (key === ui.topKey) return;
  ui.topKey = key;
  ui.tops.replaceChildren(...menus.map((m) => {
    const sel = make('select');
    for (const x of m.list) sel.add(new Option(x.name, x.id));
    sel.value = m.now;
    sel.addEventListener('change', () => { ui.topKey = ''; m.use(sel.value); });
    return make('label', {}, make('span', { textContent: m.label }), sel);
  }));
}

// ---------- menus ----------

const tick = (on, text) => `${on ? '✓ ' : ''}${text}`;

function rowMenu() {
  const colors = new Set(picked);
  return [
    ['Select Artwork', () => selectArt([...colors])],
    ['Clear Typed Settings', () => change(colors, (l) => { l.own = {}; })],
    ['Reverse Order', colors.size > 1 ? () => edit((s) => { const at = s.list.flatMap((l, i) => (colors.has(l.color) ? [i] : [])), turned = at.map((i) => s.list[i]).reverse(); at.forEach((i, k) => { s.list[i] = turned[k]; }); }) : null],
    null,
    ['Output These Only', () => edit((s) => { for (const l of s.list) l.output = colors.has(l.color); })],
    ['Output All', () => edit((s) => { for (const l of s.list) l.output = true; })],
  ];
}

export async function saveAs() {
  const now = setupOf(stateOf().setup);
  const v = await ask('Save Setup', [
    { key: 'name', label: 'Name', text: true, value: now?.name || 'My Setup', max: 60 },
    { key: 'first', label: 'Use for New Jobs', check: true, value: true },
  ], ['Save']);
  if (v?.name.trim()) saveSetup(v.name, v.first);
}
export async function otherColours() {
  const { other } = stateOf();
  const v = await ask('Other Colours', [
    { key: 'purpose', label: 'For', value: other.purpose, options: purposeOptions() },
    { key: 'mode', label: 'Mode', value: other.mode, options: modeOptions(other.mode) },
  ]);
  if (v) edit((s) => { s.other = { purpose: v.purpose, mode: v.mode }; });
}

export function menu() {
  const list = setups(), first = firstSetup().id;
  return [
    ['Save Setup…', saveAs],
    ['New Jobs Start With', null, list.map((s) => [tick(s.id === first, s.name), () => makeFirst(s.id)])],
    ['Delete Setup', null, list.map((s) => [s.name, list.length > 1 && s.id !== 'standard' ? () => dropSetup(s.id) : null])],
    ['Other Colours…', otherColours],
    null,
    ...rowMenu(),
  ];
}
export { changed };
