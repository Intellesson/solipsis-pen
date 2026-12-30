// The Appearance panel (Window > Appearance, Shift+F6), a small one: the
// selection's stroke, fill and opacity as read-only lines, and its effects in
// order. Click an effect's name to edit it in its dialog, the eye hides or
// shows it, × deletes it, and dragging a row moves it up or down the list.

import { esc, part, icon16 } from '/js/fields.js';
import { popup } from '/js/popup.js';
import { groupLooks, styleOf } from '/js/doc.js';
import { isGradient } from '/js/markup.js';
import { KINDS } from './effects-core.js';
import { targets, effectsOf, editEffects, openEffect } from './index.js';

const EYE = icon16('<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>');
const mounts = [];

const swatch = (p) => (p === 'none' || !p
  ? '<span class="ap-sw none"></span>'
  : `<span class="ap-sw" style="background:${isGradient(p) ? 'linear-gradient(90deg,#fff,#000)' : esc(p)}"></span>`);

function kindName(t) {
  if (t.group) return groupLooks.get(t.group)?.name || 'Group';
  const o = t.obj;
  return o.text ? 'Type' : o.image ? 'Image' : o.subs?.length > 1 ? 'Compound Path' : 'Path';
}

export function mount(root) {
  root.classList.add('appearance-panel');
  root.innerHTML = `<div class="ap-head" data-k="head"></div><div class="ap-list" data-k="list"></div>
    <div class="ap-foot"><button class="ic ap-add" data-k="add" title="Add New Effect">fx</button>
    <button class="ic" data-k="clear" title="Clear Effects">${icon16('<circle cx="8" cy="8" r="5.5"/><path d="M4.2 11.8l7.6-7.6"/>')}</button></div>`;
  const m = { root, target: null, drag: -1 };
  mounts.push(m);
  const list = part(root, 'list');
  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-i]'), act = e.target.closest('[data-act]')?.dataset.act;
    if (!row || !act || !m.target) return;
    const i = Number(row.dataset.i), t = m.target;
    if (act === 'eye') editEffects(t, (l) => { l[i] = { ...l[i] }; if (l[i].hidden) delete l[i].hidden; else l[i].hidden = true; return l; });
    else if (act === 'del') editEffects(t, (l) => { l.splice(i, 1); return l; });
    else if (act === 'edit') openEffect(effectsOf(t)[i].kind, { target: t, index: i });
  });
  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-i]');
    if (!row) return;
    m.drag = Number(row.dataset.i);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(m.drag));
  });
  list.addEventListener('dragover', (e) => {
    if (m.drag < 0) return;
    e.preventDefault();
    list.querySelectorAll('.ap-over').forEach((r) => r.classList.remove('ap-over'));
    e.target.closest('[data-i]')?.classList.add('ap-over');
  });
  list.addEventListener('dragend', () => { m.drag = -1; list.querySelectorAll('.ap-over').forEach((r) => r.classList.remove('ap-over')); });
  list.addEventListener('drop', (e) => {
    e.preventDefault();
    const row = e.target.closest('[data-i]'), from = m.drag;
    m.drag = -1;
    if (!row || from < 0 || !m.target) return;
    const to = Number(row.dataset.i);
    if (to === from) { draw(m); return; }
    editEffects(m.target, (l) => { const [e1] = l.splice(from, 1); l.splice(to, 0, e1); return l; });
  });
  part(root, 'add').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const item = (kind) => [`${KINDS[kind].name}…`, () => openEffect(kind)];
    popup(r.left, r.bottom, [
      ['Stylize', null, ['drop-shadow', 'feather', 'inner-glow', 'outer-glow', 'round-corners'].map(item)],
      ['Blur', null, [item('gaussian-blur')]],
    ]);
  });
  part(root, 'clear').addEventListener('click', () => { if (m.target && effectsOf(m.target).length) editEffects(m.target, () => []); });
  draw(m);
}

function draw(m) {
  const t = targets()[0] || null;
  m.target = t;
  const head = part(m.root, 'head'), list = part(m.root, 'list');
  if (!t) {
    head.textContent = 'No Selection';
    list.innerHTML = '';
    m.html = '';
    return;
  }
  head.textContent = kindName(t);
  const rows = [];
  if (t.group) rows.push('<div class="ap-row ap-plain"><span class="ap-gap"></span>Contents</div>');
  else {
    const s = styleOf(t.obj);
    if (!t.obj.image) {
      rows.push(`<div class="ap-row ap-plain"><span class="ap-gap"></span>Stroke:${swatch(s.stroke)}${s.stroke !== 'none' ? `<span class="ap-val">${Math.round((s.strokeWidth || 0) * 100) / 100} pt</span>` : ''}</div>`);
      rows.push(`<div class="ap-row ap-plain"><span class="ap-gap"></span>Fill:${swatch(s.fill)}</div>`);
    }
  }
  effectsOf(t).forEach((e, i) => {
    const name = KINDS[e.kind]?.name || e.kind;
    rows.push(`<div class="ap-row ap-fx${e.hidden ? ' off' : ''}" draggable="true" data-i="${i}">`
      + `<button class="ap-eye" data-act="eye" title="${e.hidden ? 'Show' : 'Hide'}">${EYE}</button>`
      + `<a class="ap-name" data-act="edit" title="Edit ${esc(name)}">${esc(name)}</a>`
      + `<button class="ap-del" data-act="del" title="Delete ${esc(name)}">×</button></div>`);
  });
  const op = t.group ? groupLooks.get(t.group)?.opacity ?? 1 : t.obj.opacity ?? 1;
  rows.push(`<div class="ap-row ap-plain"><span class="ap-gap"></span>Opacity: <span class="ap-val">${op < 1 ? `${Math.round(op * 100)}%` : 'Default'}</span></div>`);
  const html = rows.join('');
  if (m.html !== html) { list.innerHTML = html; m.html = html; }
}

export function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}
