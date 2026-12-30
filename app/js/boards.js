// Boards in any document: which are pages and what each is numbered, whose
// artwork is whose, a page as an SVG sheet, page numbers in type, and the
// document modes that change how boards behave.
//
// Three kinds of board are told apart by a flag (doc.js):
//   pages     the rest. A page's number is its place among them, unless a
//             page starts a section (section: { start, style, prefix }).
//   parent    a parent page, as in InDesign, lettered A, B, C.
//   overflow  one board for spare artwork.
// Only a document mode makes parents and the overflow (Document does,
// app/extensions/print-pages); an artboard document's boards are all pages
// here, so export, print and page numbers treat both alike.
//
// Artwork belongs to the board its middle is on (or, failing that, the one it
// overlaps most); placement() works that out, and it is all "this page's
// artwork" ever means. Nothing is stored on the objects.
//
// A page number is a marker character in live type (type.js sets it as
// text.page). syncNumbers() keeps every text's number right after each change,
// in artboard documents too, where it is the artboard's number.

import { ed, changed, checkpoint, select, flash, boundsOf, drawingLayer } from './editor.js';
import { activeBoard, eachObject, newPath, DEFAULT_STYLE, NUMBER_STYLES, pageNumberSetup } from './doc.js';
import { ask } from './dialog.js';
import { bounds, translate, transformNow } from './geometry.js';
import { setUnderlay, toSVG } from './markup.js';
import { PAGE_MARK, PAGES_MARK, relayout, relayoutNow, typeStyle } from './type.js';
import { fit } from './view.js';
import { modes, setMediumSource, mediumChanged } from './registry.js';

export { PAGE_MARK, PAGES_MARK };

// ---------- document modes ----------

// A document mode is what a document can be turned into beyond plain
// artboards: Document is one (app/extensions/print-pages). An extension adds
// one with api.doc.mode(); a document is in the first mode whose is(doc) holds,
// and in none otherwise. Nothing here may assume there is only one. Every
// hook is optional:
//   is(doc)                  whether doc is in this mode
//   boardsShown(doc)         the boards the canvas shows (all, otherwise)
//   shows(box)               whether a box is on what the canvas shows
//   printable(box)           whether artwork there is printed (Preflight)
//   arrange()                after each change to the document, before it is
//                            drawn and before page numbers are brought up to
//                            date: put the boards where they belong
//   arranged()               after that and the page numbers
//   dragging()               the same while a drag is under way, when arrange
//                            waits: only what isn't being dragged may change
//   clip()                   { x, width }: the canvas shows only that band
//   canvasUnder()            { images: [[id, ref]], html }: drawn under the
//                            artwork on the canvas, unclickable
//   exportUnder(doc, board)  markup under a board's artwork in every export
//   guides(boards)           [[class, x, y, w, h]]: boxes over the canvas
//   title(doc, board, names) what a board is called
//   note(doc, board, names)  shown after its name on the canvas (under it, after a
//                            line break)
//   boardKind(board)         what Properties calls the active board
//   boardWord, boardsName    'Page', 'Pages' ('Artboard', 'Artboards')
//   placesBoards             the mode decides where boards go and their names
//   quickActions             [[label, command id]]: Properties, nothing selected
//   addBoard(), duplicateBoard(), deleteBoard()   instead of the artboard ones
//   reveal(board)            before going to a board
//   reset()                  a document is made or opened (every mode hears it)
//   saveState()              plain data on how the document in front is shown
//                            (which side, where each was looked at), kept
//                            with it while another tab is in front (tabs.js)
//   restoreState(state)      its tab comes back to the front: what saveState()
//                            gave, or undefined (start afresh). A mode without
//                            it is reset() instead
//   flatten(doc)             a copy as plain artboards, for saving as .ai
//   describe(doc, names)     lines for an agent's get_document
//   panel                    { name, label, icon, mount(body), render(now) }:
//                            the Artboards panel, as this mode has it
//   sidePanels               { hide: [panel ids] } or { only: [panel ids] }:
//                            which panels have no button in the dock in this
//                            mode, being no use in it. They still open from
//                            the Window menu and the Extensions Library,
//                            floating
//   offer                    { text, label, start() }: shown in the Artboards
//                            panel of a document in no mode; start() turns
//                            the document into one (the Medium menu too)
//   release()                turns a document in this mode back into plain
//                            artboards (Medium > Artboards)
export function modeOf(doc = ed.doc) {
  if (!doc) return null;
  for (const m of modes.values()) if (m.is?.(doc)) return m;
  return null;
}
// The extension whose medium a document is in: the one its mode comes from.
setMediumSource(() => {
  const m = modeOf();
  return (m && modes.entries().find(([, x]) => x === m)?.[0] && modes.ownerOf(modes.entries().find(([, x]) => x === m)[0])) || 'artboards';
});
export { mediumChanged };
export const allModes = () => modes.values();
export const resetModes = () => { for (const m of modes.values()) m.reset?.(); };
// Every mode's state for the document in front, and putting it back, as tabs
// are switched (tabs.js).
export function modeStates() {
  const out = {};
  for (const [id, m] of modes.entries()) {
    try { if (m.saveState) out[id] = m.saveState(); } catch (err) { console.error(`The ${id} mode could not keep its state:`, err); }
  }
  return out;
}
export function restoreModeStates(states) {
  for (const [id, m] of modes.entries()) {
    try {
      if (m.restoreState) m.restoreState(states?.[id]);
      else m.reset?.();
    } catch (err) { console.error(`The ${id} mode could not take its state back:`, err); }
  }
}

// Turns the document into mode id, or back into plain artboards with
// 'artboards': out of the mode it is in first (its release()), then into the
// new one (its offer.start()). Either may ask the user, who may cancel.
export async function switchMode(id) {
  const now = modeOf(), next = id === 'artboards' ? null : modes.get(id);
  if (id !== 'artboards' && !next) return;
  if (now === next) return;
  if (now) {
    if (typeof now.release !== 'function') { flash(`${now.name || now.id} has no way back to artboards.`); return; }
    await now.release();
    if (modeOf()) return;
  }
  if (next) await next.offer?.start?.();
}

// The Medium menu, which lists them, is the medium extension's.

// The boards the canvas is showing.
export const boardsShown = (doc = ed.doc) => modeOf(doc)?.boardsShown?.(doc) ?? doc.artboards;
// Whether a box (or an object's bounds) is on what the canvas shows.
export const onShownSide = (b) => !b || (modeOf()?.shows?.(b) ?? true);
// Whether artwork there is printed.
export const printable = (b, doc = ed.doc) => modeOf(doc)?.printable?.(b) ?? true;

export const pagesOf = (doc = ed.doc) => doc.artboards.filter((b) => !b.parent && !b.overflow);
export const parentsOf = (doc = ed.doc) => doc.artboards.filter((b) => b.parent);
export const overflowOf = (doc = ed.doc) => doc.artboards.find((b) => b.overflow) || null;

// ---------- numbering ----------

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function roman(n) {
  let out = '';
  for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
  return out;
}
// 1 is a, 26 z, 27 aa.
export function letters(n) {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(97 + ((n - 1) % 26)) + out;
  return out;
}
export function formatNumber(n, style) {
  if (style === '01') return String(n).padStart(2, '0');
  if (style === '001') return String(n).padStart(3, '0');
  if (style === 'i') return roman(n);
  if (style === 'I') return roman(n).toUpperCase();
  if (style === 'a') return letters(n);
  if (style === 'A') return letters(n).toUpperCase();
  return String(n);
}
export const STYLE_NAMES = { 1: '1, 2, 3, 4', '01': '01, 02, 03', '001': '001, 002, 003', i: 'i, ii, iii, iv', I: 'I, II, III, IV', a: 'a, b, c, d', A: 'A, B, C, D' };

// Each page's number: [{ page, n, style, prefix, label }], in page order.
export function numbering(doc = ed.doc) {
  let start = 1, style = '1', prefix = '', from = 0;
  return pagesOf(doc).map((page, i) => {
    if (page.section) ({ start, style, prefix } = page.section, from = i);
    const n = start + i - from;
    return { page, n, style, prefix, label: prefix + formatNumber(n, style) };
  });
}

// What every board is called for short: a page's number, a parent's letter.
export function labels(doc = ed.doc) {
  const out = new Map(numbering(doc).map((p) => [p.page.id, p.label]));
  parentsOf(doc).forEach((b, i) => out.set(b.id, letters(i + 1).toUpperCase()));
  return out;
}
export function boardTitle(doc, board, names = labels(doc)) {
  const own = modeOf(doc)?.title?.(doc, board, names);
  if (own != null) return own;
  if (board.overflow) return 'Overflow';
  if (board.parent) return `${(names || labels(doc)).get(board.id)}-Parent`;
  return `${doc.artboards.indexOf(board) + 1} - ${board.name}`;
}

// The pages a range like "1-3, 7, iv" names, in document order. A part is a
// page's number as it is printed or, failing that, its place in the document.
export function pagesInRange(doc, range) {
  const all = numbering(doc), text = String(range || '').trim();
  if (!text) return all.map((p) => p.page);
  const at = (s) => {
    const k = all.findIndex((p) => p.label.toLowerCase() === s.toLowerCase());
    return k >= 0 ? k : /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= all.length ? Number(s) - 1 : -1;
  };
  const picked = new Set();
  for (const part of text.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const whole = at(part), ends = part.split(/\s*[-\u2013]\s*/);
    if (whole >= 0) picked.add(whole);
    else if (ends.length === 2 && at(ends[0]) >= 0 && at(ends[1]) >= 0) {
      for (let k = Math.min(at(ends[0]), at(ends[1])); k <= Math.max(at(ends[0]), at(ends[1])); k++) picked.add(k);
    } else return null;
  }
  return all.filter((_, k) => picked.has(k)).map((p) => p.page);
}

// ---------- whose artwork is whose ----------

// A unit is what moves as one: an outermost group, or a loose object. Its box
// is remembered while its outlines stay the same ones.
const unitBoxes = new WeakMap();
function unitBox(objs) {
  const key = objs[0].nodes, hit = unitBoxes.get(key);
  if (hit && hit.list.length === objs.length && objs.every((o, i) => o.nodes === hit.list[i]) && !objs.some((o) => ed.selection.has(o.id))) return hit.b;
  const b = boundsOf(objs);
  unitBoxes.set(key, { list: objs.map((o) => o.nodes), b });
  return b;
}

export function units(doc) {
  const out = [];
  for (const layer of doc.layers) {
    let cur = null;
    for (const o of layer.objects) {
      const key = o.groups?.[0] || null;
      if (key && cur?.key === key) cur.objs.push(o);
      else out.push(cur = { key, layer, objs: [o] });
    }
  }
  for (const u of out) u.b = unitBox(u.objs);
  return out;
}

// The board a box belongs to: the one its middle is on, else the one it
// overlaps most, else none.
export function homeOf(b, boards) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const on = boards.findLast((k) => cx >= k.x && cx <= k.x + k.width && cy >= k.y && cy <= k.y + k.height);
  if (on) return on;
  let best = null, most = 0;
  for (const k of boards) {
    const w = Math.min(b.x + b.w, k.x + k.width) - Math.max(b.x, k.x), h = Math.min(b.y + b.h, k.y + k.height) - Math.max(b.y, k.y);
    if (w < 0 || h < 0) continue;
    const area = Math.max(w, 0.01) * Math.max(h, 0.01);
    if (area > most) { most = area; best = k; }
  }
  return best;
}

// { by: board id -> its units, bottom first, strays: the units on no board }.
// Worked out once per change of the document (boardsChanged() forgets it), not
// for each click: with 20,000 objects that is felt.
let placed = null;
export function placement(doc = ed.doc) {
  if (placed?.doc === doc) return placed;
  const by = new Map(doc.artboards.map((b) => [b.id, []])), strays = [];
  for (const u of units(doc)) {
    if (!u.b) continue;
    const home = homeOf(u.b, doc.artboards);
    (home ? by.get(home.id) : strays).push(u);
  }
  placed = { doc, by, strays };
  return placed;
}
export const forget = () => { placed = null; };

// The artwork on a board, as objects.
export const artOf = (board, doc = ed.doc) => (placement(doc).by.get(board.id) || []).flatMap((u) => u.objs);

// Whether page i of a document lies on the left of a spread. Pages alternate
// from the first, which goes by its number: odd is right-hand, even left-hand
// (a chained document that carries on at 18).
export const onLeft = (doc, i) => i >= 0 && (i % 2 === 1) !== ((pagesOf(doc)[0]?.section?.start ?? 1) % 2 === 0);
// A left-hand page of a document with facing pages.
export const isLeft = (doc, page) => !!doc.pdf?.facing && onLeft(doc, pagesOf(doc).indexOf(page));


// ---------- page numbers in type ----------

export const marked = (o) => !!o.text && (o.text.content.includes(PAGE_MARK) || o.text.content.includes(PAGES_MARK));

// Gives every text with a page number marker the number of the page it is on.
function syncNumbers() {
  const doc = ed.doc;
  let names = null;
  for (const [o] of eachObject(doc)) {
    if (!marked(o)) continue;
    names ??= labels(doc);
    const b = bounds(o) || { x: o.text.m[4], y: o.text.m[5], w: 0, h: 0 };
    const home = homeOf(b, doc.artboards), page = (home && names.get(home.id)) || '', pages = String(pagesOf(doc).length);
    if ((o.text.page ?? '') === page && o.text.pages === pages) continue;
    o.text = { ...o.text, page, pages };
    relayoutNow(o, true);
  }
}

// ---------- after each change ----------

// Called (by app.js) with every change, before the canvas is drawn: the mode
// puts the boards in order, then page numbers in type are brought up to date.
// Nothing moves while a drag is under way: the tools work from where things
// started.
// A mode coming or going (its extension turned on or off) counts as a change.
let seenDoc = null, seenMode = null, waiting = false;
export function boardsChanged(kinds) {
  if (kinds.has('doc') || placed?.doc !== ed.doc) forget();
  const mode = modeOf();
  if (!kinds.has('doc') && seenDoc === ed.doc && seenMode === mode) return;
  if (ed.ui.dragging) { waiting = true; mode?.dragging?.(); return; }
  seenDoc = ed.doc;
  seenMode = mode;
  waiting = false;
  mode?.arrange?.();
  syncNumbers();
  forget();
  mode?.arranged?.();
}

// The drag is over: catch up with what it changed.
export function dragEnded() {
  if (waiting) changed('doc');
}

// Every export draws what the document's mode puts under a board's artwork.
setUnderlay((doc, board) => modeOf(doc)?.exportUnder?.(doc, board) || '');

// Makes a board active and shows it.
export function goTo(board) {
  ed.doc.activeArtboard = board.id;
  modeOf()?.reveal?.(board);
  fit(board);
  changed('selection');
}

// ---------- a page as SVG ----------

const MARK_GAP = 6, MARK_LENGTH = 12;

// A spread whose pages stand apart on the canvas prints with them edge to
// edge: a copy of the document (only what moves is copied) with the right-hand
// page and its artwork moved left over the space between.
function closedSpread(doc, pages) {
  if (pages.length !== 2) return { doc, pages };
  const [l, r] = pages, apart = r.x - (l.x + l.width);
  if (apart <= 0 || Math.abs(r.y - l.y) > 1e-6) return { doc, pages };
  const moving = new Set((placement(doc).by.get(r.id) || []).flatMap((u) => u.objs)), fn = translate(-apart, 0);
  const moved = (o) => { const c = structuredClone(o); transformNow(c, fn); return c; };
  const right = { ...r, x: r.x - apart };
  const copy = {
    ...doc,
    artboards: doc.artboards.map((b) => (b === r ? right : b)),
    layers: doc.layers.map((layer) => (layer.objects.some((o) => moving.has(o)) ? { ...layer, objects: layer.objects.map((o) => (moving.has(o) ? moved(o) : o)) } : layer)),
  };
  return { doc: copy, pages: [l, right] };
}

// One sheet of a PDF: a page, or two facing pages as a spread. Returns
// { svg, width, height, trim, bleed }, the boxes as [left, top, width, height]
// within the sheet. bleed is how far artwork runs past the trim; a single
// facing page has none on its spine side. marks adds crop marks outside it,
// in markColor.
export function sheetSVG(doc, pages, { bleed = 0, marks = false, markColor = '#000' } = {}) {
  ({ doc, pages } = closedSpread(doc, pages));
  const [first] = pages, last = pages[pages.length - 1];
  const x = Math.min(...pages.map((p) => p.x)), y = Math.min(...pages.map((p) => p.y));
  const w = Math.max(...pages.map((p) => p.x + p.width)) - x, h = Math.max(...pages.map((p) => p.y + p.height)) - y;
  const single = pages.length === 1 && !!doc.pdf?.facing;
  const b = { top: bleed, bottom: bleed, left: single && !isLeft(doc, first) ? 0 : bleed, right: single && isLeft(doc, last) ? 0 : bleed };
  const room = marks ? Math.max(bleed, MARK_GAP) + MARK_LENGTH + 3 : 0;
  const e = marks ? { top: room, bottom: room, left: room, right: room } : b;
  const board = { id: first.id, sheet: pages.map((p) => p.id), x: x - e.left, y: y - e.top, width: w + e.left + e.right, height: h + e.top + e.bottom };
  const inside = { x: x - b.left, y: y - b.top, width: w + b.left + b.right, height: h + b.top + b.bottom };
  let over = '';
  if (marks) {
    const g = Math.max(bleed, MARK_GAP), l = MARK_LENGTH;
    const d = [[x, y, -1, -1], [x + w, y, 1, -1], [x, y + h, -1, 1], [x + w, y + h, 1, 1]]
      .map(([cx, cy, sx, sy]) => `M${cx + sx * g} ${cy}h${sx * l}M${cx} ${cy + sy * g}v${sy * l}`).join('');
    over = `  <path d="${d}" fill="none" stroke="${/^#[0-9a-f]{3,6}$/i.test(markColor) ? markColor : '#000'}" stroke-width="0.25"/>\n`;
  }
  return {
    svg: toSVG(doc, { board, crop: true, clip: marks ? inside : null, over }),
    width: board.width,
    height: board.height,
    trim: [e.left, e.top, w, h],
    bleed: [e.left - b.left, e.top - b.top, inside.width, inside.height],
  };
}

// The sheets of a PDF: each page on its own, or the spreads of facing pages.
export function sheetsOf(doc, pages, spreads) {
  if (!spreads || !doc.pdf?.facing) return pages.map((p) => [p]);
  const all = pagesOf(doc), out = [];
  for (const p of pages) {
    const i = all.indexOf(p), lastSheet = out[out.length - 1];
    // A right-hand page joins the left-hand one before it.
    if (i > 0 && !onLeft(doc, i) && lastSheet?.length === 1 && lastSheet[0] === all[i - 1]) lastSheet.push(p);
    else out.push([p]);
  }
  return out;
}

// ---------- page numbers ----------

// Numbering & Section Options, for the active page. An artboard document
// numbers its artboards too, so it may start a section.
export async function sectionDialog(page = activeBoard(ed.doc)) {
  const doc = ed.doc;
  if (page.parent || page.overflow) { flash('Choose a page first.'); return; }
  const now = numbering(doc).find((p) => p.page.id === page.id), first = pagesOf(doc)[0] === page;
  const v = await ask(`Numbering from ${boardTitle(doc, page)}`, [
    { key: 'on', label: 'Start section', value: page.section || first ? 'yes' : 'no', options: [['yes', 'Yes, number from here'], ['no', 'No, carry on from the page before']] },
    { key: 'start', label: 'Start at', value: page.section?.start ?? now.n, min: 1, max: 99999, step: 1 },
    { key: 'style', label: 'Style', value: page.section?.style ?? now.style, options: NUMBER_STYLES.map((s) => [s, STYLE_NAMES[s]]) },
  ]);
  if (!v) return;
  checkpoint();
  const live = ed.doc.artboards.find((b) => b.id === page.id);
  if (v.on === 'yes') live.section = { start: Math.round(v.start), style: v.style, prefix: page.section?.prefix || '' };
  else delete live.section;
  changed();
}

// ---------- automatic page numbers: a page's own choice ----------

// What a page asks of its automatic number (board.number, doc.pageNumbers;
// both are document data, cleaned in doc.js). These only read and replace
// that data, so a document mode can offer them whether or not the extension
// that draws the numbers (app/extensions/page-numbers) is on.

// The style a page's number is drawn in.
export function styleFor(doc, page, over = page.number) {
  const list = doc.pageNumbers.styles;
  return (over?.style && list.find((s) => s.id === over.style)) || list[0];
}

// Which side outside and inside are on page number n.
export const sideOn = (h, n) => (h === 'outside' ? (n % 2 ? 'right' : 'left') : h === 'inside' ? (n % 2 ? 'left' : 'right') : h);

// A page as the status line names it: by its number, and in an artboard
// document by its artboard's name too.
export function pageName(doc, page) {
  if (doc.pdf) return boardTitle(doc, page);
  const e = numbering(doc).find((x) => x.page === page || x.page.id === page.id);
  return `Page ${e?.label ?? ''} (${page.name})`;
}

// Sets page's choice to next (null for none), leaving out what the style
// would do anyway. Call checkpoint() first.
export function setOwn(doc, page, n, next) {
  if (next && !next.hidden) {
    const list = doc.pageNumbers.styles;
    next = { ...next };
    if (!list.some((s) => s.id === next.style) || next.style === list[0].id) delete next.style;
    const s = styleFor(doc, page, next);
    if (next.v === s.v) delete next.v;
    if (next.h === sideOn(s.h, n)) delete next.h;
    if (!Object.keys(next).length) next = null;
  }
  if (next) page.number = next;
  else delete page.number;
}

// What a page's choice is, in words.
export function ownWords(doc, page) {
  const o = page.number;
  if (!o) return 'default';
  if (o.hidden) return 'hidden';
  const parts = [];
  if (o.v) parts.push(o.v === 'top' ? 'at the top' : 'at the bottom');
  if (o.h) parts.push(o.h === 'center' ? 'centred' : `on the ${o.h}`);
  if (o.style) parts.push(`in ${styleFor(doc, page).name}`);
  return parts.join(', ');
}

// Gives pages a choice: 'default', 'top', 'bottom', 'hidden', or
// { style } / { v, h }. One undo step. Returns how many pages it changed.
export function setPageNumber(ids, choice) {
  const doc = ed.doc, entries = new Map(numbering(doc).map((e) => [e.page.id, e]));
  const pages = pagesOf(doc).filter((p) => ids.includes(p.id));
  if (!pages.length) { flash('Choose a page first.'); return 0; }
  const before = JSON.stringify(pages.map((p) => p.number || null));
  const wasOff = !doc.pageNumbers;
  checkpoint();
  // A choice made before the numbers are set up waits for them, switched off.
  if (wasOff) doc.pageNumbers = pageNumberSetup({ on: false });
  for (const p of pages) {
    const now = p.number && !p.number.hidden ? p.number : {};
    const next = choice === 'default' ? null : choice === 'hidden' ? { hidden: true }
      : choice === 'top' || choice === 'bottom' ? { ...now, v: choice } : { ...now, ...choice };
    setOwn(doc, p, entries.get(p.id).n, next);
  }
  if (!wasOff && JSON.stringify(pages.map((p) => p.number || null)) === before) {
    ed.undoStack.pop();
    flash(pages.length === 1 ? `${pageName(doc, pages[0])}: no change.` : 'No change.');
    return 0;
  }
  changed();
  const what = pages.length === 1 ? pageName(doc, pages[0]) : `${pages.length} pages`;
  flash(`${what}: page number ${ownWords(doc, pages[0])}.${doc.pageNumbers.on ? '' : ' Automatic page numbers are off; turn them on in Type > Page Numbers.'}`);
  return pages.length;
}

// ---------- page numbers in type, placed ----------

export const numberText = (x, y, align, like = {}) => {
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: like.fill || '#000000', stroke: 'none' }, 'Page Number');
  const { family, style, size } = like.text || typeStyle;
  o.text = { content: PAGE_MARK, family, style, size, leading: 0, tracking: like.text?.tracking || 0, align, w: 0, m: [1, 0, 0, 1, x, y], glyphs: [] };
  return o;
};

// Type > Insert Page Number with nothing being typed: a number at the foot of
// the active page (or parent, where every page using it gets its own).
export async function addPageNumber(mark = PAGE_MARK) {
  const layer = drawingLayer();
  if (!layer) return;
  checkpoint();
  const b = activeBoard(ed.doc), o = numberText(b.x + b.width / 2, b.y + b.height - (ed.doc.pdf?.margin.bottom ?? 36) / 2, 'center');
  o.text.content = mark;
  layer.objects.push(o);
  select([o.id]);
  await relayout(o, true);
  changed();
}
