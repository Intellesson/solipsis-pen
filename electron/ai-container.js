// Writes the .ai files the page puts together (app/extensions/format-ai/ai-save.js), and tells
// the .ai files we wrote from all others.
//
// PDF form: the page's PDF gets, on its first page, the PieceInfo entries
//   /Illustrator << /LastModified /Private << /AIMetaData /AIPrivateData1..N
//                   /ContainerVersion /CreatorVersion /NumBlock /RoundtripVersion >> >>
//   /<Mark> << /LastModified /Private << /<Mark>Format /<Mark>Hash
//              /<Mark>Document /<Mark>Pictures >> >>
// and the page's own /LastModified, the same moment, which is how a program
// knows the private data is as new as the page. <Mark> is brand.mark (the id
// capitalised); files marked with a former id's mark are still ours.
// Text form: the native data as it is, then our part as comment lines.
// See app/extensions/format-ai/ai-own.js for the parts and the hash.

const crypto = require('crypto');
const brand = require('./brand');

// Any of our marks, current or former, in a pattern.
const MARKS = `(?:${brand.marks.join('|')})`;

const sha = (b) => crypto.createHash('sha256').update(b).digest();
const hashParts = (parts) => sha(Buffer.concat(parts.map((p) => sha(p)))).toString('hex');

const pdfDate = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
};

const bytesOf = (v) => (v instanceof Uint8Array ? v : new Uint8Array(0));
const list = (v) => (Array.isArray(v) ? v.map(bytesOf) : []);

// The file's bytes from what the page sent (checked: it comes from the page).
async function wrap(p) {
  if (!p || typeof p !== 'object') throw new Error('Nothing to save.');
  const blocks = list(p.blocks);
  if (!blocks.length) throw new Error('The Illustrator data is missing.');
  const hash = /^[0-9a-f]{64}$/.test(p.hash) ? p.hash : null;
  if (!hash || hashParts(blocks) !== hash && p.form !== 'text') throw new Error('The Illustrator data does not match its hash.');
  if (p.form === 'text') {
    if (hashParts([Buffer.concat(blocks)]) !== hash) throw new Error('The Illustrator data does not match its hash.');
    const ownText = new RegExp(`^%${brand.mark}_Document: [0-9a-f]{64}\\r\\n[%A-Za-z0-9+/=\\r\\n_]*%${brand.mark}_End\\r\\n$`);
    const own = typeof p.text === 'string' && ownText.test(p.text) ? Buffer.from(p.text, 'latin1') : Buffer.alloc(0);
    return Buffer.concat([...blocks, own]);
  }
  const { PDFDocument, PDFName, PDFString } = require('pdf-lib');
  const pdf = await PDFDocument.load(bytesOf(p.pdf), { updateMetadata: false });
  const ctx = pdf.context, [page] = pdf.getPages();
  const when = PDFString.of(pdfDate(new Date()));
  const v = p.versions || {}, int = (n, d) => (Number.isInteger(n) && n > 0 && n < 100 ? n : d);
  const priv = { AIMetaData: ctx.register(ctx.stream(bytesOf(p.meta))) };
  // The first block is plain text, the rest are deflated already.
  blocks.forEach((b, i) => { priv[`AIPrivateData${i + 1}`] = ctx.register(ctx.stream(b, i ? { Filter: 'FlateDecode' } : {})); });
  Object.assign(priv, { ContainerVersion: int(v.container, 9), CreatorVersion: int(v.roundtrip, 24), NumBlock: blocks.length, RoundtripVersion: int(v.roundtrip, 24) });
  const info = { Illustrator: ctx.register(ctx.obj({ LastModified: when, Private: ctx.register(ctx.obj(priv)) })) };
  if (p.own && typeof p.own === 'object') {
    const pics = [];
    for (const pic of Array.isArray(p.own.pictures) ? p.own.pictures.slice(0, 100000) : []) {
      if (!/^[\w-]{1,64}$/.test(pic?.ref) || !/^image\/(png|jpeg|gif|webp)$/.test(pic?.type)) continue;
      pics.push(PDFString.of(pic.ref), PDFString.of(pic.type), ctx.register(ctx.stream(bytesOf(pic.bytes))));
    }
    const M = brand.mark;
    info[M] = ctx.register(ctx.obj({
      LastModified: when,
      Private: ctx.register(ctx.obj({
        [`${M}Format`]: 1,
        [`${M}Hash`]: PDFString.of(hash),
        [`${M}Document`]: ctx.register(ctx.stream(bytesOf(p.own.json), { Filter: 'FlateDecode' })),
        [`${M}Pictures`]: pics,
      })),
    }));
  }
  page.node.set(PDFName.of('PieceInfo'), ctx.obj(info));
  page.node.set(PDFName.of('LastModified'), when);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

// ---------- telling our own files apart ----------

const WINDOW = 1 << 24, OVERLAP = 400;
const HASH = new RegExp(`/${MARKS}Hash\\s*\\(([0-9a-f]{64})\\)`);

// The native data streams of a PDF-wrapped .ai as stored, in order, and the
// hash our part gives, as { parts, hash }; parts is null if there are none.
function partsOf(buf) {
  const refs = new Map(), objects = new Map();
  let hash = null;
  for (let at = 0; at < buf.length; at += WINDOW) {
    const text = buf.toString('latin1', at, Math.min(buf.length, at + WINDOW + OVERLAP));
    for (const m of text.matchAll(/\/AIPrivateData(\d+)\s*(\d+)\s+\d+\s+R|(\d+)\s+\d+\s+obj\b/g)) {
      if (m[1]) refs.set(Number(m[1]), Number(m[2]));
      else if (!objects.has(Number(m[3]))) objects.set(Number(m[3]), at + m.index + m[0].length);
    }
    hash ||= HASH.exec(text)?.[1] || null;
  }
  if (!refs.size) return { parts: null, hash };
  const parts = [];
  for (const n of [...refs.keys()].sort((a, b) => a - b)) {
    const start = objects.get(refs.get(n));
    if (start === undefined) return { parts: null, hash };
    const head = buf.toString('latin1', start, Math.min(buf.length, start + 400));
    const open = head.indexOf('stream'), length = /\/Length\s+(\d+)/.exec(head.slice(0, open));
    if (open < 0 || !length) return { parts: null, hash };
    let from = start + open + 6;
    if (buf[from] === 13) from++;
    if (buf[from] === 10) from++;
    const size = Number(length[1]);
    if (from + size > buf.length) return { parts: null, hash };
    parts.push(buf.subarray(from, from + size));
  }
  return { parts, hash };
}

// Whether bytes are an .ai that we wrote and nothing has saved over since:
// our part is there and its hash matches the native data.
function isOwnAi(bytes) {
  try {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    const head = buf.toString('latin1', 0, 1024);
    if (head.startsWith('%!PS')) {
      // The part comes last: whichever of our marks is found latest.
      let at = -1, size = 0;
      for (const m of brand.marks) {
        const mark = `%${m}_Document: `, i = buf.lastIndexOf(mark);
        if (i > at) { at = i; size = mark.length; }
      }
      if (at < 0) return false;
      return hashParts([buf.subarray(0, at)]) === buf.toString('latin1', at + size, at + size + 64);
    }
    if (!head.includes('%PDF-')) return false;
    const { parts, hash } = partsOf(buf);
    return !!(parts && hash && hashParts(parts) === hash);
  } catch {
    return false;
  }
}

module.exports = { wrap, isOwnAi };
