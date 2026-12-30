// Shrink Originals: which pictures are oversized (oversized.js) and the backup
// made before they are resized (electron/backup.js).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { usesOf, planFor, isWorth, sizeText } from '../app/extensions/shrink-originals/oversized.js';

const { backUp } = createRequire(import.meta.url)('../electron/backup.js');

const be = (n, k) => Array.from({ length: k }, (_, i) => (n >> (8 * (k - 1 - i))) & 255);
const png = (w, h, more = 0) => `data:image/png;base64,${Buffer.from([0x89, 80, 78, 71, 13, 10, 26, 10, ...be(13, 4), 73, 72, 68, 82, ...be(w, 4), ...be(h, 4), 8, 6, 0, 0, 0, ...new Array(12 + more).fill(0)]).toString('base64')}`;
const jpeg = (w, h, more = 0) => `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, ...be(h, 2), ...be(w, 2), 3, ...new Array(40 + more).fill(0)]).toString('base64')}`;

// The largest a picture is used counts, turned ones by their length; pictures
// of tracings, and those extension data names, are left alone.
const obj = (id, ref, w, h, more) => ({ id, image: { ref, m: [w, 0, 0, h, 0, 0] }, ...more });
const uses = usesOf({ ext: { symbols: [{ art: [{ image: { ref: 'sym' } }] }] }, layers: [
  { objects: [obj('a', 'one', 100, 50), obj('b', 'one', 40, 80), { id: 'c', image: { ref: 'turned', m: [0, 30, -40, 0, 0, 0] } }, { id: 'n' }] },
  { objects: [obj('d', 'traced', 10, 10, { trace: {} }), obj('e', 'sym', 10, 10), obj('f', 'brush', 10, 10), { id: 'g', ext: { brush: { ref: 'brush' } } }] },
] });
assert.deepEqual([...uses.keys()], ['one', 'turned']);
assert.deepEqual(uses.get('one'), { w: 100, h: 80, ids: ['a', 'b'], name: 'Image' });
assert.deepEqual([uses.get('turned').w, uses.get('turned').h], [30, 40]);

const inch = { w: 72, h: 72 };
assert.deepEqual(planFor(jpeg(600, 600), inch), { from: [600, 600], to: [300, 300], jpeg: false });
assert.equal(planFor(jpeg(440, 440), inch), null);
assert.equal(planFor(jpeg(600, 600), inch, { ppi: 0 }), null);
assert.deepEqual(planFor(png(300, 300, 200000), inch), { from: [300, 300], to: [300, 300], jpeg: true });
assert.equal(planFor(png(300, 300, 200000), inch, { jpeg: false }), null);
assert.equal(planFor(jpeg(300, 300, 200000), inch), null);
assert.equal(planFor('data:image/png;base64,AAAA', inch), null);
assert.ok(isWorth(100, 75) && !isWorth(100, 76));
assert.deepEqual([12, 45600, 1234567, 45600000, 1360000000].map(sizeText), ['1 KB', '46 KB', '1.2 MB', '46 MB', '1.36 GB']);

// The backup: whole, beside the file, and never over an earlier one.
const dir = mkdtempSync(path.join(tmpdir(), 'shrink-test-'));
try {
  const file = path.join(dir, 'Unit 4.doc');
  writeFileSync(file, 'first');
  const a = await backUp(file);
  writeFileSync(file, 'second');
  const b = await backUp(file);
  assert.deepEqual(readdirSync(path.join(dir, 'Originals')).sort(), ['Unit 4 2.doc', 'Unit 4.doc']);
  assert.deepEqual([readFileSync(a, 'utf8'), readFileSync(b, 'utf8'), readFileSync(file, 'utf8')], ['first', 'second', 'second']);
  await assert.rejects(backUp(path.join(dir, 'gone.doc')));
  // Originals can't be made: nothing is quietly skipped.
  writeFileSync(path.join(a, '..', '..', 'plain'), '');
  await assert.rejects(backUp(path.join(dir, 'plain', 'x.doc')));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log('shrink: ok');
