// Illustrator's Navigator panel (Window > Navigator): a thumbnail of the
// boards the canvas shows (boardsShown(): in Print Pages, the side in view)
// with the visible part of the canvas as a red box. Dragging pans the view;
// pressing outside the box moves the view there first. Under it, the zoom as
// a percentage, − and + (Illustrator's zoom steps) and a slider.
//
// The thumbnail is toSVG() of a box round those boards, shown as an <img>
// (a blob: URL), redrawn at most once a second after changes and only while
// the panel is open. The box follows the view at once, since it costs nothing.

import { ed, changed } from '/js/editor.js';
import { boardsShown } from '/js/boards.js';
import { toSVG } from '/js/markup.js';
import { toDoc, toScreen, viewCenter, zoomTo, zoomStep } from '/js/view.js';
import { isOpen } from '/js/dock.js';
import { part } from '/js/fields.js';

const ICON = '<rect x="3" y="5" width="18" height="14" rx="1"/><rect x="8" y="9" width="7" height="6"/>';
const MIN = 0.0313, MAX = 64, SPAN = Math.log(MAX / MIN);
const PAD = 6;   // px round the boards in the thumbnail
let root = null, url = '', timer = 0, last = 0, drawnFor = null;

const canvasRect = () => document.getElementById('canvas').getBoundingClientRect();
const open = () => !!root?.isConnected && isOpen('navigator');

// The document box the thumbnail shows.
function area() {
  const list = boardsShown().filter(Boolean);
  if (!list.length) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x, y, width: Math.max(1, Math.max(...list.map((b) => b.x + b.width)) - x), height: Math.max(1, Math.max(...list.map((b) => b.y + b.height)) - y) };
}

// Document to thumbnail pixels and back, for the panel as it is now.
function frame() {
  const view = part(root, 'view'), w = view.clientWidth, h = view.clientHeight, a = area();
  const s = Math.max(1e-6, Math.min((w - PAD * 2) / a.width, (h - PAD * 2) / a.height));
  const ox = (w - a.width * s) / 2, oy = (h - a.height * s) / 2;
  return {
    a, s, w, h,
    to: (x, y) => ({ x: ox + (x - a.x) * s, y: oy + (y - a.y) * s }),
    from: (x, y) => ({ x: a.x + (x - ox) / s, y: a.y + (y - oy) / s }),
  };
}

// Puts document point p in the middle of the canvas.
function centreOn(p) {
  const r = canvasRect();
  ed.view.x = ed.view.y = 0;
  const s = toScreen(p.x, p.y);
  ed.view.x = r.width / 2 - s.x;
  ed.view.y = r.height / 2 - s.y;
  changed('view');
}

// ---------- drawing ----------

function drawBox() {
  if (!open()) return;
  const f = frame(), r = canvasRect();
  const pts = [[0, 0], [r.width, 0], [r.width, r.height], [0, r.height]].map(([x, y]) => { const d = toDoc(x, y), t = f.to(d.x, d.y); return `${t.x.toFixed(1)},${t.y.toFixed(1)}`; });
  part(root, 'box').innerHTML = `<polygon points="${pts.join(' ')}"/>`;
  const z = ed.view.zoom, pct = part(root, 'pct');
  if (document.activeElement !== pct) pct.value = `${Math.round(z * 10000) / 100}%`;
  part(root, 'slider').value = String(Math.round((Math.log(z / MIN) / SPAN) * 1000));
}

function drawThumb() {
  timer = 0;
  if (!open()) return;
  last = Date.now();
  const f = frame(), { a, s } = f, at = f.to(a.x, a.y);
  const pw = Math.max(1, Math.round(a.width * s)), ph = Math.max(1, Math.round(a.height * s));
  part(root, 'boards').innerHTML = boardsShown().filter(Boolean).map((b) => {
    const t = f.to(b.x, b.y);
    return `<div class="nav-board" style="left:${t.x.toFixed(1)}px;top:${t.y.toFixed(1)}px;width:${(b.width * s).toFixed(1)}px;height:${(b.height * s).toFixed(1)}px"></div>`;
  }).join('');
  const pic = part(root, 'pic');
  Object.assign(pic.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${pw}px`, height: `${ph}px` });
  let svg;
  try {
    // Drawn at twice the size for a sharp picture on high-density screens.
    svg = toSVG(ed.doc, { board: a, size: `width="${pw * 2}" height="${ph * 2}"` });
  } catch (err) { console.error('The Navigator thumbnail failed:', err); return; }
  const next = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  pic.onload = pic.onerror = () => { if (url && url !== next) URL.revokeObjectURL(url); url = next; };
  pic.src = next;
  drawnFor = ed.doc;
  drawBox();
}

// The thumbnail again, at most once a second.
function soon() {
  if (!open() || timer) return;
  timer = setTimeout(drawThumb, Math.max(30, last + 1000 - Date.now()));
}

// ---------- the panel ----------

function mount(el) {
  root = el;
  el.classList.add('navigator-panel');
  el.innerHTML = `<div class="nav-view" data-k="view">
      <div data-k="boards"></div><img class="nav-pic" data-k="pic" alt="" draggable="false">
      <svg class="nav-box" data-k="box"></svg>
    </div>
    <div class="nav-zoom">
      <input class="nav-pct" data-k="pct" title="Zoom" spellcheck="false">
      <button data-k="out" title="Zoom Out">−</button>
      <input type="range" min="0" max="1000" step="1" data-k="slider" title="Zoom">
      <button data-k="in" title="Zoom In">+</button>
    </div>`;
  const view = part(el, 'view');
  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const f = frame(), rect = view.getBoundingClientRect(), at = (ev) => f.from(ev.clientX - rect.left, ev.clientY - rect.top);
    const p0 = at(e), r = canvasRect();
    // Outside the box: the view goes there first.
    const vis = [[0, 0], [r.width, r.height]].map(([x, y]) => toDoc(x, y));
    const inside = !ed.view.angle && p0.x >= Math.min(vis[0].x, vis[1].x) && p0.x <= Math.max(vis[0].x, vis[1].x) && p0.y >= Math.min(vis[0].y, vis[1].y) && p0.y <= Math.max(vis[0].y, vis[1].y);
    if (!inside) centreOn(p0);
    const c0 = viewCenter();
    try { view.setPointerCapture(e.pointerId); } catch { /* a pointer the page made */ }
    const move = (ev) => { const p = at(ev); centreOn({ x: c0.x + p.x - p0.x, y: c0.y + p.y - p0.y }); };
    const up = () => { view.removeEventListener('pointermove', move); view.removeEventListener('pointerup', up); view.removeEventListener('pointercancel', up); };
    view.addEventListener('pointermove', move);
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
  });
  part(el, 'slider').addEventListener('input', (e) => zoomTo(MIN * Math.exp((Number(e.target.value) / 1000) * SPAN)));
  part(el, 'out').addEventListener('click', () => zoomStep(-1));
  part(el, 'in').addEventListener('click', () => zoomStep(1));
  const pct = part(el, 'pct');
  pct.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const v = parseFloat(pct.value); if (Number.isFinite(v) && v > 0) zoomTo(v / 100); pct.blur(); }
    if (e.key === 'Escape') pct.blur();
    e.stopPropagation();
  });
  pct.addEventListener('blur', drawBox);
  new ResizeObserver(() => { if (open()) { drawThumb(); } }).observe(view);
}

// When the panel opens, and after each change while it is open.
function render() {
  if (!open()) return;
  if (drawnFor !== ed.doc && !timer) drawThumb();   // another tab, or just opened
  else soon();
  drawBox();
}

export function activate(api) {
  api.css('navigator.css');
  api.panels.add({ id: 'navigator', name: 'Navigator', label: '&Navigator', icon: ICON, group: 'align', mount, render });
  // render() isn't called for view changes alone.
  api.onChange((kinds) => { if (kinds.has('view')) drawBox(); });
  api.onDispose(() => { clearTimeout(timer); if (url) URL.revokeObjectURL(url); root = null; });
}
