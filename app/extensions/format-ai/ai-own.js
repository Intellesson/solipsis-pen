// Our own document inside an .ai we write (see ai-save.js). Beside
// Illustrator's native data the file carries exactly what our own document
// file holds, so our .ai opens with nothing lost. With it goes a hash of
// the native data: Illustrator rewrites that data whenever it saves, so a file
// Illustrator (or anything else) has saved since no longer matches, and is read
// from the native data like any other .ai.
//
// <Mark> below is MARK from brand.js (the id capitalised). It is written with
// the current mark; a part marked with a former id's is read all the same.
// In a PDF-wrapped .ai the part is a PieceInfo entry of its own, /<Mark>, on
// the first page, next to /Illustrator:
//   /Private << /<Mark>Format 1 /<Mark>Hash (hex) /<Mark>Document n 0 R
//               /<Mark>Pictures [ (ref) (image/png) n 0 R ... ] >>
// <Mark>Document is the document's JSON without its pictures (deflated); each
// picture is its own stream, as the PNG or JPEG bytes it is, not base64.
// In a plain-text .ai it follows %%EOF as comment lines:
//   %<Mark>_Document: hash, then the deflated JSON (pictures in it) in base64
//   lines starting with %, then %<Mark>_End.
// The hash is SHA-256 over the SHA-256 of each native data stream as stored,
// in order (the plain text before %<Mark>_Document: is one stream).

import { assets, serialize, pictureRefs } from '/js/doc.js';
import { nativeParts } from './ai-file.js';
import { MARK, MARKS } from '/js/brand.js';

// Any of our marks, current or former, in a pattern.
const ANY = `(?:${MARKS.join('|')})`;

// For the tests: read .ai files from their native data even when our own
// part is there and sound.
export const options = { ignoreOwn: false };

const latin1 = new TextDecoder('latin1');

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function hashParts(parts) {
  const each = [];
  for (const p of parts) each.push(new Uint8Array(await crypto.subtle.digest('SHA-256', p)));
  const all = new Uint8Array(each.length * 32);
  each.forEach((h, i) => all.set(h, i * 32));
  return hex(await crypto.subtle.digest('SHA-256', all));
}

async function through(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export const deflate = (bytes) => through(bytes, new CompressionStream('deflate'));
export const inflate = (bytes) => through(bytes, new DecompressionStream('deflate'));

const fromBase64 = (s) => (Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
async function toBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const url = await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.readAsDataURL(new Blob([bytes]));
  });
  return url.slice(url.indexOf(',') + 1);
}

// ---------- writing ----------

// The document as our own file has it, split for the PDF: { json, pictures:
// [{ ref, type, bytes }] }, json the document without its pictures, deflated.
export async function ownPart(doc) {
  const full = serialize(doc);
  // serialize() puts the pictures, data URLs with no braces in them, in one
  // top-level "assets" object; it is cut out and stored as streams instead.
  const at = full.lastIndexOf(',"assets":{');
  let light = full;
  const pictures = [];
  if (at >= 0) {
    const end = full.indexOf('}', at);
    light = full.slice(0, at) + full.slice(end + 1);
    for (const ref of pictureRefs(doc)) {
      const url = assets.get(ref), comma = url.indexOf(',');
      pictures.push({ ref, type: url.slice(5, url.indexOf(';')), bytes: fromBase64(url.slice(comma + 1)) });
    }
  }
  return { json: await deflate(new TextEncoder().encode(light)), pictures };
}

// The whole document for a plain-text .ai, as the comment lines that follow %%EOF.
export async function ownText(doc, hash) {
  const b64 = await toBase64(await deflate(new TextEncoder().encode(serialize(doc))));
  const lines = [`%${MARK}_Document: ${hash}`];
  for (let i = 0; i < b64.length; i += 76) lines.push(`%${b64.slice(i, i + 76)}`);
  lines.push(`%${MARK}_End`);
  return `${lines.join('\r\n')}\r\n`;
}

// ---------- reading ----------

const WINDOW = 1 << 24, OVERLAP = 400;

// Whether the file has one of our hashes at all, looked for byte by byte:
// most files don't, and as text a big one left gigabytes behind.
const HASHES = MARKS.map((m) => [...`/${m}Hash`].map((c) => c.charCodeAt(0)));
function hasHash(bytes) {
  for (let i = bytes.indexOf(47); i >= 0; i++) {
    if (bytes[i] === 47 && HASHES.some((h) => h.every((c, k) => bytes[i + k] === c))) return true;
    if (i >= bytes.length) return false;
  }
  return false;
}

// Where each object starts, and the first match of each pattern: one pass
// over the file in windows, so a big file is never one string.
function scan(bytes, patterns) {
  const objects = new Map(), found = {};
  for (let at = 0; at < bytes.length; at += WINDOW) {
    const text = latin1.decode(bytes.subarray(at, at + WINDOW + OVERLAP));
    for (const m of text.matchAll(/(\d+)\s+0\s+obj\b/g)) if (!objects.has(Number(m[1]))) objects.set(Number(m[1]), at + m.index + m[0].length);
    for (const [k, re] of Object.entries(patterns)) {
      if (found[k]) continue;
      const m = re.exec(text);
      if (m) found[k] = m;
    }
  }
  return { objects, found };
}

// The bytes of stream object n, and whether they are deflated.
function streamOf(bytes, objects, n) {
  const start = objects.get(n);
  if (start === undefined) return null;
  const head = latin1.decode(bytes.subarray(start, start + 400));
  const open = head.indexOf('stream'), length = /\/Length\s+(\d+)/.exec(head.slice(0, open));
  if (open < 0 || !length) return null;
  let from = start + open + 6;
  if (bytes[from] === 13) from++;
  if (bytes[from] === 10) from++;
  const size = Number(length[1]);
  if (from + size > bytes.length) return null;
  return { bytes: bytes.subarray(from, from + size), deflated: /\/FlateDecode/.test(head.slice(0, open)) };
}

// Our document's text kept in an .ai we wrote, or null: when there is none,
// when it doesn't match the native data beside it, or when it is damaged.
export async function ownDocument(bytes) {
  if (options.ignoreOwn) return null;
  try {
    const head = latin1.decode(bytes.subarray(0, 1024));
    if (head.startsWith('%!PS')) return await fromText(bytes);
    if (!head.includes('%PDF-') || !hasHash(bytes)) return null;
    const { objects, found } = scan(bytes, {
      hash: new RegExp(`/${ANY}Hash\\s*\\(([0-9a-f]{64})\\)`),
      doc: new RegExp(`/${ANY}Document\\s+(\\d+)\\s+0\\s+R`),
      pictures: new RegExp(`/${ANY}Pictures\\s*\\[([^\\]]*)\\]`),
    });
    if (!found.hash || !found.doc) return null;
    const parts = await nativeParts(bytes);
    if (!parts || (await hashParts(parts.map((p) => p.bytes))) !== found.hash[1]) return null;
    const docStream = streamOf(bytes, objects, Number(found.doc[1]));
    if (!docStream) return null;
    const light = new TextDecoder().decode(docStream.deflated ? await inflate(docStream.bytes) : docStream.bytes);
    const entries = [];
    for (const m of (found.pictures?.[1] || '').matchAll(/\(([\w-]{1,64})\)\s*\((image\/[a-z]+)\)\s*(\d+)\s+0\s+R/g)) {
      const s = streamOf(bytes, objects, Number(m[3]));
      if (s) entries.push(`${JSON.stringify(m[1])}:${JSON.stringify(`data:${m[2]};base64,${await toBase64(s.bytes)}`)}`);
    }
    return entries.length ? `{"assets":{${entries.join(',')}},${light.slice(light.indexOf('{') + 1)}` : light;
  } catch (err) {
    console.error(err);
    return null;
  }
}

async function fromText(bytes) {
  // The part is at the end; look there first, for whichever of our marks
  // comes last.
  const tailFrom = Math.max(0, bytes.length - (1 << 26));
  let text = latin1.decode(bytes.subarray(tailFrom)), at = -1, mark = '';
  for (const m of MARKS) {
    const i = text.lastIndexOf(`%${m}_Document: `);
    if (i > at) { at = i; mark = m; }
  }
  if (at < 0) return null;
  const head = `%${mark}_Document: `;
  const start = tailFrom + at;
  const hash = text.slice(at + head.length, at + head.length + 64);
  if ((await hashParts([bytes.subarray(0, start)])) !== hash) return null;
  text = text.slice(at);
  const end = text.indexOf(`%${mark}_End`);
  if (end < 0) return null;
  const b64 = text.slice(text.indexOf('\n') + 1, end).replace(/[%\s]/g, '');
  return new TextDecoder().decode(await inflate(fromBase64(b64)));
}
