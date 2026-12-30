// Illustrator's Graphic Styles panel (Window > Graphic Styles, Shift+F5): a
// grid of named appearances. A style keeps the paint and stroke settings
// (STYLE_KEYS: fill, stroke, weight, caps, joins, dashes, the Stroke panel's
// extras), opacity, blending and the effects (obj.ext.effects, the effects
// extension's data, kept as it is even when that extension is off).
//
// The styles are the document's: doc.ext['graphic-styles'], a list of
// { id, name, style }, replaced, never changed in place, and cleaned through
// the document's own cleaner (style is cleaned as an object would be, so its
// effects go through the effects extension's cleaner when it is on). A
// gradient is kept with its stops and fitted to each object it goes on.
//
// Clicking a style puts it on the selection, one undo step: loose objects
// take all of it, through applyStyle() (type keeps its letters' runs right);
// a group selected whole has its members take the paint and the group itself
// the opacity, blending and effects, as Illustrator does. With nothing
// selected the paint becomes the one for new objects. [Default] is the app's
// default style, always first and not stored.

import { ed, changed, checkpoint, selectedObjects, selectedUnits, flash } from '/js/editor.js';
import { isArt, parseDocument, FORMAT, VERSION, uid, groupLooks, STYLE_KEYS, DEFAULT_STYLE, styleOf, newPath } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { artMarkup, isGradient } from '/js/markup.js';
import { gradientAcross } from '/js/tools/paint.js';
import { applyStyle } from '/js/type.js';
import { restyleGroup } from '/js/structure.js';
import { ask } from '/js/dialog.js';
import { esc, part, icon16 } from '/js/fields.js';

const KEY = 'graphic-styles';
const ICON = '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1" stroke-dasharray="2 1.5"/>';
const DEFAULT = { id: '', name: '[Default]', style: { ...structuredClone(DEFAULT_STYLE), opacity: 1 } };

// ---------- the data ----------

// A style's settings through the document's cleaner: an object with no nodes.
function cleanStyle(s) {
  if (!s || typeof s !== 'object') return null;
  const raw = { nodes: [], ...Object.fromEntries([...STYLE_KEYS, 'opacity', 'blend'].map((k) => [k, s[k]])), ...(s.effects && { ext: { effects: s.effects } }) };
  const o = parseDocument(JSON.stringify({ format: FORMAT, version: VERSION, artboards: [{ width: 1, height: 1 }], layers: [{ objects: [raw] }] })).layers[0].objects[0];
  const out = { ...styleOf(o), opacity: o.opacity ?? 1 };
  if (o.blend) out.blend = o.blend;
  if (Array.isArray(o.ext?.effects) && o.ext.effects.length) out.effects = o.ext.effects;
  for (const k of ['fill', 'stroke']) if (isGradient(out[k])) out[k] = { kind: out[k].kind, m: [1, 0, 0, 1, 0, 0], stops: out[k].stops };
  return out;
}
function cleanList(v) {
  if (!Array.isArray(v)) return undefined;
  const out = [], ids = new Set();
  for (const s of v.slice(0, 1000)) {
    if (!s || typeof s.id !== 'string' || !/^[\w-]{1,60}$/.test(s.id) || ids.has(s.id)) continue;
    const style = cleanStyle(s.style);
    if (!style) continue;
    ids.add(s.id);
    out.push({ id: s.id, name: String(s.name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() || 'Graphic Style', style });
  }
  return out.length ? out : undefined;
}

const listOf = () => ed.doc.ext?.[KEY] || [];
const allOf = () => [DEFAULT, ...listOf()];
function setList(list) {
  const ext = { ...ed.doc.ext, [KEY]: list.length ? list : undefined };
  if (!list.length) delete ext[KEY];
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}

// ---------- the selection ----------

// The selection's appearance, or null.
function currentLook() {
  const { groups, objs } = selectedUnits();
  const o = objs.find(isArt) || selectedObjects().find(isArt);
  if (!o) return null;
  const g = !objs.length && groups[0], look = g ? groupLooks.get(g) || {} : o;
  return cleanStyle({ ...styleOf(o), opacity: look.opacity ?? 1, blend: look.blend, effects: look.ext?.effects });
}

// A gradient fitted to obj.
const fit = (paint, obj) => (isGradient(paint) ? gradientAcross(obj, paint.kind, paint.stops) : paint);
const paintOf = (style, obj) => {
  const out = Object.fromEntries(STYLE_KEYS.filter((k) => style[k] !== undefined).map((k) => [k, structuredClone(style[k])]));
  out.fill = fit(out.fill, obj);
  out.stroke = fit(out.stroke, obj);
  return out;
};
const withEffects = (ext, effects) => {
  const next = { ...ext, effects: effects?.length ? structuredClone(effects) : undefined };
  if (!next.effects) delete next.effects;
  return Object.keys(next).length ? next : undefined;
};

function apply(s) {
  const { groups, objs } = selectedUnits();
  const style = s.style;
  if (!groups.length && !objs.some(isArt)) {
    for (const k of STYLE_KEYS) if (style[k] !== undefined && !isGradient(style[k])) ed.style[k] = structuredClone(style[k]);
    changed('style');
    return;
  }
  checkpoint();
  for (const o of objs) {
    if (!isArt(o)) continue;
    applyStyle(o, paintOf(style, o));
    o.opacity = style.opacity ?? 1;
    if (style.blend) o.blend = style.blend; else delete o.blend;
    const ext = withEffects(o.ext, style.effects);
    if (ext) o.ext = ext; else delete o.ext;
  }
  for (const g of groups) {
    for (const l of ed.doc.layers) for (const o of l.objects) if (o.groups?.includes(g) && isArt(o)) applyStyle(o, paintOf(style, o));
    const look = groupLooks.get(g) || {};
    restyleGroup(g, { opacity: style.opacity ?? 1, blend: style.blend || undefined, ext: withEffects(look.ext, style.effects) });
  }
  changed();
}

// ---------- the panel's commands ----------

let picked = null;   // the style last clicked, by id ('' is [Default])
const target = () => listOf().find((s) => s.id === picked) || null;

function nextName() {
  const names = new Set(listOf().map((s) => s.name));
  let n = 1;
  while (names.has(`Graphic Style ${n}`)) n++;
  return `Graphic Style ${n}`;
}

function newStyle() {
  const style = currentLook();
  if (!style) { flash('Select artwork to make a graphic style from.'); return null; }
  const s = { id: uid().slice(0, 13), name: nextName(), style };
  checkpoint();
  setList([...listOf(), s]);
  picked = s.id;
  changed('style');
  return s;
}

function duplicate() {
  const s = target();
  if (!s) { flash('Pick a graphic style to duplicate.'); return; }
  const copy = { ...s, id: uid().slice(0, 13), name: `${s.name} copy`.slice(0, 80) };
  const list = listOf().slice();
  list.splice(list.indexOf(s) + 1, 0, copy);
  checkpoint();
  setList(list);
  picked = copy.id;
  changed('style');
}

function remove() {
  const s = target();
  if (!s) { flash('Pick a graphic style to delete.'); return; }
  checkpoint();
  setList(listOf().filter((x) => x !== s));
  picked = null;
  changed('style');
}

async function options(s = target()) {
  if (!s) { flash('Pick a graphic style first.'); return; }
  const v = await ask('Graphic Style Options', [{ key: 'name', label: 'Style Name', value: s.name, text: true }]);
  if (!v) return;
  const name = String(v.name).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() || s.name;
  checkpoint();
  setList(listOf().map((x) => (x.id === s.id ? { ...x, name } : x)));
  changed('style');
}

// ---------- the panel ----------

// A small square with the style on it, drawn as every export draws.
const thumbs = new WeakMap();   // style object -> markup
function thumb(s) {
  if (thumbs.has(s.style)) return thumbs.get(s.style);
  let html = '';
  try {
    const o = newPath(rectNodes(7, 7, 26, 26), true, { ...DEFAULT_STYLE, ...s.style });
    Object.assign(o, paintOf(s.style, o), { opacity: s.style.opacity ?? 1 });
    if (s.style.blend) o.blend = s.style.blend;
    if (s.style.effects?.length) o.ext = { effects: s.style.effects };
    html = `<svg viewBox="0 0 40 40">${artMarkup([o])}</svg>`;
  } catch (err) { console.error('A graphic style thumbnail failed:', err); }
  thumbs.set(s.style, html);
  return html;
}

const mounts = [];
const TRASH = icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>');
const NEW = icon16('<path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M8 7v4M6 9h4"/>');

function mount(root) {
  root.classList.add('graphic-styles-panel');
  root.innerHTML = `<div class="gs-grid" data-k="grid"></div>
    <div class="gs-foot"><span class="grow"></span><button class="ic" data-k="new" title="New Graphic Style">${NEW}</button><button class="ic" data-k="del" title="Delete Graphic Style">${TRASH}</button></div>`;
  const m = { root, html: '' };
  mounts.push(m);
  const grid = part(root, 'grid');
  grid.addEventListener('click', (e) => {
    const el = e.target.closest('[data-id]');
    if (!el) return;
    const s = allOf().find((x) => x.id === el.dataset.id);
    if (!s) return;
    picked = s.id;
    apply(s);
    render();
  });
  grid.addEventListener('dblclick', (e) => {
    const s = listOf().find((x) => x.id === e.target.closest('[data-id]')?.dataset.id);
    if (s) options(s);
  });
  part(root, 'new').addEventListener('click', () => newStyle());
  part(root, 'del').addEventListener('click', () => remove());
  draw(m);
}

function draw(m) {
  const html = allOf().map((s) => `<div class="gs-item${s.id === picked ? ' active' : ''}" data-id="${esc(s.id)}" title="${esc(s.name)}">${thumb(s)}</div>`).join('');
  if (html !== m.html) { part(m.root, 'grid').innerHTML = html; m.html = html; }
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const menu = () => [
  ['New Graphic Style…', () => { const s = newStyle(); if (s) options(s); }],
  ['Duplicate Graphic Style', target() ? duplicate : null],
  ['Delete Graphic Style', target() ? remove : null],
  null,
  ['Graphic Style Options…', target() ? () => options() : null],
];

export function activate(api) {
  api.css('graphic-styles.css');
  api.doc.extend(KEY, cleanList);
  api.panels.add({ id: 'graphic-styles', name: 'Graphic Styles', label: '&Graphic Styles', icon: ICON, key: 'Shift+F5', group: 'transparency', mount, render, menu });
  api.commands.add('graphic-styles.new', () => newStyle(), { label: 'New Graphic Style' });
  api.onDispose(() => { mounts.length = 0; });
}
