// Text wrap's obstacles (app/js/obstacles.js) and the spell checker's words
// (app/extensions/spelling/words.js).
import { extentIn, freeSpans } from '../app/js/obstacles.js';
import { wordsIn, placesOf } from '../app/extensions/spelling/words.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };
const same = (a, b) => JSON.stringify(a.map((s) => s.map((v) => Math.round(v * 1000) / 1000))) === JSON.stringify(b);

const square = [[[40, 40], [60, 40], [60, 60], [40, 60]]];
const diamond = [[[50, 0], [100, 50], [50, 100], [0, 50]]];
check(JSON.stringify(extentIn(square, 0, 10)) === 'null', 'a band above the square meets nothing');
check(JSON.stringify(extentIn(square, 50, 55)) === '[40,60]', 'a band through the square covers its width');
check(JSON.stringify(extentIn(square, 30, 45)) === '[40,60]', 'a band over its top edge too');
check(JSON.stringify(extentIn(square, 0, 100)) === '[40,60]', 'a band taller than it');
check(JSON.stringify(extentIn(diamond, 10, 20)) === '[30,70]', 'a slanted outline covers its widest part in the band');

const line = [[0, 100]];
check(same(freeSpans(line, [], 0, 10), [[0, 100]]), 'nothing in the way leaves the line as it was');
check(same(freeSpans(line, [{ polys: square, offset: 0 }], 0, 10), [[0, 100]]), 'an obstacle elsewhere leaves it');
check(same(freeSpans(line, [{ polys: square, offset: 0 }], 45, 55), [[0, 40], [60, 100]]), 'an obstacle in the middle leaves both sides');
check(same(freeSpans(line, [{ polys: square, offset: 5 }], 45, 55), [[0, 35], [65, 100]]), 'offset widens it');
check(same(freeSpans(line, [{ polys: square, offset: 5 }], 30, 36), [[0, 35], [65, 100]]), 'offset reaches lines above it');
check(same(freeSpans(line, [{ polys: [[[-10, 0], [50, 0], [50, 100], [-10, 100]]], offset: 0 }], 45, 55), [[50, 100]]), 'one over the left edge leaves the right');
check(same(freeSpans(line, [{ polys: square, offset: 0, invert: true }], 45, 55), [[40, 60]]), 'inverted keeps the line inside');
check(same(freeSpans(line, [{ polys: square, offset: 4, invert: true }], 45, 55), [[44, 56]]), 'inverted offset insets it');
check(same(freeSpans(line, [{ polys: square, offset: 0, invert: true }], 0, 10), []), 'inverted leaves no room outside it');
check(same(freeSpans([[0, 30], [50, 100]], [{ polys: square, offset: 0 }], 45, 55), [[0, 30], [60, 100]]), 'cuts every stretch');

check(JSON.stringify(wordsIn("Don't  stop, B2B a file_name naïve—über")) === JSON.stringify([
  { from: 0, to: 5, word: "Don't" }, { from: 7, to: 11, word: 'stop' }, { from: 29, to: 34, word: 'naïve' }, { from: 35, to: 39, word: 'über' },
]), 'words: apostrophes inside, no codes, no single letters');
check(JSON.stringify(placesOf('teh cat teh tehs', 'teh')) === JSON.stringify([{ from: 0, to: 3, word: 'teh' }, { from: 8, to: 11, word: 'teh' }]), 'whole words only');

if (failed) { console.error(`${failed} text wrap check(s) failed`); process.exit(1); }
// Sounds between slashes aren't words; words either side of one are.
check(wordsIn('Say /oa/ and /th/. he/she/they').map((w) => w.word).join() === 'Say,and,he,she,they', 'sounds between slashes are not words');
console.log('text-wrap: ok');
