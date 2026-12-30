// Every size follows the one being edited, but for a size that is isolated. What each board was after the last
// change is kept (copies of its objects), so that an edit is told from what
// followed it: only when a single board's artwork moved do the others take it.
// The change goes in the edit's own undo step; undo and redo bring every size
// back together, so then this only looks.
//
// While something is dragged, each frame starts again from what was kept, so
// nothing accumulates.

import { ed } from '/js/editor.js';
import { bounds, rotateAbout, transformNow } from '/js/geometry.js';
import { relayoutNow } from '/js/type.js';
import { drawingId } from '/js/tools/curvature.js';
import { live, isWeb, isPage, isolated, unitsOn, screenOf, tree, fitted, apply, bring, grow } from './layout.js';
import { keyOf, webOf } from './read.js';
import { ensureKeys, settled, outline, reshape } from './sync.js';
import { narrower, wider } from './carry.js';

const kept = new WeakMap();   // document -> { boards, on: Map(board id -> { units, order }), objs: Map(id -> { copy, board, sig }) }
const PARTS = ['nodes', 'subs', 'closed', 'text', 'image', 'fill', 'stroke', 'strokeWidth', 'mesh'];
const copyOf = (o) => ({ ...o, nodes: o.nodes.map((n) => ({ ...n })) });
const near = (v) => Math.round(v * 50) / 50;

// Where an object is and how big, by what is each size's own.
function placeOf(o) {
  const b = bounds(o) || { x: 0, y: 0, w: 0, h: 0 }, t = o.text;
  // Type goes by its settings: its wording is shared, and changes its box.
  if (t) return JSON.stringify([t.m.map(near), t.size, t.leading, t.align, t.w, t.h, t.area ? [b.x, b.y, b.w, b.h].map(near) : 0]);
  return JSON.stringify([[b.x, b.y, b.w, b.h].map(near), o.image?.m.map(near), outline(o)]);
}
const boardsOf = (doc) => JSON.stringify(doc.artboards.map((b) => [b.id, b.x, b.width, screenOf(b, doc)]));
const unfinished = (o) => o.id === ed.ui.penId || o.id === drawingId() || (o.text && !o.text.content.trim()) || !bounds(o);

export function look(doc = ed.doc) {
  const on = new Map(), objs = new Map();
  for (const b of doc.artboards) {
    const units = [];
    for (const u of unitsOn(b, doc)) {
      const copies = [];
      for (const o of u.objs) {
        // Still being drawn: new until it is done.
        if (unfinished(o) && !webOf(o)?.k) continue;
        const copy = copyOf(o);
        copies.push(copy);
        objs.set(o.id, { copy, board: b.id, sig: isPage(u) ? '' : placeOf(o), words: o.text?.content });
      }
      if (copies.length) units.push({ layer: u.layer, objs: copies, b: u.b });
    }
    on.set(b.id, units);
  }
  const was = { boards: boardsOf(doc), on, objs, dragged: false, fits: new Map() };
  kept.set(doc, was);
  return was;
}

function putBack(was, doc) {
  if (!was.dragged) return;
  was.dragged = false;
  for (const l of doc.layers) {
    for (const o of l.objects) {
      const k = was.dragged_?.has(o.id) && was.objs.get(o.id)?.copy;
      if (!k) continue;
      for (const p of PARTS) if (k[p] === undefined) delete o[p]; else o[p] = p === 'nodes' ? k.nodes.map((n) => ({ ...n })) : k[p];
    }
  }
}

// By key: { x, y, w, h, size, kind, home }, from elements (or from where they
// were put, to).
function placesOf(roots, to = false) {
  const out = new Map();
  (function walk(els, home) {
    for (const el of els) {
      const key = keyOf(el), p = to ? el.to : el;
      if (p && !out.has(key)) out.set(key, { x: p.x, y: p.y, w: p.w, h: p.h, size: p.size ?? el.size, kind: el.kind, home, el, line: el.kind === 'text' && !el.type.frame && (!to || p.w >= el.w * ((p.size ?? el.size) / el.size) - 0.01) });
      walk(el.children || [], key);
    }
  })(roots, null);
  return out;
}
const own = (els) => (function drop(list) { for (const el of list) { if (el.to && el.objs.some((o) => webOf(o)?.own)) delete el.to; drop(el.children || []); } return list; })(els);

// The turn and the outline of something changed at one size, for another's.
function turned(o, from, was) {
  const p = from.text?.m || from.image?.m, q = was.text?.m || was.image?.m;
  if (p && q) {
    const by = Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]), b = bounds(o);
    if (Math.abs(by) > 1e-4 && b) transformNow(o, rotateAbout(b.x + b.w / 2, b.y + b.h / 2, by));
  } else if (!p && !q && outline(from) !== outline(was)) {
    const a = bounds(was), c = bounds(from), b = bounds(o);
    if (!a || !c || !b) return;
    const w = b.w * (a.w ? c.w / a.w : 1), h = b.h * (a.h ? c.h / a.h : 1), x = b.x + (b.w - w) / 2, y = b.y + (b.h - h) / 2;
    transformNow(o, (px, py) => [x + (b.w ? ((px - b.x) / b.w) * w : w / 2), y + (b.h ? ((py - b.y) / b.h) * h : h / 2)]);
    reshape(o, from);
  }
}

// Brings the other sizes to what was done at one. Whether any artwork changed.
function follow(dragging) {
  const doc = ed.doc, was = kept.get(doc);
  if (!was || was.boards !== boardsOf(doc)) return false;
  const all = doc.layers.flatMap((l) => l.objects), here = new Map(all.map((o) => [o.id, o]));
  // An isolated size neither gives nor takes.
  const apart = new Set(doc.artboards.filter((b) => isolated(b, doc)).map((b) => b.id));
  const now = new Map(doc.artboards.map((b) => [b.id, unitsOn(b, doc)])), home = new Map();
  for (const [id, units] of now) for (const u of units) if (!isPage(u)) for (const o of u.objs) home.set(o.id, id);
  // Which board was edited.
  const edited = new Set(), moved = [], news = [], gone = [];
  const said = new Set();
  for (const [id, board] of home) {
    if (apart.has(board)) continue;
    const o = here.get(id), k = was.objs.get(id);
    if (!k) { if (!unfinished(o) && !webOf(o)?.k) { news.push(o); edited.add(board); } continue; }
    if (k.board !== board) return false;
    if (o.text && o.text.content !== k.words) said.add(webOf(o)?.k);
    if (k.sig && placeOf(o) !== k.sig) { said.delete(webOf(o)?.k); moved.push([o, k.copy]); edited.add(board); }
  }
  for (const [id, k] of was.objs) if (!here.has(id) && !apart.has(k.board)) { gone.push(k); edited.add(k.board); }
  if (edited.size > 1 || (dragging && (news.length || gone.length))) return false;
  const orders = (units, find) => units.flatMap((u) => u.objs).map((o) => webOf(find(o))?.k).filter(Boolean);
  const active = doc.artboards.find((b) => b.id === ([...edited][0] ?? doc.activeArtboard));
  if (!active || apart.has(active.id)) return false;
  const seq = orders(now.get(active.id), (o) => o), old = orders(was.on.get(active.id), (o) => o), restacked = !edited.size && seq.length === old.length && seq.some((k, i) => k !== old[i]);
  if (!edited.size && !said.size && !restacked) return false;

  // Gone here: gone everywhere.
  const cut = new Set(gone.filter((k) => !webOf(k.copy)?.own).map((k) => webOf(k.copy)?.k).filter(Boolean));
  if (cut.size) for (const l of doc.layers) l.objects = l.objects.filter((o) => { const w = webOf(o); return !w?.k || w.own || !cut.has(w.k) || home.get(o.id) === active.id || apart.has(home.get(o.id)); });
  if (news.length) ensureKeys(news);
  const twins = new Map();
  for (const o of doc.layers.flatMap((l) => l.objects)) { const k = webOf(o)?.k; if (k && !webOf(o).own && home.get(o.id) !== active.id && !apart.has(home.get(o.id))) twins.set(k, [...(twins.get(k) || []), o]); }
  const touched = was.dragged_ = new Set();
  for (const [o, before] of moved) {
    if (webOf(o)?.own) continue;
    for (const t of twins.get(webOf(o)?.k) || []) {
      touched.add(t.id);
      turned(t, o, before);
      if (o.text && t.text && (o.text.align !== before.text.align || o.text.leading !== before.text.leading)) {
        t.text = { ...t.text, align: o.text.align, leading: o.text.leading ? Math.round(o.text.leading * (t.text.size / o.text.size) * 100) / 100 : 0 };
        relayoutNow(t, true);
      }
    }
  }
  const mine = unitsOn(active, doc), oldUnits = was.on.get(active.id);
  // Something put under what was there already doesn't take it in.
  const put = new Set([...moved.map(([o]) => o), ...news]), were = placesOf(tree(oldUnits, active)), are = placesOf(tree(mine, active));
  const takes = [...are].some(([key, p]) => p.home !== null && were.has(key) && were.get(key).home !== p.home && !p.el.objs.some((o) => put.has(o)) && are.get(p.home).el.objs.some((o) => put.has(o)));
  const asIs = () => tree(mine, active, takes ? put : null);
  for (const b of doc.artboards) {
    if (b === active || apart.has(b.id)) continue;
    const roots = tree(unitsOn(b, doc), b), there = placesOf(roots), screens = [screenOf(active, doc), screenOf(b, doc)];
    let to, after = null;
    if (b.width < active.width) {
      after = placesOf(own(fitted(asIs(), active.width, b.width, screens)), true);
      // As it was refitted before the edit, worked out once.
      const key = `${active.id} ${b.id}`, before = was.fits.get(key) || placesOf(fitted(tree(oldUnits, active), active.width, b.width, screens), true);
      was.fits.set(key, before);
      to = narrower(before, after, there, said);
    } else to = wider(were, takes ? placesOf(asIs()) : are, there, b.width, said);
    let any = false;
    for (const [key, p] of there) {
      const v = to.get(key), { el } = p;
      if (!v || el.objs.some((o) => webOf(o)?.own)) continue;
      const line = el.kind === 'text' && !el.type.frame && (v.line ?? true);
      el.to = { x: Math.round(v.x), y: Math.round(v.y), w: line ? el.w * ((v.size || el.size) / el.size) : v.w, h: v.h, size: v.size || el.size };
      for (const o of el.objs) touched.add(o.id);
      any = true;
    }
    if (any) apply(roots, b);
    if (news.length) {
      const list = mine.filter((u) => u.objs.some((o) => news.includes(o)));
      let at = null;
      if (after) {
        // As far off where it would be refitted as what is above it was put.
        at = new Map();
        const list = placesOf(tree(unitsOn(b, doc), b));
        for (const [key, p] of after) {
          const over = [...after].filter(([k, q]) => k !== key && list.has(k) && q.y + q.h <= p.y + 1).sort((m, n) => n[1].y + n[1].h - m[1].y - m[1].h)[0];
          at.set(key, { x: p.x, y: p.y + (over ? Math.round(list.get(over[0]).y - over[1].y) : 0), w: p.w, h: p.h, size: p.size });
        }
      }
      bring(active, b, list, mine, at);
    }
    if (restacked) restack(b, seq, doc);
    settled(unitsOn(b, doc).flatMap((u) => u.objs), b.id);
  }
  settled(mine.flatMap((u) => u.objs), active.id);
  return true;
}

// The same stacking order, where that leaves groups whole.
function restack(board, seq, doc) {
  const ids = new Set(unitsOn(board, doc).flatMap((u) => u.objs.map((o) => o.id))), at = new Map(seq.map((k, i) => [k, i]));
  for (const l of doc.layers) {
    const slots = l.objects.map((o, i) => (ids.has(o.id) && at.has(webOf(o)?.k) ? i : -1)).filter((i) => i >= 0);
    const objs = [...l.objects], sorted = slots.map((i) => objs[i]).sort((a, b) => at.get(webOf(a).k) - at.get(webOf(b).k));
    slots.forEach((i, n) => { objs[i] = sorted[n]; });
    const seen = new Set(), whole = objs.every((o, i) => (o.groups || []).every((g) => { if (objs[i - 1]?.groups?.includes(g)) return true; if (seen.has(g)) return false; seen.add(g); return true; }));
    if (whole) l.objects = objs;
  }
}

let rest = 0;   // a slow page isn't followed at every frame

export function start() {
  live.begin = () => { const was = kept.get(ed.doc); if (was) putBack(was, ed.doc); };
  live.settle = () => {
    let did = false;
    try { did = kept.has(ed.doc) && !ed.undone && follow(false); } catch (err) { console.error('Web Layout:', err); }
    look();
    return did;
  };
  live.drag = () => {
    const was = kept.get(ed.doc), from = performance.now();
    if (!was || !isWeb() || from < rest) return;
    try {
      putBack(was, ed.doc);
      if (follow(true)) was.dragged = true;
      // The page as long as what is dragged takes it.
      grow();
    } catch (err) { console.error('Web Layout:', err); }
    const took = performance.now() - from;
    rest = took > 12 ? performance.now() + took * 1.5 : 0;
  };
  if (isWeb()) look();
}
export function stop() {
  const was = kept.get(ed.doc);
  if (was) kept.delete(ed.doc);
  live.begin = live.settle = live.drag = null;
}
