// The layers of a document, one for each colour, in the order they burn:
//   { color, name, purpose, mode, output, own }
// own holds the numbers typed for it; the rest come from its purpose (the
// material). color is '#rrggbb', or 'picture' for pictures. They are kept in
// doc.ext['laser-layers'] = { setup, other, list } once anything is changed; until
// then they are the user's default setup. A colour the list hasn't got makes a
// layer by itself, with other's purpose and mode.
//
// A setup is the same, kept on this computer: { id, name, other, list }.

import { ed, checkpoint, changed, selectedObjects } from '/js/editor.js';
import { isArt } from '/js/doc.js';
import { applyStyle } from '/js/type.js';
import { setStyleCommitted } from '/js/appearance.js';
import { cutModes, purposes, sources, resolveCut, cleanCut, plainName, load, store, coloursIn, colourOf } from '/ext/lasercutting/index.js';

export const KEY = 'laser-layers';
const COLOR = /^(#[0-9a-f]{6}|picture)$/, ID = /^[a-z][A-Za-z0-9-]{0,40}$/;

const STANDARD = {
  id: 'standard', name: 'Standard', other: { purpose: 'cut', mode: 'line' },
  list: [
    { color: 'picture', name: 'Pictures', purpose: 'engrave', mode: 'image' },
    { color: '#000000', name: 'Engrave', purpose: 'engrave', mode: 'fill' },
    { color: '#0000ff', name: 'Score', purpose: 'score', mode: 'line' },
    { color: '#ff0000', name: 'Cut', purpose: 'cut', mode: 'line' },
  ],
};
export const PALETTE = ['#000000', '#0000ff', '#ff0000', '#00a040', '#ff8000', '#8000c0', '#00a0c0', '#c0a000', '#ff00ff', '#804000', '#808080'];
const NAMES = ['Black', 'Blue', 'Red', 'Green', 'Orange', 'Purple', 'Teal', 'Mustard', 'Magenta', 'Brown', 'Grey'];
export const colourName = (c) => (c === 'picture' ? 'Pictures' : NAMES[PALETTE.indexOf(c)] || c);

const word = (v, fallback) => (typeof v === 'string' && ID.test(v) ? v : fallback);
const cleanOther = (v) => ({ purpose: word(v?.purpose, 'cut'), mode: word(v?.mode, 'line') });
export function cleanList(list) {
  const seen = new Set(), out = [];
  for (const l of Array.isArray(list) ? list.slice(0, 200) : []) {
    const color = String(l?.color || '').toLowerCase();
    if (!COLOR.test(color) || seen.has(color)) continue;
    seen.add(color);
    out.push({ color, name: plainName(l.name), purpose: word(l.purpose, 'cut'), mode: word(l.mode, 'line'), output: l.output !== false, own: cleanCut(l.own) });
  }
  return out;
}
export const clean = (v) => (v && typeof v === 'object' ? { setup: plainName(v.setup), other: cleanOther(v.other), list: cleanList(v.list) } : undefined);

// ---------- setups ----------

const saved = () => {
  const v = load('setups', {}), list = (Array.isArray(v.list) ? v.list : []).filter((s) => s && ID.test(s.id)).map((s) => ({ id: s.id, name: plainName(s.name, 'Setup'), other: cleanOther(s.other), list: cleanList(s.list) }));
  return { first: v.first, list };
};
export function setups() {
  const { list } = saved();
  return list.some((s) => s.id === STANDARD.id) ? list : [{ ...STANDARD, list: cleanList(STANDARD.list) }, ...list];
}
export const setupOf = (key) => setups().find((s) => s.id === key || s.name.toLowerCase() === String(key).toLowerCase());
export const firstSetup = () => setupOf(saved().first) || setups()[0];
export function makeFirst(id) { store('setups', { ...saved(), first: id }); changed('selection'); }

// The document's layers as a setup, over the one of that name if there is one.
export function saveSetup(name, first = false) {
  const now = stateOf(ed.doc), all = saved(), was = setupOf(name);
  const setup = { id: was?.id || `s-${Date.now().toString(36)}`, name: plainName(name, 'Setup'), other: now.other, list: now.list };
  store('setups', { first: first ? setup.id : all.first, list: [...all.list.filter((s) => s.id !== setup.id), setup] });
  if (ed.doc.ext?.[KEY]) ed.doc.ext = { ...ed.doc.ext, [KEY]: { ...ed.doc.ext[KEY], setup: setup.name } };
  changed('selection');
  return setup;
}
export function dropSetup(id) {
  const all = saved();
  store('setups', { first: all.first === id ? undefined : all.first, list: all.list.filter((s) => s.id !== id) });
  changed('selection');
}

// ---------- the document's ----------

const rank = (p) => { const i = purposes.ids().indexOf(p); return i < 0 ? 99 : i; };

// Every layer, with one for each colour in the artwork that had none. New ones
// go in by purpose, so that nothing is cut loose before it is engraved.
export function stateOf(doc = ed.doc, colours = coloursIn(doc)) {
  const kept = doc.ext?.[KEY], first = kept ? null : firstSetup();
  const other = kept?.other || first.other, list = (kept?.list || first.list).map((l) => ({ ...l }));
  for (const color of colours) {
    if (list.some((l) => l.color === color)) continue;
    const l = { color, name: '', purpose: other.purpose, mode: other.mode, output: true, own: {} };
    if (color === 'picture') { l.purpose = 'engrave'; l.mode = 'image'; }
    let at = list.length;
    while (at > 0 && rank(list[at - 1].purpose) > rank(l.purpose)) at--;
    list.splice(at, 0, l);
  }
  return { setup: kept ? kept.setup : first.name, other, list, used: colours };
}

// Changes the layers, as one step: fn(state) alters a copy.
export function edit(fn) {
  const { used, ...state } = structuredClone(stateOf(ed.doc));
  fn(state);
  checkpoint();
  ed.doc.ext = { ...ed.doc.ext, [KEY]: clean(state) };
  changed();
}
export const cutOf = (l, doc = ed.doc) => resolveCut(l, doc);

// Gives a layer a mode, and a purpose that suits it: nothing is engraved with
// the numbers for cutting through.
export function setMode(l, mode) {
  l.mode = mode;
  const fit = cutModes.get(mode)?.purposes;
  if (fit && !fit.includes(l.purpose)) l.purpose = fit[0];
}

export function useSetup(setup) {
  edit((s) => { s.setup = setup.name; s.other = setup.other; s.list = structuredClone(setup.list); });
}

// ---------- the artwork ----------

export const inLayer = (color, doc = ed.doc) => doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects)
  .filter((o) => o.visible && !o.locked && isArt(o) && (o.image && !o.trace ? color === 'picture' : colourOf(o.fill) === color || (o.strokeWidth > 0 && colourOf(o.stroke) === color)));

const burns = (p) => { const c = colourOf(p); return !!c && c !== '#ffffff'; };

// Puts objects on a layer by painting them its colour, the way its mode takes
// it: the outline for cutting, the area for engraving.
function paintFor(o, color, fills) {
  if (fills) return burns(o.fill) ? { fill: color } : o.closed || o.subs || o.text ? { fill: color, stroke: 'none' } : { stroke: color, strokeWidth: o.strokeWidth || 1 };
  return burns(o.stroke) && o.strokeWidth > 0 ? { stroke: color } : { stroke: color, strokeWidth: o.strokeWidth || 1, ...(burns(o.fill) && { fill: 'none' }) };
}
const fillsArea = (color) => cutModes.get(stateOf().list.find((l) => l.color === color)?.mode)?.paints === 'fill';
export function repaint(objs, color) {
  const list = objs.filter((o) => isArt(o) && !(o.image && !o.trace)), fills = fillsArea(color);
  for (const o of list) applyStyle(o, paintFor(o, color, fills));
  return list.length;
}
export function assign(color) {
  if (color === 'picture') return;
  const objs = selectedObjects();
  if (!objs.length) { setStyleCommitted(fillsArea(color) ? { fill: color, stroke: 'none' } : { fill: 'none', stroke: color, strokeWidth: ed.style.strokeWidth || 1 }); return; }
  checkpoint();
  repaint(objs, color);
  changed();
}

// ---------- the job's sorter ----------

export const sorter = {
  id: 'colour', name: 'Colour Layers',
  sort(shapes, doc) {
    const { list } = stateOf(doc, new Set(shapes.map((s) => s.color)));
    return list.filter((l) => l.output).map((l) => ({
      id: l.color, name: l.name || colourName(l.color), color: l.color === 'picture' ? '#8a8a8a' : l.color, cut: cutOf(l, doc), shapes: shapes.filter((s) => s.color === l.color),
    })).filter((op) => op.shapes.length);
  },
  start(doc) { const s = firstSetup(); doc.ext = { ...doc.ext, [KEY]: { setup: s.name, other: s.other, list: structuredClone(s.list) } }; },
  clear(doc, keysFor) {
    const kept = doc.ext?.[KEY];
    if (!kept) return;
    doc.ext = { ...doc.ext, [KEY]: { ...kept, list: kept.list.map((l) => { const gone = keysFor(l.purpose); return { ...l, own: Object.fromEntries(Object.entries(l.own).filter(([k]) => !gone.includes(k))) }; }) } };
  },
  cuts: (doc) => stateOf(doc).list.filter((l) => l.output).map((l) => cutOf(l, doc)),
  describe(doc) {
    const { list, used, setup } = stateOf(doc);
    return [`Cut layers by colour, in burning order (setup: ${setup || 'none'}; change them with laser_layers):`, ...list.filter((l) => used.has(l.color)).map((l) => `  ${lineOf(l, doc)}`)];
  },
};

export function lineOf(l, doc = ed.doc) {
  const c = cutOf(l, doc);
  return `${l.color} "${l.name || colourName(l.color)}": ${l.purpose}, ${l.mode}, ${c.speed} mm/s, ${c.power}%, ${c.passes} pass${c.passes === 1 ? '' : 'es'}${l.output ? '' : ', not output'}${Object.keys(l.own).length ? ` (set by hand: ${Object.keys(l.own).join(', ')})` : ''}`;
}
export { sources };
