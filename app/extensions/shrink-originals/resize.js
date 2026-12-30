// Finding the oversized pictures of the document in front, by really making
// each smaller one, and putting those in their place.

import { ed, changed, checkpoint, flushChanges } from '/js/editor.js';
import { assets, addAsset, eachObject } from '/js/doc.js';
import { blobUrl } from '/js/raster.js';
import { usesOf, planFor, isWorth } from './oversized.js';

export const QUALITY = { max: 0.95, high: 0.88, medium: 0.75 };
const THUMB = 64, AT_ONCE = 6;

// A data URL as a Blob (the page may not fetch data: URLs).
function blobOf(url) {
  const at = url.indexOf(','), bin = atob(url.slice(at + 1)), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: url.slice(5, at).split(';')[0] });
}

function isSolid(ctx, w, h) {
  // In bands, so a big picture's pixels are never all held twice.
  for (let y = 0; y < h; y += 256) {
    const { data } = ctx.getImageData(0, y, w, Math.min(256, h - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  }
  return true;
}

// The picture as planned: { url, thumb }, url null when it isn't worth it.
async function make(url, plan, quality) {
  const [w, h] = plan.to, same = w === plan.from[0] && h === plan.from[1];
  const img = await createImageBitmap(blobOf(url), same ? {} : { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  img.close();
  let type = /^data:(image\/(?:jpeg|webp))/.exec(url)?.[1] || 'image/png';
  if (plan.jpeg && isSolid(ctx, w, h)) type = 'image/jpeg';
  if (same && type !== 'image/jpeg') return { url: null, thumb: '' };
  const made = await blobUrl(await canvas.convertToBlob({ type, quality: QUALITY[quality] || QUALITY.max }));
  if (!isWorth(url.length, made.length)) return { url: null, thumb: '' };
  const k = Math.min(1, THUMB / Math.max(w, h)), small = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const sx = small.getContext('2d');
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(canvas, 0, 0, small.width, small.height);
  return { url: made, thumb: await blobUrl(await small.convertToBlob({ type: 'image/png' })) };
}

// What was found for each picture and settings, so a document that hasn't
// changed isn't gone through twice. Only the last document's are kept.
const tried = new Map();
export const forget = () => tried.clear();

// The oversized pictures of doc, largest saving first: [{ ref, url, thumb,
// name, ids, from, to, before, after }], before and after in the file's bytes.
// step(i, n) is awaited before each one tried, and may throw to stop.
export async function find(doc, options, step = async () => {}) {
  const plans = [];
  for (const [ref, use] of usesOf(doc)) {
    const url = assets.get(ref), plan = url && planFor(url, use, options);
    if (plan) plans.push({ ref, use, url, plan, key: `${ref}|${plan.to}|${plan.jpeg}|${options.quality}` });
  }
  const keep = new Set(plans.map((p) => p.key));
  for (const k of [...tried.keys()]) if (!keep.has(k)) tried.delete(k);
  // A few at a time: making a picture mostly waits for the engine.
  const got = new Array(plans.length);
  let next = 0, stop = null;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < plans.length && !stop) {
      const i = next++, p = plans[i];
      try { await step(i, plans.length); } catch (err) { stop ||= err; return; }
      if (stop) return;
      let r = tried.get(p.key);
      if (!r) {
        try { r = await make(p.url, p.plan, options.quality); } catch (err) {
          console.error('A picture was left as it is:', err);
          r = { url: null, thumb: '' };
        }
        tried.set(p.key, r);
      }
      got[i] = r;
    }
  }));
  if (stop) throw stop;
  const out = plans.flatMap((p, i) => (got[i]?.url ? [{ ref: p.ref, url: got[i].url, thumb: got[i].thumb, name: p.use.name, ids: p.use.ids, from: p.plan.from, to: p.plan.to, before: p.url.length, after: got[i].url.length }] : []));
  return out.sort((a, b) => (b.before - b.after) - (a.before - a.after));
}

// Puts found pictures in place of theirs in the document in front, one undo
// step. Resolves the bytes the file loses.
export function replace(found) {
  const by = new Map(found.map((f) => [f.ref, f]));
  if (!by.size) return 0;
  checkpoint();
  const made = new Map();
  for (const [o] of eachObject(ed.doc)) {
    const f = o.image && !o.trace && by.get(o.image.ref);
    if (!f) continue;
    if (!made.has(f.ref)) made.set(f.ref, addAsset(f.url));
    o.image = { ...o.image, ref: made.get(f.ref) };
  }
  changed();
  flushChanges();
  return found.reduce((n, f) => n + f.before - f.after, 0);
}
