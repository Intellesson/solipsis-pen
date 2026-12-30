// Illustrator's Select menu, between Type and View: All and Deselect (the
// app's own commands), All on Active Artboard, Reselect, Inverse, Next Object
// Above/Below, Same and Object, and saved selections. Only what could be
// clicked counts: visible and unlocked objects in visible, unlocked layers,
// inside the isolated group, on the side a document mode shows.
//
// Saved selections are doc.ext.selections, [{ name, ids }], replaced, never
// mutated; ids of objects that are gone are dropped on load, and in the
// session simply select nothing. They are listed at the foot of the menu.

import { ed, select, selectedObjects, expandUnits, unitOf, inIsolation, checkpoint, changed } from '/js/editor.js';
import { eachObject, isEditable, isArt, styleOf, activeBoard } from '/js/doc.js';
import { bounds } from '/js/geometry.js';
import { onShownSide } from '/js/boards.js';
import { finishPath } from '/js/tools/pen.js';
import { finishCurve } from '/js/tools/curvature.js';
import { ask, notify } from '/js/dialog.js';

const MENU = '&Select', AT = 'Type';

// [object, layer] for everything that could be selected now, bottom first.
function selectable() {
  const out = [];
  for (const [o, layer] of eachObject(ed.doc)) if (isEditable(o, layer) && inIsolation(o) && onShownSide(bounds(o))) out.push([o, layer]);
  return out;
}

function pick(ids, units = false) {
  finishPath();
  finishCurve();
  select(units ? expandUnits(ids) : ids);
}

// ---------- All on Active Artboard, Inverse, Next Object ----------

function allOnArtboard() {
  const b = activeBoard(ed.doc);
  if (!b) return;
  const on = (r) => r && r.x < b.x + b.width && r.x + r.w > b.x && r.y < b.y + b.height && r.y + r.h > b.y;
  pick(selectable().filter(([o]) => on(bounds(o))).map(([o]) => o.id), true);
}

const inverse = () => pick(selectable().filter(([o]) => !ed.selection.has(o.id)).map(([o]) => o.id));

// The next object (its whole group, as a click takes it) above or below the
// selection in the stacking order, across layers. Nothing selected, nothing happens.
function nextObject(dir) {
  const list = selectable().map(([o]) => o);
  const at = list.map((o, i) => (ed.selection.has(o.id) ? i : -1)).filter((i) => i >= 0);
  if (!at.length) return;
  const from = dir > 0 ? Math.max(...at) : Math.min(...at);
  const unit = (o) => unitOf(o) || o.id, start = unit(list[from]);
  for (let i = from + dir; i >= 0 && i < list.length; i += dir) {
    if (unit(list[i]) !== start) { pick([list[i].id], true); return; }
  }
}

// ---------- Same ----------

const SHAPES = new Set(['Rectangle', 'Rounded Rectangle', 'Ellipse', 'Polygon', 'Star', 'Triangle', 'Line', 'Arc', 'Spiral']);
const kindOf = (o) => (o.text ? 'type' : o.image ? (o.trace ? 'tracing' : 'image') : o.mesh ? 'mesh' : o.subs?.length > 1 ? 'compound' : SHAPES.has(o.name) ? o.name : 'path');
const keyOf = (v) => JSON.stringify(v ?? null);
const opacity = (o) => o.opacity ?? 1, blend = (o) => o.blend || 'normal';

// What each Same item compares, or undefined where it doesn't apply.
const SAME = {
  appearance: ['Appearance', (o) => [styleOf(o), opacity(o), blend(o)]],
  blending: ['Blending Mode', blend],
  'fill-stroke': ['Fill & Stroke', (o) => [styleOf(o).fill, styleOf(o).stroke, styleOf(o).strokeWidth]],
  fill: ['Fill Color', (o) => styleOf(o).fill],
  opacity: ['Opacity', opacity],
  stroke: ['Stroke Color', (o) => styleOf(o).stroke],
  'stroke-weight': ['Stroke Weight', (o) => (styleOf(o).stroke === 'none' ? undefined : styleOf(o).strokeWidth)],
  text: ['Text', (o) => (o.text ? [o.text.family, o.text.size] : undefined)],
  shape: ['Shape', kindOf],
};

function same(key) {
  const value = SAME[key][1];
  const want = new Set();
  for (const o of selectedObjects()) {
    if (!isArt(o)) continue;
    const v = value(o);
    if (v !== undefined) want.add(keyOf(v));
  }
  if (!want.size) return;
  pick(selectable().filter(([o]) => isArt(o) && (() => { const v = value(o); return v !== undefined && want.has(keyOf(v)); })()).map(([o]) => o.id));
}

// ---------- Object ----------

const OBJECT = {
  'same-layers': ['All on Same Layers', null],
  'direction-handles': ['Direction Handles', null],
  'clipping-masks': ['Clipping Masks', (o) => o.clip],
  'stray-points': ['Stray Points', (o) => isArt(o) && !o.text && !o.image && !o.mesh && o.nodes.length === 1],
  text: ['All Text Objects', (o) => !!o.text],
  'point-type': ['Point Type Objects', (o) => o.text && !o.text.area && !o.text.w && !o.text.path],
  'area-type': ['Area Type Objects', (o) => o.text?.area || o.text?.w > 0],
};

function object(key) {
  if (key === 'same-layers') {
    const layers = new Set();
    for (const [o, layer] of eachObject(ed.doc)) if (ed.selection.has(o.id)) layers.add(layer);
    if (layers.size) pick(selectable().filter(([, layer]) => layers.has(layer)).map(([o]) => o.id));
    return;
  }
  if (key === 'direction-handles') {
    // Every anchor of the selected paths, so their handles show and can be dragged.
    const objs = selectedObjects().filter((o) => isArt(o) && !o.text && !o.image && o.nodes.length);
    if (!objs.length) return;
    ed.anchors.clear();
    for (const o of objs) ed.anchors.set(o.id, new Set(o.nodes.map((_, i) => i)));
    changed('selection');
    return;
  }
  const test = OBJECT[key][1];
  pick(selectable().filter(([o]) => test(o)).map(([o]) => o.id));
}

// Reselect (Ctrl+6) repeats the last Same or Object command.
let last = null;
const remembered = (fn) => (...a) => { last = () => fn(...a); fn(...a); };
const reselect = () => last?.();

// ---------- saved selections ----------

const savedOf = (doc = ed.doc) => doc?.ext?.selections || [];

function setSaved(list) {
  const { selections: _, ...rest } = ed.doc.ext || {};
  const ext = list.length ? { ...rest, selections: list } : rest;
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}

// From a file: names and ids, the ids of objects still in the document only.
function cleanSelections(value, doc) {
  if (!Array.isArray(value)) return undefined;
  const ids = new Set();
  for (const layer of doc?.layers || []) for (const o of layer.objects || []) ids.add(o.id);
  const out = [];
  for (const s of value.slice(0, 500)) {
    if (!s || typeof s.name !== 'string' || !Array.isArray(s.ids)) continue;
    const kept = s.ids.filter((id) => typeof id === 'string' && ids.has(id));
    if (kept.length) out.push({ name: s.name.slice(0, 200), ids: kept });
  }
  return out.length ? out : undefined;
}

async function saveSelection() {
  const ids = [...ed.selection];
  if (!ids.length) { await notify('Select something to save first.'); return; }
  const list = savedOf();
  const r = await ask('Save Selection', [{ key: 'name', label: 'Name:', text: true, value: `Selection ${list.length + 1}` }]);
  const name = r?.name.trim();
  if (!name) return;
  checkpoint();
  setSaved([...list.filter((s) => s.name !== name), { name, ids }]);
  changed();
}

async function editSelection() {
  const list = savedOf();
  if (!list.length) { await notify('There are no saved selections.'); return; }
  const r = await ask('Edit Selection', [
    { key: 'which', label: 'Selection:', options: list.map((s, i) => [String(i), s.name]) },
    { key: 'name', label: 'Rename to:', text: true, value: '' },
  ], ['OK', 'Delete']);
  if (!r) return;
  const i = Number(r.which), name = r.name.trim();
  if (r.button === 'Delete') {
    checkpoint();
    setSaved(list.filter((_, k) => k !== i));
    changed();
  } else if (name && name !== list[i].name) {
    checkpoint();
    setSaved(list.filter((s, k) => k === i || s.name !== name).map((s, k) => (s === list[i] ? { name, ids: s.ids } : s)));
    changed();
  }
}

function loadSelection(s) {
  const ids = new Set(s.ids);
  pick(selectable().filter(([o]) => ids.has(o.id)).map(([o]) => o.id));
}

export function activate(api) {
  const add = (id, fn, label, accelerator, opts = {}) => api.commands.add(id, fn, { label, accelerator, at: AT, ...opts, menu: opts.menu || MENU });
  api.doc.extend('selections', cleanSelections);

  // The app's own All and Deselect, where Illustrator has them.
  api.menus.add({ path: MENU, label: '&All', command: 'edit.select-all', accelerator: 'CmdOrCtrl+A', at: AT });
  add('select.all-on-artboard', allOnArtboard, 'All on Active &Artboard', 'CmdOrCtrl+Alt+A');
  api.menus.add({ path: MENU, label: '&Deselect', command: 'edit.deselect', accelerator: 'CmdOrCtrl+Shift+A', at: AT });
  add('select.reselect', reselect, '&Reselect', 'CmdOrCtrl+6');
  add('select.inverse', inverse, '&Inverse', undefined, { separator: true });
  add('select.next-above', () => nextObject(1), 'Next Object &Above', 'CmdOrCtrl+Alt+]', { separator: true });
  add('select.next-below', () => nextObject(-1), 'Next Object &Below', 'CmdOrCtrl+Alt+[');
  for (const [key, [label]] of Object.entries(SAME)) add(`select.same-${key}`, remembered(() => same(key)), label.replace('&', '&&'), undefined, { menu: `${MENU}/&Same` });
  for (const [key, [label]] of Object.entries(OBJECT)) add(`select.object-${key}`, remembered(() => object(key)), label, undefined, { menu: `${MENU}/&Object` });
  add('select.save', saveSelection, 'Sa&ve Selection…', undefined, { dialog: true, separator: true });
  add('select.edit', editSelection, '&Edit Selection…', undefined, { dialog: true });

  // The document's saved selections at the foot of the menu, kept in step with it.
  let shown = null, offs = [];
  const sync = () => {
    const list = savedOf();
    if (list === shown) return;
    shown = list;
    offs.forEach((off) => off());
    offs = list.map((s, i) => add(`select.saved-${i + 1}`, () => loadSelection(savedOf()[i] || { ids: [] }), s.name.replace(/&/g, '&&'), undefined, { separator: i === 0 }));
  };
  sync();
  api.onChange(sync);
  api.onDispose(() => offs.forEach((off) => off()));
}
