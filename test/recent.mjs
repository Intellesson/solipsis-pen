// The files Projects lists: those opened, and ours that lie beside them.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recent-')), data = path.join(dir, 'data'), work = path.join(dir, 'work');
fs.mkdirSync(data); fs.mkdirSync(work);
const load = Module._load; Module._load = (name, ...rest) => (name === 'electron' ? { app: { getPath: () => data, addRecentDocument() {}, clearRecentDocuments() {} } } : load(name, ...rest));
const need = createRequire(import.meta.url), recent = need('../electron/recent.js'), { ext } = need('../electron/brand.js');
const f = (n) => path.join(work, n), names = async (near) => (await recent.list(near)).map((x) => x.name).sort().join();
try {
  for (const n of [`a.${ext}`, `b.${ext}`, 'notes.txt', `~c.${ext}`]) fs.writeFileSync(f(n), '{}');
  fs.mkdirSync(f(`folder.${ext}`));
  assert.equal(await names(true), ''); assert.equal(await recent.has(f(`b.${ext}`)), false);
  await recent.add(f(`a.${ext}`));
  assert.equal(await names(), `a.${ext}`); assert.equal(await names(true), `a.${ext},b.${ext}`);
  assert.equal(await recent.has(f(`b.${ext}`)), true); assert.equal(await recent.has(f('notes.txt')), false);
  await recent.remove(f(`b.${ext}`)); assert.equal(await names(true), `a.${ext}`); assert.equal(await recent.has(f(`b.${ext}`)), false);
  await recent.add(f(`b.${ext}`)); assert.equal(await names(), `a.${ext},b.${ext}`);
  await recent.remove(f(`a.${ext}`)); assert.equal(await names(true), `b.${ext}`);
  await recent.clear(); assert.equal(await names(true), '');
  console.log('recent files: all passed');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
