// Token Maker: a round framed copy of the selected artwork, an ordinary group
// (a ground, the artwork clipped to a circle, the frame), a whole number of
// squares across (72 pt each). Export Token writes it alone, at a size in pixels.

import { ed, changed, checkpoint, select, selectedObjects, insertObjects, drawingLayer, flash } from '/js/editor.js';
import { newPath, uid, groupLooks, cloneObjects, DEFAULT_STYLE } from '/js/doc.js';
import { ellipseNodes, setSubpaths, transformNow, bounds } from '/js/geometry.js';
import { assetSVG } from '/js/asset-export.js';
import { exportReady } from '/js/markup.js';
import { pngOf } from '/js/raster.js';
import { ask, notify } from '/js/dialog.js';
import { exporting } from '/js/formats.js';
import { writing } from '/js/working.js';

const NAME = 'Token';
const FRAMES = [['ring', 'Plain'], ['double', 'Double'], ['studs', 'Studded'], ['dark', 'Dark-Edged'], ['none', 'None']];
let last = { size: 1, frame: 'double', color: '#c9983a', width: 9, back: '#3b4450', zoom: 100, x: 0, y: 0 };

const shade = (hex, by) => `#${[1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16), t = by < 0 ? 0 : 255; return Math.round(v + (t - v) * Math.abs(by)).toString(16).padStart(2, '0'); }).join('')}`;
const disc = (x, y, r, fill, name) => newPath(ellipseNodes(x, y, r, r), true, { ...DEFAULT_STYLE, fill, stroke: 'none' }, name);
function ring(x, y, r, w, fill, name = 'Frame') {
  const o = disc(x, y, r, fill, name);
  setSubpaths(o, [{ nodes: ellipseNodes(x, y, r, r), closed: true }, { nodes: ellipseNodes(x, y, r - w, r - w), closed: true }]);
  o.rule = 'evenodd';
  return o;
}
// Each thing selected: a group, or an object in none.
function pieces() {
  const out = new Map();
  for (const o of selectedObjects()) { const k = o.groups?.[0] || o.id; out.set(k, [...(out.get(k) || []), o]); }
  return [...out.values()];
}
function boxOf(objs) {
  const clip = objs.find((o) => o.clip), list = (clip ? [clip] : objs).map(bounds).filter(Boolean);
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) - x, h: Math.max(...list.map((b) => b.y + b.h)) - y };
}

// A token of objs, its top left at left, top.
export function tokenOf(objs, left, top, v) {
  const D = v.size * 72, R = D / 2, x = left + R, y = top + R, w = v.frame === 'none' ? 0 : (v.width / 100) * D, b = boxOf(objs);
  const inner = R - w * 0.5, s = ((2 * inner) / Math.min(b.w || 1, b.h || 1)) * (v.zoom / 100);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, X = x + (v.x / 100) * R, Y = y + (v.y / 100) * R;
  const T = uid(), C = uid(), art = cloneObjects(objs);
  groupLooks.set(T, { name: NAME });
  groupLooks.set(C, { name: 'Artwork' });
  for (const o of art) { transformNow(o, (u, k) => [X + (u - cx) * s, Y + (k - cy) * s]); if (o.strokeWidth) o.strokeWidth *= s; o.groups = [T, C, ...(o.groups || [])]; }
  const cut = Object.assign(disc(x, y, inner, 'none', 'Clipping Path'), { clip: true, groups: [T, C] });
  const frame = [];
  if (v.frame !== 'none') {
    const dark = shade(v.color, -0.45), light = shade(v.color, 0.35);
    if (v.frame === 'dark') frame.push(ring(x, y, R, w, '#17130f'), ring(x, y, R - w * 0.3, w * 0.4, v.color));
    else {
      frame.push(ring(x, y, R, w, dark), ring(x, y, R - w * 0.12, w * 0.76, v.color));
      if (v.frame === 'double') frame.push(ring(x, y, R - w * 0.38, w * 0.24, dark), ring(x, y, R - w * 0.12, w * 0.1, light));
      if (v.frame === 'studs') for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2, r = R - w / 2; frame.push(disc(x + Math.cos(a) * r, y + Math.sin(a) * r, w * 0.27, dark, 'Stud'), disc(x + Math.cos(a) * r - w * 0.05, y + Math.sin(a) * r - w * 0.05, w * 0.18, light, 'Stud')); }
    }
  }
  const ground = disc(x, y, inner, v.back, 'Ground');
  for (const o of [ground, ...frame]) o.groups = [T];
  return [ground, ...art, cut, ...frame];
}

async function make() {
  const list = pieces();
  if (!list.length) { flash('Select a picture or artwork first.'); return; }
  const doc = ed.doc, layer = drawingLayer();
  if (!layer) return;
  const all = list.map(boxOf), right = Math.round(Math.max(...all.map((b) => b.x + b.w)) + 24), top = Math.round(Math.min(...all.map((b) => b.y)));
  let made = [];
  const away = () => { const ids = new Set(made.map((o) => o.id)); for (const l of doc.layers) l.objects = l.objects.filter((o) => !ids.has(o.id)); made = []; };
  const show = (v) => { away(); let y = top; for (const objs of list) { const t = tokenOf(objs, right, y, v); insertObjects(layer, t); made.push(...t); y += v.size * 72 + 18; } changed(); };
  show(last);
  const v = await ask('Make Token', [
    { key: 'size', label: 'Squares Across', value: last.size, min: 0.5, max: 10, step: 0.5 },
    { key: 'frame', label: 'Frame', value: last.frame, options: FRAMES }, { key: 'color', label: 'Frame Color', value: last.color, color: true },
    { key: 'width', label: 'Frame Width', value: last.width, range: true, min: 2, max: 25 }, { key: 'back', label: 'Background', value: last.back, color: true },
    { key: 'zoom', label: 'Zoom', value: last.zoom, range: true, min: 30, max: 400 }, { key: 'x', label: 'Move Across', value: last.x, range: true, min: -150, max: 150 }, { key: 'y', label: 'Move Down', value: last.y, range: true, min: -150, max: 150 },
  ], ['OK'], '', show);
  away();
  if (!v || ed.doc !== doc) { changed(); return; }
  const { button, ...keep } = v;
  last = { ...keep, zoom: keep.zoom, x: 0, y: 0 };
  checkpoint();
  show(keep);
  select(made.map((o) => o.id));
  changed();
}

async function exportToken() {
  const list = pieces();
  if (!list.length) { flash('Select a token first.'); return; }
  const v = await ask('Export Token', [{ key: 'px', label: 'Pixels Across', value: 280, min: 16, max: 4096, step: 1 }], ['Export']);
  if (!v) return;
  try {
    const files = [];
    await exporting('png', async () => {
      await exportReady(ed.doc);
      for (const [i, objs] of list.entries()) {
        const { box, svg } = assetSVG(objs), k = v.px / Math.max(box.width, box.height), w = Math.max(1, Math.round(box.width * k)), h = Math.max(1, Math.round(box.height * k));
        files.push({ suffix: `-${i + 1}`, data: await pngOf(svg.replace(/<svg ([^>]*?)width="[^"]*" height="[^"]*"/, `<svg $1width="${w}" height="${h}"`), w, h, false) });
      }
    });
    await writing('Exporting', () => window.bridge.saveAs({ kind: 'png', defaultPath: 'token.png', ...(files.length > 1 ? { files } : { data: files[0].data }) }));
  } catch (err) { notify(`Could not export:\n${err.message}`); }
}

export function activate(api) {
  const some = () => ed.selection.size > 0;
  api.commands.add('token.make', make, { label: '&Make Token…', menu: 'E&xtensions/&Token Maker', dialog: true, enabled: some });
  api.commands.add('token.export', exportToken, { label: '&Export Token…', menu: 'E&xtensions/&Token Maker', dialog: true, enabled: some });
}
