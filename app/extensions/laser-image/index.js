// Picture: a cut mode for placed pictures. Each is drawn as it lies on the
// sheet, one pixel to a dot, made into dots or shades, and burned row by row.

import { addMode, PT } from '/ext/lasercutting/index.js';
import { breathe } from '/js/loading.js';
import { assets } from '/js/doc.js';
import { bounds, pathData } from '/js/geometry.js';

const MOST = 60e6;   // dots
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
// How far the error of a dot goes: [dx, dy, share].
const SPREAD = {
  floyd: [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]],
  jarvis: [[1, 0, 7 / 48], [2, 0, 5 / 48], [-2, 1, 3 / 48], [-1, 1, 5 / 48], [0, 1, 7 / 48], [1, 1, 5 / 48], [2, 1, 3 / 48], [-2, 2, 1 / 48], [-1, 2, 3 / 48], [0, 2, 5 / 48], [1, 2, 3 / 48], [2, 2, 1 / 48]],
};

async function burn(shape, cut, job) {
  const o = shape.obj, url = assets.get(o.image.ref), b = bounds(o), step = cut.interval;
  if (!url || !b?.w || !b.h) return [];
  const w = Math.ceil(b.w / PT / step), h = Math.ceil(b.h / PT / step);
  if (w * h > MOST) { job.warn('A picture has too many dots: use a wider interval.'); return []; }
  const img = new Image();
  img.src = url;
  await img.decode();
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }), k = 1 / (PT * step);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
  for (const c of [o, ...shape.clips]) ctx.clip(new Path2D(pathData(c)), c.rule === 'evenodd' ? 'evenodd' : 'nonzero');
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = o.opacity ?? 1;
  ctx.transform(...o.image.m);
  ctx.drawImage(img, 0, 0, 1, 1);

  // 0 is untouched, 1 is burned black.
  const data = ctx.getImageData(0, 0, w, h).data, dark = new Float32Array(w * h), gain = (cut.contrast + 100) / 100;
  for (let i = 0; i < dark.length; i++) {
    const p = i * 4;
    let v = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
    // Bare sheet round a picture stays bare, negative or not.
    if (v > 0.998 && !cut.negative) continue;
    v = Math.min(1, Math.max(0, (v - 0.5) * gain + 0.5 + cut.brightness / 100)) ** (1 / cut.gamma);
    dark[i] = cut.negative ? v : 1 - v;
  }
  if (cut.negative) maskOutside(dark, w, h, o, shape.clips, b, k);
  await breathe();

  const spread = SPREAD[cut.dither];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, v = dark[i];
      if (cut.dither === 'grey') { dark[i] = Math.round(Math.min(1, v) * 64) / 64; continue; }
      const on = v > (cut.dither === 'ordered' ? (BAYER[(y % 8) * 8 + (x % 8)] + 0.5) / 64 : 0.5) ? 1 : 0;
      dark[i] = on;
      if (spread) for (const [dx, dy, part] of spread) { const nx = x + dx, ny = y + dy; if (nx >= 0 && nx < w && ny < h) dark[ny * w + nx] += (v - on) * part; }
    }
    if (y % 200 === 0) await breathe();
  }

  const x0 = (b.x - shape.board.x) / PT, y0 = (b.y - shape.board.y) / PT, over = cut.overscan || 0, out = [];
  let back = false;
  for (let y = 0; y < h; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (dark[y * w + x] > 0) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    // Runs of one power: [where it ends, power].
    const runs = [], floor = cut.dither === 'grey' ? cut.least / 100 : 0;
    for (let x = first; x <= last; x++) {
      const v = dark[y * w + x], s = v > 0 ? floor + v * (1 - floor) : 0;
      if (runs.length && runs.at(-1)[1] === s) runs.at(-1)[0] = x + 1; else runs.push([x + 1, s]);
    }
    const flat = [[first, 0], ...runs].map(([x, s]) => [x0 + x * step, s]);
    if (over) { flat.unshift([flat[0][0] - over, 0]); flat.push([flat.at(-1)[0] + over, 0]); }
    const line = back ? flat.map(([x], i) => [x, i === flat.length - 1 ? 0 : flat[i + 1][1]]).reverse() : flat;
    out.push({ pts: line.map(([x, s]) => ({ x, y: y0 + (y + 0.5) * step, s })), raster: true });
    if (cut.bothWays) back = !back;
  }
  return out;
}

// Negative turns the bare sheet black too, so what is outside the picture goes.
function maskOutside(dark, w, h, o, clips, b, k) {
  const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  c.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
  for (const p of clips) c.clip(new Path2D(pathData(p)), p.rule === 'evenodd' ? 'evenodd' : 'nonzero');
  c.fill(new Path2D(pathData(o)));
  const d = c.getImageData(0, 0, w, h).data;
  for (let i = 0; i < dark.length; i++) if (d[i * 4 + 3] < 128) dark[i] = 0;
}

export function activate(api) {
  addMode(api, {
    id: 'image', name: 'Picture', pictures: true, paints: 'fill', purposes: ['engrave'],
    fields: [
      { key: 'interval', label: 'Interval', unit: 'mm', value: 0.1, min: 0.02, max: 10, step: 0.01 },
      { key: 'overscan', label: 'Overscan', unit: 'mm', value: 2.5, min: 0, max: 100, title: 'How far the head runs past each line, laser off' },
      { key: 'dither', label: 'Shading', value: 'floyd', options: [['floyd', 'Floyd-Steinberg'], ['jarvis', 'Jarvis'], ['ordered', 'Ordered'], ['threshold', 'Threshold'], ['grey', 'Greyscale']] },
      { key: 'least', label: 'Least Power', unit: '%', value: 0, min: 0, max: 100, title: 'Greyscale only: the share of the power the lightest shade gets' },
      { key: 'brightness', label: 'Brightness', value: 0, min: -100, max: 100, step: 1 },
      { key: 'contrast', label: 'Contrast', value: 0, min: -100, max: 100, step: 1 },
      { key: 'gamma', label: 'Gamma', value: 1, min: 0.1, max: 5, step: 0.05 },
      { key: 'negative', label: 'Negative', value: false, check: true },
      { key: 'bothWays', label: 'Both Ways', value: true, check: true },
    ],
    async make(op, job) {
      const out = [];
      for (const s of op.shapes) {
        if (s.use !== 'picture') { job.warn(`${op.name} has shapes, which Picture can't engrave: use Fill for them.`); continue; }
        try { out.push(...await burn(s, op.cut, job)); } catch (err) { console.error('Picture:', err); job.warn('A picture could not be read, and was left out.'); }
      }
      return out;
    },
  });
}
