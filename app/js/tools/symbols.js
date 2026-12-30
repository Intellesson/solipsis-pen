// The symbol tools. The symbol is the one picked in the Symbols panel
// (app/extensions/symbols-panel, through spraySource()), sprayed as linked
// instances; without one, whatever artwork was selected when the Symbol
// Sprayer (Shift+S) was first used, or the artwork Alt-clicked with it since.
//   Sprayer: sprays copies of the symbol for as long as the button is held.
//     They join the selected symbol set, or start a new one.
//   Shifter: drags the copies under the brush along.
//   Scruncher: draws them together (Alt: apart).
//   Sizer: grows them (Alt: shrinks).
//   Spinner: turns them clockwise (Alt: the other way).
//   Stainer: tints them with the current fill colour.
//   Screener: fades them (Alt: brings them back).
//   Styler: gives them the current fill and stroke.
// A symbol set is a group named 'Symbol Set' of groups, one per copy; the
// tools work the selected sets, or with none selected any set under the brush.
// [ and ] resize the brush; double-click a tool for its options.

import { ed, changed, checkpoint, select, selectedObjects, expandUnits, drawingLayer, insertObjects, flash } from '../editor.js';
import { findObject, cloneObjects, uid, groupLooks, eachObject } from '../doc.js';
import { bounds, unionBounds, transformNow, translate, scaleAbout, rotateAbout } from '../geometry.js';
import { applyStyle } from '../type.js';
import { ask } from '../dialog.js';
import { editableObjects, crossCursor } from './common.js';

const SET = 'Symbol Set';
const brush = { size: 120, intensity: 8, density: 5 };
const TICK_MS = 50;
const NAMES = {
  sprayer: 'Symbol Sprayer', shifter: 'Symbol Shifter', scruncher: 'Symbol Scruncher', sizer: 'Symbol Sizer',
  spinner: 'Symbol Spinner', stainer: 'Symbol Stainer', screener: 'Symbol Screener', styler: 'Symbol Styler',
};

let symbol = null;   // the artwork to spray, centred on 0, 0
// The Symbols panel's hook: a function giving null, or make(m, outer) giving
// the members of a new linked instance put in place by matrix m inside groups
// outer (its own instance group first).
let source = null;
export function spraySource(fn) { source = fn; return () => { if (source === fn) source = null; }; }

const falloff = (d, r) => (d >= r ? 0 : 1 - (d / r) ** 2);
const boxOf = (objs) => unionBounds(objs.map(bounds));
const setOf = (o) => o.groups?.find((g) => groupLooks.get(g)?.name === SET) ?? null;

// Takes objs as the symbol to spray.
function setSymbol(objs) {
  const copies = objs.map((o) => structuredClone(o));
  const b = boxOf(copies);
  for (const o of copies) transformNow(o, translate(-(b.x + b.w / 2), -(b.y + b.h / 2)));
  symbol = copies;
}

// The copies in symbol sets, each with its objects and middle: the selected
// sets if any are, else every set.
function copiesIn() {
  const chosen = new Set(selectedObjects().map(setOf).filter(Boolean));
  const found = new Map();
  for (const o of editableObjects()) {
    const at = o.groups ? o.groups.findIndex((g) => groupLooks.get(g)?.name === SET) : -1;
    if (at < 0 || at + 1 >= o.groups.length || (chosen.size && !chosen.has(o.groups[at]))) continue;
    const id = o.groups[at + 1];
    if (!found.has(id)) found.set(id, { objs: [] });
    found.get(id).objs.push(o);
  }
  for (const c of found.values()) {
    const b = boxOf(c.objs);
    c.x = b.x + b.w / 2;
    c.y = b.y + b.h / 2;
  }
  return [...found.values()];
}

// Adds one copy of the symbol at x, y to the set being sprayed.
// With a maker (the Symbols panel's), the copy is a linked instance.
function spray(s, x, y) {
  const last = s.set && [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(s.set)).pop();
  if (!last) { s.set = uid(); groupLooks.set(s.set, { name: SET }); }
  const outer = last ? last[0].groups.slice(0, last[0].groups.indexOf(s.set) + 1) : [s.set];
  let copies;
  if (s.make) copies = s.make([1, 0, 0, 1, x, y], outer);
  else {
    copies = cloneObjects(symbol);
    const inst = uid();
    groupLooks.set(inst, { name: 'Symbol' });
    for (const o of copies) { transformNow(o, translate(x, y)); o.groups = [...outer, inst, ...(o.groups || [])]; }
  }
  if (last) {
    const [o, layer] = last;
    layer.objects.splice(layer.objects.indexOf(o) + 1, 0, ...copies);
  } else insertObjects(s.layer, copies);
  s.ids.push(...copies.map((c) => c.id));
}

const hex = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null);
const mix = (a, b, t) => `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;

// What each tool does to the copies under the brush, once a tick. s is the
// press: { p (pointer now), dx, dy (how far it moved since the last tick) }.
const EFFECTS = {
  shifter(c, f, s) { for (const o of c.objs) transformNow(o, translate(s.dx * f, s.dy * f)); },
  scruncher(c, f, s) {
    const by = (s.p.alt ? -1 : 1) * 0.012 * brush.intensity * f;
    for (const o of c.objs) transformNow(o, translate((s.p.x - c.x) * by, (s.p.y - c.y) * by));
  },
  sizer(c, f, s) {
    const by = 1 + (s.p.alt ? -1 : 1) * 0.006 * brush.intensity * f;
    for (const o of c.objs) transformNow(o, scaleAbout(c.x, c.y, by, by));
  },
  spinner(c, f, s) {
    const by = (s.p.alt ? -1 : 1) * 0.008 * brush.intensity * f;
    for (const o of c.objs) transformNow(o, rotateAbout(c.x, c.y, by));
  },
  stainer(c, f) {
    const to = hex(ed.style.fill);
    if (!to) return;
    for (const o of c.objs) {
      const patch = {};
      for (const k of ['fill', 'stroke']) { const from = hex(o[k]); if (from) patch[k] = mix(from, to, Math.min(1, 0.02 * brush.intensity * f)); }
      applyStyle(o, patch);
    }
  },
  screener(c, f, s) {
    const by = 0.012 * brush.intensity * f;
    for (const o of c.objs) o.opacity = Math.max(0, Math.min(1, (o.opacity ?? 1) * (s.p.alt ? 1 + by * 2 : 1 - by) + (s.p.alt ? by / 4 : 0)));
  },
  styler(c, f) {
    if (f < 0.25) return;
    const { fill, stroke, strokeWidth } = ed.style;
    for (const o of c.objs) applyStyle(o, { fill, stroke, strokeWidth });
  },
};

function symbolTool(kind) {
  let press = null;   // { p, last, timer, began, ... }
  const ring = (p) => { ed.ui.ring = { x: p.x, y: p.y, r: brush.size / 2 }; changed('overlay'); };
  const begin = () => { if (!press.began) { checkpoint(); press.began = true; } };
  const tick = () => {
    if (!press) return;
    const { p } = press, r = brush.size / 2;
    if (kind === 'sprayer') {
      begin();
      // Scattered round the pointer, closer together the higher the density.
      const reach = r * (1 - brush.density / 12);
      for (let i = 0; i < Math.max(1, Math.round(brush.intensity / 6)); i++) {
        const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * reach;
        spray(press, p.x + Math.cos(a) * d, p.y + Math.sin(a) * d);
      }
      select(press.ids, false);
      changed();
      return;
    }
    press.dx = p.x - press.last.x;
    press.dy = p.y - press.last.y;
    press.last = p;
    if (kind === 'shifter' && !press.dx && !press.dy) return;
    let touched = false;
    for (const c of copiesIn()) {
      const f = falloff(Math.hypot(c.x - p.x, c.y - p.y), r);
      if (f <= 0) continue;
      begin();
      EFFECTS[kind](c, f, press);
      touched = true;
    }
    if (touched) changed();
  };
  return {
    cursor: crossCursor('spray'),

    down(p) {
      press = null;
      if (kind === 'sprayer') {
        // Alt-click picks the artwork to spray.
        const make = source?.() || null;
        const under = !make && p.alt && p.id ? expandUnits([p.id]).map((id) => findObject(ed.doc, id)?.obj).filter(Boolean) : null;
        if (under?.length) { setSymbol(under); flash('Symbol set. Drag to spray it.'); return; }
        const picked = selectedObjects();
        if (!make && !symbol && picked.length && !picked.some(setOf)) { setSymbol(picked); select([]); }
        if (!make && !symbol) { flash('Select the artwork to spray first, or Alt-click it with the Symbol Sprayer.'); return; }
        const layer = drawingLayer();
        if (!layer) return;
        const set = picked.map(setOf).find(Boolean) || null;
        press = { p, layer, set, make, ids: set ? [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(set)).map(([o]) => o.id) : [], began: false };
      } else {
        if (!copiesIn().length) { flash(`The ${NAMES[kind]} works on symbols sprayed with the Symbol Sprayer.`); return; }
        press = { p, last: p, began: false };
      }
      tick();
      press.timer = setInterval(tick, TICK_MS);
    },

    move(p) {
      ring(p);
      if (press) press.p = p;
    },

    up() {
      if (press) clearInterval(press.timer);
      press = null;
    },

    hover(p) { ring(p); },

    key(e) {
      if (e.key !== '[' && e.key !== ']') return false;
      const step = brush.size >= 20 ? Math.round(brush.size / 10) : 2;
      brush.size = Math.max(4, Math.min(2000, brush.size + (e.key === ']' ? step : -step)));
      if (ed.ui.ring) ed.ui.ring.r = brush.size / 2;
      changed('overlay');
      flash(`Brush ${brush.size} pt`);
      return true;
    },

    async options() {
      const v = await ask('Symbolism Tools Options', [
        { key: 'size', label: 'Diameter (pt)', value: brush.size, min: 4, max: 2000, step: 1 },
        { key: 'intensity', label: 'Intensity (1-10)', value: brush.intensity, min: 1, max: 10, step: 1 },
        { key: 'density', label: 'Symbol Set Density (1-10)', value: brush.density, min: 1, max: 10, step: 1 },
      ]);
      if (v) Object.assign(brush, { size: v.size, intensity: v.intensity, density: v.density });
    },

    deactivate() {
      if (press) clearInterval(press.timer);
      press = null;
      ed.ui.ring = null;
      changed('overlay');
    },
  };
}

export const symbolTools = Object.fromEntries(Object.keys(NAMES).map((kind) => [`symbol-${kind}`, symbolTool(kind)]));
