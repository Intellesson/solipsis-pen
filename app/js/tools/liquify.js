// The liquify tools, which reshape paths under a round brush as
// Illustrator's do. They work the selected paths, or with nothing selected
// whatever the brush touches.
//   Warp (Shift+R): pushes the outline along with the drag.
//   Twirl, Pucker, Bloat: swirl it, draw it to the centre, swell it out.
//   Scallop, Crystallize, Wrinkle: add arcs with cusps, spikes, or ripples.
// All but Warp keep working for as long as the button is held. Alt-drag
// resizes the brush; double-click the tool for its options.

import { ed, changed, checkpoint, selectedObjects, flash } from '../editor.js';
import { isLive } from '../doc.js';
import { subpaths, setSubpaths, splitSegment } from '../geometry.js';
import { editableObjects } from './common.js';
import { ask } from '../dialog.js';

const isPath = (o) => !isLive(o) && !o.image && !o.clip && o.nodes.length > 1;

// One brush for all seven, as in Illustrator: diameter in points, strength in
// percent.
const brush = { size: 100, intensity: 50 };
const TICK_MS = 33;

// Full strength at the centre of the brush, fading to nothing at its edge.
const falloff = (d, r) => (d >= r ? 0 : (1 - (d / r) ** 2) ** 2);

// ---------- adding points ----------

// Roughly how long segment a->b is.
function span(a, b) {
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  const hull = Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - a.ox, b.iy - a.oy) + Math.hypot(b.x - b.ix, b.y - b.iy);
  return (chord + hull) / 2;
}

// Whether segment a->b comes within r of c, going by the box round its points.
function reaches(a, b, c, r) {
  const dx = Math.max(Math.min(a.x, a.ox, b.ix, b.x) - c.x, 0, c.x - Math.max(a.x, a.ox, b.ix, b.x));
  const dy = Math.max(Math.min(a.y, a.oy, b.iy, b.y) - c.y, 0, c.y - Math.max(a.y, a.oy, b.iy, b.y));
  return dx * dx + dy * dy < r * r;
}

// A brush can only bend a path where it has points, so segments under the
// brush longer than `longest` are cut into pieces about `piece` long. The
// shape doesn't change. made(node, k, n) is told about each new point, the
// k-th of n pieces. The nodes passed in are changed (their handles shorten).
// Returns the new node list.
function refine(nodes, closed, c, r, longest, piece, made) {
  const count = closed ? nodes.length : nodes.length - 1;
  if (count < 1) return nodes;
  const out = [nodes[0]];
  for (let i = 0; i < count; i++) {
    let a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    // Even, so points alternate cleanly, and no more than 16 pieces a pass.
    const length = span(a, b);
    const n = length > longest && reaches(a, b, c, r) ? Math.min(16, Math.max(2, Math.round(length / piece / 2) * 2)) : 1;
    for (let k = 1; k < n; k++) {
      const [a2, mid, b2] = splitSegment(a, b, 1 / (n - k + 1));
      // splitSegment copies its ends; the lists here hold the originals.
      Object.assign(a, a2);
      Object.assign(b, b2);
      out.push(mid);
      made?.(mid, k, n);
      a = mid;
    }
    if (!(closed && i === count - 1)) out.push(b);
  }
  return out;
}

const moveNode = (n, dx, dy) => {
  n.x += dx; n.y += dy; n.ix += dx; n.iy += dy; n.ox += dx; n.oy += dy;
};
const retract = (n) => { n.ix = n.ox = n.x; n.iy = n.oy = n.y; };

// Gives node i smooth handles that follow the line between its neighbours.
function smoothen(nodes, closed, i) {
  const n = nodes[i], count = nodes.length;
  const p = nodes[i - 1] || (closed ? nodes[count - 1] : null), q = nodes[i + 1] || (closed ? nodes[0] : null);
  if (!p || !q) return;
  const dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy);
  if (l < 1e-9) return;
  const back = Math.hypot(n.x - p.x, n.y - p.y) / 3, on = Math.hypot(q.x - n.x, q.y - n.y) / 3;
  n.ix = n.x - dx / l * back; n.iy = n.y - dy / l * back;
  n.ox = n.x + dx / l * on; n.oy = n.y + dy / l * on;
}

// ---------- the tools ----------

let press = null;   // { at, timer, resize, saved }
// What each point added during a press is for: { smooth } keeps its handles
// flowing; the detail tools add { moves, share, side }.
let marks = new WeakMap();

// The paths the brush may change.
function targets() {
  const picked = selectedObjects().filter(isPath);
  return picked.length ? picked : editableObjects().filter(isPath);
}

// Applies one dab at c. each(nodes, closed) returns the reshaped nodes, or
// null if it changed nothing.
function dab(c, r, each) {
  let any = false;
  for (const obj of targets()) {
    // Most paths are nowhere near the brush.
    const N = obj.nodes, count = N.length;
    let near = false;
    for (let i = 0; i < count && !near; i++) near = reaches(N[i], N[(i + 1) % count], c, r);
    if (!near) continue;
    let touched = false;
    const subs = subpaths(obj).map((s) => {
      // Copies, so nothing changes before the undo point is taken.
      const copy = s.nodes.map((n) => {
        const c = { ...n }, mark = marks.get(n);
        if (mark) marks.set(c, mark);
        return c;
      });
      const nodes = each(copy, s.closed);
      if (nodes) touched = true;
      return { nodes: nodes || s.nodes, closed: s.closed };
    });
    if (!touched) continue;
    if (!any && !press.saved) {
      checkpoint();
      press.saved = true;
    }
    setSubpaths(obj, subs);
    any = true;
  }
  if (any) changed();
}

// A tool that bends what is under the brush: field(x, y, d, w) gives where a
// point at distance d from the centre, with brush strength w there, goes.
function bender(c, r, field) {
  return (nodes, closed) => {
    const before = nodes.length;
    const fine = refine(nodes, closed, c, r, r / 2, r / 4, (n) => marks.set(n, { smooth: true }));
    let moved = fine.length !== before;
    const at = (x, y) => {
      const d = Math.hypot(x - c.x, y - c.y);
      if (d >= r) return [x, y];
      moved = true;
      return field(x, y, d, falloff(d, r));
    };
    for (const n of fine) {
      [n.x, n.y] = at(n.x, n.y);
      [n.ix, n.iy] = at(n.ix, n.iy);
      [n.ox, n.oy] = at(n.ox, n.oy);
    }
    // Points added to a straight edge would leave it a zigzag.
    if (moved) fine.forEach((n, i) => { if (marks.get(n)?.smooth) smoothen(fine, closed, i); });
    return moved ? fine : null;
  };
}

// A tool that adds detail: new points under the brush take turns to move
// (shift gives each one's direction and distance) and to stay.
function detailer(c, r, shape, shift) {
  return (nodes, closed) => {
    const piece = Math.max(r / 5, 4 / ed.view.zoom);
    const before = nodes.length;
    const fine = refine(nodes, closed, c, r, piece * 2.5, piece, (n, k) => {
      const moves = k % 2 === 1;
      // Scallops are arcs between cusps; crystals are spikes between curves.
      const smooth = shape === 'scallop' ? moves : shape === 'crystallize' ? !moves : Math.random() < 0.5;
      marks.set(n, { moves, smooth, share: 0.5 + Math.random() * 0.5, side: Math.random() < 0.5 ? -1 : 1 });
      if (!smooth) retract(n);
    });
    let moved = fine.length !== before;
    for (const n of fine) {
      const mark = marks.get(n);
      if (!mark || (!mark.moves && shape !== 'wrinkle')) continue;
      const d = Math.hypot(n.x - c.x, n.y - c.y);
      if (d >= r) continue;
      const [dx, dy] = shift(n, d, falloff(d, r) * mark.share, mark);
      if (dx || dy) {
        moveNode(n, dx, dy);
        moved = true;
      }
    }
    if (moved) fine.forEach((n, i) => { if (marks.get(n)?.smooth) smoothen(fine, closed, i); });
    return moved ? fine : null;
  };
}

const strength = () => brush.intensity / 50;

const EFFECTS = {
  twirl: (c, r) => bender(c, r, (x, y, d, w) => {
    const a = -0.07 * strength() * w, cos = Math.cos(a), sin = Math.sin(a);
    return [c.x + (x - c.x) * cos - (y - c.y) * sin, c.y + (x - c.x) * sin + (y - c.y) * cos];
  }),
  pucker: (c, r) => bender(c, r, (x, y, d, w) => {
    const k = 1 - Math.min(0.9, 0.06 * strength() * w);
    return [c.x + (x - c.x) * k, c.y + (y - c.y) * k];
  }),
  bloat: (c, r) => bender(c, r, (x, y, d, w) => {
    if (d < 1e-6) return [x, y];
    // Outwards, but never past the edge of the brush.
    const k = Math.min(r / d, 1 + 0.09 * strength() * w);
    return [c.x + (x - c.x) * k, c.y + (y - c.y) * k];
  }),
  scallop: (c, r) => detailer(c, r, 'scallop', (n, d, w) => {
    const step = Math.min(d, 0.035 * strength() * r * w);
    return d < 1e-6 ? [0, 0] : [(c.x - n.x) / d * step, (c.y - n.y) / d * step];
  }),
  crystallize: (c, r) => detailer(c, r, 'crystallize', (n, d, w) => {
    const step = 0.035 * strength() * r * w;
    return d < 1e-6 ? [0, 0] : [(n.x - c.x) / d * step, (n.y - c.y) / d * step];
  }),
  // Illustrator's default wrinkles run up and down only.
  wrinkle: (c, r) => detailer(c, r, 'wrinkle', (n, d, w, mark) => [0, mark.side * 0.02 * strength() * r * w]),
};

const NAMES = { warp: 'Warp', twirl: 'Twirl', pucker: 'Pucker', bloat: 'Bloat', scallop: 'Scallop', crystallize: 'Crystallize', wrinkle: 'Wrinkle' };

function showBrush(p) {
  ed.ui.ring = { x: p.x, y: p.y, r: brush.size / 2 };
  changed('overlay');
}

function liquifyTool(kind) {
  const stop = () => {
    if (press?.timer) clearInterval(press.timer);
    press = null;
    marks = new WeakMap();
  };
  return {
    cursor: 'crosshair',

    down(p) {
      stop();
      if (p.alt) {
        press = { at: p, resize: brush.size };
        return;
      }
      if (!targets().length) {
        flash(`There is nothing here for the ${NAMES[kind]} tool to reshape.`);
        return;
      }
      press = { at: p, saved: false };
      if (kind === 'warp') return;
      const tick = () => dab(press.at, brush.size / 2, EFFECTS[kind](press.at, brush.size / 2));
      tick();
      press.timer = setInterval(tick, TICK_MS);
    },

    move(p) {
      if (press?.resize !== undefined) {
        // Out from where the drag began grows the brush, back shrinks it.
        const grow = Math.abs(p.x - press.at.x) > Math.abs(p.y - press.at.y) ? p.x - press.at.x : p.y - press.at.y;
        brush.size = Math.round(Math.max(2, Math.min(2000, press.resize + grow * 2)));
        showBrush(press.at);
        return;
      }
      if (press && kind === 'warp') {
        // A fast drag arrives as a few long jumps, so walk each one in short
        // steps or the brush would leap over what lies between.
        const from = press.at, r = brush.size / 2, k = Math.min(1, 0.7 * strength());
        const steps = Math.min(200, Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / (r / 3))));
        const dx = (p.x - from.x) / steps, dy = (p.y - from.y) / steps;
        for (let i = 0; i < steps && (dx || dy); i++) {
          const c = { x: from.x + dx * i, y: from.y + dy * i };
          dab(c, r, bender(c, r, (x, y, d, w) => [x + dx * w * k, y + dy * w * k]));
        }
      }
      if (press) press.at = p;
      showBrush(p);
    },

    up() {
      const resized = press?.resize !== undefined;
      stop();
      if (resized) flash(`Brush ${brush.size} pt`);
    },

    hover(p) { showBrush(p); },

    key(e) {
      if (e.key !== '[' && e.key !== ']') return false;
      const step = brush.size >= 20 ? Math.round(brush.size / 10) : 2;
      brush.size = Math.max(2, Math.min(2000, brush.size + (e.key === ']' ? step : -step)));
      if (ed.ui.ring) ed.ui.ring.r = brush.size / 2;
      changed('overlay');
      flash(`Brush ${brush.size} pt`);
      return true;
    },

    async options() {
      const v = await ask(`${NAMES[kind]} Tool Options`, [
        { key: 'size', label: 'Brush Size (pt)', value: brush.size, min: 2, max: 2000, step: 1 },
        { key: 'intensity', label: 'Intensity (%)', value: brush.intensity, min: 1, max: 100, step: 1 },
      ]);
      if (v) Object.assign(brush, { size: v.size, intensity: v.intensity });
    },

    deactivate() {
      stop();
      ed.ui.ring = null;
      changed('overlay');
    },
  };
}

export const warpTool = liquifyTool('warp');
export const twirlTool = liquifyTool('twirl');
export const puckerTool = liquifyTool('pucker');
export const bloatTool = liquifyTool('bloat');
export const scallopTool = liquifyTool('scallop');
export const crystallizeTool = liquifyTool('crystallize');
export const wrinkleTool = liquifyTool('wrinkle');
