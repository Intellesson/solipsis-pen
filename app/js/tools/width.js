// The Width tool (Shift+W), as in Illustrator. Drag out from a
// stroked path to make the stroke wider or thinner there; that leaves a width
// point. Drag a width point along the path to move it, or drag one of its
// ends to change its width. Alt changes one side only, and Alt-dragging a
// point copies it. Double-click for exact widths; Delete removes the selected
// width point. The widths live in obj.widths (see width.js).

import { ed, changed, checkpoint, selectedObjects } from '../editor.js';
import { findObject, isLive } from '../doc.js';
import { subpaths } from '../geometry.js';
import { toScreen } from '../view.js';
import { ask } from '../dialog.js';
import { walk, frameAt, nearestOn, profile } from '../width.js';
import { movedEnough, setHover, isDoubleClick, selectCursor } from './common.js';
import { HIT } from './pathedit.js';

let chosen = null;   // { id, w }: the selected width point (w is the point object itself)
let hot = null;      // what the pointer is over: { id, k, kind: 'path' | 'point' | 'side', w, side, t }
let drag = null;

const stroked = (o) => !!o && !isLive(o) && !o.image && !o.clip && o.stroke !== 'none' && o.strokeWidth > 0 && o.nodes.length > 1;
const objectOf = (id) => findObject(ed.doc, id)?.obj;
const subsOf = (obj) => subpaths(obj).filter((s) => s.nodes.length > 1);

// Where a width point sits on a walked subpath: its centre c, normal n (to the
// left), and the ends a (left) and b (right) of its width line.
function mark(obj, walked, w) {
  const f = frameAt(walked, w.t), n = { x: f.ty, y: -f.tx }, sw = obj.strokeWidth;
  return {
    c: f, n,
    a: { x: f.x + n.x * w.l * sw, y: f.y + n.y * w.l * sw },
    b: { x: f.x - n.x * w.r * sw, y: f.y - n.y * w.r * sw },
  };
}

const toScreenPoint = (q) => {
  const s = toScreen(q.x, q.y);
  return { sx: s.x, sy: s.y };
};

// Screen distance from pointer p to document point q.
const screenGap = (p, q) => {
  const s = toScreen(q.x, q.y);
  return Math.hypot(p.sx - s.x, p.sy - s.y);
};

// Paths the tool can work on near p: the one under it, then the selected ones.
function candidates(p) {
  const list = [];
  const add = (o) => { if (stroked(o) && !list.includes(o)) list.push(o); };
  if (p.id) add(objectOf(p.id));
  if (chosen) add(objectOf(chosen.id));
  for (const o of selectedObjects()) add(o);
  return list;
}

function target(p) {
  const objs = candidates(p);
  // Width points first: the ends of their width lines, then their centres.
  for (const obj of objs) {
    if (!obj.widths?.length) continue;
    const subs = subsOf(obj);
    for (let k = 0; k < subs.length; k++) {
      const walked = walk(subs[k].nodes, subs[k].closed);
      for (const w of obj.widths) {
        const m = mark(obj, walked, w), c = toScreenPoint(m.c);
        for (const side of ['l', 'r']) {
          const end = side === 'l' ? m.a : m.b;
          // An end too close to the centre to tell apart is left to the centre.
          if (screenGap(p, end) <= HIT && screenGap(c, end) > HIT) return { id: obj.id, k, kind: 'side', w, side, t: w.t };
        }
        if (screenGap(p, m.c) <= HIT) return { id: obj.id, k, kind: 'point', w, t: w.t };
      }
    }
  }
  // Then anywhere on a stroke.
  let best = null;
  for (const obj of objs) {
    subsOf(obj).forEach((s, k) => {
      const q = nearestOn(walk(s.nodes, s.closed), p);
      if (!q) return;
      const w = profile(obj.widths, s.closed)(q.t);
      const room = Math.max(w.l, w.r) * obj.strokeWidth + HIT / ed.view.zoom;
      if (q.dist <= room && (!best || q.dist < best.dist)) best = { id: obj.id, k, kind: 'path', t: q.t, dist: q.dist };
    });
  }
  return best;
}

function setHot(next) {
  hot = next;
  setHover(next?.id || null);
  changed('overlay');
}

// Puts a width point in obj's list, kept in order along the path.
function putPoint(obj, w) {
  obj.widths = [...(obj.widths || []).filter((v) => v !== w), w].sort((a, b) => a.t - b.t);
}

function removePoint(obj, w) {
  const rest = (obj.widths || []).filter((v) => v !== w);
  if (rest.length) obj.widths = rest; else delete obj.widths;
}

// Width Point Edit: exact widths for one point, as in Illustrator.
async function editPoint(id, w) {
  const obj = objectOf(id);
  if (!obj) return;
  const sw = obj.strokeWidth, round = (v) => Math.round(v * 1000) / 1000;
  const total = round((w.l + w.r) * sw);
  const res = await ask('Width Point Edit', [
    { key: 'l', label: 'Side 1', value: round(w.l * sw), min: 0 },
    { key: 'r', label: 'Side 2', value: round(w.r * sw), min: 0 },
    { key: 'total', label: 'Total Width', value: total, min: 0 },
  ], ['OK', 'Delete']);
  const live = objectOf(id), at = live?.widths?.find((v) => v === w) ? w : null;
  if (!res || !live) return;
  checkpoint();
  if (res.button === 'Delete') {
    if (at) removePoint(live, at);
    chosen = null;
  } else {
    let { l, r } = res;
    // A new total width shares itself out in the same proportion as the sides.
    if (Math.abs(res.total - total) > 1e-6) {
      const sum = l + r;
      [l, r] = sum > 0 ? [(res.total * l) / sum, (res.total * r) / sum] : [res.total / 2, res.total / 2];
    }
    const next = { t: w.t, l: Math.max(0, l) / sw, r: Math.max(0, r) / sw };
    if (at) removePoint(live, at);
    putPoint(live, next);
    chosen = { id, w: next };
  }
  changed();
}

export const widthTool = {
  cursor: selectCursor('~'),

  down(p) {
    const t = target(p);
    const dbl = isDoubleClick(p);
    if (!t) {
      if (chosen) { chosen = null; changed('overlay'); }
      drag = null;
      return;
    }
    const obj = objectOf(t.id);
    if (dbl) {
      drag = null;
      if (t.kind === 'path') {
        checkpoint();
        const w = { t: t.t, ...profile(obj.widths, subsOf(obj)[t.k].closed)(t.t) };
        putPoint(obj, w);
        changed();
        editPoint(t.id, w);
      } else editPoint(t.id, t.w);
      return;
    }
    if (t.kind !== 'path') chosen = { id: t.id, w: t.w };
    const sub = subsOf(obj)[t.k];
    drag = { ...t, start: p, moved: false, alt: p.alt, closed: sub.closed };
    changed('overlay');
  },

  move(p) {
    if (!drag) {
      this.hover(p);
      return;
    }
    const obj = objectOf(drag.id);
    if (!obj) return;
    if (!drag.moved) {
      if (!movedEnough(p, drag.start)) return;
      drag.moved = true;
      checkpoint();
      if (drag.kind === 'path') {
        // A new width point, as wide as the stroke already is there.
        drag.w = { t: drag.t, ...profile(obj.widths, drag.closed)(drag.t) };
        putPoint(obj, drag.w);
        drag.kind = 'side';
      } else if (drag.kind === 'point' && drag.alt) {
        // Alt-drag copies the point and moves the copy.
        drag.w = { ...drag.w };
        putPoint(obj, drag.w);
      }
      drag.orig = { ...drag.w };
      chosen = { id: drag.id, w: drag.w };
    }
    const sub = subsOf(obj)[drag.k];
    if (!sub) return;
    const walked = walk(sub.nodes, sub.closed);
    let next;
    if (drag.kind === 'point') {
      const q = nearestOn(walked, p);
      next = { ...drag.orig, t: q.t };
    } else {
      const f = frameAt(walked, drag.orig.t), n = { x: f.ty, y: -f.tx };
      const d = ((p.x - f.x) * n.x + (p.y - f.y) * n.y) / obj.strokeWidth;
      const side = drag.side || (d >= 0 ? 'l' : 'r');
      const v = side === 'l' ? Math.max(0, d) : Math.max(0, -d);
      const o = drag.orig;
      if (p.alt) next = { ...o, [side]: v };
      else if (o[side] > 1e-6) next = { t: o.t, l: (o.l * v) / o[side], r: (o.r * v) / o[side] };
      else next = { t: o.t, l: v, r: v };
    }
    removePoint(obj, drag.w);
    drag.w = next;
    putPoint(obj, next);
    chosen = { id: drag.id, w: next };
    hot = { ...drag, w: next, t: next.t };
    changed();
  },

  up() {
    drag = null;
  },

  hover(p) {
    const t = target(p);
    if (JSON.stringify(t) !== JSON.stringify(hot)) setHot(t);
  },

  key(e) {
    if ((e.key === 'Delete' || e.key === 'Backspace') && chosen) {
      const obj = objectOf(chosen.id);
      if (obj?.widths?.includes(chosen.w)) {
        checkpoint();
        removePoint(obj, chosen.w);
        chosen = null;
        hot = null;
        changed();
        return true;
      }
    }
    if (e.key === 'Escape' && chosen) {
      chosen = null;
      changed('overlay');
      return true;
    }
    return false;
  },

  deactivate() {
    chosen = hot = drag = null;
    changed('overlay');
  },
};

// The width points of the paths in play, drawn in screen space: a line across
// the stroke for each, with a diamond in the middle (filled when selected).
export function widthOverlay() {
  const objs = new Set();
  for (const id of [hot?.id, chosen?.id]) {
    const o = id && objectOf(id);
    if (stroked(o)) objs.add(o);
  }
  for (const o of selectedObjects()) if (stroked(o)) objs.add(o);
  let out = '';
  const diamond = (c, cls) => {
    const s = toScreen(c.x, c.y), r = 4;
    return `<path class="${cls}" d="M${s.x} ${s.y - r}L${s.x + r} ${s.y}L${s.x} ${s.y + r}L${s.x - r} ${s.y}Z"/>`;
  };
  const line = (m) => {
    const a = toScreen(m.a.x, m.a.y), b = toScreen(m.b.x, m.b.y);
    return `<line class="ov-ctrl-line" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/><circle class="ov-ctrl" cx="${a.x}" cy="${a.y}" r="2.5"/><circle class="ov-ctrl" cx="${b.x}" cy="${b.y}" r="2.5"/>`;
  };
  for (const obj of objs) {
    const subs = subsOf(obj);
    subs.forEach((s, k) => {
      if (!obj.widths?.length) return;
      const walked = walk(s.nodes, s.closed);
      for (const w of obj.widths) {
        const m = mark(obj, walked, w);
        out += line(m) + diamond(m.c, `ov-wpoint${chosen?.w === w ? ' sel' : ''}`);
      }
    });
  }
  // Where a drag would add a point.
  if (hot?.kind === 'path' && !drag?.moved) {
    const obj = objectOf(hot.id), s = obj && subsOf(obj)[hot.k];
    if (s) {
      const w = { t: hot.t, ...profile(obj.widths, s.closed)(hot.t) };
      const m = mark(obj, walk(s.nodes, s.closed), w);
      out += line(m) + diamond(m.c, 'ov-wpoint');
    }
  }
  return out;
}
