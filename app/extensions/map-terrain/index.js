// Map Terrain, for the Role Play medium: the Terrain Brush and the Terrain panel.
// terrain.js holds the terrains and how they are drawn (pure); a painted piece
// is an ordinary filled path carrying ext.terrain. Strokes of the same terrain
// and settings join where they touch. The brush paints freely, by whole
// squares, or a room dragged out; Alt rubs out terrain instead.

import { ed, changed, checkpoint, select, selectedObjects, insertObjects, flash } from '/js/editor.js';
import { newPath, activeBoard, isEditable } from '/js/doc.js';
import { bounds, subpaths, setSubpaths, pathData, rectNodes } from '/js/geometry.js';
import { parsePathData } from '/js/paths.js';
import { circleCursor, setCursor } from '/js/tools/common.js';
import { boardAt } from '/js/artboards.js';
import { chooseTool } from '/js/toolbar.js';
import { ID } from '/js/brand.js';
import { esc } from '/js/fields.js';
import { layerFor, gridNow } from '/ext/role-play/index.js';
import { CELL, cellAt, cornersOf } from '/ext/role-play/grid.js';
import { controls } from '/js/setting-rows.js';
import { KINDS, SETTINGS, cleanTerrain, parts } from './terrain.js';

const { paper, paperjsOffset } = window;
const KEY = `${ID}.map-terrain`, FLAT = { insert: false };

// ---------- the user's settings ----------

let set = { kind: 'grass', shape: 'brush', brush: 2, erase: false, own: {} };
try {
  const s = JSON.parse(localStorage.getItem(KEY) || '{}');
  if (Object.hasOwn(KINDS, s.kind)) set.kind = s.kind;
  if (['brush', 'squares', 'room'].includes(s.shape)) set.shape = s.shape;
  if (s.brush >= 0.1 && s.brush <= 40) set.brush = s.brush;
  for (const k of Object.keys(KINDS)) if (s.own?.[k]) { const c = cleanTerrain({ ...s.own[k], kind: k }); set.own[k] = { ...Object.fromEntries(SETTINGS.map((q) => [q, c[q]])), ...(/^#[0-9a-f]{6}$/i.test(s.own[k].fill) && { fill: s.own[k].fill }) }; }
} catch { /* the defaults */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...set, erase: undefined })); } catch { /* full: not kept */ } };
const styleFor = (kind) => ({ fill: KINDS[kind].fill, ...Object.fromEntries(SETTINGS.map((k) => [k, KINDS[kind][k]])), ...set.own[kind] });

// ---------- drawing ----------

const cache = new Map();   // object id -> { key, made }
function made(obj, d = pathData(obj)) {
  const key = `${JSON.stringify(obj.ext.terrain)}|${ed.doc.artboards.map((b) => [b.x, b.y, b.width, b.height])}|${d}`, hit = cache.get(obj.id);
  if (hit?.key === key) return hit.made;
  const m = parts(obj, ed.doc.artboards);
  if (cache.size > 2000) cache.clear();
  cache.set(obj.id, { key, made: m });
  return m;
}
const paint = (p) => `d="${p.d}" fill="${p.fill || 'none'}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="${+p.width.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"` : ''}${p.opacity < 1 ? ` opacity="${p.opacity}"` : ''}`;
function markup(obj, { d, extra }) {
  if (typeof obj.fill !== 'string' || obj.fill === 'none') return null;
  const m = made(obj, d), id = `tr-${obj.id}`;
  if (!m.d) return null;
  let html = `<path d="${m.d}" fill="${obj.fill}" fill-rule="evenodd"/>`, cut = '';
  const flush = () => { if (cut) html += `<g clip-path="url(#${id})">${cut}</g>`; cut = ''; };
  for (const p of m.list) { if (p.inside) cut += `<path ${paint(p)}/>`; else { flush(); html += `<path ${paint(p)}/>`; } }
  flush();
  const line = obj.stroke !== 'none' && obj.strokeWidth > 0 && typeof obj.stroke === 'string' ? `<path d="${m.d}" fill="none" stroke="${obj.stroke}" stroke-width="${obj.strokeWidth}"/>` : '';
  return `<defs><clipPath id="${id}"><path d="${m.d}" clip-rule="evenodd"/></clipPath></defs><g${obj.opacity < 1 ? ` opacity="${obj.opacity}"` : ''}${obj.blend ? ` style="mix-blend-mode:${obj.blend}"` : ''}${extra}>${html}${line}</g>`;
}
// The same as paths, for .ai, DXF and Expand Appearance. Detail cut at the
// edge goes under a clipping path, which has to come last.
function art(obj) {
  if (typeof obj.fill !== 'string' || obj.fill === 'none') return null;
  const m = made(obj), base = { visible: obj.visible, locked: obj.locked };
  const path = (p, name) => { const o = newPath([], true, { fill: p.fill || 'none', stroke: p.stroke || 'none', strokeWidth: p.width || 1, cap: 'round', join: 'round' }, name); setSubpaths(o, parsePathData(p.d)); if (p.opacity < 1) o.opacity = p.opacity; return Object.assign(o, base); };
  const ground = Object.assign(path({ d: m.d, fill: obj.fill }, KINDS[obj.ext.terrain.kind].name), { rule: 'evenodd' });
  const cut = m.list.filter((p) => p.inside), over = m.list.filter((p) => !p.inside);
  const clip = cut.length ? [...cut.map((p) => path(p, 'Detail')), Object.assign(path({ d: m.d }, 'Clip'), { clip: true, rule: 'evenodd' })] : [];
  return [ground, ...clip, ...over.map((p) => path(p, 'Detail'))].filter((o) => o.nodes.length);
}

// ---------- painting ----------

const toPaper = (obj) => {
  const item = new paper.CompoundPath({ ...FLAT, children: subpaths(obj).filter((s) => s.nodes.length > 1).map((s) => new paper.Path({ ...FLAT, closed: true, segments: s.nodes.map((k) => [[k.x, k.y], [k.ix - k.x, k.iy - k.y], [k.ox - k.x, k.oy - k.y]]) })) });
  item.fillRule = obj.rule || 'nonzero';
  return item;
};
const subsOf = (item) => (item.children ? [...item.children] : [item]).filter((c) => c.segments.length > 2 && Math.abs(c.area) > 0.5)
  .map((c) => ({ closed: true, nodes: c.segments.map(({ point: p, handleIn: i, handleOut: o }) => ({ x: p.x, y: p.y, ix: p.x + i.x, iy: p.y + i.y, ox: p.x + o.x, oy: p.y + o.y })) }));
const terrainObjects = (layer) => layer.objects.filter((o) => o.ext?.terrain && isEditable(o, layer));

// The area squares cover: { c, r } each once, rows of them joined first.
export function areaOfCells(cells, board, kind = gridNow().kind) {
  const list = [...new Map(cells.map((q) => [`${q.c},${q.r}`, q])).values()].sort((a, b) => a.r - b.r || a.c - b.c);
  if (kind !== 'square') return list.reduce((all, q) => { const p = new paper.Path({ ...FLAT, closed: true, segments: cornersOf(kind, board, q.c, q.r).map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]) }); return all ? all.unite(p, FLAT) : p; }, null);
  // Traced round the squares, so there are no seams: each edge with a square on one side only.
  const has = new Set(list.map((q) => `${q.c},${q.r}`)), next = new Map(), at = (x, y) => `${x},${y}`;
  const edge = (x, y, X, Y) => { const k = at(x, y); if (!next.has(k)) next.set(k, []); next.get(k).push([X, Y]); };
  for (const { c, r } of list) {
    if (!has.has(at(c, r - 1))) edge(c, r, c + 1, r);
    if (!has.has(at(c + 1, r))) edge(c + 1, r, c + 1, r + 1);
    if (!has.has(at(c, r + 1))) edge(c + 1, r + 1, c, r + 1);
    if (!has.has(at(c - 1, r))) edge(c, r + 1, c, r);
  }
  const loops = [];
  for (const [k, outs] of next) while (outs.length) {
    const start = k.split(',').map(Number), pts = [start];
    let [x, y] = outs.shift(), from = start;
    while (x !== start[0] || y !== start[1]) {
      const list2 = next.get(at(x, y)), dx = x - from[0], dy = y - from[1];
      // Where two squares meet at a corner only, turn right: they stay apart.
      let i = list2.findIndex(([a, b]) => a - x === -dy && b - y === dx);
      if (i < 0) i = 0;
      const [a, b] = list2.splice(i, 1)[0];
      if (a - x !== dx || b - y !== dy) pts.push([x, y]);
      from = [x, y];
      [x, y] = [a, b];
    }
    loops.push(new paper.Path({ ...FLAT, closed: true, segments: pts.map(([a, b]) => [board.x + a * CELL, board.y + b * CELL]) }));
  }
  return loops.length ? new paper.CompoundPath({ ...FLAT, children: loops }) : null;
}
function areaOfStroke(pts, size) {
  const step = Math.max(1, size / 10), out = [pts[0]];
  for (const p of pts) if (Math.hypot(p.x - out.at(-1).x, p.y - out.at(-1).y) >= step) out.push(p);
  if (out.length < 2) return new paper.Path.Circle({ ...FLAT, center: [pts[0].x, pts[0].y], radius: size / 2 });
  const path = new paper.Path({ ...FLAT, segments: out.map((p) => [p.x, p.y]) });
  if (out.length > 3) path.simplify(size / 40);
  return paperjsOffset.offsetStroke(path, size / 2, { join: 'round', cap: 'round', insert: false }).unite(undefined, FLAT);
}

const same = (o, t, fill) => { const e = o.ext.terrain; return e.kind === t.kind && o.fill === fill && SETTINGS.every((k) => e[k] === t[k]); };
// Lays terrain over area (a paper path). One undo step.
export function lay(area, kind, style = styleFor(kind), board = activeBoard(ed.doc)) {
  if (!area) return null;
  checkpoint();   // first: the layer may have to be made
  const layer = layerFor('terrain');
  if (!layer) return null;
  const { fill, ...rest } = style;
  let t = cleanTerrain({ ...rest, kind, seed: 1, o: [board.x, board.y] }), at = -1;
  const gone = new Set();
  // Only down to the nearest other terrain over it, or a join would lift one from under another.
  const box = area.bounds.expand(1);
  for (const [i, o] of layer.objects.entries()) {
    if (!o.ext?.terrain || !isEditable(o, layer) || o.groups || !same(o, t, fill)) continue;
    const b = bounds(o);
    if (!b || !box.intersects(new paper.Rectangle(b.x, b.y, b.w, b.h))) continue;
    const item = toPaper(o);
    if (!item.intersects(area) && !item.contains(area.firstSegment?.point ?? area.children[0].firstSegment.point) && !area.contains(new paper.Point(o.nodes[0].x, o.nodes[0].y))) continue;
    const over = layer.objects.slice(i + 1).some((q) => { if (gone.has(q) || (q.ext?.terrain && same(q, t, fill))) return false; const c = bounds(q); return c && c.x < b.x + b.w && c.x + c.w > b.x && c.y < b.y + b.h && c.y + c.h > b.y && box.intersects(new paper.Rectangle(c.x, c.y, c.w, c.h)); });
    if (over) continue;
    area = area.unite(item, FLAT);
    t = { ...t, seed: o.ext.terrain.seed, o: o.ext.terrain.o };
    gone.add(o);
    at = i;
  }
  const obj = newPath([], true, { fill, stroke: 'none', strokeWidth: 1 }, KINDS[kind].name);
  setSubpaths(obj, subsOf(area));
  if (!obj.nodes.length) return null;
  obj.rule = 'evenodd';
  obj.ext = { terrain: t };
  if (gone.size) { layer.objects.splice(at, 1, obj); layer.objects = layer.objects.filter((o) => !gone.has(o)); } else insertObjects(layer, [obj]);
  changed();
  return obj;
}
// Rubs terrain out of every layer that can be changed.
export function rub(area) {
  if (!area) return 0;
  const work = [];
  for (const layer of ed.doc.layers) for (const o of terrainObjects(layer)) {
    const item = toPaper(o);
    if (!item.bounds.intersects(area.bounds)) continue;
    const left = item.subtract(area, FLAT);
    if (Math.abs(Math.abs(left.area) - Math.abs(item.area)) > 0.5) work.push([layer, o, subsOf(left)]);
  }
  if (!work.length) return 0;
  checkpoint();
  for (const [layer, o, subs] of work) {
    if (!subs.length) { layer.objects = layer.objects.filter((q) => q !== o); ed.selection.delete(o.id); continue; }
    const next = setSubpaths({ ...o, nodes: [], subs: undefined }, subs);
    if (!next.subs) delete next.subs;
    next.rule = 'evenodd';
    layer.objects[layer.objects.indexOf(o)] = next;
  }
  changed();
  return work.length;
}

let stroke = null;
const sizeNow = () => set.brush * CELL;
const cellsPath = (cells, board) => { const a = areaOfCells(cells, board); return a ? a.pathData : null; };
function ring(p) {
  if (set.shape !== 'brush') {
    const b = boardAt(p.x, p.y), q = b && cellAt(gridNow().kind, b, p.x, p.y);
    setCursor('crosshair');
    ed.ui.ring = null;
    if (!stroke) { ed.ui.previewD = q ? cellsPath([q], b) : null; changed('overlay'); }
    return;
  }
  const c = circleCursor(sizeNow() * ed.view.zoom);
  setCursor(c.cursor);
  const had = ed.ui.ring;
  ed.ui.ring = c.whole ? null : { x: p.x, y: p.y, r: sizeNow() / 2 };
  if (had || ed.ui.ring) changed('overlay');
}
// The squares a line crosses, and those of a box between two places.
function along(b, from, to) {
  const out = [], steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (CELL / 4))), { kind } = gridNow();
  for (let i = 0; i <= steps; i++) { const q = cellAt(kind, b, from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); if (q) out.push(q); }
  return out;
}
function between(b, from, to) {
  const { kind } = gridNow(), clampTo = (p) => ({ x: Math.min(b.x + b.width - 0.5, Math.max(b.x + 0.5, p.x)), y: Math.min(b.y + b.height - 0.5, Math.max(b.y + 0.5, p.y)) });
  const a = cellAt(kind, b, ...Object.values(clampTo(from))), z = cellAt(kind, b, ...Object.values(clampTo(to)));
  if (!a || !z) return [];
  const out = [];
  for (let r = Math.min(a.r, z.r); r <= Math.max(a.r, z.r); r++) for (let c = Math.min(a.c, z.c); c <= Math.max(a.c, z.c); c++) out.push({ c, r });
  return out;
}

const tool = {
  get cursor() { return set.shape === 'brush' ? circleCursor(sizeNow() * ed.view.zoom).cursor : 'crosshair'; },
  activate() { panelsRender(); },
  hover: ring,
  down(p) {
    const b = boardAt(p.x, p.y);
    if (b && b.id !== ed.doc.activeArtboard) ed.doc.activeArtboard = b.id;
    if (set.shape !== 'brush' && !b) { flash('Start on a map.'); return; }
    if (ed.selection.size) select([]);
    stroke = { pts: [p], cells: [], board: b, erase: set.erase || p.alt };
    this.move(p);
  },
  move(p) {
    if (!stroke) return;
    const s = stroke, last = s.pts.at(-1);
    if (last !== p) s.pts.push(p);
    if (set.shape === 'brush') {
      ring(p);
      ed.ui.blob = { pts: s.pts.map((q) => [q.x, q.y]), size: sizeNow(), color: s.erase ? '#ff5a5a' : styleFor(set.kind).fill };
    } else {
      s.cells = set.shape === 'room' ? between(s.board, s.pts[0], p) : [...new Map([...s.cells, ...along(s.board, last, p)].map((q) => [`${q.c},${q.r}`, q])).values()];
      ed.ui.previewD = cellsPath(s.cells, s.board);
    }
    changed('overlay');
  },
  up() {
    const s = stroke;
    this.deactivate();
    if (!s) return;
    const area = set.shape === 'brush' ? areaOfStroke(s.pts, sizeNow()) : areaOfCells(s.cells, s.board);
    if (s.erase) rub(area); else lay(area, set.kind);
  },
  key(e) {
    if (e.key === 'Escape' && stroke) { this.deactivate(); return true; }
    if (e.key !== '[' && e.key !== ']') return false;
    const by = set.brush < 1 ? 0.25 : set.brush < 5 ? 0.5 : 1;
    setTool('brush', Math.min(40, Math.max(0.25, set.brush + (e.key === ']' ? by : -by))));
    flash(`Terrain Brush: ${set.brush} square${set.brush === 1 ? '' : 's'}`);
    if (ed.ui.ring) ed.ui.ring.r = sizeNow() / 2;
    setCursor(this.cursor);
    changed('overlay');
    return true;
  },
  deactivate() {
    stroke = null;
    Object.assign(ed.ui, { blob: null, ring: null, previewD: null });
    changed('overlay');
  },
};

// ---------- the panel ----------

const chosen = () => selectedObjects().filter((o) => o.ext?.terrain);
function setTool(k, v) { set[k] = v; save(); panelsRender(); }
const views = new Set();
const panelsRender = () => { for (const v of views) v(); };

function thumb(kind) {
  const obj = { id: `tt-${kind}`, nodes: rectNodes(0, 0, 100, 100), closed: true, fill: KINDS[kind].fill, stroke: 'none', opacity: 1, ext: { terrain: cleanTerrain({ kind, seed: 4, rough: 0, edge: 0, density: KINDS[kind].density, size: ['mountains', 'hills'].includes(kind) ? 80 : 100 }) } };
  return `<svg viewBox="8 8 84 84">${markup(obj, { d: pathData(obj), extra: '' })}</svg>`;
}
function read(k) {
  if (['shape', 'brush', 'erase'].includes(k)) return set[k];
  const o = chosen()[0];
  return o ? (k === 'fill' ? (typeof o.fill === 'string' ? o.fill : '#888888') : o.ext.terrain[k]) : styleFor(set.kind)[k];
}
function write(k, v) {
  if (['shape', 'brush', 'erase'].includes(k)) { setTool(k, v); return; }
  const objs = chosen();
  if (!objs.length) { set.own[set.kind] = { ...set.own[set.kind], [k]: v }; save(); return; }
  for (const o of objs) { if (k === 'fill') o.fill = v; else o.ext = { ...o.ext, terrain: { ...o.ext.terrain, [k]: v } }; }
  changed();
}
function pick(kind) {
  const objs = chosen();
  set.kind = kind;
  save();
  if (objs.length) {
    checkpoint();
    const { fill, ...rest } = styleFor(kind);
    for (const o of objs) { o.fill = fill; o.name = KINDS[kind].name; o.ext = { ...o.ext, terrain: cleanTerrain({ ...o.ext.terrain, ...rest, kind }) }; }
    changed();
  } else if (ed.tool !== 'map-terrain') chooseTool('map-terrain');
  panelsRender();
}
let open = false;   // a change to the document under way (one undo step)
function mount(body) {
  body.insertAdjacentHTML('beforeend', `<div class="mp-grid">${Object.entries(KINDS).map(([k, v]) => `<button type="button" class="mp-item" data-kind="${k}" title="${esc(v.name)}">${thumb(k)}<span>${esc(v.name)}</span></button>`).join('')}</div>`);
  const grid = body.querySelector('.mp-grid');
  grid.addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b) pick(b.dataset.kind); });
  body.addEventListener('change', () => { open = false; });
  const ui = controls(body, [
    { key: 'shape', label: 'Paint', kind: 'select', options: [['brush', 'Freely'], ['squares', 'Whole Squares'], ['room', 'Rooms']], title: 'Freely, square by square, or a room dragged out' },
    { key: 'brush', label: 'Brush', kind: 'range', min: 0.25, max: 40, step: 0.25, title: 'Squares across ([ and ])', when: () => set.shape === 'brush' },
    { key: 'erase', label: 'Rub Out', kind: 'check', title: 'Or hold Alt' },
    { key: 'fill', label: 'Ground', kind: 'color' }, { key: 'ink', label: 'Detail', kind: 'color' },
    { key: 'density', label: 'Density', kind: 'range', max: 300, title: 'Percent' }, { key: 'size', label: 'Detail Size', kind: 'range', min: 25, max: 400, title: 'Percent' },
    { key: 'rough', label: 'Roughness', kind: 'range' }, { key: 'edge', label: 'Edge', kind: 'range', max: 20, step: 0.5, title: 'Points' }, { key: 'edgeColor', label: 'Edge Color', kind: 'color' },
  ], {
    read,
    write(k, v) { if (chosen().length && !['shape', 'brush', 'erase'].includes(k) && !open) { checkpoint(); open = true; } write(k, v); },
    reset() {
      const objs = chosen(), kind = objs[0]?.ext.terrain.kind || set.kind;
      if (!objs.length) { delete set.own[kind]; save(); return; }
      checkpoint();
      for (const o of objs) { const d = KINDS[o.ext.terrain.kind]; o.fill = d.fill; o.ext = { ...o.ext, terrain: { ...o.ext.terrain, ...Object.fromEntries(SETTINGS.map((q) => [q, d[q]])) } }; }
      changed();
    },
  });
  const draw = () => {
    if (!body.isConnected) return;
    const now = chosen()[0]?.ext.terrain.kind || set.kind;
    for (const b of grid.children) b.classList.toggle('active', b.dataset.kind === now);
    ui.render();
  };
  views.add(draw);
  draw();
}

const ICON = '<path d="M3 17l5-9 3.500 5.500L14 10l6 7z"/><path d="M3 20.500q2.200-1.500 4.500 0t4.500 0 4.500 0 4.500 0"/>';
export function activate(api) {
  api.doc.extend('terrain', cleanTerrain);
  api.render.object('terrain', markup, { art });
  api.render.transform('terrain', (t, m) => ({ ...t, o: [t.o[0] * m[0] + t.o[1] * m[2] + m[4], t.o[0] * m[1] + t.o[1] * m[3] + m[5]] }));
  api.panels.add({ id: 'map-terrain', name: 'Terrain', label: 'T&errain', icon: ICON, after: 'swatches', mount, render: panelsRender });
  api.tools.add({ id: 'map-terrain', name: 'Terrain Brush', icon: '<path d="M3 20l5-8 3 5 2.500-3.500L18 20z"/><path class="solid" d="M21 3l-6.500 8-1.500-1.500L19.500 2z"/>', handlers: tool, description: 'Paints terrain on a map.', features: ['Freely, by whole squares, or a room dragged out', 'Alt rubs out', '[ and ] change the brush'] });
  api.agent.tool({
    name: 'map_terrain', kind: 'edit',
    description: `Paints terrain on the active map (the Role Play medium): each piece is one shape, which the user can't change square by square, so only for the lie of the land on travel maps and wilderness, or when the user asks for painted terrain. The floor of a battle map (a dungeon, cave, building, arena) is made of tiles with map_stamps instead. In squares counted from 0 at the top left. kind: ${Object.keys(KINDS).join(', ')}, or "none" to rub out. Give one of: rooms ([[column, row, columns, rows], …], whole squares, for floors and buildings), path ([[x, y], …] in squares, fractions allowed, painted size squares wide, for rivers, roads and coasts), area ([[x, y], …], a closed outline, for forests, lakes and hills). Same terrain joins where it touches; later terrain lies over earlier. Optional settings: fill, ink, edgeColor ("#rrggbb"), density, size_percent, rough (0-100), edge (pt).`,
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: [...Object.keys(KINDS), 'none'] }, rooms: { type: 'array' }, path: { type: 'array' }, area: { type: 'array' }, size: { type: 'number' }, fill: { type: 'string' }, ink: { type: 'string' }, edgeColor: { type: 'string' }, density: { type: 'number' }, size_percent: { type: 'number' }, rough: { type: 'number' }, edge: { type: 'number' } }, required: ['kind'] },
    label: (a) => (a.kind === 'none' ? 'Rub out terrain' : `Paint ${KINDS[a.kind]?.name.toLowerCase() || 'terrain'}`),
    run(a) {
      if (!api.medium.is()) throw new Error('This document is not a map. run_command role-play.convert, or the user chooses Medium > Role Play.');
      const b = activeBoard(ed.doc), pts = (l) => l.map((p) => { if (!Array.isArray(p) || !p.slice(0, 2).every(Number.isFinite)) throw new Error('Places are [x, y] in squares.'); return { x: b.x + p[0] * CELL, y: b.y + p[1] * CELL }; });
      let area = null;
      if (a.rooms) {
        const cells = [];
        for (const [c, r, w = 1, h = 1] of a.rooms) for (let i = 0; i < Math.min(200, w); i++) for (let j = 0; j < Math.min(200, h); j++) cells.push({ c: Math.round(c) + i, r: Math.round(r) + j });
        area = areaOfCells(cells, b);
      } else if (a.path?.length) {
        const line = pts(a.path), path = new paper.Path({ ...FLAT, segments: line.map((p) => [p.x, p.y]) }), w = Math.max(0.05, a.size || 1) * CELL;
        if (line.length > 2) path.smooth({ type: 'catmull-rom', factor: 0.5 });
        area = line.length < 2 ? new paper.Path.Circle({ ...FLAT, center: [line[0].x, line[0].y], radius: w / 2 }) : paperjsOffset.offsetStroke(path, w / 2, { join: 'round', cap: 'round', insert: false }).unite(undefined, FLAT);
      } else if (a.area?.length > 2) {
        area = new paper.Path({ ...FLAT, closed: true, segments: pts(a.area).map((p) => [p.x, p.y]) });
        area.smooth({ type: 'catmull-rom', factor: 0.5 });
      }
      if (!area) throw new Error('Give rooms, path or area.');
      if (a.kind === 'none') return `Rubbed out of ${rub(area)} piece(s) of terrain.`;
      const style = { ...Object.fromEntries(SETTINGS.map((k) => [k, KINDS[a.kind][k]])), fill: KINDS[a.kind].fill };
      for (const k of ['fill', 'ink', 'edgeColor', 'density', 'rough', 'edge']) if (a[k] !== undefined) style[k] = a[k];
      if (a.size_percent) style.size = a.size_percent;
      if (!/^#[0-9a-f]{6}$/i.test(style.fill)) throw new Error('fill is "#rrggbb".');
      const o = lay(area, a.kind, style);
      if (!o) throw new Error('Nothing was painted: the terrain layer is locked or hidden, or the area is empty.');
      return `Painted ${KINDS[a.kind].name} (${api.agent.names.short(o.id, 'o')}).`;
    },
  });
  api.onChange(() => panelsRender());
  api.onDispose(() => { views.clear(); cache.clear(); });
}
