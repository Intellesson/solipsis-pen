// The Effects panel (Window > Effects): every effect down the left with a tick
// box, the settings of the one picked beside them. A tick turns an effect on or
// off, keeping its settings; picking a name shows them, and changing one turns
// it on. Sliders draw as they move; letting go is one undo step.
//
// It works on the first effect of each kind. The Appearance panel has the
// whole list, in its order. A shadow that came in as a picture (shades.js) has
// a tick box too: off, the picture is see-through (obj.ext['shade-off'] keeps
// its opacity), not hidden, so it still moves and scales with its artwork.

import { ed, changed, checkpoint } from '/js/editor.js';
import { eachObject } from '/js/doc.js';
import { isShade } from '/js/shades.js';
import { esc, part, round, setField } from '/js/fields.js';
import { KINDS, MODES, cleanEffect, polar, offset } from './effects-core.js';
import { effectsOf, targetsOf, setEffects, saved, putBack, remembered } from './index.js';

const ORDER = ['drop-shadow', 'inner-glow', 'outer-glow', 'feather', 'gaussian-blur', 'round-corners'];
const PICTURE = 'picture';   // the row of shadows that are pictures
const OFF = 'shade-off';

const opacity = { k: 'opacity', label: 'Opacity', max: 100, unit: '%' };
const color = { k: 'color', label: 'Color', color: true };
const size = { k: 'blur', label: 'Size', max: 100, top: 250, unit: 'pt' };
const radius = (max, top, unit = 'pt') => ({ k: 'radius', label: 'Radius', max, top, unit });
const FIELDS = {
  'drop-shadow': [color, opacity, { k: 'angle', label: 'Angle', dial: true, unit: '°' }, { k: 'distance', label: 'Distance', max: 100, top: 1000, unit: 'pt' }, size],
  'inner-glow': [{ k: 'mode', label: 'Blend Mode', options: MODES }, color, opacity, { k: 'from', label: 'Source', options: [['edge', 'Edge'], ['center', 'Center']] }, size],
  'outer-glow': [color, opacity, size],
  feather: [radius(100, 1000)],
  'gaussian-blur': [radius(100, 250, 'px')],
  'round-corners': [radius(100, 1000)],
};

const mounts = [];
let angle = 120;   // kept while the distance is 0, which has none

// ---------- what is there ----------

const firstOf = (t, kind) => effectsOf(t).find((e) => e.kind === kind) || null;
// An effect's settings as shown: the selection's, else the last used, else the defaults.
function settings(kind) {
  for (const t of targetsOf(kind)) { const e = firstOf(t, kind); if (e) return { on: !e.hidden, v: e }; }
  return { on: false, v: { ...KINDS[kind].defaults, ...remembered[kind] } };
}
function shades() {
  const groups = new Set(targetsOf('drop-shadow').flatMap((t) => (t.group ? [t.group] : [])));
  if (!groups.size) return [];
  const out = [];
  for (const [o] of eachObject(ed.doc)) if (o.image && o.groups?.some((g) => groups.has(g)) && isShade(ed.doc, o)) out.push(o);
  return out;
}

// ---------- changes ----------

// t's list with patch on its first effect of kind, which is added if it has none.
function patched(t, kind, patch) {
  const list = effectsOf(t).slice(), i = list.findIndex((e) => e.kind === kind);
  const e = cleanEffect({ ...(i < 0 ? { ...KINDS[kind].defaults, ...remembered[kind] } : list[i]), ...patch, kind });
  if (i < 0) list.push(e); else list[i] = e;
  return list;
}
function keepSettings(kind) {
  const { v } = settings(kind), { kind: _k, hidden: _h, ...rest } = v;
  remembered[kind] = rest;
}

let live = null;   // { kind, list, before } while a slider moves
function preview(kind, patch) {
  if (live && live.kind !== kind) end();
  if (!live) { const list = targetsOf(kind); live = { kind, list, before: list.map(saved) }; }
  live.before.forEach(putBack);
  for (const t of live.list) setEffects(t, patched(t, kind, { ...patch, hidden: false }), true);
  changed();
}
function end() {
  live?.before.forEach(putBack);
  live = null;
}
function commit(kind, patch) {
  end();
  const list = targetsOf(kind);
  if (!list.length) return;
  checkpoint();
  for (const t of list) setEffects(t, patched(t, kind, patch));
  keepSettings(kind);
  changed();
}

function toggle(kind, on) {
  if (kind !== PICTURE) { commit(kind, { hidden: !on }); return; }
  const list = shades();
  if (!list.length) return;
  checkpoint();
  for (const o of list) {
    const { [OFF]: was, ...ext } = o.ext || {};
    if (on && was) { o.opacity = was.opacity; if (Object.keys(ext).length) o.ext = ext; else delete o.ext; }
    if (!on && !was) { o.ext = { ...ext, [OFF]: { opacity: o.opacity ?? 1 } }; o.opacity = 0; }
  }
  changed();
}
export const cleanShadeOff = (v) => (Number.isFinite(v?.opacity) && v.opacity >= 0 && v.opacity <= 1 ? { opacity: v.opacity } : undefined);

// A field's value from an effect, and what setting it changes.
const valueOf = (v, k) => (k === 'angle' ? (v.x || v.y ? polar(v).angle : angle) : k === 'distance' ? polar(v).distance : v[k]);
function patchFor(kind, k, value) {
  if (k !== 'angle' && k !== 'distance') return { [k]: value };
  const { v } = settings(kind), now = { angle: valueOf(v, 'angle'), distance: valueOf(v, 'distance'), [k]: value };
  angle = now.angle;
  return offset(now.angle, now.distance);
}

// ---------- the panel ----------

export function mount(root) {
  root.classList.add('fx-panel');
  root.innerHTML = '<div class="fx-list" data-k="list"></div><div class="fx-set" data-k="set"></div>';
  const m = { root, kind: 'drop-shadow', shape: '' };
  mounts.push(m);
  part(root, 'list').addEventListener('change', (e) => {
    const kind = e.target.closest('[data-kind]')?.dataset.kind;
    if (!kind) return;
    m.kind = kind;
    toggle(kind, e.target.checked);
    draw(m);
  });
  part(root, 'list').addEventListener('click', (e) => {
    const kind = e.target.closest('.fx-name')?.closest('[data-kind]').dataset.kind;
    if (kind) { m.kind = kind; draw(m); }
  });
  const set = part(root, 'set');
  const read = (el) => (el.type === 'range' || el.type === 'number' ? parseFloat(el.value) : el.value);
  const apply = (el, now) => {
    const k = el.dataset.f, value = read(el);
    if (!k || (typeof value === 'number' && !Number.isFinite(value))) return;
    (now ? commit : preview)(m.kind, { ...patchFor(m.kind, k, value), ...(now && { hidden: false }) });
  };
  set.addEventListener('input', (e) => { if (e.target.type === 'range' || e.target.type === 'color') apply(e.target, false); });
  set.addEventListener('change', (e) => apply(e.target, true));
  // The angle's dial.
  let turning = false, turned = 0;
  const turn = (e) => {
    const r = part(root, 'dial').getBoundingClientRect();
    turned = Math.round(Math.atan2(r.top + r.height / 2 - e.clientY, e.clientX - r.left - r.width / 2) * 180 / Math.PI);
    if (e.shiftKey) turned = Math.round(turned / 15) * 15;
    preview(m.kind, patchFor(m.kind, 'angle', turned));
  };
  set.addEventListener('pointerdown', (e) => {
    const dial = e.target.closest('.fx-dial');
    if (!dial) return;
    turning = true;
    dial.setPointerCapture(e.pointerId);
    turn(e);
  });
  set.addEventListener('pointermove', (e) => { if (turning) turn(e); });
  const stop = () => { if (turning) { turning = false; commit(m.kind, { ...patchFor(m.kind, 'angle', turned), hidden: false }); } };
  set.addEventListener('pointerup', stop);
  set.addEventListener('pointercancel', stop);
  draw(m);
}

const control = (f) => {
  if (f.options) return `<select data-f="${f.k}">${f.options.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select>`;
  if (f.color) return `<input type="color" data-f="${f.k}">`;
  const number = `<input type="number" data-f="${f.k}" step="any"${f.dial ? '' : ` min="0" max="${f.top ?? f.max}"`}><span class="unit">${f.unit}</span>`;
  if (f.dial) return `<svg class="fx-dial" data-k="dial" viewBox="-12 -12 24 24"><circle r="11"/><line data-k="hand" x2="10"/></svg>${number}`;
  return `<input type="range" data-f="${f.k}" min="0" max="${f.max}" step="1">${number}`;
};

function draw(m) {
  const list = part(m.root, 'list'), set = part(m.root, 'set');
  const some = targetsOf('drop-shadow').length > 0, pics = shades();
  if (m.kind === PICTURE && !pics.length) m.kind = 'drop-shadow';
  const kinds = [...(pics.length ? [PICTURE] : []), ...ORDER], shape = `${kinds.length} ${m.kind}`;
  if (m.shape !== shape) {
    m.shape = shape;
    list.innerHTML = kinds.map((k) => `<div class="fx-row${k === m.kind ? ' current' : ''}" data-kind="${k}"><input type="checkbox" aria-label="${esc(KINDS[k]?.name || 'Shadow Picture')}"><button type="button" class="fx-name">${esc(KINDS[k]?.name || 'Shadow Picture')}</button></div>`).join('');
    set.innerHTML = `<h4>${esc(KINDS[m.kind]?.name || 'Shadow Picture')}</h4>${(FIELDS[m.kind] || []).map((f) => `<div class="fx-field"><label>${esc(f.label)}</label>${control(f)}</div>`).join('')}`;
  }
  for (const row of list.children) {
    const k = row.dataset.kind, box = row.firstElementChild;
    box.checked = k === PICTURE ? pics.some((o) => !o.ext?.[OFF]) : settings(k).on;
    box.disabled = k === PICTURE ? false : !targetsOf(k).length;
  }
  m.root.classList.toggle('none', !some);
  const v = m.kind === PICTURE ? null : settings(m.kind).v;
  for (const el of v ? set.querySelectorAll('[data-f]') : []) {
    const value = valueOf(v, el.dataset.f), shown = typeof value === 'number' ? round(value) : value;
    el.disabled = !targetsOf(m.kind).length;
    if (el.type === 'number') setField(el, shown); else el.value = shown;
  }
  const hand = part(m.root, 'hand');
  if (hand) hand.setAttribute('transform', `rotate(${-valueOf(v, 'angle')})`);
}

export function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}
