// Illustrator's rulers, ruler guides and grid.
//
// Rulers (View > Rulers > Show Rulers, Ctrl+R) run along the top and left of
// the canvas: #stage moves over to make room (rulers.css), so they cover
// nothing and the canvas's own coordinates stay right. Their zero is the
// active artboard's top-left (artboard rulers), moved by dragging from the
// corner box and put back by double-clicking it; each artboard's own zero is
// doc.ext['ruler-origin'] ({ <board id>: { x, y } } from its top-left).
// Units: right-click a ruler. Shown or not, the units and the grid's spacing
// are the user's (localStorage), not the document's.
//
// Guides are doc.ext.guides, [{ o: 'h' | 'v', v }] in document coordinates,
// replaced, never mutated. They are drawn as an overlay, so they never print
// or export. Drag out of a ruler for one (Alt switches its direction), drag
// one with the Selection tools to move it, back onto its ruler to delete it.
// Moving and drawing snap to them (snap.js snapSource), Smart Guides on or not.
//
// The grid (View > Show Grid, Ctrl+') is drawn behind the artwork, from the
// rulers' zero; Snap to Grid (Ctrl+Shift+') makes moving and drawing take the
// nearest grid line. Edit > Guides & Grid… sets its spacing.

import { ed, checkpoint, changed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { toDoc, toScreen, panBy } from '/js/view.js';
import { snapSource } from '/js/snap.js';
import { refreshMenu } from '/js/menus.js';
import { popup } from '/js/popup.js';
import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';

const KEY = `${ID}.rulers-guides`;
const SVG = 'http://www.w3.org/2000/svg';
const UNITS = {
  pt: ['Points', 1], pc: ['Picas', 12], in: ['Inches', 72],
  mm: ['Millimeters', 72 / 25.4], cm: ['Centimeters', 72 / 2.54], px: ['Pixels', 1],
};
const REACH = 4;   // screen px within which a guide is grabbed

const num = (v, d, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const round = (v) => Math.round(v * 1000) / 1000;
function cleanSettings(s = {}) {
  return {
    rulers: !!s.rulers, guides: s.guides !== false, lock: !!s.lock, grid: !!s.grid, snapGrid: !!s.snapGrid,
    unit: Object.hasOwn(UNITS, s.unit) ? s.unit : 'pt',
    spacing: num(s.spacing, 72, 0.1, 10000), subdivisions: Math.round(num(s.subdivisions, 8, 1, 100)),
  };
}
let set = cleanSettings();
try { set = cleanSettings(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* the defaults */ }
function save(patch) {
  set = cleanSettings({ ...set, ...patch });
  try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* kept for the session */ }
  refreshMenu();
  update(true);
  changed('overlay');
}

// ---------- the document's data ----------

export function cleanGuides(v) {
  if (!Array.isArray(v)) return undefined;
  const list = v.filter((g) => g && (g.o === 'h' || g.o === 'v') && Number.isFinite(g.v) && Math.abs(g.v) < 1e7)
    .slice(0, 2000).map((g) => ({ o: g.o, v: round(g.v) }));
  return list.length ? list : undefined;
}
export function cleanOrigins(v, doc) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const ids = new Set((doc?.artboards || []).map((b) => b.id));
  const out = {};
  for (const [id, p] of Object.entries(v)) {
    if (ids.size && !ids.has(id)) continue;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 1e7 && Math.abs(p.y) < 1e7) out[id] = { x: round(p.x), y: round(p.y) };
  }
  return Object.keys(out).length ? out : undefined;
}

const guidesOf = () => ed.doc?.ext?.guides || [];
function setExt(key, value) {
  const { [key]: _, ...rest } = ed.doc.ext || {};
  const ext = value === undefined ? rest : { ...rest, [key]: value };
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}
function setGuides(list) {
  checkpoint();
  setExt('guides', list.length ? list : undefined);
  changed();
}
// The rulers' zero in document coordinates.
function origin() {
  const b = activeBoard(ed.doc), off = ed.doc.ext?.['ruler-origin']?.[b.id];
  return { x: b.x + (off?.x || 0), y: b.y + (off?.y || 0) };
}
function setOrigin(p) {
  const b = activeBoard(ed.doc), all = { ...(ed.doc.ext?.['ruler-origin'] || {}) };
  if (p) all[b.id] = { x: round(p.x - b.x), y: round(p.y - b.y) };
  else if (all[b.id]) delete all[b.id];
  else return;
  checkpoint();
  setExt('ruler-origin', Object.keys(all).length ? all : undefined);
  changed();
}

// ---------- the page ----------

const $ = (id) => document.getElementById(id);
let column, stage, canvas, hRuler, vRuler, corner, hCanvas, vCanvas, hMark, vMark, gridG;
let drag = null;    // { kind: 'new' | 'move' | 'origin', id, … }
let hover = -1;     // the guide under the pointer

function build() {
  column = $('stage-column'); stage = $('stage'); canvas = $('canvas');
  const div = (cls, parent = column) => { const d = document.createElement('div'); d.className = cls; parent.append(d); return d; };
  hRuler = div('rg-ruler rg-h'); vRuler = div('rg-ruler rg-v'); corner = div('rg-corner');
  corner.title = 'Drag to move the zero point; double-click to reset it';
  hCanvas = document.createElement('canvas'); vCanvas = document.createElement('canvas');
  hRuler.append(hCanvas); vRuler.append(vCanvas);
  hMark = div('rg-mark', hRuler); vMark = div('rg-mark', vRuler);
  gridG = document.createElementNS(SVG, 'g');
  gridG.id = 'rg-grid';
  gridG.setAttribute('pointer-events', 'none');
  $('artboards').after(gridG);
}

function local(e) {
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  return { sx, sy, inside: sx >= 0 && sy >= 0 && sx <= r.width && sy <= r.height };
}

// ---------- rulers ----------

// The labelled step (in units) and how many parts it is cut into, for
// px screen pixels per unit.
function steps(px) {
  const want = 50 / px, p = 10 ** Math.floor(Math.log10(want));
  const lead = [1, 2, 5, 10].find((m) => m * p >= want - 1e-12);
  const major = lead * p;
  const parts = set.unit === 'in' && major >= 1 && Number.isInteger(major) ? [8, 4, 2] : lead === 2 ? [4, 2] : lead === 5 ? [5] : [10, 5, 2];
  return { major, sub: parts.find((n) => (major / n) * px >= 5) || 1 };
}
const label = (u) => String(Math.round(u * 1000) / 1000);

function drawRuler(cv, length, thick, across, zero) {
  const dpr = window.devicePixelRatio || 1, w = across ? length : thick, h = across ? thick : length;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const px = UNITS[set.unit][1] * ed.view.zoom, { major, sub } = steps(px);
  const first = Math.floor(-zero / px / major), last = Math.ceil((length - zero) / px / major);
  if (last - first > 1000) return;
  const ink = getComputedStyle(cv);
  g.strokeStyle = ink.borderColor;
  g.lineWidth = 1;
  g.beginPath();
  for (let i = first; i <= last; i++) {
    for (let k = 0; k < sub; k++) {
      const at = Math.round(zero + (i + k / sub) * major * px) + 0.5;
      const len = k === 0 ? thick : sub % 2 === 0 && k === sub / 2 ? thick * 0.45 : thick * 0.25;
      if (across) { g.moveTo(at, thick); g.lineTo(at, thick - len); } else { g.moveTo(thick, at); g.lineTo(thick - len, at); }
    }
  }
  g.stroke();
  g.fillStyle = ink.color;
  g.font = `${Math.max(8, Math.round(thick * 0.56))}px "Segoe UI", system-ui, sans-serif`;
  g.textBaseline = 'alphabetic';
  for (let i = first; i <= last; i++) {
    const at = Math.round(zero + i * major * px), text = label(i * major);
    if (across) g.fillText(text, at + 3, Math.round(thick * 0.58));
    else {
      g.save();
      g.translate(Math.round(thick * 0.58), at + 3);
      g.rotate(-Math.PI / 2);
      g.textAlign = 'right';
      g.fillText(text, 0, 0);
      g.restore();
    }
  }
}

let shownRulers = '';
function drawRulers(force) {
  const S = stage.offsetLeft, T = stage.offsetTop, W = stage.clientWidth, H = stage.clientHeight;
  Object.assign(corner.style, { left: '0px', top: `${T - S}px`, width: `${S}px`, height: `${S}px` });
  Object.assign(hRuler.style, { left: `${S}px`, top: `${T - S}px`, width: `${W}px`, height: `${S}px` });
  Object.assign(vRuler.style, { left: '0px', top: `${T}px`, width: `${S}px`, height: `${H}px` });
  const o = origin(), z = toScreen(o.x, o.y);
  const key = [S, W, H, z.x, z.y, ed.view.zoom, set.unit, window.devicePixelRatio, getComputedStyle(hCanvas).color].join();
  if (!force && key === shownRulers) return;
  shownRulers = key;
  // Turned (Rotate View), the rulers measure along the window's edges from
  // where the zero point is on the screen.
  drawRuler(hCanvas, W, S, true, z.x);
  drawRuler(vCanvas, H, S, false, z.y);
}

function marks(e) {
  if (!set.rulers) return;
  const { sx, sy, inside } = local(e);
  hMark.hidden = vMark.hidden = !inside && !drag;
  hMark.style.left = `${Math.round(sx)}px`;
  vMark.style.top = `${Math.round(sy)}px`;
}

// ---------- the grid ----------

// What is in view, in document coordinates (the box round it when turned).
function inView(pad = 0) {
  const r = canvas.getBoundingClientRect();
  const pts = [toDoc(0, 0), toDoc(r.width, 0), toDoc(r.width, r.height), toDoc(0, r.height)];
  return {
    x0: Math.min(...pts.map((p) => p.x)) - pad, x1: Math.max(...pts.map((p) => p.x)) + pad,
    y0: Math.min(...pts.map((p) => p.y)) - pad, y1: Math.max(...pts.map((p) => p.y)) + pad,
  };
}
// Lines every step through o, within a to b: their positions.
function every(step, o, a, b, cap = 5000) {
  const out = [], i0 = Math.ceil((a - o) / step), i1 = Math.floor((b - o) / step);
  if (i1 - i0 > cap) return out;
  for (let i = i0; i <= i1; i++) out.push([i, o + i * step]);
  return out;
}

let shownGrid = '';
function drawGrid() {
  let html = '';
  if (set.grid && ed.doc) {
    const z = ed.view.zoom, o = origin(), v = inView();
    let major = set.spacing;
    while (major * z < 8) major *= 2;
    const minor = set.spacing / set.subdivisions, fine = major === set.spacing && set.subdivisions > 1 && minor * z >= 6;
    const lines = (step, skip) => {
      let d = '';
      for (const [i, x] of every(step, o.x, v.x0, v.x1)) if (!skip || i % skip) d += `M${round(x)} ${round(v.y0)}V${round(v.y1)}`;
      for (const [i, y] of every(step, o.y, v.y0, v.y1)) if (!skip || i % skip) d += `M${round(v.x0)} ${round(y)}H${round(v.x1)}`;
      return d;
    };
    html = `${fine ? `<path class="minor" d="${lines(minor, set.subdivisions)}"/>` : ''}<path class="major" d="${lines(major)}"/>`;
  }
  if (html !== shownGrid) gridG.innerHTML = shownGrid = html;
}

function update(force) {
  if (!column) return;
  column.classList.toggle('rg-on', set.rulers);
  drawGrid();
  if (set.rulers && ed.doc) drawRulers(force);
}

// ---------- guides on the screen ----------

// A guide as a line across the canvas, in screen coordinates.
function guideLine(o, v, cls, r) {
  const a = o === 'h' ? toScreen(0, v) : toScreen(v, 0), b = o === 'h' ? toScreen(1, v) : toScreen(v, 1);
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1, dx = (b.x - a.x) / l, dy = (b.y - a.y) / l;
  const t = (r.width / 2 - a.x) * dx + (r.height / 2 - a.y) * dy, L = r.width + r.height;
  let px = a.x + t * dx, py = a.y + t * dy;
  if (!ed.view.angle) { if (o === 'h') py = Math.round(py) + 0.5; else px = Math.round(px) + 0.5; }
  const f = (n) => Math.round(n * 100) / 100;
  return `<line class="${cls}" x1="${f(px - dx * L)}" y1="${f(py - dy * L)}" x2="${f(px + dx * L)}" y2="${f(py + dy * L)}"/>`;
}

function overlay() {
  if (!canvas || !ed.doc) return '';
  const r = canvas.getBoundingClientRect();
  let out = '';
  if (set.guides) {
    guidesOf().forEach((g, i) => {
      if (drag?.kind === 'move' && drag.i === i) return;
      out += guideLine(g.o, g.v, `rg-guide${hover === i && !set.lock ? ' hover' : ''}`, r);
    });
  }
  if ((drag?.kind === 'move' || drag?.kind === 'new') && drag.v !== null) out += guideLine(drag.o, drag.v, 'rg-guide moving', r);
  if (drag?.kind === 'origin' && drag.p) out += guideLine('h', drag.p.y, 'rg-origin', r) + guideLine('v', drag.p.x, 'rg-origin', r);
  return out;
}

// ---------- dragging guides and the zero point ----------

const selecting = () => ['select', 'direct', 'group-select'].includes(ed.ui.temp || ed.tool);
function guideAt(sx, sy) {
  if (!set.guides || set.lock) return -1;
  const p = toDoc(sx, sy);
  let best = -1, near = REACH / ed.view.zoom;
  guidesOf().forEach((g, i) => {
    const d = Math.abs((g.o === 'h' ? p.y : p.x) - g.v);
    if (d <= near) { near = d; best = i; }
  });
  return best;
}

function onDown(e) {
  if (drag || e.button !== 0 || ed.ui.space || !selecting() || !canvas.contains(e.target)) return;
  const { sx, sy } = local(e), i = guideAt(sx, sy);
  if (i < 0) return;
  e.stopPropagation();
  e.preventDefault();
  const g = guidesOf()[i];
  drag = { kind: 'move', id: e.pointerId, i, o: g.o, v: g.v, from: g.v, start: toDoc(sx, sy) };
  stage.setPointerCapture(e.pointerId);
}

function fromRuler(base) {
  return (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag = { kind: base ? 'new' : 'origin', id: e.pointerId, base, o: base, v: null, p: null };
  };
}

function onMove(e) {
  marks(e);
  const { sx, sy, inside } = local(e);
  if (drag && e.pointerId === drag.id) {
    e.stopPropagation();
    const p = toDoc(sx, sy);
    if (drag.kind === 'move') drag.v = drag.from + (drag.o === 'h' ? p.y - drag.start.y : p.x - drag.start.x);
    else if (drag.kind === 'new') {
      drag.o = e.altKey ? (drag.base === 'h' ? 'v' : 'h') : drag.base;
      drag.v = inside ? (drag.o === 'h' ? p.y : p.x) : null;
    } else drag.p = inside ? p : null;
    changed('overlay');
    return;
  }
  const i = !drag && inside && canvas.contains(e.target) && selecting() ? guideAt(sx, sy) : -1;
  if (i !== hover) { hover = i; changed('overlay'); }
}

function onUp(e) {
  if (!drag || e.pointerId !== drag.id) return;
  e.stopPropagation();
  const d = drag, { sx, sy } = local(e);
  drag = null;
  if (d.kind === 'move') {
    const list = guidesOf().slice();
    if (set.rulers && (d.o === 'h' ? sy < 0 : sx < 0)) list.splice(d.i, 1);
    else if (round(d.v) !== d.from) list[d.i] = { o: d.o, v: round(d.v) };
    else { changed('overlay'); return; }
    setGuides(list);
  } else if (d.kind === 'new') {
    if (d.v !== null) {
      if (!set.guides) save({ guides: true });
      setGuides([...guidesOf(), { o: d.o, v: round(d.v) }]);
    }
  } else if (d.p) setOrigin(d.p);
  changed('overlay');
}

function onCancel(e) {
  if (drag && e.pointerId === drag.id) { drag = null; changed('overlay'); }
}

function unitsMenu(e) {
  e.preventDefault();
  popup(e.clientX, e.clientY, Object.entries(UNITS).map(([k, [name]]) => [`${k === set.unit ? '✓ ' : '   '}${name}`, () => save({ unit: k })]));
}

// ---------- snapping ----------

function targets(p0, p1) {
  const x = [], y = [];
  if (set.guides && ed.doc) for (const g of guidesOf()) (g.o === 'h' ? y : x).push({ v: g.v, a: Infinity, b: -Infinity });
  if (set.snapGrid && ed.doc) {
    const z = ed.view.zoom, o = origin();
    let step = set.spacing / set.subdivisions;
    while ((p1.x - p0.x) / step > 4000 || (p1.y - p0.y) / step > 4000) step *= 2;
    // Within a step of a line it always takes it.
    const t = (v) => ({ v, a: Infinity, b: -Infinity, r: step * z, quiet: true });
    for (const [, v] of every(step, o.x, p0.x - step, p1.x + step)) x.push(t(v));
    for (const [, v] of every(step, o.y, p0.y - step, p1.y + step)) y.push(t(v));
  }
  return x.length || y.length ? { x, y } : null;
}

// ---------- commands ----------

function toggleRulers() {
  const before = canvas.getBoundingClientRect();
  save({ rulers: !set.rulers });
  const after = canvas.getBoundingClientRect();
  // The artwork stays where it was on the screen.
  if (before.left !== after.left || before.top !== after.top) panBy(before.left - after.left, before.top - after.top);
}

async function options() {
  const v = await ask('Guides & Grid', [
    { key: 'spacing', label: 'Gridline every (pt)', value: set.spacing, min: 0.1, max: 10000 },
    { key: 'subdivisions', label: 'Subdivisions', value: set.subdivisions, min: 1, max: 100, step: 1 },
    { key: 'unit', label: 'Ruler units', value: set.unit, options: Object.entries(UNITS).map(([k, [name]]) => [k, name]) },
  ]);
  if (v) save(v);
}

export function activate(api) {
  build();
  api.css('rulers.css');
  api.doc.extend('guides', cleanGuides);
  api.doc.extend('ruler-origin', cleanOrigins);

  const V = 'View';
  // Guides first: each submenu goes in just after Outline, so Rulers ends up above it.
  api.commands.add('view.show-guides', () => save({ guides: !set.guides }), { label: 'Show &Guides', menu: `${V}/Gu&ides`, at: 'view.outline', accelerator: 'CmdOrCtrl+;', checked: () => set.guides });
  api.commands.add('view.lock-guides', () => save({ lock: !set.lock }), { label: '&Lock Guides', menu: `${V}/Gu&ides`, accelerator: 'CmdOrCtrl+Alt+;', checked: () => set.lock });
  api.commands.add('view.clear-guides', () => { if (guidesOf().length) setGuides([]); }, { label: '&Clear Guides', menu: `${V}/Gu&ides`, enabled: () => guidesOf().length > 0 });
  api.commands.add('view.rulers', toggleRulers, { label: 'Show &Rulers', menu: `${V}/R&ulers`, at: 'view.outline', accelerator: 'CmdOrCtrl+R', checked: () => set.rulers });
  api.commands.add('view.grid', () => save({ grid: !set.grid }), { label: 'Show Gri&d', menu: V, after: 'view.print-tiling', accelerator: "CmdOrCtrl+'", checked: () => set.grid });
  api.commands.add('view.snap-grid', () => save({ snapGrid: !set.snapGrid }), { label: 'Snap to Grid', menu: V, after: 'view.grid', accelerator: "CmdOrCtrl+Shift+'", checked: () => set.snapGrid });
  api.commands.add('edit.guides-grid', options, { label: 'Guides && Grid…', menu: 'Edit', after: 'edit.preferences', dialog: true });

  api.render.overlay('guides', overlay);
  api.onDispose(snapSource(targets));
  api.onChange(() => {
    update(false);
    // Over a guide that can be moved, the pointer says so.
    if (hover >= 0 && !drag) canvas.style.cursor = guidesOf()[hover]?.o === 'h' ? 'row-resize' : 'col-resize';
  });

  hRuler.addEventListener('pointerdown', fromRuler('h'));
  vRuler.addEventListener('pointerdown', fromRuler('v'));
  corner.addEventListener('pointerdown', fromRuler(null));
  corner.addEventListener('dblclick', () => setOrigin(null));
  for (const el of [hRuler, vRuler, corner]) el.addEventListener('contextmenu', unitsMenu);
  stage.addEventListener('pointerdown', onDown, true);
  column.addEventListener('pointermove', onMove, true);
  column.addEventListener('pointerup', onUp, true);
  column.addEventListener('pointercancel', onCancel, true);
  const resized = new ResizeObserver(() => update(false));
  resized.observe(stage);
  update(true);

  api.onDispose(() => {
    resized.disconnect();
    stage.removeEventListener('pointerdown', onDown, true);
    column.removeEventListener('pointermove', onMove, true);
    column.removeEventListener('pointerup', onUp, true);
    column.removeEventListener('pointercancel', onCancel, true);
    column.classList.remove('rg-on');
    for (const el of [hRuler, vRuler, corner, gridG]) el.remove();
    column = null;
  });
}
