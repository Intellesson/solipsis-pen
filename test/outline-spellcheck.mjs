// Finding lettering among shapes (app/extensions/outline-spellcheck/letters.js):
// words set in fonts Windows ships are taken apart into outlines and put back
// into lines and words, with drawings beside them, whole or fused into one path;
// a letter misread once is put right by the others of its shape. The reading
// itself (electron/read-text.js) refuses what isn't a picture.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parse } from '../app/vendor/opentype.min.mjs';
import { piecesOf, linesOf, wordsOf, assign, vote, readWords, seam, lookalikes } from '../app/extensions/outline-spellcheck/letters.js';

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });

// Text as a path per letter: [{ id, char, nodes, subs, closed }].
function outlines(font, text, x, y, size, tracking = 0) {
  const out = [];
  for (const char of text) {
    const g = font.charToGlyph(char), subs = [];
    let cur = null;
    for (const c of g.getPath(x, y, size).commands) {
      if (c.type === 'M') subs.push(cur = [node(c.x, c.y)]);
      else if (c.type === 'Q' || c.type === 'C') {
        const a = cur.at(-1), n = node(c.x, c.y);
        [a.ox, a.oy] = c.type === 'C' ? [c.x1, c.y1] : [a.x + ((c.x1 - a.x) * 2) / 3, a.y + ((c.y1 - a.y) * 2) / 3];
        [n.ix, n.iy] = c.type === 'C' ? [c.x2, c.y2] : [c.x + ((c.x1 - c.x) * 2) / 3, c.y + ((c.y1 - c.y) * 2) / 3];
        cur.push(n);
      } else if (c.type === 'L') cur.push(node(c.x, c.y));
    }
    if (subs.length) out.push({ id: `${char}${out.length}`, char, nodes: subs.flat(), subs: subs.map((s) => ({ n: s.length, closed: true })), closed: true });
    x += (g.advanceWidth / font.unitsPerEm) * size + tracking;
  }
  return out;
}
const fuse = (list) => ({ id: 'one', nodes: list.flatMap((o) => o.nodes), subs: list.flatMap((o) => o.subs), closed: true });
const lengths = (line) => wordsOf(line).map(([a, b]) => b - a).join();
const blob = (x, y, r, n) => ({ id: `b${x}`, nodes: Array.from({ length: n }, (_, k) => node(x + Math.cos(k) * r, y + Math.sin(k * 1.7) * r)), closed: true });

let tried = 0;
for (const file of ['calibri.ttf', 'comic.ttf', 'arial.ttf', 'georgiai.ttf', 'times.ttf']) {
  const path = `C:/Windows/Fonts/${file}`;
  if (!existsSync(path)) continue;
  tried++;
  const b = readFileSync(path), font = parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const set = outlines(font, 'She saw nine kittens!', 40, 100, 24);
  const lines = linesOf(set.flatMap(piecesOf));
  check(lines.length === 1 && lines[0].letters.length === 18, `${file}: one line of 18 letters, dots and all (${lines.map((l) => l.letters.length)})`);
  check(lines[0] && lengths(lines[0]) === '3,3,4,8', `${file}: its words (${lines[0] && lengths(lines[0])})`);
  const one = linesOf(piecesOf(fuse(set)));
  check(one.length === 1 && lengths(one[0]) === '3,3,4,8', `${file}: the same fused into one path`);
  const twice = linesOf([...set, ...outlines(font, 'She saw nine kittens!', 40.3, 100.2, 24)].flatMap(piecesOf));
  check(twice.length === 1 && twice[0].letters.length === 18, `${file}: drawn twice over, it counts once`);
  const wide = linesOf(outlines(font, 'set apart', 40, 100, 24, 6).flatMap(piecesOf));
  check(wide.flatMap((l) => lengths(l).split(',')).join() === '3,5', `${file}: letters set apart (${wide.map(lengths)})`);
  const two = linesOf([...outlines(font, 'first line', 40, 100, 24), ...outlines(font, 'second line', 40, 130, 24)].flatMap(piecesOf));
  check(two.length === 2, `${file}: two lines stay two (${two.length})`);

  // Reading: one letter misread, one word not read letter by letter.
  const [line] = linesOf(outlines(font, 'nene nene nene', 40, 100, 24).flatMap(piecesOf)), w = wordsOf(line).map(([a, z]) => ({ x: line.letters[a].x, w: line.letters[z - 1].x + line.letters[z - 1].w - line.letters[a].x }));
  assign(line, [{ text: 'nene', ...w[0] }, { text: 'nenc', ...w[1] }, { text: 'mm', ...w[2] }]);
  check(readWords(line).map((q) => q.text).join(' ') === 'nene nenc mm' && !readWords(line)[2].clear, `${file}: what the reader said goes on the letters`);
  vote([line]);
  check(readWords(line).map((q) => q.text).join(' ') === 'nene nene nene' && readWords(line).every((q) => q.clear), `${file}: letters of one shape agree (${readWords(line).map((q) => q.text)})`);
  // A misspelling is its own shapes, so it stays.
  const [bad] = linesOf(outlines(font, 'nnee nene nene', 40, 100, 24).flatMap(piecesOf)), v = wordsOf(bad).map(([a, z]) => ({ x: bad.letters[a].x, w: bad.letters[z - 1].x + bad.letters[z - 1].w - bad.letters[a].x }));
  assign(bad, [{ text: 'nnee', ...v[0] }, { text: 'nene', ...v[1] }, { text: 'nene', ...v[2] }]);
  vote([bad]);
  check(readWords(bad)[0].text === 'nnee', `${file}: a misspelling isn't put right`);
  check(seam(line, line.letters.slice(0, 4)) === 0 && seam(line, line.letters.slice(2, 6)) === 2, `${file}: a space inside is found, and none where there is none`);
}
check(linesOf([blob(10, 10, 9, 7), blob(60, 40, 22, 9), blob(130, 90, 14, 5)].flatMap(piecesOf)).length === 0, 'scattered drawings are no lettering');
check(lookalikes('lllness').includes('Illness') && !lookalikes('cat').length, 'what looks the same');

const { read } = createRequire(import.meta.url)('../electron/read-text.js');
check(await read(new Uint8Array(40), 'en-GB') === null && await read('x', 'en-GB') === null && await read(new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Array(30).fill(0)]), '"; x') === null, 'only a PNG and a language\'s tag are read');

if (failures.length) {
  console.error(`outline spellcheck: ${failures.length} failed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(`outline spellcheck: all passed (${tried} fonts)`);
