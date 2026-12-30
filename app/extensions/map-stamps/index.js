// Map Stamps, for the Role Play medium: ready-drawn things (stamps.js) placed with
// the Stamp tool, each an ordinary group of paths named after what it is. Beside
// them the document's own (custom.js), made from artwork or drawn by an agent.

import { ed, changed, checkpoint, select, insertObjects, flash } from '/js/editor.js';
import { newPath, uid, groupLooks, activeBoard, eachObject } from '/js/doc.js';
import { setSubpaths, transformNow, pathData } from '/js/geometry.js';
import { parsePathData } from '/js/paths.js';
import { boardAt } from '/js/artboards.js';
import { chooseTool } from '/js/toolbar.js';
import { ID } from '/js/brand.js';
import { esc } from '/js/fields.js';
import { layerFor, gridNow } from '/ext/role-play/index.js';
import { CELL, MOST, snapTo, centreOf, squaresOf } from '/ext/role-play/grid.js';
import { controls } from '/js/setting-rows.js';
import { popup } from '/js/popup.js';
import { ask } from '/js/dialog.js';
import { STAMPS, GROUPS, stampOf as readyOf, tinted } from './stamps.js';
import * as own from './custom.js';
import { OVER, CATEGORIES, isTile, roleOf, groundOf, edgeHooks, across, quarter, anyTurn, shaped, mark, tilesOn, layTiles, under } from './tiles.js';

const KEY = `${ID}.map-stamps`;
const stampOf = (id) => own.customOf(id) || readyOf(id);
// The stamp in hand: one of another document's isn't here.
const inHand = () => stampOf(set.id) || readyOf('tree');
const FRESH = { size: 1, turn: 0, randomTurn: 0, randomSize: 0, spacing: 1, snap: true, tint: '#a8382f', tintBy: 0 };
let set = { id: 'tree', tab: '', show: '', ...FRESH };
try {
  const s = JSON.parse(localStorage.getItem(KEY) || '{}');
  if (readyOf(s.id)) set.id = s.id;
  if (s.tab === 'custom' || s.tab === 'default') set.tab = s.tab;
  for (const [k, lo, hi] of [['size', 0.1, 20], ['turn', -180, 180], ['randomTurn', 0, 1], ['randomSize', 0, 1], ['spacing', 0.1, 10], ['tintBy', 0, 1]]) if (s[k] >= lo && s[k] <= hi) set[k] = s[k];
  if (typeof s.snap === 'boolean') set.snap = s.snap;
  if (/^#[0-9a-f]{6}$/i.test(s.tint)) set.tint = s.tint;
} catch { /* the defaults */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* full: not kept */ } };

const subs = new Map();   // path data -> its subpaths
const subsOf = (d) => { if (!subs.has(d)) subs.set(d, parsePathData(d)); return subs.get(d); };
const matrix = (s, x, y, size, turn) => { const k = (s.size * size * CELL * (s.tile ? OVER : 1)) / 100, a = (turn * Math.PI) / 180, c = Math.cos(a) * k, n = Math.sin(a) * k; return (u, v) => [x + u * c - v * n, y + u * n + v * c]; };

// The stamp as objects in a group of its own, its middle at x, y.
export function stampObjects(s, x, y, { size = 1, turn = 0, tint = null, tintBy = 0 } = {}) {
  if (s.tile) { size = across(s, size); turn = quarter(turn); s = shaped(s, gridNow().kind); }
  if (s.art) { const objs = own.customObjects(s, x, y, { size: size * (s.tile ? OVER : 1), turn, paint: (v) => tinted(v, tint, tintBy) }); return s.tile ? mark(objs, s) : objs; }
  const g = uid(), k = (s.size * size * CELL) / 100, fn = matrix(s, x, y, size, turn);
  groupLooks.set(g, { name: s.name });
  const objs = s.parts.map(([d, fill, line = 'none', width = 1], i) => {
    const o = newPath([], true, { fill: tinted(fill, tint, tintBy), stroke: tinted(line, tint, tintBy), strokeWidth: width * k, cap: 'round', join: 'round' }, s.name);
    setSubpaths(o, structuredClone(subsOf(d)));
    transformNow(o, s.inset && i ? (u, v) => fn(u * s.inset, v * s.inset) : fn);
    o.groups = [g];
    return o;
  });
  return s.tile ? mark(objs, s) : objs;
}

// ---------- the tool ----------

let trail = null;
const jitter = (by) => (Math.random() * 2 - 1) * by;
function placeAt(p, free = false) {
  const s = inHand(), b = boardAt(p.x, p.y);
  if (s.tile && b) return snapTo(gridNow().kind, b, p.x, p.y, s.size * across(s, set.size));
  if (free || !set.snap || p.shift || !b) return { x: p.x, y: p.y };
  return snapTo(gridNow().kind, b, p.x, p.y, s.size * set.size);
}
// A tile takes the place of the one there; Alt takes it away.
function putTile(p) {
  const s = inHand(), size = across(s, set.size), at = placeAt(p), half = (s.size * size * CELL) / 2;
  if (trail.done.some((q) => Math.hypot(q.x - at.x, q.y - at.y) < half) || !boardAt(at.x, at.y)) return;
  // Taken away, the rock round about closes in; rock itself leaves nothing.
  const back = trail.rub && s.size * size === 1 && stampOf(under(at.x, at.y, trail.laid));
  const objs = back ? stampObjects(back, at.x, at.y, { turn: anyTurn(back) }) : trail.rub ? null : stampObjects(s, at.x, at.y, { size, turn: set.turn + (set.randomTurn > 0 ? anyTurn(s) : 0), tint: set.tint, tintBy: set.tintBy });
  layTiles(trail.layer, [{ ...at, half, objs }], trail.laid);
  trail.done.push(at);
  trail.ids = objs ? objs.map((o) => o.id) : [];
  changed();
}
function put(p, scattered) {
  const s = inHand(), at = placeAt(p), layer = trail.layer;
  if (trail.done.some((q) => Math.hypot(q.x - at.x, q.y - at.y) < 0.5)) return;
  if (scattered && !set.snap) { at.x += jitter(0.25) * s.size * set.size * CELL * set.randomSize; at.y += jitter(0.25) * s.size * set.size * CELL * set.randomSize; }
  const objs = stampObjects(s, at.x, at.y, { size: set.size * (1 + jitter(set.randomSize * 0.5)), turn: set.turn + jitter(set.randomTurn * 180), tint: set.tint, tintBy: set.tintBy });
  insertObjects(layer, objs);
  trail.done.push(at);
  trail.ids = objs.map((o) => o.id);
  changed();
}
function ghost(p) {
  if (inHand().category === 'edge') { ed.ui.previewD = null; changed('overlay'); return; }
  const s = shaped(inHand(), gridNow().kind), at = placeAt(p), size = s.tile ? across(s, set.size) : set.size, turn = s.tile ? quarter(set.turn) : set.turn, fn = matrix(s, at.x, at.y, size, turn);
  let d = '';
  if (s.art) d = own.customObjects(s, at.x, at.y, { size, turn }).slice(0, 60).map((o) => (o.nodes.length ? pathData(o) : '')).join('');
  else for (const [path] of s.parts.slice(0, s.tile ? 1 : 4)) { const o = { nodes: [], closed: true }; setSubpaths(o, structuredClone(subsOf(path))); o.nodes = o.nodes.map((k) => { const [x, y] = fn(k.x, k.y), [ix, iy] = fn(k.ix, k.iy), [ox, oy] = fn(k.ox, k.oy); return { x, y, ix, iy, ox, oy }; }); d += pathData(o); }
  ed.ui.previewD = d;
  changed('overlay');
}
const tool = {
  cursor: 'crosshair',
  hover: ghost,
  down(p) {
    const b = boardAt(p.x, p.y);
    if (b && b.id !== ed.doc.activeArtboard) ed.doc.activeArtboard = b.id;
    // An edge has no place of its own: the floor clicked gets it.
    if (inHand().category === 'edge') { if (edgeHooks.use) edgeHooks.use(inHand(), p); else flash('Turn on Natural Edges in the Extensions Library.'); return; }
    checkpoint();
    const { tile } = inHand(), layer = layerFor(roleOf(inHand()));
    if (!layer) return;
    trail = { layer, done: [], last: p, ids: [], ...(tile && { laid: tilesOn(layer), rub: !!p.alt }) };
    ed.ui.previewD = null;
    if (tile) putTile(p); else put(p);
  },
  move(p) {
    if (!trail) return;
    // Every square passed over, however fast.
    if (trail.laid) { const { x, y } = trail.last, n = Math.ceil(Math.hypot(p.x - x, p.y - y) / (CELL / 3)) || 1; for (let i = 1; i <= n; i++) putTile({ ...p, x: x + ((p.x - x) * i) / n, y: y + ((p.y - y) * i) / n }); trail.last = p; return; }
    const s = inHand(), gap = Math.max(4, s.size * set.size * CELL * set.spacing);
    if (Math.hypot(p.x - trail.last.x, p.y - trail.last.y) < gap) return;
    trail.last = p;
    put(p, true);
  },
  up() { if (trail && trail.done.length === 1) select(trail.ids); trail = null; },
  key(e) {
    const by = { '[': ['size', -0.25], ']': ['size', 0.25], ',': ['turn', -15], '.': ['turn', 15] }[e.key];
    if (!by) return false;
    set[by[0]] = by[0] === 'size' ? Math.min(20, Math.max(0.25, set.size + by[1])) : ((set.turn + by[1] + 540) % 360) - 180;
    save();
    renderAll();
    flash(by[0] === 'size' ? `Stamp size ${Math.round(set.size * 100)}%` : `Stamp turned ${set.turn}°`);
    ed.ui.previewD = null;
    changed('overlay');
    return true;
  },
  deactivate() { trail = null; ed.ui.previewD = null; changed('overlay'); },
};

// ---------- the panel ----------

const thumb = (s) => `<svg viewBox="-52 -52 104 104">${s.parts.map(([d, fill, line, w]) => `<path d="${d}" fill="${fill}" stroke="${line || 'none'}" stroke-width="${w || 0}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}</svg>`;
const views = new Set(), renderAll = () => { for (const v of views) v(); };
const tabNow = () => set.tab || (own.customs().length ? 'custom' : 'default');
function pick(id) { set.id = id; save(); chooseTool('map-stamp'); renderAll(); }
async function rename(s) {
  const v = await ask('Rename Stamp', [{ key: 'name', label: 'Name', value: s.name, text: true }]);
  if (v?.name.trim()) own.change(s.id, { name: own.nameOf(v.name) });
}
const fileName = () => `${(ed.docName || 'Map').replace(/\.\w+$/, '')} Stamps`;
const readyMarkup = GROUPS.map((g) => `<div class="mp-head">${esc(g)}</div>${STAMPS.filter((s) => s.group === g).map((s) => `<button type="button" class="mp-item" data-id="${s.id}" title="${esc(s.name)}">${thumb(s)}<span>${esc(s.name)}</span></button>`).join('')}`).join('');
function mount(body) {
  body.insertAdjacentHTML('beforeend', `<div class="mp-tabs" role="tablist"><button type="button" role="tab" data-tab="custom" title="This document's own stamps">Custom</button><button type="button" role="tab" data-tab="default">Default</button></div>
    <input class="mp-find" type="search" placeholder="Search" aria-label="Search stamps" spellcheck="false">
    <select class="mp-show" aria-label="Category" title="What a stamp is says which layer it goes on"><option value="">All Categories</option>${CATEGORIES.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <div class="mp-grid" data-of="custom"></div><div class="mp-grid" data-of="default">${readyMarkup}</div>
    <div class="mp-row"><button type="button" class="small" data-do="new" title="Make a stamp from the selected artwork">New from Selection</button><button type="button" class="small" data-do="import" title="Add the stamps in a file to this document">Import…</button><button type="button" class="small" data-do="export" title="Save this document's stamps to a file, for other documents">Export…</button></div>`);
  const grids = [...body.querySelectorAll('.mp-grid')], find = body.querySelector('.mp-find'), row = body.querySelector('.mp-row');
  const filter = () => {
    const w = find.value.trim().toLowerCase();
    for (const grid of grids) {
      let head = null, any = false;
      const close = () => { if (head) head.hidden = !any; };
      for (const el of grid.children) {
        if (el.className === 'mp-head') { close(); head = el; any = false; continue; }
        const s = stampOf(el.dataset.id);
        if (!s) continue;
        el.hidden = (!!w && !`${s.name} ${s.group || ''}`.toLowerCase().includes(w)) || (!!set.show && s.category !== set.show);
        any ||= !el.hidden;
      }
      close();
    }
  };
  find.addEventListener('input', filter);
  const show = body.querySelector('.mp-show');
  show.addEventListener('change', () => { set.show = show.value; filter(); });
  body.querySelector('.mp-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { set.tab = b.dataset.tab; save(); renderAll(); } });
  for (const grid of grids) grid.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) pick(b.dataset.id); });
  grids[0].addEventListener('contextmenu', (e) => {
    const s = own.customOf(e.target.closest('[data-id]')?.dataset.id);
    if (!s) return;
    e.preventDefault();
    popup(e.clientX, e.clientY, [['Rename…', () => rename(s)], ['Category', null, CATEGORIES.map(([k, v]) => [`${s.category === k ? '✓ ' : ''}${v}`, () => own.change(s.id, { ground: undefined, fixed: undefined, ...own.sorted(k, s), ...(isTile(k) && { size: Math.max(1, Math.round(s.size)) }) })])], ['Export…', () => own.exportStamps([s], s.name)], null, ['Delete', () => own.remove(s.id)]]);
  });
  row.addEventListener('click', async (e) => {
    const what = e.target.closest('[data-do]')?.dataset.do;
    if (what === 'export') own.exportStamps(own.customs(), fileName());
    const made = what === 'new' ? own.fromSelection() : what === 'import' ? (await own.importStamps())?.[0] : null;
    if (made) { set.tab = 'custom'; if (what === 'new') { set.id = made.id; } save(); renderAll(); }
  });
  const ui = controls(body, [
    { key: 'size', label: 'Size', kind: 'range', min: 25, max: 500, step: 5, scale: 100, title: 'Percent ([ and ])' },
    { key: 'turn', label: 'Turn', kind: 'range', min: -180, max: 180, title: 'Degrees (comma and full stop)' },
    { key: 'randomTurn', label: 'Random Turn', kind: 'range', scale: 100 }, { key: 'randomSize', label: 'Random Size', kind: 'range', scale: 100 },
    { key: 'spacing', label: 'Spacing', kind: 'range', min: 10, max: 500, step: 5, scale: 100, title: 'Between stamps as you drag, percent of their size' },
    { key: 'tintBy', label: 'Tint', kind: 'range', scale: 100 }, { key: 'tint', label: 'Tint Color', kind: 'color' },
    { key: 'snap', label: 'Place on Squares', kind: 'check', title: 'Shift places freely' },
  ], { read: (k) => set[k], write(k, v) { set[k] = v; save(); }, reset() { Object.assign(set, FRESH); save(); } });
  let shown = null;
  const draw = () => {
    if (!body.isConnected) return;
    const list = own.customs(), tab = tabNow();
    if (shown !== list) {
      const kinds = CATEGORIES.filter(([k]) => list.some((s) => s.category === k));
      grids[0].innerHTML = list.length ? kinds.map(([k, v]) => (kinds.length > 1 ? `<div class="mp-head">${v}</div>` : '') + list.filter((s) => s.category === k).map((s) => `<button type="button" class="mp-item" data-id="${esc(s.id)}" title="${esc(s.name)}">${own.thumbOf(s)}<span>${esc(s.name)}</span></button>`).join('')).join('') : '<div class="mp-head">No custom stamps.</div>';
      shown = list;
      filter();
    }
    for (const b of body.querySelectorAll('[data-tab]')) { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-selected', String(b.dataset.tab === tab)); }
    for (const g of grids) g.hidden = g.dataset.of !== tab;
    row.hidden = tab !== 'custom';
    row.querySelector('[data-do="new"]').disabled = !ed.selection.size;
    row.querySelector('[data-do="export"]').disabled = !list.length;
    for (const g of grids) for (const b of g.querySelectorAll('[data-id]')) b.classList.toggle('active', b.dataset.id === inHand().id);
    ui.render();
  };
  views.add(draw);
  draw();
}

const ICON = '<path d="M8 13c-1-3-2.500-4-2.500-6a4 4 0 0 1 8 0c0 2-1.500 3-2.500 6"/><path d="M4 13h11v4H4zM3 20.500h13"/><path d="M18 5l3 5h-6zM18 10v3"/>';
const named = (v) => stampOf(v) || own.customs().find((s) => s.name.toLowerCase() === String(v).toLowerCase()) || null;
export function activate(api) {
  api.doc.extend(own.DATA, own.cleanStamps);
  api.panels.add({ id: 'map-stamps', name: 'Map Stamps', label: 'Map Sta&mps', icon: ICON, group: 'map-terrain', mount, render: renderAll });
  api.tools.add({ id: 'map-stamp', name: 'Map Stamp Tool', slot: 'map-terrain', icon: '<path d="M9.500 13c-1-3-2-4-2-6a4.500 4.500 0 0 1 9 0c0 2-1 3-2 6"/><path d="M5 13h14v4H5zM4 20.500h16"/>', handlers: tool, description: 'Places the stamp picked in the Map Stamps panel on a map.', features: ['Click to place, drag to scatter', 'Floor tiles fill the squares they are dragged over, in place of the tiles there; Alt takes them away, and rock closes in', '[ and ] change the size, comma and full stop turn', 'Shift places freely, off the squares'] });
  api.agent.tool({
    name: 'map_stamps', kind: 'edit',
    description: `Places map stamps on the active map (the Role Play medium). Each stamp has a category, which says how it is placed and picks its layer by itself. floor and wall: tiles, one to a square at the very bottom, in place of the tile there. detail: lies on the floor. object: stands on it. overhead: over everything. edge: only the colors of a ground's bubbled edge, never placed (see map_edges).
Build a map from its floor up, out of tiles, so the user can change it square by square: lay the ground of every room, passage, river of lava or water, and the solid rock round them, with rooms: [[column, row, columns, rows], …], whole squares counted from 0 at the top left. stamp can be a list then, mixed at random, so a floor doesn't look stamped out (versions of one ground). stamp "none" with rooms takes tiles away. Keep the shape of the place in squares; for a cave or a shore turn on natural edges with map_edges, which rounds the outside by itself and follows when the user changes the floor.
Then the rest with places: [[x, y, turn, size], …], the middle of each in squares from the top left (2.5, 3.5 is the middle of a square), turn in degrees and size as a multiple of its usual size, both optional.
${CATEGORIES.filter(([k]) => k !== 'edge').map(([k]) => `${k}: ${STAMPS.filter((s) => s.category === k).map((s) => (s.tile ? s.id : `${s.id} (${s.size})`)).join(', ')}`).join('.\n')}. In brackets how many squares across it is. When none suits the place, draw what it needs with make_map_stamp first. A custom stamp goes by its id or name; without places or rooms you get the list of them.`,
    input_schema: { type: 'object', properties: { stamp: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, rooms: { type: 'array', description: 'For tiles: [[column, row, columns, rows], …]' }, turn: { type: 'number', description: 'With rooms: the turn of every tile. Left out, each is turned at random unless it has a right way up' }, places: { type: 'array' }, tint: { type: 'string', description: '#rrggbb, to colour it' } }, required: [] },
    label: (a) => (a.rooms ? (a.stamp === 'none' ? 'Take away floor tiles' : 'Lay floor tiles') : `Place ${a.places?.length || ''} ${named(a.stamp)?.name || 'stamp'}`),
    run(a) {
      if (!api.medium.is()) throw new Error('This document is not a map. run_command role-play.convert, or the user chooses Medium > Role Play.');
      const list = [].concat(a.stamp ?? []), rub = a.rooms && list[0] === 'none', b = activeBoard(ed.doc);
      if (!a.places && !a.rooms) return own.customs().length ? `Custom stamps: ${own.customs().map((s) => `${s.id} "${s.name}" (${s.category}${s.tile || s.category === 'edge' ? ` of ${groundOf(s)}` : ''}, ${s.size})`).join(', ')}.` : 'This document has no custom stamps yet.';
      const stamps = rub ? [] : list.map((k) => { const s = named(k); if (!s) throw new Error(`There is no stamp "${k}". Draw it with make_map_stamp.`); return s; });
      if (!rub && !stamps.length) throw new Error('Give stamp.');
      const paint = /^#[0-9a-f]{6}$/i.test(a.tint) && { tint: a.tint, tintBy: 0.8 };
      if (a.rooms) {
        const odd = stamps.find((s) => !s.tile);
        if (odd) throw new Error(`"${odd.name}" is no tile: place it with places, or make one with make_map_stamp, category floor.`);
        if (!Array.isArray(a.rooms) || !a.rooms.length || !a.rooms.every((r) => Array.isArray(r) && r.length > 1 && r.every(Number.isInteger))) throw new Error('rooms is [[column, row, columns, rows], …] in whole squares.');
        const { kind } = gridNow(), { cols, rows } = squaresOf(kind, b), step = Math.max(1, ...stamps.map((s) => Math.round(s.size))), cells = new Map();
        for (const [c, r, w = 1, h = 1] of a.rooms) for (let y = r; y < r + Math.min(h, MOST); y += step) for (let x = c; x < c + Math.min(w, MOST); x += step) if (x >= 0 && y >= 0 && x < cols && y < rows) cells.set(`${x},${y}`, [x, y]);
        if (!cells.size) throw new Error(`Those squares are off the map, which is ${cols} by ${rows}.`);
        if (cells.size > 6000) throw new Error('That is over 6,000 tiles at once.');
        checkpoint();
        const layer = layerFor('terrain');
        if (!layer) throw new Error('The terrain layer is locked or hidden.');
        const spots = [...cells.values()].map(([c, r]) => {
          const s = stamps[Math.floor(Math.random() * stamps.length)], n = s ? Math.round(s.size) : 1, q = centreOf(kind, b, c, r), x = q.x + ((n - 1) * CELL) / 2, y = q.y + ((n - 1) * CELL) / 2;
          return { x, y, half: (n * CELL) / 2, objs: s && stampObjects(s, x, y, { turn: a.turn ?? anyTurn(s), ...paint }) };
        }), gone = layTiles(layer, spots);
        changed();
        return rub ? `Took away ${gone} tiles.` : `Laid ${spots.length} tiles${gone ? `, in place of ${gone}` : ''}. Each is a group of its own on "${layer.name}"; put another in a square with rooms [[column, row]].`;
      }
      if (!a.places.length || a.places.length > 2000 || !a.places.every((p) => Array.isArray(p) && p.slice(0, 4).every(Number.isFinite) && p.length > 1)) throw new Error('places is [[x, y, turn, size], …] in squares, at most 2000.');
      const [s] = stamps;
      if (s.category === 'edge') throw new Error(`"${s.name}" is an edge: turn on natural edges with map_edges and the ground takes it.`);
      checkpoint();
      const layer = layerFor(roleOf(s));
      if (!layer) throw new Error('That layer is locked or hidden.');
      const all = a.places.map(([x, y, turn = 0, size = 1]) => stampObjects(s, b.x + x * CELL, b.y + y * CELL, { turn, size, ...paint }));
      if (s.tile) layTiles(layer, a.places.map(([x, y, , size = 1], i) => ({ x: b.x + x * CELL, y: b.y + y * CELL, half: (s.size * across(s, size) * CELL) / 2, objs: all[i] })));
      else insertObjects(layer, all.flat());
      changed();
      return `Placed ${all.length} ${s.name}: ${all.slice(0, 40).map((o) => api.agent.names.short(o[0].groups[0], 'g')).join(', ')}.`;
    },
  });
  api.agent.tool({
    name: 'make_map_stamp', kind: 'edit',
    description: 'Draws a new stamp for maps (the Role Play medium) and puts it in this document\'s custom stamps, in the Map Stamps panel, for the user to use as well. Make everything you draw for a map this way, the ground first, then place it with map_stamps, rather than drawing it on the map with insert_svg. category says what it is, and so its layer and how it is placed: floor (ground: the svg\'s background fills its whole viewBox edge to edge, a square one, and nothing reaches past it; size 1), wall (the same, but solid), detail (lies on the floor: a crack, a rug, a bridge), object (stands on it: furniture, a monster, a trap), overhead (over everything: a roof, a canopy) or edge (the color and rim of a ground\'s bubbled edge: one closed path with a fill and a stroke, ground the floor it belongs to). For a new kind of ground draw two or three versions of its floor with the same ground, and an edge for it. Never one big stamp for a floor, a river or an arena: the user has to be able to change it a square at a time. Keep a tile to a few paths, since there are hundreds. svg: a complete <svg> with xmlns and no <text>, seen from above for a battle map, one thing in its middle, no background unless it is a floor or a wall; the ready ones have flat colours, a dark outline (#2b2118) about 3% of their width, and one lighter and one darker shade. Or ids: artwork already in the document. size: how many squares its longer side is. It gives the stamp\'s id.',
    input_schema: { type: 'object', properties: { name: { type: 'string' }, size: { type: 'number' }, category: { type: 'string', enum: CATEGORIES.map(([k]) => k) }, ground: { type: 'string', description: 'For floor, wall and edge: the ground it is a version of (basalt). Its name, if left out' }, fixed: { type: 'boolean', description: 'A floor or wall with a right way up, never turned at random' }, svg: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } }, required: ['name', 'size', 'category'] },
    label: (a) => `Make the stamp ${a.name || ''}`,
    async run(a) {
      if (!(a.size >= 0.1 && a.size <= 60)) throw new Error('size is in squares, from 0.1 to 60.');
      let s;
      if (a.svg) s = await own.fromSvg(a.svg, a.name, a.size);
      else {
        const ids = new Set((a.ids || []).map((i) => api.agent.names.long(i))), objs = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => ids.has(o.id) || o.groups?.some((g) => ids.has(g)));
        s = objs.length && own.fromObjects(objs, a.name, a.size);
        if (!s) throw new Error('Give svg, or the ids of artwork in the document.');
      }
      Object.assign(s, own.sorted(a.category, a));
      if (s.tile) s.size = Math.max(1, Math.round(s.size));
      own.add(s);
      set.tab = 'custom'; save(); renderAll();
      return `Made ${s.id} "${s.name}", ${s.size} ${s.size === 1 ? 'square' : 'squares'}, ${s.category}${s.tile || s.category === 'edge' ? ` of ${groundOf(s)}` : ''}, in the custom stamps. ${s.category === 'edge' ? 'That ground takes it when natural edges are on (map_edges).' : s.tile ? 'Lay it with map_stamps and rooms.' : 'Place it with map_stamps.'}`;
    },
  });
  api.onDispose(() => views.clear());
}
