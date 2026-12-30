// Path operations: Pathfinder, Offset Path, Outline Stroke, Join, and
// curve fitting, and the geometry behind the Eraser, Knife, Shape Builder,
// Blob Brush, Smooth, Path Eraser and Join tools. The geometry is done by Paper.js and paperjs-offset, which
// index.html loads as plain scripts (see app/vendor).

import { ed, changed, checkpoint, select, selectedObjects, flash, insertObjects } from './editor.js';
import { findObject, styleOf, uid, isArt, activeLayer, DEFAULT_STYLE, groupLooks } from './doc.js';
import { node, subpaths, setSubpaths, reverseNodes, bounds } from './geometry.js';
import { objectRenderers, objectWrappers } from './registry.js';
import { hasProfile, widthOutline } from './width.js';
import { aligned, cornerDashed, cornerDashArray, hasArrows, arrowheads } from './strokes.js';

const { paper, paperjsOffset } = window;
paper.setup(new paper.Size(1, 1));

// ---------- conversion ----------

function toPaperPath(nodes, closed) {
  return new paper.Path({
    segments: nodes.map((n) => [[n.x, n.y], [n.ix - n.x, n.iy - n.y], [n.ox - n.x, n.oy - n.y]]), closed, insert: false,
  });
}

// The area obj fills: open subpaths count as closed, as Pathfinder treats them.
function toPaper(obj) {
  const children = subpaths(obj).filter((s) => s.nodes.length > 1).map((s) => toPaperPath(s.nodes, true));
  const item = new paper.CompoundPath({ children, insert: false });
  item.fillRule = obj.rule || 'nonzero';
  return item;
}

const toNodes = (path) => path.segments.map(({ point: p, handleIn: i, handleOut: o }) => ({
  x: p.x, y: p.y, ix: p.x + i.x, iy: p.y + i.y, ox: p.x + o.x, oy: p.y + o.y,
}));

const contours = (item) => (item.children ? [...item.children] : [item]).filter((c) => c.segments.length > 1);
const toSubpaths = (item) => contours(item).map((c) => ({ nodes: toNodes(c), closed: c.closed }));

const MIN_AREA = 0.01;
const isEmpty = (item) => Math.abs(item.area) < MIN_AREA;

// The separate pieces of a shape, each as [outline, ...its holes] (paper paths).
function regions(item) {
  const list = contours(item).filter((c) => Math.abs(c.area) >= MIN_AREA).sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const out = [];
  for (const c of list) {
    const p = c.interiorPoint;
    const around = out.filter((piece) => piece.outer.contains(p));
    const inner = around[around.length - 1];
    if (inner && !inner.holes.some((h) => h.contains(p))) inner.holes.push(c);
    else out.push({ outer: c, holes: [] });
  }
  return out.map(({ outer, holes }) => [outer, ...holes]);
}

// Splits a shape into its separate pieces, each keeping its own holes.
const pieces = (item) => regions(item).map((r) => r.map((c) => ({ nodes: toNodes(c), closed: true })));

// ---------- results ----------

// A new object with the look of `like` and the given outline.
function shaped(like, subs, name = 'Path') {
  const o = {
    id: uid(), type: 'path', name, nodes: [], closed: true, ...styleOf(like), opacity: like.opacity, visible: true, locked: false,
  };
  if (like.blend) o.blend = like.blend;
  if (like.groups) o.groups = [...like.groups];
  return setSubpaths(o, subs);
}

// Swaps the old objects for the new ones, at the place of the topmost old one.
function replaceWith(old, created, group = false) {
  const ids = new Set(old.map((o) => o.id));
  const top = findObject(ed.doc, old[old.length - 1].id);
  const base = top.obj.groups || [];
  const groups = group && created.length > 1 ? [...base, uid()] : base;
  for (const o of created) {
    if (groups.length) o.groups = groups; else delete o.groups;
  }
  top.layer.objects.splice(top.index + 1, 0, ...created);
  for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !ids.has(o.id));
  select(created.map((o) => o.id));
  changed();
}

// ---------- Pathfinder ----------

const opts = { insert: false };

// Each takes shapes [{ obj, item }] from back to front and returns a list of
// [object whose look to use, resulting area].
const OPS = {
  unite: (s) => [[s[s.length - 1].obj, s.slice(1).reduce((a, b) => a.unite(b.item, opts), s[0].item)]],
  minusFront: (s) => [[s[0].obj, s.slice(1).reduce((a, b) => a.subtract(b.item, opts), s[0].item)]],
  minusBack: (s) => [[s[s.length - 1].obj, s.slice(0, -1).reduce((a, b) => a.subtract(b.item, opts), s[s.length - 1].item)]],
  intersect: (s) => [[s[s.length - 1].obj, s.slice(1).reduce((a, b) => a.intersect(b.item, opts), s[0].item)]],
  exclude: (s) => [[s[s.length - 1].obj, s.slice(1).reduce((a, b) => a.exclude(b.item, opts), s[0].item)]],

  // Every area where a different set of shapes overlaps becomes its own piece.
  divide(s) {
    let faces = [];
    for (const { obj, item } of s) {
      const next = [];
      let rest = item;
      for (const [like, face] of faces) {
        if (!face.bounds.intersects(item.bounds)) { next.push([like, face]); continue; }
        const both = face.intersect(item, opts);
        if (isEmpty(both)) { next.push([like, face]); continue; }
        next.push([obj, both]);
        const left = face.subtract(item, opts);
        if (!isEmpty(left)) next.push([like, left]);
        rest = rest.subtract(face, opts);
      }
      if (!isEmpty(rest)) next.push([obj, rest]);
      faces = next;
    }
    return faces;
  },

  // Removes whatever is hidden behind something else.
  trim: (s) => s.map(({ obj, item }, i) => [obj, s.slice(i + 1).reduce((a, b) => a.subtract(b.item, opts), item)]),

  // Trim, then joins pieces of the same fill.
  merge(s) {
    const out = [];
    for (const [obj, item] of OPS.trim(s)) {
      const same = out.find(([o]) => JSON.stringify(o.fill) === JSON.stringify(obj.fill));
      if (same) same[1] = same[1].unite(item, opts);
      else out.push([obj, item]);
    }
    return out;
  },

  // Keeps only what lies inside the topmost shape, which then goes away.
  crop(s) {
    const top = s[s.length - 1].item;
    return OPS.trim(s.slice(0, -1)).map(([obj, item]) => [obj, item.intersect(top, opts)]);
  },
};

const SPLITS = new Set(['divide', 'trim', 'merge', 'crop']);   // results come out as a group of pieces

export function pathfinder(op) {
  const objs = selectedObjects().filter((o) => !o.image && isArt(o) && o.nodes.length > 1);
  if (objs.length < 2) {
    flash('Pathfinder needs two or more shapes selected.');
    return;
  }
  const results = OPS[op](objs.map((obj) => ({ obj, item: toPaper(obj) }))).filter(([, item]) => !isEmpty(item));
  if (!results.length) {
    flash('That would leave nothing: the shapes do not overlap that way.');
    return;
  }
  checkpoint();
  const created = results.flatMap(([like, item]) => (
    SPLITS.has(op) ? pieces(item).map((subs) => shaped(like, subs)) : [shaped(like, toSubpaths(item))]
  ));
  if (['trim', 'merge', 'crop'].includes(op)) for (const o of created) o.stroke = 'none';
  replaceWith(objs, created, SPLITS.has(op));
}

// ---------- Offset Path and Outline Stroke ----------

// Adds an outline `distance` outside (or inside, if negative) each selected path.
export function offsetPath(distance, join = 'miter', limit = 4) {
  const objs = selectedObjects().filter((o) => !o.image && o.nodes.length > 1);
  if (!objs.length || !distance) return;
  checkpoint();
  const ids = [];
  for (const obj of objs) {
    const item = toPaper(obj).unite(undefined, opts);
    const moved = paperjsOffset.offset(item, distance, { join, limit, insert: false });
    if (!moved || isEmpty(moved)) continue;
    const o = shaped(obj, toSubpaths(moved));
    const f = findObject(ed.doc, obj.id);
    // A bigger copy goes behind the original, a smaller one in front.
    f.layer.objects.splice(distance > 0 ? f.index : f.index + 1, 0, o);
    ids.push(o.id);
  }
  if (!ids.length) flash('Nothing is left at that offset.');
  else select([...ed.selection, ...ids]);
  changed();
}

// Cuts a path into its dashes.
function dashed(path, dash) {
  const pattern = dash.length % 2 ? [...dash, ...dash] : dash;
  const total = pattern.reduce((a, b) => a + b, 0);
  const length = path.length;
  if (!(total > 0) || length / total > 2000) return [path];
  const out = [];
  for (let at = 0, i = 0; at < length; at += pattern[i % pattern.length], i++) {
    const on = pattern[i % pattern.length];
    if (i % 2 || on <= 0) continue;
    let piece = path.clone(opts);
    if (piece.closed) piece.splitAt(0);
    const end = Math.min(length, at + on);
    if (end < length - 1e-6) piece.splitAt(end);
    if (at > 1e-6) piece = piece.splitAt(at);
    if (piece) out.push(piece);
  }
  return out;
}

// The area a stroke covers, with its arrowheads.
function strokeArea(obj) {
  let area = lineArea(obj);
  if (hasArrows(obj)) {
    const heads = arrowheads(obj, '').arrows.map((d) => new paper.CompoundPath({ pathData: d, insert: false }));
    for (const h of heads) area = area ? area.unite(h, opts) : h;
  }
  return area;
}

function lineArea(obj) {
  // A variable width stroke already has an outline; it only needs its
  // overlaps resolved and its many little segments fitted with curves.
  if (hasProfile(obj)) {
    const outline = new paper.CompoundPath({ pathData: widthOutline(obj), insert: false });
    const area = outline.unite(undefined, opts);
    for (const c of contours(area)) c.simplify(0.05);
    return area;
  }
  // Aligned inside or outside, the stroke is twice as wide, then cut to that side.
  const side = aligned(obj) ? obj.strokeAlign : null;
  const half = side ? obj.strokeWidth : obj.strokeWidth / 2;
  const parts = [];
  // An arrowhead with its tip at the end shortens the line.
  const lines = hasArrows(obj) ? arrowheads(obj, '').subs : subpaths(obj);
  for (const { nodes, closed } of lines) {
    // A single point: the dot or square its ends make.
    if (nodes.length < 2) {
      const at = nodes[0] && new paper.Point(nodes[0].x, nodes[0].y);
      if (at && obj.cap === 'round') parts.push(new paper.Path.Circle({ center: at, radius: half, insert: false }));
      else if (at && obj.cap === 'square') parts.push(new paper.Path.Rectangle({ from: at.subtract(half), to: at.add(half), insert: false }));
      continue;
    }
    const path = toPaperPath(nodes, closed);
    let dashes = obj.dash?.some((v) => v > 0) ? obj.dash : null;
    if (dashes && cornerDashed(obj)) dashes = (cornerDashArray(nodes, closed, obj.dash) || '').split(' ').map(Number);
    for (const piece of dashes ? dashed(path, dashes) : [path]) {
      if (obj.cap === 'square' && !piece.closed) extendEnds(piece, half);
      parts.push(paperjsOffset.offsetStroke(piece, half, {
        join: obj.join || 'miter', cap: obj.cap === 'round' ? 'round' : 'butt', limit: obj.miter || 10, insert: false,
      }));
    }
  }
  const area = parts.length ? parts.slice(1).reduce((a, b) => a.unite(b, opts), parts[0]) : null;
  if (!area || !side) return area;
  return side === 'inside' ? area.intersect(toPaper(obj), opts) : area.subtract(toPaper(obj), opts);
}

// The area obj's stroke covers, arrowheads and all, as [{ nodes, closed }], or
// null. Leaves obj alone (saving as .ai writes strokes it can't keep this way).
export function strokeShape(obj) {
  const area = strokeArea(obj);
  return area && !isEmpty(area) ? toSubpaths(area) : null;
}

// A square cap is a butt cap on a path made longer by half the stroke width.
function extendEnds(path, by) {
  const a = path.getTangentAt(0), b = path.getTangentAt(path.length);
  const first = path.firstSegment.point, last = path.lastSegment.point;
  if (a) path.insert(0, first.subtract(a.multiply(by)));
  if (b) path.add(last.add(b.multiply(by)));
}

// The Stroke panel's extras put back to normal, for shapes that no longer have a stroke.
const STROKE_EXTRAS = Object.fromEntries(
  ['strokeAlign', 'dashAlign', 'arrowStart', 'arrowEnd', 'arrowStartScale', 'arrowEndScale', 'arrowAlign'].map((k) => [k, DEFAULT_STYLE[k]]),
);

// Turns strokes into filled shapes. A fill stays, as its own shape behind.
export function outlineStroke() {
  const objs = selectedObjects().filter((o) => !o.image && o.stroke !== 'none' && o.strokeWidth > 0 && o.nodes.length);
  if (!objs.length) {
    flash('Select something with a stroke.');
    return;
  }
  checkpoint();
  const ids = [];
  for (const obj of objs) {
    const area = strokeArea(obj);
    if (!area || isEmpty(area)) continue;
    const line = { ...shaped(obj, toSubpaths(area)), ...STROKE_EXTRAS };
    line.fill = obj.stroke;
    line.stroke = 'none';
    const f = findObject(ed.doc, obj.id);
    const created = [line];
    if (obj.fill !== 'none') {
      const { text, ...rest } = obj;
      created.unshift({ ...rest, ...STROKE_EXTRAS, id: uid(), stroke: 'none' });
      const groups = [...(obj.groups || []), uid()];
      for (const o of created) o.groups = groups;
    }
    f.layer.objects.splice(f.index, 1, ...created);
    ids.push(...created.map((o) => o.id));
  }
  select(ids);
  changed();
}

// ---------- Eraser ----------

// Rubs out of the filled shapes in objs the area a round brush of diameter
// size covers along points. Returns false if nothing changed.
export function erase(points, size, objs) {
  const line = new paper.Path({ segments: points.map((p) => [p.x, p.y]), insert: false });
  const area = paperjsOffset.offsetStroke(line, size / 2, { join: 'round', cap: 'round', insert: false });
  const box = area.bounds, done = [];
  for (const obj of objs) {
    const b = bounds(obj);
    if (obj.fill === 'none' || !b || !box.intersects(new paper.Rectangle(b.x, b.y, b.w, b.h))) continue;
    const item = toPaper(obj), left = item.subtract(area, opts);
    if (Math.abs(Math.abs(left.area) - Math.abs(item.area)) < MIN_AREA) continue;
    done.push([obj, left]);
  }
  if (!done.length) return false;
  checkpoint();
  const kept = [];
  for (const [obj, left] of done) {
    const f = findObject(ed.doc, obj.id);
    const parts = isEmpty(left) ? [] : pieces(left).map((subs) => shaped(obj, subs, obj.name));
    if (obj.rule) for (const o of parts) o.rule = obj.rule;
    // What an extension draws the shape as (a pattern, an effect) stays.
    const ext = Object.entries(obj.ext || {}).filter(([k]) => objectRenderers.has(k) || objectWrappers.has(k));
    if (ext.length) for (const o of parts) o.ext = Object.fromEntries(ext);
    f.layer.objects.splice(f.index, 1, ...parts);
    if (ed.selection.has(obj.id)) kept.push(...parts.map((o) => o.id));
  }
  select(kept);
  changed();
  return true;
}

// ---------- Knife ----------
// The cut is a line, so it can't be subtracted: each stretch of it that
// crosses a shape from edge to edge is a chord, and each chord splits the
// outline it starts and ends on into two loops. A chord from an outline to
// one of its holes (or between two holes) splits nothing yet: it joins the
// two into one outline with a slit, which a later chord can then cut through,
// so a cut straight across an O still makes two halves.

const ON = 0.05;     // how close to an outline a chord's end must be
const EPS = 1e-4;

// Ends a node list where it began, sharing the first node.
function closeLoop(nodes) {
  const first = nodes[0], last = nodes[nodes.length - 1];
  if (nodes.length > 2 && gap(first, last) < 0.01) return [{ ...first, ix: last.ix, iy: last.iy }, ...nodes.slice(1, -1)];
  return nodes;
}

// Closed path c as nodes from offset a forward to offset b (all the way
// round when they meet), or null for nothing.
function arcNodes(c, a, b, whole = false) {
  const L = c.length, p = c.clone(opts);
  p.splitAt(Math.min(Math.max(a, 0), L - EPS));
  const d = (((b - a) % L) + L) % L;
  if (whole) return toNodes(p);
  if (d < EPS || d > L - EPS) return null;
  p.splitAt(d);
  return toNodes(p);
}

// The outline of region reg that point pt lies on, if any: { c, off }.
function onRegion(reg, pt) {
  let best = null;
  reg.forEach((contour, c) => {
    const loc = contour.getNearestLocation(pt), d = loc ? loc.point.getDistance(pt) : Infinity;
    if (d <= ON && (!best || d < best.d)) best = { c, off: loc.offset, d };
  });
  return best;
}

const inRegion = (reg, pt) => reg[0].contains(pt) && !reg.slice(1).some((h) => h.contains(pt));

// Applies one chord to the regions: the one it runs through, with both ends
// on its outlines. Returns false if there is none.
function cutWith(regs, chord) {
  const A = chord.firstSegment.point, B = chord.lastSegment.point, mid = chord.getPointAt(chord.length / 2);
  let fa = null, fb = null;
  for (let r = 0; r < regs.length && !fa; r++) {
    const a = onRegion(regs[r], A), b = a && onRegion(regs[r], B);
    if (a && b && inRegion(regs[r], mid)) [fa, fb] = [{ ...a, r }, { ...b, r }];
  }
  if (!fa) return false;
  const reg = regs[fa.r], cn = toNodes(chord), back = reverseNodes(cn);
  if (fa.c !== fb.c) {
    // Joins two outlines with a slit.
    const loop = closeLoop(connect(connect(connect(arcNodes(reg[fa.c], fa.off, fa.off, true), cn), arcNodes(reg[fb.c], fb.off, fb.off, true)), back));
    const keep = Math.min(fa.c, fb.c), gone = Math.max(fa.c, fb.c);
    regs[fa.r] = reg.map((c, i) => (i === keep ? toPaperPath(loop, true) : c)).filter((_, i) => i !== gone);
    return true;
  }
  const C = reg[fa.c], L = C.length, others = reg.filter((_, i) => i !== fa.c);
  const d = (((fa.off - fb.off) % L) + L) % L;
  if (d < EPS || d > L - EPS) {
    // The chord comes back to where it went in: a loop, which cuts out
    // what it encloses. Its piece turns the way outlines do, and what is
    // left gets the loop as part of the hole it touches (or as a new hole).
    const loop = toPaperPath(closeLoop(cn), true);
    if (Math.abs(loop.area) < MIN_AREA) return true;
    const same = Math.sign(loop.area) === Math.sign(C.area);
    const along = same ? cn : back, against = same ? back : cn;
    const whole = arcNodes(C, fa.off, fa.off, true);
    const outer = fa.c === 0;
    const piece = toPaperPath(closeLoop(outer ? along : against), true);
    const left = toPaperPath(closeLoop(connect(outer ? against : along, whole)), true);
    const holes = outer ? others : others.slice(1), moved = holes.filter((h) => piece.contains(h.interiorPoint));
    const kept = holes.filter((h) => !moved.includes(h));
    regs.splice(fa.r, 1, outer ? [left, ...kept] : [others[0], ...kept, left], [piece, ...moved]);
    return true;
  }
  const one = toPaperPath(closeLoop(connect(cn, arcNodes(C, fb.off, fa.off))), true);
  const two = toPaperPath(closeLoop(connect(back, arcNodes(C, fa.off, fb.off))), true);
  if (Math.abs(one.area) < MIN_AREA || Math.abs(two.area) < MIN_AREA) return true;   // cuts nothing off
  if (fa.c === 0) {
    const inOne = others.filter((h) => one.contains(h.interiorPoint));
    regs.splice(fa.r, 1, [one, ...inOne], [two, ...others.filter((h) => !inOne.includes(h))]);
  } else {
    // Cut across from a hole to itself: the bit cut off becomes a piece of
    // its own, and the hole takes in the rest of the cut.
    const [small, big] = Math.abs(one.area) < Math.abs(two.area) ? [one, two] : [two, one];
    small.reverse();
    const holes = others.slice(1), moved = holes.filter((h) => small.contains(h.interiorPoint));
    regs.splice(fa.r, 1, [others[0], ...holes.filter((h) => !moved.includes(h)), big], [small, ...moved]);
  }
  return true;
}

// The pieces shape item falls into when cut along the open path cut, each as
// [outline, ...holes]; just one if the cut doesn't go right through it.
function slice(item, cut) {
  const inside = cut.intersect(item, { trace: false, insert: false });
  const ends = (c) => [c.firstSegment.point, c.lastSegment.point].every((p) => item.getNearestPoint(p).getDistance(p) <= ON);
  const chords = contours(inside).filter((c) => !c.closed && c.length > EPS && ends(c));
  if (!chords.length) return null;
  const regs = regions(item), done = [];
  for (const chord of chords.flatMap(unloop)) {
    // Split where it crosses chords already cut, so each piece ends on an outline.
    const at = [...new Set(done.flatMap((d) => chord.getIntersections(d).map((x) => x.offset)))].sort((a, b) => b - a);
    const parts = [];
    let rest = chord;
    for (const o of at) {
      if (o < EPS || o > rest.length - EPS) continue;
      const tail = rest.splitAt(o);
      if (tail) parts.unshift(tail);
    }
    for (const part of [rest, ...parts]) cutWith(regs, part);
    done.push(chord);
  }
  return regs.length > 1 ? regs : null;
}

// A chord that crosses itself is a chord with a loop on it: the chord
// without the loop is cut first, then the loop, which cuts out what it encloses.
function unloop(c) {
  const x = c.getIntersections().find((v) => Math.abs(v.offset - v.intersection.offset) > EPS);
  if (!x) return [c];
  const o1 = Math.min(x.offset, x.intersection.offset), o2 = Math.max(x.offset, x.intersection.offset);
  if (o1 < EPS || o2 > c.length - EPS) return [c];
  const head = c.clone(opts), loop = head.splitAt(o1), tail = loop.splitAt(o2 - o1);
  const rest = toPaperPath(connect(toNodes(head), toNodes(tail)), false);
  return [...unloop(rest), ...unloop(loop)];
}

// Cuts closed and filled shapes in objs along the line through points, into
// separate shapes. tolerance smooths a freehand line. Returns false if
// nothing was cut.
export function knife(points, objs, tolerance = 0) {
  const cut = new paper.Path({ segments: points.map((p) => [p.x, p.y]), insert: false });
  if (tolerance > 0 && points.length > 2) cut.simplify(tolerance);
  const box = cut.bounds.expand(1), done = [];
  for (const obj of objs) {
    const b = bounds(obj);
    if ((obj.fill === 'none' && !obj.closed) || !b || !box.intersects(new paper.Rectangle(b.x, b.y, b.w, b.h))) continue;
    const raw = toPaper(obj);
    if (!cut.getIntersections(raw).length) continue;
    const parts = slice(raw.unite(undefined, opts), cut);
    if (parts) done.push([obj, parts]);
  }
  if (!done.length) return false;
  checkpoint();
  const kept = [];
  for (const [obj, parts] of done) {
    const f = findObject(ed.doc, obj.id);
    const made = parts.map((r) => {
      const { text, subs, rule, nodes, closed, widths, ...rest } = obj;
      return setSubpaths({ ...structuredClone(rest), id: uid() }, r.map((c) => ({ nodes: toNodes(c), closed: true })));
    });
    f.layer.objects.splice(f.index, 1, ...made);
    if (ed.selection.has(obj.id)) kept.push(...made.map((o) => o.id));
  }
  select(kept);
  changed();
  return true;
}

// ---------- Shape Builder ----------

// The separate areas the shapes in objs make where they overlap, as Divide
// finds them: [{ like, item, d }], like being the object whose look it has.
export function shapeFaces(objs) {
  return OPS.divide(objs.map((obj) => ({ obj, item: toPaper(obj) }))).flatMap(([like, item]) => regions(item).map((r) => {
    const face = new paper.CompoundPath({ children: r.map((c) => c.clone(opts)), insert: false });
    return { like, item: face, d: face.pathData };
  }));
}

// The face under (x, y), if any.
export const faceAt = (faces, x, y) => faces.find((f) => f.item.contains(new paper.Point(x, y))) || null;

// Swaps the shapes in objs for their faces: those in merge become one shape
// with the look of the first, those in drop go, and the rest stay, each a
// shape of its own.
export function buildShapes(objs, faces, merge, drop) {
  checkpoint();
  const created = [];
  if (merge.length) {
    const united = merge.slice(1).reduce((a, f) => a.unite(f.item, opts), merge[0].item);
    created.push(shaped(merge[0].like, toSubpaths(united), merge[0].like.name));
  }
  for (const f of faces) if (!merge.includes(f) && !drop.includes(f)) created.push(shaped(f.like, toSubpaths(f.item), f.like.name));
  if (created.length) replaceWith(objs, created);
  else {
    const ids = new Set(objs.map((o) => o.id));
    for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !ids.has(o.id));
    select([]);
    changed();
  }
}

// ---------- Blob Brush ----------

const samePaint = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Paints the area a round brush of diameter size covers along points as a
// shape filled with paint, merged with the unstroked shapes of the same fill
// in objs that it touches. Returns the shape.
export function blob(points, size, paint, objs) {
  const line = new paper.Path({ segments: points.map((p) => [p.x, p.y]), insert: false });
  let area = points.length > 1
    ? paperjsOffset.offsetStroke(line, size / 2, { join: 'round', cap: 'round', insert: false })
    : new paper.Path.Circle({ center: [points[0].x, points[0].y], radius: size / 2, insert: false });
  area = area.unite(undefined, opts);
  const box = area.bounds, merged = [];
  for (const o of objs) {
    const b = bounds(o);
    if (o.stroke !== 'none' || !samePaint(o.fill, paint) || !b || !box.intersects(new paper.Rectangle(b.x, b.y, b.w, b.h))) continue;
    const item = toPaper(o), both = area.intersect(item, opts);
    if (isEmpty(both) && !area.getIntersections(item).length) continue;
    area = area.unite(item, opts);
    merged.push(o);
  }
  checkpoint();
  const made = shaped({ ...DEFAULT_STYLE, fill: paint, stroke: 'none', opacity: 1 }, toSubpaths(area));
  if (merged.length) {
    replaceWith(merged, [made]);
    return made;
  }
  insertObjects(activeLayer(ed.doc), [made]);
  select([made.id]);
  changed();
  return made;
}

// ---------- Smooth and Path Eraser ----------

// The [start, end] node indices of the stretch of nodes (open, as a list) that
// near() covers, or null.
function coveredRun(nodes, near) {
  let first = -1, last = -1;
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i], b = nodes[i + 1];
    let hit = false;
    for (let k = 0; k <= 8 && !hit; k++) {
      const q = pointAtSeg(a, b, k / 8);
      hit = near(q.x, q.y);
    }
    if (!hit) continue;
    if (first < 0) first = i;
    last = i + 1;
  }
  return first < 0 ? null : [first, last];
}

function pointAtSeg(a, b, t) {
  const m = 1 - t;
  return {
    x: m * m * m * a.x + 3 * m * m * t * a.ox + 3 * m * t * t * b.ix + t * t * t * b.x,
    y: m * m * m * a.y + 3 * m * m * t * a.oy + 3 * m * t * t * b.iy + t * t * t * b.y,
  };
}

// Smooth tool: evens out the stretch of each path the brush passes over,
// bumps narrower than radius first, and refits it with curves (within
// tolerance). Returns whether anything changed.
export function smoothPaths(objs, near, tolerance, radius, save = true) {
  const edits = [];
  for (const obj of objs) {
    let touched = false;
    const subs = subpaths(obj).map((s) => {
      let { nodes } = s;
      if (nodes.length < 3) return s;
      // A closed path is opened where the brush isn't, so the stretch can't wrap.
      let shift = 0;
      if (s.closed) {
        shift = nodes.findIndex((n) => !near(n.x, n.y));
        if (shift < 0) return s;
        nodes = [...nodes.slice(shift), ...nodes.slice(0, shift), nodes[shift]];
      }
      const run = coveredRun(nodes, near);
      if (!run || run[1] - run[0] < 2) return s;
      const [i0, i1] = run;
      // Points along the stretch, evened out by a running average a few
      // times over (its ends stay put), then fitted with curves.
      const part = toPaperPath(nodes.slice(i0, i1 + 1), false), L = part.length;
      const count = Math.max(2, Math.min(4000, Math.ceil(L / (tolerance / 2))));
      let pts = [];
      for (let i = 0; i <= count; i++) pts.push(part.getPointAt((L * i) / count));
      const k = Math.max(1, Math.round(radius / (L / count)));
      for (let pass = 0; pass < 3; pass++) {
        pts = pts.map((q, i) => {
          if (i === 0 || i === pts.length - 1) return q;
          const lo = Math.max(0, i - k), hi = Math.min(pts.length - 1, i + k);
          let x = 0, y = 0;
          for (let j = lo; j <= hi; j++) { x += pts[j].x; y += pts[j].y; }
          return new paper.Point(x / (hi - lo + 1), y / (hi - lo + 1));
        });
      }
      const smooth = new paper.Path({ segments: pts, insert: false });
      smooth.simplify(tolerance);
      const fitted = toNodes(smooth);
      fitted[0] = { ...fitted[0], ix: nodes[i0].ix, iy: nodes[i0].iy };
      const z = fitted.length - 1;
      fitted[z] = { ...fitted[z], ox: nodes[i1].ox, oy: nodes[i1].oy };
      let out = [...nodes.slice(0, i0), ...fitted, ...nodes.slice(i1 + 1)];
      if (s.closed) out = closeLoop(out);
      touched = true;
      return { nodes: out, closed: s.closed };
    });
    if (touched) edits.push([obj, subs]);
  }
  if (!edits.length) return false;
  if (save) checkpoint();
  for (const [obj, subs] of edits) setSubpaths(obj, subs);
  changed();
  return true;
}

// Path Eraser: takes away the parts of each path in objs that near() covers.
// What is left of a path is open, and each separate piece is a path of its own.
export function erasePaths(objs, near, step, save = true) {
  const edits = [];
  for (const obj of objs) {
    const keep = [];
    let cut = false;
    for (const s of subpaths(obj)) {
      if (s.nodes.length < 2) continue;
      const path = toPaperPath(s.nodes, s.closed), L = path.length;
      const n = Math.max(2, Math.min(20000, Math.ceil(L / step)));
      const gone = [];
      for (let i = 0; i <= n; i++) {
        const p = path.getPointAt((L * i) / n);
        gone.push(!!p && near(p.x, p.y));
      }
      if (!gone.some(Boolean)) { keep.push({ nodes: s.nodes, closed: s.closed }); continue; }
      cut = true;
      // Stretches still there, as [from, to] offsets; a closed path's last
      // stretch carries on into its first.
      const spans = [];
      let from = null;
      for (let i = 0; i <= n; i++) {
        if (!gone[i] && from === null) from = i;
        if ((gone[i] || i === n) && from !== null) {
          const to = gone[i] ? i - 1 : i;
          if (to > from) spans.push([(L * from) / n, (L * to) / n]);
          from = null;
        }
      }
      if (s.closed && spans.length > 1 && spans[0][0] === 0 && spans[spans.length - 1][1] >= L - 1e-9) {
        const last = spans.pop();
        spans[0] = [last[0], spans[0][1] + L];
      }
      for (const [a, b] of spans) {
        const piece = s.closed ? arcNodes(path, a % L, b % L) : (() => {
          const p = path.clone(opts);
          if (b < L - EPS) p.splitAt(b);
          return toNodes(a > EPS ? p.splitAt(a) : p);
        })();
        if (piece && piece.length > 1) keep.push({ nodes: piece, closed: false });
      }
    }
    if (cut) edits.push([obj, keep]);
  }
  if (!edits.length) return false;
  if (save) checkpoint();
  const kept = [];
  for (const [obj, subs] of edits) {
    const f = findObject(ed.doc, obj.id);
    const { text, subs: _, rule, nodes, closed, widths, ...rest } = obj;
    const made = subs.map((s) => setSubpaths({ ...structuredClone(rest), id: uid() }, [s]));
    f.layer.objects.splice(f.index, 1, ...made);
    if (ed.selection.has(obj.id)) kept.push(...made.map((o) => o.id));
  }
  select(kept);
  changed();
  return true;
}

// ---------- Join tool ----------

// Join tool: joins the two open ends in objs nearest the scrub (points), or
// closes one path whose two ends it passes. Where the paths overlap, the
// ends past where they cross are trimmed off. reach is how close counts.
export function joinScrub(objs, points, reach) {
  const line = new paper.Path({ segments: points.map((p) => [p.x, p.y]), insert: false });
  const nearLine = (q) => {
    if (points.length === 1) return Math.hypot(q.x - points[0].x, q.y - points[0].y);
    return line.getNearestPoint(new paper.Point(q.x, q.y)).getDistance(new paper.Point(q.x, q.y));
  };
  const ends = [];
  for (const o of objs) {
    if (o.subs || o.closed || o.nodes.length < 2) continue;
    for (const last of [false, true]) {
      const n = last ? o.nodes[o.nodes.length - 1] : o.nodes[0];
      const d = nearLine(n);
      if (d <= reach) ends.push({ o, last, n, d });
    }
  }
  // Paths that cross under the scrub are trimmed there, even if their ends are further off.
  const crossing = [];
  for (let i = 0; i < objs.length; i++) {
    for (let j = i + 1; j < objs.length; j++) {
      const a = objs[i], b = objs[j];
      if (a.subs || b.subs || a.closed || b.closed || a.nodes.length < 2 || b.nodes.length < 2) continue;
      const pa = toPaperPath(a.nodes, false), pb = toPaperPath(b.nodes, false);
      for (const x of pa.getIntersections(pb)) if (nearLine(x.point) <= reach) crossing.push({ a, b, pa, pb, x, d: nearLine(x.point) });
    }
  }
  if (crossing.length) {
    const { a, b, pa, pb, x } = crossing.sort((p, q) => p.d - q.d)[0];
    // Keep the longer side of each path, so the bit that overshoots goes.
    const side = (path, off) => {
      const head = path.clone(opts), tail = head.splitAt(off);
      return !tail || head.length >= tail.length ? { nodes: toNodes(head), toward: true } : { nodes: toNodes(tail), toward: false };
    };
    const ka = side(pa, x.offset), kb = side(pb, x.intersection.offset);
    const first = ka.toward ? ka.nodes : reverseNodes(ka.nodes);   // ends at the crossing
    const second = kb.toward ? reverseNodes(kb.nodes) : kb.nodes;   // starts at it
    return finishJoin(a, b, connect(first, second));
  }
  if (!ends.length) return false;
  ends.sort((p, q) => p.d - q.d);
  const one = ends[0], other = ends.find((e) => e.o !== one.o) || ends.find((e) => e !== one);
  if (!other) return false;
  if (other.o === one.o) {
    checkpoint();
    const n = one.o.nodes;
    if (n.length > 2 && gap(n[0], n[n.length - 1]) < 0.01) one.o.nodes = [{ ...n[0], ix: n[n.length - 1].ix, iy: n[n.length - 1].iy }, ...n.slice(1, -1)];
    one.o.closed = true;
    select([one.o.id]);
    changed();
    return true;
  }
  const first = one.last ? one.o.nodes : reverseNodes(one.o.nodes);
  const second = other.last ? reverseNodes(other.o.nodes) : other.o.nodes;
  return finishJoin(one.o, other.o, connect(first, second));
}
function finishJoin(keep, gone, nodes) {
  checkpoint();
  keep.nodes = nodes;
  delete keep.widths;
  for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => o !== gone);
  select([keep.id]);
  changed();
  return true;
}

// ---------- Join and curve fitting ----------

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Connects the end of a to the start of b: one shared point if they touch,
// otherwise a straight segment.
function connect(a, b) {
  const p = a[a.length - 1], q = b[0];
  if (gap(p, q) < 0.01) return [...a.slice(0, -1), { ...p, ox: p.x + q.ox - q.x, oy: p.y + q.oy - q.y }, ...b.slice(1)];
  return [...a.slice(0, -1), { ...p, ox: p.x, oy: p.y }, { ...q, ix: q.x, iy: q.y }, ...b.slice(1)];
}

// Ctrl+J: closes one open path, or joins several at their nearest ends.
export function join() {
  const objs = selectedObjects().filter((o) => !o.subs && !o.closed && o.nodes.length > 1);
  if (!objs.length) {
    flash('Select an open path, or two or more open paths, to join.');
    return;
  }
  checkpoint();
  const keep = objs[objs.length - 1];
  if (objs.length === 1) {
    const n = keep.nodes;
    if (n.length > 2 && gap(n[0], n[n.length - 1]) < 0.01) {
      const last = n[n.length - 1];
      keep.nodes = [{ ...n[0], ix: last.ix, iy: last.iy }, ...n.slice(1, -1)];
    }
    keep.closed = true;
  } else {
    const list = objs.map((o) => o.nodes);
    while (list.length > 1) {
      let best = null;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          for (const a of [list[i], reverseNodes(list[i])]) {
            for (const b of [list[j], reverseNodes(list[j])]) {
              const d = gap(a[a.length - 1], b[0]);
              if (!best || d < best.d) best = { d, i, j, a, b };
            }
          }
        }
      }
      list[best.i] = connect(best.a, best.b);
      list.splice(best.j, 1);
    }
    keep.nodes = list[0];
    const gone = new Set(objs.slice(0, -1).map((o) => o.id));
    for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !gone.has(o.id));
  }
  select([keep.id]);
  changed();
}

// Fits a smooth path through freehand points, staying within tolerance.
export function fitCurve(points, closed, tolerance) {
  const path = new paper.Path({ segments: points.map((p) => [p.x, p.y]), closed, insert: false });
  path.simplify(tolerance);
  return toNodes(path);
}

// Nodes for SVG path data, arcs and all: [{ nodes, closed }].
export function parsePathData(d) {
  const item = new paper.CompoundPath({ pathData: d, insert: false });
  return [...item.children].map((c) => ({
    nodes: c.segments.length > 1 ? toNodes(c) : c.segments.map((s) => node(s.point.x, s.point.y)), closed: c.closed,
  }));
}

// ---------- Live Paint ----------

// Turns shapes into a Live Paint group: every area they enclose becomes a
// face that holds only a fill, and above the faces the shapes themselves stay
// as the edges, keeping only their strokes. Returns the group's id, or null
// if the shapes enclose nothing.
export function livePaint(objs) {
  const faces = shapeFaces(objs);
  if (!faces.length) return null;
  checkpoint();
  const made = faces.map((f) => ({ ...shaped(f.like, toSubpaths(f.item), 'Face'), stroke: 'none' }));
  const edges = objs.filter((o) => o.stroke !== 'none').map((o) => ({ ...structuredClone(o), id: uid(), fill: 'none', name: 'Edge' }));
  replaceWith(objs, [...made, ...edges], true);
  const group = made[0].groups[made[0].groups.length - 1];
  groupLooks.set(group, { name: LIVE_PAINT });
  return group;
}
export const LIVE_PAINT = 'Live Paint';
