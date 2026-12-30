// The Tools Library (app/js/library-parts.js): nothing the app can do is left
// out of it, and what counts as modded. node test/library.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { PARTS, GROUNDWORK, moddedParts, backWith } from '../app/js/library-parts.js';

const read = (f) => readFileSync(new URL(`../app/js/${f}`, import.meta.url), 'utf8').replace(/\r/g, '');
const has = (key) => new Set(PARTS.map((p) => p[key]).filter(Boolean));

// Every built-in tool, panel and command is in one.
const block = (t, from, to) => { const i = t.indexOf(from); assert.ok(i >= 0, from); return t.slice(i, t.indexOf(to, i)); };
const tools = [...block(read('toolbar.js'), 'const CORE = {', '\n};').matchAll(/^ {2}'?([a-z-]+)'?: \[/gm)].map((m) => m[1]);
assert.ok(tools.length > 80);
assert.deepEqual([...has('tool')].sort(), [...tools].sort(), 'the Tools Library has every built-in tool, and no other');
const panels = [...block(read('dock.js'), 'const CORE_GROUPS = [', '\n];').matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
assert.deepEqual([...has('panel')].sort(), [...panels].sort(), 'and every built-in panel');

const src = read('commands.js'), start = src.indexOf('const commands = {'), all = src.slice(start, src.indexOf('commandRegistry.add(', start));
const commands = new Set([...all.matchAll(/^ {2}'([a-z]+\.[A-Za-z-]+)':/gm)].map((m) => m[1]));
for (const m of all.matchAll(/for \(const k of \[([^\]]+)\]\) commands\[`([a-z]+)\.\$\{k\}`\]/g)) for (const k of m[1].match(/[A-Za-z-]+/g)) commands.add(`${m[2]}.${k}`);
for (const f of readdirSync(new URL('../app/js/', import.meta.url)).filter((x) => x.endsWith('.js'))) for (const m of read(f).matchAll(/registry\.commands\.add\('([^']+)'.*'core'\)/g)) commands.add(m[1]);
assert.ok(commands.size > 110, String(commands.size));
const claimed = PARTS.flatMap((p) => p.commands);
assert.equal(claimed.length, new Set(claimed).size, 'no command is in two parts');
assert.deepEqual([...commands].filter((c) => !claimed.includes(c)), [], 'every built-in command is in a part of the Tools Library');
assert.deepEqual(claimed.filter((c) => !commands.has(c)), [], 'and every command a part names is there');

// Every file of the app's is a part's, or groundwork.
const files = ['', 'tools/'].flatMap((d) => readdirSync(new URL(`../app/js/${d}`, import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `js/${d}${f}`));
const used = new Set([...PARTS.flatMap((p) => p.files), ...GROUNDWORK]);
assert.deepEqual(files.filter((f) => !used.has(f)), [], 'every file is in a part, or in GROUNDWORK');
assert.deepEqual([...used].filter((f) => !files.includes(f)), [], 'and every file named is there');

for (const p of PARTS) {
  assert.ok(/^(tool|panel|function):[a-z0-9-]{1,40}$/.test(p.id) && p.files.length && p.description.endsWith('.') && p.description.length < 110, p.id);
  if (p.kind === 'function') assert.ok(p.name && p.icon.startsWith('<'), p.id);
  assert.ok(p.features.length <= 4 && p.features.every((f) => f.length < 70), p.id);
}
assert.equal(new Set(PARTS.map((p) => p.id)).size, PARTS.length);
assert.ok(PARTS.find((p) => p.id === 'tool:select').fixed);
assert.ok(!PARTS.find((p) => p.id === 'function:backdoor').fixed, 'people who want no AI can turn it off');

// What is modded.
const ids = (m) => [...m.keys()].sort();
assert.deepEqual(ids(moddedParts([], {})), []);
assert.deepEqual(ids(moddedParts(['js/tools/curvature.js'], {})), ['tool:curvature']);
assert.deepEqual(ids(moddedParts(['js/tools/shapes.js'], { 'tool:star': { files: ['js/tools/shapes.js'] } })), ['tool:star'], 'only the one it was changed for');
assert.ok(ids(moddedParts(['js/tools/shapes.js'], {})).includes('tool:rect'), 'nobody said for which: all that live there');
assert.deepEqual(ids(moddedParts([], { 'tool:star': { files: ['js/tools/shapes.js'] } })), [], 'a copy not changed yet is no mod');
assert.equal(moddedParts(['js/tools/pen.js'], { 'tool:pen': { files: ['js/tools/pen.js'], fix: true } }).get('tool:pen').fix, true);
const two = moddedParts(['js/tools/shapes.js', 'js/geometry.js'], { 'tool:star': { files: ['js/tools/shapes.js'] }, 'tool:rect': { files: ['js/tools/shapes.js', 'js/geometry.js'] } });
assert.deepEqual(backWith('tool:star', two), { files: ['js/tools/shapes.js'], others: ['tool:rect'] });

// The workspace's side: copying a file for a part, the tag, going back.
const require = createRequire(import.meta.url), ws = require('../electron/workspace.js');
const dir = mkdtempSync(path.join(os.tmpdir(), 'library-')), appDir = path.resolve(import.meta.dirname, '../app'), f = 'js/tools/curvature.js';
try {
  await ws.init(dir);
  const at = path.join(ws.dir(), 'app', f);
  assert.equal(await ws.copyForPart('tool:curvature', f, appDir, 'Curvature Tool'), true);
  assert.deepEqual(ws.replaced(appDir), [], 'the copy is the same as the original');
  writeFileSync(at, `${readFileSync(at, 'utf8')}\n// mine\n`);
  assert.deepEqual([ws.replaced(appDir), ws.noted()], [[f], { 'tool:curvature': { files: [f] } }]);
  assert.equal(await ws.copyForPart('tool:curvature', f, appDir), false);
  assert.ok(readFileSync(at, 'utf8').endsWith('// mine\n'), 'a second copy leaves the change alone');
  assert.equal(await ws.fixPart('tool:curvature', true), true);
  assert.equal(ws.noted()['tool:curvature'].fix, true);
  for (const bad of ['../x.js', 'js/../../x.js', 'js/none.js', 'index.html']) await assert.rejects(ws.copyForPart('tool:pen', bad, appDir));
  await assert.rejects(ws.originalParts(['../settings/settings.json'], 'x'));
  await ws.originalParts([f], 'Went back');
  assert.deepEqual([existsSync(at), ws.replaced(appDir), ws.noted()], [false, [], {}]);
  const log = await ws.log(20, { all: true });
  assert.ok(log[0].message === 'Went back' && log.some((v) => v.message === 'Marked tool:curvature as a bug fix'), 'the mod stays in the versions');
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log('library: all good');
process.exit(0);
