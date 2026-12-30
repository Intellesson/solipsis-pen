// Illustrator's OpenType panel (Window > Type > OpenType, Alt+Shift+Ctrl+T).
// The features go on type as the run key ot (runs.js), a list of tags that
// type.js hands to ot-features.js when it sets the letters; this extension
// only chooses them. Each is offered only when the font has it (its GSUB
// feature list). They go on the letters selected with the Type tool, or on
// the selected type objects, through setTypeStyle(); the panel shows the
// first selected letter's (or the settings for new type).

import { ed, selectedObjects, flash } from '/js/editor.js';
import { setTypeStyle, typeStyle } from '/js/type.js';
import { styleAt } from '/js/runs.js';
import { refreshCaret } from '/js/tools/type.js';
import { getFont } from '/js/fonts.js';
import { featuresOf, cleanFeatures } from '/js/ot-features.js';
import { part, esc } from '/js/fields.js';

const TOGGLES = [
  ['liga', 'Standard Ligatures', 'fi'], ['calt', 'Contextual Alternates', 'ℴ'], ['dlig', 'Discretionary Ligatures', 'st'],
  ['swsh', 'Swash', '𝒜'], ['salt', 'Stylistic Alternates', 'a'], ['titl', 'Titling Alternates', 'T'],
  ['ordn', 'Ordinals', '1ˢᵗ'], ['frac', 'Fractions', '½'],
];
const FIGURES = [['', 'Default Figure'], ['tnum lnum', 'Tabular Lining'], ['pnum onum', 'Proportional Oldstyle'], ['pnum lnum', 'Proportional Lining'], ['tnum onum', 'Tabular Oldstyle']];
const POSITIONS = [['', 'Default Position'], ['sups', 'Superscript/Superior'], ['subs', 'Subscript/Inferior'], ['numr', 'Numerator'], ['dnom', 'Denominator']];
const FIGURE_TAGS = ['tnum', 'pnum', 'lnum', 'onum'], POSITION_TAGS = ['sups', 'subs', 'numr', 'dnom'];

// The first selected letter's font and features, or those for new type.
function current() {
  const obj = selectedObjects().find((o) => o.text);
  if (!obj) return { family: typeStyle.family, style: typeStyle.style, ot: typeStyle.ot || '' };
  const range = ed.ui.typing?.id === obj.id ? ed.ui.typing : null;
  const c = styleAt(obj, range ? Math.max(0, range.from - (range.from === range.to ? 1 : 0)) : 0);
  return { family: c.family, style: c.style, ot: c.ot || '' };
}

const tagsOf = (ot) => new Set(String(ot || '').split(' ').filter(Boolean));

// What the font offers, by 'family|style'.
const offered = new Map();
async function featuresFor(family, style) {
  const key = `${family}|${style}`;
  if (!offered.has(key)) offered.set(key, getFont(family, style).then((f) => new Set(f ? featuresOf(f) : [])).catch(() => new Set()));
  return offered.get(key);
}

async function change(edit) {
  if (!selectedObjects().some((o) => o.text) && !ed.ui.typing) flash('The features go on type made from now on.');
  const tags = tagsOf(current().ot);
  edit(tags);
  await setTypeStyle({ ot: cleanFeatures([...tags].join(' ')) });
  refreshCaret();
}

const mounts = [];

function mount(root) {
  root.classList.add('opentype-panel');
  root.innerHTML = `<select data-k="figure" aria-label="Figure" title="Figure">${FIGURES.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join('')}</select>
    <select data-k="position" aria-label="Position" title="Position">${POSITIONS.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join('')}</select>
    <div class="ot-buttons">${TOGGLES.map(([t, n, s]) => `<button type="button" data-tag="${t}" title="${esc(n)}" aria-label="${esc(n)}" aria-pressed="false">${s}</button>`).join('')}</div>`;
  const m = { root, seq: 0 };
  mounts.push(m);
  root.querySelector('.ot-buttons').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tag]');
    if (!b || b.disabled) return;
    const t = b.dataset.tag;
    change((tags) => (tags.has(t) ? tags.delete(t) : tags.add(t)));
  });
  part(root, 'figure').addEventListener('change', (e) => change((tags) => {
    for (const t of FIGURE_TAGS) tags.delete(t);
    for (const t of e.target.value.split(' ').filter(Boolean)) tags.add(t);
  }));
  part(root, 'position').addEventListener('change', (e) => change((tags) => {
    for (const t of POSITION_TAGS) tags.delete(t);
    if (e.target.value) tags.add(e.target.value);
  }));
  draw(m);
}

async function draw(m) {
  const seq = ++m.seq, cur = current(), tags = tagsOf(cur.ot);
  const has = await featuresFor(cur.family, cur.style);
  if (seq !== m.seq || !m.root.isConnected) return;
  for (const b of m.root.querySelectorAll('[data-tag]')) {
    const t = b.dataset.tag, on = tags.has(t);
    b.disabled = !has.has(t) && !on;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  const pickIn = (el, list) => {
    const value = list.find(([v]) => v && v.split(' ').every((t) => tags.has(t)))?.[0] || '';
    el.value = value;
    for (const o of el.options) o.disabled = !!o.value && !o.value.split(' ').every((t) => has.has(t)) && o.value !== value;
  };
  pickIn(part(m.root, 'figure'), FIGURES);
  pickIn(part(m.root, 'position'), POSITIONS);
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const ICON = '<circle cx="8" cy="12" r="4.5"/><path d="M14 7.5h6M17 7.5V17"/>';

export function activate(api) {
  api.css('opentype.css');
  api.onChange((kinds) => { if (kinds.has('selection') || kinds.has('doc') || kinds.has('style')) render(); });
  api.panels.add({ id: 'opentype', name: 'OpenType', label: '&OpenType', window: 'Type', key: 'Alt+Shift+CmdOrCtrl+T', icon: ICON, group: 'character', mount, render });
}
