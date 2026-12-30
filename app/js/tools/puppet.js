// Puppet Warp and Intertwine.
// Puppet Warp: click the selected artwork to drop pins, then drag a pin: the
// artwork bends to follow while the other pins hold it. Alt-click or Delete
// removes a pin. Unlike Illustrator's, the warp isn't kept live: the pins go
// when the tool is put down or something else is selected, and the artwork
// stays as it was bent.
// Intertwine: draw a loop round the place where two objects cross to bring the
// lower one over the upper one there. Looping the same place again swaps them
// back. The piece on top is a clipped copy in a group named Intertwine.

import { ed, changed, checkpoint, select, selectedObjects, expandUnits, flash } from '../editor.js';
import { findObject, isLive, cloneObjects, newPath, uid, groupLooks, DEFAULT_STYLE } from '../doc.js';
import { subpaths, setSubpaths, splitSegment, mapNodes, bounds, unionBounds, flatten, pointInPolygon, node } from '../geometry.js';
import { movedEnough, editableObjects, PIN_CURSOR, LASSO_CURSOR } from './common.js';
import { nearScreen, HIT } from './pathedit.js';

// ---------- Puppet Warp ----------

const isPath = (o) => !isLive(o) && !o.image && o.nodes.length > 1;
let rig = null;    // { orig: Map id -> subpaths before any pin moved, pins: [{ fx, fy, x, y }], picked, version }
let pull = null;   // the pin being dragged

// Cuts long segments into short ones, so there are points for the warp to
// move; the shape stays the same.
function refined(list, piece) {
  return list.map(({ nodes, closed }) => {
    const src = nodes.map((n) => ({ ...n })), out = [src[0]];
    const count = closed ? src.length : src.length - 1;
    for (let i = 0; i < count; i++) {
      let a = out[out.length - 1];
      const b = src[(i + 1) % src.length];
      const length = (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - a.ox, b.iy - a.oy) + Math.hypot(b.x - b.ix, b.y - b.iy)) / 2;
      const n = Math.min(24, Math.max(1, Math.round(length / piece)));
      for (let k = 1; k < n; k++) {
        const [a2, mid, b2] = splitSegment(a, b, 1 / (n - k + 1));
        Object.assign(a, a2);
        Object.assign(b, b2);
        out.push(mid);
        a = mid;
      }
      if (i + 1 < src.length) out.push(b);
    }
    return { nodes: out, closed };
  });
}

// Where the pins carry point (x, y): each pin pulls harder the nearer it is,
// and the points round about turn and move together without stretching
// (moving least squares, rigid).
function warp(pins) {
  return (x, y) => {
    let sum = 0, px = 0, py = 0, qx = 0, qy = 0;
    const w = pins.map((p) => {
      const d2 = (p.fx - x) ** 2 + (p.fy - y) ** 2;
      return d2 < 1e-9 ? -1 : 1 / d2;
    });
    const on = w.indexOf(-1);
    if (on >= 0) return [pins[on].x, pins[on].y];
    pins.forEach((p, i) => { sum += w[i]; px += w[i] * p.fx; py += w[i] * p.fy; qx += w[i] * p.x; qy += w[i] * p.y; });
    px /= sum; py /= sum; qx /= sum; qy /= sum;
    let dot = 0, cross = 0;
    pins.forEach((p, i) => {
      const ax = p.fx - px, ay = p.fy - py, bx = p.x - qx, by = p.y - qy;
      dot += w[i] * (ax * bx + ay * by);
      cross += w[i] * (ax * by - ay * bx);
    });
    const len = Math.hypot(dot, cross), cos = len > 1e-12 ? dot / len : 1, sin = len > 1e-12 ? cross / len : 0;
    const vx = x - px, vy = y - py;
    return [qx + vx * cos - vy * sin, qy + vx * sin + vy * cos];
  };
}

function showPins() {
  ed.ui.touch = rig && rig.pins.length ? { d: '', grips: rig.pins.map((p, i) => ({ x: p.x, y: p.y, round: true, sel: i === rig.picked })) } : null;
  changed('overlay');
}

// The rig is only good while the document is as the tool left it: an undo, or
// a change made some other way, drops the pins.
function current() {
  if (rig && (rig.version !== ed.version || [...rig.orig.keys()].some((id) => !ed.selection.has(id) || !findObject(ed.doc, id)))) rig = null;
  return rig;
}

function bend() {
  const fn = warp(rig.pins);
  for (const [id, list] of rig.orig) {
    const obj = findObject(ed.doc, id)?.obj;
    if (obj) setSubpaths(obj, list.map((s) => ({ nodes: mapNodes(s.nodes, fn), closed: s.closed })));
  }
  changed();
}

export const puppetTool = {
  cursor: PIN_CURSOR,

  down(p) {
    pull = null;
    if (!current() && p.id && !ed.selection.has(p.id)) select(expandUnits([p.id]));
    const objs = selectedObjects().filter(isPath);
    if (!objs.length) { flash('Select the paths to warp, then click them to add pins.'); showPins(); return; }
    if (!current()) {
      // The first pin: give the paths enough points to bend.
      checkpoint();
      const all = unionBounds(objs.map(bounds)), piece = Math.max(4, Math.hypot(all.w, all.h) / 40);
      rig = { orig: new Map(), pins: [], picked: -1, version: ed.version };
      for (const o of objs) {
        const list = refined(subpaths(o), piece);
        setSubpaths(o, list);
        rig.orig.set(o.id, list.map((s) => ({ nodes: s.nodes.map((n) => ({ ...n })), closed: s.closed })));
      }
    }
    let at = rig.pins.findIndex((pin) => nearScreen(p, pin.x, pin.y, HIT + 2));
    if (at >= 0 && p.alt) {
      this.remove(at);
      return;
    }
    if (at < 0) {
      // A new pin holds the artwork where it is now: its rest position is the
      // point that the pins already there have carried to here.
      rig.pins.push({ fx: p.x, fy: p.y, x: p.x, y: p.y });
      at = rig.pins.length - 1;
      if (rig.pins.length > 1) this.rebase();
    }
    rig.picked = at;
    pull = { at, start: p, from: { x: rig.pins[at].x, y: rig.pins[at].y }, moved: false };
    showPins();
  },

  // Takes the artwork as it is now for the rest shape, so pins added later
  // start from what is on screen.
  rebase() {
    for (const id of rig.orig.keys()) {
      const obj = findObject(ed.doc, id)?.obj;
      if (obj) rig.orig.set(id, subpaths(obj).map((s) => ({ nodes: s.nodes.map((n) => ({ ...n })), closed: s.closed })));
    }
    for (const pin of rig.pins) { pin.fx = pin.x; pin.fy = pin.y; }
  },

  remove(at) {
    checkpoint();
    rig.version = ed.version;
    this.rebase();
    rig.pins.splice(at, 1);
    rig.picked = -1;
    showPins();
  },

  move(p) {
    if (!pull || !current()) return;
    if (!pull.moved) {
      if (!movedEnough(p, pull.start)) return;
      pull.moved = true;
      checkpoint();
      rig.version = ed.version;
    }
    const pin = rig.pins[pull.at];
    pin.x = pull.from.x + (p.x - pull.start.x);
    pin.y = pull.from.y + (p.y - pull.start.y);
    bend();
    showPins();
  },

  up() { pull = null; },

  hover() {
    if (rig && !current()) showPins();
  },

  key(e) {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || !current() || rig.picked < 0) return false;
    this.remove(rig.picked);
    return true;
  },

  deactivate() {
    rig = pull = null;
    ed.ui.touch = null;
    changed('overlay');
  },
};

// ---------- Intertwine ----------

let loop = null;

// Whether obj shows inside the loop: part of its outline is in there, or it
// is filled and the loop is inside it.
function under(obj, pts) {
  if (obj.nodes.length < 2) return false;
  const outline = subpaths(obj).map((s) => flatten({ nodes: s.nodes, closed: s.closed }, 24));
  if (outline.some((line) => line.some((q) => pointInPolygon(q, pts)))) return true;
  if (obj.fill === 'none') return false;
  return pts.some((q) => outline.reduce((inside, line) => inside !== pointInPolygon(q, line), false));
}

export const intertwineTool = {
  cursor: LASSO_CURSOR,

  down(p) { loop = { pts: [p] }; },

  move(p) {
    if (!loop) return;
    loop.pts.push(p);
    ed.ui.previewD = `M${loop.pts.map((q) => `${q.x} ${q.y}`).join('L')}Z`;
    changed('overlay');
  },

  up() {
    const l = loop;
    this.deactivate();
    if (!l || l.pts.length < 3 || !l.pts.some((q) => movedEnough(q, l.pts[0]))) { flash('Draw a loop round the place where two objects cross.'); return; }
    // Topmost first. The two that meet in the loop: what is on top there, and
    // the next thing down that isn't part of the same object.
    const there = editableObjects().filter((o) => !o.clip && under(o, l.pts));
    const unit = (o) => expandUnits([o.id]).sort().join();
    const top = there[0], below = top && there.find((o) => unit(o) !== unit(top));
    if (!below) { flash('Nothing crosses inside that loop.'); return; }
    checkpoint();
    // The lower object, whole, copied to just above the upper one and clipped
    // to the loop.
    const ids = new Set(expandUnits([below.id]));
    const members = [...ed.doc.layers.flatMap((layer) => layer.objects)].filter((o) => ids.has(o.id));
    const g = uid();
    groupLooks.set(g, { name: 'Intertwine' });
    const copies = cloneObjects(members);
    const clip = newPath(l.pts.map((q) => node(q.x, q.y)), true, { ...DEFAULT_STYLE, fill: 'none', stroke: 'none' }, 'Clipping Path');
    clip.clip = true;
    // Inside whatever groups the upper object's unit is in, so it stays put.
    for (const o of [...copies, clip]) o.groups = [g, ...(o === clip ? [] : o.groups || [])];
    const topIds = new Set(expandUnits([top.id]));
    const f = findObject(ed.doc, top.id);
    const at = f.layer.objects.findLastIndex((o) => topIds.has(o.id));
    f.layer.objects.splice(at + 1, 0, ...copies, clip);
    select([]);
    changed();
  },

  deactivate() {
    loop = null;
    ed.ui.previewD = null;
    changed('overlay');
  },
};
