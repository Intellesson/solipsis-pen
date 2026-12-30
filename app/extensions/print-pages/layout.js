// Print Pages: an artboard document turned into the InDesign side of the
// app. Extensions > Print Pages > Convert puts doc.pdf on it (the page setup), the
// artboards become its pages in order, and from then on this lays them out
// itself (a column, or spreads when the pages face each other), moving each
// page's artwork with it. What pages, parents and the overflow are, and whose
// artwork is whose, is in /js/boards.js, since export and print use it in
// every document.
//
//   parent    a parent page. Its artwork shows, unselectable, on every page
//             that names it in `uses`. They sit in a row above page 1.
//   overflow  one board for spare artwork: whatever lay off the artboards
//             when the document was converted, and the artwork of deleted
//             pages. It lives far to the left (beyond DIVIDE) and the canvas
//             shows one side or the other (ed.ui.side), which is all the
//             Pages and Overflow tabs above the canvas switch.
//
// tidy() runs after each change (the mode's arrange hook) and puts everything
// back in its slot.

import { ed, changed, checkpoint, select, flash, drawingLayer, confirmDiscard, setDocument } from '/js/editor.js';
import { newBoard, activeBoard, cloneObjects, pdfSetup, isEditable, NUMBER_STYLES } from '/js/doc.js';
import { unionBounds, translate, transformNow } from '/js/geometry.js';
import { artMarkup } from '/js/markup.js';
import { setTypeNow, relayout, prepareText, typeStyle } from '/js/type.js';
import { ask } from '/js/dialog.js';
import { fit } from '/js/view.js';
import {
  pagesOf, parentsOf, overflowOf, numbering, labels, boardTitle, isLeft, onLeft, placement, artOf, units, forget, marked, numberText, STYLE_NAMES,
} from '/js/boards.js';

export const DIVIDE = -2000;      // pages are right of this line, the overflow left of it
const SPARE_RIGHT = -4000;        // the overflow board's right edge
const GAP = 60, PARENT_GAP = 240, PAD = 60;

export const sideOf = (board) => (board?.overflow ? 'overflow' : 'pages');
export const currentSide = () => (ed.doc.pdf && ed.ui.side === 'overflow' ? 'overflow' : 'pages');
// The boards the canvas is showing.
export const boardsShown = (doc = ed.doc) => doc.artboards.filter((b) => sideOf(b) === currentSide());
// Whether a box (or an object's bounds) is on the side being shown.
export const onShownSide = (b) => (b.x + b.w / 2 < DIVIDE) === (currentSide() === 'overflow');

// ---------- layout ----------

// The space between the left and right page of a spread: Document Setup's
// Spread gap, and never less than both pages' bleed.
export const spreadGap = (doc) => Math.max(doc.pdf.spread ?? 36, 2 * (doc.pdf.bleed || 0));

// Where every board belongs: board id -> { x, y }.
function slots(doc) {
  const out = new Map(), pages = pagesOf(doc), parents = parentsOf(doc), spare = overflowOf(doc);
  // Between one page (or spread) and the next: Document Setup's to choose.
  const gap = doc.pdf.gap ?? GAP;
  if (doc.pdf.facing) {
    // The two pages of a spread stand apart, so neither's bleed runs onto the other.
    const spine = Math.max(...pages.map((p) => p.width)), apart = spreadGap(doc);
    let y = 0;
    for (let i = 0; i < pages.length;) {
      const alone = !onLeft(doc, i);   // only ever the first page
      const [left, right] = alone ? [null, pages[i]] : [pages[i], pages[i + 1] || null];
      if (left) out.set(left.id, { x: spine - left.width, y });
      if (right) out.set(right.id, { x: spine + apart, y });
      y += Math.max(left?.height || 0, right?.height || 0) + gap;
      i += alone ? 1 : 2;
    }
  } else {
    let y = 0;
    for (const p of pages) { out.set(p.id, { x: 0, y }); y += p.height + gap; }
  }
  let x = 0;
  const top = -PARENT_GAP - Math.max(0, ...parents.map((p) => p.height));
  for (const p of parents) { out.set(p.id, { x, y: top }); x += p.width + GAP; }
  if (spare) out.set(spare.id, { x: Math.min(spare.x, SPARE_RIGHT - spare.width), y: spare.y });
  return out;
}

// Moves every board to its slot, and its artwork with it.
function layoutPages(doc = ed.doc) {
  const place = placement(doc), want = slots(doc);
  let moved = false;
  for (const b of doc.artboards) {
    const to = want.get(b.id), dx = to.x - b.x, dy = to.y - b.y;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
    const fn = translate(dx, dy);
    for (const u of place.by.get(b.id)) for (const o of u.objs) transformNow(o, fn);
    b.x = to.x;
    b.y = to.y;
    moved = true;
  }
  if (moved) forget();
  return moved;
}

// Widens the overflow board, leftwards and down, to hold whatever is on its
// side of the divide.
function growSpare(doc) {
  const spare = overflowOf(doc);
  if (!spare) return;
  const art = unionBounds([...placement(doc).by.get(spare.id), ...placement(doc).strays].map((u) => u.b).filter((b) => b.x + b.w / 2 < DIVIDE));
  if (!art) return;
  const x0 = Math.min(spare.x, art.x - PAD), y0 = Math.min(spare.y, art.y - PAD);
  const x1 = spare.x + spare.width, y1 = Math.max(spare.y + spare.height, art.y + art.h + PAD);
  if (x0 === spare.x && y0 === spare.y && x1 - x0 === spare.width && y1 - y0 === spare.height) return;
  Object.assign(spare, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  forget();
}

const newSpare = () => ({ ...newBoard(800, 600, 'Overflow', SPARE_RIGHT - 800, 0), overflow: true });

// Puts a PDF document back in order after a change: the boards in their
// order (pages, parents, overflow) and slots, no page naming a parent that
// has gone. What it does follows from the document alone, so undo is unharmed.
export function tidy() {
  const doc = ed.doc;
  if (!doc.pdf) return;
  if (!overflowOf(doc)) doc.artboards.push(newSpare());
  if (!pagesOf(doc).length) {
    const like = parentsOf(doc)[0] || { width: 595, height: 842 };
    doc.artboards.unshift(newBoard(like.width, like.height, 'Page', 0, 1e6));
  }
  const parents = new Set(parentsOf(doc).map((b) => b.id));
  for (const p of pagesOf(doc)) if (p.uses && !parents.has(p.uses)) delete p.uses;
  const sorted = [...pagesOf(doc), ...parentsOf(doc), overflowOf(doc)];
  if (sorted.some((b, i) => b !== doc.artboards[i])) doc.artboards = sorted;
  if (!doc.artboards.some((b) => b.id === doc.activeArtboard)) doc.activeArtboard = doc.artboards[0].id;
  forget();
  layoutPages(doc);
  growSpare(doc);
}

// After tidy() and the page numbers: undo, or the artboard menu, may have made
// a board on the other side active.
export function arranged() {
  if (ed.doc.pdf && sideOf(activeBoard(ed.doc)) !== currentSide()) showSide(sideOf(activeBoard(ed.doc)));
}

// ---------- the two sides ----------

const views = { pages: null, overflow: null };
const lastBoard = { pages: null, overflow: null };

export function resetSides() {
  views.pages = views.overflow = lastBoard.pages = lastBoard.overflow = null;
  ed.ui.side = 'pages';
}

// Which side shows and where each was last looked at, kept with a document
// while another tab is in front (the mode's saveState / restoreState).
export const sidesState = () => ({ side: ed.ui.side === 'overflow' ? 'overflow' : 'pages', views: { ...views }, lastBoard: { ...lastBoard } });
export function restoreSides(state) {
  resetSides();
  if (!state || typeof state !== 'object') return;
  ed.ui.side = state.side === 'overflow' ? 'overflow' : 'pages';
  for (const k of ['pages', 'overflow']) {
    views[k] = state.views?.[k] && typeof state.views[k] === 'object' ? { ...state.views[k] } : null;
    lastBoard[k] = typeof state.lastBoard?.[k] === 'string' ? state.lastBoard[k] : null;
  }
}

// Shows the pages or the overflow, each where it was last looked at.
export function showSide(side) {
  const doc = ed.doc, from = currentSide();
  if (!doc.pdf || side === from) return;
  views[from] = { ...ed.view };
  lastBoard[from] = doc.activeArtboard;
  ed.ui.side = side;
  select([]);
  const board = sideOf(activeBoard(doc)) === side ? activeBoard(doc)
    : doc.artboards.find((b) => b.id === lastBoard[side] && sideOf(b) === side) || doc.artboards.find((b) => sideOf(b) === side);
  if (board) doc.activeArtboard = board.id;
  if (views[side]) Object.assign(ed.view, views[side]);
  else if (board) fit(board);
  changed();
}

// ---------- parent pages on the pages that use them ----------

// A parent's type as one page shows it: its page number, and on a left-hand
// page of a mirrored parent the other alignment. Kept until the type changes.
const ghosts = new WeakMap(), loading = new Set();
function ghostText(o, page, pages, align) {
  const key = `${page}|${pages}|${align}`;
  let made = ghosts.get(o.text);
  if (!made) ghosts.set(o.text, made = new Map());
  if (made.has(key)) return made.get(key);
  const copy = { ...o, text: { ...o.text, page, pages, align } };
  if (!setTypeNow(copy)) {
    // Its font is still loading: show it as it is, and draw again when it's in.
    if (!loading.has(o.id)) {
      loading.add(o.id);
      prepareText([o]).then(() => { loading.delete(o.id); changed(); });
    }
    return o;
  }
  made.set(key, copy);
  return copy;
}

const FLIP = { left: 'right', right: 'left' };
const upright = (t) => !t.path && !t.area && !t.vertical && Math.abs(t.m[1]) < 1e-6 && Math.abs(t.m[2]) < 1e-6 && t.m[0] > 0;

// The artwork a page takes from its parent, in place on the page:
// [{ dx, dy, objs, layer }], bottom first. objs are the parent's own objects (to be
// drawn moved by dx, dy), except type, which is set afresh for this page.
function ghostUnits(doc, page) {
  const parent = page.uses && doc.artboards.find((b) => b.id === page.uses && b.parent);
  if (!parent) return [];
  const names = labels(doc), label = names.get(page.id) || '', count = String(pagesOf(doc).length);
  const flip = !!parent.mirror && isLeft(doc, page), out = [];
  for (const u of placement(doc).by.get(parent.id) || []) {
    if (!u.layer.visible) continue;
    // A piece of type goes by where it is anchored, anything else by its middle.
    const t = u.objs.length === 1 && u.objs[0].text && upright(u.objs[0].text) ? u.objs[0].text : null;
    const mid = t ? t.m[4] + (t.w * t.m[0]) / 2 : u.b.x + u.b.w / 2, cy = u.b.y + u.b.h / 2;
    // Mirrored across the page, type swaps alignment too, so a number on the
    // outside edge stays on the outside edge.
    const from = flip ? 2 * parent.x + parent.width - mid : mid;
    const align = flip && t ? FLIP[t.align] || t.align : null;
    const objs = u.objs.some((o) => marked(o) || (align && o.text)) ? u.objs.map((o) => (o.text ? ghostText(o, label, count, align || o.text.align) : o)) : u.objs;
    out.push({ dx: carry(from, parent.x, parent.width, page.x, page.width) - mid, dy: carry(cy, parent.y, parent.height, page.y, page.height) - cy, objs, layer: u.layer });
  }
  return out;
}

// Where a place along a parent falls on a page of another size: what is near
// an edge keeps its distance from that edge, the rest its distance from the
// middle. On a page the parent's size nothing moves.
function carry(at, from, length, to, room) {
  const rel = (at - from) / length;
  if (rel < 1 / 3) return to + (at - from);
  if (rel > 2 / 3) return to + room - (from + length - at);
  return to + room / 2 + (at - from - length / 2);
}

const ghostMarkup = (doc, page, shared) => ghostUnits(doc, page)
  .map(({ dx, dy, objs }) => `<g transform="translate(${dx} ${dy})">\n${artMarkup(objs, '  ', shared)}</g>\n`).join('');

// Every export draws a page's parent under the page's own artwork. A sheet
// that is a whole spread names both its pages.
export function exportUnder(doc, board) {
  if (!doc.pdf) return '';
  return (board.sheet || [board.id]).map((id) => {
    const page = doc.artboards.find((b) => b.id === id);
    return page?.uses ? ghostMarkup(doc, page, null) : '';
  }).join('');
}

// The same for the canvas: { images: [[id, ref]], html }. Pictures are drawn
// once and referred to, so a logo on a parent isn't in the page once a page.
export function parentArt(doc = ed.doc) {
  if (!doc.pdf || currentSide() !== 'pages') return { images: [], html: '' };
  const shared = new Map(), seen = new Set();
  for (const p of pagesOf(doc)) {
    if (!p.uses || seen.has(p.uses)) continue;
    seen.add(p.uses);
    for (const u of placement(doc).by.get(p.uses) || []) for (const o of u.objs) if (o.image && !shared.has(o.image.ref)) shared.set(o.image.ref, `parent-image-${shared.size + 1}`);
  }
  const html = pagesOf(doc).map((p) => (p.uses ? ghostMarkup(doc, p, shared) : '')).join('');
  return { images: [...shared].map(([ref, id]) => [id, ref]), html };
}

// ---------- changing the pages ----------

const active = () => activeBoard(ed.doc);
function show(board) {
  ed.doc.activeArtboard = board.id;
  if (sideOf(board) !== currentSide()) showSide(sideOf(board));
}

// Moves units onto the overflow board, below what is there already.
function toSpare(doc, list) {
  const spare = overflowOf(doc), box = unionBounds(list.map((u) => u.b));
  if (!spare || !box) return;
  const there = unionBounds((placement(doc).by.get(spare.id) || []).filter((u) => !list.includes(u)).map((u) => u.b));
  const fn = translate(spare.x + spare.width - PAD - box.w - box.x, (there ? there.y + there.h + PAD : spare.y + PAD) - box.y);
  for (const u of list) for (const o of u.objs) transformNow(o, fn);
  forget();
}

// A conversion never touches the file the document came from: a document
// with a path is swapped for an untitled copy, named name(base), which is then
// converted. Like opening a template, so Save asks where the copy goes. The
// changes not yet saved go into the copy, after a question. False: cancelled.
const COPY_NOTE = 'The original file is left as it is; this makes an untitled copy.';
async function untitledCopy(name) {
  if (!ed.filePath) return true;
  const base = ed.filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  if (!(await confirmDiscard(`The changes not yet saved to "${base}" will be in the untitled copy, not in the file. Go on?`))) return false;
  setDocument(structuredClone(ed.doc), null, name(base));
  ed.savedVersion = -1;   // unsaved until Save puts it somewhere
  return true;
}

// given ({ facing, bleed, margin }, as the dialog's answers): convert with
// those and don't ask, as File > New does (the mode's offer.start(given)).
export async function convertToPdf(given) {
  if (ed.doc.pdf) { flash('This is already in print pages.'); return; }
  const copying = !!ed.filePath;
  const v = given && typeof given === 'object' && 'bleed' in given ? { facing: 'no', margin: 36, ...given } : await ask('Convert to Print Pages', [
    { key: 'facing', label: 'Facing pages', value: 'no', options: [['no', 'No'], ['yes', 'Yes']] },
    { key: 'bleed', label: 'Bleed (pt)', value: 0, min: 0, max: 500 },
    { key: 'margin', label: 'Margins (pt)', value: 36, min: 0 },
  ], ['OK'], copying ? COPY_NOTE : '');
  if (!v || !(await untitledCopy((base) => `${base} (Pages)`))) return;
  checkpoint();
  const doc = ed.doc;
  forget();
  // Whatever touches no artboard is spare.
  const strays = placement(doc).strays, n = strays.reduce((sum, u) => sum + u.objs.length, 0);
  const spare = newSpare(), box = unionBounds(strays.map((u) => u.b));
  if (box) {
    spare.width = Math.max(800, box.w + PAD * 2);
    spare.height = Math.max(600, box.h + PAD * 2);
    spare.x = SPARE_RIGHT - spare.width;
  }
  doc.artboards.push(spare);
  doc.pdf = pdfSetup({ facing: v.facing === 'yes', bleed: v.bleed, margin: { top: v.margin, bottom: v.margin, inside: v.margin, outside: v.margin } });
  forget();
  toSpare(doc, strays);
  if (sideOf(active()) !== 'pages') doc.activeArtboard = pagesOf(doc)[0].id;
  resetSides();
  tidy();
  select([]);
  fit(active());
  changed();
  const pages = pagesOf(doc).length;
  flash(`Now print pages: ${pages} page${pages === 1 ? '' : 's'}${copying ? `, in an untitled copy (${ed.docName}); the original file is left as it is` : ''}.${n ? ` ${n} object${n === 1 ? '' : 's'} off the artboards ${n === 1 ? 'is' : 'are'} in Overflow.` : ''}`);
}

// Back to plain artboards: every page keeps what its parent gave it, and the
// parents and the overflow become artboards after the pages.
export async function convertToArtboards() {
  if (!ed.doc.pdf) return;
  const copying = !!ed.filePath;
  // " (Pages)", or the older " (Document)", " (Layout)" and " (PDF)", comes off again.
  if (!(await untitledCopy((base) => (/ \((Pages|Document|Layout|PDF)\)$/.test(base) ? base.replace(/ \((Pages|Document|Layout|PDF)\)$/, '') : `${base} (Artboards)`)))) return;
  const doc = ed.doc;
  checkpoint();
  forget();
  for (const page of pagesOf(doc)) {
    const at = new Map();
    for (const { dx, dy, objs, layer } of ghostUnits(doc, page)) {
      const copies = cloneObjects(objs), fn = translate(dx, dy);
      for (const c of copies) transformNow(c, fn);
      layer.objects.splice(at.get(layer) || 0, 0, ...copies);
      at.set(layer, (at.get(layer) || 0) + copies.length);
    }
    forget();
  }
  const names = labels(doc);
  // Out from beyond the divide, to the left of the pages.
  const spare = overflowOf(doc);
  if (spare) {
    const x = Math.min(...pagesOf(doc).map((p) => p.x)) - GAP - spare.width, y = Math.min(...pagesOf(doc).map((p) => p.y));
    const fn = translate(x - spare.x, y - spare.y);
    for (const o of artOf(spare, doc)) transformNow(o, fn);
    spare.x = x;
    spare.y = y;
  }
  for (const b of doc.artboards) {
    if (b.parent || b.overflow) b.name = boardTitle(doc, b, names);
    for (const k of ['parent', 'mirror', 'overflow', 'uses', 'section']) delete b[k];
  }
  delete doc.pdf;
  resetSides();
  select([]);
  changed();
  flash(copying ? `Back to artboards, in an untitled copy (${ed.docName}); the original file is left as it is.` : 'Back to artboards.');
}

// A document as plain artboards, for saving as .ai: a copy in which every
// page has its parent's artwork (page numbers set for that page) placed on it,
// the pages come first, and parents and the overflow are named artboards.
// The document itself is left alone.
export function flattenedPages(src) {
  if (!src.pdf) return src;
  const doc = structuredClone(src);
  forget();
  for (const page of pagesOf(doc)) {
    const at = new Map();
    for (const { dx, dy, objs, layer } of ghostUnits(doc, page)) {
      const copies = cloneObjects(objs), fn = translate(dx, dy);
      for (const c of copies) transformNow(c, fn);
      layer.objects.splice(at.get(layer) || 0, 0, ...copies);
      at.set(layer, (at.get(layer) || 0) + copies.length);
    }
    forget();
  }
  const names = labels(doc), pages = pagesOf(doc);
  for (const b of doc.artboards) if (b.parent || b.overflow) b.name = boardTitle(doc, b, names);
  doc.artboards = [...pages, ...doc.artboards.filter((b) => !pages.includes(b))]
    .map(({ parent, mirror, overflow, uses, section, ...b }) => b);
  delete doc.pdf;
  forget();
  return doc;
}

// Every unit on the pages side that is on no page goes to the overflow.
export function collectStrays() {
  const doc = ed.doc;
  if (!doc.pdf) return;
  forget();
  const strays = placement(doc).strays.filter((u) => u.b.x + u.b.w / 2 >= DIVIDE);
  if (!strays.length) { flash('Nothing is off the pages.'); return; }
  checkpoint();
  toSpare(doc, strays);
  select([]);
  changed();
  flash(`${strays.length} off the pages moved to Overflow.`);
}

// The units on the pages side that touch no page or parent, bleed included,
// and that can be selected.
export function offPages(doc = ed.doc) {
  if (!doc.pdf) return [];
  const e = doc.pdf.bleed || 0;
  const boxes = doc.artboards.filter((b) => !b.overflow).map((b) => ({ x: b.x - e, y: b.y - e, x1: b.x + b.width + e, y1: b.y + b.height + e }));
  return placement(doc).strays.filter((u) => u.b.x + u.b.w / 2 >= DIVIDE
    && u.objs.every((o) => isEditable(o, u.layer))
    && !boxes.some((k) => u.b.x < k.x1 && u.b.x + u.b.w > k.x && u.b.y < k.y1 && u.b.y + u.b.h > k.y));
}

// What Move to Overflow moves: the selection, if all of it is off the pages;
// with nothing selected, everything off them.
function forOverflow(doc = ed.doc) {
  const off = offPages(doc);
  if (!ed.selection.size) return off;
  const picked = off.filter((u) => u.objs.some((o) => ed.selection.has(o.id)));
  const ids = new Set(picked.flatMap((u) => u.objs.map((o) => o.id)));
  return picked.length && [...ed.selection].every((id) => ids.has(id)) ? picked : [];
}
export const canMoveToOverflow = () => !!ed.doc.pdf && forOverflow().length > 0;
export const canSelectOffPages = () => {
  const off = ed.doc.pdf ? offPages() : [];
  return off.length > 0 && off.some((u) => u.objs.some((o) => !ed.selection.has(o.id)));
};

// Move to Overflow, as one step: the arrangement is kept.
export function moveToOverflow() {
  const doc = ed.doc;
  if (!doc.pdf) return;
  forget();
  const list = forOverflow(doc);
  if (!list.length) { flash(ed.selection.size ? 'The selection is on a page.' : 'Nothing is off the pages.'); return; }
  checkpoint();
  toSpare(doc, list);
  select([]);
  changed();
  const n = list.reduce((sum, u) => sum + u.objs.length, 0);
  flash(`${n} object${n === 1 ? '' : 's'} moved to Overflow.`);
}

export function selectOffPages() {
  if (!ed.doc.pdf) return;
  if (currentSide() !== 'pages') showSide('pages');
  forget();
  const ids = offPages().flatMap((u) => u.objs.map((o) => o.id));
  if (!ids.length) { flash('Nothing is off the pages.'); return; }
  select(ids);
}

// The selection, moved to the overflow or (from there) onto a page.
export function sendSelection(to) {
  const doc = ed.doc;
  if (!doc.pdf || !ed.selection.size) return;
  forget();
  const picked = units(doc).filter((u) => u.b && u.objs.some((o) => ed.selection.has(o.id)));
  if (!picked.length) return;
  checkpoint();
  if (to === 'overflow') toSpare(doc, picked);
  else {
    const page = doc.artboards.find((b) => b.id === lastBoard.pages && !b.overflow) || pagesOf(doc)[0], box = unionBounds(picked.map((u) => u.b));
    const fn = translate(page.x + (page.width - box.w) / 2 - box.x, page.y + (page.height - box.h) / 2 - box.y);
    for (const u of picked) for (const o of u.objs) transformNow(o, fn);
    doc.activeArtboard = page.id;
  }
  forget();
  select([]);
  changed();
  flash(to === 'overflow' ? 'Moved to Overflow.' : `Moved to ${boardTitle(doc, active())}.`);
}

// A new page after the active one (a new parent, if a parent is active).
export function addPage({ parent = active().parent, after = active() } = {}) {
  const doc = ed.doc;
  checkpoint();
  const pages = pagesOf(doc), like = parent ? (parentsOf(doc).at(-1) || pages[0]) : (after.parent || after.overflow ? pages.at(-1) : after);
  const b = newBoard(like.width, like.height, parent ? 'Parent' : 'Page', 0, 1e6 + Math.random() * 1e5);
  if (parent) b.parent = true;
  else if (like.uses) b.uses = like.uses;
  const i = parent || after.parent || after.overflow ? -1 : doc.artboards.indexOf(after);
  if (i >= 0) doc.artboards.splice(i + 1, 0, b); else doc.artboards.push(b);
  doc.activeArtboard = b.id;
  forget();
  tidy();
  show(b);
  fit(b);
  changed();
  return b;
}

// A copy of a page (or parent) and its artwork, straight after it.
export function duplicatePage(board = active()) {
  const doc = ed.doc;
  if (board.overflow) { flash('There is only one Overflow.'); return; }
  checkpoint();
  forget();
  const b = { ...board, id: crypto.randomUUID(), y: 1e6 + Math.random() * 1e5 };
  delete b.section;
  const fn = translate(0, b.y - board.y);
  for (const u of placement(doc).by.get(board.id)) {
    const copies = cloneObjects(u.objs);
    for (const c of copies) transformNow(c, fn);
    u.layer.objects.push(...copies);
  }
  doc.artboards.splice(doc.artboards.indexOf(board) + 1, 0, b);
  doc.activeArtboard = b.id;
  forget();
  tidy();
  fit(b);
  changed();
}

// Removes a page or parent. Its artwork isn't lost: it goes to the overflow.
export function deletePage(board = active()) {
  const doc = ed.doc;
  if (board.overflow) { flash('The Overflow board stays. Convert to artboards to be rid of it.'); return; }
  if (!board.parent && pagesOf(doc).length < 2) { flash('A document has at least one page.'); return; }
  checkpoint();
  forget();
  const art = placement(doc).by.get(board.id), i = doc.artboards.indexOf(board);
  const title = board.parent ? boardTitle(doc, board) : 'The page';
  toSpare(doc, art);
  doc.artboards.splice(i, 1);
  const next = board.parent ? pagesOf(doc)[0] : pagesOf(doc)[Math.min(i, pagesOf(doc).length - 1)];
  doc.activeArtboard = next.id;
  forget();
  tidy();
  changed();
  if (art.length) flash(`${title}'s artwork is in Overflow.`);
}

// Moves a page so that it comes before the page `before` (or last, if null).
export function movePage(id, before) {
  const doc = ed.doc, pages = pagesOf(doc), page = pages.find((p) => p.id === id);
  if (!page || before === id) return;
  const rest = pages.filter((p) => p !== page), at = before ? rest.findIndex((p) => p.id === before) : rest.length;
  rest.splice(at < 0 ? rest.length : at, 0, page);
  if (rest.every((p, i) => p === pages[i])) return;
  checkpoint();
  forget();
  // The artwork is found where the pages are now, so they move first.
  doc.artboards = [...rest, ...parentsOf(doc), overflowOf(doc)].filter(Boolean);
  doc.activeArtboard = page.id;
  tidy();
  changed();
}

// Gives pages a parent ('' for none).
export function applyParent(pageIds, parentId) {
  const doc = ed.doc, pages = pagesOf(doc).filter((p) => pageIds.includes(p.id) && (p.uses || '') !== parentId);
  if (!pages.length) return;
  checkpoint();
  for (const p of pages) {
    if (parentId) p.uses = parentId; else delete p.uses;
  }
  changed();
}

const parentChoices = (doc) => [['', '[None]'], ...parentsOf(doc).map((b) => [b.id, boardTitle(doc, b)])];

export async function applyParentDialog(page = active()) {
  const doc = ed.doc;
  if (!doc.pdf || page.parent || page.overflow) { flash('Choose a page first.'); return; }
  if (!parentsOf(doc).length) { flash('There are no parent pages yet. Make one with the Pages panel.'); return; }
  const v = await ask('Apply Parent', [
    { key: 'parent', label: 'Parent', value: page.uses || parentsOf(doc)[0].id, options: parentChoices(doc) },
    { key: 'to', label: 'To', value: 'one', options: [['one', boardTitle(doc, page)], ['all', 'All pages'], ['odd', 'Right-hand (odd) pages'], ['even', 'Left-hand (even) pages'], ['after', 'This page and those after']] },
  ]);
  if (!v) return;
  const pages = pagesOf(ed.doc), i = pages.findIndex((p) => p.id === page.id);
  const to = pages.filter((p, k) => (v.to === 'one' ? k === i : v.to === 'odd' ? !onLeft(doc, k) : v.to === 'even' ? onLeft(doc, k) : v.to === 'after' ? k >= i : true));
  applyParent(to.map((p) => p.id), v.parent);
}

export async function documentSetup() {
  const doc = ed.doc;
  if (!doc.pdf) { convertToPdf(); return; }
  const m = doc.pdf.margin;
  const v = await ask('Document Setup', [
    { key: 'facing', label: 'Facing pages', value: doc.pdf.facing ? 'yes' : 'no', options: [['no', 'No'], ['yes', 'Yes']] },
    { key: 'bleed', label: 'Bleed (pt)', value: doc.pdf.bleed, min: 0, max: 500 },
    { key: 'gap', label: 'Gap between pages (pt)', value: doc.pdf.gap, min: 0, max: 5000 },
    { key: 'spread', label: 'Spread gap (pt)', value: doc.pdf.spread, min: 0, max: 5000 },
    { key: 'top', label: 'Margin top', value: m.top, min: 0 },
    { key: 'bottom', label: 'Margin bottom', value: m.bottom, min: 0 },
    { key: 'inside', label: doc.pdf.facing ? 'Margin inside' : 'Margin left', value: m.inside, min: 0 },
    { key: 'outside', label: doc.pdf.facing ? 'Margin outside' : 'Margin right', value: m.outside, min: 0 },
  ]);
  if (!v) return;
  checkpoint();
  ed.doc.pdf = pdfSetup({ ...ed.doc.pdf, facing: v.facing === 'yes', bleed: v.bleed, gap: v.gap, spread: v.spread, margin: { top: v.top, bottom: v.bottom, inside: v.inside, outside: v.outside } });
  changed();
}

// ---------- page numbers ----------

const SPOTS = [
  ['bottom-center', 'Bottom, centred'], ['bottom-outside', 'Bottom, outside edge'], ['bottom-inside', 'Bottom, inside edge'],
  ['top-center', 'Top, centred'], ['top-outside', 'Top, outside edge'], ['top-inside', 'Top, inside edge'],
];

// Extensions > Print Pages > Page Numbers as Type on a Parent: numbers on
// every page, by way of a parent page, so they are one piece of type to restyle.
export async function pageNumbersDialog() {
  const doc = ed.doc;
  if (!doc.pdf) { flash('Convert to print pages first (Extensions > Print Pages).'); return; }
  const first = numbering(doc)[0];
  const v = await ask('Page Numbers', [
    { key: 'spot', label: 'Position', value: 'bottom-center', options: SPOTS },
    { key: 'edge', label: 'From the edge (pt)', value: 28, min: 0 },
    { key: 'style', label: 'Style', value: first.style, options: NUMBER_STYLES.map((s) => [s, STYLE_NAMES[s]]) },
    { key: 'start', label: 'Start at', value: first.n, min: 1, max: 99999, step: 1 },
    { key: 'first', label: 'First page', value: 'yes', options: [['yes', 'Numbered'], ['no', 'No number shown']] },
  ]);
  if (!v) return;
  const layer = drawingLayer();
  if (!layer) return;
  checkpoint();
  forget();
  const d = ed.doc;
  let parent = parentsOf(d)[0];
  if (!parent) {
    const like = pagesOf(d)[0];
    parent = { ...newBoard(like.width, like.height, 'Parent', 0, 1e6), parent: true };
    d.artboards.push(parent);
    for (const p of pagesOf(d)) p.uses = parent.id;
    tidy();
  }
  // The number it had before goes, but lends the new one its look.
  const old = artOf(parent, d).find((o) => o.name === 'Page Number' && marked(o));
  if (old) for (const l of d.layers) l.objects = l.objects.filter((o) => o !== old);
  const [edge, side] = v.spot.split('-'), m = d.pdf.margin, size = (old?.text || typeStyle).size;
  const x = side === 'center' ? parent.x + parent.width / 2 : side === 'outside' ? parent.x + parent.width - m.outside : parent.x + m.inside;
  const y = edge === 'bottom' ? parent.y + parent.height - v.edge : parent.y + v.edge + size * 0.72;
  const o = numberText(x, y, side === 'center' ? 'center' : side === 'outside' ? 'right' : 'left', old);
  layer.objects.push(o);
  if (side !== 'center' && d.pdf.facing) parent.mirror = true;
  const one = pagesOf(d)[0];
  if (v.style !== '1' || Math.round(v.start) !== 1 || one.section) one.section = { start: Math.round(v.start), style: v.style, prefix: one.section?.prefix || '' };
  if (v.first === 'no') delete one.uses;
  else if (!one.uses) one.uses = parent.id;
  forget();
  await relayout(o, true);
  tidy();
  changed();
  flash(`Page numbers are on ${boardTitle(ed.doc, parent)}. Restyle them there like any other type.`);
}
