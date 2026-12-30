// Illustrator's Color Guide (Window > Color Guide, Shift+F3): harmony rules
// worked out from the current colour (the fill or stroke the colour well points
// at), a row of the rule's colours and a grid of variations of each (Tints/
// Shades, Warm/Cool or Vivid/Muted, from the panel menu). Clicking a colour
// paints the selection through appearance.js. The base colour follows the
// current colour, except the colours the panel itself just set, as in
// Illustrator. Save Colours to Swatches adds the rule's colours to the
// document's swatches. The colour maths is in guide.js.

import { ed, checkpoint, changed } from '/js/editor.js';
import { currentStyle, setStyleCommitted, flat } from '/js/appearance.js';
import { plainHex } from '/js/ink.js';
import { swatchesOf } from '/js/swatches.js';
import { isOpen } from '/js/dock.js';
import { RULES, harmony, variations, VARIATIONS } from './guide.js';

const ICON = '<rect x="3.5" y="4" width="5" height="5"/><rect x="9.5" y="4" width="5" height="5" class="solid"/><rect x="15.5" y="4" width="5" height="5"/><path d="M3.5 13h17M3.5 16.5h17M3.5 20h17"/>';
const SIDES = { shades: ['Shades', 'Tints'], warm: ['Cool', 'Warm'], vivid: ['Muted', 'Vivid'] };
const HEX = /^#[0-9a-f]{6}$/i;
let body = null;
let base = '#d4322c';
let lastSet = null;       // the colour the panel last set, which doesn't move the base
let rule = 'Complementary';
let kind = 'shades';
let steps = 4;
let amount = 0.6;

const q = (k) => body?.querySelector(`[data-k="${k}"]`);
const rgbName = (hex) => `R=${parseInt(hex.slice(1, 3), 16)} G=${parseInt(hex.slice(3, 5), 16)} B=${parseInt(hex.slice(5, 7), 16)}`;
const chip = (hex, cls = '') => `<button class="cg-chip ${cls}" data-hex="${hex}" style="background:${hex}" title="${rgbName(hex)}"></button>`;

function mount(el) {
  body = el;
  el.classList.add('color-guide');
  el.innerHTML = `<div class="cg-top">
      <button class="cg-base" data-k="base" title="Set base color to the current color"></button>
      <select data-k="rule" title="Harmony Rules">${RULES.map(([n]) => `<option>${n}</option>`).join('')}</select>
    </div>
    <div class="cg-strip" data-k="strip"></div>
    <div class="cg-heads"><span data-k="left"></span><span data-k="right"></span></div>
    <div class="cg-grid" data-k="grid"></div>
    <div class="cg-foot">
      <label>Steps <input type="number" data-k="steps" min="1" max="20" step="1"></label>
      <label>Variation <input type="range" data-k="amount" min="5" max="100" step="5"></label>
      <button class="ic" data-k="save" title="Save Colours to Swatches"><svg viewBox="0 0 16 16"><path d="M2.5 2.5h5v5h-5zM8.5 2.5h5v5h-5zM2.5 8.5h5v5h-5z"/><path d="M11 9v5M8.5 11.5h5"/></svg></button>
    </div>`;
  q('rule').addEventListener('change', (e) => { rule = e.target.value; render(); });
  q('steps').addEventListener('change', (e) => { steps = Math.max(1, Math.min(20, Math.round(+e.target.value) || 4)); render(); });
  q('amount').addEventListener('input', (e) => { amount = +e.target.value / 100; render(); });
  q('base').addEventListener('click', () => { const c = current(); if (c) { base = c; lastSet = null; render(); } });
  q('save').addEventListener('click', saveColours);
  el.addEventListener('click', (e) => {
    const hex = e.target.closest('.cg-chip')?.dataset.hex;
    if (hex) paint(hex);
  });
  render();
}

// The colour the well points at, if it is one colour (a gradient's first stop).
function current() {
  const p = flat(currentStyle()[ed.well]);
  return typeof p === 'string' && HEX.test(p) ? p.toLowerCase() : null;
}

function paint(hex) {
  const to = plainHex(hex, ed.doc);
  lastSet = to.toLowerCase();
  setStyleCommitted({ [ed.well]: to });
}

function saveColours() {
  const list = swatchesOf(), have = new Set(list.map((s) => s.color));
  const add = harmony(base, rule).filter((c, i, all) => !have.has(c) && all.indexOf(c) === i).map((c) => ({ name: rgbName(c), color: c }));
  if (!add.length) return;
  checkpoint();
  ed.doc.swatches = [...list, ...add];
  changed();
}

function render() {
  if (!body || !isOpen('color-guide')) return;
  const c = current();
  if (c && c !== lastSet && c !== base) { base = c; lastSet = null; }
  q('base').style.background = base;
  if (q('rule').value !== rule) q('rule').value = rule;
  if (document.activeElement !== q('steps')) q('steps').value = steps;
  q('amount').value = Math.round(amount * 100);
  const colours = harmony(base, rule);
  const strip = colours.map((h) => chip(h)).join('');
  if (q('strip').innerHTML !== strip) q('strip').innerHTML = strip;
  [q('left').textContent, q('right').textContent] = SIDES[kind];
  const grid = colours.map((h) => `<div class="cg-row">${variations(h, kind, steps, amount).map((v, i) => chip(v, i === steps ? 'mid' : '')).join('')}</div>`).join('');
  if (q('grid').innerHTML !== grid) q('grid').innerHTML = grid;
}

const menu = () => Object.entries(VARIATIONS).map(([k, name]) => [`${kind === k ? '✓ ' : '   '}Show ${name}`, () => { kind = k; render(); }]);

export function activate(api) {
  api.css('color-guide.css');
  api.panels.add({ id: 'color-guide', name: 'Color Guide', label: 'Color G&uide', icon: ICON, key: 'Shift+F3', group: 'color', mount, render, menu });
  api.onDispose(() => { body = null; });
}
