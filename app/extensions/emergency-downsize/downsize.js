// Makes a document lighter: pictures finer than they need to be where they are
// used, and paths of thousands of points. doc is changed in place and must
// not be the one in front (index.js hands a copy, or one still being opened).

import { assets, addAsset, eachObject } from '/js/doc.js';
import { subpaths, setSubpaths } from '/js/geometry.js';
import { blobUrl } from '/js/raster.js';
import { simplifyNodes } from '/ext/simplify/simplify-geometry.js';
import * as loading from '/js/loading.js';
import { pixelsOf, targetOf, isDense, strayAt } from './picture-size.js';

// A data URL as a Blob (the page may not fetch data: URLs).
function blobOf(url) {
  const at = url.indexOf(','), bin = atob(url.slice(at + 1)), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: url.slice(5, at).split(';')[0] });
}

async function smaller(url, [w, h]) {
  const img = await createImageBitmap(blobOf(url), { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(img, 0, 0);
  img.close();
  const type = url.startsWith('data:image/jpeg') ? 'image/jpeg' : url.startsWith('data:image/webp') ? 'image/webp' : 'image/png';
  return blobUrl(await canvas.convertToBlob({ type, quality: 0.9 }));
}

// Resolves { pictures, paths, saved } (saved: pixels no longer held).
export async function downsize(doc, ppi) {
  const uses = new Map(), dense = [], out = { pictures: 0, paths: 0, saved: 0 };
  for (const [o] of eachObject(doc)) {
    if (o.image && !o.trace && assets.has(o.image.ref)) {
      const m = o.image.m, u = uses.get(o.image.ref) || { w: 0, h: 0, objs: [] };
      u.w = Math.max(u.w, Math.hypot(m[0], m[1]));
      u.h = Math.max(u.h, Math.hypot(m[2], m[3]));
      u.objs.push(o);
      uses.set(o.image.ref, u);
    } else if (isDense(o)) dense.push(o);
  }
  let n = 0;
  const total = uses.size + dense.length;
  for (const [ref, u] of uses) {
    await loading.measure('Making pictures smaller', 0, 1, n++, total);
    const url = assets.get(ref), px = pixelsOf(url), to = px && targetOf(px, u, ppi);
    if (!to) continue;
    try {
      const made = addAsset(await smaller(url, to));
      for (const o of u.objs) o.image = { ...o.image, ref: made };
      out.pictures++;
      out.saved += px[0] * px[1] - to[0] * to[1];
    } catch (err) { console.error('A picture was left as it is:', err); }
  }
  for (const o of dense) {
    await loading.measure('Making paths lighter', 0, 1, n++, total);
    const made = subpaths(o).map((p) => simplifyNodes(p.nodes, p.closed, { tolerance: strayAt(ppi) }));
    if (made.reduce((s, p) => s + p.nodes.length, 0) > o.nodes.length * 0.8) continue;
    setSubpaths(o, made);
    out.paths++;
  }
  return out;
}
