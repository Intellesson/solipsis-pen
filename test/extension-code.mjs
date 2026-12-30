// New Extension's starters (electron/extension-code.js): the ids they get, that
// each is a sound extension whatever it is called, and how editors are started.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { KINDS, idFor, starter, editorOf, argsFor } = require('../electron/extension-code.js');
const { check, scan } = require('../electron/extensions.js');

const free = () => false;
assert.equal(idFor('Dot Tool', free), 'dot-tool');
assert.equal(idFor('Café & Crème!', free), 'cafe-creme');
assert.equal(idFor('3D', free), 'my-3d');
assert.equal(idFor('日本', free), 'my-extension');
assert.equal(idFor('x', free), 'my-x');
assert.equal(idFor('Dot', (id) => ['dot', 'dot-2'].includes(id)), 'dot-3');
assert.ok(idFor('a'.repeat(60), (id) => id.length < 37).length <= 41);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-code-'));
try {
  for (const [kind] of KINDS) for (const name of ['Plain', `It's "odd" \`\${x}\` \\ & </script> A/B`]) {
    const id = idFor(`${kind} ${name}`, free), files = starter(kind, id, name), at = path.join(dir, id);
    fs.mkdirSync(at);
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(at, f), text);
    const manifest = JSON.parse(files['extension.json']);
    assert.equal(manifest.name, name);
    assert.ok(check(manifest, id).manifest, kind);
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: files['index.js'], encoding: 'utf8' });
    assert.equal(r.status, 0, `${kind}: ${r.stderr}`);
    // What it imports from the app is there.
    for (const [, names, from] of files['index.js'].matchAll(/import \{ (.+?) \} from '(.+?)'/g)) {
      const text = fs.readFileSync(new URL(`../app${from.replace(/^\/ext\//, '/extensions/')}`, import.meta.url), 'utf8');
      for (const n of names.split(', ')) assert.match(text, new RegExp(`export (async )?(function|const|let) ${n}\\b|export \\{[^}]*\\b${n}\\b`), `${n} in ${from}`);
    }
  }
  assert.equal(scan([{ dir, source: 'workspace' }]).filter((e) => e.error && !/isn't installed/.test(e.error)).length, 0);
  assert.throws(() => starter('other', 'a-b', 'x'));

  const exe = path.join(dir, 'Programs/Microsoft VS Code/Code.exe');
  assert.equal(editorOf('', { LOCALAPPDATA: dir }, 'win32'), '');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, '');
  assert.equal(editorOf('', { LOCALAPPDATA: dir }, 'win32'), exe);
  assert.equal(editorOf(path.join(dir, 'gone.exe'), { LOCALAPPDATA: dir }, 'win32'), exe);
  assert.deepEqual(argsFor(exe, 'folder', 'index.js'), ['folder']);
  assert.deepEqual(argsFor('C:/Windows/notepad.exe', 'folder', 'index.js'), [path.join('folder', 'index.js')]);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('extension-code: ok');
