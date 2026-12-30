// Which pictures of a document may be oversized, and whether a smaller one is
// worth having. No DOM, so test/shrink.mjs runs it.
//
// Two kinds: far more pixels than the picture needs at the largest size it is
// used, and a heavy PNG, which if nothing in it is see-through is a fraction of
// the size as a JPEG. A JPEG that isn't resized is never made again, since that
// would only lose quality.

import { pixelsOf, targetOf } from '../emergency-downsize/picture-size.js';

const HEAVY = 200000;   // characters of a PNG's data URL worth trying as a JPEG
const WORTH = 0.75;     // at most this much of what it was, or it is left alone

const REF = /"ref":"([\w-]{1,64})"/g;
const named = (v, out) => { if (v) for (const m of JSON.stringify(v).matchAll(REF)) out.add(m[1]); };

// The pictures of a document by ref: { w, h (the largest size used, in points),
// ids (the objects), name }. Left out: one a tracing is made from, and one that
// extension data names (an image brush, a symbol), which would keep the old one.
export function usesOf(doc) {
  const uses = new Map(), kept = new Set();
  named(doc.ext, kept);
  for (const l of doc.layers) {
    for (const o of l.objects) {
      named(o.ext, kept);
      if (!o.image) continue;
      if (o.trace) kept.add(o.image.ref);
      const m = o.image.m, u = uses.get(o.image.ref) || { w: 0, h: 0, ids: [], name: o.name || 'Image' };
      u.w = Math.max(u.w, Math.hypot(m[0], m[1]));
      u.h = Math.max(u.h, Math.hypot(m[2], m[3]));
      u.ids.push(o.id);
      uses.set(o.image.ref, u);
    }
  }
  for (const ref of kept) uses.delete(ref);
  return uses;
}

// What to try for a picture (its data URL) used at most w by h points: { from,
// to (pixels), jpeg (to be a JPEG if it is solid) }, or null to leave it.
// ppi 0 keeps every picture's pixels.
export function planFor(url, use, { ppi = 300, jpeg = true } = {}) {
  const from = pixelsOf(url);
  if (!from) return null;
  const to = ppi ? targetOf(from, use, ppi) : null;
  const heavy = jpeg && url.startsWith('data:image/png') && url.length > HEAVY;
  return to || heavy ? { from, to: to || from, jpeg: heavy } : null;
}

export const isWorth = (before, after) => after <= before * WORTH;

export const sizeText = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e7 ? `${Math.round(n / 1e6)} MB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
