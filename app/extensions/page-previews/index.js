// Page Previews (Medium > Page Previews): the pages of the
// document in front as they will print, over the canvas, facing pages as
// spreads. It is a view (/ext/medium): nothing in the document changes. A
// click on a page, Esc or another medium goes back to the canvas.
//
// Pages are the export's sheets (sheetSVG()), drawn one at a time, only those
// in sight, and again only when what is on them has changed. While it shows,
// keys meant for the canvas go nowhere, so nothing unseen is deleted or moved.

import { ed, select } from '/js/editor.js';
import { ID } from '/js/brand.js';
import { assets } from '/js/doc.js';
import { goTo, labels, pagesOf, sheetSVG, sheetsOf } from '/js/boards.js';
import { exportReady, withImages } from '/js/markup.js';
import { svgImage } from '/js/raster.js';
import { isTyping, run } from '/js/commands.js';
import * as loading from '/js/loading.js';
import { addMedium, leaveView } from '/ext/medium/index.js';

const KEY = `${ID}.page-previews`, MIN = 80, MAX = 900;
let size = 220;   // a page's width on screen
try { size = Math.min(MAX, Math.max(MIN, Number(localStorage.getItem(KEY)) || size)); } catch { /* as at first */ }

let root = null, grid = null, slider = null, watcher = null, timer = 0, turn = 0, doc = null, listed = '';
let tiles = [];   // { el, canvas, pages, seen, sig }

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return `${h >>> 0}.${s.length}`; };

function list() {
  const sheets = sheetsOf(ed.doc, pagesOf(ed.doc), true), names = labels(ed.doc);
  const key = JSON.stringify(sheets.map((s) => s.map((b) => [b.id, b.width, b.height, names.get(b.id)])));
  if (doc === ed.doc && key === listed) return;
  if (doc !== ed.doc) grid.scrollTop = 0;
  const old = doc === ed.doc ? new Map(tiles.map((t) => [t.pages.join(), t])) : new Map();
  [doc, listed] = [ed.doc, key];
  watcher.disconnect();
  tiles = sheets.map((sheet) => {
    const ids = sheet.map((b) => b.id), was = old.get(ids.join());
    const el = document.createElement('figure'), canvas = was?.canvas || document.createElement('canvas');
    el.className = `pv-sheet${was?.sig ? '' : ' waiting'}`;
    const face = document.createElement('div'), bar = document.createElement('div'), names_ = document.createElement('figcaption');
    face.className = 'pv-face';
    bar.className = 'busy-bar';
    face.append(canvas, bar);
    for (const b of sheet) {
      const n = document.createElement('span');
      n.textContent = names.get(b.id) ?? '';
      n.dataset.page = b.id;
      names_.append(n);
    }
    el.append(face, names_);
    const w = sheet.reduce((sum, b) => sum + b.width, 0), h = Math.max(...sheet.map((b) => b.height));
    el.style.setProperty('--w', String(w / Math.max(...sheet.map((b) => b.width))));
    face.style.aspectRatio = `${w} / ${h}`;
    return { el, face, canvas, pages: ids, seen: false, sig: was?.sig || '' };
  });
  grid.replaceChildren(...tiles.map((t) => t.el));
  for (const t of tiles) watcher.observe(t.el);
}

async function draw() {
  const mine = ++turn, stale = () => mine !== turn || !root || doc !== ed.doc;
  await exportReady(ed.doc);
  for (;;) {
    if (stale()) return;
    const t = tiles.find((x) => x.seen && x.checked !== mine);
    if (!t) return;
    t.checked = mine;
    const pages = t.pages.map((id) => ed.doc.artboards.find((b) => b.id === id)).filter(Boolean);
    if (pages.length !== t.pages.length) continue;
    const px = Math.min(2400, Math.round(t.face.clientWidth * (window.devicePixelRatio || 1)));
    if (!px) continue;
    try {
      // Pictures are left out of the string that says whether the page changed.
      const s = withImages((ref) => `ref:${ref}`, () => sheetSVG(ed.doc, pages)), sig = `${px} ${hash(s.svg)}`;
      if (sig !== t.sig) {
        const img = await svgImage(s.svg.replace(/href="ref:([\w-]+)"/g, (_, ref) => `href="${assets.get(ref) || ''}"`));
        if (stale()) return;
        t.canvas.width = px;
        t.canvas.height = Math.max(1, Math.round((px * s.height) / s.width));
        const c = t.canvas.getContext('2d');
        c.fillStyle = '#fff';
        c.fillRect(0, 0, t.canvas.width, t.canvas.height);
        c.drawImage(img, 0, 0, t.canvas.width, t.canvas.height);
        t.sig = sig;
      }
    } catch (err) { console.error('A page preview failed:', err); }
    t.el.classList.remove('waiting');
    // The page gets a turn between sheets, so it scrolls while they come.
    await new Promise((r) => setTimeout(r));
  }
}

function soon(wait = 400) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!root || !ed.doc) return;
    if (loading.busy()) { soon(); return; }
    list();
    for (const n of grid.querySelectorAll('[data-page]')) n.classList.toggle('active', n.dataset.page === ed.doc.activeArtboard);
    draw();
  }, wait);
}

function resize(to) {
  size = Math.round(Math.min(MAX, Math.max(MIN, to)));
  slider.value = String(size);
  root.style.setProperty('--pv', `${size}px`);
  try { localStorage.setItem(KEY, String(size)); } catch { /* for now only */ }
  soon();
}

function back(id) {
  const board = ed.doc.artboards.find((b) => b.id === id);
  leaveView();
  if (board) goTo(board);
}

// Keys go to the panels' fields, dialogs, the menu and the tabs, not the canvas.
function key(e) {
  if (isTyping(e.target) || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); leaveView(); return; }
  if (/^F\d+$/.test(e.key) || ((e.ctrlKey || e.metaKey) && (e.key === 'Tab' || !/^[acxv]$/i.test(e.key)))) return;
  if (/^(Page(Up|Down)|Home|End|Arrow(Up|Down)| )$/.test(e.key)) { e.stopImmediatePropagation(); return; }
  e.preventDefault();
  e.stopImmediatePropagation();
}

function enter() {
  run('edit.deselect');
  select([]);
  root = document.createElement('div');
  root.className = 'page-previews';
  root.innerHTML = '<div class="pv-grid" tabindex="0"></div><div class="pv-bar"><input type="range" title="Size" aria-label="Size"><button class="small" type="button">Close</button></div>';
  grid = root.firstElementChild;
  slider = root.querySelector('input');
  Object.assign(slider, { min: MIN, max: MAX });
  slider.addEventListener('input', () => resize(Number(slider.value)));
  root.querySelector('button').addEventListener('click', () => leaveView());
  root.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    resize(size * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
  }, { passive: false });
  grid.addEventListener('click', (e) => {
    const el = e.target.closest('.pv-sheet'), t = tiles.find((x) => x.el === el);
    if (!t) return;
    const r = t.face.getBoundingClientRect(), k = Math.floor(((e.clientX - r.left) / r.width) * t.pages.length);
    back(e.target.dataset?.page || t.pages[Math.min(t.pages.length - 1, Math.max(0, k))]);
  });
  watcher = new IntersectionObserver((seen) => {
    let more = false;
    for (const s of seen) { const t = tiles.find((x) => x.el === s.target); if (t) { t.seen = s.isIntersecting; more ||= t.seen; } }
    if (more) draw();
  }, { root: grid, rootMargin: '200px' });
  document.getElementById('stage').append(root);
  window.addEventListener('keydown', key, true);
  doc = null;
  resize(size);
  soon(0);
  grid.focus();
}

function leave() {
  clearTimeout(timer);
  turn++;
  window.removeEventListener('keydown', key, true);
  watcher?.disconnect();
  root?.remove();
  root = grid = slider = watcher = doc = null;
  tiles = [];
}

export function activate(api) {
  api.css('previews.css');
  addMedium(api, { id: 'page-previews', name: 'Page Pre&views', icon: '<path d="M2.5 12c5-7.5 14-7.5 19 0-5 7.5-14 7.5-19 0z"/><circle cx="12" cy="12" r="3"/>', enter, leave, sidePanels: { only: ['preflight'] } });
  api.onChange(() => { if (root) soon(); });
}
