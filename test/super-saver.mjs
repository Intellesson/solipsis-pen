// Super Saver: a tab put away becomes the file its document saves to
// (electron/stored-doc.js), and typed names become ones the system takes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { storedDocument, fileStem } = require('../electron/stored-doc.js');
const { writeAtomic } = require('../electron/write-file.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-saver-')), file = path.join(dir, 'a.doc');
const saved = async (pieces, opts) => {
  await writeAtomic(file, storedDocument(async (n) => (typeof pieces[n] === 'string' ? Buffer.from(pieces[n], 'utf8') : pieces[n])), opts);
  return fs.readFileSync(file, 'utf8');
};
try {
  const doc = { format: 'x', layers: [{ name: 'é–漢字😀', objects: [{ image: { ref: 'a1' } }, { ext: { brush: { ref: 'b-2' } } }, { text: { content: 'says "ref":"no"' } }] }], looks: { g: { opacity: 0.5 } } };
  const head = JSON.stringify({ v: 2, state: {}, history: null }), body = JSON.stringify(doc);
  const pictures = [{ a1: 'data:image/png;base64,AAAA', old: 'data:image/png;base64,ONLYUNDO', no: 'data:x' }, { 'b-2': 'data:image/jpeg;base64,BBBB' }];
  const pieces = [head, body, JSON.stringify({ strings: ['{"image":{"ref":"old"}}'] }), ...pictures.map((p) => JSON.stringify({ pictures: p }))];
  // The document, with the pictures it uses and no others.
  assert.deepEqual(JSON.parse(await saved(pieces)), { ...doc, assets: { a1: pictures[0].a1, 'b-2': pictures[1]['b-2'] } });
  // None at all.
  assert.equal(await saved([head, body]), body);

  // Damaged or missing pieces: refused, and the file there before is kept.
  fs.writeFileSync(file, 'kept');
  for (const bad of [[head], [head, null], [head, '[]'], [head, body.slice(0, -4)], [...pieces.slice(0, 4), null]]) {
    await assert.rejects(saved(bad), /damaged/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'kept');
  }
  assert.deepEqual(fs.readdirSync(dir), ['a.doc']);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

assert.equal(fileStem('Unit 5: "Story" / a\\b?'), 'Unit 5 Story a b');
assert.equal(fileStem('Cat.doc', 'doc'), 'Cat');
assert.equal(fileStem('..\\..\\evil'), '.. .. evil');
assert.equal(fileStem('trailing. . '), 'trailing');
assert.equal(fileStem('con'), '_con');
assert.equal(fileStem(' '), 'Untitled');
assert.equal(fileStem(undefined), 'Untitled');
assert.equal(fileStem('x'.repeat(500)).length, 120);
console.log('super-saver: ok');
