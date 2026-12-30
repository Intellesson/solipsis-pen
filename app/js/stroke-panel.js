// The Stroke panel (Window > Stroke, Ctrl+F10), in Illustrator's
// order: Weight, Cap, Corner and Limit, Align Stroke, Dashed Line with its
// dash and gap fields, Arrowheads, Scale, Align, Profile. The same panel opens
// from the word Stroke in the Properties panel.

import { ed, changed, checkpoint, selectedObjects } from './editor.js';
import { DEFAULT_STYLE, isArt } from './doc.js';
import { subpaths } from './geometry.js';
import { PROFILES } from './width.js';
import { ARROWS } from './strokes.js';
import { currentStyle, setStyleCommitted } from './appearance.js';
import { part, idOf, setField, bindNumber, round, icon16 } from './fields.js';
import { popup } from './popup.js';

// Illustrator's list of weights, for the weight fields' dropdowns.
export const WEIGHTS = [0.25, 0.5, 0.75, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

// Buttons that each set one value of a style key, shown pressed when it is the current one.
const STROKE_BUTTONS = [['cap', 'cap'], ['join', 'join'], ['salign', 'strokeAlign'], ['dalign', 'dashAlign'], ['aalign', 'arrowAlign']];
let lastDash = [12];       // what Dashed Line turns back on, as in Illustrator
let scalesLinked = false;  // the link between the arrowhead scales

// ---------- stroke profile ----------

const PROFILE_NAMES = [['uniform', 'Uniform'], ['width-1', 'Width Profile 1'], ['taper-start', 'Taper Start'], ['taper-end', 'Taper End'], ['custom', 'Custom']];

// Selected paths that can have a variable width stroke.
const profiled = () => selectedObjects().filter((o) => !o.text && !o.image && o.nodes.length > 1);

function profileName(obj) {
  if (!obj?.widths?.length) return 'uniform';
  const same = Object.keys(PROFILES).find((k) => JSON.stringify(PROFILES[k]) === JSON.stringify(obj.widths));
  return same || 'custom';
}

// Sets a ready-made profile on the selected paths, or flips theirs end to end
// ('flip') or side to side ('across').
function setProfile(name) {
  const objs = profiled();
  if (!objs.length || name === 'custom') return;
  checkpoint();
  for (const o of objs) {
    if (name === 'flip') {
      if (o.widths) o.widths = o.widths.map((w) => ({ ...w, t: 1 - w.t })).reverse();
    } else if (name === 'across') {
      if (o.widths) o.widths = o.widths.map((w) => ({ ...w, l: w.r, r: w.l }));
    } else if (name === 'uniform') delete o.widths;
    else o.widths = structuredClone(PROFILES[name]);
  }
  changed();
}

const ic = (attrs, title, svg) => `<button class="ic" ${attrs} title="${title}">${icon16(svg)}</button>`;

// Builds the panel in root; primary: the Stroke panel itself (carries the ids).
export function mountStroke(root, { primary = false } = {}) {
  const id = idOf(primary);
  root.classList.add('stroke-panel', 'form');
  root.innerHTML = `
  <span class="lab">Weight:</span><div class="ctl"><span class="combo">
    <span class="stepper"><button data-k="up" tabindex="-1" title="Heavier">${icon16('<path d="M4 10l4-4 4 4"/>')}</button><button data-k="down" tabindex="-1" title="Lighter">${icon16('<path d="M4 6l4 4 4-4"/>')}</button></span>
    <input type="text" inputmode="decimal" data-k="sw"${id('s-weight')} aria-label="Stroke weight"><button class="drop" data-k="wdrop" tabindex="-1" title="Weights">${icon16('<path d="M4 6l4 4 4-4"/>')}</button></span></div>
  <span class="lab">Cap:</span><div class="ctl icons">
    ${ic('data-cap="butt"', 'Butt Cap', '<path d="M8 2v8M3 10h10"/><rect x="5" y="2" width="6" height="8" class="solid" stroke="none"/>')}
    ${ic('data-cap="round"', 'Round Cap', '<path d="M8 2v8M3 10h10"/><path d="M5 2v8h6V2" class="solid" stroke="none"/><path d="M5 10a3 3 0 0 0 6 0" class="solid" stroke="none"/>')}
    ${ic('data-cap="square"', 'Projecting Cap', '<path d="M8 2v8M3 10h10"/><rect x="5" y="2" width="6" height="11" class="solid" stroke="none"/>')}</div>
  <span class="lab">Corner:</span><div class="ctl icons">
    ${ic('data-join="miter"', 'Miter Join', '<path d="M2 14V2h12v4H6v8z" class="solid" stroke="none"/>')}
    ${ic('data-join="round"', 'Round Join', '<path d="M2 14V8a6 6 0 0 1 6-6h6v4H8a2 2 0 0 0-2 2v6z" class="solid" stroke="none"/>')}
    ${ic('data-join="bevel"', 'Bevel Join', '<path d="M2 14V6l4-4h8v4H6v8z" class="solid" stroke="none"/>')}
    <span class="sub">Limit:</span><input type="number" class="short" data-k="miter"${id('p-miter')} min="1" max="500" step="1" title="Miter limit"><span class="unit">x</span></div>
  <span class="lab">Align Stroke:</span><div class="ctl icons">
    ${ic('data-salign="center"', 'Align Stroke to Center', '<rect x="2" y="2" width="12" height="12" stroke-width="3" stroke-opacity=".55"/><rect x="2" y="2" width="12" height="12" stroke-width="1"/>')}
    ${ic('data-salign="inside"', 'Align Stroke to Inside', '<rect x="3.5" y="3.5" width="9" height="9" stroke-width="3" stroke-opacity=".55"/><rect x="2" y="2" width="12" height="12" stroke-width="1"/>')}
    ${ic('data-salign="outside"', 'Align Stroke to Outside', '<rect x="1.5" y="1.5" width="13" height="13" stroke-width="3" stroke-opacity=".55"/><rect x="3" y="3" width="10" height="10" stroke-width="1"/>')}</div>
  <div class="row-full dash-head"><label class="check"><input type="checkbox" data-k="dashed"${id('p-dashed')}> Dashed Line</label><span class="icons">
    ${ic('data-dalign="exact"', 'Preserves exact dash and gap lengths', '<path d="M2 14V2h12" stroke-dasharray="3 2.4"/>')}
    ${ic('data-dalign="corners"', 'Aligns dashes to corners and path ends, adjusting lengths to fit', '<path d="M2 14V2h12" stroke-dasharray="3 2.6" stroke-dashoffset="-1"/><path d="M2 5V2h3"/>')}</span></div>
  <div class="row-full dashes">
    ${[0, 1, 2, 3, 4, 5].map((i) => `<label><input type="text" inputmode="decimal" data-dash="${i}">${i % 2 ? 'gap' : 'dash'}</label>`).join('')}</div>
  <span class="lab">Arrowheads:</span><div class="ctl"><select data-k="astart"${id('p-arrow-start')} title="Arrowhead at the start of the path"></select><select data-k="aend"${id('p-arrow-end')} title="Arrowhead at the end of the path"></select>
    ${ic('data-k="aswap"', 'Swap start and end arrowheads', '<path d="M3 5h10l-3-3M13 11H3l3 3"/>')}</div>
  <span class="lab">Scale:</span><div class="ctl"><input type="number" class="short" data-k="sstart"${id('p-ascale-start')} min="1" max="1000" step="1" title="Arrowhead start scale"><span class="unit">%</span><input type="number" class="short" data-k="send"${id('p-ascale-end')} min="1" max="1000" step="1" title="Arrowhead end scale"><span class="unit">%</span>
    ${ic('data-k="slink"', 'Link start and end arrowhead scales', '<path d="M6.5 9.5l3-3M7 4.5l1.5-1.5a2.8 2.8 0 0 1 4 4L11 8.5M9 11.5L7.5 13a2.8 2.8 0 0 1-4-4L5 7.5"/>')}</div>
  <span class="lab">Align:</span><div class="ctl icons">
    ${ic('data-aalign="beyond"', 'Extend arrow tip beyond end of path', '<path d="M1 8h8"/><path d="M9 4l5 4-5 4z" class="solid" stroke="none"/><path d="M9 2v12" stroke-dasharray="1.5 1.5" stroke-width="1"/>')}
    ${ic('data-aalign="tip"', 'Place arrow tip at end of path', '<path d="M1 8h4"/><path d="M5 4l5 4-5 4z" class="solid" stroke="none"/><path d="M10 2v12" stroke-dasharray="1.5 1.5" stroke-width="1"/>')}</div>
  <span class="lab">Profile:</span><div class="ctl"><select data-k="profile"${id('p-profile')}></select>
    ${ic('data-k="pflip"', 'Flip Along', '<path d="M2 8h12M5 5L2 8l3 3M11 5l3 3-3 3"/>')}
    ${ic('data-k="pacross"', 'Flip Across', '<path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3"/>')}</div>`;

  const q = (k) => part(root, k);
  const dashFields = [...root.querySelectorAll('[data-dash]')];
  bindWeight(q('sw'), q('up'), q('down'), q('wdrop'));
  for (const [data, key] of STROKE_BUTTONS) {
    for (const b of root.querySelectorAll(`[data-${data}]`)) b.addEventListener('click', () => setStyleCommitted({ [key]: b.dataset[data] }));
  }
  bindNumber(q('miter'), (v) => setStyleCommitted({ miter: Math.min(500, Math.max(1, v)) }));
  q('dashed').addEventListener('change', (e) => {
    const { dash } = currentStyle();
    if (!e.target.checked && dash.some((v) => v > 0)) lastDash = dash;
    setStyleCommitted({ dash: e.target.checked ? [...lastDash] : [] });
  });
  // The dash pattern typed in the six fields, up to the first empty one.
  const typedDash = () => {
    const out = [];
    for (const el of dashFields) {
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) break;
      out.push(Math.max(0, v));
    }
    return out;
  };
  for (const el of dashFields) {
    el.addEventListener('change', () => {
      const dash = typedDash();
      if (dash.some((v) => v > 0)) lastDash = dash;
      setStyleCommitted({ dash: dash.some((v) => v > 0) ? dash : [] });
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  }
  const arrows = () => [new Option('None', 'none'), ...Object.entries(ARROWS).map(([k, a]) => new Option(a.label, k))];
  q('astart').replaceChildren(...arrows());
  q('aend').replaceChildren(...arrows());
  q('astart').addEventListener('change', (e) => setStyleCommitted({ arrowStart: e.target.value }));
  q('aend').addEventListener('change', (e) => setStyleCommitted({ arrowEnd: e.target.value }));
  q('aswap').addEventListener('click', () => {
    const s = currentStyle();
    setStyleCommitted({ arrowStart: s.arrowEnd, arrowEnd: s.arrowStart, arrowStartScale: s.arrowEndScale, arrowEndScale: s.arrowStartScale });
  });
  for (const [k, key, other] of [['sstart', 'arrowStartScale', 'arrowEndScale'], ['send', 'arrowEndScale', 'arrowStartScale']]) {
    bindNumber(q(k), (v) => {
      const n = Math.min(1000, Math.max(1, v));
      setStyleCommitted(scalesLinked ? { [key]: n, [other]: n } : { [key]: n });
    });
  }
  q('slink').addEventListener('click', () => {
    scalesLinked = !scalesLinked;
    const s = currentStyle();
    if (scalesLinked && s.arrowEndScale !== s.arrowStartScale) setStyleCommitted({ arrowEndScale: s.arrowStartScale });
    else changed('style');
  });
  q('profile').replaceChildren(...PROFILE_NAMES.map(([v, text]) => new Option(text, v)));
  q('profile').addEventListener('change', (e) => setProfile(e.target.value));
  q('pflip').addEventListener('click', () => setProfile('flip'));
  q('pacross').addEventListener('click', () => setProfile('across'));

  return (s = currentStyle()) => {
    setField(q('sw'), `${round(s.strokeWidth)} pt`);
    for (const [data, key] of STROKE_BUTTONS) {
      for (const b of root.querySelectorAll(`[data-${data}]`)) b.classList.toggle('active', b.dataset[data] === (s[key] ?? DEFAULT_STYLE[key]));
    }
    // Inside and outside only work on closed paths.
    const open = selectedObjects().some((o) => isArt(o) && !o.text && !o.image && subpaths(o).some((sp) => !sp.closed));
    for (const b of root.querySelectorAll('[data-salign="inside"], [data-salign="outside"]')) b.disabled = open;
    setField(q('miter'), round(s.miter));
    q('miter').disabled = s.join !== 'miter';
    const dashed = s.dash.some((v) => v > 0);
    q('dashed').checked = dashed;
    dashFields.forEach((el, i) => {
      setField(el, dashed && i < s.dash.length ? round(s.dash[i]) : '');
      el.disabled = !dashed;
    });
    for (const b of root.querySelectorAll('[data-dalign]')) b.disabled = !dashed;
    setField(q('astart'), s.arrowStart);
    setField(q('aend'), s.arrowEnd);
    setField(q('sstart'), round(s.arrowStartScale));
    setField(q('send'), round(s.arrowEndScale));
    q('slink').classList.toggle('active', scalesLinked);
    const shaped = profiled();
    setField(q('profile'), profileName(shaped[0]));
    q('profile').disabled = q('pflip').disabled = q('pacross').disabled = !shaped.length;
  };
}

// A stroke weight field with Illustrator's stepper and dropdown of weights.
// Shows "1 pt"; takes a number with or without the unit.
export function bindWeight(field, up, down, drop) {
  const set = (v) => setStyleCommitted({ strokeWidth: Math.max(0, Math.round(v * 1000) / 1000) });
  bindNumber(field, set);
  const step = (d) => {
    const w = currentStyle().strokeWidth;
    set(d > 0 ? Math.floor(w) + 1 : Math.max(0, Math.ceil(w) - 1));
  };
  up.addEventListener('click', () => step(1));
  down.addEventListener('click', () => step(-1));
  drop.addEventListener('click', () => {
    const r = field.getBoundingClientRect();
    popup(r.left, r.bottom + 2, WEIGHTS.map((w) => [`${w} pt`, () => set(w)]));
  });
}
