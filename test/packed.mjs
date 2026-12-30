// Compressed Saving: what electron/write-file.js writes, app/js/packed.js reads.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isPacked, unpacked } from '../app/js/packed.js';

const { writeAtomic } = createRequire(import.meta.url)('../electron/write-file.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-'));
const file = path.join(dir, 'a file.doc');
const read = () => new Uint8Array(fs.readFileSync(file));
const text = (bytes) => new TextDecoder().decode(bytes);
try {
  // In pieces, with letters of more than one byte; plain first.
  const pieces = ['{"format":"é–漢字😀"', `,"a":"${'xyz '.repeat(300000)}"`, '', '}'], whole = pieces.join('');
  await writeAtomic(file, pieces);
  assert.equal(text(read()), whole);
  assert.ok(!isPacked(read()));
  const plain = read();
  assert.equal(await unpacked(plain), plain);

  // Compressed, over the plain one: smaller, and the same when unpacked.
  await writeAtomic(file, pieces, { compress: true });
  const packed = read();
  assert.ok(isPacked(packed) && packed.length < plain.length / 10);
  let last = 0;
  assert.equal(text(await unpacked(packed, (done, total) => { assert.ok(done > last && total === plain.length); last = done; })), whole);
  assert.equal(last, plain.length);
  // From bytes that are part of a bigger buffer, as the page may get them.
  const inside = new Uint8Array(packed.length + 9);
  inside.set(packed, 7);
  assert.equal(text(await unpacked(inside.subarray(7, 7 + packed.length))), whole);

  // One string, and bytes.
  await writeAtomic(file, 'just this', { compress: true });
  assert.equal(text(await unpacked(read())), 'just this');
  await writeAtomic(file, new Uint8Array([1, 2, 3]));
  assert.deepEqual([...read()], [1, 2, 3]);

  // Damaged files are refused, never read as less than they were.
  const cut = packed.slice(0, packed.length - 500), changed = packed.slice(), longer = packed.slice();
  changed[changed.length >> 1] ^= 255;
  longer[longer.length - 4] ^= 1;
  for (const bad of [cut, changed, longer]) await assert.rejects(unpacked(bad), /damaged|too big/);
  // Stopped by step (Cancel).
  await assert.rejects(unpacked(packed, () => { throw new Error('stop'); }), /^Error: stop$/);

  // A save that fails leaves the file as it was and nothing beside it.
  await writeAtomic(file, 'kept');
  const bad = ['{', { toString() { throw new Error('no'); } }];
  for (const compress of [false, true]) await assert.rejects(writeAtomic(file, bad, { compress }), /no/);
  assert.equal(text(read()), 'kept');
  assert.deepEqual(fs.readdirSync(dir), ['a file.doc']);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('packed: ok');
