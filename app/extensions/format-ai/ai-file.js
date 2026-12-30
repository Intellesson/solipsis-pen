// Reads the native Illustrator data inside an .ai file. A .ai is a PDF
// with Illustrator's own document tucked into it, split over numbered streams
// (AIPrivateData1, 2, ...) and compressed. Unpacked, it is lines of PostScript
// with binary stretches for pictures. The format is described in Adobe's 1998
// "Illustrator File Format Specification" and, for everything since, in the
// notes of Inkscape's extension-ai project.
// Files unpack to gigabytes, mostly pixels, so this works in a stream and
// never holds the whole text.

import { Decompress } from '/vendor/fzstd.mjs';

const WINDOW = 1 << 22;   // bytes searched at a time
const CHUNK = 1 << 20;    // compressed bytes unpacked at a time
// Zstandard packs runs of pixels so tightly that a few kilobytes can unpack to
// a hundred megabytes, so it is fed in small steps: the page gets a turn often.
const ZSTD_STEP = 1 << 12;

const latin1 = new TextDecoder('latin1');

const isDigit = (c) => c >= 48 && c <= 57;
const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160;
const isWord = (c) => isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

// Goes through a file looking for its objects ("12 0 obj": found(12, where
// its contents start)) and its /AIPrivateData references (ref(1, 12)), byte
// by byte: as text, a file of hundreds of megabytes left gigabytes behind.
export function findObjects(bytes, from, to, found, ref) {
  for (let i = from; i < to; i++) {
    const c = bytes[i];
    if (c === 111) {   // obj
      if (bytes[i + 1] !== 98 || bytes[i + 2] !== 106 || isWord(bytes[i + 3])) continue;
      let k = i - 1;
      if (!isSpace(bytes[k])) continue;
      while (isSpace(bytes[k])) k--;
      if (!isDigit(bytes[k])) continue;
      while (isDigit(bytes[k])) k--;
      if (!isSpace(bytes[k])) continue;
      while (isSpace(bytes[k])) k--;
      if (!isDigit(bytes[k])) continue;
      let n = 0, unit = 1;
      for (; isDigit(bytes[k]); k--) { n += (bytes[k] - 48) * unit; unit *= 10; }
      found(n, i + 3);
    } else if (c === 47 && bytes[i + 1] === 65 && bytes[i + 2] === 73 && bytes[i + 3] === 80) {   // /AIP
      const m = /^\/AIPrivateData(\d+)\s*(\d+)\s+\d+\s+R/.exec(latin1.decode(bytes.subarray(i, i + 200)));
      if (m) ref(Number(m[1]), Number(m[2]));
    }
  }
}

// The numbered streams in order, or null if the file has no native data.
// onProgress(done, total) hears how far through the file the search is.
export async function nativeParts(bytes, onProgress) {
  const refs = new Map(), objects = new Map();
  for (let at = 0; at < bytes.length; at += WINDOW) {
    await onProgress?.(at, bytes.length);
    findObjects(bytes, at, Math.min(at + WINDOW, bytes.length), (n, start) => objects.set(n, start), (n, obj) => refs.set(n, obj));
  }
  if (!refs.size) return null;
  const out = [];
  for (const n of [...refs.keys()].sort((a, b) => a - b)) {
    const start = objects.get(refs.get(n));
    if (start === undefined) return null;
    const head = latin1.decode(bytes.subarray(start, start + 400));
    const open = head.indexOf('stream');
    const length = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(head.slice(0, open));
    if (open < 0 || !length) return null;
    // One filter, alone or in an array; the next key may follow on the same line.
    const filter = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(head.slice(0, open))?.[1].replace(/[[\]]/g, '').trim();
    if (filter && filter !== '/FlateDecode') return null;
    let size = Number(length[1]);
    if (length[2]) {
      const at = objects.get(size);
      size = at === undefined ? NaN : parseInt(latin1.decode(bytes.subarray(at, at + 20)), 10);
    }
    let from = start + open + 6;
    if (bytes[from] === 13) from++;
    if (bytes[from] === 10) from++;
    if (!(size >= 0) || from + size > bytes.length) return null;
    out.push({ bytes: bytes.subarray(from, from + size), deflated: !!filter });
  }
  return out;
}

const ZSTD = '%AI24_ZStandard_Data', ZLIB = '%AI12_CompressedData';

// Unpacks the streams, handing on each piece as it is ready. Waits for
// onChunk, so a slow reader isn't buried. onProgress(done, total) hears how
// many of the packed bytes have been unpacked, after each piece.
export async function unpack(parts, onChunk, onProgress) {
  const total = parts.reduce((n, p) => n + p.bytes.length, 0);
  let fed = 0;
  const hand = async (piece) => {
    await onChunk(piece);
    await onProgress?.(fed, total);
  };
  // Older files keep a plain header in the first stream and pack the rest,
  // or leave the packing to the PDF around them.
  let i = 0, mark = -1, kind = null;
  for (; i < parts.length && i < 3 && !kind; i++) {
    if (parts[i].deflated) break;
    const head = latin1.decode(parts[i].bytes.subarray(0, 1 << 20));
    kind = [ZSTD, ZLIB].find((k) => head.includes(k));
    mark = kind ? head.indexOf(kind) : -1;
    fed += kind ? mark + kind.length : parts[i].bytes.length;
    if (!kind) await hand(parts[i].bytes);
    else if (mark) await hand(parts[i].bytes.subarray(0, mark));
  }
  const fedTo = (n) => { fed += n; };
  if (!kind) {
    for (const p of parts.slice(i)) {
      if (p.deflated) await inflate([p.bytes], hand, fedTo);
      else {
        fed += p.bytes.length;
        await hand(p.bytes);
      }
    }
    return;
  }
  const packed = [parts[i - 1].bytes.subarray(mark + kind.length), ...parts.slice(i).map((p) => p.bytes)];

  if (kind === ZSTD) {
    let ready = [];
    const z = new Decompress((piece) => ready.push(piece));
    for (const p of packed) {
      for (let i = 0; i < p.length; i += ZSTD_STEP) {
        const bit = p.subarray(i, i + ZSTD_STEP);
        z.push(bit);
        fed += bit.length;
        const now = ready;
        ready = [];
        for (const piece of now) await hand(piece);
        if (!now.length) await onProgress?.(fed, total);
      }
    }
    return;
  }
  await inflate(packed, hand, fedTo);
}

// onFed(n) hears of each n packed bytes handed to the unpacker.
async function inflate(packed, onChunk, onFed) {
  let p = 0, at = 0;
  const source = new ReadableStream({
    pull(c) {
      while (p < packed.length && at >= packed[p].length) { p++; at = 0; }
      if (p >= packed.length) { c.close(); return; }
      const piece = packed[p].subarray(at, at + CHUNK);
      at += piece.length;
      onFed(piece.length);
      c.enqueue(piece);
    },
  });
  const stream = source.pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  for (;;) {
    let r;
    try {
      r = await reader.read();
    } catch {
      return;   // the last stream is padded, which ends it with an error
    }
    if (r.done) return;
    await onChunk(r.value);
  }
}

// Splits the unpacked bytes into lines. onLine gets each as a string (one
// character per byte) and may call take(n, then) to have the n bytes after it
// delivered whole instead, after `head` if given (saves copying them in after).
export class LineReader {
  constructor(onLine) {
    this.onLine = onLine;
    this.rest = new Uint8Array(0);
    this.taking = null;
  }

  take(size, then, head = null) {
    const buffer = new Uint8Array(size + (head?.length || 0));
    if (head) buffer.set(head);
    this.taking = { buffer, filled: head?.length || 0, then };
  }

  push(chunk) {
    let data = chunk, i = 0;
    if (this.rest.length && !this.taking) {
      data = new Uint8Array(this.rest.length + chunk.length);
      data.set(this.rest);
      data.set(chunk, this.rest.length);
      this.rest = new Uint8Array(0);
    }
    while (i < data.length) {
      if (this.taking) {
        const t = this.taking;
        const n = Math.min(t.buffer.length - t.filled, data.length - i);
        t.buffer.set(data.subarray(i, i + n), t.filled);
        t.filled += n;
        i += n;
        if (t.filled < t.buffer.length) return;
        this.taking = null;
        t.then(t.buffer);
        continue;
      }
      let e = i;
      while (e < data.length && data[e] !== 13 && data[e] !== 10) e++;
      // A return at the very end may have its newline in the next chunk.
      if (e >= data.length - 1) {
        this.rest = data.slice(i);
        return;
      }
      const line = e - i < 400 ? String.fromCharCode.apply(null, data.subarray(i, e)) : text(data.subarray(i, e));
      i = e + (data[e] === 13 && data[e + 1] === 10 ? 2 : 1);
      if (line) this.onLine(line);
    }
  }

  end() {
    if (this.rest.length && !this.taking) this.onLine(text(this.rest).replace(/[\r\n]+$/, ''));
  }
}

function text(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return out;
}

// ---------- values ----------

const utf8 = new TextDecoder('utf-8', { fatal: true });

// Bytes held in a string, as the text they spell.
export function decodeText(s) {
  if (!/[^\x00-\x7f]/.test(s)) return s;
  try {
    return utf8.decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

// The words of a PostScript line: numbers, { s: string }, and everything else
// (names, operators, brackets) as plain strings.
export function words(line) {
  const out = [];
  const n = line.length;
  let i = 0;
  while (i < n) {
    const c = line[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '(') {
      let depth = 1, s = '';
      i++;
      while (i < n) {
        const ch = line[i++];
        if (ch === '\\') {
          const octal = /^[0-7]{1,3}/.exec(line.slice(i, i + 3));
          if (octal) { s += String.fromCharCode(parseInt(octal[0], 8) & 255); i += octal[0].length; } else { s += ESCAPES[line[i]] ?? line[i] ?? ''; i++; }
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')' && !--depth) break;
        s += ch;
      }
      out.push({ s });
      continue;
    }
    if (c === '[' || c === ']') { out.push(c); i++; continue; }
    let e = i + 1;
    while (e < n && !' \t()[]'.includes(line[e])) e++;
    const w = line.slice(i, e);
    const v = Number(w);
    out.push(Number.isNaN(v) ? w : v);
    i = e;
  }
  return out;
}

// Adobe's base-85 text, as bytes.
export function ascii85(s) {
  const out = new Uint8Array(Math.ceil(s.length * 4));
  let n = 0, v = 0, k = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 122 && !k) { n += 4; continue; }
    if (c < 33 || c > 117) continue;
    v = v * 85 + c - 33;
    if (++k === 5) {
      out[n++] = v / 16777216;
      out[n++] = v >>> 16;
      out[n++] = v >>> 8;
      out[n++] = v;
      v = k = 0;
    }
  }
  if (k) {
    const keep = k - 1;
    while (k++ < 5) v = v * 85 + 84;
    const last = [v / 16777216, v >>> 16, v >>> 8, v];
    for (let i = 0; i < keep; i++) out[n++] = last[i];
  }
  return out.subarray(0, n);
}
