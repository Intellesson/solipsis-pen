// The look of the selection (fill, stroke, weight, opacity, blending,
// gradients) as the panels show it, and the functions that change it. The
// Properties panel, the colour well and the Color, Swatches, Stroke, Gradient
// and Transparency panels all go through these.

import { ed, changed, checkpoint, selectedObjects, selectedUnits, unitOf } from './editor.js';
import { groupLooks, isArt, styleOf, STYLE_KEYS, DEFAULT_STYLE } from './doc.js';
import { matrixOf, multiply, rotateAbout } from './geometry.js';
import { isGradient } from './markup.js';
import { gradientAcross } from './tools/paint.js';
import { applyStyle } from './type.js';
import { styleAt } from './runs.js';
import { restyleGroup } from './structure.js';
import { opened } from './layers-panel.js';

// The selection's style if anything is selected, else the style for new objects.
export function currentStyle() {
  const o = selectedObjects()[0];
  if (!o) return { ...ed.style, opacity: 1, blend: 'normal' };
  const art = selectedObjects().find(isArt) || o, g = selectedUnits().groups[0];
  const whole = g && unitOf(o) === g ? groupLooks.get(g) || {} : o;
  return { ...styleOf(art), ...(art.text && pickedLook(art)), opacity: whole.opacity ?? 1, blend: whole.blend || 'normal' };
}

// The look of the letters the Type tool has selected in obj, else of all of it.
export function pickedLook(obj) {
  const r = ed.ui.typing?.id === obj.id ? ed.ui.typing : null;
  const { fill, stroke, strokeWidth, ...font } = { ...styleAt(obj, r ? (r.to > r.from ? r.from : Math.max(0, r.from - 1)) : -1), ...r?.next };
  return r ? { fill, stroke, strokeWidth, font } : { font: obj.text };
}

// Opacity and blending act on a selected group as a whole. commit false
// leaves the undo step to the caller (a slider's later moves).
export function setFade(patch, commit = true) {
  if (!ed.selection.size) return;
  if (commit) checkpoint();
  const { groups, objs } = selectedUnits();
  for (const g of groups) { const to = restyleGroup(g, patch); if (opened.has(g)) opened.add(to); }
  for (const o of objs) if (isArt(o)) Object.assign(o, patch);
  changed();
}

// What is picked with a selection tool sets the look of what is drawn next,
// line ends and all, as the well shows it. Not what was only just drawn, whose
// tool may have taken the fill off, and not type or pictures.
let lastPicked = null;
export function followSelection() {
  const o = ed.selection.size ? selectedObjects().find(isArt) : null, id = o?.id ?? null;
  if (id === lastPicked) return;
  lastPicked = id;
  if (!o || o.text || o.image || !PICKERS.has(ed.tool)) return;
  const style = styleOf(o);
  // New shapes have no place for a gradient yet, so they start flat.
  ed.style = { ...style, fill: flat(style.fill), stroke: flat(style.stroke) };
}
const PICKERS = new Set(['select', 'direct', 'group-select', 'lasso', 'wand']);

// Sets style on the selection and on new objects. Call checkpoint() first if
// anything is selected (setStyleCommitted does both).
export function setStyle(patch) {
  for (const k of STYLE_KEYS) if (k in patch) ed.style[k] = patch[k];
  for (const o of selectedObjects()) if (isArt(o)) applyStyle(o, patch);
  changed('style');
}

export function setStyleCommitted(patch) {
  if (ed.selection.size) checkpoint();
  setStyle(patch);
}

export function toggleWell() {
  ed.well = ed.well === 'fill' ? 'stroke' : 'fill';
  changed('style');
}

export function swapColors() {
  const objs = selectedObjects();
  if (objs.length) checkpoint();
  for (const o of objs) if (isArt(o)) applyStyle(o, { fill: o.stroke, stroke: o.fill });
  if (objs[0]) { ed.style.fill = flat(objs[0].fill); ed.style.stroke = flat(objs[0].stroke); }
  else [ed.style.fill, ed.style.stroke] = [ed.style.stroke, ed.style.fill];
  changed('style');
}

export const defaultColors = () => setStyleCommitted({ ...DEFAULT_STYLE });
export const noneColor = () => setStyleCommitted({ [ed.well]: 'none' });

// The one colour that stands for a paint, for colour inputs and new shapes.
export const flat = (paint) => (isGradient(paint) ? paint.stops[0][1] : paint);

const hexByte = (a) => Math.round(a * 255).toString(16).padStart(2, '0');
export const ramp = (stops) => `linear-gradient(to right, ${stops.map(([o, c, a]) => `${c}${hexByte(a)} ${o * 100}%`).join(', ')})`;

// Shows a paint on a swatch element (class none draws the red slash).
export function paintSwatch(el, paint) {
  el.classList.toggle('none', paint === 'none');
  el.style.background = paint === 'none' ? '' : isGradient(paint) ? ramp(paint.stops) : paint;
}

// ---------- gradients ----------

// Changes the paint the colour well points at, object by object. commit
// false leaves the undo step to the caller.
export function setPaint(make, commit = true) {
  const objs = selectedObjects().filter((o) => !o.image && isArt(o));
  if (!objs.length) return;
  if (commit) checkpoint();
  for (const o of objs) {
    const look = { ...o, ...(o.text && pickedLook(o)) };
    applyStyle(o, { [ed.well]: make(look[ed.well], o) });
  }
  changed('style');
}

export const toGradient = (kind) => setPaint((p, o) => (isGradient(p) ? gradientAcross(o, kind, p.stops) : gradientAcross(o, kind)));
export const gradientColor = () => toGradient('linear');
export const solidColor = () => setPaint((p) => (p === 'none' ? '#000000' : flat(p)));

// The gradient stop being edited (the Gradient panel picks it; the Color
// panel edits its colour).
let stopIndex = 0;
export const stopAt = () => stopIndex;
export const pickStop = (i) => { stopIndex = i; };

export const currentGradient = () => {
  const p = currentStyle()[ed.well];
  return isGradient(p) ? p : null;
};

// fn changes a copy of the stops, and may return the one to edit next.
export function editStops(fn, commit = true) {
  const g = currentGradient();
  if (!g) return;
  const stops = structuredClone(g.stops);
  const picked = fn(stops) ?? stops[stopIndex];
  stops.sort((a, b) => a[0] - b[0]);
  stopIndex = Math.max(0, stops.indexOf(picked));
  setPaint((p) => (isGradient(p) ? { ...p, stops: structuredClone(stops) } : p), commit);
}

// Turns each gradient about its own centre.
export function setGradientAngle(degrees) {
  setPaint((p) => {
    if (!isGradient(p)) return p;
    const [a, b, , , e, f] = p.m;
    const turn = (-degrees * Math.PI) / 180 - Math.atan2(b, a);
    const centre = p.kind === 'radial' ? [e, f] : [e + a / 2, f + b / 2];
    return { ...p, m: multiply(matrixOf(rotateAbout(...centre, turn)), p.m) };
  });
}
