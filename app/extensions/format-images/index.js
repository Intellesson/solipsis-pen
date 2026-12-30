// Pictures: a PNG, JPEG, GIF or WebP opens or is placed as a picture object
// its own size.

import { newPath, addAsset } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { blobUrl } from '/js/raster.js';
import { baseName } from '/js/formats.js';

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

async function readPicture(bytes, { name }) {
  const url = await blobUrl(new Blob([bytes], { type: TYPES[name.split('.').pop().toLowerCase()] }));
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const o = newPath(rectNodes(0, 0, w, h), true, { fill: 'none', stroke: 'none' }, baseName(name));
  o.image = { ref: addAsset(url), m: [w, 0, 0, h, 0, 0] };
  return { width: w, height: h, layers: [{ name: 'Layer 1', objects: [o] }], warnings: new Set() };
}

export function activate(api) {
  api.formats.add({
    id: 'images', name: 'Images', exts: Object.keys(TYPES), order: 40,
    open: { priority: 15, sniff: (head, ext) => !!TYPES[ext], read: readPicture },
  });
}
