// Clouds made from noise: no two alike, and no seam where the picture repeats.
// Pure (test/themes.mjs). field() is how thick the cloud is at every pixel;
// tint() colours it, bright where the light falls from above and shaded
// underneath, as real ones are.

// Gradient noise that comes round again after `across` by `down` cells.
function noise(random) {
  const turn = new Float32Array(512).map(() => random() * Math.PI * 2), gx = turn.map(Math.cos), gy = turn.map(Math.sin);
  const mixed = new Uint8Array(512);
  for (let i = 0; i < 256; i++) mixed[i] = i;
  for (let i = 255; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [mixed[i], mixed[j]] = [mixed[j], mixed[i]]; }
  for (let i = 0; i < 256; i++) mixed[i + 256] = mixed[i];
  return (x, y, across, down, salt) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    let l = x0 % across, row = y0 % down;
    if (l < 0) l += across;
    if (row < 0) row += down;
    const r = l + 1 === across ? 0 : l + 1, t = mixed[(row + salt) & 255], b = mixed[((row + 1 === down ? 0 : row + 1) + salt) & 255];
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const i = mixed[(l + t) & 255], j = mixed[(r + t) & 255], k = mixed[(l + b) & 255], m = mixed[(r + b) & 255];
    const top = (gx[i] * fx + gy[i] * fy) * (1 - u) + (gx[j] * (fx - 1) + gy[j] * fy) * u;
    const low = (gx[k] * fx + gy[k] * (fy - 1)) * (1 - u) + (gx[m] * (fx - 1) + gy[m] * (fy - 1)) * u;
    return top * (1 - v) + low * v;
  };
}

// cells: [across, down], how many clouds' worth; cover: 0 to 1, how much of the
// sky they fill; detail: how many times finer noise is added.
// The large shapes are worked out at every fourth pixel and blended between,
// only the finest noise at each, which makes it several times quicker.
export function field(size, random, { cells: [across, down], cover, detail = 6, warp = 0.35 }) {
  const n = noise(random), out = new Float32Array(size * size), coarse = Math.min(4, detail);
  const layers = (x, y, from, to, salt) => {
    let sum = 0;
    for (let o = from; o < to; o++) { const f = 2 ** o; sum += 0.5 * 0.53 ** o * n(x * f, y * f, across * f, down * f, salt + o * 17); }
    return sum;
  };
  const small = size / 4, big = new Float32Array(small * small), bx = new Float32Array(small * small), by = new Float32Array(small * small);
  for (let i = 0; i < small * small; i++) {
    const x = ((i % small) / small) * across, y = (Math.floor(i / small) / small) * down;
    bx[i] = warp * layers(x, y, 0, 2, 91) * 2;
    by[i] = warp * layers(x, y, 0, 2, 143) * 2;
    big[i] = layers(x + bx[i], y + by[i], 0, coarse, 0);
  }
  for (let py = 0; py < size; py++) {
    const y0 = py >> 2, y1 = ((y0 + 1) % small) * small, v = (py & 3) / 4;
    for (let px = 0; px < size; px++) {
      const x0 = px >> 2, x1 = (x0 + 1) % small, u = (px & 3) / 4, a = y0 * small + x0, b = y0 * small + x1, c = y1 + x0, d = y1 + x1;
      const wa = (1 - u) * (1 - v), wb = u * (1 - v), wc = (1 - u) * v, wd = u * v;
      let sum = big[a] * wa + big[b] * wb + big[c] * wc + big[d] * wd;
      if (detail > coarse) sum += layers((px / size) * across + bx[a] * wa + bx[b] * wb + bx[c] * wc + bx[d] * wd, (py / size) * down + by[a] * wa + by[b] * wb + by[c] * wc + by[d] * wd, coarse, detail, 0);
      out[py * size + px] = sum;
    }
  }
  // The thickest part of the noise is cloud, as much of it as cover says.
  const sorted = Float32Array.from({ length: Math.ceil(out.length / 7) }, (_, i) => out[i * 7]).sort();
  const floor = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * (1 - cover)))], top = sorted[sorted.length - 1] - floor || 1;
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, (out[i] - floor) / top);
  return out;
}

// Thickness -> pixels [r, g, b, a…]. lit, shade: [r, g, b]; soft: how gradual the
// edges are; most: how solid the thickest is.
export function tint(thick, size, { lit, shade, soft = 0.28, most = 0.96, depth = Math.round(size / 14) }) {
  const out = new Uint8ClampedArray(size * size * 4), step = Math.max(1, Math.round(depth / 6));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x, d = thick[i];
      if (!d) continue;
      // What lies between here and the light, up and a little to the left.
      let above = 0;
      for (let k = 1; k <= 6; k++) above += thick[((y - k * step + size * 2) % size) * size + ((x - ((k * step) >> 1) + size) % size)];
      const s = Math.min(1, (above / 6) * 1.9), t = Math.min(1, d / soft), a = t * t * (3 - 2 * t) * most;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = lit[c] + (shade[c] - lit[c]) * s;
      out[i * 4 + 3] = a * 255;
    }
  }
  return out;
}
