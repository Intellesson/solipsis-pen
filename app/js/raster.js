// Draws SVG markup into pixels, for PNG export.

// A blob as a data URL (pictures are kept as data URLs, see doc.js).
export const blobUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

// An <img> of svg that is safe to draw. Chromium says an SVG is ready before
// the pictures inside it have been decoded, so this draws it small until it
// stops changing.
export async function svgImage(svg) {
  const img = new Image();
  img.src = await blobUrl(new Blob([svg], { type: 'image/svg+xml' }));
  await img.decode();
  if (!svg.includes('<image')) return img;
  const c = new OffscreenCanvas(160, 160).getContext('2d', { willReadFrequently: true });
  let last = '', steady = 0;
  for (let i = 0; i < 60 && steady < 4; i++) {
    c.clearRect(0, 0, 160, 160);
    c.drawImage(img, 0, 0, 160, 160);
    const now = c.getImageData(0, 0, 160, 160).data.join();
    steady = now === last ? steady + 1 : 0;
    last = now;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  return img;
}

// svg as the bytes of a PNG, w by h pixels.
export async function pngOf(svg, w, h, white) {
  const img = await svgImage(svg);
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
  if (white) {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);
  }
  c.drawImage(img, 0, 0, w, h);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
