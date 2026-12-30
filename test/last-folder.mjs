// The system's windows open in the folder used last, one for opening and one
// for saving, also after a restart (electron/last-folder.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), root = fs.mkdtempSync(path.join(os.tmpdir(), 'last-folder-'));
const at = (n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };
const home = at('Documents'), dir = at('data'), A = at('a'), B = at('b'), C = at('c');
let asked, answer;
// As the app starts: nothing in memory from before.
function app() {
  const file = require.resolve('../electron/last-folder.js'); delete require.cache[file];
  const dialog = { showOpenDialog: async (...a) => { asked = a.at(-1); return answer ? { canceled: false, filePaths: [answer] } : { canceled: true, filePaths: [] }; }, showSaveDialog: async (...a) => { asked = a.at(-1); return answer ? { canceled: false, filePath: answer } : { canceled: true, filePath: '' }; } };
  const folders = require(file); folders.remember(dialog, { dir, home });
  const run = (how) => async (opts, gives) => { answer = gives; await dialog[how]({}, opts); return asked.defaultPath; };
  return { folders, open: run('showOpenDialog'), save: run('showSaveDialog') };
}
try {
  let a = app();
  assert.equal(await a.open({}), home, 'Documents at first');
  assert.equal(await a.save({ defaultPath: 'one.txt' }), path.join(home, 'one.txt'));
  assert.equal(await a.open({}, path.join(A, 'x.txt')), home);
  assert.equal(await a.open({}), A, 'where the last was opened');
  assert.equal(await a.save({ defaultPath: 'one.txt' }), path.join(A, 'one.txt'), 'nothing saved yet: beside what was opened');
  await a.save({ defaultPath: 'one.txt' }, path.join(B, 'one.txt'));
  a = app();
  assert.equal(await a.open({}), A, 'each its own, after a restart');
  assert.equal(await a.save({ defaultPath: 'two.txt' }), path.join(B, 'two.txt'));
  assert.equal(await a.save({ defaultPath: path.join(home, 'pack.x') }), path.join(B, 'pack.x'), 'Documents is no folder of its own');
  assert.equal(await a.save({ defaultPath: path.join(C, 'z.txt') }), path.join(C, 'z.txt'), 'one given is kept to');
  assert.equal(await a.save({ defaultPath: 'two.txt' }), path.join(B, 'two.txt'), 'and calling it off changes nothing');
  assert.equal(await a.open({ defaultPath: C }, path.join(C, 'editor.exe')), C);
  assert.equal(await a.open({}), A, 'nor does an open with a folder of its own');
  // A folder to write in is a save; one to read is an open.
  assert.equal(await a.open({ properties: ['openDirectory', 'createDirectory'] }, C), B);
  assert.equal(await a.save({ defaultPath: 'n.txt' }), path.join(C, 'n.txt'));
  assert.equal(await a.open({ properties: ['openDirectory'] }, B), A);
  assert.equal(await a.open({}), B);
  // Kept apart from the rest.
  assert.equal(await a.open({ place: 'brushes', defaultPath: C }, path.join(A, 'b.abr')), C);
  assert.equal(asked.place, undefined);
  assert.equal(await a.open({ place: 'brushes', defaultPath: C }), A);
  assert.equal(await a.open({}), B);
  // Downloads.
  const session = new EventEmitter(), item = Object.assign(new EventEmitter(), { getFilename: () => 'd.zip', setSaveDialogOptions(o) { this.o = o; }, getSavePath: () => path.join(A, 'd.zip') });
  a.folders.downloads(session); session.emit('will-download', {}, item);
  assert.equal(item.o.defaultPath, path.join(C, 'd.zip'));
  item.emit('done', {}, 'completed');
  assert.equal(await a.save({ defaultPath: 'e.txt' }), path.join(A, 'e.txt'));
  // A folder that has gone, and a damaged file.
  fs.rmSync(B, { recursive: true });
  assert.equal(await a.open({}), A);
  fs.writeFileSync(path.join(dir, 'folders.json'), 'x');
  assert.equal(await app().open({}), home);
  assert.deepEqual(fs.readdirSync(dir), ['folders.json']);
  console.log('ok   the last folders are remembered');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
