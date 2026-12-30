// Automatic page numbers. A document may number its pages itself
// (doc.pageNumbers, see doc.js): every page gets a number, set in live type
// from a style, on a badge behind it, drawn over all the page's artwork. The
// numbers are not objects in the layers. Like a parent page's artwork they
// are made afresh from the model: on the canvas (a canvas layer, #page-numbers)
// and in every export of a page (an export layer, numbersOver()), so a PDF,
// PNG, SVG, the page thumbnails and Preflight's sizes all have them. Artwork
// that isn't a page (Asset Export, slices) gets none. index.js hands these to
// the app; with the extension off, documents keep their numbers' data.
//
// A badge is made for the bottom-left corner of a page: a made shape is drawn
// that way, and artwork taken from the selection is turned to it. On the
// right it is mirrored, at the top flipped, so the corner that touches the
// page's corner stays the one in the corner; the number itself is never
// mirrored. Outside and inside go by the page's number: odd pages are
// right-hand pages.
//
// A page's own choice (board.number: hidden, another place or another style)
// is set by /js/boards.js (setPageNumber, plain data, so a document mode can
// offer it too), from the Pages panel, the Type menu or by handling the number
// on the canvas with the Selection tool (select, drag to another place,
// Delete, double-click for the dialog). page-numbers-dialog.js is the dialog,
// page-numbers-adopt.js takes over a book numbered by hand.

import { ed, changed, checkpoint, flash, select } from '/js/editor.js';
import { uid, groupLooks, newLayer, newPath, DEFAULT_STYLE } from '/js/doc.js';
import { pathData, bounds, mapNodes, transformNow, flatten, subpaths, KAPPA, node, translate } from '/js/geometry.js';
import { objectMarkup } from '/js/markup.js';
import { PAGE_MARK, setTypeNow, prepareText } from '/js/type.js';
import { pagesOf, numbering, isLeft, styleFor, sideOn, setOwn, ownWords, pageName, setPageNumber } from '/js/boards.js';

// What a page asks of its number is plain data, kept in /js/boards.js.
export { styleFor, sideOn, setOwn, ownWords, pageName, setPageNumber };

// dialog is filled in by the dialog, which imports this module. scope, by
// another extension (Document Chain): () => null, or { label, picked, run },
// more documents the dialog's Apply to offers; run({ replace, keepColours })
// comes after OK: whether hand-placed numbers are to be replaced there, and
// whether each document's numbers stay in their own colours.
export const numberHooks = { dialog: null, scope: null };

export const numbersOn = (doc = ed.doc) => !!doc.pageNumbers?.on;

const r5 = (v) => Math.round(v * 1e4) / 1e4;

// ---------- the number itself ----------

const typeCache = new Map();   // family|style|size|tracking|label -> { nodes, subs, d, b }
const loadingFonts = new Map(), triedFonts = new Set();
export const missingFonts = new Set();
const fontKey = (s) => `${s.family}|${s.style}`;

// A piece of live type holding just a page number, for type.js to set.
function numberText(s, label) {
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: s.color, stroke: 'none' }, label);
  o.text = { content: PAGE_MARK, page: label, pages: '', family: s.family, style: s.style, size: s.size, leading: 0, tracking: s.tracking, align: 'left', w: 0, m: [1, 0, 0, 1, 0, 0], glyphs: [] };
  return o;
}

// Loads a style's font; the canvas is drawn again once it is in.
function loadFont(s) {
  const k = fontKey(s);
  if (!loadingFonts.has(k)) {
    loadingFonts.set(k, prepareText([numberText(s, '0')]).then((missing) => {
      for (const m of missing) missingFonts.add(m);
      triedFonts.add(k);
      changed();
    }).finally(() => loadingFonts.delete(k)));
  }
  return loadingFonts.get(k);
}

// The outlines of label in style s at the origin, or null while its font loads.
export function setNumber(s, label) {
  const key = `${fontKey(s)}|${s.size}|${s.tracking}|${label}`;
  const hit = typeCache.get(key);
  if (hit) return hit;
  const o = numberText(s, label);
  if (!setTypeNow(o)) {
    if (!triedFonts.has(fontKey(s))) loadFont(s);
    return null;
  }
  const made = { nodes: o.nodes, subs: o.subs, d: pathData(o), b: bounds(o) || { x: 0, y: 0, w: 0, h: 0 } };
  if (typeCache.size > 4000) typeCache.delete(typeCache.keys().next().value);
  typeCache.set(key, made);
  return made;
}

// Waits until every style's font is in, so exports can set the numbers.
export async function numbersReady(doc = ed.doc) {
  if (!doc.pageNumbers?.on) return;
  await Promise.all(doc.pageNumbers.styles.map((s) => (triedFonts.has(fontKey(s)) ? null : loadFont(s))));
}

// ---------- the badge ----------

// A rectangle with its own radius at each corner, [tl, tr, br, bl], as nodes.
export function roundRect(x, y, w, h, radii) {
  const r = radii.map((v) => Math.max(0, Math.min(v, w / 2, h / 2)));
  const out = [];
  // Each corner: where its curve starts and ends, and which way its handles go.
  const corner = (k, ax, ay, bx, by, adx, ady, bdx, bdy) => {
    const kk = KAPPA * r[k];
    if (!r[k]) { out.push(node(ax, ay)); return; }
    out.push({ x: ax, y: ay, ix: ax, iy: ay, ox: ax + adx * kk, oy: ay + ady * kk });
    out.push({ x: bx, y: by, ix: bx + bdx * kk, iy: by + bdy * kk, ox: bx, oy: by });
  };
  corner(0, x, y + r[0], x + r[0], y, 0, -1, -1, 0);
  corner(1, x + w - r[1], y, x + w, y + r[1], 1, 0, 0, -1);
  corner(2, x + w, y + h - r[2], x + w - r[2], y + h, 0, 1, 1, 0);
  corner(3, x + r[3], y + h, x, y + h - r[3], -1, 0, 0, 1);
  return out;
}

const shapeObj = (nodes, fill, name) => newPath(nodes, true, { ...DEFAULT_STYLE, fill, stroke: 'none' }, name);

// Strips that carry the badge on into the bleed where it touches the page's
// edges: for each shape touching the side edge (x = 0) or the end edge
// (y = h), a band of its colour beyond it, placed just above it.
function bleedStrips(objs, w, h, bleed, side, end) {
  const out = [];
  const tol = 0.25;
  for (const o of objs) {
    out.push(o);
    const fill = typeof o.fill === 'string' ? o.fill : o.fill?.stops?.[0]?.[1];
    if (!fill || fill === 'none') continue;
    const pts = subpaths(o).flatMap((sp) => flatten(sp, 8));
    if (side) {
      const ys = pts.filter((p) => Math.abs(p.x) <= tol).map((p) => p.y);
      if (ys.length) {
        const y0 = Math.min(...ys), y1 = end && Math.max(...ys) >= h - tol ? h + bleed : Math.max(...ys);
        if (y1 - y0 > 0.5) out.push(shapeObj(roundRect(-bleed, y0, bleed + 0.05, y1 - y0, [0, 0, 0, 0]), fill, 'Bleed'));
      }
    }
    if (end) {
      const xs = pts.filter((p) => Math.abs(p.y - h) <= tol).map((p) => p.x);
      if (xs.length) {
        const x0 = side && Math.min(...xs) <= tol ? -bleed : Math.min(...xs), x1 = Math.max(...xs);
        if (x1 - x0 > 0.5) out.push(shapeObj(roundRect(x0, h - 0.05, x1 - x0, bleed + 0.05, [0, 0, 0, 0]), fill, 'Bleed'));
      }
    }
  }
  return out;
}

// A style's badge, made for the bottom-left corner: { w, h, cx, cy, objs,
// html }, or null for none. cornered: the badge sits at a side, so the made
// shape may square its corner. bleed with side and end: run it on into the
// bleed past those edges. Kept per style object.
const badges = new WeakMap();
function badgeOf(s, cornered, bleed = 0, side = false, end = false) {
  if (s.badge === 'none') return null;
  let made = badges.get(s);
  if (!made) badges.set(s, made = new Map());
  const key = `${cornered}|${bleed}|${side}|${end}`;
  if (made.has(key)) return made.get(key);
  let w, h, cx, cy, objs;
  if (s.badge === 'art' && s.art) {
    const a = s.art, fx = a.corner[1] === 'r', fy = a.corner[0] === 't';
    ({ w, h } = a);
    const fn = (x, y) => [fx ? w - x : x, fy ? h - y : y];
    objs = a.objs.map((o) => {
      const c = { ...structuredClone(o), id: uid() };
      transformNow(c, fn);
      return c;
    });
    [cx, cy] = fn(a.cx, a.cy);
  } else {
    const { w: iw, h: ih, fill, line, weight, radius, square } = s.shape;
    const sq = square && cornered, ring = weight > 0 && line !== 'none' ? weight : 0;
    w = iw + 2 * weight;
    h = ih + 2 * weight;
    cx = w / 2;
    cy = h / 2;
    objs = [];
    const outer = radius > 0 ? radius + weight : 0;
    if (ring) objs.push(shapeObj(roundRect(0, 0, w, h, [outer, outer, outer, sq ? 0 : outer]), line, 'Badge Outline'));
    if (fill !== 'none') objs.push(shapeObj(roundRect(weight, weight, iw, ih, [radius, radius, radius, sq ? 0 : radius]), fill, 'Badge'));
  }
  if (bleed > 0 && (side || end)) objs = bleedStrips(objs, w, h, bleed, side, end);
  const badge = { w, h, cx, cy, objs, html: objs.map((o) => objectMarkup(o, pathData(o))).join('') };
  made.set(key, badge);
  return badge;
}

// ---------- where a number goes ----------

// Page number n (shown as label) on page, with its own choice over: { page,
// style, v, side, label, box, m, badge, type, tx, ty }, or null when it shows
// none (or its font isn't in yet). m maps the badge onto the page; the
// number's outlines go at tx, ty.
export function placeNumber(doc, page, n, label, over = page.number) {
  if (!doc.pageNumbers?.on || over?.hidden) return null;
  const s = styleFor(doc, page, over);
  const v = over?.v || s.v, side = over?.h || sideOn(s.h, n);
  const type = setNumber(s, label);
  if (!type) return null;
  // Into the bleed only past an outer edge: on facing pages the spine is not one.
  const bleed = s.bleed && doc.pdf?.bleed > 0 ? doc.pdf.bleed : 0;
  const outer = side !== 'center' && (!doc.pdf?.facing || (isLeft(doc, page) ? side === 'left' : side === 'right'));
  const badge = badgeOf(s, side !== 'center', bleed, bleed > 0 && outer && s.dx <= 0.01, bleed > 0 && s.dy <= 0.01);
  const bw = badge ? badge.w : type.b.w, bh = badge ? badge.h : type.b.h;
  const x = side === 'left' ? page.x + s.dx : side === 'right' ? page.x + page.width - s.dx - bw : page.x + (page.width - bw) / 2;
  const y = v === 'top' ? page.y + s.dy : page.y + page.height - s.dy - bh;
  const fx = side === 'right', fy = v === 'top';
  const m = [fx ? -1 : 1, 0, 0, fy ? -1 : 1, fx ? x + bw : x, fy ? y + bh : y];
  let tx = x - type.b.x, ty = y - type.b.y;
  if (badge) {
    const px = badge.cx + s.nx, py = badge.cy - s.ny;
    tx = m[0] * px + m[4] - (type.b.x + type.b.w / 2);
    ty = m[3] * py + m[5] - (type.b.y + type.b.h / 2);
  }
  return { page, style: s, v, side, n, label, box: { x, y, w: bw, h: bh }, m, badge, type, tx, ty };
}

const entryOf = (doc, page) => numbering(doc).find((e) => e.page === page || e.page.id === page.id) || null;

// Every page's number: page id -> place (pages that show none are left out).
export function placesOf(doc = ed.doc, only = null) {
  const out = new Map();
  if (!doc.pageNumbers?.on) return out;
  for (const e of numbering(doc)) {
    if (only && !only.includes(e.page.id)) continue;
    const p = placeNumber(doc, e.page, e.n, e.label);
    if (p) out.set(e.page.id, p);
  }
  return out;
}

export function placeMarkup(p) {
  const badge = p.badge ? `<g transform="matrix(${p.m.map(r5).join(' ')})">${p.badge.html}</g>` : '';
  return `${badge}<path transform="translate(${r5(p.tx)} ${r5(p.ty)})" d="${p.type.d}" fill="${p.style.color}"/>`;
}

// Every export of a page draws its number over the artwork. A sheet that is
// a spread names both its pages; a box that is no board (an asset) has none.
export function numbersOver(doc, board) {
  if (!doc.pageNumbers?.on || !board?.id) return '';
  const ids = board.sheet || [board.id];
  const places = placesOf(doc, ids);
  return ids.map((id) => (places.has(id) ? `    <g>${placeMarkup(places.get(id))}</g>\n` : '')).join('');
}

// The canvas's numbers: [{ id, key, html }], key the page's id. Each has a
// clear box over it that the Selection tool picks it by (data-pick). The one
// being dragged is drawn faded where the pointer has it.
export function canvasNumbers(doc = ed.doc) {
  const out = [], drag = ed.ui.numberDrag;
  for (const [id, p] of placesOf(doc)) {
    const b = p.box;
    let html = `<g pointer-events="none">${placeMarkup(p)}</g><rect data-pick="${id}" x="${r5(b.x)}" y="${r5(b.y)}" width="${r5(b.w)}" height="${r5(b.h)}" fill="transparent"/>`;
    if (drag?.page === id) html = `<g transform="translate(${r5(drag.dx)} ${r5(drag.dy)})" opacity="0.55">${html}</g>`;
    out.push({ id, key: id, html });
  }
  return out;
}

// ---------- a page's own choice ----------

const pageBy = (doc, id) => pagesOf(doc).find((p) => p.id === id) || null;

// ---------- on the canvas, with the Selection tool ----------

// The box of a page's number as it shows, or null.
export function numberBox(id, doc = ed.doc) {
  const page = pageBy(doc, id), e = page && entryOf(doc, page);
  return (e && placeNumber(doc, page, e.n, e.label)?.box) || null;
}

// The number nearest to where a drag of page's number by dx, dy ends up:
// its choice { style, v, h }, and that place.
function nearest(doc, page, dx, dy) {
  const e = entryOf(doc, page), now = placeNumber(doc, page, e.n, e.label);
  if (!now) return null;
  const cx = now.box.x + now.box.w / 2 + dx, cy = now.box.y + now.box.h / 2 + dy;
  let best = null;
  for (const v of ['top', 'bottom']) {
    for (const h of ['left', 'center', 'right']) {
      const own = { ...(page.number?.style && { style: page.number.style }), v, h };
      const p = placeNumber(doc, page, e.n, e.label, own);
      if (!p) continue;
      const d = Math.hypot(p.box.x + p.box.w / 2 - cx, p.box.y + p.box.h / 2 - cy);
      if (!best || d < best.d) best = { d, own, place: p };
    }
  }
  return best;
}

// The outlines the overlay shows: [{ cls, x, y, w, h }].
export function numberMarks() {
  if (ed.tool !== 'select' || ed.ui.temp || ed.selection.size) return [];
  const drag = ed.ui.numberDrag, id = drag?.page || ed.ui.number;
  const box = id && numberBox(id);
  if (!box) return [];
  if (!drag) return [{ cls: 'ov-box', ...box }];
  const to = nearest(ed.doc, pageBy(ed.doc, id), drag.dx, drag.dy);
  return [{ cls: 'ov-box', x: box.x + drag.dx, y: box.y + drag.dy, w: box.w, h: box.h }, ...(to ? [{ cls: 'ov-num-target', ...to.place.box }] : [])];
}

let grab = null;   // { page, start, moved, open }

// The Selection tool hands a press on a number here. dbl: a double-click.
export const numberGesture = {
  down(p, dbl) {
    const page = p.pick?.key ?? p.num;
    ed.ui.number = page;
    if (ed.selection.size) select([]);
    grab = { page, start: p, moved: false, open: dbl };
    changed('overlay');
  },
  move(p) {
    if (!grab) return;
    if (!grab.moved && Math.hypot(p.sx - grab.start.sx, p.sy - grab.start.sy) < 3) return;
    grab.moved = true;
    ed.ui.numberDrag = { page: grab.page, dx: p.x - grab.start.x, dy: p.y - grab.start.y };
    changed('overlay');
  },
  up() {
    const g = grab, drag = ed.ui.numberDrag;
    grab = null;
    ed.ui.numberDrag = null;
    if (!g) return;
    if (g.moved && drag) {
      const doc = ed.doc, page = pageBy(doc, g.page), to = page && nearest(doc, page, drag.dx, drag.dy);
      if (to) {
        const e = entryOf(doc, page), before = JSON.stringify(page.number || null);
        checkpoint();
        setOwn(doc, page, e.n, to.own);
        if (JSON.stringify(page.number || null) === before) ed.undoStack.pop();
        else flash(`${pageName(doc, page)}: page number ${ownWords(doc, page)}.`);
      }
      changed();
      return;
    }
    changed('overlay');
    if (g.open) numberHooks.dialog?.();
  },
  // Delete hides the number on its page; Esc lets go of it.
  key(e) {
    if (!ed.ui.number || ed.selection.size) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      setPageNumber([ed.ui.number], 'hidden');
      ed.ui.number = null;
      return true;
    }
    if (e.key === 'Escape') {
      ed.ui.number = null;
      changed('overlay');
      return true;
    }
    return false;
  },
  // A press anywhere else lets go of it.
  drop() {
    grab = null;
    ed.ui.numberDrag = null;
    if (ed.ui.number) { ed.ui.number = null; changed('overlay'); }
  },
};

// ---------- as artwork, for Illustrator ----------

// art (doc itself, or flattenedPages() of it) with a top layer holding every
// page's number as plain artwork: a group per page.
export function numbersAsArt(art, doc) {
  if (!doc.pageNumbers?.on) return art;
  const objs = [];
  for (const [, p] of placesOf(doc)) {
    const gid = uid();
    groupLooks.set(gid, { name: `Page Number ${p.label}` });
    const fn = (x, y) => [p.m[0] * x + p.m[4], p.m[3] * y + p.m[5]];
    for (const o of p.badge?.objs || []) {
      const c = { ...structuredClone(o), id: uid(), groups: [gid] };
      transformNow(c, fn);
      objs.push(c);
    }
    const num = shapeObj(mapNodes(p.type.nodes, translate(p.tx, p.ty)), p.style.color, p.label);
    if (p.type.subs) num.subs = p.type.subs.map((s) => ({ ...s }));
    num.groups = [gid];
    objs.push(num);
  }
  if (!objs.length) return art;
  return { ...art, layers: [...art.layers, { ...newLayer('Page Numbers'), objects: objs }] };
}
