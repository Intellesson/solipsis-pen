// Hit testing and anchor edits shared by the path-editing tools
// (Direct Selection, Pen, Curvature, Anchor Point, Add/Delete Anchor).

import { ed, changed, checkpoint, select } from '../editor.js';
import { seeThrough } from '../hit.js';
import { findObject, isLive } from '../doc.js';
import {
  node, pointAt, splitSegment, reshapeSegment, curvatureHandles, isSmooth, isStraight, offsetNode, snap45,
  nextIndex, prevIndex, subAt, insertNodeAfter, removeNodesAt,
} from '../geometry.js';
import { toScreen } from '../view.js';
import { hiddenByEnvelope } from '../envelope.js';

export const HIT = 5;   // screen px

export function nearScreen(p, x, y, r = HIT) {
  const s = toScreen(x, y);
  return Math.hypot(p.sx - s.x, p.sy - s.y) <= r;
}

// First anchor under p, searching objs in order: { obj, idx } or null.
export function anchorAt(p, objs) {
  for (const obj of objs) {
    if (isLive(obj)) continue;
    const idx = obj.nodes.findIndex((n) => nearScreen(p, n.x, n.y));
    if (idx >= 0) return { obj, idx };
  }
  return null;
}

// Closest point on obj's outline to p: { seg, t, dist } with dist in screen px.
// reach: how far off (screen px) is of interest; segments further are passed over.
export function nearestOnPath(obj, p, reach = Infinity) {
  const far = reach / ed.view.zoom;
  const away = (a, b) => p.x < Math.min(a.x, a.ox, b.ix, b.x) - far || p.x > Math.max(a.x, a.ox, b.ix, b.x) + far
    || p.y < Math.min(a.y, a.oy, b.iy, b.y) - far || p.y > Math.max(a.y, a.oy, b.iy, b.y) + far;
  const distAt = (seg, t) => {
    const q = pointAt(obj.nodes[seg], obj.nodes[nextIndex(obj, seg)], t);
    const s = toScreen(q.x, q.y);
    return Math.hypot(p.sx - s.x, p.sy - s.y);
  };
  const STEPS = 48;
  let best = null;
  obj.nodes.forEach((_, seg) => {
    const next = nextIndex(obj, seg);
    if (next < 0 || away(obj.nodes[seg], obj.nodes[next])) return;
    for (let k = 1; k < STEPS; k++) {
      const d = distAt(seg, k / STEPS);
      if (!best || d < best.dist) best = { seg, t: k / STEPS, dist: d };
    }
  });
  if (!best) return null;
  for (let step = 1 / STEPS / 2; step > 1e-5; step /= 2) {
    for (const t of [best.t - step, best.t + step]) {
      if (t <= 0.001 || t >= 0.999) continue;
      const d = distAt(best.seg, t);
      if (d < best.dist) best = { seg: best.seg, t, dist: d };
    }
  }
  return best;
}

// The segment of obj under p, or null.
export function segmentAt(obj, p) {
  if (isLive(obj)) return null;
  const at = nearestOnPath(obj, p, HIT + 1);
  return at && at.dist <= HIT + 1 ? at : null;
}

// Whether nothing under obj shows through it.
const covers = (o) => !!o.image || (!o.text && typeof o.fill === 'string' && o.fill !== 'none' && !(o.opacity < 1) && !o.blend);

// The path whose line is under p though it isn't selected, so that the pen
// tools work on it straight away: { obj, idx } on an anchor, { obj, at } on a
// segment, or null. The topmost one that can be seen there counts.
export function lineUnder(p) {
  if (!p.id) return null;
  const r = document.getElementById('canvas').getBoundingClientRect(), seen = new Set();
  const check = (id) => {
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const obj = findObject(ed.doc, id)?.obj;
    if (!obj) return null;
    if (!isLive(obj) && !obj.mesh && !hiddenByEnvelope(obj)) {
      const a = anchorAt(p, [obj]), at = a ? null : segmentAt(obj, p);
      if (a) return a;
      if (at) return { obj, at };
    }
    return covers(obj) && !seeThrough(obj) ? { stop: true } : null;
  };
  let hit = check(p.id);
  if (!hit) {
    for (const el of document.elementsFromPoint(p.sx + r.left, p.sy + r.top)) {
      hit = check(el.dataset?.id);
      if (hit) break;
    }
  }
  return hit?.obj ? hit : null;
}

const handlePos = (n, which) => (which === 'in' ? [n.ix, n.iy] : [n.ox, n.oy]);
const handleOut = (n, which) => {
  const [hx, hy] = handlePos(n, which);
  return hx !== n.x || hy !== n.y;
};

// The handles the overlay shows for obj, which are also the ones that can be
// grabbed. The Anchor Point tool shows them all. Otherwise: both handles of
// each selected anchor, the facing handles of its neighbours, and the two
// handles of a selected segment, as Illustrator does.
export function shownHandles(obj, tool) {
  if (isLive(obj)) return [];
  const n = obj.nodes.length;
  const out = new Map();
  const add = (i, which) => {
    if (i < 0 || i >= n || !handleOut(obj.nodes[i], which)) return;
    out.set(`${i}${which}`, { idx: i, which });
  };
  if (tool === 'anchor') {
    for (let i = 0; i < n; i++) { add(i, 'in'); add(i, 'out'); }
    return [...out.values()];
  }
  for (const i of ed.anchors.get(obj.id) || []) {
    if (i >= n) continue;
    add(i, 'in');
    add(i, 'out');
    add(prevIndex(obj, i), 'out');
    add(nextIndex(obj, i), 'in');
  }
  const s = ed.ui.segment;
  if (s?.id === obj.id && s.seg < n) {
    add(s.seg, 'out');
    add(nextIndex(obj, s.seg), 'in');
  }
  return [...out.values()];
}

export function handleAt(p, objs, tool) {
  for (const obj of objs) {
    for (const h of shownHandles(obj, tool)) {
      const [hx, hy] = handlePos(obj.nodes[h.idx], h.which);
      if (nearScreen(p, hx, hy)) return { obj, ...h };
    }
  }
  return null;
}

// After one handle of a smooth point moved, turns the other to stay opposite
// (keeping its own length), so the point stays smooth.
export function keepSmooth(n, orig, moved) {
  if (!isSmooth(orig)) return n;
  const [mx, my] = moved === 'out' ? [n.ox - n.x, n.oy - n.y] : [n.ix - n.x, n.iy - n.y];
  const len = Math.hypot(mx, my);
  if (len < 1e-9) return n;
  const [ox, oy] = moved === 'out' ? [orig.ix - orig.x, orig.iy - orig.y] : [orig.ox - orig.x, orig.oy - orig.y];
  const ol = Math.hypot(ox, oy);
  const hx = n.x - (mx / len) * ol, hy = n.y - (my / len) * ol;
  return moved === 'out' ? { ...n, ix: hx, iy: hy } : { ...n, ox: hx, oy: hy };
}

// Drags handle `which` of node idx to p, from the nodes as they were at drag
// start. paired keeps a smooth point smooth; Shift snaps to 45 degrees.
export function dragHandle(obj, orig, idx, which, p, paired) {
  const n = { ...orig[idx] };
  let [dx, dy] = [p.x - n.x, p.y - n.y];
  if (p.shift) [dx, dy] = snap45(dx, dy);
  if (which === 'in') { n.ix = n.x + dx; n.iy = n.y + dy; }
  else { n.ox = n.x + dx; n.oy = n.y + dy; }
  const moved = paired ? keepSmooth(n, orig[idx], which) : n;
  obj.nodes = orig.map((m, i) => (i === idx ? moved : m));
  changed();
}

// Drags segment seg by (dx, dy) from the nodes at drag start. A straight
// segment moves as a whole when moveStraight is set; otherwise the curve
// bends through the grabbed point (at t). paired keeps smooth ends smooth.
export function dragSegment(obj, orig, seg, t, dx, dy, { moveStraight, paired }) {
  const ai = seg, bi = nextIndex(obj, seg);
  const a0 = orig[ai], b0 = orig[bi];
  let a, b;
  if (moveStraight && isStraight(a0, b0)) {
    a = offsetNode(a0, dx, dy);
    b = offsetNode(b0, dx, dy);
  } else {
    [a, b] = reshapeSegment(a0, b0, t, dx, dy);
    if (paired) {
      a = keepSmooth(a, a0, 'out');
      b = keepSmooth(b, b0, 'in');
    }
  }
  obj.nodes = orig.map((m, i) => (i === ai ? a : i === bi ? b : m));
  changed();
}

// Adds an anchor on the outline without changing the shape. Returns its index.
export function insertAnchor(obj, at) {
  checkpoint();
  const ai = at.seg, bi = nextIndex(obj, ai);
  const [a, mid, b] = splitSegment(obj.nodes[ai], obj.nodes[bi], at.t);
  obj.nodes = obj.nodes.map((n, i) => (i === ai ? a : i === bi ? b : n));
  insertNodeAfter(obj, ai, mid);
  select([obj.id]);
  ed.anchors.set(obj.id, new Set([ai + 1]));
  changed();
  return ai + 1;
}

// Removes an anchor and refits the curve around the gap. A path left with a
// single point goes away.
export function deleteAnchor(obj, idx) {
  checkpoint();
  removeNodesAt(obj, new Set([idx]));
  if (obj.nodes.length < 2) {
    const f = findObject(ed.doc, obj.id);
    f.layer.objects.splice(f.index, 1);
    select([]);
  } else {
    select([obj.id]);
  }
  changed();
}

// Recomputes curvature handles in the subpath holding flat index `at`.
// isCorner and update get flat indices.
export function curveSubpath(obj, at, isCorner, update) {
  const { start, n, closed } = subAt(obj, at);
  const out = curvatureHandles(
    obj.nodes.slice(start, start + n), closed, (i) => isCorner(start + i), (i, pass) => update(start + i, pass),
  );
  obj.nodes = [...obj.nodes.slice(0, start), ...out, ...obj.nodes.slice(start + n)];
}

// Double-click (Direct Selection) and Anchor Point clicks: a curved point (any
// handle out) becomes a straight corner; a straight corner becomes smooth,
// with handles chosen as the Curvature tool would. An open end only goes
// straight, since it has no second side to curve through.
export function toggleSmooth(obj, idx) {
  const n = obj.nodes[idx];
  const curved = handleOut(n, 'in') || handleOut(n, 'out');
  const end = nextIndex(obj, idx) < 0 || prevIndex(obj, idx) < 0;
  if (end && !curved) return;
  checkpoint();
  if (curved) obj.nodes = obj.nodes.map((m, i) => (i === idx ? node(n.x, n.y) : m));
  else curveSubpath(obj, idx, (i) => i !== idx, (i, pass) => pass === 1 && i === idx);
  changed();
}
