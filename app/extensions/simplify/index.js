// Illustrator's path clean-up: Object > Path > Simplify… (fewer anchors,
// the shape kept, with a live preview), Object > Path > Average… (Ctrl+Alt+J:
// the selected anchors to their mean, across, up and down or both) and the
// Smooth tool in the Pencil's group (drag over a selected path to smooth
// that part; double-click it for Fidelity). It shadows the app's own Smooth
// tool, which has no options. The geometry is simplify-geometry.js.
//
// Only plain paths are worked: not type, pictures, meshes, clipping paths,
// the guides of repeats and envelopes, an envelope's contents or a graph.

import { ed, checkpoint, changed, selectedObjects, flash } from '/js/editor.js';
import { isLive, isArt, groupLooks } from '/js/doc.js';
import { subpaths, setSubpaths, bounds, pathData } from '/js/geometry.js';
import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { pencilCursor } from '/js/tools/common.js';
import { simplifyNodes, averageOf, averaged, smoothStretch } from './simplify-geometry.js';

const PATH = 'Object/Path';
const SMOOTH_ICON = '<path d="M4 20l1-4.5L16 4.5 19.5 8 8.5 19zM14 6.5l3.5 3.5"/><path d="M14 21c1.5-2 3-2 4 0s2.5 2 4 0"/>';

const sealed = (o) => o.groups?.some((g) => { const l = groupLooks.get(g); return l?.envelope || l?.graph; });
const workable = (o) => o.nodes?.length > 1 && !isLive(o) && !o.mesh && isArt(o) && !sealed(o);
const shapeOf = (o) => ({ nodes: o.nodes, subs: o.subs, closed: o.closed });
function putBack(o, s) {
  o.nodes = s.nodes;
  o.closed = s.closed;
  if (s.subs) o.subs = s.subs;
  else delete o.subs;
}

// ---------- Simplify ----------

let last = { curve: 50, angle: 135, straight: false, original: false };

// How far a path may stray at a slider setting: none at 100 (more points),
// 5% of its size at 0 (fewer).
const toleranceOf = (o, curve) => {
  const b = bounds(o);
  return Math.max(b.w, b.h, 1) * 0.05 * Math.pow((100 - curve) / 100, 3);
};

async function simplify() {
  const objs = selectedObjects().filter(workable);
  if (!objs.length) { flash('Select a path to simplify.'); return; }
  const kept = objs.map((o) => [o, shapeOf(o)]);
  const before = kept.reduce((n, [, s]) => n + s.nodes.length, 0);
  const original = kept.map(([, s]) => pathData(s)).join('');
  const apply = (v) => {
    let now = 0;
    for (const [o, s] of kept) {
      putBack(o, s);
      if (v.curve < 100) {
        const tolerance = toleranceOf(o, v.curve);
        setSubpaths(o, subpaths(o).map((p) => simplifyNodes(p.nodes, p.closed, { tolerance, angle: v.angle, straight: v.straight })));
      }
      now += o.nodes.length;
    }
    ed.ui.previewD = v.original ? original : null;
    changed();
    return `Original: ${before} pts   Current: ${now} pts`;
  };
  const note = apply(last);
  const v = await ask('Simplify', [
    { key: 'curve', label: 'Simplify Curve', value: last.curve, min: 0, max: 100, range: true },
    { key: 'angle', label: 'Corner Point Angle Threshold', value: last.angle, min: 0, max: 180, step: 1 },
    { key: 'straight', label: 'Convert to Straight Lines', value: last.straight, check: true },
    { key: 'original', label: 'Show Original', value: last.original, check: true },
  ], ['OK'], note, apply);
  for (const [o, s] of kept) putBack(o, s);
  ed.ui.previewD = null;
  if (v) {
    last = { curve: v.curve, angle: Math.max(0, Math.min(180, v.angle)), straight: v.straight, original: v.original };
    checkpoint();
    apply({ ...last, original: false });
    for (const [o] of kept) ed.anchors.delete(o.id);
  }
  changed();
}

// ---------- Average ----------

let axis = 'both';

async function average() {
  const objs = selectedObjects().filter(workable);
  const chosen = objs.some((o) => ed.anchors.get(o.id)?.size);
  const at = objs.flatMap((o) => {
    const set = ed.anchors.get(o.id);
    const idx = chosen ? [...(set || [])] : o.nodes.map((_, i) => i);
    return idx.filter((i) => i < o.nodes.length).map((i) => [o, i]);
  });
  if (at.length < 2) { flash('Select two or more anchor points to average.'); return; }
  const v = await ask('Average', [
    { key: 'axis', label: 'Axis', value: axis, options: [['h', 'Horizontal'], ['v', 'Vertical'], ['both', 'Both']] },
  ]);
  if (!v) return;
  axis = v.axis;
  const mean = averageOf(at.map(([o, i]) => o.nodes[i]));
  checkpoint();
  // New node lists, never changed in place: caches go by reference.
  for (const o of new Set(at.map(([o]) => o))) o.nodes = o.nodes.slice();
  for (const [o, i] of at) o.nodes[i] = averaged(o.nodes[i], mean, axis);
  changed();
}

// ---------- the Smooth tool ----------

const KEY = `${ID}.smooth`;
function fidelity() {
  try {
    const f = Number(JSON.parse(localStorage.getItem(KEY) || '{}').fidelity);
    return Number.isFinite(f) ? Math.max(0, Math.min(100, f)) : 50;
  } catch { return 50; }
}

// Whether (x, y) is within r of the segment a-b.
function nearSegment(a, b, r) {
  return (x, y) => {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t)) <= r;
  };
}

function smoothTool() {
  let trail = null;
  return {
    cursor: pencilCursor('smooth'),
    down(p) {
      if (!selectedObjects().some(workable)) {
        flash('Select a path to use the Smooth tool on.');
        trail = null;
        return;
      }
      trail = [p];
    },
    move(p) {
      if (!trail) return;
      trail.push(p);
      ed.ui.previewD = `M${trail.map((q) => `${q.x} ${q.y}`).join('L')}`;
      changed('overlay');
    },
    up() {
      const pts = trail;
      this.deactivate();
      if (!pts) return;
      const z = ed.view.zoom, f = fidelity() / 100;
      const reach = 8 / z, opts = { tolerance: (0.5 + 9.5 * f) / z, radius: (2 + 20 * f) / z };
      const parts = pts.length > 1 ? pts.slice(1).map((q, i) => nearSegment(pts[i], q, reach)) : [nearSegment(pts[0], pts[0], reach)];
      const near = (x, y) => parts.some((hit) => hit(x, y));
      const edits = [];
      for (const o of selectedObjects().filter(workable)) {
        let touched = false;
        const subs = subpaths(o).map((s) => {
          const r = smoothStretch(s.nodes, s.closed, near, opts);
          if (r) touched = true;
          return r || { nodes: s.nodes, closed: s.closed };
        });
        if (touched) edits.push([o, subs]);
      }
      if (!edits.length) return;
      checkpoint();
      for (const [o, subs] of edits) { setSubpaths(o, subs); ed.anchors.delete(o.id); }
      changed();
    },
    deactivate() {
      trail = null;
      ed.ui.previewD = null;
      changed('overlay');
    },
    async options() {
      const v = await ask('Smooth Tool Options', [
        { key: 'fidelity', label: 'Fidelity (Accurate to Smooth)', value: fidelity(), min: 0, max: 100, range: true },
      ]);
      if (v) localStorage.setItem(KEY, JSON.stringify({ fidelity: v.fidelity }));
    },
  };
}

export function activate(api) {
  api.commands.add('path.average', average, { label: '&Average…', menu: PATH, accelerator: 'CmdOrCtrl+Alt+J', after: 'object.join', dialog: true });
  api.commands.add('path.simplify', simplify, { label: 'Si&mplify…', menu: PATH, after: 'object.offset', dialog: true });
  api.tools.add({ id: 'smooth', name: 'Smooth Tool', icon: SMOOTH_ICON, slot: 'pencil', handlers: smoothTool() });
}
