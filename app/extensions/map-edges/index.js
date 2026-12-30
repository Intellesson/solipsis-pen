// Natural Edges, for the Role Play medium: the floor stays squares and its outside
// bubbles into a natural shape by itself, with walls round it if they are
// wanted. Both are made from the tiles there (map-stamps) after every change, so
// putting down or taking away a square moves them. Settings are the map's:
// doc.ext['map-edges'] = { on, bulge, bumps, walls, wallWidth, wallColor, looks:
// { <ground>: { fill, line, width } } }, replaced, never changed in place. What is made is
// ordinary locked paths with ext['map-edge'] = { key }, key saying what it was
// made from, so every export has them and a map that opens isn't changed.

import { ed, changed, checkpoint, flash } from '/js/editor.js';
import { newPath, groupLooks } from '/js/doc.js';
import { node, setSubpaths } from '/js/geometry.js';
import { boardAt } from '/js/artboards.js';
import { layerFor, gridNow, isMap } from '/ext/role-play/index.js';
import { CELL, cellAt, loopsOf } from '/ext/role-play/grid.js';
import { STAMPS } from '/ext/map-stamps/stamps.js';
import { customs } from '/ext/map-stamps/custom.js';
import { TILE, tileOf, tilesOn, groundOf, edgeHooks } from '/ext/map-stamps/tiles.js';
import { controls, fitting } from '/js/setting-rows.js';
import { outlines, ranked, darker } from './edges.js';

const KEY = 'map-edges', MADE = 'map-edge', HEX = /^#[0-9a-f]{6}$/i;
const FIELDS = [
  { key: 'on', label: 'Natural Edges', kind: 'check', value: false, title: 'The outside of the floor bubbles into a natural shape; the squares stay' },
  { key: 'bulge', label: 'Bulge', kind: 'range', scale: 100, value: 0.6, title: 'Percent' }, { key: 'bumps', label: 'Bumps', kind: 'range', min: 1, max: 4, value: 2, title: 'To a square' },
  { key: 'walls', label: 'Walls Round the Floor', kind: 'check', value: false, title: 'They follow the floor as it changes' },
  { key: 'wallWidth', label: 'Wall Thickness', kind: 'range', min: 1, max: 72, value: 12, title: 'Points' }, { key: 'wallColor', label: 'Wall Color', kind: 'color', value: '#17110e' },
];
FIELDS[1].when = FIELDS[2].when = () => now().on;
FIELDS[4].when = FIELDS[5].when = () => now().walls;
function clean(v) {
  if (!v || typeof v !== 'object') return undefined;
  const looks = {};
  for (const [k, l] of Object.entries(v.looks && typeof v.looks === 'object' ? v.looks : {}).slice(0, 200)) if (/^[\w -]{1,60}$/.test(k) && HEX.test(l?.fill)) looks[k] = { fill: l.fill, line: HEX.test(l.line) ? l.line : 'none', width: l.width >= 0 && l.width <= 40 ? l.width : 2 };
  return { ...fitting(FIELDS, v), looks };
}
const FRESH = clean({});
const now = (doc = ed.doc) => doc?.ext?.[KEY] || FRESH;
const write = (patch) => { ed.doc.ext = { ...ed.doc.ext, [KEY]: { ...now(), ...patch } }; };

// The edge of a ground: the one it was given, else a Bubble Edge of its name, else its own color.
function lookFor(ground, tile) {
  const set = now().looks[ground];
  if (set) return set;
  const s = customs().find((q) => q.category === 'edge' && groundOf(q) === ground) || STAMPS.find((q) => q.category === 'edge' && q.ground === ground);
  if (s) return lookOf(s);
  const fill = tile.map((o) => o.fill).find((f) => HEX.test(f)) || '#777777';
  return { fill, line: darker(fill), width: 2 };
}
function lookOf(s) {
  if (s.parts) { const [, fill, line, width] = s.parts[0]; return { fill, line, width: (width * CELL) / 100 }; }
  const o = s.art.find((q) => HEX.test(q.fill)) || {}, rim = s.art.find((q) => HEX.test(q.stroke) && q.strokeWidth > 0);
  return { fill: o.fill || '#777777', line: rim?.stroke || darker(o.fill || '#777777'), width: Math.min(12, rim?.strokeWidth || 2) };
}
function hash(text) { let a = 5381, b = 52711; for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a, 33) ^ c; b = Math.imul(b, 31) + c | 0; } return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`; }
const made = (o) => !!o.ext?.[MADE];
function shape(loops, look, name, ext) {
  const o = newPath([], true, { fill: look.fill, stroke: look.width ? look.line : 'none', strokeWidth: look.width, cap: 'round', join: 'round' }, name);
  setSubpaths(o, loops.map((nodes) => ({ closed: true, nodes })));
  o.locked = true;
  o.ext = ext;
  return o;
}

// Makes the edges and walls again where the tiles have changed. Whether anything did.
export function settle() {
  const set = now(), had = ed.doc.layers.some((l) => l.objects.some(made));
  if (!isMap() || (!set.on && !set.walls && !had)) return false;
  const { kind } = gridNow(), boards = new Map(), layers = [];
  for (const layer of ed.doc.layers) {
    const tiles = layer.visible && !layer.locked && (set.on || set.walls) ? tilesOn(layer) : [];
    if (!tiles.length && !layer.objects.some(made)) continue;
    const grounds = new Map();
    for (const t of tiles) {
      const box = boardAt(t.x, t.y), at = box && cellAt(kind, box, t.x, t.y);
      if (!at) continue;
      const { ground = 'floor', solid } = groupLooks.get(tileOf(t.objs[0])).ext[TILE], key = `${box.id} ${ground}`;
      // A tile of several squares covers each of them.
      const n = kind === 'square' ? Math.max(1, Math.round(t.size / CELL)) : 1, from = n > 1 ? cellAt(kind, box, t.x - ((n - 1) * CELL) / 2, t.y - ((n - 1) * CELL) / 2) || at : at;
      if (!grounds.has(key)) grounds.set(key, { ground, solid, box, cells: [], objs: [], first: t.objs });
      const g = grounds.get(key);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) g.cells.push([from.c + i, from.r + j]);
      for (const o of t.objs) g.objs.push(o);
      if (!solid) { if (!boards.has(box.id)) boards.set(box.id, { box, cells: [] }); boards.get(box.id).cells.push(...g.cells.slice(-n * n)); }
    }
    layers.push({ layer, list: ranked(grounds.values()) });
  }
  const order = (cells) => cells.map(([c, r]) => c * 10000 + r).sort((a, b) => a - b).join();
  const print = (box) => [kind, box.x, box.y, box.width, box.height, set.on && [set.bulge, set.bumps, 2]].join();   // 2: how they are made, so older ones are made again
  let did = false;
  for (const { layer, list } of layers) {
    const looks = list.map((g) => lookFor(g.ground, g.first));
    const key = set.on ? hash(list.map((g, i) => `${g.ground}/${print(g.box)}/${order(g.cells)}/${Object.values(looks[i])}`).join('|')) : '';
    const mine = layer.objects.filter((o) => made(o) && !o.ext.wall);
    if (set.on ? mine.length === list.length && mine.every((o) => o.ext[MADE].key === key) : !mine.length) continue;
    // Each ground over the ones it bulges onto, its edge just beneath it.
    const tiles = new Set(list.flatMap((g) => g.objs)), rest = layer.objects.filter((o) => !mine.includes(o)), first = rest.findIndex((o) => tiles.has(o));
    layer.objects = !set.on || first < 0 ? rest : [...rest.slice(0, first), ...list.flatMap((g, i) => [shape(outlines(kind, g.box, g.cells, set), looks[i], `${g.ground[0].toUpperCase()}${g.ground.slice(1)} Edge`, { [MADE]: { key } }), ...g.objs]), ...rest.slice(first).filter((o) => !tiles.has(o))];
    for (const o of mine) ed.selection.delete(o.id);
    did = true;
  }
  const spots = set.walls ? [...boards.values()] : [], old = ed.doc.layers.flatMap((l) => l.objects.filter((o) => made(o) && o.ext.wall).map((o) => ({ l, o })));
  const key = spots.length ? hash(spots.map((s) => `${print(s.box)}/${order(s.cells)}`).join('|') + set.wallWidth + set.wallColor) : '';
  if (old.length !== spots.length || old.some(({ o }) => o.ext[MADE].key !== key)) {
    const layer = old[0]?.l || (spots.length ? layerFor('walls') : null);
    for (const { l, o } of old) { l.objects = l.objects.filter((q) => q !== o); ed.selection.delete(o.id); }
    if (layer) layer.objects = [...spots.map((s) => Object.assign(shape(set.on ? outlines(kind, s.box, s.cells, set) : loopsOf(kind, s.box, s.cells).map((l) => l.map(([x, y]) => node(x, y))), { fill: 'none', line: set.wallColor, width: set.wallWidth }, 'Wall', { wall: { type: 'wall' }, [MADE]: { key } }), !set.on && { cap: 'square', join: 'miter' })), ...layer.objects];
    did ||= !!layer || old.length > 0;
  }
  return did;
}

const views = new Set(), ICON = '<path d="M5 7c1-3 4-2 6-3s5-1 6 2 3 3 2 6 1 5-2 6-4 2-7 1-5 1-6-2 0-3-1-5 1-3 2-5z"/><path d="M9 9h6v6H9z"/>';
export function activate(api) {
  let due = false;
  api.doc.extend(KEY, clean);
  api.doc.extend(MADE, (v) => (typeof v?.key === 'string' && /^\w{1,40}$/.test(v.key) ? { key: v.key } : undefined));
  // The Stamp tool puts its squares down one at a time as it is dragged, and the
  // edge goes along; any other drag is waited for.
  api.onChange((kinds) => {
    if (kinds.has('doc') && ed.undone) due = false; else if (kinds.has('doc')) due = true;
    if (!due || (ed.ui.dragging && ed.tool !== 'map-stamp')) return;
    due = false;
    if (settle()) changed('doc');
  }, { always: true });
  edgeHooks.use = (s, p) => {
    const at = ed.doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => tilesOn(l)).find((t) => Math.abs(t.x - p.x) <= t.size / 2 && Math.abs(t.y - p.y) <= t.size / 2);
    if (!at) { flash('Click a floor tile.'); return; }
    const { ground } = groupLooks.get(tileOf(at.objs[0])).ext[TILE];
    checkpoint();
    write({ on: true, looks: { ...now().looks, [ground]: lookOf(s) } });
    changed('doc');
  };
  api.panels.add({
    id: 'map-edges', name: 'Map Edges', label: 'Map Ed&ges', icon: ICON, group: 'map-terrain',
    mount(body) { views.add(controls(body, FIELDS, { doc: true, read: (k) => now()[k], write(k, v) { write({ [k]: v }); changed('doc'); } })); },
    render() { for (const v of views) v.render(); },
  });
  api.agent.tool({
    name: 'map_edges', kind: 'edit',
    description: 'Gives the floor of this document\'s maps (tiles laid with map_stamps) natural edges, walls, or both. They are made from the squares and made again whenever a square is added or taken away, by you or the user, so never draw a cave\'s outline or a shore by hand. natural: the outside of each ground bubbles out past its squares, which stay as they are; for caves, water, lava, wilderness. bulge 0 to 1 is how far, bumps 1 to 4 how many to a square. walls: walls round all the floor (solid wall tiles and empty squares are outside), which a virtual tabletop gets as well; put doors in them with map_walls. A ground takes the Bubble Edge stamp of its name, else its own color. Without arguments you get the settings.',
    input_schema: { type: 'object', properties: { natural: { type: 'boolean' }, bulge: { type: 'number' }, bumps: { type: 'number' }, walls: { type: 'boolean' }, wall_width: { type: 'number', description: 'In points; a square is 72' }, wall_color: { type: 'string' } } },
    label: () => 'Set the map\'s edges',
    run(a) {
      if (!api.medium.is()) throw new Error('This document is not a map. run_command role-play.convert, or the user chooses Medium > Role Play.');
      const names = { natural: 'on', bulge: 'bulge', bumps: 'bumps', walls: 'walls', wall_width: 'wallWidth', wall_color: 'wallColor' }, patch = {};
      for (const [k, to] of Object.entries(names)) if (a[k] !== undefined) patch[to] = a[k];
      const next = clean({ ...now(), ...patch }), wrong = Object.keys(patch).find((k) => next[k] !== patch[k]);
      if (wrong) throw new Error(`${Object.keys(names).find((k) => names[k] === wrong)} is out of range.`);
      if (Object.keys(patch).length) { checkpoint(); write(next); settle(); changed('doc'); }
      return `Natural edges ${next.on ? `on (bulge ${next.bulge}, bumps ${next.bumps})` : 'off'}, walls round the floor ${next.walls ? `on (${next.wallWidth} pt, ${next.wallColor})` : 'off'}.`;
    },
  });
  api.onDispose(() => { edgeHooks.use = null; views.clear(); });
}
