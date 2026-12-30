// What is oversized in a document. No DOM, so test/downsize.mjs runs it.

const bytesAt = (url, from, n) => {
  const at = url.indexOf(',') + 1 + Math.floor(from / 3) * 4;
  return Uint8Array.from(atob(url.slice(at, at + Math.ceil(n / 3) * 4)), (c) => c.charCodeAt(0));
};
const word = (x, i) => x[i] * 256 + x[i + 1];

// A picture's size in pixels from its first bytes, [w, h], without decoding
// it; null when they don't say.
export function pixelsOf(url) {
  const kind = /^data:image\/(\w+)/.exec(url)?.[1];
  if (kind === 'png') { const x = bytesAt(url, 0, 24); return x.length > 23 ? [word(x, 16) * 65536 + word(x, 18), word(x, 20) * 65536 + word(x, 22)] : null; }
  if (kind === 'gif') { const x = bytesAt(url, 0, 12); return [x[6] + x[7] * 256, x[8] + x[9] * 256]; }
  if (kind === 'webp') {
    const x = bytesAt(url, 0, 33), form = String.fromCharCode(...x.subarray(12, 16));
    if (form === 'VP8X') return [1 + x[24] + x[25] * 256 + x[26] * 65536, 1 + x[27] + x[28] * 256 + x[29] * 65536];
    if (form === 'VP8 ') return [(x[26] + x[27] * 256) & 16383, (x[28] + x[29] * 256) & 16383];
    const v = x[21] | (x[22] << 8) | (x[23] << 16) | (x[24] << 24);
    return [(v & 16383) + 1, ((v >> 14) & 16383) + 1];
  }
  if (kind !== 'jpeg') return null;
  const x = bytesAt(url, 0, 196608);
  for (let i = 2; i + 8 < x.length;) {
    if (x[i] !== 255) { i++; continue; }
    const m = x[i + 1];
    if (m === 255) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [word(x, i + 7), word(x, i + 5)];
    i += 2 + word(x, i + 2);
  }
  return null;
}

// The size in pixels a w by h picture used at most `size` points big ({ w, h })
// needs at ppi, or null when it isn't enough over that to be worth it.
const OVER = 1.5;
export function targetOf([w, h], size, ppi) {
  const k = Math.max((size.w / 72) * ppi / w, (size.h / 72) * ppi / h);
  if (!(k > 0) || k * OVER > 1) return null;
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// Paths with more points than this are made lighter, straying at most a
// quarter of a pixel at ppi.
const DENSE = 500;
export const isDense = (o) => (o.nodes?.length || 0) > DENSE && !o.text && !o.image && !o.mesh && !o.widths && !o.guide && !o.ext && !o.trace;
export const strayAt = (ppi) => 18 / ppi;
