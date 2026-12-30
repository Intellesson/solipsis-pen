// The official extension library (electron/ext-library.js), from a pretend
// GitHub: what the list may say, that only what was approved is taken, and
// putting a package into it (tools/library-add.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLibrary, cleanList } = require('../electron/ext-library.js'), { pack } = require('../electron/ext-package.js'), { add } = require('../tools/library-add.js'), brand = require('../electron/brand.js');
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-library-')), repo = path.join(top, 'repo'), folder = path.join(repo, brand.library.folder);
const file = (name, extensions) => { const f = path.join(top, name); fs.writeFileSync(f, pack(extensions.map(([id, more = {}, code = 'export function activate() {}']) => ({ id, files: [{ path: 'extension.json', bytes: Buffer.from(JSON.stringify({ id, name: `The ${id}`, version: '1.2.0', author: 'Someone Else', description: 'Does it.', icon: 'icon.svg', category: 'Drawing', ...more })) }, { path: 'index.js', bytes: Buffer.from(code) }, { path: 'icon.svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') }] })))); return f; };
const server = http.createServer((q, a) => { try { a.end(fs.readFileSync(path.join(folder, path.basename(q.url)))); } catch { a.statusCode = 404; a.end(); } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`, lib = () => createLibrary(base);

try {
  assert.ok(/^[\w.-]+\/[\w.-]+$/.test(brand.library.repo) && /^[a-z]+$/.test(brand.library.folder));
  assert.deepEqual(await lib().list(), [], 'none before there is a list');

  // Put in, listed, and the same bytes come out.
  const one = file('one.x', [['wavy-lines'], ['wavy-parts']]);
  add(one, repo);
  add(file('two.x', [['a-dots']]), repo);
  let list = await lib().list();
  assert.deepEqual(list.map((e) => [e.id, e.version, e.category, e.with]), [['a-dots', '1.2.0', 'Drawing', []], ['wavy-lines', '1.2.0', 'Drawing', ['wavy-parts']]]);
  assert.equal(list[0].author, 'Someone Else');
  assert.match(list[0].icon, /^data:image\/svg\+xml;base64,/);
  assert.ok((await lib().get('wavy-lines')).bytes.equals(fs.readFileSync(one)));
  add(file('one-b.x', [['wavy-lines', { version: '1.3.0' }]]), repo);
  list = await lib().list();
  assert.deepEqual(list.map((e) => e.version), ['1.2.0', '1.3.0'], 'a newer one takes its place');

  // Kept out: core ones, and what the scan is sure of.
  assert.throws(() => add(file('c.x', [['mini-map']]), repo), /core/);
  assert.throws(() => add(file('n.x', [['no-name', { author: ' ' }]]), repo), /who made it/);
  assert.throws(() => add(file('k.x', [['has-key', {}, `const k = 'ghp_${'a'.repeat(36)}';`]]), repo), /password or key/);

  // Changed since it was approved: not taken, whether as long or longer.
  const at = path.join(folder, `a-dots.${brand.packExt}`), good = fs.readFileSync(at), bad = Buffer.from(good);
  bad[bad.length - 9] ^= 1;
  for (const b of [bad, Buffer.concat([good, good]), good.subarray(0, 40)]) { fs.writeFileSync(at, b); await assert.rejects(lib().get('a-dots'), (e) => e.plain === true); }
  fs.rmSync(at);
  await assert.rejects(lib().get('a-dots'), /no longer/);
  await assert.rejects(lib().get('nothing'), /no longer/);

  // A list from anywhere: only what is right is kept.
  const ok = list[0], v = (extensions) => cleanList({ format: 'extension-library', version: 1, extensions });
  for (const more of [{ id: '../x' }, { file: '../../x.zip' }, { file: 'https://x.y/z.js' }, { sha256: 'x' }, { size: 1e12 }, { size: -1 }, { version: 'new' }]) assert.equal(v([{ ...ok, ...more }]).length, 0, JSON.stringify(more));
  assert.equal(v([ok, ok, null, 4]).length, 1);
  assert.equal(v([{ ...ok, icon: 'https://x.y/seen.png' }])[0].icon, '', 'no picture from elsewhere');
  assert.throws(() => cleanList({ format: 'extension-library', version: 2, extensions: [] }), /newer/);
  assert.throws(() => cleanList([]), (e) => e.plain === true);
  await assert.rejects(createLibrary('http://127.0.0.1:1/').list(), /online/);
  console.log('ext-library: all passed');
} finally { server.close(); fs.rmSync(top, { recursive: true, force: true }); }
