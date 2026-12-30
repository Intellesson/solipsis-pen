// The parts of an EPS file, with no DOM (test/eps.mjs runs it in Node).
//
// An EPS is PostScript with comments saying how big it is (%%BoundingBox).
// It may come in a DOS EPS binary header (Adobe's EPSF 3.0 spec, section 5):
// C5 D0 D3 C6, then the PostScript's offset and length, a WMF preview's, a
// TIFF preview's (all 32-bit little-endian) and a checksum (FFFF: none).
// A plain one may carry its preview as EPSI hex comments between
// %%BeginPreview and %%EndPreview.
//
// Illustrator's EPS also carries Illustrator's native data, the same as an
// .ai: either the whole file is that data (Illustrator 8 and older, and the
// EPS written here), or it follows the PostScript drawing between
// %AI9_PrivateDataBegin and %AI9_PrivateDataEnd (Illustrator 9 and later,
// which skip it when printing with ai9_skip_data).

const MAGIC = [0xc5, 0xd0, 0xd3, 0xc6];
const HEADER = 30;

const latin1 = new TextDecoder('latin1');
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

export const isDosEps = (b) => b.length >= HEADER && MAGIC.every((m, i) => b[i] === m);

// Where text first appears in bytes at or after from, or -1.
export function findText(bytes, text, from = 0) {
  const first = text.charCodeAt(0), n = text.length;
  for (let i = bytes.indexOf(first, from); i >= 0 && i + n <= bytes.length; i = bytes.indexOf(first, i + 1)) {
    let k = 1;
    while (k < n && bytes[i + k] === text.charCodeAt(k)) k++;
    if (k === n) return i;
  }
  return -1;
}

// Just past the end of the line that at is on.
function nextLine(bytes, at) {
  while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++;
  if (bytes[at] === 13) at++;
  if (bytes[at] === 10) at++;
  return at;
}

// { ps, tiff, wmf }: the PostScript and the previews a binary header points
// at (null where there is none). ps is null when the header is damaged.
export function epsParts(bytes) {
  if (!isDosEps(bytes)) return { ps: bytes, tiff: null, wmf: null };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const part = (o) => {
    const at = v.getUint32(o, true), n = v.getUint32(o + 4, true);
    return n && at >= HEADER && at + n <= bytes.length ? bytes.subarray(at, at + n) : null;
  };
  return { ps: part(4), wmf: part(12), tiff: part(20) };
}

const NUM = '([-+]?[\\d.]+(?:[eE][-+]?\\d+)?)';
const boxIn = (text, key, last) => {
  const re = new RegExp(`^%%${key}:[ \\t]*${NUM}\\s+${NUM}\\s+${NUM}\\s+${NUM}`, 'gm');
  const all = [...text.matchAll(re)];
  const m = last ? all[all.length - 1] : all[0];
  return m ? m.slice(1, 5).map(Number) : null;
};

// What the header comments say: { box: [llx, lly, urx, ury] or null (the
// fine one if given), creator, title }. A box given (atend) is read from the
// end of the file.
export function epsInfo(ps) {
  const head = latin1.decode(ps.subarray(0, 1 << 16));
  const ends = head.search(/^%%EndComments|^[^%\r\n]/m);
  const comments = ends < 0 ? head : head.slice(0, ends);
  let box = boxIn(comments, 'HiResBoundingBox') || boxIn(comments, 'BoundingBox');
  if (!box) {
    const tail = latin1.decode(ps.subarray(Math.max(0, ps.length - (1 << 16))));
    box = boxIn(tail, 'HiResBoundingBox', true) || boxIn(tail, 'BoundingBox', true);
  }
  if (box && !(box[2] > box[0] && box[3] > box[1])) box = null;
  const line = (key) => new RegExp(`^%%${key}:[ \\t]*(.*)$`, 'm').exec(comments)?.[1].trim() || '';
  return { box, creator: line('Creator'), title: line('Title') };
}

const ILLUSTRATOR = /^%%Creator:\s*Adobe Illustrator|^%AI5_FileFormat/m;

// Illustrator's native data in the PostScript, as a plain-text .ai would
// hold it (starting %!PS): { bytes, sure } or null. sure is false when the
// whole file was taken because Illustrator made it.
export function nativeData(ps) {
  const begin = findText(ps, '%AI9_PrivateDataBegin');
  if (begin >= 0) {
    const from = nextLine(ps, begin);
    const end = findText(ps, '%AI9_PrivateDataEnd', from);
    let bytes = ps.subarray(from, end < 0 ? ps.length : end);
    if (latin1.decode(bytes.subarray(0, 4)) !== '%!PS') {
      const out = new Uint8Array(bytes.length + 6);
      out.set(bytesOf('%!PS\r\n'));
      out.set(bytes, 6);
      bytes = out;
    }
    return { bytes, sure: true };
  }
  const head = latin1.decode(ps.subarray(0, 1 << 14));
  return head.startsWith('%!PS') && ILLUSTRATOR.test(head) ? { bytes: ps, sure: false } : null;
}

// ---------- previews ----------

// An EPSI preview (%%BeginPreview: width height depth lines, then the rows
// in hex, top row first, 0 white): { width, height, rgba } or null.
export function epsiPreview(ps) {
  const at = findText(ps.subarray(0, 1 << 20), '%%BeginPreview:');
  if (at < 0) return null;
  const head = latin1.decode(ps.subarray(at, at + 200));
  const m = /^%%BeginPreview:\s*(\d+)\s+(\d+)\s+(\d+)/.exec(head);
  if (!m) return null;
  const [w, h, depth] = m.slice(1, 4).map(Number);
  if (!w || !h || ![1, 2, 4, 8].includes(depth) || w * h > 1 << 26) return null;
  const from = nextLine(ps, at), end = findText(ps, '%%EndPreview', from);
  const text = latin1.decode(ps.subarray(from, end < 0 ? ps.length : end));
  const hex = text.replace(/[^0-9a-fA-F]/g, '');
  const row = Math.ceil((w * depth) / 8);
  const data = new Uint8Array(row * h);
  for (let i = 0; i < data.length && 2 * i + 1 < hex.length; i++) data[i] = parseInt(hex.substr(2 * i, 2), 16);
  const rgba = new Uint8ClampedArray(w * h * 4), top = (1 << depth) - 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bit = x * depth, byte = data[y * row + (bit >> 3)];
      const v = (byte >> (8 - depth - (bit & 7))) & top;
      const g = 255 - Math.round((v * 255) / top), o = (y * w + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      rgba[o + 3] = 255;
    }
  }
  return { width: w, height: h, rgba };
}

// ---------- TIFF ----------

const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

// A TIFF's first picture as { width, height, rgba }: strips (not tiles),
// 1 to 16 bits a sample, grey, RGB, palette or CMYK, uncompressed, LZW,
// PackBits or Deflate, with or without the horizontal predictor. Throws on
// anything else.
export async function decodeTiff(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = bytes[0] === 0x49;
  if (!(le || bytes[0] === 0x4d) || bytes[1] !== bytes[0]) throw new Error('not a TIFF');
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  if (u16(2) !== 42) throw new Error('not a TIFF');
  const ifd = u32(4), count = u16(ifd), tags = new Map();
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12, type = u16(e + 2), n = u32(e + 4), size = SIZES[type] || 1;
    const at = n * size <= 4 ? e + 8 : u32(e + 8);
    if (at + n * size > bytes.length) continue;
    const vals = [];
    for (let k = 0; k < Math.min(n, 1 << 20); k++) {
      const o = at + k * size;
      vals.push(size === 1 ? bytes[o] : size === 2 ? u16(o) : u32(o));
    }
    tags.set(u16(e), vals);
  }
  const one = (t, d) => tags.get(t)?.[0] ?? d;
  const width = one(256), height = one(257), spp = one(277, 1), bps = one(258, 1);
  const comp = one(259, 1), photo = one(262, 1), predictor = one(317, 1), planar = one(284, 1);
  if (!width || !height || width * height > 1 << 26) throw new Error('TIFF size');
  if (tags.has(322)) throw new Error('tiled TIFF');
  if (planar !== 1 && spp > 1) throw new Error('planar TIFF');
  if (![1, 2, 4, 8, 16].includes(bps)) throw new Error(`${bps}-bit TIFF`);
  const offsets = tags.get(273) || [], counts = tags.get(279) || [];
  const rows = Math.min(one(278, height), height), row = Math.ceil((width * spp * bps) / 8);
  const data = new Uint8Array(row * height);
  let filled = 0;
  for (let s = 0; s < offsets.length && filled < data.length; s++) {
    const raw = bytes.subarray(offsets[s], offsets[s] + (counts[s] ?? bytes.length - offsets[s]));
    const want = Math.min(row * rows, data.length - filled);
    let out;
    if (comp === 1) out = raw;
    else if (comp === 32773) out = unPackBits(raw, want);
    else if (comp === 5) out = unLzw(raw, want);
    else if (comp === 8 || comp === 32946) out = await inflate(raw);
    else throw new Error(`TIFF compression ${comp}`);
    data.set(out.subarray(0, want), filled);
    filled += want;
  }
  if (predictor === 2 && bps === 8) {
    for (let y = 0; y < height; y++) for (let i = spp; i < width * spp; i++) data[y * row + i] = (data[y * row + i] + data[y * row + i - spp]) & 255;
  }
  // Each sample scaled to 0..255.
  const sample = (y, i) => {
    if (bps === 8) return data[y * row + i];
    if (bps === 16) return data[y * row + 2 * i + (le ? 1 : 0)];
    const bit = i * bps, b = data[y * row + (bit >> 3)], top = (1 << bps) - 1;
    return Math.round((((b >> (8 - bps - (bit & 7))) & top) * 255) / top);
  };
  const map = tags.get(320), extra = tags.get(338)?.[0];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, i = x * spp;
      let r, g, b, a = 255;
      if (photo === 2) {
        [r, g, b] = [sample(y, i), sample(y, i + 1), sample(y, i + 2)];
        if (spp > 3) a = sample(y, i + 3);
        if (spp > 3 && extra === 1 && a) [r, g, b] = [r, g, b].map((c) => Math.min(255, (c * 255) / a));
      } else if (photo === 3 && map) {
        const bit = i * bps, top = (1 << bps) - 1;
        const k = bps === 8 ? data[y * row + i] : (data[y * row + (bit >> 3)] >> (8 - bps - (bit & 7))) & top, n = 1 << bps;
        [r, g, b] = [map[k] >> 8, map[n + k] >> 8, map[2 * n + k] >> 8];
      } else if (photo === 5 && spp >= 4) {
        const [c, m, ye, k] = [0, 1, 2, 3].map((j) => sample(y, i + j) / 255);
        [r, g, b] = [c, m, ye].map((u) => Math.round(255 * (1 - u) * (1 - k)));
      } else if (photo === 0 || photo === 1) {
        const s = sample(y, i);
        r = g = b = photo === 0 ? 255 - s : s;
        if (spp > 1) a = sample(y, i + 1);
      } else throw new Error(`TIFF colour kind ${photo}`);
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
    }
  }
  return { width, height, rgba };
}

function unPackBits(src, want) {
  const out = new Uint8Array(want);
  let i = 0, o = 0;
  while (i < src.length && o < want) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) { for (let k = 0; k <= n && o < want; k++) out[o++] = src[i++]; }
    else if (n !== -128) { const b = src[i++]; for (let k = 0; k < 1 - n && o < want; k++) out[o++] = b; }
  }
  return out;
}

// TIFF's LZW: codes read most significant bit first, 256 clears, 257 ends,
// and the code width grows one code early.
function unLzw(src, want) {
  const out = new Uint8Array(want);
  let o = 0, bitPos = 0, width = 9, prev = null;
  let table = [];
  const reset = () => {
    table = [];
    for (let i = 0; i < 256; i++) table.push(Uint8Array.of(i));
    table.push(null, null);
    width = 9;
  };
  const read = () => {
    let code = 0;
    for (let k = 0; k < width; k++) {
      const byte = src[(bitPos + k) >> 3];
      if (byte === undefined) return 257;
      code = (code << 1) | ((byte >> (7 - ((bitPos + k) & 7))) & 1);
    }
    bitPos += width;
    return code;
  };
  const put = (s) => { for (let k = 0; k < s.length && o < want; k++) out[o++] = s[k]; };
  reset();
  while (o < want) {
    const code = read();
    if (code === 257) break;
    if (code === 256) { reset(); prev = null; continue; }
    let entry;
    if (code < table.length && table[code]) entry = table[code];
    else if (prev && code === table.length) { entry = new Uint8Array(prev.length + 1); entry.set(prev); entry[prev.length] = prev[0]; }
    else break;
    put(entry);
    if (prev && table.length < 4096) {
      const add = new Uint8Array(prev.length + 1);
      add.set(prev);
      add[prev.length] = entry[0];
      table.push(add);
    }
    prev = entry;
    if (table.length + 1 >= 1 << width && width < 12) width++;
  }
  return out;
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const parts = [];
  const reader = stream.getReader();
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      parts.push(r.value);
    }
  } catch { /* a padded stream ends with an error */ }
  return concat(parts);
}

export function concat(list) {
  const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of list) { out.set(b, at); at += b.length; }
  return out;
}

// RGBA pixels as an uncompressed 8-bit RGB TIFF (one strip, 72 ppi), laid
// on white: the preview that every program placing an EPS reads.
export function encodeTiff(rgba, width, height) {
  const pixels = width * height * 3, entries = 13;
  const ifd = 8 + pixels + (pixels & 1);
  const extra = ifd + 2 + entries * 12 + 4;
  const out = new Uint8Array(extra + 6 + 16), v = new DataView(out.buffer);
  out.set([0x49, 0x49]);
  v.setUint16(2, 42, true);
  v.setUint32(4, ifd, true);
  for (let i = 0, o = 8; i < width * height; i++) {
    const a = rgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) out[o++] = Math.round(rgba[i * 4 + c] * a + 255 * (1 - a));
  }
  v.setUint16(ifd, entries, true);
  let e = ifd + 2;
  const tag = (t, type, n, value) => {
    v.setUint16(e, t, true); v.setUint16(e + 2, type, true); v.setUint32(e + 4, n, true);
    if (type === 3 && n === 1) v.setUint16(e + 8, value, true); else v.setUint32(e + 8, value, true);
    e += 12;
  };
  tag(256, 4, 1, width);
  tag(257, 4, 1, height);
  tag(258, 3, 3, extra);          // 8, 8, 8
  tag(259, 3, 1, 1);              // no compression
  tag(262, 3, 1, 2);              // RGB
  tag(273, 4, 1, 8);
  tag(277, 3, 1, 3);
  tag(278, 4, 1, height);
  tag(279, 4, 1, pixels);
  tag(282, 5, 1, extra + 6);
  tag(283, 5, 1, extra + 14);
  tag(284, 3, 1, 1);
  tag(296, 3, 1, 2);              // inches
  v.setUint32(e, 0, true);
  for (let k = 0; k < 3; k++) v.setUint16(extra + 2 * k, 8, true);
  v.setUint32(extra + 6, 72, true); v.setUint32(extra + 10, 1, true);
  v.setUint32(extra + 14, 72, true); v.setUint32(extra + 18, 1, true);
  return out;
}

// ---------- writing ----------

const num = (n) => String(Math.round(n * 1e4) / 1e4);

// The native data from export-ai.js made an EPS's PostScript: the first line
// says EPSF-3.0 and the bounding boxes are box ([llx, lly, urx, ury] in its
// drawing space), the artboard's. title, if given, replaces %%Title.
export function asEps(native, box, title) {
  const scan = latin1.decode(native.subarray(0, 1 << 16));
  const end = scan.indexOf('%%EndComments');
  const cut = end < 0 ? 0 : end;
  let head = scan.slice(0, cut);
  const lines = head.split(/\r\n|\r|\n/), eol = /\r\n/.test(head) ? '\r\n' : '\n';
  lines[0] = '%!PS-Adobe-3.0 EPSF-3.0';
  const set = (key, value) => {
    const i = lines.findIndex((l) => l.startsWith(`%%${key}:`));
    if (i >= 0) lines[i] = `%%${key}: ${value}`; else lines.splice(1, 0, `%%${key}: ${value}`);
  };
  set('BoundingBox', `${Math.floor(box[0])} ${Math.floor(box[1])} ${Math.ceil(box[2])} ${Math.ceil(box[3])}`);
  set('HiResBoundingBox', box.map(num).join(' '));
  if (title != null) set('Title', title);
  head = lines.join(eol);
  return concat([bytesOf(head), native.subarray(cut)]);
}

// The PostScript in a DOS EPS binary header with the TIFF preview, or the
// PostScript alone when there is no preview.
export function wrapEps(ps, tiff) {
  if (!tiff) return ps;
  const out = new Uint8Array(HEADER + ps.length + tiff.length), v = new DataView(out.buffer);
  out.set(MAGIC);
  v.setUint32(4, HEADER, true);
  v.setUint32(8, ps.length, true);
  v.setUint32(12, 0, true);
  v.setUint32(16, 0, true);
  v.setUint32(20, HEADER + ps.length, true);
  v.setUint32(24, tiff.length, true);
  v.setUint16(28, 0xffff, true);
  out.set(ps, HEADER);
  out.set(tiff, HEADER + ps.length);
  return out;
}
