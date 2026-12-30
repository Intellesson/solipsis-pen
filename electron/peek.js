// How many pages a file has, read from the file without opening it, for the
// lists of documents not loaded yet (Page List). Our own documents start with
// their artboards, so the first part of the file is enough, compressed or not;
// an .ai or a PDF says how many pages it has in its page tree, near one end of
// the file. test/peek.mjs runs this without Electron.
//
// Resolves { boards: [{ id, name, parent, overflow, section }] } for our own,
// { count } for the others, null when the file doesn't say.

const fs = require('fs');
const zlib = require('zlib');

const PART = 4 * 1048576;     // of an .ai or PDF, from either end
const FIRST = 8 * 1048576;    // of our own, unpacked, looking for the artboards
const MOST = 10000;

function readAt(file, start, length) {
  return new Promise((resolve, reject) => {
    const parts = [];
    fs.createReadStream(file, { start, end: start + length - 1 }).on('data', (b) => parts.push(b)).on('error', reject).on('end', () => resolve(Buffer.concat(parts)));
  });
}

// The array after "artboards": in the start of our document's text, or null
// while it isn't all there.
function boardsIn(text) {
  const at = /"artboards"\s*:\s*\[/.exec(text);
  if (!at) return null;
  const from = at.index + at[0].length - 1;
  let depth = 0, quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && !--depth) return JSON.parse(text.slice(from, i + 1));
  }
  return null;
}

function ownBoards(file, packed) {
  return new Promise((resolve) => {
    const src = fs.createReadStream(file), out = packed ? src.pipe(zlib.createGunzip()) : src;
    const parts = [];
    let size = 0, done = false;
    const end = (v) => { if (done) return; done = true; src.destroy(); out.destroy(); resolve(v); };
    const look = () => { try { return boardsIn(Buffer.concat(parts).toString('utf8')); } catch { return null; } };
    let next = 65536;
    out.on('data', (b) => {
      if (done) return;
      parts.push(b);
      size += b.length;
      if (size < next) return;
      next = size * 2;
      const found = look();
      if (found || size > FIRST) end(found);
    });
    out.on('end', () => end(look()));
    out.on('error', () => end(null));
    src.on('error', () => end(null));
  });
}

// The page tree's root: a /Pages dictionary with no /Parent.
function countIn(bytes) {
  const text = bytes.toString('latin1');
  for (let i = text.search(/\/Type\s*\/Pages\b/); i >= 0;) {
    const from = text.lastIndexOf('<<', i), to = text.indexOf('>>', i), dict = from >= 0 && to >= 0 ? text.slice(from, to) : '';
    const n = /\/Count\s+(\d+)/.exec(dict);
    if (n && !/\/Parent\b/.test(dict)) return Number(n[1]);
    const next = text.slice(i + 6).search(/\/Type\s*\/Pages\b/);
    i = next < 0 ? -1 : i + 6 + next;
  }
  return 0;
}

async function peekPages(file) {
  const { size } = await fs.promises.stat(file), head = await readAt(file, 0, 1024);
  const packed = head[0] === 0x1f && head[1] === 0x8b;
  if (packed || /^\s*\{/.test(head.toString('latin1'))) {
    const boards = await ownBoards(file, packed);
    if (!Array.isArray(boards)) return null;
    return {
      boards: boards.slice(0, MOST).filter((b) => b && typeof b === 'object').map((b) => ({
        id: String(b.id ?? '').slice(0, 100), name: String(b.name ?? '').slice(0, 200), parent: !!b.parent, overflow: !!b.overflow,
        ...(b.section && typeof b.section === 'object' && { section: { start: Math.max(1, Math.round(Number(b.section.start)) || 1), style: String(b.section.style ?? '1').slice(0, 4), prefix: String(b.section.prefix ?? '').slice(0, 40) } }),
      })),
    };
  }
  if (!head.includes('%PDF-')) return null;
  let count = countIn(await readAt(file, 0, Math.min(PART, size)));
  if (!count && size > PART) count = countIn(await readAt(file, size - PART, PART));
  return count ? { count: Math.min(count, MOST) } : null;
}

module.exports = { peekPages };
