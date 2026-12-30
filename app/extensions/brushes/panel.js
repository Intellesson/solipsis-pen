// The Brushes panel (Window > Brushes, F5), Brush Options… and New Brush…,
// as Illustrator's: click a brush to put it on the selected paths' strokes
// (and to draw with it with the Paintbrush), double-click it for its options.

import { ed, selectedObjects, flash } from '/js/editor.js';
import { ask, confirm } from '/js/dialog.js';
import { icon16, part } from '/js/fields.js';
import { assets } from '/js/doc.js';
import { brushPaths, pathD, track, imageSlices, bristleSet } from './brush-geometry.js';
import { openLibrary } from './library.js';
import {
  KIND_NAMES, SHAPE_NAMES, TILES, brushList, brushById, isDefault, cleanBrush, applyBrush, saveBrush, deleteBrush,
  brushedSelection, artFromSelection, newBrushId, pictureFromSelection, pictureFromFile, sliceMarkup, withPicture,
} from './brushes.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The brush the Paintbrush draws with, and that New/Options/Delete act on.
let current = 'round-3';
export const currentBrush = () => brushById(current) || brushList()[0];
export function setCurrent(id) { current = id; }

// The brush every selected brushed path shares, or null.
function selectionBrush() {
  const ids = new Set(selectedObjects().map((o) => o.ext?.brush?.id).filter(Boolean));
  return ids.size === 1 ? [...ids][0] : null;
}

// ---------- the list ----------

// A sample stroke for the thumbnails.
const SAMPLE = [{ nodes: [
  { x: 8, y: 15, ix: 8, iy: 15, ox: 40, oy: 1 },
  { x: 112, y: 10, ix: 80, iy: 24, ox: 112, oy: 10 },
], closed: false }];
const thumbs = new WeakMap();
let thumbIds = 0;
export function thumb(b) {
  if (!thumbs.has(b)) {
    let html = '';
    try {
      if (b.kind === 'image') {
        // At a weight that makes it about 14 high.
        const sw = 14 / Math.max(0.01, b.h * (b.width / 100) * (b.fit === 'proportional' ? 104 / b.w : 1));
        html = withPicture(sliceMarkup(`t${++thumbIds}`, imageSlices(track(SAMPLE[0].nodes, false), b, sw, { step: 3 }).slices), assets.get(b.ref));
      } else {
        const sw = b.kind === 'bristle' ? Math.min(1, 16 / bristleSet(b, 1).W) : 1;
        html = brushPaths(SAMPLE, b, sw, '#000000').map((q) => {
          const p = (v) => (v === 'stroke' ? '#000000' : v);
          let stroke = q.stroke !== 'none' && q.sw > 0 ? ` stroke="${esc(p(q.stroke))}" stroke-width="${q.sw}"` : '';
          if (q.cap) stroke += ` stroke-linecap="${q.cap}"`;
          if (q.opacity < 1) stroke += ` opacity="${Math.round(q.opacity * 1000) / 1000}"`;
          return `<path d="${pathD(q.subs)}" fill="${esc(p(q.fill))}"${q.rule ? ` fill-rule="${q.rule}"` : ''}${stroke}/>`;
        }).join('');
      }
    } catch { /* drawn empty */ }
    thumbs.set(b, `<svg class="br-prev" viewBox="0 0 120 25">${html}</svg>`);
  }
  return thumbs.get(b);
}

let lists = [];   // every mounted panel's render function

export function mount(root) {
  root.classList.add('brushes-panel');
  root.innerHTML = `<div class="br-list" data-k="list"></div><div class="br-foot">
    <button class="ic" data-k="remove" title="Remove Brush Stroke">${icon16('<path d="M3.5 12.5c3-1 5-6 9-9"/><path d="M2.5 2.5l11 11"/>')}</button>
    <button class="ic" data-k="options" title="Options of Selected Object or Brush">${icon16('<path d="M3 4.5h10M3 8h10M3 11.5h10"/><circle cx="6" cy="4.5" r="1.3" class="solid"/><circle cx="10" cy="8" r="1.3" class="solid"/><circle cx="7" cy="11.5" r="1.3" class="solid"/>')}</button>
    <button class="ic" data-k="new" title="New Brush">${icon16('<rect x="2.5" y="2.5" width="11" height="11"/><path d="M8 5.5v5M5.5 8h5"/>')}</button>
    <button class="ic" data-k="delete" title="Delete Brush">${icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>')}</button></div>`;
  const list = part(root, 'list');
  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-brush]');
    if (!row) return;
    if (row.dataset.brush === '') { applyBrush(null); return; }
    current = row.dataset.brush;
    if (!applyBrush(currentBrush())) render();
  });
  list.addEventListener('dblclick', (e) => {
    const row = e.target.closest('[data-brush]');
    if (row?.dataset.brush) { current = row.dataset.brush; brushOptions(); }
  });
  part(root, 'remove').addEventListener('click', () => applyBrush(null));
  part(root, 'options').addEventListener('click', () => brushOptions());
  part(root, 'new').addEventListener('click', () => newBrush());
  part(root, 'delete').addEventListener('click', () => removeBrush());
  let last = null, lastOn, lastBasic;
  const draw = () => {
    const all = brushList(), paths = brushedSelection();
    const basic = paths.length > 0 && !paths.some((o) => o.ext?.brush);
    const on = basic ? null : selectionBrush() || current;
    if (last && on === lastOn && basic === lastBasic && all.length === last.length && all.every((b, i) => b === last[i])) return;
    [last, lastOn, lastBasic] = [all, on, basic];
    list.innerHTML = `<div class="br-row br-none${basic ? ' on' : ''}" data-brush="" title="Remove Brush Stroke"><svg class="br-prev" viewBox="0 0 120 25"><path d="${pathD(SAMPLE)}" fill="none" stroke="#000" stroke-width="1"/></svg><span class="br-name">[Basic]</span></div>`
      + all.map((b) => `<div class="br-row${b.id === on ? ' on' : ''}" data-brush="${esc(b.id)}" title="${esc(`${b.name} (${KIND_NAMES[b.kind]})`)}">${thumb(b)}<span class="br-name">${esc(b.name)}</span></div>`).join('');
  };
  lists.push(draw);
  draw();
}

export function render() { for (const fn of lists) fn(); }
export function unmountAll() { lists = []; }

export function panelMenu() {
  const b = currentBrush();
  const items = [
    ['New Brush…', () => newBrush()],
    ['Duplicate Brush', () => duplicateBrush()],
    ['Delete Brush', () => removeBrush()],
    null,
    ['Remove Brush Stroke', () => applyBrush(null)],
    null,
    ['Brush Options…', () => brushOptions()],
    null,
    ['Open Brush Library', null, [['Other Library…', () => openLibrary()]]],
  ];
  if (b?.kind === 'pattern') {
    items.push(['Use Selection as Tile', null, [
      ['Side Tile', () => setTile('side')], ['Outer Corner Tile', () => setTile('outer')], ['Inner Corner Tile', () => setTile('inner')],
      ['Start Tile', () => setTile('start')], ['End Tile', () => setTile('end')], null,
      ...TILES.filter((t) => t !== 'side' && b.tiles[t]).map((t) => [`Remove ${TILE_NAMES[t]}`, () => setTile(t, true)]),
    ]]);
  }
  return items;
}

const TILE_NAMES = { side: 'Side Tile', outer: 'Outer Corner Tile', inner: 'Inner Corner Tile', start: 'Start Tile', end: 'End Tile' };

// ---------- dialogs ----------

const yesNo = [['no', 'No'], ['yes', 'Yes']];
const COLORIZE = [['none', 'None'], ['tints', 'Tints']];

// The fields of Brush Options for brush b, and how their values come back.
function optionFields(b) {
  const f = [{ key: 'name', label: 'Name', value: b.name, text: true, max: 60 }];
  if (b.kind === 'calligraphic') {
    f.push({ key: 'angle', label: 'Angle (°)', value: b.angle, min: -180, max: 180 },
      { key: 'roundness', label: 'Roundness (%)', value: b.roundness, min: 0, max: 100 },
      { key: 'size', label: 'Size (pt)', value: b.size, min: 0, max: 1296 });
    return f;
  }
  if (b.kind === 'bristle') {
    f.push({ key: 'shape', label: 'Shape', value: b.shape, options: Object.entries(SHAPE_NAMES) },
      { key: 'size', label: 'Size (mm)', value: b.size, min: 1, max: 10 },
      { key: 'length', label: 'Bristle Length (%)', value: b.length, min: 25, max: 300 },
      { key: 'density', label: 'Bristle Density (%)', value: b.density, min: 1, max: 100 },
      { key: 'thickness', label: 'Bristle Thickness (%)', value: b.thickness, min: 1, max: 100 },
      { key: 'opacity', label: 'Paint Opacity (%)', value: b.opacity, min: 1, max: 100 },
      { key: 'stiffness', label: 'Stiffness (%)', value: b.stiffness, min: 1, max: 100 });
    return f;
  }
  if (b.kind === 'image') {
    f.push({ key: 'width', label: 'Width (%)', value: b.width, min: 1, max: 1000 },
      { key: 'fit', label: 'Brush Scale', value: b.fit, options: [['proportional', 'Scale Proportionately'], ['stretch', 'Stretch to Fit Stroke Length'], ['tile', 'Tile']] });
  } else if (b.kind === 'art') {
    f.push({ key: 'width', label: 'Width (%)', value: b.width, min: 1, max: 1000 },
      { key: 'stretch', label: 'Brush Scale', value: b.stretch, options: [['proportional', 'Scale Proportionately'], ['stretch', 'Stretch to Fit Stroke Length'], ['guides', 'Stretch Between Guides']] },
      { key: 'guide0', label: 'Start guide (pt)', value: b.guides?.[0] ?? 0, min: 0, max: b.art.w },
      { key: 'guide1', label: 'End guide, from the end (pt)', value: b.guides?.[1] ?? 0, min: 0, max: b.art.w });
  } else if (b.kind === 'scatter') {
    for (const [k, label, lo, hi] of [['size', 'Size (%)', 1, 1000], ['spacing', 'Spacing (%)', 1, 10000], ['scatter', 'Scatter (%)', -1000, 1000], ['rotation', 'Rotation (°)', -360, 360]]) {
      f.push({ key: `${k}0`, label: `${label} from`, value: b[k][0], min: lo, max: hi }, { key: `${k}1`, label: 'to', value: b[k][1], min: lo, max: hi });
    }
    f.push({ key: 'relative', label: 'Rotation relative to', value: b.relative, options: [['path', 'Path'], ['page', 'Page']] },
      { key: 'seed', label: 'Random seed', value: b.seed, min: 0, max: 2 ** 31, step: 1 });
  } else if (b.kind === 'pattern') {
    f.push({ key: 'scale', label: 'Scale (%)', value: b.scale, min: 1, max: 10000 },
      { key: 'fit', label: 'Fit', value: b.fit, options: [['stretch', 'Stretch to Fit'], ['space', 'Add Space to Fit']] });
  }
  if (b.kind !== 'scatter') {
    f.push({ key: 'flipAlong', label: 'Flip Along', value: b.flipAlong ? 'yes' : 'no', options: yesNo },
      { key: 'flipAcross', label: 'Flip Across', value: b.flipAcross ? 'yes' : 'no', options: yesNo });
  }
  if (b.kind !== 'image') f.push({ key: 'colorize', label: 'Colorization', value: b.colorize || 'none', options: COLORIZE });
  return f;
}

function withOptions(b, v) {
  const out = { ...b, ...v, name: String(v.name || '').trim() || b.name };
  for (const k of ['size', 'spacing', 'scatter', 'rotation']) if (`${k}0` in v) { out[k] = [v[`${k}0`], v[`${k}1`]]; delete out[`${k}0`]; delete out[`${k}1`]; }
  if ('guide0' in v) { out.guides = [v.guide0, v.guide1]; delete out.guide0; delete out.guide1; }
  if ('flipAlong' in v) out.flipAlong = v.flipAlong === 'yes';
  if ('flipAcross' in v) out.flipAcross = v.flipAcross === 'yes';
  delete out.button;
  return cleanBrush(out);
}

export async function brushOptions(id = selectionBrush() || current) {
  const b = brushById(id);
  if (!b) return;
  const v = await ask(`${KIND_NAMES[b.kind]} Options`, optionFields(b));
  if (!v) return;
  const next = withOptions(b, v);
  if (next) { current = next.id; saveBrush(next); }
}

// An image brush's picture: the selected picture, else one chosen as Place does.
async function pickPicture() {
  const sel = pictureFromSelection();
  if (sel) return sel;
  const r = await window.bridge?.openFile('place');
  if (!r) return null;
  const pic = await pictureFromFile(r.path, r.bytes).catch(() => null);
  if (!pic) flash('An image brush needs a PNG, JPEG, GIF or WebP picture.');
  return pic;
}

export async function newBrush() {
  const art = artFromSelection(), sel = pictureFromSelection();
  const v = await ask('New Brush', [
    { key: 'kind', label: 'Select a new brush type', value: sel ? 'image' : art ? 'art' : 'calligraphic', options: Object.entries(KIND_NAMES) },
  ]);
  if (!v) return;
  if (!['calligraphic', 'bristle', 'image'].includes(v.kind) && !art) { flash(`Select the artwork to make a ${KIND_NAMES[v.kind]} from.`); return; }
  const pic = v.kind === 'image' ? await pickPicture() : null;
  if (v.kind === 'image' && !pic) return;
  const count = brushList().filter((b) => b.kind === v.kind).length + 1;
  const base = { id: newBrushId(), name: `${KIND_NAMES[v.kind]} ${count}`, kind: v.kind, colorize: 'none' };
  const draft = cleanBrush(v.kind === 'calligraphic' ? { ...base, angle: 0, roundness: 100, size: 9 }
    : v.kind === 'bristle' ? { ...base, shape: 'round-point', size: 3, length: 150, density: 20, thickness: 50, opacity: 75, stiffness: 50, seed: 1 }
    : v.kind === 'image' ? { ...base, ...pic, width: 100, fit: 'stretch' }
    : v.kind === 'pattern' ? { ...base, tiles: { side: art } }
      : v.kind === 'scatter' ? { ...base, art, size: [100, 100], spacing: [100, 100], scatter: [0, 0], rotation: [0, 0], seed: 1 }
        : { ...base, art });
  if (!draft) return;
  const opts = await ask(`${KIND_NAMES[draft.kind]} Options`, optionFields(draft));
  if (!opts) return;
  const b = withOptions(draft, opts);
  if (b) { current = b.id; saveBrush(b); }
}

export function duplicateBrush() {
  const b = currentBrush();
  if (!b) return;
  const copy = cleanBrush({ ...structuredClone(b), id: newBrushId(), name: `${b.name} copy` });
  if (copy) { current = copy.id; saveBrush(copy); }
}

export async function removeBrush() {
  const b = currentBrush();
  if (!b) return;
  if (isDefault(b.id) && !(ed.doc.ext?.brushes || []).some((x) => x.id === b.id)) { flash(`${b.name} is one of the default brushes.`); return; }
  const used = ed.doc.layers.some((l) => l.objects.some((o) => o.ext?.brush?.id === b.id));
  const what = isDefault(b.id) ? `Put ${b.name} back as it was?` : `Delete the brush ${b.name}?`;
  if (!(await confirm(what, { detail: used ? 'Paths that use it keep it.' : '', ok: isDefault(b.id) ? 'Reset' : 'Delete' }))) return;
  deleteBrush(b.id);
}

function setTile(kind, remove = false) {
  const b = currentBrush();
  if (b?.kind !== 'pattern') return;
  const art = remove ? null : artFromSelection();
  if (!remove && !art) { flash('Select the artwork for the tile.'); return; }
  const tiles = { ...b.tiles };
  if (art) tiles[kind] = art; else delete tiles[kind];
  const next = cleanBrush({ ...b, tiles });
  if (next) saveBrush(next);
}
