// Compresses pictures from Illustrator files, off the main thread.
// In: { id, color, alpha, w, h, channels, k } (k: the scale to keep it at). Out: { id, url, box } with a data
// URL, or { id, error }. Empty margins are left off, since the shadows and glows
// Illustrator saves are mostly margin: box [x, y, w, h] says which part of the
// picture is there, as fractions of it.

// The part of the picture that isn't fully transparent, in pixels.
function inked(alpha, w, h) {
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0, row = 0; y < h; y++, row += w) {
    let a = 0, b = w - 1;
    while (a < w && !alpha[row + a]) a++;
    if (a === w) continue;
    while (!alpha[row + b]) b--;
    if (a < x0) x0 = a;
    if (b >= x1) x1 = b + 1;
    if (y < y0) y0 = y;
    y1 = y + 1;
  }
  return x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 1, h: 1 };
}

self.onmessage = async ({ data: { id, color, alpha, w, h, channels, k = 1 } }) => {
  try {
    const part = alpha ? inked(alpha, w, h) : { x: 0, y: 0, w, h };
    const img = new ImageData(part.w, part.h), d = img.data;
    let flat = !!alpha, first = -1;   // flat: one colour wherever it shows, as shadows are
    for (let y = 0, j = 0; y < part.h; y++) {
      let k = (part.y + y) * w + part.x, i = k * channels;
      for (const end = k + part.w; k < end; i += channels, j += 4, k++) {
        if (channels === 3) {
          d[j] = color[i];
          d[j + 1] = color[i + 1];
          d[j + 2] = color[i + 2];
        } else if (channels === 1) d[j] = d[j + 1] = d[j + 2] = color[i];
        else {
          const ink = 1 - color[i + 3] / 255;
          d[j] = (255 - color[i]) * ink;
          d[j + 1] = (255 - color[i + 1]) * ink;
          d[j + 2] = (255 - color[i + 2]) * ink;
        }
        d[j + 3] = alpha ? alpha[k] : 255;
        if (flat && d[j + 3]) {
          if (first < 0) first = j;
          else if (d[j] !== d[first] || d[j + 1] !== d[first + 1] || d[j + 2] !== d[first + 2]) flat = false;
        }
      }
    }
    let canvas = new OffscreenCanvas(part.w, part.h);
    canvas.getContext('2d').putImageData(img, 0, 0);
    if (k < 1) {
      const small = new OffscreenCanvas(Math.max(1, Math.round(part.w * k)), Math.max(1, Math.round(part.h * k))), c = small.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(canvas, 0, 0, small.width, small.height);
      canvas = small;
    }
    // PNG, exact, for small pictures and for shadows. Other big ones get
    // high-quality JPEG, or WebP when they have transparency to keep.
    const clear = !!alpha && alpha.some((v) => v < 255);
    const type = flat || canvas.width * canvas.height < 1e6 || Math.max(part.w, part.h) > 16383 ? 'image/png' : clear ? 'image/webp' : 'image/jpeg';
    const blob = await canvas.convertToBlob({ type, quality: 0.95 });
    self.postMessage({ id, url: new FileReaderSync().readAsDataURL(blob), box: [part.x / w, part.y / h, part.w / w, part.h / h] });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
