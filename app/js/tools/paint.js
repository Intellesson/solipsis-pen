// Gradient tool (G): drag across the selection to set where its
// gradient starts and ends. Eyedropper (I): click something to take its look;
// Alt-click to give it the current one. Letters highlighted with the Type tool
// are all it changes then, and on type it takes the look of the letter clicked.
// From type to type the font, size and paragraph settings go too.

import { ed, changed, checkpoint, selectedObjects, flash, expandUnits } from '../editor.js';
import { findObject, styleOf, isArt } from '../doc.js';
import { bounds } from '../geometry.js';
import { isGradient } from '../markup.js';
import { applyStyle, relayout, typeStyle } from '../type.js';
import { PAINT_KEYS, styleAt, styleAll, styleRange } from '../runs.js';
import { finishType, holdType, letterAt, typeHeld, typeText } from './type.js';
import { DROPPER_CURSOR, crossCursor, movedEnough, setHover } from './common.js';

const DEFAULT_STOPS = [[0, '#ffffff', 1], [1, '#000000', 1]];

// A gradient with these stops laid across obj: left to right, or from the centre out.
export function gradientAcross(obj, kind, stops = DEFAULT_STOPS) {
  const b = bounds(obj), w = b.w || 1, h = b.h || 1;
  const r = Math.max(w, h) / 2;
  const m = kind === 'radial' ? [r, 0, 0, r, b.x + w / 2, b.y + h / 2] : [w, 0, 0, w, b.x, b.y + h / 2];
  return { kind, m, stops: structuredClone(stops) };
}

let drag = null;
export const gradientTool = {
  cursor: crossCursor('gradient'),

  down(p) {
    if (!selectedObjects().some((o) => !o.image)) {
      flash('Select something to fill with a gradient first (V).');
      return;
    }
    drag = { start: p, moved: false };
  },

  move(p) {
    if (!drag) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      checkpoint();
    }
    const s = drag.start;
    let dx = p.x - s.x, dy = p.y - s.y;
    if (p.shift) {
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(dx, dy);
      dx = Math.cos(a) * l;
      dy = Math.sin(a) * l;
    }
    for (const o of selectedObjects()) {
      if (o.image) continue;
      const g = isGradient(o[ed.well]) ? o[ed.well] : { kind: 'linear', stops: DEFAULT_STOPS };
      o[ed.well] = { ...structuredClone(g), m: [dx, dy, -dy, dx, s.x, s.y] };
    }
    ed.ui.gradient = { from: s, to: { x: s.x + dx, y: s.y + dy } };
    changed('style');
  },

  up() {
    drag = null;
    ed.ui.gradient = null;
    changed('overlay');
  },

  deactivate() { this.up(); },
};

// o's look; at letter `at` of it, when that is given.
const paintAt = (o, at) => Object.fromEntries(Object.entries(styleAt(o, at)).filter(([k]) => PAINT_KEYS.includes(k)));
const look = (o, at = -1) => ({ ...styleOf(o), ...(o.text && at >= 0 && paintAt(o, at)), opacity: o.opacity });
// The letters highlighted in o, or null.
const lit = (o) => { const r = ed.ui.typing; return typeHeld() && r?.id === o.id && r.to > r.from ? r : null; };

// Type's settings, the letters' at `at` and the whole type's, with how much
// its letters are scaled, since the size taken is the one that is seen.
const LETTER_KEYS = ['family', 'style', 'size', 'tracking', 'shift', 'cs', 'ot'];
const WHOLE_KEYS = ['leading', 'align', 'ps', 'indentLeft', 'indentRight', 'indentFirst', 'spaceBefore', 'spaceAfter'];
const scaleOf = (o) => Math.hypot(o.text.m[2], o.text.m[3]) || 1;
function typeLook(o, at = 0) {
  if (!o?.text) return null;
  const own = styleAt(o, Math.max(0, at));
  return {
    letters: Object.fromEntries(LETTER_KEYS.map((k) => [k, own[k]])),
    whole: Object.fromEntries(WHOLE_KEYS.map((k) => [k, o.text[k]])),
    scale: scaleOf(o),
  };
}
const exact = (n) => Math.round(n * 1e4) / 1e4;
function giveType(o, from) {
  if (!from || !o.text) return;
  const by = from.scale / scaleOf(o), letters = { ...from.letters, size: exact(from.letters.size * by) };
  // A setting the other type has none of goes, if this one has it.
  for (const k of ['cs', 'ot']) if (letters[k] === undefined && (o.text[k] || o.text.runs?.some((r) => r[k]))) letters[k] = '';
  for (const k of LETTER_KEYS) if (letters[k] === undefined) delete letters[k];
  const r = lit(o);
  if (r && (r.from > 0 || r.to < o.text.content.length)) styleRange(o, r.from, r.to, letters);
  else {
    styleAll(o, letters);
    o.text = { ...o.text, ...from.whole, leading: exact((from.whole.leading || 0) * by) };
    for (const k of WHOLE_KEYS) if (o.text[k] === undefined) delete o.text[k];
  }
  relayout(o, true).then((ok) => { if (!ok) flash(`Could not load ${letters.family}.`); });
}

export const eyedropperTool = {
  cursor: DROPPER_CURSOR,

  down(p) {
    const letter = letterAt(p), obj = p.id ? findObject(ed.doc, p.id).obj : letter?.obj;
    if (!obj || obj.image) return;
    const at = letter?.obj === obj ? letter.at : -1, from = look(obj, at);
    if (p.alt) {
      checkpoint();
      const first = selectedObjects()[0];
      const style = first ? look(first, lit(first)?.from) : styleOf(ed.style), type = typeLook(first, lit(first)?.from);
      for (const id of expandUnits([obj.id])) {
        const o = findObject(ed.doc, id).obj;
        if (o.image || !isArt(o)) continue;
        applyStyle(o, refit(style, o));
        if (o !== first) giveType(o, type);
      }
    } else {
      const objs = selectedObjects().filter((o) => !o.image && isArt(o)), type = typeLook(obj, at);
      if (objs.length) checkpoint();
      for (const o of objs) {
        const style = refit(from, o);
        // The rest of a style (opacity, dashes) is the whole type's.
        applyStyle(o, lit(o) ? Object.fromEntries(PAINT_KEYS.map((k) => [k, style[k]])) : style);
        if (o !== obj || lit(o)) giveType(o, type);
      }
      // New type is made with it too.
      if (type) {
        const { family, style, size, tracking } = type.letters;
        Object.assign(typeStyle, { family, style, size, tracking, leading: type.whole.leading || 0, align: type.whole.align });
      }
      ed.style = styleOf(from);
      // New shapes have no place for a gradient yet, so they start flat.
      for (const k of ['fill', 'stroke']) if (isGradient(ed.style[k])) ed.style[k] = ed.style[k].stops[0][1];
    }
    changed('doc');
  },
  move() {},
  up() {},
  hover(p) { setHover(p.id); },

  // With letters highlighted, Delete takes those, not the whole type.
  key(e) {
    if (!typeHeld()) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') { typeText(''); return true; }
    if (e.key === 'Escape') { finishType(); return true; }
    return false;
  },

  // Back to a type tool: the letters are still highlighted, for more typing.
  deactivate(next) {
    if (!typeHeld()) return;
    if (/type$/.test(next || '') && next !== 'touch-type') holdType(false);
    else finishType();
  },
};

// A copied gradient is laid out again across its new owner.
function refit(style, obj) {
  const out = structuredClone(style);
  for (const k of ['fill', 'stroke']) if (isGradient(out[k])) out[k] = gradientAcross(obj, out[k].kind, out[k].stops);
  return out;
}
