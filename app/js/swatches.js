// Swatches (Window > Swatches), kept in the document as Illustrator
// keeps them. doc.swatches is a list of { name, color, ink? } (ink: the CMYK
// numbers, 0..1, which the swatch keeps whatever the document's ink table
// says) or { name, gradient: { kind, stops } }. [None] is always first and
// isn't stored. A document without the list has the default set, so the list
// is only written once it is changed; it is replaced, never changed in place
// (undo snapshots copy the document shallowly).
//
// Clicking a swatch applies it to the fill or stroke the well points at and
// picks it; New Swatch adds the current colour, Delete Swatch the picked one.
// The Properties panel's Fill and Stroke flyouts show the same grid.
// Extensions add kinds of swatch of their own after the list (registry
// swatchKinds: pattern swatches), each with its own thumbnail and click.

import { ed, changed, checkpoint, selectedObjects } from './editor.js';
import { isArt } from './doc.js';
export { cleanSwatches } from './doc.js';
import { isGradient } from './markup.js';
import { registerInk, plainHex, inkOf, hasInk } from './ink.js';
import { gradientAcross } from './tools/paint.js';
import { currentStyle, setStyle, setPaint, ramp } from './appearance.js';
import { part, esc, icon16 } from './fields.js';
import { swatchKinds } from './registry.js';

const grey = (v) => { const h = Math.round(v).toString(16).padStart(2, '0'); return { name: `R=${Math.round(v)} G=${Math.round(v)} B=${Math.round(v)}`, color: `#${h}${h}${h}` }; };

// Illustrator's RGB document swatches, shortened: white, black, the primaries,
// a run of greys and two gradients.
export const DEFAULT_SWATCHES = Object.freeze([
  { name: 'White', color: '#ffffff' },
  { name: 'Black', color: '#000000' },
  { name: 'RGB Red', color: '#ff0000' },
  { name: 'RGB Yellow', color: '#ffff00' },
  { name: 'RGB Green', color: '#00ff00' },
  { name: 'RGB Cyan', color: '#00ffff' },
  { name: 'RGB Blue', color: '#0000ff' },
  { name: 'RGB Magenta', color: '#ff00ff' },
  ...[26, 51, 77, 102, 128, 153, 179, 204, 230, 242].map(grey),
  { name: 'White, Black', gradient: { kind: 'linear', stops: [[0, '#ffffff', 1], [1, '#000000', 1]] } },
  { name: 'White, Black Radial', gradient: { kind: 'radial', stops: [[0, '#ffffff', 1], [1, '#000000', 1]] } },
]);

export const swatchesOf = (doc = ed.doc) => doc.swatches || DEFAULT_SWATCHES;

const pct = (v) => Math.round(v * 100);
const nameFor = (hex, ink) => (ink ? `C=${pct(ink[0])} M=${pct(ink[1])} Y=${pct(ink[2])} K=${pct(ink[3])}`
  : `R=${parseInt(hex.slice(1, 3), 16)} G=${parseInt(hex.slice(3, 5), 16)} B=${parseInt(hex.slice(5, 7), 16)}`);

let picked = -1;   // the swatch picked in the panel (view state), -1 for none

// Applies swatch i (-1 is [None]) to the fill or stroke the well points at.
export function applySwatch(i) {
  const list = swatchesOf(), sw = list[i];
  picked = i;
  if (i < 0 || !sw) {
    if (ed.selection.size) checkpoint();
    setStyle({ [ed.well]: 'none' });
    return;
  }
  if (sw.gradient) {
    if (!selectedObjects().some((o) => !o.image && isArt(o))) { changed('style'); return; }
    setPaint((p, o) => gradientAcross(o, sw.gradient.kind, sw.gradient.stops));
    return;
  }
  if (ed.selection.size) checkpoint();
  let hex;
  if (sw.ink) ({ hex, inks: ed.doc.inks } = registerInk(sw.ink, ed.doc));
  else hex = plainHex(sw.color, ed.doc);
  setStyle({ [ed.well]: hex });
}

// New Swatch: the colour or gradient the well points at.
export function newSwatch() {
  const p = currentStyle()[ed.well];
  if (p === 'none') return;
  const sw = isGradient(p) ? { name: `Gradient ${swatchesOf().filter((s) => s.gradient).length + 1}`, gradient: { kind: p.kind, stops: structuredClone(p.stops) } }
    : { name: nameFor(p, hasInk(p, ed.doc) && inkOf(p, ed.doc)), color: p, ...(hasInk(p, ed.doc) && { ink: inkOf(p, ed.doc) }) };
  checkpoint();
  ed.doc.swatches = [...swatchesOf(), sw];
  picked = ed.doc.swatches.length - 1;
  changed();
}

// Delete Swatch: the one picked.
export function deleteSwatch() {
  const list = swatchesOf();
  if (picked < 0 || picked >= list.length) return;
  checkpoint();
  ed.doc.swatches = list.filter((_, k) => k !== picked);
  picked = Math.min(picked, ed.doc.swatches.length - 1);
  changed();
}

export const swatchMenu = () => [['New Swatch', newSwatch], ['Delete Swatch', picked >= 0 && picked < swatchesOf().length ? deleteSwatch : null]];

const sameStops = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The swatch that matches a paint, for showing it picked.
function matching(list, p) {
  if (p === 'none') return -1;
  if (isGradient(p)) return list.findIndex((s) => s.gradient && s.gradient.kind === p.kind && sameStops(s.gradient.stops, p.stops));
  return list.findIndex((s) => s.color === p || (s.ink && hasInk(p, ed.doc) && sameStops(s.ink, inkOf(p, ed.doc))));
}

// The extensions' swatches: [[kind, [{ name, thumb, picked }]]].
function extraSwatches() {
  const out = [];
  for (const [kind, def] of swatchKinds.entries()) {
    try {
      const items = (def.items?.() || []).map((it) => ({ name: String(it.name || ''), thumb: String(it.thumb || ''), picked: !!it.picked }));
      if (items.length) out.push([kind, items]);
    } catch (err) { console.error(`The ${kind} swatches failed:`, err); }
  }
  return out;
}
function extraCall(el, what) {
  const fn = swatchKinds.get(el.dataset.xsw)?.[what];
  if (typeof fn === 'function') { try { fn(Number(el.dataset.xi)); } catch (err) { console.error(err); } }
}

// Builds the swatch grid in root. footer: New and Delete buttons under it.
export function mountSwatches(root, { footer = true } = {}) {
  root.classList.add('swatch-panel');
  root.innerHTML = `<div class="sw-grid" data-k="grid"></div>${footer ? `<div class="sw-foot">
    <button class="ic" data-k="new" title="New Swatch">${icon16('<rect x="2.5" y="2.5" width="11" height="11"/><path d="M8 5.5v5M5.5 8h5"/>')}</button>
    <button class="ic" data-k="del" title="Delete Swatch">${icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>')}</button></div>` : ''}`;
  const grid = part(root, 'grid');
  let key = '';
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sw]');
    if (b) { applySwatch(Number(b.dataset.sw)); return; }
    const x = e.target.closest('[data-xsw]');
    if (x) { picked = -1; extraCall(x, 'apply'); }
  });
  grid.addEventListener('dblclick', (e) => {
    const x = e.target.closest('[data-xsw]');
    if (x) extraCall(x, 'edit');
  });
  if (footer) {
    part(root, 'new').addEventListener('click', newSwatch);
    part(root, 'del').addEventListener('click', deleteSwatch);
  }
  return (s = currentStyle()) => {
    const list = swatchesOf(), p = s[ed.well];
    const at = matching(list, p);
    if (at >= 0 || p === 'none') picked = at;
    const extra = extraSwatches();
    const k = JSON.stringify([list, picked, extra]);
    if (k !== key) {
      key = k;
      grid.innerHTML = `<button class="sw none${picked === -1 && p === 'none' ? ' picked' : ''}" data-sw="-1" title="[None]"></button>`
        + list.map((sw, i) => `<button class="sw${sw.ink ? ' ink' : ''}${i === picked ? ' picked' : ''}" data-sw="${i}" title="${esc(sw.name)}" style="background:${sw.gradient ? ramp(sw.gradient.stops) : sw.color}"></button>`).join('')
        + extra.map(([kind, items]) => items.map((it, i) => `<button class="sw${it.picked ? ' picked' : ''}" data-xsw="${esc(kind)}" data-xi="${i}" title="${esc(it.name)}" style="background:${esc(it.thumb)};background-size:cover"></button>`).join('')).join('');
    }
    if (footer) part(root, 'del').disabled = !(picked >= 0 && picked < list.length);
  };
}
