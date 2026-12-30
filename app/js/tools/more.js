// More of Illustrator's tools. Group Selection picks one object, and
// each further click on it takes in the next group out. Magic Wand (Y) picks
// everything filled like what was clicked. Lasso (Q) picks the anchors inside
// a freehand loop. Eraser (Shift+E) rubs out filled shapes, and the Knife
// cuts them apart along a line. Measure shows the
// distance and angle between two points. Shift adds, Alt takes away.

import { ed, changed, checkpoint, select, selectedObjects, flash, expandUnits } from '../editor.js';
import { withoutLoneShades } from '../shades.js';
import { findObject, isLive } from '../doc.js';
import { translate, snap45 } from '../geometry.js';
import { erase, knife } from '../paths.js';
import { makeBlend, blendOptions } from '../structure.js';
import { movedEnough, rectFrom, editableObjects, setHover, setCursor, circleCursor, directCursor, crossCursor, WAND_CURSOR, LASSO_CURSOR, KNIFE_CURSOR } from './common.js';
import { geometrySnapshot, transformFrom } from './select.js';
import { intersectsRect } from '../geometry.js';

// ---------- Group Selection ----------

let pick = null;   // { id, depth }: the last object clicked, and how many groups out
let drag = null;

const membersOf = (group) => editableObjects().filter((o) => o.groups?.includes(group)).map((o) => o.id);

export const groupSelectTool = {
  cursor: directCursor('+'),

  down(p) {
    const obj = p.id && editableObjects().find((o) => o.id === p.id);
    if (!obj) {
      if (!p.shift) select([]);
      pick = null;
      drag = { mode: 'marquee', start: p, moved: false };
      return;
    }
    if (p.shift && ed.selection.has(obj.id)) {
      ed.selection.delete(obj.id);
      changed('selection');
      drag = null;
      return;
    }
    // A second click on what is already picked reaches one group further out.
    const again = pick?.id === obj.id && ed.selection.has(obj.id);
    const levels = obj.groups?.length || 0;
    pick = { id: obj.id, depth: again ? Math.min(levels, pick.depth + 1) : 0 };
    const group = pick.depth ? obj.groups[levels - pick.depth] : null;
    select(group ? membersOf(group) : [obj.id], p.shift || again);
    drag = { mode: 'move', start: p, moved: false };
  },

  move(p) {
    if (!drag) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      if (drag.mode === 'move') {
        checkpoint();
        drag.orig = geometrySnapshot();
      }
    }
    if (drag.mode === 'marquee') {
      ed.ui.marquee = rectFrom(drag.start, p);
      changed('overlay');
      return;
    }
    let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    transformFrom(drag.orig, translate(dx, dy));
  },

  up() {
    if (drag?.mode === 'marquee' && drag.moved) {
      const r = ed.ui.marquee;
      select(withoutLoneShades(ed.doc, editableObjects().filter((o) => intersectsRect(o, r))).map((o) => o.id), true);
    }
    ed.ui.marquee = null;
    drag = null;
    changed('overlay');
  },

  hover(p) { setHover(p.id); },

  deactivate() {
    drag = null;
    ed.ui.marquee = null;
  },
};

// ---------- Magic Wand ----------

const TOLERANCE = 32;   // per colour channel, out of 255, as Illustrator's default
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function alike(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return JSON.stringify(a) === JSON.stringify(b);
  if (a === 'none' || b === 'none') return a === b;
  const x = rgb(a), y = rgb(b);
  return x.every((v, i) => Math.abs(v - y[i]) <= TOLERANCE);
}

export const magicWandTool = {
  cursor: WAND_CURSOR,

  down(p) {
    const obj = p.id && findObject(ed.doc, p.id)?.obj;
    if (!obj) {
      if (!p.shift && !p.alt) select([]);
      return;
    }
    // Paths without a fill go by their stroke instead.
    const key = obj.fill === 'none' ? 'stroke' : 'fill';
    const same = editableObjects().filter((o) => !o.clip && !o.image && alike(o[key], obj[key])).map((o) => o.id);
    if (p.alt) {
      for (const id of same) ed.selection.delete(id);
      changed('selection');
    } else select(same, p.shift);
  },
  move() {},
  up() {},
  hover(p) { setHover(p.id); },
};

// ---------- Lasso ----------

let loop = null;   // the points of the lasso so far

// Whether (x, y) lies inside the polygon pts.
function inside(pts, x, y) {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

export const lassoTool = {
  cursor: LASSO_CURSOR,

  down(p) { loop = { pts: [p], mods: p }; },

  move(p) {
    if (!loop) return;
    loop.pts.push(p);
    ed.ui.previewD = `M${loop.pts.map((q) => `${q.x} ${q.y}`).join('L')}Z`;
    changed('overlay');
  },

  up() {
    const l = loop;
    this.deactivate();
    if (!l) return;
    const { pts, mods } = l;
    if (!pts.some((q) => movedEnough(q, pts[0]))) {
      if (!mods.shift && !mods.alt) select([]);
      return;
    }
    if (!mods.shift && !mods.alt) ed.anchors.clear();
    for (const o of editableObjects()) {
      const hits = o.nodes.map((n, i) => (inside(pts, n.x, n.y) ? i : -1)).filter((i) => i >= 0);
      if (!hits.length) continue;
      // Type and pictures are picked whole.
      const all = isLive(o) ? o.nodes.map((_, i) => i) : hits;
      const set = ed.anchors.get(o.id) || new Set();
      for (const i of all) if (mods.alt) set.delete(i); else set.add(i);
      ed.anchors.set(o.id, set);
    }
    ed.selection.clear();
    for (const [id, set] of ed.anchors) {
      if (set.size) ed.selection.add(id);
      else ed.anchors.delete(id);
    }
    changed('selection');
  },

  deactivate() {
    loop = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};

// ---------- Eraser ----------

const ERASER_SIZE = 10;   // diameter in points, Illustrator's default
let rub = null;

// As large as it rubs; past the largest a cursor can be, a ring on the canvas.
function sized(p) {
  const c = circleCursor(ERASER_SIZE * ed.view.zoom);
  setCursor(c.cursor);
  ed.ui.ring = c.whole ? null : { x: p.x, y: p.y, r: ERASER_SIZE / 2 };
  if (ed.ui.ring) changed('overlay');
}

export const eraserTool = {
  get cursor() { return circleCursor(ERASER_SIZE * ed.view.zoom).cursor; },

  hover: sized,

  down(p) { rub = [p]; },

  move(p) {
    if (!rub) return;
    rub.push(p);
    sized(p);
    ed.ui.eraser = { pts: rub.map((q) => [q.x, q.y]), size: ERASER_SIZE };
    changed('overlay');
  },

  up(p) {
    const pts = rub;
    this.deactivate();
    if (!pts) return;
    if (pts.length === 1) pts.push({ ...p, x: p.x + 0.01 });
    // With nothing selected, everything under the eraser is fair game.
    const targets = selectedObjects().length ? selectedObjects() : editableObjects();
    if (!erase(pts, ERASER_SIZE, targets.filter((o) => !isLive(o) && !o.clip && o.nodes.length > 1))) flash('Nothing to erase there.');
  },

  key(e) {
    if (e.key !== '[' && e.key !== ']') return false;
    flash('The eraser is 10 pt across.');
    return true;
  },

  deactivate() {
    rub = null;
    ed.ui.eraser = null;
    ed.ui.ring = null;
    changed('overlay');
  },
};

// ---------- Knife ----------

let cut = null;

// Knife: drag through filled or closed shapes to cut them apart along the
// line. Alt-drag cuts in a straight line (Alt+Shift: at 45 degrees). With
// something selected only that is cut, otherwise everything the line crosses.
export const knifeTool = {
  cursor: KNIFE_CURSOR,

  down(p) { cut = { pts: [p], straight: false }; },

  move(p) {
    if (!cut) return;
    cut.straight = p.alt;
    if (p.alt) {
      const a = cut.pts[0];
      let dx = p.x - a.x, dy = p.y - a.y;
      if (p.shift) [dx, dy] = snap45(dx, dy);
      cut.end = { x: a.x + dx, y: a.y + dy };
    } else cut.pts.push(p);
    const line = cut.straight ? [cut.pts[0], cut.end] : cut.pts;
    ed.ui.previewD = `M${line.map((q) => `${q.x} ${q.y}`).join('L')}`;
    changed('overlay');
  },

  up() {
    const c = cut;
    this.deactivate();
    if (!c || (!c.straight && c.pts.length < 2)) return;
    const pts = c.straight ? [c.pts[0], c.end] : c.pts;
    const targets = selectedObjects().length ? selectedObjects() : editableObjects();
    const ok = knife(pts, targets.filter((o) => !isLive(o) && !o.clip && !o.image && o.nodes.length > 1), c.straight ? 0 : 2 / ed.view.zoom);
    if (!ok) flash('The knife cuts filled or closed shapes, right across them.');
  },

  deactivate() {
    cut = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};

// ---------- Blend ----------

let blendFrom = null;

// Blend tool (W): click one object, then another, to blend them. Double-click
// the tool for Blend Options.
export const blendTool = {
  cursor: crossCursor('blend'),

  down(p) {
    const obj = p.id && findObject(ed.doc, p.id)?.obj;
    if (!obj) {
      blendFrom = null;
      return;
    }
    if (!blendFrom || blendFrom === obj.id) {
      blendFrom = obj.id;
      flash('Now click the object to blend it with.');
      return;
    }
    select([blendFrom, obj.id].flatMap((id) => expandUnits([id])));
    blendFrom = null;
    makeBlend();
  },
  move() {},
  up() {},
  hover(p) { setHover(p.id); },
  options: () => blendOptions(),
  deactivate() { blendFrom = null; },
};

// ---------- Measure ----------

let from = null;
export const measureTool = {
  cursor: crossCursor('measure'),
  down(p) { from = p; },
  move(p) {
    if (!from) return;
    let dx = p.x - from.x, dy = p.y - from.y;
    if (p.shift) [dx, dy] = snap45(dx, dy);
    ed.ui.previewD = `M${from.x} ${from.y}L${from.x + dx} ${from.y + dy}`;
    const angle = Math.round((Math.atan2(-dy, dx) * 1800) / Math.PI) / 10;
    const r = (v) => Math.round(v * 100) / 100;
    flash(`D ${r(Math.hypot(dx, dy))} pt   W ${r(Math.abs(dx))}   H ${r(Math.abs(dy))}   Angle ${angle}°`);
    changed('overlay');
  },
  up() {
    from = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};
