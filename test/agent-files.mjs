// Codex's file tools (electron/agent-files.js): what they read and change, and
// that nothing outside their folders is reached.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const { run, TOOLS, NAMES } = createRequire(import.meta.url)('../electron/agent-files.js');
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-files-'));
const work = path.join(top, 'work'), app = path.join(top, 'app'), other = path.join(top, 'other');
for (const d of [work, app, other, path.join(work, '.git')]) fs.mkdirSync(d);
fs.writeFileSync(path.join(app, 'main.js'), 'one\ntwo\nthree\n');
fs.writeFileSync(path.join(other, 'secret.txt'), 'secret');
fs.writeFileSync(path.join(work, '.git', 'config'), 'x');
fs.writeFileSync(path.join(work, 'crlf.txt'), 'a\r\nb\r\n');
const asked = [];
let answer = null;
const go = (name, input) => run(name, input, { dirs: [work, app], allow: async (kind, args) => { asked.push([kind, path.relative(work, args.file_path)]); return answer; } });

try {
  assert.equal(NAMES.size, TOOLS.length);
  await go('write_file', { path: 'extensions/a/index.js', content: 'let a = 1;\n' });
  assert.equal(fs.readFileSync(path.join(work, 'extensions/a/index.js'), 'utf8'), 'let a = 1;\n');
  assert.deepEqual(asked.pop(), ['Write', path.join('extensions', 'a', 'index.js')]);
  await go('edit_file', { path: 'extensions/a/index.js', old_text: '1', new_text: '$&2' });
  assert.equal(await go('read_file', { path: 'extensions/a/index.js' }), '1\tlet a = $&2;\n2\t\n');
  await go('edit_file', { path: 'crlf.txt', old_text: 'a\nb', new_text: 'c\nd' });
  assert.equal(fs.readFileSync(path.join(work, 'crlf.txt'), 'utf8'), 'c\r\nd\r\n');
  await assert.rejects(go('edit_file', { path: 'crlf.txt', old_text: 'zzz', new_text: '' }), /isn't in the file/);

  assert.match(await go('read_file', { path: path.join(app, 'main.js'), offset: 2, limit: 1 }), /^2\ttwo\n\(4 lines/);
  assert.match(await go('search_files', { text: 'three', path: app }), /main\.js:3: three/);
  assert.equal(await go('list_files', { match: 'EXT' }), 'extensions/a/index.js');
  assert.doesNotMatch(await go('list_files', {}), /\.git/);

  // Not outside, not by .., not the history, not through a link.
  for (const p of [path.join(other, 'secret.txt'), '../other/secret.txt', '.git/config']) await assert.rejects(go('read_file', { path: p }), /Only files/);
  try { fs.symlinkSync(other, path.join(work, 'link'), 'junction'); } catch { /* not allowed here */ }
  if (fs.existsSync(path.join(work, 'link'))) await assert.rejects(go('read_file', { path: 'link/secret.txt' }), /Only files/);

  // Refused: nothing is written.
  answer = 'The user declined this change.';
  await assert.rejects(go('write_file', { path: 'no/new.js', content: 'x' }), /declined/);
  assert.equal(fs.existsSync(path.join(work, 'no')), false);
  await assert.rejects(go('delete_file', { path: 'crlf.txt' }), /declined/);
  assert.ok(fs.existsSync(path.join(work, 'crlf.txt')));
  answer = null;
  await go('delete_file', { path: 'crlf.txt' });
  assert.ok(!fs.existsSync(path.join(work, 'crlf.txt')));
} finally {
  fs.rmSync(top, { recursive: true, force: true });
}
console.log('agent-files: ok');
