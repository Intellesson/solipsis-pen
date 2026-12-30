// Illustrator's Symbols panel (Window > Symbols, Shift+Ctrl+F11).
//
// A symbol is artwork kept once in the document: doc.ext.symbols, a list of
// { id, name, art, looks }, art being plain objects centred on 0, 0 and looks
// the group looks its own groups use (groupLooks lives outside the document).
// Replaced, never changed in place; art is cleaned by the document's own
// cleaner.
//
// An instance is an ordinary group: its look is { name, ext: { symbol: { id } } }
// and its members a copy of the art put in place by a matrix, which each
// member keeps as ext.symbol.m and which follows every transform
// (render.transform). So a copy of the app without this extension shows
// instances as the groups they are, and a copied instance stays linked.
//
// Redefining a symbol (Edit Symbol, Redefine Symbol) rebuilds every instance
// from the new art under its own matrix. Edit Symbol isolates an instance
// (double-clicking one does the same); leaving isolation, or Done in the
// panel, takes that instance's artwork back through its matrix as the
// symbol's art, one undo step.
//
// The Symbol Sprayer (tools/symbols.js) sprays linked instances of the
// symbol picked here (spraySource()); with none picked it sprays plain
// groups of whatever artwork it was given.

import { ed, changed, checkpoint, select, flash, drawingLayer, insertObjects, isolate } from '/js/editor.js';
import { parseDocument, FORMAT, VERSION, uid, groupLooks, cloneObjects, eachObject } from '/js/doc.js';
import { bounds, unionBounds, transformNow, translate, applyMatrix, multiply, invert } from '/js/geometry.js';
import { artMarkup } from '/js/markup.js';
import { viewCenter } from '/js/view.js';
import { ask, confirm } from '/js/dialog.js';
import { esc, part, icon16 } from '/js/fields.js';
import { spraySource } from '/js/tools/symbols.js';

const ICON = '<path d="M12 3.5l2.4 5 5.4.7-4 3.7 1 5.4L12 15.6l-4.8 2.7 1-5.4-4-3.7 5.4-.7z"/>';
const ID = /^[\w-]{1,64}$/;
const isMatrix = (m) => Array.isArray(m) && m.length === 6 && m.every(Number.isFinite);

// ---------- the data ----------

// ext.symbol: { id } on an instance's look, { m } on its members.
function cleanRef(v) {
  if (!v || typeof v !== 'object') return undefined;
  const out = {};
  if (typeof v.id === 'string' && ID.test(v.id)) out.id = v.id;
  if (isMatrix(v.m)) out.m = v.m.slice();
  return Object.keys(out).length ? out : undefined;
}

// Art through the document's cleaner, with the looks of its groups.
const strip = ({ ext, ...o }) => {
  const rest = ext && { ...ext };
  if (rest) delete rest.symbol;
  return rest && Object.keys(rest).length ? { ...o, ext: rest } : o;
};
function cleanArt(art, looks) {
  const objects = (Array.isArray(art) ? art : []).slice(0, 20000).filter((o) => o && typeof o === 'object');
  if (!objects.length) return null;
  const doc = parseDocument(JSON.stringify({ format: FORMAT, version: VERSION, artboards: [{ width: 1, height: 1 }], layers: [{ objects }], looks: looks && typeof looks === 'object' ? looks : {} }));
  const out = doc.layers[0].objects.map(strip).filter((o) => o.nodes.length || o.text || o.image);
  if (!out.length) return null;
  const kept = {};
  for (const o of out) for (const g of o.groups || []) if (groupLooks.has(g)) kept[g] = groupLooks.get(g);
  return { art: out, looks: kept };
}
function cleanSymbols(v) {
  if (!Array.isArray(v)) return undefined;
  const out = [], ids = new Set();
  for (const s of v.slice(0, 1000)) {
    if (!s || typeof s.id !== 'string' || !ID.test(s.id) || ids.has(s.id)) continue;
    const c = cleanArt(s.art, s.looks);
    if (!c) continue;
    ids.add(s.id);
    out.push({ id: s.id, name: String(s.name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() || 'Symbol', ...c });
  }
  return out.length ? out : undefined;
}

const listOf = () => ed.doc.ext?.symbols || [];
const symbolOf = (id) => listOf().find((s) => s.id === id) || null;
function setList(list) {
  const ext = { ...ed.doc.ext, symbols: list.length ? list : undefined };
  if (!list.length) delete ext.symbols;
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}

// ---------- instances ----------

const linkOf = (g) => groupLooks.get(g)?.ext?.symbol?.id || null;
const membersOf = (g) => [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(g));

// Every instance in the document: [{ g, id, m }], outermost first.
function instances() {
  const seen = new Map();
  for (const [o] of eachObject(ed.doc)) {
    for (const g of o.groups || []) {
      const id = linkOf(g);
      if (!id) continue;
      if (!seen.has(g)) seen.set(g, { g, id, m: null });
      const it = seen.get(g);
      if (!it.m && isMatrix(o.ext?.symbol?.m)) it.m = o.ext.symbol.m;
    }
  }
  return [...seen.values()];
}
// The instances the selection touches (the outermost one per object).
function selectedInstances() {
  const out = new Map(), all = new Map(instances().map((it) => [it.g, it]));
  for (const [o] of eachObject(ed.doc)) {
    if (!ed.selection.has(o.id)) continue;
    const g = o.groups?.find((k) => all.has(k));
    if (g) out.set(g, all.get(g));
  }
  return [...out.values()];
}
// An instance's matrix: its members', else one that puts the art's middle where its middle is.
function matrixOf(it) {
  if (it.m) return it.m;
  const b = unionBounds(membersOf(it.g).map(([o]) => bounds(o)).filter(Boolean));
  return b ? [1, 0, 0, 1, b.x + b.w / 2, b.y + b.h / 2] : [1, 0, 0, 1, 0, 0];
}

// New members for an instance of s under matrix m, inside groups outer.
function instanceObjects(s, m, outer = []) {
  for (const [g, look] of Object.entries(s.looks || {})) if (!groupLooks.has(g)) groupLooks.set(g, look);
  const g = uid();
  groupLooks.set(g, { name: s.name, ext: { symbol: { id: s.id } } });
  const copies = cloneObjects(s.art.map((o) => structuredClone(o)));
  for (const c of copies) {
    transformNow(c, applyMatrix(m));
    c.ext = { ...c.ext, symbol: { m: m.slice() } };
    c.groups = [...outer, g, ...(c.groups || [])];
  }
  return copies;
}

// Puts instance it back together from symbol s, where it is. Returns the new members.
function rebuild(it, s, m = matrixOf(it)) {
  const members = membersOf(it.g);
  if (!members.length) return [];
  const [first, layer] = members[0];
  const outer = first.groups.slice(0, first.groups.indexOf(it.g));
  const at = layer.objects.indexOf(first), gone = new Set(members.map(([o]) => o));
  const wasSelected = members.some(([o]) => ed.selection.has(o.id));
  const fresh = instanceObjects(s, m, outer);
  for (const l of ed.doc.layers) l.objects = l.objects.filter((o) => !gone.has(o));
  layer.objects.splice(Math.min(at, layer.objects.length), 0, ...fresh);
  if (wasSelected) for (const o of fresh) ed.selection.add(o.id);
  return fresh;
}

// Art from objects: their copies with the groups they don't fill dropped,
// put into symbol space by inverse (a matrix), with the looks they use.
function artFrom(pairs, inverse, drop = () => false) {
  const ids = new Set(pairs.map(([o]) => o.id));
  const partial = new Set();
  for (const [o] of eachObject(ed.doc)) if (!ids.has(o.id)) for (const g of o.groups || []) partial.add(g);
  const art = pairs.map(([o]) => {
    const c = strip(structuredClone(o));
    const groups = (o.groups || []).filter((g) => !partial.has(g) && !drop(g));
    if (groups.length) c.groups = groups; else delete c.groups;
    transformNow(c, applyMatrix(inverse));
    return c;
  });
  const looks = {};
  for (const o of art) for (const g of o.groups || []) if (groupLooks.has(g)) looks[g] = groupLooks.get(g);
  return { art, looks, partial };
}

// ---------- commands ----------

let picked = null;    // the symbol last clicked
let editing = null;   // { id, g, m, ids }: the instance Edit Symbol isolated
const target = () => symbolOf(picked) || symbolOf(selectedInstances()[0]?.id) || null;
const selectedPairs = () => [...eachObject(ed.doc)].filter(([o]) => ed.selection.has(o.id));

function nextName(base = 'New Symbol') {
  const names = new Set(listOf().map((s) => s.name));
  if (!names.has(base)) return base;
  let n = 1;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

async function newSymbol() {
  const pairs = selectedPairs();
  if (!pairs.length) { flash('Select the artwork to make a symbol from.'); return; }
  const v = await ask('Symbol Options', [{ key: 'name', label: 'Name', value: nextName(), text: true }]);
  if (!v) return;
  const b = unionBounds(pairs.map(([o]) => bounds(o)).filter(Boolean));
  const cx = b ? b.x + b.w / 2 : 0, cy = b ? b.y + b.h / 2 : 0;
  const { art, looks, partial } = artFrom(pairs, [1, 0, 0, 1, -cx, -cy]);
  const c = cleanArt(art, looks);
  if (!c) { flash('There is nothing in the selection a symbol can keep.'); return; }
  const s = { id: uid().slice(0, 13), name: String(v.name).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() || nextName(), ...c };
  checkpoint();
  setList([...listOf(), s]);
  // The selection becomes an instance, where its topmost object was.
  const [top, layer] = pairs[pairs.length - 1];
  const outers = pairs.map(([o]) => (o.groups || []).filter((g) => partial.has(g)));
  const outer = outers[0].filter((g, i) => outers.every((x) => x[i] === g));
  const fresh = instanceObjects(s, [1, 0, 0, 1, cx, cy], outer);
  const gone = new Set(pairs.map(([o]) => o));
  const at = layer.objects.indexOf(top) + 1;
  layer.objects.splice(at, 0, ...fresh);
  for (const l of ed.doc.layers) l.objects = l.objects.filter((o) => !gone.has(o));
  picked = s.id;
  select(fresh.map((o) => o.id));
  changed();
}

function place(s = target()) {
  if (!s) { flash('Pick a symbol to place.'); return; }
  const layer = drawingLayer();
  if (!layer) return;
  const c = viewCenter();
  checkpoint();
  const fresh = instanceObjects(s, [1, 0, 0, 1, c.x, c.y]);
  insertObjects(layer, fresh);
  select(fresh.map((o) => o.id));
  changed();
}

function replace(s = symbolOf(picked)) {
  const list = selectedInstances();
  if (!s) { flash('Pick the symbol to replace with in the Symbols panel.'); return; }
  if (!list.length) { flash('Select the symbol instances to replace.'); return; }
  checkpoint();
  for (const it of list) rebuild(it, s);
  changed();
}

// Instances become plain groups.
function unlink(list) {
  for (const it of list) {
    const look = { ...groupLooks.get(it.g) };
    const ext = { ...look.ext };
    delete ext.symbol;
    const to = uid();
    groupLooks.set(to, { ...look, ext: Object.keys(ext).length ? ext : undefined });
    for (const [o] of membersOf(it.g)) {
      o.groups = o.groups.map((k) => (k === it.g ? to : k));
      if (o.ext?.symbol) { const e = { ...o.ext }; delete e.symbol; if (Object.keys(e).length) o.ext = e; else delete o.ext; }
    }
  }
}
function breakLink() {
  const list = selectedInstances();
  if (!list.length) { flash('Select the symbol instances to break the link to.'); return; }
  checkpoint();
  unlink(list);
  changed();
}

// The symbol takes new art, and every instance (but skip) is rebuilt.
function redefineWith(s, c, skip = null) {
  const next = { ...s, ...c };
  setList(listOf().map((x) => (x.id === s.id ? next : x)));
  for (const it of instances()) if (it.id === s.id && it.g !== skip) rebuild(it, next);
  return next;
}

function redefine() {
  const s = symbolOf(picked);
  const pairs = selectedPairs();
  if (!s) { flash('Pick the symbol to redefine in the Symbols panel.'); return; }
  if (!pairs.length) { flash('Select the artwork to redefine the symbol with.'); return; }
  const b = unionBounds(pairs.map(([o]) => bounds(o)).filter(Boolean));
  const own = (g) => !!linkOf(g);
  const { art, looks } = artFrom(pairs, [1, 0, 0, 1, -(b.x + b.w / 2), -(b.y + b.h / 2)], own);
  const c = cleanArt(art, looks);
  if (!c) return;
  checkpoint();
  redefineWith(s, c);
  changed();
}

function editSymbol() {
  let it = selectedInstances()[0];
  if (!it) {
    const s = symbolOf(picked);
    if (!s) { flash('Select a symbol instance, or pick a symbol, to edit.'); return; }
    place(s);
    it = selectedInstances()[0];
    if (!it) return;
  }
  isolate(it.g);   // the change listener takes it from there
}

// While an instance is isolated, it is being edited.
function follow() {
  const g = ed.isolate;
  if (editing) {
    if (g === editing.g) return;
    // Restyled while isolated: the same members under a new id.
    if (g && membersOf(g).some(([o]) => editing.ids.has(o.id))) { editing.g = g; return; }
    const done = editing;
    editing = null;
    setTimeout(() => finish(done));
    return;
  }
  const id = g && linkOf(g);
  if (!id || !symbolOf(id)) return;
  const it = instances().find((x) => x.g === g);
  editing = { id, g, m: matrixOf(it), ids: new Set(membersOf(g).map(([o]) => o.id)) };
  render();
}

function finish(e = editing) {
  if (!e) return;
  if (e === editing) { editing = null; if (ed.isolate === e.g) { ed.isolate = null; changed(); } }
  const s = symbolOf(e.id), pairs = membersOf(e.g), inverse = invert(e.m);
  render();
  if (!s || !pairs.length || !inverse) return;
  const first = pairs[0][0].groups, outer = new Set(first.slice(0, first.indexOf(e.g) + 1));
  const { art, looks } = artFrom(pairs, inverse, (k) => outer.has(k));
  const c = cleanArt(art, looks);
  if (!c) return;
  if (JSON.stringify(c.art) === JSON.stringify(s.art)) return;
  checkpoint();
  const next = redefineWith(s, c, e.g);
  rebuild({ g: e.g, id: s.id }, next, e.m);
  changed();
}

function selectAll() {
  const s = target();
  if (!s) { flash('Pick a symbol first.'); return; }
  const gs = new Set(instances().filter((it) => it.id === s.id).map((it) => it.g));
  select([...eachObject(ed.doc)].filter(([o]) => o.groups?.some((g) => gs.has(g))).map(([o]) => o.id));
  changed('selection');
}

function duplicate() {
  const s = target();
  if (!s) { flash('Pick a symbol to duplicate.'); return; }
  const copy = { ...s, id: uid().slice(0, 13), name: nextName(`${s.name} copy`.slice(0, 74)) };
  const list = listOf().slice();
  list.splice(list.indexOf(s) + 1, 0, copy);
  checkpoint();
  setList(list);
  picked = copy.id;
  changed('style');
}

async function remove() {
  const s = target();
  if (!s) { flash('Pick a symbol to delete.'); return; }
  const used = instances().filter((it) => it.id === s.id);
  if (used.length && !(await confirm(`"${s.name}" has ${used.length} instance${used.length > 1 ? 's' : ''}. Delete the symbol and keep ${used.length > 1 ? 'them' : 'it'} as plain groups?`))) return;
  checkpoint();
  unlink(used);
  setList(listOf().filter((x) => x.id !== s.id));
  picked = null;
  changed();
}

async function options(s = target()) {
  if (!s) { flash('Pick a symbol first.'); return; }
  const v = await ask('Symbol Options', [{ key: 'name', label: 'Name', value: s.name, text: true }]);
  if (!v) return;
  const name = String(v.name).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() || s.name;
  checkpoint();
  setList(listOf().map((x) => (x.id === s.id ? { ...x, name } : x)));
  // Instances are named after their symbol, as in Illustrator's Layers panel.
  for (const it of instances()) {
    if (it.id !== s.id) continue;
    const look = groupLooks.get(it.g), to = uid();
    groupLooks.set(to, { ...look, name });
    for (const [o] of membersOf(it.g)) o.groups = o.groups.map((k) => (k === it.g ? to : k));
  }
  changed();
}

// ---------- the panel ----------

const thumbs = new WeakMap();   // art -> markup
function thumb(s) {
  if (thumbs.has(s.art)) return thumbs.get(s.art);
  let html = '';
  try {
    for (const [g, look] of Object.entries(s.looks || {})) if (!groupLooks.has(g)) groupLooks.set(g, look);
    const b = unionBounds(s.art.map(bounds).filter(Boolean)) || { x: -1, y: -1, w: 2, h: 2 };
    const pad = Math.max(b.w, b.h) * 0.08 + 0.5;
    // Ids of their own, so gradients don't meet the canvas's of the same name.
    html = `<svg viewBox="${b.x - pad} ${b.y - pad} ${b.w + pad * 2} ${b.h + pad * 2}">${artMarkup(s.art.map((o) => ({ ...o, id: `sy-${uid()}` })))}</svg>`;
  } catch (err) { console.error('A symbol thumbnail failed:', err); }
  thumbs.set(s.art, html);
  return html;
}

const mounts = [];
const ic = (d) => icon16(d);
const BUTTONS = [
  ['place', 'Place Symbol Instance', ic('<path d="M8 2.5v8M4.5 7L8 10.5 11.5 7"/><path d="M3 13.5h10"/>'), () => place()],
  ['break', 'Break Link to Symbol', ic('<path d="M6.5 9.5l-2 2a2 2 0 0 1-2.8-2.8l2-2M9.5 6.5l2-2a2 2 0 0 1 2.8 2.8l-2 2"/><path d="M5 3v2M3 5h2M11 13v-2M13 11h-2"/>'), () => breakLink()],
  ['options', 'Symbol Options', ic('<path d="M3 4h10M3 8h10M3 12h10"/><circle cx="6" cy="4" r="1.3"/><circle cx="10" cy="8" r="1.3"/><circle cx="5" cy="12" r="1.3"/>'), () => options()],
  ['new', 'New Symbol', ic('<path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M8 7v4M6 9h4"/>'), () => newSymbol()],
  ['del', 'Delete Symbol', ic('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'), () => remove()],
];

function mount(root) {
  root.classList.add('symbols-panel');
  root.innerHTML = `<div class="sy-editing" data-k="editing" hidden><span data-k="editing-name"></span><button data-k="done">Done</button></div>
    <div class="sy-grid" data-k="grid"></div>
    <div class="sy-foot">${BUTTONS.slice(0, 3).map(([k, t, i]) => `<button class="ic" data-k="${k}" title="${t}">${i}</button>`).join('')}<span class="grow"></span>${BUTTONS.slice(3).map(([k, t, i]) => `<button class="ic" data-k="${k}" title="${t}">${i}</button>`).join('')}</div>`;
  const m = { root, html: '' };
  mounts.push(m);
  for (const [k, , , fn] of BUTTONS) part(root, k).addEventListener('click', fn);
  part(root, 'done').addEventListener('click', () => finish());
  const grid = part(root, 'grid');
  grid.addEventListener('click', (e) => {
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!id) return;
    picked = id;
    render();
  });
  grid.addEventListener('dblclick', (e) => {
    const s = symbolOf(e.target.closest('[data-id]')?.dataset.id);
    if (s) { picked = s.id; editSymbol(); }
  });
  draw(m);
}

function draw(m) {
  const on = target()?.id;
  const list = listOf();
  const html = list.length
    ? list.map((s) => `<div class="sy-item${s.id === on ? ' active' : ''}" data-id="${esc(s.id)}" title="${esc(s.name)}">${thumb(s)}</div>`).join('')
    : '<div class="sy-empty">No symbols</div>';
  if (html !== m.html) { part(m.root, 'grid').innerHTML = html; m.html = html; }
  const bar = part(m.root, 'editing'), s = editing && symbolOf(editing.id);
  bar.hidden = !s;
  if (s) part(m.root, 'editing-name').textContent = `Editing ${s.name}`;
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const menu = () => {
  const s = target(), inst = selectedInstances().length > 0, sel = ed.selection.size > 0;
  return [
    ['New Symbol…', sel ? newSymbol : null],
    ['Duplicate Symbol', s ? duplicate : null],
    ['Delete Symbol', s ? remove : null],
    ['Edit Symbol', s || inst ? editSymbol : null],
    null,
    ['Place Symbol Instance', s ? () => place() : null],
    ['Replace Symbol', picked && inst ? () => replace() : null],
    ['Break Link to Symbol', inst ? breakLink : null],
    ['Redefine Symbol', picked && sel ? redefine : null],
    null,
    ['Select All Instances', s ? selectAll : null],
    null,
    ['Symbol Options…', s ? () => options() : null],
  ];
};

export function activate(api) {
  api.css('symbols.css');
  api.doc.extend('symbols', cleanSymbols);
  api.doc.extend('symbol', cleanRef);
  // A member's matrix follows its transforms.
  api.render.transform('symbol', (v, m) => (v && isMatrix(v.m) ? { ...v, m: multiply(m, v.m) } : v));
  api.onDispose(spraySource(() => { const s = symbolOf(picked); return s ? (m, outer) => instanceObjects(s, m, outer) : null; }));
  api.panels.add({ id: 'symbols', name: 'Symbols', label: 'S&ymbols', icon: ICON, key: 'CmdOrCtrl+Shift+F11', group: 'swatches', mount, render, menu });
  api.commands.add('symbols.new', () => newSymbol(), { label: 'New Symbol…', dialog: true });
  api.commands.add('symbols.place', () => place(), { label: 'Place Symbol Instance' });
  api.commands.add('symbols.break-link', () => breakLink(), { label: 'Break Link to Symbol', offer: () => selectedInstances().length > 0 });
  api.commands.add('symbols.edit', () => editSymbol(), { label: 'Edit Symbol' });
  api.onChange((kinds) => { follow(); if (kinds.has('selection') || kinds.has('doc') || kinds.has('style')) render(); });
  api.onDispose(() => { mounts.length = 0; editing = null; });
}
