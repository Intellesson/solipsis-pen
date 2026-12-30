// Illustrator's Object > Rasterize…: the selection becomes one picture at its
// painted bounds (plus Add Around Object), drawn as every export draws it
// (toSVG through raster.js, after exportReady), in the stacking place of the
// frontmost object selected. The originals go; one undo step.

import { ed, checkpoint, changed, selectedObjects, select, flash } from '/js/editor.js';
import { newPath, addAsset, eachObject } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { toSVG, exportReady } from '/js/markup.js';
import { working } from '/js/working.js';
import { svgImage, blobUrl } from '/js/raster.js';
import { assetSVG } from '/js/asset-export.js';
import { ask } from '/js/dialog.js';

let last = { res: '72', other: 150, bg: 'white', aa: 'art', around: 0 };

// The groups the picture stays in: those all the originals share, except
// groups wholly selected (they become the picture).
function groupsFor(objs, ids) {
  let common = objs[0].groups || [];
  for (const o of objs) {
    const g = o.groups || [];
    let i = 0;
    while (i < common.length && common[i] === g[i]) i++;
    common = common.slice(0, i);
  }
  const whole = (g) => [...eachObject(ed.doc)].every(([o]) => !o.groups?.includes(g) || ids.has(o.id));
  const cut = common.findIndex(whole);
  return cut < 0 ? common : common.slice(0, cut);
}

// The pixels of svg, w by h, with edges hard (no anti-aliasing) if asked,
// over white if asked, as a PNG data URL.
async function pixels(svg, w, h, { white, hard }) {
  const img = await svgImage(svg);
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d', { willReadFrequently: hard });
  c.drawImage(img, 0, 0, w, h);
  if (hard) {
    const data = c.getImageData(0, 0, w, h), px = data.data;
    for (let i = 3; i < px.length; i += 4) px[i] = px[i] >= 128 ? 255 : 0;
    c.putImageData(data, 0, 0);
  }
  if (white) {
    c.globalCompositeOperation = 'destination-over';
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);
  }
  return blobUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

async function rasterize() {
  const objs = selectedObjects();
  if (!objs.length) { flash('Select the artwork to rasterize.'); return; }
  const v = await ask('Rasterize', [
    { key: 'res', label: 'Resolution', value: last.res, options: [['72', 'Screen (72 ppi)'], ['150', 'Medium (150 ppi)'], ['300', 'High (300 ppi)'], ['other', 'Other']] },
    { key: 'other', label: 'Other ppi', value: last.other, min: 1, max: 2400 },
    { key: 'bg', label: 'Background', value: last.bg, options: [['white', 'White'], ['none', 'Transparent']] },
    { key: 'aa', label: 'Anti-aliasing', value: last.aa, options: [['none', 'None'], ['art', 'Art Optimized (Supersampling)']] },
    { key: 'around', label: 'Add Around Object (pt)', value: last.around, min: 0, max: 1000 },
  ]);
  if (!v) return;
  last = { res: v.res, other: v.other, bg: v.bg, aa: v.aa, around: v.around };
  const ppi = v.res === 'other' ? v.other : Number(v.res), k = ppi / 72;
  const shown = objs.filter((o) => o.visible);
  const got = shown.length && assetSVG(shown);
  if (!got) { flash('There is nothing to rasterize in the selection.'); return; }
  const pad = Math.max(0, v.around || 0);
  const box = { x: got.box.x - pad, y: got.box.y - pad, width: got.box.width + 2 * pad, height: got.box.height + 2 * pad };
  const w = Math.max(1, Math.round(box.width * k)), h = Math.max(1, Math.round(box.height * k));
  if (w * h > 2.6e8 || Math.max(w, h) > 16384) { flash(`${w} x ${h} px is too big. Choose a lower resolution.`); return; }
  const ids = new Set(objs.map((o) => o.id));
  const doc = { ...ed.doc, layers: ed.doc.layers.map((l) => ({ ...l, objects: l.objects.filter((o) => ids.has(o.id) && o.visible) })) };
  const url = await working('Rasterizing', 'the Selection', async () => {
    await exportReady(doc);
    const svg = toSVG(doc, { board: box, size: `width="${w}" height="${h}"`, alone: true });
    return pixels(svg, w, h, { white: v.bg === 'white', hard: v.aa === 'none' });
  }, { text: 'Drawing the artwork' });
  // The document may have changed while drawing.
  const now = selectedObjects();
  if (now.length !== objs.length || now.some((o, i) => o !== objs[i])) { flash('The selection changed; nothing was rasterized.'); return; }
  checkpoint();
  const pic = newPath(rectNodes(box.x, box.y, box.width, box.height), true, { fill: 'none', stroke: 'none' }, 'Image');
  pic.image = { ref: addAsset(url), m: [box.width, 0, 0, box.height, box.x, box.y] };
  const groups = groupsFor(objs, ids);
  if (groups.length) pic.groups = groups;
  // In the frontmost original's place.
  const top = objs[objs.length - 1];
  const layer = ed.doc.layers.find((l) => l.objects.includes(top));
  layer.objects.splice(layer.objects.indexOf(top) + 1, 0, pic);
  for (const l of ed.doc.layers) l.objects = l.objects.filter((o) => !ids.has(o.id));
  select([pic.id]);
  flash('');
  changed();
}

export function activate(api) {
  api.commands.add('object.rasterize', rasterize, { label: '&Rasterize…', menu: '&Object', after: 'object.expand-appearance', dialog: true });
}
