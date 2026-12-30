// The Pages panel and the Pages / Overflow tabs above the canvas. The panel
// shows a document's parent pages, then its pages as thumbnails in reading
// order, spreads side by side. Click a page to go to it, drag it to move it in
// the run, drag a parent onto a page to apply it. Ctrl- and Shift-click choose
// several pages, for the right-click menu (Page Number: default, top, bottom,
// hidden, or a style, while the page-numbers extension is on to draw them),
// and a page whose number differs from the rest carries a small mark.
// layout.js does the work; this is only the picture of it. In a document in
// no mode the Artboards panel is the app's own (/js/artboards-panel.js).

import { ed, changed } from '/js/editor.js';
import { activeBoard, assets } from '/js/doc.js';
import { toSVG, withImages } from '/js/markup.js';
import { svgImage } from '/js/raster.js';
import { popup } from '/js/popup.js';
import { pagesOf, parentsOf, overflowOf, labels, boardTitle, onLeft, placement, goTo, sectionDialog, setPageNumber, ownWords } from '/js/boards.js';
import { run } from '/js/commands.js';
import { commands, panelCommands } from '/js/registry.js';
import {
  currentSide, showSide, convertToArtboards, addPage, duplicatePage, deletePage, movePage, applyParent, applyParentDialog,
  documentSetup, pageNumbersDialog, collectStrays, sendSelection,
} from './layout.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const BODY = `<div id="pages-body">
  <div id="pages-scroll">
    <div id="pages-parents" class="page-grid"></div>
    <div id="pages-grid" class="page-grid"></div>
  </div>
  <div class="asset-bar">
    <span id="pages-info"></span>
    <button class="ic" id="page-add" title="New page after this one"><svg viewBox="0 0 16 16"><path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M8 7v4M6 9h4"/></svg></button>
    <button class="ic" id="page-add-parent" title="New parent page"><svg viewBox="0 0 16 16"><path d="M3 2.5h10v11H3z"/><path d="M6 11l2-6 2 6M6.8 9h2.4"/></svg></button>
    <button class="ic" id="page-copy" title="Duplicate page"><svg viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8z"/><path d="M2.5 10.5v-8h8"/></svg></button>
    <button class="ic" id="page-delete" title="Delete page (its artwork goes to Overflow)"><svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/></svg></button>
    <button class="ic" id="page-menu" title="Page options"><svg viewBox="0 0 16 16"><path d="M3 4.5h10M3 8h10M3 11.5h10"/></svg></button>
  </div>
</div>`;

// The tabs above the canvas, made the first time a document is shown.
function makeTabs() {
  document.getElementById('type-input').insertAdjacentHTML('beforebegin', `<div id="side-tabs" hidden>
  <button data-side="pages" title="The pages of the document">Pages</button>
  <button data-side="overflow" title="Spare artwork: what lay off the artboards, and the artwork of deleted pages. None of it is exported.">Overflow<span id="overflow-count"></span></button>
</div>`);
  const tabs = $('side-tabs');
  for (const b of tabs.querySelectorAll('[data-side]')) b.addEventListener('click', () => showSide(b.dataset.side));
  return tabs;
}
export const removeTabs = () => $('side-tabs')?.remove();

const boardBy = (id) => ed.doc.artboards.find((b) => b.id === id);

// The pages chosen in the panel (Ctrl- and Shift-click), for its menu.
let chosen = new Set(), anchor = null;
const chosenPages = () => pagesOf().filter((p) => chosen.has(p.id));

function choose(board, e) {
  const pages = pagesOf();
  if (board.parent || board.overflow || !pages.includes(board)) { chosen = new Set(); anchor = null; return; }
  if (e.shiftKey && anchor && pages.some((p) => p.id === anchor)) {
    const a = pages.findIndex((p) => p.id === anchor), b = pages.indexOf(board);
    chosen = new Set(pages.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.id));
  } else if (e.ctrlKey || e.metaKey) {
    if (chosen.has(board.id) && chosen.size > 1) chosen.delete(board.id); else chosen.add(board.id);
    anchor = board.id;
  } else {
    chosen = new Set([board.id]);
    anchor = board.id;
  }
}

// Whether automatic page numbers are drawn (the page-numbers extension is on).
const numbersShown = () => commands.has('type.page-numbers');
const autoNumbersDialog = () => run('type.page-numbers');

// Page Number > Default, Top, Bottom, Hidden (and the styles, if several),
// for the chosen pages. A tick shows what they all have.
function numberItems(doc, pages) {
  const ids = pages.map((p) => p.id), all = (test) => pages.length && pages.every(test);
  const tick = (on, label) => `${on ? '✓ ' : ''}${label}`;
  const styles = doc.pageNumbers?.styles || [];
  return [
    [tick(all((p) => !p.number), 'Default'), () => setPageNumber(ids, 'default')],
    [tick(all((p) => !p.number?.hidden && (p.number?.v || styles.find((s) => s.id === p.number?.style)?.v || styles[0]?.v) === 'top'), 'Top'), () => setPageNumber(ids, 'top')],
    [tick(all((p) => !p.number?.hidden && (p.number?.v || styles.find((s) => s.id === p.number?.style)?.v || styles[0]?.v || 'bottom') === 'bottom'), 'Bottom'), () => setPageNumber(ids, 'bottom')],
    [tick(all((p) => !!p.number?.hidden), 'Hidden'), () => setPageNumber(ids, 'hidden')],
    ...(styles.length > 1 ? [null, ...styles.map((s, i) => [tick(all((p) => !p.number?.hidden && (p.number?.style || styles[0].id) === s.id), i ? s.name : `${s.name} (default)`), () => setPageNumber(ids, { style: s.id })])] : []),
    null,
    ['Page Numbers…', () => autoNumbersDialog()],
  ];
}

function pageMenu(board, x, y) {
  const doc = ed.doc, page = !board.parent && !board.overflow;
  const several = page ? chosenPages() : [];
  popup(x, y, [
    [board.parent ? 'New Parent Page' : 'Insert Page After', () => addPage({ parent: !!board.parent, after: board })],
    ['Duplicate', () => duplicatePage(board)],
    ['Delete', () => deletePage(board)],
    null,
    ...(page ? [
      ['Apply Parent…', () => applyParentDialog(board)],
      ['Numbering & Section Options…', () => sectionDialog(board)],
      ...(numbersShown() ? [[several.length > 1 ? `Page Number (${several.length} pages)` : 'Page Number', null, numberItems(doc, several.length ? several : [board])]] : []),
    ] : [
      [`${board.mirror ? '✓ ' : ''}Mirror on Left-Hand Pages`, () => { ed.doc.artboards.find((b) => b.id === board.id).mirror = !board.mirror; changed(); }],
      ['Apply to All Pages', () => applyParent(pagesOf(doc).map((p) => p.id), board.id)],
    ]),
  ]);
}

// Commands other extensions put in this panel's menu (commands.add's panel).
const extensionItems = () => {
  const list = panelCommands('pages').map(([label, id, on]) => [label, on ? () => run(id) : null]);
  return list.length ? [null, ...list] : [];
};

function panelMenu(x, y) {
  popup(x, y, [
    ...(numbersShown() ? [['Page Numbers…', () => autoNumbersDialog()]] : []),
    ['Page Numbers as Type on a Parent…', pageNumbersDialog],
    ['Apply Parent…', () => applyParentDialog()],
    ['Numbering & Section Options…', () => sectionDialog()],
    null,
    ['Document Setup…', documentSetup],
    ['Move Artwork off the Pages to Overflow', collectStrays],
    ['Move Selection to Overflow', ed.selection.size ? () => sendSelection('overflow') : null],
    ...extensionItems(),
    null,
    ['Convert to Artboards', convertToArtboards],
  ]);
}

// ---------- thumbnails ----------

// One small canvas per board, redrawn a moment after its page stops changing.
const thumbs = new Map();   // board id -> { canvas, sig }
let thumbTimer = 0, thumbRun = 0;
const THUMB = 132;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + s.length.toString(36);
}

function thumbOf(board) {
  let t = thumbs.get(board.id);
  if (!t) thumbs.set(board.id, t = { canvas: document.createElement('canvas'), sig: '' });
  const w = THUMB, h = Math.max(8, Math.round((THUMB * board.height) / board.width));
  if (t.canvas.width !== w || t.canvas.height !== h) { t.canvas.width = w; t.canvas.height = h; t.sig = ''; }
  return t;
}

async function drawThumbs(run) {
  for (const board of [...parentsOf(), ...pagesOf()]) {
    if (run !== thumbRun) return;
    const t = thumbOf(board), { width: w, height: h } = t.canvas;
    // Pictures are left out of the string that says whether the page changed.
    const light = withImages((ref) => `ref:${ref}`, () => toSVG(ed.doc, { board, crop: true, size: `width="${w}" height="${h}"` }));
    const sig = hash(light);
    if (sig === t.sig) continue;
    try {
      const img = await svgImage(light.replace(/href="ref:([\w-]+)"/g, (_, ref) => `href="${assets.get(ref) || ''}"`));
      if (run !== thumbRun) return;
      const c = t.canvas.getContext('2d');
      c.fillStyle = '#fff';
      c.fillRect(0, 0, w, h);
      c.drawImage(img, 0, 0, w, h);
      t.sig = sig;
    } catch (err) {
      console.error(err);
    }
  }
}

function scheduleThumbs(now) {
  clearTimeout(thumbTimer);
  const run = ++thumbRun;
  thumbTimer = setTimeout(() => drawThumbs(run), now ? 0 : 450);
}

// ---------- the panel ----------

let lastTiles = '';

function tile(board, title, mark, cls) {
  const el = document.createElement('div');
  el.className = `page-tile${board.id === ed.doc.activeArtboard ? ' picked' : ''}${chosen.size > 1 && chosen.has(board.id) ? ' chosen' : ''}${cls}`;
  el.dataset.page = board.id;
  el.draggable = true;
  el.title = title;
  const frame = document.createElement('div');
  frame.className = 'page-thumb';
  frame.append(thumbOf(board).canvas);
  if (mark) frame.insertAdjacentHTML('beforeend', `<span class="page-uses">${esc(mark)}</span>`);
  // A page whose automatic number differs from the rest (page-numbers extension).
  const own = numbersShown() && board.number;
  if (own) {
    const sign = own.hidden ? '⊘' : `#${own.v === 'top' ? '↑' : own.v === 'bottom' ? '↓' : ''}${own.h ? '↔' : ''}${own.style ? '*' : ''}`;
    frame.insertAdjacentHTML('beforeend', `<span class="page-num-mark" title="Page number: ${esc(ownWords(ed.doc, board))}">${esc(sign)}</span>`);
  }
  el.append(frame);
  el.insertAdjacentHTML('beforeend', `<span class="page-no">${esc(title.replace(/^Page /, ''))}</span>`);
  return el;
}

export function render(now) {
  const doc = ed.doc;
  if (!doc.pdf || !$('pages-body')) return;
  const names = labels(doc), pages = pagesOf(doc), parents = parentsOf(doc);
  const sig = JSON.stringify([doc.artboards.map((b) => [b.id, names.get(b.id), b.uses, b.width, b.height, b.mirror, b.number]), doc.activeArtboard, doc.pdf.facing, [...chosen], doc.pageNumbers?.styles.map((s) => s.name), numbersShown()]);
  $('pages-info').textContent = `${pages.length} page${pages.length === 1 ? '' : 's'}`;
  $('page-delete').disabled = activeBoard(doc).overflow || (!activeBoard(doc).parent && pages.length < 2);
  $('page-copy').disabled = !!activeBoard(doc).overflow;
  if (sig !== lastTiles) {
    lastTiles = sig;
    for (const id of [...thumbs.keys()]) if (!doc.artboards.some((b) => b.id === id)) thumbs.delete(id);
    const none = document.createElement('div');
    none.className = 'page-tile none';
    none.dataset.page = '';
    none.draggable = true;
    none.title = 'Drag onto a page to take its parent away';
    none.innerHTML = '<div class="page-thumb"></div><span class="page-no">[None]</span>';
    $('pages-parents').replaceChildren(none, ...parents.map((b) => tile(b, boardTitle(doc, b, names), b.mirror ? '⇄' : '', ' parent')));
    const grid = $('pages-grid');
    grid.classList.toggle('facing', doc.pdf.facing);
    grid.replaceChildren(...pages.map((b, i) => tile(b, boardTitle(doc, b, names), b.uses ? names.get(b.uses) : '', doc.pdf.facing ? (onLeft(doc, i) ? ' left' : ' right') : '')));
    grid.querySelector('.picked')?.scrollIntoView({ block: 'nearest' });
  }
  scheduleThumbs(now);
}

// The Pages and Overflow tabs above the canvas.
export function renderSides() {
  const pdf = !!ed.doc.pdf;
  let tabs = $('side-tabs');
  if (!tabs && !pdf) return;
  tabs ||= makeTabs();
  tabs.hidden = !pdf;
  if (!pdf) return;
  for (const b of tabs.querySelectorAll('[data-side]')) b.classList.toggle('active', b.dataset.side === currentSide());
  const spare = overflowOf(), n = spare ? placement().by.get(spare.id).length : 0;
  $('overflow-count').textContent = n ? ` ${n}` : '';
}

// The panel's body, in the Artboards panel's place while the document is in
// Print Pages (boards.js, the mode's panel hook).
export function mount(body) {
  body.innerHTML = BODY;
  lastTiles = '';
  $('page-add').addEventListener('click', () => addPage({ parent: false }));
  $('page-add-parent').addEventListener('click', () => addPage({ parent: true }));
  $('page-copy').addEventListener('click', () => duplicatePage());
  $('page-delete').addEventListener('click', () => deletePage());
  $('page-menu').addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(); panelMenu(r.left, r.bottom + 2); });

  const scroll = $('pages-scroll');
  const tileAt = (e) => e.target.closest?.('.page-tile');
  scroll.addEventListener('click', (e) => {
    const board = boardBy(tileAt(e)?.dataset.page);
    if (!board) return;
    choose(board, e);
    lastTiles = '';
    goTo(board);
  });
  scroll.addEventListener('contextmenu', (e) => {
    const board = boardBy(tileAt(e)?.dataset.page);
    if (!board) return;
    e.preventDefault();
    if (!chosen.has(board.id)) { choose(board, {}); lastTiles = ''; }
    ed.doc.activeArtboard = board.id;
    changed('selection');
    pageMenu(board, e.clientX, e.clientY);
  });

  // Dragging: a page onto the run moves it; a parent (or [None]) onto a page applies it.
  let dragged = null;   // { id, parent }
  const clear = () => { for (const el of scroll.querySelectorAll('.drop-before, .drop-after, .drop-on')) el.classList.remove('drop-before', 'drop-after', 'drop-on'); };
  // Where a drop at e would go: { on } a page, or { before } a page id (null: last).
  const target = (e) => {
    const over = tileAt(e), board = boardBy(over?.dataset.page);
    if (!dragged || !over || !$('pages-grid').contains(over) || !board) return null;
    if (dragged.parent) return { on: over };
    const r = over.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
    const pages = pagesOf(), i = pages.indexOf(board);
    return { over, after, before: after ? pages[i + 1]?.id || null : board.id };
  };
  scroll.addEventListener('dragstart', (e) => {
    const el = tileAt(e), board = boardBy(el?.dataset.page);
    if (!el || (el.dataset.page && !board)) { e.preventDefault(); return; }
    dragged = { id: el.dataset.page, parent: !board || !!board.parent };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', 'page');
  });
  scroll.addEventListener('dragover', (e) => {
    const t = target(e);
    clear();
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    if (t.on) t.on.classList.add('drop-on');
    else t.over.classList.add(t.after ? 'drop-after' : 'drop-before');
  });
  scroll.addEventListener('dragleave', clear);
  scroll.addEventListener('dragend', () => { clear(); dragged = null; });
  scroll.addEventListener('drop', (e) => {
    const t = target(e), d = dragged;
    clear();
    dragged = null;
    e.preventDefault();
    e.stopPropagation();
    if (!t || !d) return;
    if (t.on) applyParent([t.on.dataset.page], d.id);
    else movePage(d.id, t.before);
  });
}

