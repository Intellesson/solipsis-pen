// The Layers panel (in the dock, Window > Layers, F7): the layers,
// top first, with the objects and groups in each. Click a name to select,
// double-click to rename, the eye and lock to show or lock,
// drag to reorder.
//
// layerSplit.by, when an extension gives one (Artboard Layers), says how the
// layers are divided: null, or { sections: [{ id, title, active, parts: [{ layer,
// objects, whole }] }], pick(id), show(id), add(), remove(), own(layer,
// id) }. A part is what one section has of a layer (whole: all of it); own() makes
// it a layer of its own where it isn't, for what must touch that section alone.
//
// A row: eye, lock, the layer's colour, what is in it (layer-thumbs.js), the name,
// and a mark that is there while something in it is selected; clicking the mark
// selects all of it. Rows are dragged to put them in another order (layer-order.js).

import { confirm, ask } from './dialog.js';
import { ed, changed, checkpoint, select } from './editor.js';
import { groupLooks, isArt, newLayer, layerColor, keepLayerColors, freshColor, findObject, isEditable, eachObject, groupTree } from './doc.js';
import { finishPath } from './tools/pen.js';
import { $, esc } from './fields.js';
import { showThumbs, freshThumbs } from './layer-thumbs.js';
import { layerBeside, moveObjects } from './layer-order.js';

export const collapsed = new Set();   // layer ids folded in the panel (view state, not saved)
export const opened = new Set();      // group ids unfolded in the panel
export const layerSplit = { by: null };
const sectionsOpen = new Map();       // section id -> open or not, once folded by hand; else the active one is open
const MAX_ROWS = 400;          // per layer; past it the panel says how many more there are
let layersHtml = '';
let renaming = false;

const EYE = '<svg viewBox="0 0 16 16"><path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8z"/><circle cx="8" cy="8" r="2"/></svg>';
const SHUT = '<svg viewBox="0 0 16 16"><path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8zM3 13L13 3"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16"><rect class="body" x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
const OPEN = '<svg viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V4.5a2.5 2.5 0 0 1 4.8-1"/></svg>';
const STEP = 16;                // px further in for each level
let held = null;                // the row being dragged: { row, x, y, on, ... }
let pictured = new Map();       // thumbnail key -> what it is of, as last listed

// Every object in a group entry of groupTree().
const members = (entry) => entry.items.flatMap((it) => (it.group ? members(it) : [it]));
const groupMembers = (id) => [...eachObject(ed.doc)].map(([o]) => o).filter((o) => o.groups?.includes(id));

// One row of the panel: what (its class and data), its place in the tree, and what is in it.
// color: the layer's; objs: everything it stands for; pic: its picture's key, or none.
function rowHtml({ kind, attrs, depth, color = '', visible, locked, open = null, name, pic = '', objs = [], more = '' }) {
  let mark = '';
  if (ed.selection.size && objs.length) {
    let n = 0;
    for (const o of objs) if (ed.selection.has(o.id)) n++;
    mark = n === objs.length ? ' all' : n ? ' some' : '';
  }
  if (pic) pictured.set(pic, objs);
  return `<li class="row ${kind}" ${attrs}${color && ` style="--layer:${color}"`}>`
    + `<button class="ic${visible ? '' : ' off'}" data-act="eye" title="${visible ? 'Hide' : 'Show'}">${visible ? EYE : SHUT}</button>`
    + `<button class="ic${locked ? '' : ' off'}" data-act="lock" title="${locked ? 'Unlock' : 'Lock'}">${locked ? LOCK : OPEN}</button>`
    + `<span class="bar"></span><span class="indent" style="width:${depth * STEP}px"></span>`
    + (open === null ? '<span class="twisty-gap"></span>' : `<button class="twisty${open ? ' open' : ''}" data-act="fold"></button>`)
    + (pic ? `<span class="thumb" data-act="pick" data-thumb="${pic}"></span>` : '')
    + `<span class="name${more}" data-act="pick">${esc(name)}</span>`
    + (kind.startsWith('section') ? '' : `<button class="mark${mark}" data-act="mark" title="Select everything in it"></button>`) + '</li>';
}

function objectRows(layer, objects, section, inset, color) {
  const of = `data-layer="${layer.id}"${section && ` data-section="${section}"`}`;
  let html = '', rows = 0, hidden = 0;
  const draw = (items, depth) => {
    for (const it of [...items].reverse()) {
      if (++rows > MAX_ROWS) {
        hidden++;
        continue;
      }
      if (!it.group) {
        html += rowHtml({ kind: `obj${ed.selection.has(it.id) ? ' selected' : ''}`, attrs: `${of} data-id="${it.id}"`, depth, color, visible: it.visible, locked: it.locked,
          name: it.image && it.trace ? 'Image Tracing' : it.name || 'Path', more: isArt(it) ? '' : ' clip', pic: it.id, objs: [it] });
        continue;
      }
      const all = members(it), unfolded = opened.has(it.group);
      html += rowHtml({ kind: `obj group${all.every((o) => ed.selection.has(o.id)) ? ' selected' : ''}`, attrs: `${of} data-group="${it.group}" data-depth="${depth - inset}"`, depth, color,
        visible: all.some((o) => o.visible), locked: all.every((o) => o.locked), open: unfolded,
        name: groupLooks.get(it.group)?.name || (it.items.some((o) => o.clip) ? '<Clip Group>' : '<Group>'), pic: it.group, objs: all });
      if (unfolded) draw(it.items, depth + 1);
    }
  };
  draw(groupTree(objects), inset);
  return hidden ? `${html}<li class="row more">${hidden} more not listed</li>` : html;
}

// What a section has of a layer counts as hidden or locked when the layer is, or all of it is.
const partShown = ({ layer, objects }) => layer.visible && (!objects.length || objects.some((o) => o.visible));
const partLocked = ({ layer, objects }) => layer.locked || (objects.length > 0 && objects.every((o) => o.locked));
// Shows, hides, locks or unlocks a part, leaving the rest of its layer as it looks.
function setPart({ layer, objects, whole }, key, value) {
  const free = key === 'visible';   // the value that lets artwork be seen or edited
  if (whole) layer[key] = value;
  else if (value === free && layer[key] !== free) {
    layer[key] = free;
    const mine = new Set(objects);
    for (const o of layer.objects) if (!mine.has(o)) o[key] = !free;
  }
  if (!whole || (value === free && !objects.some((o) => o[key] === free))) for (const o of objects) o[key] = value;
}
const sectionOpen = (s) => sectionsOpen.get(s.id) ?? s.active;
const partKey = (section, layer) => (section ? `${section}/${layer.id}` : layer.id);

function layerRow(layer, objects, { section = '', active, visible, locked }) {
  const open = !collapsed.has(partKey(section, layer)), color = layerColor(ed.doc, layer), depth = section ? 1 : 0;
  return rowHtml({ kind: `layer${active ? ' active' : ''}${section ? ' part' : ''}`, attrs: `data-layer="${layer.id}"${section && ` data-section="${section}"`}`, depth, color, visible, locked, open,
    name: layer.name, pic: partKey(section, layer), objs: objects }) + (open ? objectRows(layer, objects, section, depth + 1, color) : '');
}
function sectionRows(s) {
  const open = sectionOpen(s);
  return rowHtml({ kind: `section${s.active ? ' active' : ''}`, attrs: `data-section="${s.id}"`, depth: 0, visible: !s.parts.length || s.parts.some(partShown), locked: s.parts.length > 0 && s.parts.every(partLocked), open, name: s.title })
    + (open ? [...s.parts].reverse().map((p) => layerRow(p.layer, p.objects, { section: s.id, active: s.active && p.layer.id === ed.doc.activeLayer, visible: partShown(p), locked: partLocked(p) })).join('') : '');
}

export function renderLayers(force = false) {
  if (force) layersHtml = '';
  if (renaming || held?.on) return;
  let html = '';
  pictured = new Map();
  const split = layerSplit.by?.();
  if (split) html = split.sections.map(sectionRows).join('');
  else for (const layer of [...ed.doc.layers].reverse()) html += layerRow(layer, layer.objects, { active: layer.id === ed.doc.activeLayer, visible: layer.visible, locked: layer.locked });
  if (html === layersHtml) { freshThumbs(pictured); return; }
  layersHtml = html;
  $('layers').innerHTML = html;
  showThumbs($('layers'), pictured);
  freshThumbs(pictured);
}

function layerById(id) {
  return ed.doc.layers.find((l) => l.id === id);
}

// put(name): in place of naming the target itself.
function startRename(span, target, put = null) {
  renaming = true;
  layersHtml = '';
  const input = document.createElement('input');
  input.type = 'text';
  input.value = target.name;
  input.className = 'rename';
  span.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    renaming = false;
    const name = input.value.trim();
    if (commit && name && name !== target.name) {
      if (put) put(name);
      else { checkpoint(); target.name = name; }
    }
    changed('selection');
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// Hidden or locked things leave the selection.
function dropUneditable() {
  for (const id of [...ed.selection]) {
    const f = findObject(ed.doc, id);
    if (f && !isEditable(f.obj, f.layer)) { ed.selection.delete(id); ed.anchors.delete(id); }
  }
  changed();
}

function clickSection(split, s, act) {
  if (act === 'fold') {
    sectionsOpen.set(s.id, !sectionOpen(s));
    renderLayers();
  } else if (act === 'pick') {
    sectionsOpen.delete(s.id);
    split.pick(s.id);
    changed('selection');
  } else if (s.parts.length) {
    if (ed.tool === 'pen') finishPath();
    checkpoint();
    const [key, value] = act === 'eye' ? ['visible', !s.parts.some(partShown)] : ['locked', !s.parts.every(partLocked)];
    for (const p of s.parts) setPart(p, key, value);
    dropUneditable();
  }
}

// ---------- dragging ----------

// Groups whose members keep the places they have: the first of a repeat or an envelope is its guide.
const fixed = (g) => { const l = groupLooks.get(g); return !!l && !!(l.repeat || l.envelope || l.blendSteps || l.graph || l.ext?.symbol); };
const EDGE = 26;

// What a row stands for: { layer, section, objs, path (the groups it is in), group }; objs null for a layer.
function rowOf(row) {
  const layer = layerById(row.dataset.layer);
  if (!layer) return null;
  const at = { row, layer, section: row.dataset.section || '', objs: null, path: [], group: row.dataset.group || null };
  if (row.dataset.id) {
    const o = layer.objects.find((x) => x.id === row.dataset.id);
    return o ? { ...at, objs: [o], path: o.groups || [] } : null;
  }
  if (!at.group) return at;
  const objs = layer.objects.filter((o) => o.groups?.includes(at.group));
  return objs.length ? { ...at, objs, path: objs[0].groups.slice(0, objs[0].groups.indexOf(at.group)) } : null;
}

// Where what is held would go with the pointer at y: { at, how: 'above' | 'below' | 'into', line (the
// row and edge to draw it on), path }, or null.
function dropAt(list, y) {
  const rows = [...list.querySelectorAll('.row[data-layer]')], src = held.what;
  const row = rows.find((r) => { const b = r.getBoundingClientRect(); return y >= b.top && y < b.bottom; }) || (rows.length && y >= rows.at(-1).getBoundingClientRect().bottom ? rows.at(-1) : null);
  const at = row && rowOf(row);
  if (!at || at.section !== src.section) return null;
  const b = row.getBoundingClientRect(), part = (y - b.top) / b.height;
  if (!src.objs) {
    // Layers go between layers: past the rows of the one under the pointer, unless on its upper half.
    if (at.layer === src.layer) return null;
    const block = rows.filter((r) => r.dataset.layer === at.layer.id && (r.dataset.section || '') === at.section), above = row === block[0] && part < 0.5;
    return { at, how: above ? 'above' : 'below', line: above ? [block[0], 'top'] : [block.at(-1), 'bottom'] };
  }
  if (at.layer.locked) return null;
  let d;
  if (!at.objs) d = { at, how: 'into', path: [], line: [row, 'in'] };
  else {
    if (at.objs.some((o) => src.objs.includes(o))) return null;
    const open = at.group && opened.has(at.group), into = at.group && (open ? part >= 0.4 : part > 0.3 && part < 0.7);
    d = into ? { at, how: 'into', path: [...at.path, at.group], line: [row, 'in'] } : { at, how: part < 0.5 ? 'above' : 'below', path: at.path, line: [row, part < 0.5 ? 'top' : 'bottom'] };
  }
  if (d.path.some(fixed)) return null;
  // A clipping path or a mask is that of its group.
  if (src.objs.length === 1 && !src.group && (src.objs[0].clip || src.objs[0].mask) && d.path.join() !== src.path.join()) return null;
  return d;
}

function drop({ at, how, path }) {
  const src = held.what, split = src.section ? layerSplit.by?.() : null;
  if (!ed.doc.layers.includes(src.layer) || !ed.doc.layers.includes(at.layer) || (src.objs && !src.objs.every((o) => src.layer.objects.includes(o)))) return;
  if (ed.tool === 'pen') finishPath();
  const move = src.objs && { from: src.layer, to: at.layer, objs: src.objs, inner: src.path.length, path, next: at.objs, above: how !== 'below' };
  if (!(move ? moveObjects({ ...move, dry: true }) : layerBeside(ed.doc.layers, src.layer, at.layer, how === 'above'))) return;
  checkpoint();
  if (!src.objs) {
    keepLayerColors(ed.doc);
    const layer = split ? split.own(src.layer, src.section) : src.layer;
    ed.doc.layers = layerBeside(ed.doc.layers, layer, at.layer, how === 'above') || ed.doc.layers;
    ed.doc.activeLayer = layer.id;
  } else {
    moveObjects(move);
    ed.doc.activeLayer = at.layer.id;
  }
  split?.pick(src.section);
  changed();
}

function bindDrag(list) {
  const line = document.createElement('div');
  line.id = 'layer-drop';
  let to = null, timer = 0;
  const show = (y) => {
    to = dropAt(list, y);
    line.hidden = !to;
    list.classList.toggle('no-drop', !to);
    if (!to) return;
    const [row, edge] = to.line, b = row.getBoundingClientRect(), a = list.getBoundingClientRect(), in_ = edge === 'in';
    const left = in_ ? 0 : row.querySelector('.indent').getBoundingClientRect().right - a.left;
    line.className = in_ ? 'into' : '';
    Object.assign(line.style, { left: `${left}px`, width: `${b.width - left}px`, top: `${(edge === 'bottom' ? b.bottom - 1 : b.top - (in_ ? 0 : 1)) - a.top + list.scrollTop}px`, height: in_ ? `${b.height}px` : '' });
  };
  const end = (go) => {
    clearInterval(timer);
    const was = held;
    if (was?.on) {
      line.remove();
      list.classList.remove('dragging', 'no-drop');
      was.row.classList.remove('held');
      if (go && to) drop(to);
      // The click that follows isn't one.
      list.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => list.removeEventListener('click', stop, { capture: true }), 0);
    }
    held = to = null;
    if (was?.on) renderLayers(true);
  };
  const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
  list.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.row[data-layer]');
    if (e.button || renaming || !row || e.target.closest('button, input')) return;
    held = { row, x: e.clientX, y: e.clientY, at: e.clientY, id: e.pointerId, on: false };
  });
  list.addEventListener('pointermove', (e) => {
    if (!held || held.id !== e.pointerId) return;
    if (!(e.buttons & 1)) { end(false); return; }
    held.at = e.clientY;
    if (!held.on) {
      if (Math.hypot(e.clientX - held.x, e.clientY - held.y) < 4) return;
      const what = rowOf(held.row);
      if (!what || !held.row.isConnected || what.layer.locked || what.path.some(fixed) || what.objs?.every((o) => o.locked)) { held = null; return; }
      Object.assign(held, { what, on: true });
      try { list.setPointerCapture(e.pointerId); } catch { /* let go already */ }
      list.classList.add('dragging');
      held.row.classList.add('held');
      list.append(line);
      timer = setInterval(() => {
        const a = list.getBoundingClientRect(), by = held.at < a.top + EDGE ? -9 : held.at > a.bottom - EDGE ? 9 : 0;
        if (by) { list.scrollTop += by; show(held.at); }
      }, 30);
    }
    show(e.clientY);
  });
  list.addEventListener('pointerup', () => end(true));
  list.addEventListener('pointercancel', () => end(false));
  window.addEventListener('keydown', (e) => { if (held?.on && e.key === 'Escape') { stop(e); end(false); } }, true);
}

export function bindLayers() {
  const list = $('layers');
  bindDrag(list);
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const row = e.target.closest('.row');
    if (!btn || !row) return;
    const split = row.dataset.section ? layerSplit.by?.() : null, section = split?.sections.find((s) => s.id === row.dataset.section);
    if (section && !row.dataset.layer) return clickSection(split, section, btn.dataset.act);
    const layer = layerById(row.dataset.layer);
    if (!layer) return;
    const obj = row.dataset.id ? findObject(ed.doc, row.dataset.id)?.obj : null;
    const inGroup = row.dataset.group ? groupMembers(row.dataset.group) : null;
    const targets = inGroup || [obj || layer];
    const act = btn.dataset.act;
    if (act === 'eye' || act === 'lock') {
      if (ed.tool === 'pen') finishPath();
      checkpoint();
      const key = act === 'eye' ? 'visible' : 'locked';
      const on = act === 'eye' ? !targets.some((t) => t.visible) : !targets.every((t) => t.locked);
      const part = !obj && !inGroup && section?.parts.find((p) => p.layer === layer);
      if (part) setPart(part, key, act === 'eye' ? !partShown(part) : !partLocked(part));
      else for (const t of targets) t[key] = on;
      dropUneditable();
    } else if (act === 'fold') {
      const [set, id] = inGroup ? [opened, row.dataset.group] : [collapsed, partKey(row.dataset.section, layer)];
      if (set.has(id)) set.delete(id);
      else set.add(id);
      renderLayers();
    } else if (act === 'mark') {
      const all = obj ? [obj] : inGroup || section?.parts.find((p) => p.layer === layer)?.objects || layer.objects;
      split?.pick(section.id);
      ed.doc.activeLayer = layer.id;
      select(all.filter((o) => isEditable(o, layer)).map((o) => o.id), e.shiftKey);
      changed('selection');
    } else if (act === 'pick') {
      split?.pick(section.id);
      ed.doc.activeLayer = layer.id;
      if (inGroup) {
        select(inGroup.filter((o) => isEditable(o, layer)).map((o) => o.id), e.shiftKey);
      } else if (obj && isEditable(obj, layer)) {
        if (e.shiftKey && ed.selection.has(obj.id)) {
          ed.selection.delete(obj.id);
          changed('selection');
        } else select([obj.id], e.shiftKey);
      }
      changed('selection');
    }
  });
  list.addEventListener('dblclick', (e) => {
    const span = e.target.closest('.name');
    const row = e.target.closest('.row');
    if (!span || !row || row.dataset.group) return;
    const split = row.dataset.section ? layerSplit.by?.() : null;
    if (!row.dataset.layer) { split?.show(row.dataset.section); return; }
    const target = row.dataset.id ? findObject(ed.doc, row.dataset.id)?.obj : layerById(row.dataset.layer);
    if (target) startRename(span, target, split && !row.dataset.id ? (name) => { checkpoint(); split.own(target, row.dataset.section).name = name; } : null);
  });

  $('layer-add').addEventListener('click', addLayer);
  $('layer-delete').addEventListener('click', deleteLayer);
}

// New Layer: above the active one.
export function addLayer() {
  const split = layerSplit.by?.();
  if (split) return split.add();
  checkpoint();
  keepLayerColors(ed.doc);
  const layer = { ...newLayer(`Layer ${ed.doc.layers.length + 1}`), color: freshColor(ed.doc) };
  const at = ed.doc.layers.findIndex((l) => l.id === ed.doc.activeLayer);
  ed.doc.layers.splice(at + 1, 0, layer);
  ed.doc.activeLayer = layer.id;
  changed();
}

// Delete Layer: the active one, asking first if anything is on it.
export async function deleteLayer() {
  if (await layerSplit.by?.()?.remove()) return;
  if (ed.doc.layers.length < 2) return;
  const at = ed.doc.layers.findIndex((l) => l.id === ed.doc.activeLayer);
  const layer = ed.doc.layers[at];
  if (layer.objects.length && !(await confirm(`Delete "${layer.name}" and everything on it?`, { ok: 'Delete' }))) return;
  if (ed.tool === 'pen') finishPath();
  checkpoint();
  ed.doc.layers.splice(at, 1);
  ed.doc.activeLayer = ed.doc.layers[Math.max(0, at - 1)].id;
  for (const o of layer.objects) { ed.selection.delete(o.id); ed.anchors.delete(o.id); }
  changed();
}

// Layer Color…: the active layer's, in this panel.
export async function colorLayer() {
  const layer = ed.doc.layers.find((l) => l.id === ed.doc.activeLayer), got = layer && await ask('Layer Color', [{ key: 'color', label: 'Color', value: layerColor(ed.doc, layer), color: true }]);
  if (!got || got.color === layerColor(ed.doc, layer)) return;
  checkpoint();
  layer.color = got.color.toLowerCase();
  changed();
}
