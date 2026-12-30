// Pages counted without opening a file (electron/peek.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { peekPages } = require('../electron/peek.js');
const { PDFDocument } = require('pdf-lib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-'));
const put = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
try {
  const boards = Array.from({ length: 300 }, (_, i) => ({ id: `b${i}`, name: `Page "${i}] é`, x: 0, ...(i === 0 && { section: { start: 106, style: '1', prefix: '' } }), ...(i === 299 && { overflow: true }) }));
  const text = JSON.stringify({ format: 'x', version: 2, artboards: boards, layers: [{ objects: ['y'.repeat(300000)] }] });
  for (const f of [put('a', text), put('b', zlib.gzipSync(text))]) {
    const r = await peekPages(f);
    assert.equal(r.boards.length, 300);
    assert.equal(r.boards[7].name, 'Page "7] é');
    assert.deepEqual(r.boards[0].section, { start: 106, style: '1', prefix: '' });
    assert.equal(r.boards[299].overflow, true);
  }
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 7; i++) pdf.addPage();
  assert.deepEqual(await peekPages(put('c', await pdf.save({ useObjectStreams: false }))), { count: 7 });
  // A tree of trees: the root's count, not a branch's.
  assert.deepEqual(await peekPages(put('d', '%PDF-1.6\n4 0 obj<</Count 5/Kids[5 0 R]/Parent 3 0 R/Type/Pages>>endobj 3 0 obj<</Count 22/Kids[4 0 R]/Type/Pages>>endobj')), { count: 22 });
  assert.equal(await peekPages(put('e', 'hello')), null);
  assert.equal(await peekPages(put('f', '{"format":"x","artboards":[{"id"')), null);
  assert.equal(await peekPages(put('g', zlib.gzipSync(text).subarray(0, 40))), null);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('peek: all good');
