// Role Play: a document whose artboards are maps for tabletop games, measured in
// squares or hexes. A document mode (/js/boards.js lists the hooks), in the
// Medium library. grid.js is the grid itself (pure), controls.js the labelled
// controls that everything made for maps shares.
//
// The tools for it are extensions of their own with "medium": "role-play":
// map-terrain, map-stamps, map-labels, map-walls and map-export. What they
// need of a map is exported here: gridNow(), layerFor(), exportWith().
//
// Artwork on a GM Only layer, and what only a virtual tabletop is to see
// (hideInExports()), is left out of every export; exportWith() lets the
// former back in.

import { ed, changed, checkpoint, select, flash, setDocument, confirmDiscard } from '/js/editor.js';
import { activeBoard, activeLayer, newLayer } from '/js/doc.js';
import { translate, transformNow } from '/js/geometry.js';
import { units, homeOf, forget } from '/js/boards.js';
import { finishType } from '/js/tools/type.js';
import { snapSource } from '/js/snap.js';
import { ask } from '/js/dialog.js';
import { fitArtboard } from '/js/view.js';
import { placeFor, planeFull } from '/js/plane.js';
import { copyBoard } from '/js/artboards.js';
import { CELL, MOST, KINDS, DEFAULT_GRID, cleanMaps, cleanGrid, sizeOf, squaresOf, gridPath, snapLines } from './grid.js';
import { controls } from './controls.js';

export const KEY = 'role-play';
const FORMER = 'maps';   // what it was called until 2026-12-29: documents saved before have their data there
const GAP = 72, MENU = 'E&xtensions/&Role Play';
// true: made only when something needs it.
const ROLES = [['terrain', 'Terrain'], ['details', 'Floor Details', true], ['walls', 'Walls'], ['objects', 'Objects'], ['overhead', 'Overhead', true], ['labels', 'Labels'], ['lights', 'Lights'], ['gm', 'GM Only']];

const stateOf = (doc = ed.doc) => doc?.ext?.[KEY] || doc?.ext?.[FORMER];
export const isMap = (doc = ed.doc) => !!stateOf(doc);
const setState = (patch, doc = ed.doc) => {
  const { [FORMER]: _, ...ext } = doc.ext || {};
  doc.ext = { ...ext, [KEY]: { ...stateOf(doc), ...patch } };
};
export const gridNow = (doc = ed.doc) => stateOf(doc)?.grid || DEFAULT_GRID;

// ---------- layers ----------

// Whether only the GM is to see what is on a layer.
export const isGm = (layer, doc = ed.doc) => !!stateOf(doc)?.gm.includes(layer.id);
// The layer a kind of thing goes on: its own, made when it is missing, unless
// the user is on a layer that isn't one of the map's (or is the GM's), which
// then takes it. null, with a message, when it is locked or hidden.
export function layerFor(role) {
  const st = stateOf(), now = activeLayer(ed.doc), own = new Set(Object.values(st?.layers || {}));
  let layer = st && (!own.has(now.id) || isGm(now)) ? now : ed.doc.layers.find((l) => l.id === st?.layers[role]) || null;
  if (!st) layer = now;
  if (!layer) {
    layer = newLayer(ROLES.find(([k]) => k === role)[1]);
    const after = ROLES.slice(ROLES.findIndex(([k]) => k === role) + 1).map(([k]) => ed.doc.layers.findIndex((l) => l.id === st.layers[k])).filter((i) => i >= 0);
    ed.doc.layers.splice(after.length ? Math.min(...after) : ed.doc.layers.length, 0, layer);
    setState({ layers: { ...st.layers, [role]: layer.id } });
  }
  if (layer.visible && !layer.locked) return layer;
  flash(`"${layer.name}" is ${layer.locked ? 'locked' : 'hidden'}. Unlock or show it to draw.`);
  return null;
}
function toggleGm() {
  const l = activeLayer(ed.doc), st = stateOf();
  checkpoint();
  setState({ gm: isGm(l) ? st.gm.filter((id) => id !== l.id) : [...st.gm, l.id] });
  changed('doc');
}

// ---------- exports ----------

let how = { grid: null, gm: false };
// Runs fn with exports drawn so: grid true or false (null: as the map says),
// gm whether GM Only layers are in.
export async function exportWith(opts, fn) {
  const was = how;
  how = { grid: null, gm: false, ...opts };
  try { return await fn(); } finally { how = was; }
}
const hidden = new Set();
// fn(obj): whether an object is for a virtual tabletop only (a light, a wall
// nobody sees), never in a picture of the map.
export function hideInExports(fn) { hidden.add(fn); return () => hidden.delete(fn); }
function clips(doc, board) {
  if (!board || !isMap(doc)) return null;
  const out = new Map();
  for (const l of doc.layers) {
    const gm = !how.gm && isGm(l, doc);
    for (const o of l.objects) if (gm || (o.ext && [...hidden].some((fn) => fn(o)))) out.set(o.id, null);
  }
  return out;
}

const lines = (g, box) => `<path d="${gridPath(g.kind, box)}" fill="none" stroke="${g.color}" stroke-width="${g.width}" stroke-opacity="${g.opacity}" stroke-linejoin="round"/>`;
function gridOver(doc, board) {
  if (!isMap(doc)) return '';
  const g = gridNow(doc), ids = board.sheet || (board.id ? [board.id] : []);
  if (!(how.grid ?? (g.show && g.print))) return '';
  return doc.artboards.filter((b) => ids.includes(b.id)).map((b) => `    ${lines(g, b)}\n`).join('');
}

// ---------- the boards ----------

// Moves boards that lie over one another apart, each with its artwork.
function apart(doc, homes) {
  const done = [];
  for (const b of doc.artboards) {
    let x = b.x;
    for (let again = true; again;) {
      again = false;
      for (const o of done) if (x < o.x + o.width + 0.01 && x + b.width > o.x - 0.01 && b.y < o.y + o.height + 0.01 && b.y + b.height > o.y - 0.01) { x = o.x + o.width + GAP; again = true; }
    }
    if (x !== b.x) {
      const fn = translate(x - b.x, 0);
      for (const o of homes.get(b.id) || []) transformNow(o, fn);
      b.x = x;
    }
    done.push(b);
  }
  forget();
}
function homesOf(doc) {
  const homes = new Map(doc.artboards.map((b) => [b.id, []]));
  for (const u of units(doc)) { const h = u.b && homeOf(u.b, doc.artboards); if (h) homes.get(h.id).push(...u.objs); }
  return homes;
}
// Gives a map so many squares, from its top left.
function resize(board, cols, rows, kind = gridNow().kind) {
  const homes = homesOf(ed.doc);
  Object.assign(board, sizeOf(kind, Math.min(MOST, Math.max(1, Math.round(cols))), Math.min(MOST, Math.max(1, Math.round(rows)))));
  apart(ed.doc, homes);
}
const near = (a, b) => Math.abs(a - b) < 0.01;
// A map is always whole squares: one drawn or pulled to another size takes the nearest.
function arrange() {
  const { kind } = gridNow();
  for (const b of ed.doc.artboards) {
    const q = squaresOf(kind, b), s = sizeOf(kind, q.cols, q.rows);
    if (!near(b.width, s.width) || !near(b.height, s.height)) Object.assign(b, s);
  }
}

async function untitledCopy(name) {
  if (!ed.filePath) return true;
  const base = ed.filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  if (!(await confirmDiscard(`The changes not yet saved to "${base}" will be in the untitled copy, not in the file. Go on?`))) return false;
  setDocument(structuredClone(ed.doc), null, name(base));
  ed.savedVersion = -1;
  return true;
}

// given: { cols, rows, kind } and don't ask.
export async function convert(given) {
  if (isMap()) { flash('This is already a map.'); return; }
  finishType();
  const doc0 = ed.doc, one = doc0.artboards.length === 1, blank = doc0.layers.every((l) => !l.objects.length), b0 = activeBoard(doc0);
  const start = blank ? { cols: 30, rows: 20 } : squaresOf('square', b0);
  const v = given || await ask('Convert to Map', [
    ...(one ? [{ key: 'cols', label: 'Columns', value: start.cols, min: 1, max: MOST, step: 1 }, { key: 'rows', label: 'Rows', value: start.rows, min: 1, max: MOST, step: 1 }] : []),
    { key: 'kind', label: 'Grid', value: 'square', options: KINDS },
  ], ['OK'], ed.filePath ? 'The original file is left as it is; this makes an untitled copy.' : '');
  if (!v || ed.doc !== doc0) return;
  if (!(await untitledCopy((base) => `${base} (Map)`))) return;
  checkpoint();
  const doc = ed.doc, grid = cleanGrid({ kind: v.kind }), homes = homesOf(doc), was = {};
  for (const [i, b] of doc.artboards.entries()) {
    const q = one && v.cols ? { cols: v.cols, rows: v.rows } : squaresOf(grid.kind, b);
    const s = sizeOf(grid.kind, Math.min(MOST, Math.max(1, Math.round(q.cols))), Math.min(MOST, Math.max(1, Math.round(q.rows))));
    was[b.id] = { w: b.width, h: b.height, W: s.width, H: s.height };
    Object.assign(b, s);
    if (/^Artboard \d+$/.test(b.name)) b.name = `Map ${i + 1}`;
  }
  apart(doc, homes);
  // The map's own layers over what there was; an empty first layer goes.
  const layers = {}, mine = ROLES.filter(([, , late]) => !late).map(([k, name]) => { const l = newLayer(name); layers[k] = l.id; return l; });
  if (doc.layers.every((l) => !l.objects.length)) doc.layers = mine; else doc.layers.push(...mine);
  doc.activeLayer = layers.terrain;
  setState({ grid, layers, gm: [layers.gm], was }, doc);
  select([]);
  changed();
  fitArtboard();
}

export async function release() {
  if (!isMap()) return;
  finishType();
  if (!(await untitledCopy((base) => (/ \(Map\)$/.test(base) ? base.replace(/ \(Map\)$/, '') : `${base} (Artboards)`)))) return;
  checkpoint();
  const st = stateOf(), { [KEY]: _, [FORMER]: __, ...rest } = ed.doc.ext;
  // The artboards measure what they did, but for a map given another size here.
  for (const b of ed.doc.artboards) { const w = st.was?.[b.id]; if (w && near(b.width, w.W) && near(b.height, w.H)) { b.width = w.w; b.height = w.h; } }
  if (Object.keys(rest).length) ed.doc.ext = rest; else delete ed.doc.ext;
  forget();
  changed();
}

const nameLike = (name) => { const used = new Set(ed.doc.artboards.map((b) => b.name)); for (let i = 1; ; i++) if (!used.has(`${name} ${i}`)) return `${name} ${i}`; };
function addMap(copy) {
  const from = activeBoard(ed.doc), at = placeFor(ed.doc.artboards, from, GAP);
  if (!at) { planeFull(() => addMap(copy)); return null; }
  checkpoint();
  if (copy) {
    const before = new Set(ed.doc.layers.flatMap((l) => l.objects)), b = copyBoard(from), fn = translate(at.x - from.x, at.y - from.y);
    for (const l of ed.doc.layers) for (const o of l.objects) if (!before.has(o)) transformNow(o, fn);
    Object.assign(b, at);
  } else {
    const b = { id: crypto.randomUUID(), name: nameLike('Map'), ...at };
    ed.doc.artboards.push(b);
    ed.doc.activeArtboard = b.id;
  }
  changed();
  return activeBoard(ed.doc);
}

// ---------- the extension ----------

const setGrid = (patch) => { setState({ grid: cleanGrid({ ...gridNow(), ...patch }) }); changed('doc'); };
const flip = (k) => () => { checkpoint(); setGrid({ [k]: !gridNow()[k] }); };

export function activate(api) {
  api.css('maps.css');
  for (const key of [KEY, FORMER]) api.doc.extend(key, cleanMaps);
  const on = () => isMap();

  api.doc.mode({
    id: 'role-play',
    name: 'Role Play',
    icon: '<path d="M3 6l6-2.5L15 6l6-2.5V18l-6 2.500L9 18l-6 2.500zM9 3.500V18M15 6v14.500"/>',
    is: isMap,
    sidePanels: { hide: ['variables', 'tabs', 'separations'] },
    arrange,
    title: (doc, board) => board.name,
    note: (doc, board) => { const q = squaresOf(gridNow(doc).kind, board); return `\n${q.cols} × ${q.rows}`; },
    boardKind: () => 'Map',
    boardWord: 'Map',
    boardsName: 'Maps',
    quickActions: [['Add Map', 'role-play.add']],
    addBoard: () => addMap(false),
    duplicateBoard: () => addMap(true),
    describe: (doc) => {
      const g = gridNow(doc);
      return [`This document is in Role Play: each board is a tabletop map, ${doc.artboards.map((b) => { const q = squaresOf(g.kind, b); return `${b.name} ${q.cols} × ${q.rows}`; }).join(', ')} ${g.kind === 'square' ? 'squares' : 'hexes'} of ${CELL} px. Layers for the GM only (left out of exports): ${doc.layers.filter((l) => isGm(l, doc)).map((l) => l.name).join(', ') || 'none'}.`];
    },
    offer: { text: 'Turn the artboard into a map measured in squares or hexes, for a virtual tabletop or the table.', label: 'Convert to Map…', start: convert },
    release,
  });

  const own = (id, label, run, opts = {}) => api.commands.add(id, run, { label, menu: MENU, ...opts });
  own('role-play.convert', '&Convert to Map…', () => convert(), { dialog: true, enabled: () => !on() });
  own('role-play.release', 'Convert to &Artboards', () => release(), { enabled: on });
  own('role-play.add', 'Add &Map', () => addMap(false), { separator: true, enabled: on });
  own('role-play.show-grid', 'Show &Grid', flip('show'), { separator: true, enabled: on, checked: () => on() && gridNow().show });
  own('role-play.snap', '&Snap to Squares', flip('snap'), { enabled: on, checked: () => on() && gridNow().snap });
  own('role-play.gm-layer', 'Layer Is GM &Only', toggleGm, { enabled: on, checked: () => on() && isGm(activeLayer(ed.doc)) });

  api.render.layer({ id: 'map-grid', items: () => (isMap() && gridNow().show ? ed.doc.artboards.map((b) => ({ key: b.id, html: lines(gridNow(), b) })) : []) });
  api.render.exportLayer({ id: 'grid', name: 'Grid', draw: gridOver });
  api.render.clip('gm-only', { clips });
  api.onDispose(snapSource((p0, p1) => {
    if (!isMap() || !gridNow().snap) return null;
    const out = { x: [], y: [] };
    for (const b of ed.doc.artboards) {
      const s = snapLines(gridNow().kind, b);
      for (const v of s.x) if (v >= p0.x && v <= p1.x) out.x.push({ v, a: b.y, b: b.y + b.height, r: 8, quiet: true });
      for (const v of s.y) if (v >= p0.y && v <= p1.y) out.y.push({ v, a: b.x, b: b.x + b.width, r: 8, quiet: true });
    }
    return out;
  }));

  let ui = null;
  const read = (k) => {
    if (k === 'cols' || k === 'rows') return squaresOf(gridNow().kind, activeBoard(ed.doc))[k];
    return gridNow()[k];
  };
  api.properties.add({
    id: 'map', title: 'Map Grid',
    when: (kind) => isMap() && (kind === 'none' || kind === 'artboard') && !/^map-/.test(ed.tool),
    mount(body) {
      ui = controls(body, [
        { key: 'cols', label: 'Columns', kind: 'number', min: 1, max: MOST }, { key: 'rows', label: 'Rows', kind: 'number', min: 1, max: MOST },
        { key: 'kind', label: 'Grid', kind: 'select', options: KINDS },
        { key: 'color', label: 'Color', kind: 'color' },
        { key: 'opacity', label: 'Opacity', kind: 'range', scale: 100, title: 'Percent' },
        { key: 'width', label: 'Weight', kind: 'range', min: 0.25, max: 12, step: 0.25, title: 'Points' },
        { key: 'show', label: 'Show Grid', kind: 'check' }, { key: 'snap', label: 'Snap to Squares', kind: 'check' },
        { key: 'print', label: 'Grid in Exports', kind: 'check' },
      ], {
        doc: true, read,
        write(k, v) {
          const b = activeBoard(ed.doc), q = squaresOf(gridNow().kind, b);
          if (k === 'cols' || k === 'rows') { resize(b, k === 'cols' ? v : q.cols, k === 'rows' ? v : q.rows); changed(); return; }
          if (k === 'kind') {
            const all = ed.doc.artboards.map((x) => [x, squaresOf(gridNow().kind, x)]);
            setState({ grid: cleanGrid({ ...gridNow(), kind: v }) });
            for (const [x, s] of all) resize(x, s.cols, s.rows, v);
            changed();
            return;
          }
          setGrid({ [k]: v });
        },
        reset() { checkpoint(); setGrid({ ...DEFAULT_GRID, kind: gridNow().kind }); },
      });
    },
    render() { ui?.render(); },
  });
}
