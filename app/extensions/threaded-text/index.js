// Illustrator's threaded text: area type that flows on from one frame into
// the next. Selected area type shows its in and out ports (the out port with a
// red plus while there is more than fits); clicking the out port with the
// Selection tool loads the cursor, and clicking another area type object or a
// closed path then carries the overflow on into it, or dragging draws a new
// frame for it (Esc lets go). Type > Threaded Text > Create threads the
// selected area type and closed paths in stacking order; Release Selection
// takes frames out of their thread (they become plain unpainted paths, the
// wording flows on without them); Remove Threading leaves each frame with what
// it shows.
//
// The model: every frame is ordinary area type holding its own share of the
// story in text.content (and text.runs), with obj.ext.thread = { id, i }: the
// thread's id and the frame's place in it. The story is the frames' wording
// in order. After each change the wording is run through the frames again
// (reflow): each frame takes what fits from where the one before stopped
// (fitFrom() in type.js) and the last keeps the rest, overflow included. So
// outlines, .ai, copies and a copy of the app without this extension all see
// plain area type showing just what it should. Typing in any frame edits its
// share; the reflow then moves the wording on and the caret with it
// (moveType() in tools/type.js). A frame deleted while the others still
// hold what they had gives its wording back to them (the thread is then a new
// one, so a cut frame pasted back stands alone). Pasted copies of frames
// whose places are taken make threads of their own.

import { ed, changed, checkpoint, selectedObjects, select, flash, insertObjects, drawingLayer } from '/js/editor.js';
import { findObject, uid, newPath, DEFAULT_STYLE } from '/js/doc.js';
import { subpaths, mapNodes, applyMatrix, flatten, pointInPolygon, node } from '/js/geometry.js';
import { relayoutNow, layoutOf, fitFrom, prepareText } from '/js/type.js';
import { charStyles, setChars } from '/js/runs.js';
import { typingAt, moveType, keepEmptyType } from '/js/tools/type.js';
import { editableObjects, movedEnough, rectFrom } from '/js/tools/common.js';

const MENU = '&Type/Threaded Te&xt';

// ---------- what can be a frame ----------

// Not a vertical box: its columns run leftwards from its corner, not across a frame.
const isFrame = (o) => !!(o?.text && !o.text.path && (o.text.area || (o.text.w > 0 && !o.text.vertical)));
const isShape = (o) => !!(o && !o.text && !o.image && !o.clip && !o.mask && !o.mesh && o.closed && o.nodes?.length > 2);
const threadOf = (o) => o.ext?.thread || null;

function setThread(o, t) {
  const ext = { ...o.ext, thread: t || undefined };
  if (!t) delete ext.thread;
  if (Object.keys(ext).length) o.ext = ext;
  else delete o.ext;
}

// The frame's shape on the canvas, as polygons.
function framePolys(o) {
  const t = o.text, map = applyMatrix(t.m);
  const parts = t.area || [{ nodes: rectNodes(t.w, boxHeight(o)), closed: true }];
  return parts.map((s) => flatten({ nodes: s.nodes, closed: true }, 8).map((p) => { const [x, y] = map(p.x, p.y); return { x, y }; }));
}
const rectNodes = (w, h) => [node(0, 0), node(w, 0), node(w, h), node(0, h)];
function boxHeight(o) {
  if (o.text.h > 0) return o.text.h;
  const l = layoutOf(o), t = o.text;
  const last = l?.lines[l.lines.length - 1];
  // A little extra: a line whose foot is right on the edge doesn't fit.
  return Math.max(t.size * 1.2, last ? last.y + last.descent + 0.5 : 0);
}

// A box of area type (text.w) gets the shape it has now, so it can fill up.
function toArea(o) {
  if (o.text.area) return;
  o.text = { ...o.text, area: [{ nodes: rectNodes(o.text.w, boxHeight(o)), closed: true }], w: 0 };
  delete o.text.h;
}

// A new, empty frame like src, filling parts (canvas space).
function frameLike(src, parts) {
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: src.fill ?? '#000000', stroke: src.stroke ?? 'none', strokeWidth: src.strokeWidth ?? 1 }, 'Type');
  const { runs, glyphs, page, pages, cs, h, ...settings } = src.text;
  o.text = { ...settings, content: '', area: parts.map((s) => ({ nodes: structuredClone(s.nodes), closed: true })), w: 0, m: [1, 0, 0, 1, 0, 0], glyphs: [] };
  return o;
}

// ---------- threads and reflow ----------

// The threads in the document: [{ id, frames }], frames in order. Copies of
// frames whose places are taken are given threads of their own, and a
// thread left with one frame is plain area type again.
function threads() {
  const by = new Map();
  for (const l of ed.doc.layers) for (const o of l.objects) {
    const t = threadOf(o);
    if (!t) continue;
    if (!o.text?.area) { setThread(o, null); continue; }
    if (!by.has(t.id)) by.set(t.id, []);
    by.get(t.id).push(o);
  }
  const out = [];
  for (const [id, list] of by) {
    const sets = [];
    for (const o of list) {
      let s = sets.find((x) => !x.has(threadOf(o).i));
      if (!s) sets.push(s = new Map());
      s.set(threadOf(o).i, o);
    }
    sets.forEach((s, k) => {
      const frames = [...s.entries()].sort((a, b) => a[0] - b[0]).map(([, o]) => o);
      out.push({ id: k ? uid() : id, frames });
    });
  }
  return out;
}

// What each thread was after the last reflow: { ids, texts, content, styles }.
const known = new Map();
let waiting = false;

// The story's wording and letters, from its frames (or as it was, when a
// frame went and the others are as they were).
function storyOf(th) {
  const was = known.get(th.id), ids = th.frames.map((o) => o.id);
  if (was && was.ids.some((id) => !ids.includes(id)) && th.frames.every((o) => was.contents.get(o.id) === o.text.content)) {
    return { content: was.content, styles: was.styles, renew: true };
  }
  let content = '';
  const styles = [];
  for (const o of th.frames) {
    content += o.text.content;
    styles.push(...charStyles(o));
  }
  return { content, styles };
}

function sameRuns(a, b) {
  const key = (t) => JSON.stringify((t.runs || []).map(({ c, ...r }) => r));
  return key(a) === key(b);
}

function reflow() {
  let any = false;
  const editing = typingAt(), seen = new Set();
  for (const th of threads()) {
    const { frames } = th;
    if (frames.length < 2) { for (const o of frames) setThread(o, null); any = true; continue; }
    const was = known.get(th.id);
    if (was && was.texts.length === frames.length && frames.every((o, k) => was.texts[k] === o.text && threadOf(o).id === th.id && threadOf(o).i === k)) {
      seen.add(th.id);
      continue;
    }
    const story = storyOf(th);
    const id = story.renew ? uid() : th.id;
    // Where the caret is in the story.
    let caret = null, before = 0;
    for (const o of frames) {
      if (editing?.id === o.id) caret = { from: before + editing.from, to: before + editing.to, id: o.id, was: o.text.content };
      before += o.text.content.length;
    }
    if (story.renew) caret = null;
    // Each frame but the last takes what fits from where the last one stopped.
    const shares = [];
    let at = 0, missing = null;
    for (let k = 0; k < frames.length; k++) {
      let end = story.content.length;
      if (k < frames.length - 1) {
        const probe = { ...frames[k] };
        setChars(probe, story.content.slice(at), story.styles.slice(at));
        const stop = fitFrom(probe.text, 0, probe);
        if (stop === null) { missing = probe.text; break; }
        end = at + stop;
      }
      shares.push([at, end]);
      at = end;
    }
    if (missing) {
      // Fonts still loading: once they are, try again.
      if (!waiting) { waiting = true; prepareText([{ text: missing }]).then(() => { waiting = false; changed(); }); }
      seen.add(th.id);
      continue;
    }
    frames.forEach((o, k) => {
      const [a, b] = shares[k];
      const probe = { ...o };
      setChars(probe, story.content.slice(a, b), story.styles.slice(a, b));
      if (probe.text.content !== o.text.content || !sameRuns(probe.text, o.text)) {
        o.text = probe.text;
        o.name = o.text.content.replace(/[\uFFFC\uFFFB]/g, '#').split('\n')[0].trim().slice(0, 40) || 'Type';
        relayoutNow(o, true);
        any = true;
      }
      if (threadOf(o).id !== id || threadOf(o).i !== k) { setThread(o, { id, i: k }); any = true; }
    });
    // The caret goes with the letters it was at: in its own frame if they
    // are still there, else in the frame they went to.
    if (caret) {
      const own = frames.findIndex((o) => o.id === caret.id);
      const fits = (k) => caret.from >= shares[k][0] && caret.from <= shares[k][1];
      const k = fits(own) ? own : shares.findIndex((_, j) => fits(j));
      const [a, b] = shares[Math.max(0, k)], o = frames[Math.max(0, k)];
      if (o.id !== caret.id || frames[own].text.content !== caret.was) {
        moveType(o.id, Math.min(b, caret.from) - a, Math.min(b, Math.max(caret.from, caret.to)) - a);
      }
    }
    known.set(id, {
      ids: frames.map((o) => o.id), texts: frames.map((o) => o.text),
      contents: new Map(frames.map((o) => [o.id, o.text.content])), content: story.content, styles: story.styles,
    });
    seen.add(id);
  }
  for (const id of known.keys()) if (!seen.has(id)) known.delete(id);
  if (any) changed();
}

// ---------- threading ----------

// Carries src's story on into target (area type or a closed path), placed
// just after src in its thread. One undo step (step: false when the caller
// has made it).
function threadInto(src, target, step = true) {
  const th = threadOf(src);
  if (threadOf(target)) { flash('That type is already threaded.'); return; }
  if (step) checkpoint();
  toArea(src);
  let frame = target;
  if (isShape(target)) {
    const f = findObject(ed.doc, target.id);
    frame = frameLike(src, subpaths(target).map((s) => ({ nodes: s.nodes, closed: true })));
    if (target.groups) frame.groups = [...target.groups];
    f.layer.objects[f.index] = frame;
  } else toArea(frame);
  const id = th?.id || uid(), at = th ? th.i : 0;
  if (!th) setThread(src, { id, i: 0 });
  // Later frames move up one place to make room.
  for (const l of ed.doc.layers) for (const o of l.objects) {
    const t = threadOf(o);
    if (o !== src && t?.id === id && t.i > at) setThread(o, { id, i: t.i + 1 });
  }
  setThread(frame, { id, i: at + 1 });
  reflow();
  select([frame.id]);
  changed();
}

// A new rectangular frame for src's overflow, drawn as box r.
function threadIntoBox(src, r) {
  const layer = drawingLayer();
  if (!layer) return;
  const frame = frameLike(src, [{ nodes: rectNodes(r.w, r.h).map((n) => node(n.x + r.x, n.y + r.y)) }]);
  checkpoint();
  insertObjects(layer, [frame]);
  threadInto(src, frame, false);
}

// The topmost area type or closed path under p.
function frameAt(p) {
  for (const o of editableObjects()) {
    if (o.visible === false) continue;
    if (isFrame(o)) { if (framePolys(o).some((poly) => pointInPolygon(p, poly))) return o; continue; }
    if (isShape(o) && subpaths(o).reduce((n, s) => n + (pointInPolygon(p, flatten({ nodes: s.nodes, closed: true }, 8)) ? 1 : 0), 0) % 2) return o;
  }
  return null;
}

function create() {
  const objs = selectedObjects().filter((o) => isFrame(o) || isShape(o));
  if (objs.length < 2) { flash('Select two or more area type objects or closed paths to thread.'); return; }
  const first = objs.find(isFrame);
  if (!first) { flash('Select area type to thread.'); return; }
  checkpoint();
  const id = uid(), ids = [];
  // In stacking order, back to front.
  const order = [];
  for (const l of ed.doc.layers) for (const o of l.objects) if (objs.includes(o)) order.push(o);
  order.forEach((o, i) => {
    let frame = o;
    if (isShape(o)) {
      const f = findObject(ed.doc, o.id);
      frame = frameLike(first, subpaths(o).map((s) => ({ nodes: s.nodes, closed: true })));
      if (o.groups) frame.groups = [...o.groups];
      f.layer.objects[f.index] = frame;
    } else toArea(frame);
    setThread(frame, { id, i });
    ids.push(frame.id);
  });
  reflow();
  select(ids);
  changed();
}

// Each selected frame leaves its thread as a plain unpainted path of its
// shape; its wording flows on in the frames that are left.
function release() {
  const objs = selectedObjects().filter((o) => threadOf(o));
  if (!objs.length) { flash('Select threaded type to release.'); return; }
  checkpoint();
  const all = threads(), out = [];
  for (const th of all) {
    const gone = th.frames.filter((o) => objs.includes(o));
    if (!gone.length) continue;
    const story = storyOf(th), left = th.frames.filter((o) => !objs.includes(o));
    for (const o of gone) {
      const f = findObject(ed.doc, o.id), map = applyMatrix(o.text.m);
      const parts = (o.text.area || []).map((s) => ({ nodes: mapNodes(s.nodes, map), closed: true }));
      const path = newPath(parts.flatMap((s) => s.nodes), true, { ...DEFAULT_STYLE, fill: 'none', stroke: 'none' }, 'Path');
      if (parts.length > 1) path.subs = parts.map((s) => ({ n: s.nodes.length, closed: true }));
      if (o.groups) path.groups = [...o.groups];
      f.layer.objects[f.index] = path;
      out.push(path.id);
    }
    // The whole story into the first frame left; the reflow spreads it out.
    left.forEach((o, k) => {
      if (k === 0) setChars(o, story.content, story.styles);
      else setChars(o, '', []);
      relayoutNow(o, true);
    });
  }
  reflow();
  select(out);
  changed();
}

// The threads of the selection come apart, each frame keeping what it shows.
function removeThreading() {
  const ids = new Set(selectedObjects().map((o) => threadOf(o)?.id).filter(Boolean));
  if (!ids.size) { flash('Select threaded type.'); return; }
  checkpoint();
  for (const l of ed.doc.layers) for (const o of l.objects) if (ids.has(threadOf(o)?.id)) setThread(o, null);
  changed();
}

// ---------- the ports ----------

let loaded = null;   // { id, start, moved }: the cursor loaded with that frame's overflow

function portsOf(o) {
  const polys = framePolys(o);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys) for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const z = ed.view.zoom, off = Math.min(14 / z, (y1 - y0) / 3);
  return { inAt: { x: x0, y: y0 + off }, outAt: { x: x1, y: y1 - off } };
}

function overflows(o) {
  const l = layoutOf(o);
  return !!l && l.stop < o.text.content.length;
}

function items() {
  const sel = selectedObjects().filter(isFrame);
  const z = ed.view.zoom, s = 4 / z, out = [];
  const box = (p, cls, key, inner) => `<rect class="tt-port ${cls}" data-pick="${key}" x="${p.x - s}" y="${p.y - s}" width="${2 * s}" height="${2 * s}"/>${inner}`;
  const plus = (p) => `<path class="tt-plus" d="M${p.x - s * 0.6} ${p.y}h${s * 1.2}M${p.x} ${p.y - s * 0.6}v${s * 1.2}"/>`;
  const arrow = (p) => `<path class="tt-arrow" d="M${p.x - s * 0.4} ${p.y - s * 0.6}l${s * 0.8} ${s * 0.6}l${-s * 0.8} ${s * 0.6}z"/>`;
  const shown = new Set();
  let all = null;
  for (const o of sel) {
    const t = threadOf(o), { inAt, outAt } = portsOf(o);
    if (t && !all) all = threads();
    const frames = t ? all.find((th) => th.frames.includes(o))?.frames || [o] : [o];
    const k = frames.indexOf(o), next = frames[k + 1], prev = frames[k - 1];
    let html = box(inAt, 'in', `in:${o.id}`, prev ? arrow(inAt) : '');
    html += box(outAt, overflows(o) && !next ? 'out full' : 'out', `out:${o.id}`, next ? arrow(outAt) : overflows(o) ? plus(outAt) : '');
    // The thread's links, from each out port to the next frame's in port.
    for (const [a, b] of [[prev, o], [o, next]]) {
      if (!a || !b || shown.has(`${a.id}>${b.id}`)) continue;
      shown.add(`${a.id}>${b.id}`);
      const p = portsOf(a).outAt, q = portsOf(b).inAt;
      html += `<path class="tt-link" d="M${p.x} ${p.y}L${q.x} ${q.y}"/>`;
    }
    out.push({ key: o.id, html: `<g>${html}</g>` });
  }
  if (loaded) out.push({ key: 'catch', html: '<rect class="tt-catch" data-pick="place" x="-1e6" y="-1e6" width="2e6" height="2e6"/>' });
  return out;
}

const gesture = {
  down(p) {
    const key = p.pick?.key || '';
    if (key === 'place' && loaded) { loaded.start = p; loaded.moved = false; return; }
    if (key.startsWith('out:')) {
      const o = findObject(ed.doc, key.slice(4))?.obj;
      if (isFrame(o)) { loaded = { id: o.id }; changed('doc'); }
    }
  },
  move(p) {
    if (!loaded?.start) return;
    if (!loaded.moved && !movedEnough(p, loaded.start)) return;
    loaded.moved = true;
    ed.ui.marquee = rectFrom(loaded.start, p);
    changed('overlay');
  },
  up(p) {
    if (!loaded?.start) return;
    const { id, start, moved } = loaded;
    loaded = null;
    ed.ui.marquee = null;
    const src = findObject(ed.doc, id)?.obj;
    if (src) {
      if (moved) {
        const r = rectFrom(start, p);
        if (r.w > 2 && r.h > 2) threadIntoBox(src, r);
      } else {
        const target = frameAt(p);
        if (target && target !== src) threadInto(src, target);
        else if (!target) flash('Click area type or a closed path, or drag a frame, to carry the type on into it.');
      }
    }
    changed('doc');
  },
  key(e) {
    if (e.key !== 'Escape' || !loaded) return false;
    gesture.drop();
    return true;
  },
  drop() {
    if (!loaded) return;
    loaded = null;
    ed.ui.marquee = null;
    changed('doc');
  },
};

export function activate(api) {
  api.css('threaded-text.css');
  api.doc.extend('thread', (v) => (v && typeof v.id === 'string' && /^[\w-]{1,60}$/.test(v.id) && Number.isInteger(v.i) && v.i >= 0 && v.i < 100000 ? { id: v.id, i: v.i } : undefined));
  keepEmptyType.add(threadOf);
  api.onDispose(() => keepEmptyType.delete(threadOf));
  api.onChange((kinds) => { if (kinds.has('doc')) reflow(); }, { always: true });
  api.render.layer({ id: 'text-threads', items, live: () => !!loaded || selectedObjects().some(isFrame), gesture });
  api.commands.add('type.thread-create', create, { label: '&Create', menu: MENU });
  api.commands.add('type.thread-release', release, { label: '&Release Selection', menu: MENU });
  api.commands.add('type.thread-remove', removeThreading, { label: 'Remove &Threading', menu: MENU });
}
