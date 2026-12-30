// Map Walls and Lights, for the Role Play medium. All of it rides on ordinary
// objects: a wall is a path with ext.wall ({ type: 'wall' | 'unseen' | 'door' |
// 'window', open? }), a light a small circle with ext.light ({ range (squares),
// color, intensity, shadows }). map-export reads both for a virtual tabletop.
// Lights and unseen walls show on the canvas only, never in a picture.

import { ed, changed, checkpoint, select, selectedObjects, insertObjects, flash } from '/js/editor.js';
import { newPath, activeBoard, eachObject } from '/js/doc.js';
import { node, subpaths, setSubpaths, ellipseNodes, flatten, bounds } from '/js/geometry.js';
import { parsePathData } from '/js/paths.js';
import { boardAt } from '/js/artboards.js';
import { ID } from '/js/brand.js';
import { layerFor, gridNow, hideInExports } from '/ext/role-play/index.js';
import { CELL, cornerNear, loopsOf } from '/ext/role-play/grid.js';
import { controls } from '/js/setting-rows.js';

const KEY = `${ID}.map-walls`, HEX = /^#[0-9a-f]{6}$/i;
const TYPES = [['wall', 'Wall'], ['door', 'Door'], ['window', 'Window'], ['unseen', 'Unseen Wall']];
const FRESH = { width: 12, color: '#3a322b', snap: 'corner', door: 'door', doorWidth: 1, range: 6, light: '#ffcf80', intensity: 1, shadows: true };
const num = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const cleanWall = (w) => (TYPES.some(([k]) => k === w?.type) ? { type: w.type, ...(w.open === true && { open: true }) } : undefined);
const cleanLight = (l) => (l && typeof l === 'object' ? { range: num(l.range, 6, 0.5, 100), color: HEX.test(l.color) ? l.color : FRESH.light, intensity: num(l.intensity, 1, 0, 2), shadows: l.shadows !== false } : undefined);
let set = { ...FRESH };
try {
  const s = JSON.parse(localStorage.getItem(KEY) || '{}'), l = cleanLight({ ...s, color: s.light });
  set = { width: num(s.width, 12, 1, 72), color: HEX.test(s.color) ? s.color : FRESH.color, snap: ['corner', 'half', 'off'].includes(s.snap) ? s.snap : 'corner', door: s.door === 'window' ? 'window' : 'door', doorWidth: num(s.doorWidth, 1, 0.25, 10), range: l.range, light: l.color, intensity: l.intensity, shadows: l.shadows };
} catch { /* the defaults */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* full: not kept */ } };

// ---------- drawing ----------

const n = (v) => +v.toFixed(2);
// A door or window between its two ends: [[path data, fill, line, width]].
function leaf(obj) {
  const p = obj.nodes[0], q = obj.nodes.at(-1), len = Math.hypot(q.x - p.x, q.y - p.y);
  if (len < 1) return null;
  const ux = (q.x - p.x) / len, uy = (q.y - p.y) / len, w = obj.strokeWidth, { type, open } = obj.ext.wall;
  const at = (a, b) => `${n(p.x + ux * a - uy * b)} ${n(p.y + uy * a + ux * b)}`;
  const box = (a, b, c, d) => `M${at(a, b)}L${at(c, b)}L${at(c, d)}L${at(a, d)}Z`;
  const jamb = [box(-w * 0.15, -w * 0.62, w * 0.35, w * 0.62) + box(len - w * 0.35, -w * 0.62, len + w * 0.15, w * 0.62), obj.stroke, 'none', 0];
  const sill = [box(0, -w * 0.5, len, w * 0.5), '#cdbb98', 'none', 0];
  if (type === 'window') return [sill, [box(w * 0.3, -w * 0.18, len - w * 0.3, w * 0.18), '#a9d8ea', '#4d7f94', w * 0.1], jamb];
  const door = open ? box(w * 0.1, w * 0.1, w * 0.5, len * 0.95) : box(w * 0.3, -w * 0.28, len - w * 0.3, w * 0.28);
  return [sill, [door, '#9a6236', '#3c2413', w * 0.12], jamb];
}
const quiet = (o) => (o.opacity < 1 ? ` opacity="${o.opacity}"` : '');
function wallMarkup(obj, { d, extra }) {
  const { type } = obj.ext.wall;
  if (type === 'unseen') return `<path d="${d}" fill="none" stroke="#d64bd6" stroke-width="${Math.max(2, obj.strokeWidth / 3)}" stroke-dasharray="8 7"${extra}/>`;
  if (type === 'wall' || typeof obj.stroke !== 'string' || obj.stroke === 'none' || obj.nodes.length < 2) return null;
  const all = leaf(obj);
  return all && `<g${quiet(obj)}${extra}>${all.map(([p, fill, line, w]) => `<path d="${p}" fill="${fill}"${w ? ` stroke="${line}" stroke-width="${n(w)}"` : ''}/>`).join('')}</g>`;
}
function wallArt(obj) {
  if (obj.ext.wall.type === 'unseen') return [];
  if (obj.ext.wall.type === 'wall' || typeof obj.stroke !== 'string' || obj.stroke === 'none') return null;
  return leaf(obj)?.map(([d, fill, line, w]) => { const o = newPath([], true, { fill, stroke: line, strokeWidth: w || 1 }, 'Door'); setSubpaths(o, parsePathData(d)); return Object.assign(o, { opacity: obj.opacity, visible: obj.visible, locked: obj.locked }); }) || null;
}
function lightMarkup(obj, { d, extra }) {
  const b = bounds(obj), x = b.x + b.w / 2, y = b.y + b.h / 2, r = b.w / 2;
  let rays = '';
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; rays += `M${n(x + Math.cos(a) * r * 1.35)} ${n(y + Math.sin(a) * r * 1.35)}L${n(x + Math.cos(a) * r * 1.9)} ${n(y + Math.sin(a) * r * 1.9)}`; }
  return `<g${extra}><path d="${rays}" stroke="#2b2118" stroke-width="3.5" stroke-linecap="round"/><path d="${rays}" stroke="${obj.ext.light.color}" stroke-width="2" stroke-linecap="round"/><path d="${d}" fill="${obj.ext.light.color}" stroke="#2b2118" stroke-width="1.5"/></g>`;
}
// How far each light reaches, on the canvas.
function reaches() {
  const out = [];
  for (const [o, layer] of eachObject(ed.doc)) {
    if (!o.ext?.light || !o.visible || !layer.visible) continue;
    const b = bounds(o), { range, color, intensity } = o.ext.light, id = `ml-${o.id}`, x = n(b.x + b.w / 2), y = n(b.y + b.h / 2), r = n(range * CELL);
    out.push({ key: o.id, html: `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${n(Math.min(0.75, 0.42 * intensity))}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient><circle cx="${x}" cy="${y}" r="${r}" fill="url(#${id})"/><circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="6 8" opacity="${ed.selection.has(o.id) ? 1 : 0.45}"/>` });
  }
  return out;
}

// ---------- the tools ----------

const cornerAt = (p) => {
  const b = boardAt(p.x, p.y) || activeBoard(ed.doc);
  return set.snap === 'off' || p.shift ? { x: p.x, y: p.y } : cornerNear(gridNow().kind, b, p.x, p.y, set.snap === 'half');
};
const makeWall = (pts, closed, type = 'wall', look = set) => {
  const o = newPath(pts.map((p) => node(p.x, p.y)), closed, { fill: 'none', stroke: look.color, strokeWidth: look.width, cap: 'square', join: 'miter' }, TYPES.find(([k]) => k === type)[1]);
  if (type === 'door' || type === 'window') o.cap = 'butt';
  o.ext = { wall: { type } };
  return o;
};
function add(objs, role) {
  checkpoint();
  const layer = layerFor(role);
  if (!layer) return false;
  insertObjects(layer, objs);
  select(objs.map((o) => o.id));
  changed();
  return true;
}

let run = null;   // the corners so far
const show = (p) => { const pts = run ? [...run, cornerAt(p)] : [], c = cornerAt(p), r = 4 / ed.view.zoom; ed.ui.previewD = `${pts.length > 1 ? `M${pts.map((q) => `${q.x} ${q.y}`).join('L')}` : ''}M${c.x - r} ${c.y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`; changed('overlay'); };
function finish(closed = false) {
  const pts = run;
  run = null;
  ed.ui.previewD = null;
  changed('overlay');
  if (pts?.length > 1) add([makeWall(pts, closed && pts.length > 2)], 'walls');
}
const wallTool = {
  cursor: 'crosshair',
  hover: show,
  down(p) {
    const q = cornerAt(p), same = (a) => Math.hypot(a.x - q.x, a.y - q.y) < 0.5;
    if (!run) { select([]); run = [q]; } else if (same(run[0]) && run.length > 2) { finish(true); return; } else if (same(run.at(-1))) { finish(); return; } else run.push(q);
    show(p);
  },
  move(p) { if (run) show(p); },
  // Dragged, the wall goes as far as it is let go.
  up(p) { if (run?.length === 1) { const q = cornerAt(p); if (Math.hypot(q.x - run[0].x, q.y - run[0].y) > 0.5) { run.push(q); show(p); } } },
  key(e) {
    if (e.key === 'Enter' || (e.key === 'Escape' && run)) { finish(); return true; }
    if (e.key === 'Backspace' && run) { run.pop(); if (!run.length) run = null; ed.ui.previewD = null; changed('overlay'); return true; }
    return false;
  },
  deactivate() { finish(); },
};

const flat = (o) => subpaths(o).flatMap((s) => { const f = flatten({ nodes: s.nodes, closed: s.closed }, 8); return f.slice(1).map((q, i) => [f[i], q]); });
// The nearest place on a wall within reach: { x, y, ux, uy, wall }.
function onWall(p, reach) {
  let best = null, most = reach;
  for (const [o, layer] of eachObject(ed.doc)) {
    if (!['wall', 'unseen'].includes(o.ext?.wall?.type) || !o.visible || !layer.visible) continue;
    for (const [a, b] of flat(o)) {
      const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
      if (l < 0.01) continue;
      const t = Math.min(l, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)), d = Math.hypot(a.x + (dx / l) * t - p.x, a.y + (dy / l) * t - p.y);
      if (d < most) { most = d; best = { a, ux: dx / l, uy: dy / l, t, l, wall: o }; }
    }
  }
  return best;
}
// Where a door would go: along the wall under the pointer, in the middle of a
// square's side when it snaps.
function doorAt(p) {
  const w = set.doorWidth * CELL, hit = onWall(p, CELL * 0.6);
  if (!hit) return null;
  let t = hit.t;
  const half = Math.min(w, hit.l) / 2;
  if (set.snap !== 'off' && !p.shift && gridNow().kind === 'square') t = (Math.floor(t / CELL) + 0.5) * CELL;
  t = Math.min(hit.l - half, Math.max(half, t));
  const at = (k) => ({ x: hit.a.x + hit.ux * k, y: hit.a.y + hit.uy * k });
  return { pts: [at(t - half), at(t + half)], wall: hit.wall };
}
const doorTool = {
  cursor: 'crosshair',
  hover(p) { const d = doorAt(p); ed.ui.previewD = d ? `M${d.pts.map((q) => `${q.x} ${q.y}`).join('L')}` : null; changed('overlay'); },
  down(p) {
    const d = doorAt(p);
    if (!d) { flash('Click a wall.'); return; }
    const { wall } = d, seen = wall.ext.wall.type === 'wall' && typeof wall.stroke === 'string' && wall.stroke !== 'none';
    add([makeWall(d.pts, false, set.door, { color: seen ? wall.stroke : set.color, width: seen ? wall.strokeWidth : set.width })], 'walls');
  },
  move() {}, up() {},
  deactivate() { ed.ui.previewD = null; changed('overlay'); },
};
function makeLight(x, y, l) {
  const o = newPath(ellipseNodes(x, y, 9, 9), true, { fill: l.color, stroke: '#2b2118', strokeWidth: 1.5 }, 'Light');
  o.ext = { light: cleanLight(l) };
  return o;
}
const lightTool = {
  cursor: 'crosshair',
  down(p) { add([makeLight(p.x, p.y, { ...set, color: set.light })], 'lights'); },
  move() {}, up() {},
};

// ---------- what is selected ----------

const walls = () => selectedObjects().filter((o) => o.ext?.wall), lights = () => selectedObjects().filter((o) => o.ext?.light);
const floors = () => selectedObjects().filter((o) => !o.ext?.wall && !o.ext?.light && !o.text && !o.image && o.closed && o.nodes.length > 2);
function aroundFloor() {
  const out = floors().map((f) => {
    const w = makeWall([], true);
    setSubpaths(w, structuredClone(subpaths(f).map((s) => ({ nodes: s.nodes, closed: true }))));
    return w;
  });
  if (out.length) add(out, 'walls'); else flash('Select a floor first.');
}

export function activate(api) {
  api.doc.extend('wall', cleanWall);
  api.doc.extend('light', cleanLight);
  api.render.object('wall', wallMarkup, { art: wallArt });
  api.render.object('light', lightMarkup, { art: () => [] });
  api.render.layer({ id: 'map-lights', items: reaches });
  api.onDispose(hideInExports((o) => !!o.ext.light || o.ext.wall?.type === 'unseen'));

  api.tools.add({ id: 'map-wall', name: 'Wall Tool', icon: '<path d="M4 20V5h16v15" stroke-width="3"/><path d="M4 20h5M15 20h5"/>', handlers: wallTool, description: 'Draws walls from corner to corner of the grid.', features: ['Click the first corner to close a room', 'Enter, Esc or a second click on the last corner ends the wall', 'Backspace takes the last corner back; Shift ignores the grid'] });
  api.tools.add({ id: 'map-door', name: 'Door Tool', slot: 'map-wall', icon: '<path d="M3 19h4M17 19h4" stroke-width="3"/><path d="M7 19V8"/><path d="M7 8a11 11 0 0 1 10 11"/>', handlers: doorTool, description: 'Puts a door or a window in a wall.', features: ['Click a wall'] });
  api.tools.add({ id: 'map-light', name: 'Light Tool', slot: 'map-wall', icon: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M18.400 5.600l-1.800 1.800M7.400 16.600l-1.800 1.800"/>', handlers: lightTool, description: 'Places a light for a virtual tabletop.', features: ['Shows how far it reaches', 'Never drawn in exported pictures'] });
  api.commands.add('role-play.walls-around', aroundFloor, { label: 'Walls Around &Floor', menu: 'E&xtensions/&Role Play', separator: true, enabled: () => floors().length > 0 });

  let wallUi = null, lightUi = null;
  const redo = () => changed('selection');
  api.properties.add({
    id: 'map-wall', title: 'Walls and Doors',
    when: (kind, objs) => objs.some((o) => o.ext?.wall) || ['map-wall', 'map-door'].includes(ed.tool),
    mount(body) {
      wallUi = controls(body, [
        { key: 'type', label: 'Type', kind: 'select', options: TYPES, when: () => walls().length > 0 },
        { key: 'open', label: 'Open', kind: 'check', when: () => walls().some((o) => o.ext.wall.type === 'door') },
        { key: 'door', label: 'New', kind: 'select', options: [['door', 'Door'], ['window', 'Window']], when: () => ed.tool === 'map-door' },
        { key: 'doorWidth', label: 'Width', kind: 'range', min: 0.25, max: 10, step: 0.25, title: 'Squares', when: () => ed.tool === 'map-door' },
        { key: 'width', label: 'Thickness', kind: 'range', min: 1, max: 72, title: 'Points' }, { key: 'color', label: 'Color', kind: 'color' },
        { key: 'snap', label: 'Snap to', kind: 'select', options: [['corner', 'Corners'], ['half', 'Half Squares'], ['off', 'Nothing']], when: () => ed.tool !== 'select' },
      ], {
        doc: false,
        read(k) {
          const o = walls()[0];
          if (k === 'type') return o?.ext.wall.type;
          if (k === 'open') return !!o?.ext.wall.open;
          if (o && k === 'width') return o.strokeWidth;
          if (o && k === 'color') return typeof o.stroke === 'string' && o.stroke !== 'none' ? o.stroke : set.color;
          return set[k];
        },
        write(k, v) {
          const list = walls();
          if (Object.hasOwn(set, k)) { set[k] = v; save(); }
          if (!list.length || !['type', 'open', 'width', 'color'].includes(k)) { redo(); return; }
          if (!step) { checkpoint(); step = true; }
          for (const o of list) { if (k === 'width') o.strokeWidth = v; else if (k === 'color') o.stroke = v; else o.ext = { ...o.ext, wall: cleanWall({ ...o.ext.wall, [k]: v }) }; if (k === 'type') o.name = TYPES.find(([t]) => t === v)[1]; }
          changed();
        },
        reset() { Object.assign(set, { width: FRESH.width, color: FRESH.color, snap: FRESH.snap, door: FRESH.door, doorWidth: FRESH.doorWidth }); save(); const list = walls(); if (list.length) { checkpoint(); for (const o of list) { o.strokeWidth = set.width; o.stroke = set.color; } changed(); } },
      });
      body.addEventListener('change', () => { step = false; });
    },
    render() { wallUi?.render(); },
  });
  let step = false;
  api.properties.add({
    id: 'map-light', title: 'Light',
    when: (kind, objs) => objs.some((o) => o.ext?.light) || ed.tool === 'map-light',
    mount(body) {
      const key = (k) => (k === 'light' ? 'color' : k);
      lightUi = controls(body, [
        { key: 'range', label: 'Range', kind: 'range', min: 0.5, max: 100, step: 0.5, title: 'Squares' }, { key: 'light', label: 'Color', kind: 'color' },
        { key: 'intensity', label: 'Brightness', kind: 'range', max: 200, scale: 100, title: 'Percent' }, { key: 'shadows', label: 'Walls Stop It', kind: 'check' },
      ], {
        read: (k) => { const o = lights()[0]; return o ? o.ext.light[key(k)] : set[k]; },
        write(k, v) {
          const list = lights();
          set[k] = v;
          save();
          if (!list.length) return;
          if (!step) { checkpoint(); step = true; }
          for (const o of list) { o.ext = { ...o.ext, light: cleanLight({ ...o.ext.light, [key(k)]: v }) }; if (k === 'light') o.fill = v; }
          changed();
        },
        reset() { Object.assign(set, { range: FRESH.range, light: FRESH.light, intensity: FRESH.intensity, shadows: FRESH.shadows }); save(); const list = lights(); if (list.length) { checkpoint(); for (const o of list) { o.fill = set.light; o.ext = { ...o.ext, light: cleanLight({ ...set, color: set.light }) }; } changed(); } },
      });
      body.addEventListener('change', () => { step = false; });
    },
    render() { lightUi?.render(); },
  });

  api.agent.tool({
    name: 'map_walls', kind: 'edit',
    description: 'Adds walls, doors, windows and lights to the active map (the Role Play medium), in squares from the top left. walls: [{ points: [[x, y], …], closed, type: "wall" (default) or "unseen" (stops sight, not drawn) }]. doors: [{ from: [x, y], to: [x, y], type: "door" (default) or "window", open }], lying along a wall. lights: [{ at: [x, y], range (squares), color "#rrggbb", intensity (0-2), shadows }]. rooms: [[column, row, columns, rows], …], whole squares from 0 at the top left: walls round the ground they make together, for floors laid with map_stamps (rooms that touch are one, so give a room and its passages in one call and put doors across the ways in). around: names of painted floors (o12) to wall in.',
    input_schema: { type: 'object', properties: { walls: { type: 'array' }, doors: { type: 'array' }, lights: { type: 'array' }, rooms: { type: 'array' }, around: { type: 'array', items: { type: 'string' } } } },
    label: () => 'Walls and lights',
    run(a) {
      if (!api.medium.is()) throw new Error('This document is not a map. run_command role-play.convert, or the user chooses Medium > Role Play.');
      const b = activeBoard(ed.doc), at = (p) => { if (!Array.isArray(p) || !p.slice(0, 2).every(Number.isFinite) || p.length < 2) throw new Error('Places are [x, y] in squares.'); return { x: b.x + p[0] * CELL, y: b.y + p[1] * CELL }; };
      const made = [], glow = [];
      for (const w of a.walls || []) { if (!(w.points?.length > 1)) throw new Error('A wall needs two points or more.'); made.push(makeWall(w.points.map(at), !!w.closed, w.type === 'unseen' ? 'unseen' : 'wall')); }
      if (a.rooms?.length) {
        if (!a.rooms.every((r) => Array.isArray(r) && r.length > 1 && r.every(Number.isInteger))) throw new Error('rooms is [[column, row, columns, rows], …] in whole squares.');
        const cells = a.rooms.flatMap(([c, r, w = 1, h = 1]) => Array.from({ length: Math.min(200, w) * Math.min(200, h) }, (_, i) => [c + (i % Math.min(200, w)), r + Math.floor(i / Math.min(200, w))]));
        for (const loop of loopsOf(gridNow().kind, b, cells)) made.push(makeWall(loop.map(([x, y]) => ({ x, y })), true, 'wall'));
      }
      if (a.around?.length) for (const [o] of [...eachObject(ed.doc)].filter(([o]) => a.around.some((k) => api.agent.names.long(k) === o.id))) { const w = makeWall([], true); setSubpaths(w, structuredClone(subpaths(o).map((s) => ({ nodes: s.nodes, closed: true })))); made.push(w); }
      for (const d of a.doors || []) { const o = makeWall([at(d.from), at(d.to)], false, d.type === 'window' ? 'window' : 'door'); if (d.open === true) o.ext = { wall: { ...o.ext.wall, open: true } }; made.push(o); }
      for (const l of a.lights || []) { const p = at(l.at); glow.push(makeLight(p.x, p.y, { ...cleanLight({ ...l, color: l.color || FRESH.light }) })); }
      if (!made.length && !glow.length) throw new Error('Give walls, doors, lights, rooms or around.');
      checkpoint();
      for (const [list, role] of [[made, 'walls'], [glow, 'lights']]) if (list.length) { const layer = layerFor(role); if (!layer) throw new Error(`The ${role} layer is locked or hidden.`); insertObjects(layer, list); }
      changed();
      return `Added ${made.length} wall(s) and door(s) and ${glow.length} light(s): ${[...made, ...glow].slice(0, 60).map((o) => api.agent.names.short(o.id, 'o')).join(', ')}.`;
    },
  });
}
