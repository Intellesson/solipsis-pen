// Reads a document's outlined type and checks its words. The lettering
// (letters.js) is drawn again by itself, black on white and all one size, line
// under line on sheets, whatever its colours and whatever is behind it; the
// system's text reader reads the sheets (bridge.readText, offline), and the
// words go to the system's spell checker. Lines it had trouble with, and words
// that aren't known, are read once more at another size before anything is said
// about them.

import { eachObject } from '/js/doc.js';
import { pathData } from '/js/geometry.js';
import * as loading from '/js/loading.js';
import { piecesOf, linesOf, assign, vote, readWords, lookalikes, seam, union } from './letters.js';
import { wordsIn } from '/ext/spelling/words.js';

const WIDE = 2400, TALL = 2400, EDGE = 24;

// Every line of lettering in doc: [{ board, letters, h, ...box }].
export async function findLines(doc, from = 0, to = 1) {
  const list = [...eachObject(doc)], piles = new Map(doc.artboards.map((b) => [b, []])), loose = [];
  for (let i = 0; i < list.length; i++) {
    if (i % 200 === 0) await loading.measure('Finding the lettering', from, to, i, list.length);
    const [o, layer] = list[i];
    if (!o.visible || !layer.visible || o.text || o.image || o.mesh || o.clip || o.mask || !o.nodes.length) continue;
    if ((o.fill === 'none' || !o.fill) && (o.stroke === 'none' || !o.stroke)) continue;
    // Open lines without a fill are drawing, not letters.
    if (o.fill === 'none' && !(o.subs ? o.subs.every((s) => s.closed) : o.closed)) continue;
    for (const p of piecesOf(o)) {
      const x = p.x + p.w / 2, y = p.y + p.h / 2;
      const board = doc.artboards.find((b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height);
      (board ? piles.get(board) : loose).push(p);
    }
  }
  const out = [];
  for (const [board, pieces] of [...piles, [null, loose]]) {
    for (const line of linesOf(pieces)) out.push(Object.assign(line, { board }));
    await loading.breathe();
  }
  return out;
}

// Reads strips ([{ letters, h, line }]) with letters px pixels high, giving each
// line what was read. Sheets are filled one line under another.
async function read(strips, px, language, tell) {
  const sheets = [];
  let sheet = null;
  for (const s of strips) {
    const b = union(s.letters), k = Math.min(px / s.h, (WIDE - 2 * EDGE) / b.w), tall = b.h * k + px * 1.6;
    if (!sheet || sheet.h + tall > TALL) sheets.push(sheet = { h: EDGE, w: 0, strips: [] });
    sheet.strips.push({ ...s, b, k, y: sheet.h + px * 0.8, top: sheet.h, bottom: sheet.h + tall });
    sheet.h += tall;
    sheet.w = Math.max(sheet.w, b.w * k + 2 * EDGE);
  }
  for (let i = 0; i < sheets.length; i++) {
    await tell(i, sheets.length);
    const { w, h, strips: on } = sheets[i];
    const canvas = new OffscreenCanvas(Math.max(200, Math.ceil(w)), Math.max(100, Math.ceil(h + EDGE))), g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    for (const s of on) {
      g.setTransform(s.k, 0, 0, s.k, EDGE - s.b.x * s.k, s.y - s.b.y * s.k);
      drawLetters(g, s.letters);
    }
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    const said = await window.bridge.readText.read(png, language);
    if (!said) throw new Error('The text reader didn\'t answer.');
    // Its boxes are measured on the picture as it straightened it.
    const a = (said.angle * Math.PI) / 180, cx = canvas.width / 2, cy = canvas.height / 2;
    const by = new Map();
    for (const word of said.words) {
      const mx = word.x + word.w / 2 - cx, my = word.y + word.h / 2 - cy;
      const x = cx + mx * Math.cos(a) - my * Math.sin(a), y = cy + mx * Math.sin(a) + my * Math.cos(a);
      const s = on.find((q) => y >= q.top && y < q.bottom);
      if (!s) continue;
      if (!by.has(s)) by.set(s, []);
      by.get(s).push({ text: word.t, x: (x - word.w / 2 - EDGE) / s.k + s.b.x, w: word.w / s.k });
    }
    for (const [s, words] of by) assign({ letters: s.letters, h: s.h }, words);
  }
}

export function drawLetters(g, letters) {
  for (const l of letters) {
    for (const p of l.pieces) {
      const d = p.subs.map((s) => pathData({ nodes: s.nodes, closed: true })).join('');
      g.fill(new Path2D(d), p.rule === 'evenodd' ? 'evenodd' : 'nonzero');
    }
  }
}

// The words in what was read, each with the letters it covers.
function tokens(word) {
  if (!word.text) return [];
  return wordsIn(word.text).map((t) => {
    const letters = word.clear ? word.letters.slice([...word.text.slice(0, t.from)].length, [...word.text.slice(0, t.to)].length) : word.letters;
    return { word: t.word.replace(/’/g, "'"), letters, clear: word.clear, ...union(letters) };
  });
}

// Which of the words the checker doesn't know, whatever they could look like.
async function unknown(words, language) {
  const spell = window.bridge.spell, list = [...new Set(words)], bad = new Set();
  for (let i = 0; i < list.length; i += 2000) for (const w of await spell.check(list.slice(i, i + 2000), language)) bad.add(w);
  const others = new Map([...bad].map((w) => [w, lookalikes(w)]).filter(([, l]) => l.length));
  if (others.size) {
    const wrong = new Set(await spell.check([...new Set([...others.values()].flat())].slice(0, 5000), language));
    for (const [w, l] of others) if (l.some((o) => !wrong.has(o))) bad.delete(w);
  }
  return bad;
}

// Checks doc: { read, found: [{ word, clear, letters, board, ...box }], unread, lines }.
// read counts the words read, unread the stretches of lettering nothing could
// be made of. known(word) says a word is to be let by.
export async function checkOutlines(doc, { language, reader, known = () => false }) {
  const lines = await findLines(doc, 0, 0.2);
  if (!lines.length) return { read: 0, found: [], unread: 0 };
  const strips = lines.map((l) => ({ letters: l.letters, h: l.h }));
  await read(strips, 26, reader, (i, n) => loading.measure('Reading the lettering', 0.2, 0.75, i, n));
  vote(lines);
  const words = () => lines.flatMap((line) => readWords(line).map((w) => ({ ...w, line })));
  const wrong = async (list) => {
    const all = list.flatMap((w) => tokens(w).map((t) => ({ ...t, from: w })));
    const bad = await unknown(all.map((t) => t.word), language);
    const left = all.filter((t) => bad.has(t.word) && !known(t.word));
    // Two words with something leaning over the space between them: if either
    // half is a word, they are taken for two.
    const pairs = new Map();
    for (const t of left) {
      const at = t.clear && [...t.word].length === t.letters.length ? seam(t.from.line, t.letters) : 0;
      if (at > 1 && at < t.letters.length - 1) pairs.set(t, [[0, at], [at]].map(([a, b]) => { const letters = t.letters.slice(a, b); return { ...t, ...union(letters), letters, word: [...t.word].slice(a, b).join('') }; }));
    }
    const not = pairs.size ? await unknown([...pairs.values()].flat().map((t) => t.word), language) : null;
    return { all, bad: left.flatMap((t) => { const two = pairs.get(t)?.filter((p) => not.has(p.word)); return two && two.length < 2 ? two.filter((p) => !known(p.word)) : [t]; }) };
  };
  const first = await wrong(words());
  // Once more for what wasn't read, or not letter by letter, or isn't known.
  const again = new Set([...words().filter((w) => !w.clear), ...first.bad.map((t) => t.from)].map((w) => w.line));
  const before = new Map([...again].flatMap((line) => line.letters.map((l) => [l, l.read])));
  if (again.size) {
    await read([...again].map((l) => ({ letters: l.letters, h: l.h })), 40, reader, (i, n) => loading.measure('Reading again', 0.75, 0.97, i, n));
    // A letter read two ways isn't clear, unless its shape has settled it.
    for (const [l, was] of before) {
      if (was && l.sure) { l.read = was; delete l.shared; }
      else if (was && l.read && was.toLowerCase() !== l.read.toLowerCase()) l.doubt = was;
      else if (was && !l.read) { l.read = was; delete l.shared; }
    }
    vote(lines);
  }
  const last = words(), { all, bad } = await wrong(last);
  const found = [];
  for (const t of bad) {
    const doubted = t.clear && t.letters.some((l) => l.doubt && !l.sure);
    // As first read, is it a word? Then it is the reading that is in doubt.
    if (doubted) {
      const other = t.letters.map((l) => l.doubt || l.read).join('');
      if (!(await unknown([other], language)).size) continue;
    }
    found.push({ word: t.word, clear: t.clear && !doubted, letters: t.letters, board: t.from.line.board, x: t.x, y: t.y, w: t.w, h: t.h });
  }
  // Shapes in a line with nothing readable at all are taken for a drawing.
  const lettering = new Set(all.filter((t) => t.clear && t.word.length > 2).map((t) => t.from.line));
  return { read: all.length, found, unread: last.filter((w) => w.text === null && w.letters.length > 1 && lettering.has(w.line)).length, lines };
}
