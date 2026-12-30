// The Asset Export panel, as in Illustrator. Pieces of artwork are
// collected as assets (one or several objects or groups each), shown as
// thumbnails, and exported at every scale and format in the Export Settings,
// into a folder the user picks. Assets live in doc.assetExport (doc.js):
// { assets: [{ id, name, ids }], scales: [{ scale, suffix, format }], folders }.

import { notify } from './dialog.js';
import { ed, changed, checkpoint, select, selectedUnits, flash } from './editor.js';
import { eachObject, groupLooks, uid, isEditable, EXPORT_FORMATS, SCALE } from './doc.js';
import { pathData } from './geometry.js';
import { toSVG } from './markup.js';
import { tracesReady } from './trace.js';
import * as loading from './loading.js';
import { working, writing } from './working.js';
import { widthOutline, hasProfile } from './width.js';
import { aligned, hasArrows, arrowheads } from './strokes.js';
import { svgImage } from './raster.js';
import { showPanel, onPanel } from './dock.js';

const { paper } = window;
const $ = (id) => document.getElementById(id);

export const FORMAT_NAMES = {
  png: 'PNG', png8: 'PNG 8', jpg100: 'JPG 100', jpg80: 'JPG 80', jpg50: 'JPG 50', jpg20: 'JPG 20', svg: 'SVG', pdf: 'PDF',
};
const SCALE_CHOICES = ['0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x', '72ppi', '150ppi', '300ppi', '512w', '1024w', '512h', '1024h'];
const IOS = [['1x', ''], ['2x', '@2x'], ['3x', '@3x']].map(([scale, suffix]) => ({ scale, suffix, format: 'png' }));
const ANDROID = [['0.75x', 'ldpi'], ['1x', 'mdpi'], ['1.5x', 'hdpi'], ['2x', 'xhdpi'], ['3x', 'xxhdpi'], ['4x', 'xxxhdpi']]
  .map(([scale, suffix]) => ({ scale, suffix, format: 'png' }));
// Names the app gives new objects, which don't make good asset names.
const GENERIC = new Set(['Path', 'Rectangle', 'Rounded Rectangle', 'Ellipse', 'Polygon', 'Star', 'Line', 'Arc', 'Spiral', 'Compound Path', 'Group', 'Image', 'Clipping Path']);

const picked = new Set();   // assets selected in the panel (view state)

const settings = () => ed.doc.assetExport || { assets: [], scales: [{ scale: '1x', suffix: '', format: 'png' }], folders: true };

// The document's asset settings, made if need be. Call checkpoint() first.
function own() {
  if (!ed.doc.assetExport) ed.doc.assetExport = structuredClone(settings());
  return ed.doc.assetExport;
}

// The objects of each asset still in the document, in stacking order.
function membersOf() {
  const out = new Map(settings().assets.map((a) => [a, []]));
  const where = new Map();   // object id -> the assets it is in
  for (const a of settings().assets) for (const id of a.ids) where.set(id, [...(where.get(id) || []), a]);
  for (const [o] of eachObject(ed.doc)) for (const a of where.get(o.id) || []) out.get(a).push(o);
  return out;
}
const liveAssets = () => [...membersOf()].filter(([, objs]) => objs.length);

// ---------- collecting ----------

// The selected pieces of artwork: each whole group, with its clip and mask,
// and each loose object.
function selectedPieces() {
  const { groups, objs } = selectedUnits();
  const pieces = groups.map((g) => ({ group: g, objs: [] }));
  const byGroup = new Map(pieces.map((p) => [p.group, p]));
  for (const [o] of eachObject(ed.doc)) {
    const g = o.groups?.find((id) => byGroup.has(id));
    if (g) byGroup.get(g).objs.push(o);
  }
  return [...pieces, ...objs.map((o) => ({ group: null, objs: [o] }))].filter((p) => p.objs.length);
}

function nameFor(piece, n) {
  const look = piece.group && groupLooks.get(piece.group)?.name;
  if (look) return look;
  const only = piece.objs.length === 1 && piece.objs[0];
  if (only && only.name && !GENERIC.has(only.name) && !only.text) return only.name;
  return `Asset ${n}`;
}

// Adds the selection as one asset, or (multiple) as one asset per piece.
export function collectAssets(multiple) {
  const pieces = selectedPieces();
  if (!pieces.length) {
    flash('Select the artwork to add as an asset.');
    return;
  }
  checkpoint();
  const exp = own();
  let n = exp.assets.length;
  const made = (multiple ? pieces.map((p) => [p]) : [pieces]).map((list) => ({
    id: uid(),
    name: nameFor(list.length === 1 ? list[0] : { objs: [] }, ++n),
    ids: list.flatMap((p) => p.objs.map((o) => o.id)),
  }));
  exp.assets.push(...made);
  picked.clear();
  for (const a of made) picked.add(a.id);
  showPanel('assets');
  changed();
}

function removeAssets() {
  if (!picked.size || !ed.doc.assetExport) return;
  checkpoint();
  own().assets = own().assets.filter((a) => !picked.has(a.id));
  picked.clear();
  changed();
}

// ---------- size and pixels ----------

// The area obj paints, with its stroke, as a paper Rectangle.
function paintedBox(o) {
  const subs = { insert: false };
  if (hasProfile(o)) return new paper.CompoundPath({ pathData: widthOutline(o), ...subs }).bounds.unite(new paper.CompoundPath({ pathData: pathData(o), ...subs }).bounds);
  const item = new paper.CompoundPath({ pathData: pathData(o), ...subs });
  let box = item.bounds;
  if (o.stroke !== 'none' && o.strokeWidth > 0 && !(aligned(o) && o.strokeAlign === 'inside')) {
    item.strokeColor = 'black';
    item.strokeWidth = aligned(o) ? o.strokeWidth * 2 : o.strokeWidth;
    item.strokeJoin = o.join || 'miter';
    item.strokeCap = o.cap || 'butt';
    item.miterLimit = o.miter || 10;
    box = item.strokeBounds;
  }
  if (hasArrows(o)) for (const d of arrowheads(o, '').arrows) box = box.unite(new paper.Path({ pathData: d, ...subs }).bounds);
  return box;
}

// The pixel box of an asset's artwork, at 1x: its painted area, cut down to
// any clipping paths in it, out to whole pixels.
function assetBox(objs) {
  const clips = new Map();
  for (const o of objs) if (o.clip && o.groups) clips.set(o.groups[o.groups.length - 1], new paper.CompoundPath({ pathData: pathData(o), insert: false }).bounds);
  let box = null;
  for (const o of objs) {
    if (o.clip || o.mask || !o.visible || !o.nodes.length) continue;
    let b = paintedBox(o);
    for (const g of o.groups || []) if (clips.has(g)) b = b.intersect(clips.get(g));
    if (b.width <= 0 && b.height <= 0) continue;
    box = box ? box.unite(b) : b;
  }
  if (!box) return null;
  const x = Math.floor(box.x + 1e-6), y = Math.floor(box.y + 1e-6);
  return { x, y, width: Math.max(1, Math.ceil(box.right - 1e-6) - x), height: Math.max(1, Math.ceil(box.bottom - 1e-6) - y) };
}

// An SVG of just objs, cropped to their box.
export function assetSVG(objs) {
  const box = assetBox(objs);
  if (!box) return null;
  const ids = new Set(objs.map((o) => o.id));
  const doc = { ...ed.doc, layers: ed.doc.layers.map((l) => ({ ...l, objects: l.objects.filter((o) => ids.has(o.id)) })) };
  return { box, svg: toSVG(doc, { board: box, size: `width="${box.width}" height="${box.height}"`, alone: true }) };
}

// The pixel size for a scale such as '2x', '512w', '300ppi', or null.
export function pixelSize(scale, w, h) {
  const m = SCALE.exec(scale);
  if (!m) return null;
  const v = Number(m[1]), unit = m[2].toLowerCase();
  const f = unit === 'x' ? v : unit === 'w' ? v / w : unit === 'h' ? v / h : v / 72;
  if (!(f > 0)) return null;
  return { w: Math.max(1, Math.round(w * f)), h: Math.max(1, Math.round(h * f)) };
}

async function pixels(svg, w, h, white) {
  const img = await svgImage(svg);
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
  if (white) {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);
  }
  c.drawImage(img, 0, 0, w, h);
  return canvas;
}

const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());

// The file for one asset at one setting: { ext, data }.
async function render({ box, svg }, row) {
  if (row.format === 'svg') return { ext: 'svg', data: svg };
  if (row.format === 'pdf') return { ext: 'pdf', data: await window.bridge.renderPdf([{ svg, width: box.width, height: box.height }]) };
  const size = pixelSize(row.scale, box.width, box.height) || { w: box.width, h: box.height };
  if (size.w * size.h > 16384 * 16384) throw new Error(`${row.scale} makes a picture too big to export.`);
  if (row.format.startsWith('jpg')) {
    const canvas = await pixels(svg, size.w, size.h, true);
    return { ext: 'jpg', data: await bytes(await canvas.convertToBlob({ type: 'image/jpeg', quality: Number(row.format.slice(3)) / 100 })) };
  }
  const canvas = await pixels(svg, size.w, size.h, false);
  if (row.format === 'png8') return { ext: 'png', data: await png8(canvas.getContext('2d').getImageData(0, 0, size.w, size.h)) };
  return { ext: 'png', data: await bytes(await canvas.convertToBlob({ type: 'image/png' })) };
}

// ---------- PNG 8 ----------

// Up to 256 colours (with their transparency) for the pixels: all of them if
// there are few enough, else by median cut.
function palette(data) {
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const k = data[i + 3] ? (data[i] << 24 | data[i + 1] << 16 | data[i + 2] << 8 | data[i + 3]) >>> 0 : 0;
    counts.set(k, (counts.get(k) || 0) + 1);
    if (counts.size > 65536) break;
  }
  const colours = [...counts].map(([k, n]) => [k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255, n]);
  if (colours.length <= 256) return colours.map((c) => c.slice(0, 4));
  const boxes = [colours];
  while (boxes.length < 256) {
    let best = -1, bestRange = 0, axis = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let a = 0; a < 4; a++) {
        let lo = 255, hi = 0;
        for (const c of b) { if (c[a] < lo) lo = c[a]; if (c[a] > hi) hi = c[a]; }
        if (hi - lo > bestRange) { bestRange = hi - lo; best = i; axis = a; }
      }
    });
    if (best < 0) break;
    const b = boxes[best].sort((p, q) => p[axis] - q[axis]);
    const half = b.reduce((s, c) => s + c[4], 0) / 2;
    let at = 0, run = 0;
    while (at < b.length - 1 && run + b[at][4] <= half) run += b[at++][4];
    at = Math.max(1, at);
    boxes.splice(best, 1, b.slice(0, at), b.slice(at));
  }
  return boxes.map((b) => {
    const n = b.reduce((s, c) => s + c[4], 0);
    return [0, 1, 2, 3].map((a) => Math.round(b.reduce((s, c) => s + c[a] * c[4], 0) / n));
  });
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function chunk(type, body) {
  const out = new Uint8Array(12 + body.length), v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + body.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  v.setUint32(8 + body.length, (c ^ 0xffffffff) >>> 0);
  return out;
}

// image (ImageData) as an 8-bit palette PNG.
async function png8({ data, width, height }) {
  const pal = palette(data);
  const cache = new Map(), rows = new Uint8Array((width + 1) * height);
  for (let y = 0, i = 0; y < height; y++) {
    rows[y * (width + 1)] = 0;
    for (let x = 0; x < width; x++, i += 4) {
      const k = data[i + 3] ? (data[i] << 24 | data[i + 1] << 16 | data[i + 2] << 8 | data[i + 3]) >>> 0 : 0;
      let best = cache.get(k);
      if (best === undefined) {
        let bestD = Infinity;
        const r = k >>> 24, g = (k >>> 16) & 255, b = (k >>> 8) & 255, a = k & 255;
        pal.forEach((p, j) => {
          const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2 + 2 * (p[3] - a) ** 2;
          if (d < bestD) { bestD = d; best = j; }
        });
        cache.set(k, best);
      }
      rows[y * (width + 1) + 1 + x] = best;
    }
  }
  const head = new Uint8Array(13), hv = new DataView(head.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  head.set([8, 3, 0, 0, 0], 8);
  const plte = new Uint8Array(pal.flatMap((p) => p.slice(0, 3)));
  const trns = new Uint8Array(pal.map((p) => p[3]));
  const idat = await bytes(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).blob());
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('PLTE', plte),
    ...(trns.some((a) => a < 255) ? [chunk('tRNS', trns)] : []), chunk('IDAT', idat), chunk('IEND', new Uint8Array())];
  return bytes(new Blob(parts));
}

// ---------- export ----------

const fileName = (s) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').trim() || 'Asset';
const folderOf = (row) => (row.format === 'svg' || row.format === 'pdf' ? row.format.toUpperCase() : row.scale.replace(/\s+/g, ''));

// The files for the given assets ([asset, objects]), as exportToFolder takes them.
// step(i, n), if given, is awaited before each asset.
export async function assetFiles(list, step) {
  await tracesReady();
  const exp = settings(), files = [], names = new Set();
  for (const [i, [asset, objs]] of list.entries()) {
    await step?.(i, list.length);
    const art = assetSVG(objs);
    if (!art) continue;
    for (const row of exp.scales) {
      const { ext, data } = await render(art, row);
      const base = `${exp.folders ? `${fileName(folderOf(row))}/` : ''}${fileName(asset.name + row.suffix)}`;
      let name = `${base}.${ext}`;
      for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base}-${i}.${ext}`;
      names.add(name.toLowerCase());
      files.push({ name, data });
    }
  }
  return files;
}

// Exports the assets selected in the panel, or all of them.
export async function exportAssets() {
  const live = liveAssets(), chosen = live.filter(([a]) => picked.has(a.id));
  const list = chosen.length ? chosen : live;
  if (!list.length) {
    flash('Add artwork to the Asset Export panel first (Object > Collect For Export).');
    return;
  }
  try {
    const files = await working('Exporting', 'Assets', () => assetFiles(list, (i, n) => loading.measure(`Asset ${i + 1} of ${n}`, 0, 1, i, n)), { cancel: true });
    const dir = await writing('Exporting', () => window.bridge.exportToFolder(files));
    flash(dir ? `Exported ${files.length} file${files.length === 1 ? '' : 's'}.` : '');
  } catch (err) {
    flash('');
    if (err instanceof loading.Cancelled) return;
    notify(`Could not export:\n${err.message}`);
  }
}

// ---------- the panel ----------

onPanel((name, on) => { if (name === 'assets' && on) renderAssets(); });

function setSettings(patch) {
  checkpoint();
  Object.assign(own(), patch);
  changed();
}

function setRow(i, patch) {
  checkpoint();
  const rows = own().scales;
  rows[i] = { ...rows[i], ...patch };
  changed();
}

export function bindAssets() {
  $('asset-add').addEventListener('click', () => collectAssets(false));
  $('asset-add-many').addEventListener('click', () => collectAssets(true));
  $('asset-remove').addEventListener('click', removeAssets);
  $('asset-export-btn').addEventListener('click', exportAssets);
  $('asset-ios').addEventListener('click', () => setSettings({ scales: structuredClone(IOS) }));
  $('asset-android').addEventListener('click', () => setSettings({ scales: structuredClone(ANDROID) }));
  $('asset-add-scale').addEventListener('click', () => {
    const rows = settings().scales, last = rows[rows.length - 1];
    const used = new Set(rows.map((r) => r.scale));
    const scale = ['1x', '2x', '3x', '4x', '0.5x', '0.75x', '1.5x'].find((s) => !used.has(s)) || '1x';
    setSettings({ scales: [...structuredClone(rows), { scale, suffix: scale === '1x' ? '' : `@${scale}`, format: last?.format || 'png' }] });
  });
  $('asset-folders').addEventListener('change', (e) => setSettings({ folders: e.target.checked }));
  $('asset-toggle').addEventListener('click', () => {
    const open = $('asset-settings').hidden;
    $('asset-settings').hidden = !open;
    $('asset-toggle').classList.toggle('open', open);
  });
  $('asset-scale-list').replaceChildren(...SCALE_CHOICES.map((s) => new Option(s)));

  const rows = $('asset-scales');
  rows.addEventListener('change', (e) => {
    const row = e.target.closest('[data-row]');
    if (!row) return;
    const i = Number(row.dataset.row), el = e.target;
    if (el.name === 'scale') {
      if (SCALE.test(el.value)) setRow(i, { scale: el.value.trim().replace(/\s+/g, '') });
      else { el.value = settings().scales[i].scale; flash('Type a scale such as 2x, 512w, 512h or 300ppi.'); }
    } else if (el.name === 'suffix') setRow(i, { suffix: el.value });
    else if (el.name === 'format' && EXPORT_FORMATS.includes(el.value)) setRow(i, { format: el.value });
  });
  rows.addEventListener('click', (e) => {
    const del = e.target.closest('[data-remove]');
    if (!del) return;
    const rows2 = structuredClone(settings().scales);
    if (rows2.length < 2) return;
    rows2.splice(Number(del.dataset.remove), 1);
    setSettings({ scales: rows2 });
  });
  rows.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur?.(); });

  const grid = $('asset-grid');
  grid.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-asset]');
    if (e.target.closest('input')) return;
    if (!tile) {
      picked.clear();
      renderAssets();
      return;
    }
    const id = tile.dataset.asset;
    if (e.ctrlKey || e.metaKey) picked.has(id) ? picked.delete(id) : picked.add(id);
    else if (e.shiftKey && picked.size) {
      const order = liveAssets().map(([a]) => a.id), last = [...picked].pop();
      const [a, b] = [order.indexOf(last), order.indexOf(id)].sort((p, q) => p - q);
      for (const x of order.slice(a, b + 1)) picked.add(x);
    } else {
      picked.clear();
      picked.add(id);
    }
    // Picking assets selects their artwork too.
    const ids = new Set(settings().assets.filter((a) => picked.has(a.id)).flatMap((a) => a.ids));
    const pick = [];
    for (const [o, layer] of eachObject(ed.doc)) if (ids.has(o.id) && isEditable(o, layer)) pick.push(o.id);
    select(pick);
  });
  grid.addEventListener('dblclick', (e) => {
    const label = e.target.closest('.asset-name');
    if (label) rename(label.closest('[data-asset]').dataset.asset, label);
  });
}

function rename(id, label) {
  const asset = settings().assets.find((a) => a.id === id);
  if (!asset) return;
  const input = document.createElement('input');
  input.value = asset.name;
  input.className = 'asset-rename';
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    input.replaceWith(label);
    if (keep && name && name !== asset.name) {
      checkpoint();
      own().assets.find((a) => a.id === id).name = name.slice(0, 200);
      changed();
    } else renderAssets(true);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
}

// Thumbnails are redrawn a moment after the artwork stops changing.
const thumbs = new Map();   // asset id -> { svg, url }
let thumbTimer = 0, lastTiles = '';

export function renderAssets(now = false) {
  const panel = $('asset-export');
  if (!panel || panel.hidden) return;
  const exp = settings();
  $('asset-folders').checked = exp.folders;
  const rows = $('asset-scales');
  if (!rows.contains(document.activeElement)) {
    rows.replaceChildren(...exp.scales.map((r, i) => {
      const row = document.createElement('div');
      row.className = 'asset-row';
      row.dataset.row = i;
      const vector = r.format === 'svg' || r.format === 'pdf';
      row.innerHTML = `<input name="scale" list="asset-scale-list" spellcheck="false" aria-label="Scale"${vector ? ' disabled' : ''}>`
        + '<input name="suffix" spellcheck="false" placeholder="None" aria-label="Suffix">'
        + `<select name="format" aria-label="Format">${EXPORT_FORMATS.map((f) => `<option value="${f}">${FORMAT_NAMES[f]}</option>`).join('')}</select>`
        + `<button class="ic" data-remove="${i}" title="Remove scale"${exp.scales.length < 2 ? ' disabled' : ''}><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>`;
      row.querySelector('[name=scale]').value = vector ? '' : r.scale;
      row.querySelector('[name=suffix]').value = r.suffix;
      row.querySelector('[name=format]').value = r.format;
      return row;
    }));
  }

  const grid = $('asset-grid');
  if (grid.querySelector('.asset-rename')) return;
  const live = liveAssets();
  for (const id of [...picked]) if (!live.some(([a]) => a.id === id)) picked.delete(id);
  $('asset-remove').disabled = !picked.size;
  const sig = JSON.stringify([live.map(([a]) => [a.id, a.name]), [...picked]]);
  if (sig === lastTiles && !now) {
    scheduleThumbs(live, false);
    return;
  }
  lastTiles = sig;
  if (!live.length) {
    grid.innerHTML = '<p class="asset-empty">Select artwork and click + to collect it for export.</p>';
    return;
  }
  const tiles = live.map(([a]) => {
    const tile = document.createElement('div');
    tile.className = `asset-tile${picked.has(a.id) ? ' picked' : ''}`;
    tile.dataset.asset = a.id;
    tile.title = a.name;
    const img = document.createElement('img');
    img.alt = '';
    if (thumbs.get(a.id)?.url) img.src = thumbs.get(a.id).url;
    const name = document.createElement('span');
    name.className = 'asset-name';
    name.textContent = a.name;
    tile.append(img, name);
    return tile;
  });
  grid.replaceChildren(...tiles);
  scheduleThumbs(live, now);
}

function scheduleThumbs(live, now) {
  const grid = $('asset-grid');
  clearTimeout(thumbTimer);
  const draw = () => {
    for (const [a, objs] of live) {
      const art = assetSVG(objs);
      const svg = art ? art.svg.replace(/<svg ([^>]*?)width="[^"]*" height="[^"]*"/, '<svg $1') : '';
      if (thumbs.get(a.id)?.svg !== svg) thumbs.set(a.id, { svg, url: svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : '' });
      const img = grid.querySelector(`[data-asset="${a.id}"] img`);
      if (img && img.getAttribute('src') !== thumbs.get(a.id).url) img.src = thumbs.get(a.id).url;
    }
  };
  if (now || live.some(([a]) => !thumbs.has(a.id))) draw();
  else thumbTimer = setTimeout(draw, 300);
}
