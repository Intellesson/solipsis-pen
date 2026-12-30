// The parts of a Photoshop file (.psd, and .psb, the large document form),
// read and written. Pure: no DOM, so test/psd.mjs runs it in Node.
//
// Reading: readPsd(bytes, { layers }) resolves
//   { width, height, depth, mode, psb, ppi, composite, layers, mergedAlpha }
// composite is { width, height, rgba } (the flattened picture Photoshop keeps,
// "Maximize Compatibility"), or null when there is none. layers, bottom first,
// are the drawable ones with their groups worked out:
//   { name, path (the groups around it, outermost first), left, top, width,
//     height, rgba (null without pixels), opacity 0..1, blend (the file's key),
//     hidden, kind ('pixel', 'type', 'smart', 'adjustment', 'fill': solid,
//     gradient or pattern, shape layers among them), effects, vectorMask, clipping, groupBlend (a group's mode other than pass-through) }
// Colour: RGB, greyscale, duotone (as grey), indexed, CMYK (converted simply)
// and Lab; 1, 8, 16 and 32 bits; raw, PackBits, ZIP and ZIP with prediction;
// alpha, and layer masks applied to it. 16 and 32-bit layers are found where
// Photoshop puts them (Lr16 / Lr32).
// Writing: writePsd(spec) makes a file from planes; see its comment.

const SIG = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

// Keys whose length is 8 bytes in a .psb.
const LONG_KEYS = new Set(['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph', 'FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD']);
const ADJUSTMENTS = new Set(['levl', 'curv', 'brit', 'blnc', 'hue ', 'hue2', 'selc', 'mixr', 'grdm', 'phfl', 'expA', 'vibA', 'thrs', 'post', 'nvrt', 'blwh', 'clrL', 'CgEd']);
const FILLS = new Set(['SoCo', 'GdFl', 'PtFl']);
const EFFECTS = new Set(['lrFX', 'lfx2', 'lmfx']);
const SMART = new Set(['SoLd', 'PlLd', 'SoLE']);

class Reader {
  constructor(bytes) {
    this.b = bytes;
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.p = 0;
  }
  need(n) { if (this.p + n > this.b.length) throw new Error('The file is cut short.'); }
  u8() { this.need(1); return this.b[this.p++]; }
  u16() { this.need(2); const x = this.v.getUint16(this.p); this.p += 2; return x; }
  i16() { this.need(2); const x = this.v.getInt16(this.p); this.p += 2; return x; }
  u32() { this.need(4); const x = this.v.getUint32(this.p); this.p += 4; return x; }
  i32() { this.need(4); const x = this.v.getInt32(this.p); this.p += 4; return x; }
  u64() { const hi = this.u32(), lo = this.u32(); return hi * 2 ** 32 + lo; }
  sig() { this.need(4); const s = SIG(this.b, this.p); this.p += 4; return s; }
}

// ---------- PackBits ----------

// Unpacks PackBits from src[at..end) into out[o..o + n). Resolves the end.
export function unpackBits(src, at, end, out, o, n) {
  const stop = o + n;
  while (o < stop && at < end) {
    const c = src[at++];
    if (c < 128) {
      const len = Math.min(c + 1, stop - o, end - at);
      out.set(src.subarray(at, at + len), o);
      o += len;
      at += c + 1;
    } else if (c > 128) {
      const len = Math.min(257 - c, stop - o);
      out.fill(src[at++], o, o + len);
      o += len;
    }
  }
  return at;
}

// Packs one row as PackBits.
export function packBits(row) {
  const out = [];
  let i = 0;
  const n = row.length;
  while (i < n) {
    let run = 1;
    while (i + run < n && run < 128 && row[i + run] === row[i]) run++;
    if (run >= 2) {
      out.push(257 - run, row[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < n && i - start < 128 && !(i + 1 < n && row[i + 1] === row[i] && (i + 2 >= n || row[i + 2] === row[i]))) i++;
    if (i === start) i++;
    out.push(i - start - 1);
    for (let k = start; k < i; k++) out.push(row[k]);
  }
  return out;
}

// ---------- channels ----------

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Planes of image data at r.p (compression already read): count planes of
// w x h at depth bits, each as 8 bits a sample. end bounds the data.
async function readPlanes(r, comp, count, w, h, depth, psb, end) {
  const rowBytes = depth === 1 ? Math.ceil(w / 8) : w * (depth / 8);
  const size = rowBytes * h;
  let raw;
  if (comp === 0) {
    raw = r.b.subarray(r.p, Math.min(end, r.p + size * count));
  } else if (comp === 1) {
    const counts = [];
    for (let i = 0; i < count * h; i++) counts.push(psb ? r.u32() : r.u16());
    raw = new Uint8Array(size * count);
    let at = r.p;
    for (let i = 0; i < counts.length; i++) {
      unpackBits(r.b, at, Math.min(end, at + counts[i]), raw, i * rowBytes, rowBytes);
      at += counts[i];
    }
  } else if (comp === 2 || comp === 3) {
    raw = await inflate(r.b.subarray(r.p, end));
    if (comp === 3) unpredict(raw, w, h * count, depth);
  } else {
    throw new Error(`The file uses a compression (${comp}) that isn't known.`);
  }
  const planes = [];
  for (let c = 0; c < count; c++) planes.push(toEight(raw.subarray(c * size, (c + 1) * size), w, h, depth));
  return planes;
}

// ZIP with prediction: each row stored as differences.
function unpredict(raw, w, rows, depth) {
  if (depth === 8) {
    for (let y = 0; y < rows; y++) for (let x = 1, i = y * w; x < w; x++) raw[i + x] = (raw[i + x] + raw[i + x - 1]) & 255;
  } else if (depth === 16) {
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let y = 0; y < rows; y++) for (let x = 1, i = y * w * 2; x < w; x++) v.setUint16(i + x * 2, (v.getUint16(i + x * 2) + v.getUint16(i + x * 2 - 2)) & 65535);
  } else if (depth === 32) {
    // Bytes of each row are split into four planes (all first bytes, then
    // second...), stored as differences.
    const row = w * 4, tmp = new Uint8Array(row);
    for (let y = 0; y < rows; y++) {
      const s = raw.subarray(y * row, (y + 1) * row);
      for (let i = 1; i < row; i++) s[i] = (s[i] + s[i - 1]) & 255;
      for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) tmp[x * 4 + k] = s[k * w + x];
      s.set(tmp);
    }
  }
}

// A plane at any depth as 8 bits a sample (16 bits: the high byte; 32 bits:
// linear floats put through a 2.2 gamma; 1 bit: 1 is black).
function toEight(src, w, h, depth) {
  if (depth === 8) return src.length === w * h ? src : padded(src, w * h);
  const out = new Uint8Array(w * h);
  if (depth === 16) for (let i = 0; i < out.length && i * 2 < src.length; i++) out[i] = src[i * 2];
  else if (depth === 32) {
    const v = new DataView(src.buffer, src.byteOffset, src.byteLength);
    for (let i = 0; i < out.length && i * 4 + 3 < src.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, v.getFloat32(i * 4))) ** (1 / 2.2) * 255);
  } else if (depth === 1) {
    const rb = Math.ceil(w / 8);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = (src[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 255;
  } else throw new Error(`${depth}-bit files aren't known.`);
  return out;
}
const padded = (src, n) => { const out = new Uint8Array(n); out.set(src.subarray(0, n)); return out; };

// Colour planes (in the mode's order) and an alpha plane (or null) as RGBA.
function toRgba(mode, planes, alpha, n, palette) {
  const out = new Uint8ClampedArray(n * 4);
  const [a, b, c, d] = planes;
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    if (mode === 3) { out[o] = a[i]; out[o + 1] = b[i]; out[o + 2] = c[i]; }
    else if (mode === 4) {
      // Stored inverted: 255 is no ink.
      const k = d ? d[i] : 255;
      out[o] = a[i] * k / 255; out[o + 1] = b[i] * k / 255; out[o + 2] = c[i] * k / 255;
    } else if (mode === 2) { const p = a[i] * 3; out[o] = palette[p]; out[o + 1] = palette[p + 1]; out[o + 2] = palette[p + 2]; }
    else if (mode === 9) { const [R, G, B] = labToRgb(a[i] * 100 / 255, b[i] - 128, c[i] - 128); out[o] = R; out[o + 1] = G; out[o + 2] = B; }
    else { out[o] = out[o + 1] = out[o + 2] = a[i]; }
    out[o + 3] = alpha ? alpha[i] : 255;
  }
  return out;
}

function labToRgb(L, A, B) {
  const fy = (L + 16) / 116, fx = fy + A / 500, fz = fy - B / 200;
  const f = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = 0.95047 * f(fx), y = f(fy), z = 1.08883 * f(fz);
  const lin = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  return lin.map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}

const colourCount = (mode) => ({ 0: 1, 1: 1, 2: 1, 3: 3, 4: 4, 8: 1, 9: 3 })[mode];

// ---------- tagged blocks ----------

// The tagged blocks in r.b[from..end): [{ key, at, len }].
function blocks(r, from, end, psb) {
  const out = [];
  let p = from;
  while (p + 12 <= end) {
    let sig = SIG(r.b, p);
    // Tolerate padding between blocks.
    let skip = 0;
    while (sig !== '8BIM' && sig !== '8B64' && skip < 3 && p + 13 <= end) { p++; skip++; sig = SIG(r.b, p); }
    if (sig !== '8BIM' && sig !== '8B64') break;
    const key = SIG(r.b, p + 4);
    r.p = p + 8;
    const len = psb && LONG_KEYS.has(key) ? r.u64() : r.u32();
    out.push({ key, at: r.p, len });
    p = r.p + len;
  }
  return out;
}

const pascal = (r) => { const n = r.u8(); r.need(n); const s = String.fromCharCode(...r.b.subarray(r.p, r.p + n)); r.p += n; return s; };

// ---------- layers ----------

// The layer info at r.p..end: records, then their channel data.
async function readLayerInfo(r, end, head, wantPixels) {
  const { psb, depth, mode } = head;
  let count = r.i16();
  const mergedAlpha = count < 0;
  count = Math.abs(count);
  const records = [];
  for (let i = 0; i < count; i++) {
    const L = { top: r.i32(), left: r.i32(), bottom: r.i32(), right: r.i32(), channels: [] };
    const nch = r.u16();
    for (let c = 0; c < nch; c++) L.channels.push({ id: r.i16(), len: psb ? r.u64() : r.u32() });
    if (r.sig() !== '8BIM') throw new Error('A layer of the file is damaged.');
    L.blend = r.sig();
    L.opacity = r.u8();
    L.clipping = r.u8();
    L.flags = r.u8();
    r.u8();
    const extraEnd = r.p + 4 + r.u32();
    const maskLen = r.u32(), maskEnd = r.p + maskLen;
    if (maskLen >= 18) {
      L.mask = { top: r.i32(), left: r.i32(), bottom: r.i32(), right: r.i32(), color: r.u8(), flags: r.u8() };
    }
    r.p = maskEnd;
    r.p += 4 + r.u32();                       // blending ranges
    L.name = pascal(r);
    L.keys = new Set();
    for (const blk of blocks(r, r.p + 0, extraEnd, psb)) {
      L.keys.add(blk.key);
      if (blk.key === 'luni') {
        r.p = blk.at;
        const n = r.u32();
        let s = '';
        for (let k = 0; k < n; k++) s += String.fromCharCode(r.u16());
        L.name = s.replace(/\0+$/, '');
      } else if (blk.key === 'lsct' || blk.key === 'lsdk') {
        r.p = blk.at;
        L.section = r.u32();
        if (blk.len >= 12) { r.p += 4; L.sectionBlend = r.sig(); }
      } else if (blk.key === 'iOpa') L.fill = r.b[blk.at];
    }
    r.p = extraEnd;
    records.push(L);
  }
  // Channel data, in the same order.
  for (const L of records) {
    const w = L.right - L.left, h = L.bottom - L.top;
    const planes = {};
    for (const ch of L.channels) {
      const start = r.p, stop = start + ch.len;
      if (wantPixels && ch.len >= 2 && ch.id >= -2) {
        const mw = ch.id === -2 ? (L.mask ? L.mask.right - L.mask.left : 0) : w;
        const mh = ch.id === -2 ? (L.mask ? L.mask.bottom - L.mask.top : 0) : h;
        if (mw > 0 && mh > 0) {
          r.p = start;
          const comp = r.u16();
          planes[ch.id] = (await readPlanes(r, comp, 1, mw, mh, depth, psb, Math.min(end, stop)))[0];
        }
      }
      r.p = stop;
    }
    if (wantPixels && w > 0 && h > 0) {
      const colours = [];
      for (let c = 0; c < colourCount(mode); c++) colours.push(planes[c] || new Uint8Array(w * h).fill(mode === 4 ? 255 : 0));
      let alpha = planes[-1] || null;
      if (L.mask && planes[-2] && !(L.mask.flags & 2)) alpha = masked(alpha, planes[-2], L, w, h);
      L.rgba = toRgba(mode, colours, alpha, w * h, head.palette);
    }
  }
  return { records, mergedAlpha };
}

// Alpha with a layer mask applied: the mask's own rectangle, its default
// colour outside.
function masked(alpha, mask, L, w, h) {
  const out = new Uint8Array(w * h);
  const m = L.mask, mw = m.right - m.left;
  for (let y = 0; y < h; y++) {
    const my = y + L.top - m.top;
    for (let x = 0; x < w; x++) {
      const mx = x + L.left - m.left;
      const v = mx >= 0 && my >= 0 && mx < mw && my < m.bottom - m.top ? mask[my * mw + mx] : m.color;
      const i = y * w + x;
      out[i] = ((alpha ? alpha[i] : 255) * v + 127) / 255;
    }
  }
  return out;
}

// Records (bottom first) as drawable layers, groups worked out. A group is a
// closing marker (section 3) below its members and the group's own record
// (section 1 or 2) above them.
function resolve(records) {
  const out = [];
  const stack = [{ members: out }];
  for (const L of records) {
    if (L.section === 3) { stack.push({ members: [] }); continue; }
    if ((L.section === 1 || L.section === 2) && stack.length > 1) {
      const { members } = stack.pop();
      const g = { name: L.name, hidden: !!(L.flags & 2), opacity: L.opacity / 255, blend: L.sectionBlend || L.blend };
      for (const m of members) {
        m.path.unshift(g.name);
        m.hidden ||= g.hidden;
        m.opacity *= g.opacity;
        if (g.blend !== 'pass' && g.blend !== 'norm') m.groupBlend ||= g.blend;
      }
      stack[stack.length - 1].members.push(...members);
      continue;
    }
    const k = L.keys;
    const has = (set) => [...k].some((x) => set.has(x));
    stack[stack.length - 1].members.push({
      name: L.name || 'Layer', path: [],
      left: L.left, top: L.top, width: L.right - L.left, height: L.bottom - L.top, rgba: L.rgba || null,
      opacity: (L.opacity / 255) * ((L.fill ?? 255) / 255), blend: L.blend, hidden: !!(L.flags & 2),
      kind: has(ADJUSTMENTS) ? 'adjustment' : has(FILLS) ? 'fill' : k.has('TySh') || k.has('tySh') ? 'type' : has(SMART) ? 'smart' : 'pixel',
      effects: has(EFFECTS), vectorMask: k.has('vmsk') || k.has('vsms'), clipping: L.clipping === 1, groupBlend: null,
    });
  }
  // Unclosed groups: their members as they are.
  while (stack.length > 1) stack[stack.length - 2].members.push(...stack.pop().members);
  return out;
}

// ---------- the file ----------

export function isPsd(bytes) {
  return bytes.length >= 26 && SIG(bytes, 0) === '8BPS';
}

export async function readPsd(bytes, { layers: wantLayers = true } = {}) {
  const r = new Reader(bytes);
  if (r.sig() !== '8BPS') throw new Error('This is not a Photoshop file.');
  const version = r.u16();
  if (version !== 1 && version !== 2) throw new Error('This Photoshop file is of a version that isn\'t known.');
  const psb = version === 2;
  r.p += 6;
  const channels = r.u16(), height = r.u32(), width = r.u32(), depth = r.u16(), mode = r.u16();
  if (![1, 8, 16, 32].includes(depth)) throw new Error(`${depth}-bit files aren't known.`);
  if (colourCount(mode) == null) throw new Error(mode === 7 ? 'Multichannel files can\'t be read. Convert it to RGB in Photoshop.' : 'The file\'s colour mode isn\'t known.');
  const head = { psb, depth, mode, palette: null };
  // Colour mode data: an indexed file's palette (all reds, all greens, all blues).
  const cmLen = r.u32();
  if (mode === 2 && cmLen >= 768) {
    head.palette = new Uint8Array(768);
    for (let i = 0; i < 256; i++) for (let c = 0; c < 3; c++) head.palette[i * 3 + c] = r.b[r.p + c * 256 + i];
  }
  r.p += cmLen;
  // Image resources: the resolution.
  const resEnd = r.p + 4 + r.u32();
  let ppi = 72;
  while (r.p + 12 <= resEnd && r.sig() === '8BIM') {
    const id = r.u16();
    const n = r.u8();
    r.p += n + ((n + 1) & 1);
    const len = r.u32(), at = r.p;
    if (id === 0x03ed && len >= 4) ppi = r.u32() / 65536 || 72;
    r.p = at + len + (len & 1);
  }
  r.p = resEnd;
  // Layer and mask info.
  const lmLen = psb ? r.u64() : r.u32();
  const lmStart = r.p, lmEnd = lmStart + lmLen;
  let info = { records: [], mergedAlpha: false };
  if (lmLen > 0) {
    const liLen = psb ? r.u64() : r.u32();
    const liStart = r.p;
    if (liLen > 0) info = await readLayerInfo(r, liStart + liLen, head, wantLayers);
    r.p = liStart + liLen;
    if (r.p + 4 <= lmEnd) r.p += 4 + r.u32();    // global layer mask info
    // 16 and 32-bit files keep their layers in a tagged block here.
    if (!info.records.length) {
      for (const blk of blocks(r, r.p, lmEnd, psb)) {
        if (blk.key === 'Lr16' || blk.key === 'Lr32' || blk.key === 'Layr') {
          r.p = blk.at;
          if (blk.len > 0) info = await readLayerInfo(r, blk.at + blk.len, head, wantLayers);
          break;
        }
      }
    }
  }
  r.p = lmEnd;
  // The flattened picture.
  let composite = null;
  if (r.p + 2 <= bytes.length) {
    const comp = r.u16();
    const colours = colourCount(mode);
    // Past the colour channels, the first extra one is transparency when the
    // layer count says so (or when there are no layers, by Photoshop's habit
    // for a transparent single layer it doesn't write: then it isn't).
    const withAlpha = info.mergedAlpha && channels > colours;
    const count = Math.min(channels, colours + (withAlpha ? 1 : 0));
    try {
      const planes = await readPlanes(r, comp, count, width, height, depth, psb, bytes.length);
      const alpha = withAlpha ? planes[colours] : null;
      const rgba = toRgba(mode, planes, alpha, width * height, head.palette);
      if (alpha) unmatte(rgba);
      composite = { width, height, rgba };
    } catch (err) {
      if (!info.records.length) throw err;
    }
  }
  const layers = resolve(info.records);
  return { width, height, depth, mode, psb, ppi, composite, layers, mergedAlpha: info.mergedAlpha };
}

// Photoshop keeps a transparent flattened picture blended with white.
function unmatte(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0 || a === 255) continue;
    for (let c = 0; c < 3; c++) rgba[i + c] = ((rgba[i + c] - (255 - a)) * 255) / a;
  }
}

// A flattened picture with nothing in it: Photoshop leaves it white (or
// clear) when "Maximize Compatibility" was off.
export function isBlank(img) {
  const d = img.rgba;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] && (d[i] !== 255 || d[i + 1] !== 255 || d[i + 2] !== 255)) return false;
  return true;
}

// Photoshop's blend keys as CSS blend modes; the rest have none.
export const BLEND_KEYS = {
  norm: 'normal', dark: 'darken', 'mul ': 'multiply', idiv: 'color-burn', lite: 'lighten', scrn: 'screen',
  'div ': 'color-dodge', over: 'overlay', sLit: 'soft-light', hLit: 'hard-light', diff: 'difference',
  smud: 'exclusion', 'hue ': 'hue', 'sat ': 'saturation', colr: 'color', 'lum ': 'luminosity',
};

// ---------- writing ----------

// spec: { width, height, mode = 3, depth = 8, compression = 1 (0 raw, 1
//   PackBits), psb, ppi, palette (768 bytes, for indexed), lr16 (16/32-bit
//   layers in a tagged block, as Photoshop writes them),
//   layers: [{ name, left, top, width, height, channels: [{ id, data, width?,
//     height? }], opacity 0..255, blend, hidden, clipping, mask ({ top, left,
//     bottom, right, color }, with channel -2), blocks: [{ key, data }] }]
//     (bottom first),
//   composite: [plane...] (colour planes then, if mergedAlpha, alpha),
//   mergedAlpha }
// A plane's data is its samples as stored (big-endian at 16 and 32 bits).
export function writePsd(spec) {
  const { width, height, mode = 3, depth = 8, compression = 1, psb = false, ppi = 72, layers = [], composite, mergedAlpha = false } = spec;
  const w = new Writer();
  const len = (n) => (psb ? w.u64(n) : w.u32(n));
  w.sig('8BPS'); w.u16(psb ? 2 : 1); w.bytes(new Uint8Array(6));
  w.u16(composite.length); w.u32(height); w.u32(width); w.u16(depth); w.u16(mode);
  // Colour mode data.
  if (mode === 2) {
    const pal = new Uint8Array(768);
    for (let i = 0; i < 256; i++) for (let c = 0; c < 3; c++) pal[c * 256 + i] = spec.palette[i * 3 + c];
    w.u32(768); w.bytes(pal);
  } else w.u32(0);
  // Image resources: the resolution.
  const fixed = Math.round(ppi * 65536);
  w.u32(28); w.sig('8BIM'); w.u16(0x03ed); w.u16(0); w.u32(16);
  w.u32(fixed); w.u16(1); w.u16(1); w.u32(fixed); w.u16(1); w.u16(1);
  // Layer and mask info.
  const info = layerInfo(layers, { depth, psb, compression, mergedAlpha });
  const lm = new Writer();
  if (spec.lr16 && depth !== 8) {
    psb ? lm.u64(0) : lm.u32(0);
    lm.u32(0);
    lm.sig('8BIM'); lm.sig(depth === 16 ? 'Lr16' : 'Lr32');
    psb ? lm.u64(info.length) : lm.u32(info.length);
    lm.bytes(info);
  } else {
    psb ? lm.u64(info.length) : lm.u32(info.length);
    lm.bytes(info);
    lm.u32(0);
  }
  len(lm.length); w.bytes(lm.out());
  // The flattened picture.
  w.u16(compression);
  w.bytes(planesData(composite, width, height, depth, psb, compression));
  return w.out();
}

function layerInfo(layers, { depth, psb, compression, mergedAlpha }) {
  if (!layers.length) return new Uint8Array(0);
  const w = new Writer();
  w.i16(mergedAlpha ? -layers.length : layers.length);
  const datas = layers.map((L) => L.channels.map((ch) => {
    const body = planesData([ch.data], ch.width ?? L.width, ch.height ?? L.height, depth, psb, compression);
    const out = new Uint8Array(body.length + 2);
    out[1] = compression;
    out.set(body, 2);
    return out;
  }));
  layers.forEach((L, i) => {
    w.i32(L.top); w.i32(L.left); w.i32(L.top + L.height); w.i32(L.left + L.width);
    w.u16(L.channels.length);
    L.channels.forEach((ch, c) => { w.i16(ch.id); psb ? w.u64(datas[i][c].length) : w.u32(datas[i][c].length); });
    w.sig('8BIM'); w.sig(L.blend || 'norm'); w.u8(L.opacity ?? 255); w.u8(L.clipping || 0); w.u8((L.hidden ? 2 : 0) | 8); w.u8(0);
    const x = new Writer();
    if (L.mask) {
      const m = L.mask;
      x.u32(20); x.i32(m.top); x.i32(m.left); x.i32(m.bottom); x.i32(m.right); x.u8(m.color ?? 0); x.u8(0); x.u16(0);
    } else x.u32(0);
    x.u32(0);                       // no blending ranges
    const name = [...String(L.name)].map((c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 63)).slice(0, 255);
    x.u8(name.length); x.bytes(Uint8Array.from(name));
    while ((name.length + 1 + x.pad) % 4) { x.u8(0); x.pad++; }
    // The name as Unicode.
    const uni = new Writer();
    uni.u32(String(L.name).length);
    for (const ch of String(L.name)) for (const u of [ch.charCodeAt(0)].concat(ch.length > 1 ? [ch.charCodeAt(1)] : [])) uni.u16(u);
    while (uni.length % 4) uni.u8(0);
    for (const blk of [{ key: 'luni', data: uni.out() }, ...(L.blocks || [])]) {
      x.sig('8BIM'); x.sig(blk.key);
      const d = blk.data, n = d.length + (d.length % 2);
      psb && LONG_KEYS.has(blk.key) ? x.u64(n) : x.u32(n);
      x.bytes(d);
      if (d.length % 2) x.u8(0);
    }
    w.u32(x.length); w.bytes(x.out());
  });
  for (const d of datas) for (const c of d) w.bytes(c);
  while (w.length % 4) w.u8(0);
  return w.out();
}

// Planes as image data with no compression word: raw, or PackBits row counts
// for every plane then the rows.
function planesData(planes, width, height, depth, psb, compression) {
  const rowBytes = width * (depth / 8);
  if (compression === 0) {
    const out = new Uint8Array(rowBytes * height * planes.length);
    planes.forEach((p, i) => out.set(p.subarray(0, rowBytes * height), i * rowBytes * height));
    return out;
  }
  const rows = [];
  for (const p of planes) for (let y = 0; y < height; y++) rows.push(packBits(p.subarray(y * rowBytes, (y + 1) * rowBytes)));
  const w = new Writer();
  for (const row of rows) psb ? w.u32(row.length) : w.u16(row.length);
  for (const row of rows) w.bytes(row);
  return w.out();
}

class Writer {
  constructor() { this.parts = []; this.length = 0; this.pad = 0; }
  bytes(b) { const u = b instanceof Uint8Array ? b : Uint8Array.from(b); this.parts.push(u); this.length += u.length; }
  num(n, size, set) { const b = new Uint8Array(size); set(new DataView(b.buffer), n); this.bytes(b); }
  u8(n) { this.bytes([n & 255]); }
  u16(n) { this.num(n, 2, (v, x) => v.setUint16(0, x)); }
  i16(n) { this.num(n, 2, (v, x) => v.setInt16(0, x)); }
  u32(n) { this.num(n, 4, (v, x) => v.setUint32(0, x)); }
  i32(n) { this.num(n, 4, (v, x) => v.setInt32(0, x)); }
  u64(n) { this.num(n, 8, (v, x) => { v.setUint32(0, Math.floor(x / 2 ** 32)); v.setUint32(4, x >>> 0); }); }
  sig(s) { this.bytes([...s].map((c) => c.charCodeAt(0))); }
  out() {
    const o = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) { o.set(p, at); at += p.length; }
    return o;
  }
}

// RGBA pixels as the planes writePsd takes (8-bit RGB, then alpha).
export function rgbaPlanes(rgba, n) {
  const planes = [0, 1, 2, 3].map(() => new Uint8Array(n));
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) planes[c][i] = rgba[i * 4 + c];
  return planes;
}

// The flattened picture's planes: colour blended with white, then alpha.
export function mattePlanes(rgba, n) {
  const planes = rgbaPlanes(rgba, n);
  for (let i = 0; i < n; i++) {
    const a = planes[3][i];
    for (let c = 0; c < 3; c++) planes[c][i] = Math.round((planes[c][i] * a + 255 * (255 - a)) / 255);
  }
  return planes;
}
