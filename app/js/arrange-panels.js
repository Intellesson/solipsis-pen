// The Align (Shift+F7), Pathfinder (Shift+Ctrl+F9) and Transparency
// (Shift+Ctrl+F10) panels. Each is built by a function that can build it more
// than once: the dock's panel, and the Properties panel's section or flyout.

import { ed, changed, selectedObjects, keyObjects, setKeyObject } from './editor.js';
import { BLENDS } from './doc.js';
import { align } from './transform.js';
import { pathfinder } from './paths.js';
import { currentStyle, setFade } from './appearance.js';
import { part, idOf, setField, bindNumber, icon16 } from './fields.js';
import { popup } from './popup.js';
import { run } from './commands.js';

const ic = (attrs, title, svg) => `<button class="ic" ${attrs} title="${title}">${icon16(svg)}</button>`;

// ---------- Align ----------

let toArtboard = false;   // Align To: the artboard rather than the selection
let gap = null;           // Distribute Spacing by this much from the key object; null shares the room out evenly
// A key object comes before either.
export const alignsToArtboard = () => toArtboard && !keyObjects();
export function setAlignTo(artboard) { toArtboard = !!artboard; ed.ui.key = null; changed('selection'); }

const ALIGN = [
  ['left', 'Horizontal Align Left', '<path d="M2 2v12M4.5 4h8v3h-8zM4.5 9h5v3h-5z"/>'],
  ['hcenter', 'Horizontal Align Center', '<path d="M8 2v12M4 4h8v3H4zM5.5 9h5v3h-5z"/>'],
  ['right', 'Horizontal Align Right', '<path d="M14 2v12M3.5 4h8v3h-8zM6.5 9h5v3h-5z"/>'],
  ['top', 'Vertical Align Top', '<path d="M2 2h12M4 4.5h3v8H4zM9 4.5h3v5H9z"/>'],
  ['vcenter', 'Vertical Align Center', '<path d="M2 8h12M4 4h3v8H4zM9 5.5h3v5H9z"/>'],
  ['bottom', 'Vertical Align Bottom', '<path d="M2 14h12M4 3.5h3v8H4zM9 6.5h3v5H9z"/>'],
];
const DISTRIBUTE = [
  ['vspace', 'Vertical Distribute Space', '<path d="M2 2h12M2 14h12M4.5 6.5h7v3h-7z"/>'],
  ['hspace', 'Horizontal Distribute Space', '<path d="M2 2v12M14 2v12M6.5 4.5h3v7h-3z"/>'],
];
const TO_SELECTION = '<rect x="2.5" y="4.5" width="7" height="7" stroke-dasharray="1.5 1.3"/><rect x="6.5" y="2.5" width="7" height="7" stroke-dasharray="1.5 1.3"/>';
const TO_ARTBOARD = '<rect x="2" y="2" width="12" height="12"/><rect x="5" y="5" width="6" height="6" class="solid"/>';

const TO_KEY = '<rect x="2.5" y="6.5" width="6" height="6" stroke-width="2.2"/><rect x="8.5" y="2.5" width="5" height="5" stroke-dasharray="1.5 1.3"/>';

const alignMenu = (btn) => {
  const r = btn.getBoundingClientRect(), key = !!keyObjects(), tick = (on, name) => `${on ? '✓ ' : '   '}${name}`;
  popup(r.left, r.bottom + 2, [
    [tick(!key && !toArtboard, 'Align to Selection'), () => setAlignTo(false)],
    [tick(key, 'Align to Key Object'), () => { if (!key) setKeyObject(selectedObjects().at(-1)); }],
    [tick(!key && toArtboard, 'Align to Artboard'), () => setAlignTo(true)],
  ]);
};

// compact: the Properties panel's section (align to, six buttons, and the
// rest under …); else the dock's Align panel.
export function mountAlign(root, { compact = false } = {}) {
  root.classList.add('align-panel');
  const buttons = (list) => list.map(([k, t, s]) => ic(`data-align="${k}"`, t, s)).join('');
  const to = `<button class="ic align-to" data-k="to" title="Align To">${icon16(TO_SELECTION)}<i class="caret"></i></button>`;
  const space = '<input type="text" inputmode="decimal" class="align-gap" data-k="gap" placeholder="Auto" aria-label="Spacing" title="Space between objects, measured from the key object. Empty: even.">';
  root.innerHTML = compact
    ? `<div class="icons align-row">${to}${buttons(ALIGN)}</div>
       <div class="more-row" data-k="more" hidden><span class="sub-head">Distribute Spacing:</span><div class="icons">${buttons(DISTRIBUTE)}${space}</div></div>`
    : `<div class="sub-head">Align Objects:</div><div class="icons">${buttons(ALIGN)}</div>
       <div class="sub-head">Distribute Spacing:</div><div class="icons">${buttons(DISTRIBUTE)}${space}</div>
       <div class="sub-head">Align To:</div><div class="icons">${to}<span class="to-name" data-k="toname"></span></div>`;
  for (const b of root.querySelectorAll('[data-align]')) b.addEventListener('click', () => align(b.dataset.align, alignsToArtboard(), { gap }));
  const field = part(root, 'gap');
  field.addEventListener('change', () => { const v = parseFloat(field.value); gap = Number.isFinite(v) ? v : null; changed('selection'); });
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); });
  part(root, 'to').addEventListener('click', (e) => alignMenu(e.currentTarget));
  return () => {
    const key = !!keyObjects();
    part(root, 'to').querySelector('svg').innerHTML = key ? TO_KEY : toArtboard ? TO_ARTBOARD : TO_SELECTION;
    const name = part(root, 'toname');
    if (name) name.textContent = key ? 'Key Object' : toArtboard ? 'Artboard' : 'Selection';
    field.disabled = !key;
    setField(field, gap === null ? '' : String(gap));
    const n = selectedObjects().length;
    for (const b of root.querySelectorAll('[data-align="hspace"], [data-align="vspace"]')) b.disabled = n < 3 && !ed.selection.size;
  };
}

// ---------- Pathfinder ----------

const SHAPE_MODES = [
  ['unite', 'Unite', '<path class="solid" d="M2 2h8v4h4v8H6v-4H2z"/>'],
  ['minusFront', 'Minus Front', '<path class="solid" d="M2 2h8v4H6v4H2z"/><path d="M6 6h8v8H6z"/>'],
  ['intersect', 'Intersect', '<path d="M2 2h8v8H2zM6 6h8v8H6z"/><path class="solid" d="M6 6h4v4H6z"/>'],
  ['exclude', 'Exclude', '<path class="solid" fill-rule="evenodd" d="M2 2h8v8H2zM6 6h8v8H6z"/>'],
];
const PATHFINDERS = [
  ['divide', 'Divide', '<path d="M2 2h8v8H2zM6 6h8v8H6z"/>'],
  ['trim', 'Trim', '<path d="M2 2h8v4H6v4H2z"/><path class="solid" d="M6 6h8v8H6z"/>'],
  ['merge', 'Merge', '<path d="M2 2h8v4h4v8H6v-4H2z"/>'],
  ['crop', 'Crop', '<path d="M5 1v10h10M1 5h10v10"/>'],
  ['minusBack', 'Minus Back', '<path d="M2 2h8v8H2z"/><path class="solid" d="M10 6h4v8H6v-4h4z"/>'],
];

export function mountPathfinder(root, { compact = false } = {}) {
  root.classList.add('pathfinder-panel');
  const buttons = (list) => list.map(([k, t, s]) => ic(`data-pathfinder="${k}"`, t, s)).join('');
  root.innerHTML = compact
    ? `<div class="icons">${buttons(SHAPE_MODES)}</div><div class="more-row" data-k="more" hidden><div class="icons">${buttons(PATHFINDERS)}</div></div>`
    : `<div class="sub-head">Shape Modes:</div><div class="icons">${buttons(SHAPE_MODES)}</div>
       <div class="sub-head">Pathfinders:</div><div class="icons">${buttons(PATHFINDERS)}</div>`;
  for (const b of root.querySelectorAll('[data-pathfinder]')) b.addEventListener('click', () => pathfinder(b.dataset.pathfinder));
  return () => {
    const few = selectedObjects().length < 2;
    for (const b of root.querySelectorAll('[data-pathfinder]')) b.disabled = few;
  };
}

// ---------- Transparency ----------

const blendName = (v) => v[0].toUpperCase() + v.slice(1).replace('-', ' ');

// Opacity typed as "60" or "60%".
export function bindOpacity(field) {
  bindNumber(field, (v) => setFade({ opacity: Math.min(100, Math.max(0, v)) / 100 }));
}

// A slider under an anchor for opacity, as Illustrator's arrow beside the field
// opens: one undo step per drag.
export function opacitySlider(anchor) {
  for (const old of document.querySelectorAll('.op-slider')) old.remove();
  if (!ed.selection.size) return;
  const box = document.createElement('div');
  box.className = 'flyout op-slider';
  box.innerHTML = '<input type="range" min="0" max="100" step="1" aria-label="Opacity">';
  document.body.append(box);
  const r = anchor.getBoundingClientRect(), w = box.getBoundingClientRect().width;
  box.style.left = `${Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4))}px`;
  box.style.top = `${r.bottom + 2}px`;
  const range = box.querySelector('input');
  range.value = Math.round(currentStyle().opacity * 100);
  let first = true;
  range.addEventListener('input', () => {
    // The first move takes the undo step; the rest change the objects in place.
    setFade({ opacity: range.value / 100 }, first);
    first = false;
  });
  const away = (e) => { if (!box.contains(e.target) && e.target !== anchor) close(); };
  const key = (e) => { if (e.key === 'Escape' || e.key === 'Enter') close(); };
  const close = () => { box.remove(); window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', key, true); };
  setTimeout(() => { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', key, true); });
  range.focus();
}

// The Transparency panel: blend mode and opacity, and the opacity mask.
export function mountTransparency(root, { primary = false } = {}) {
  const id = idOf(primary);
  root.classList.add('transparency-panel', 'form');
  root.innerHTML = `<div class="row-full tp-line"><select data-k="blend"${id('p-blend')} aria-label="Blending mode" title="Blending Mode"></select>
      <span class="sub">Opacity:</span><span class="combo"><input type="text" inputmode="decimal" data-k="op"${id('t-op')} aria-label="Opacity"><button class="drop" data-k="slide" tabindex="-1" title="Opacity slider">${icon16('<path d="M6 4l4 4-4 4"/>')}</button></span></div>
    <div class="row-full tp-mask"><button class="small" data-k="mask" title="Make an opacity mask from the topmost selected object">Make Mask</button><button class="small" data-k="release" title="Release the opacity mask">Release</button></div>`;
  const q = (k) => part(root, k);
  q('blend').replaceChildren(...BLENDS.map((v) => new Option(blendName(v), v)));
  q('blend').addEventListener('change', (e) => setFade({ blend: e.target.value === 'normal' ? undefined : e.target.value }));
  bindOpacity(q('op'));
  q('slide').addEventListener('click', (e) => opacitySlider(e.currentTarget));
  q('mask').addEventListener('click', () => run('object.mask'));
  q('release').addEventListener('click', () => run('object.release-mask'));
  return (s = currentStyle()) => {
    const none = !ed.selection.size;
    setField(q('blend'), s.blend);
    setField(q('op'), `${Math.round(s.opacity * 100)}%`);
    q('blend').disabled = q('op').disabled = q('slide').disabled = none;
    q('mask').disabled = selectedObjects().length < 2;
    q('release').disabled = !selectedObjects().some((o) => o.mask);
  };
}
