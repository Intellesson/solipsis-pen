// Traces pictures off the main thread, for Image Trace (trace.js).
// In: { id, ref, url, settings } with url a picture's data URL. Out: { id,
// result } (see trace-core.js) or { id, error }. The page cancels a trace by
// ending this worker and starting another.
//
// Pictures bigger than MAX_PIXELS are traced at that size (the result still
// covers the whole picture: trace.js draws it through the picture's matrix).
// Past it a trace takes too long to be live, and the detail it would find is
// finer than Noise lets through at any useful setting.

import { traceImage } from './trace-core.js';

const MAX_PIXELS = 4e6;
let last = null;   // { ref, rgba, width, height }: the picture traced last, decoded

async function pixels(ref, url) {
  if (last?.ref === ref) return last;
  const m = /^data:([^;,]+);base64,/.exec(url);
  if (!m) throw new Error('The picture cannot be read.');
  const bin = atob(url.slice(m[0].length)), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: m[1] });
  const probe = await createImageBitmap(blob);
  let width = probe.width, height = probe.height, bitmap = probe;
  if (width * height > MAX_PIXELS) {
    const k = Math.sqrt(MAX_PIXELS / (width * height));
    width = Math.max(1, Math.round(width * k));
    height = Math.max(1, Math.round(height * k));
    probe.close();
    bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  }
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  last = { ref, rgba: ctx.getImageData(0, 0, width, height).data, width, height };
  return last;
}

self.onmessage = async ({ data: { id, ref, url, settings } }) => {
  try {
    const { rgba, width, height } = await pixels(ref, url);
    const result = traceImage(rgba, width, height, settings);
    self.postMessage({ id, result }, result.curves.map((c) => c.nodes.buffer));
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
