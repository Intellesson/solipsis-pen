// The check that keeps the user's mods working (electron/mod-check.js): a
// small app and a workspace in a temporary folder, then an "update" to the
// app, and what the mods' agent is told.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const mc = require('../electron/mod-check.js');

let failed = 0;
const ok = (cond, what) => { if (!cond) { failed++; console.error(`FAIL: ${what}`); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-check-'));
const appDir = path.join(root, 'app'), ws = path.join(root, 'workspace'), userData = path.join(root, 'data');
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
fs.mkdirSync(userData, { recursive: true });

// The app as first shipped.
write(path.join(appDir, 'js/editor.js'), `// state
export const ed = { doc: null };
// Something changed.
export function changed(kind) {
  return kind;
}
export function stays() { return 1; }
`);
write(path.join(appDir, 'js/boards.js'), `export function pagesOf(doc) { return doc.boards; }
export const boardsGone = 1;
`);
write(path.join(appDir, 'js/old.js'), `export function moving() { return 'here'; }
`);
write(path.join(appDir, 'js/render.js'), `export function render() { return 1; }
`);
write(path.join(appDir, 'styles.css'), `.tool { color: red; } #toolbar { --accent: blue; } .panel { color: var(--accent); }
`);
write(path.join(appDir, 'index.html'), `<div id="toolbar" class="tool"></div>`);
write(path.join(appDir, 'extensions/shipped-x/index.js'), `export function activate(api) { api.css('x.css'); }
`);
write(path.join(appDir, 'compat.json'), '{ "moved": {}, "removed": [] }');

// The user's mods.
write(path.join(ws, 'extensions/mymod/index.js'), `import { ed, changed, stays } from '/js/editor.js';
import * as B from '/js/boards.js';
import { moving } from '/js/old.js';
import { helper } from './helper.js';
export function activate(app) {
  app.tools.add({});
  app.css('mine.css');
  B.pagesOf(ed.doc); B.boardsGone;
  document.querySelector('#toolbar .tool');
  return [changed, stays, moving, helper];
}
`);
write(path.join(ws, 'extensions/mymod/mine.css'), `/* a theme */
#toolbar .tool:hover { color: var(--accent); }
:root { --accent: green; --mine: 1px; }
@media (max-width: 10px) { .panel { width: calc(var(--mine) * 2); } }
`);
write(path.join(ws, 'extensions/shipped-x/index.js'), `export function activate(api) { api.css('mine.css'); }
`);
write(path.join(ws, 'app/js/render.js'), `export function render() { return 2; }
`);

const check = mc.create({ workspaceDir: ws, appDir, userData });
let issues = check.run({ apiKeys: ['tools.add', 'css', 'onDispose'] });
ok(issues.length === 0, `nothing to tell before the app changes (got ${JSON.stringify(issues)})`);
const state = JSON.parse(fs.readFileSync(check.stateFile, 'utf8'));
const deps = Object.keys(state.units['extensions/mymod'].deps);
for (const d of ['export:/js/editor.js#ed', 'export:/js/editor.js#changed', 'export:/js/boards.js#pagesOf', 'export:/js/boards.js#boardsGone', 'export:/js/old.js#moving', 'api:tools.add', 'api:css', 'css:#toolbar', 'css:.tool', 'css:--accent', 'css:.panel']) ok(deps.includes(d), `mymod leans on ${d}`);
ok(!deps.some((d) => d.includes('helper')), 'its own files are not the app\'s');
ok(state.units['extensions/shipped-x'].deps['fork:shipped-x'], 'a fork leans on the shipped original');
ok(state.units['app/js/render.js'].deps['file:js/render.js'], 'a replaced file leans on the shipped one');

// The update: a function changes, one export goes, a module moves (with a
// compat entry), a class goes, an api member goes, the forked and the
// replaced originals change; a comment-only change is not a change.
write(path.join(appDir, 'js/editor.js'), `// state, as before
export const ed = { doc: null };
// Something changed (reworded).
export function changed(kind, more) {
  return more || kind;
}
export function stays() { return 1; }
`);
write(path.join(appDir, 'js/boards.js'), `export function pagesOf(doc) { return doc.boards; }
`);
fs.rmSync(path.join(appDir, 'js/old.js'));
write(path.join(appDir, 'js/new.js'), `export function moving() { return 'here'; }
`);
write(path.join(appDir, 'compat.json'), JSON.stringify({ moved: { '/js/old.js': '/js/new.js' }, removed: [{ name: 'export:/js/editor.js#stays', until: 'version 3', note: 'use ed' }] }));
write(path.join(appDir, 'styles.css'), `#toolbar { --accent: blue; } .panel { color: var(--accent); }
`);
write(path.join(appDir, 'index.html'), `<div id="toolbar"></div>`);
write(path.join(appDir, 'extensions/shipped-x/index.js'), `export function activate(api) { api.css('x.css'); api.css('y.css'); }
`);
write(path.join(appDir, 'js/render.js'), `export function render() { return 3; }
`);

issues = check.run({ apiKeys: ['css', 'onDispose'], failed: [{ id: 'mymod', error: 'boom' }] });
const of = (unit) => issues.find((i) => i.unit === unit)?.problems || [];
const mine = of('extensions/mymod');
const has = (list, dep, change) => list.some((p) => p.dep === dep && p.change === change);
ok(has(mine, 'export:/js/editor.js#changed', 'changed'), 'a changed function is told');
ok(!mine.some((p) => p.dep === 'export:/js/editor.js#ed'), 'a comment-only change is not');
ok(has(mine, 'export:/js/boards.js#boardsGone', 'gone'), 'an export that went is told');
ok(!mine.some((p) => p.dep === 'export:/js/boards.js#pagesOf'), 'an unchanged one is not');
ok(!mine.some((p) => p.dep === 'export:/js/old.js#moving'), 'a moved module with a compat entry is not');
ok(has(mine, 'css:.tool', 'gone'), 'a class that went is told');
ok(!mine.some((p) => p.dep === 'css:#toolbar' || p.dep === 'css:--accent'), 'classes, ids and properties still there are not');
ok(has(mine, 'api:tools.add', 'gone'), 'an api member that went is told');
ok(has(mine, 'export:/js/editor.js#stays', 'going'), 'a name on its way out is told');
ok(mine.some((p) => p.change === 'failed' && p.error === 'boom'), 'failing to start is told');
ok(has(of('extensions/shipped-x'), 'fork:shipped-x', 'changed'), 'a fork whose original changed is told');
ok(has(of('app/js/render.js'), 'file:js/render.js', 'changed'), 'a replaced file whose original changed is told');

// Told again on the next start, until the mod is marked as updated.
ok(check.run({ apiKeys: ['css', 'onDispose'] }).length === 3, 'still told on the next start');

// What the agent reads.
const guide = mc.guideSection(issues);
ok(guide.includes('## Mods that need updating') && guide.includes('`boardsGone` from `/js/boards.js`, which the app no longer has') && guide.includes('action: "updated"'), 'the guide says what and how');
mc.writeUpdates(ws, check, issues, appDir);
const note = fs.readFileSync(path.join(ws, '.updates/extensions_mymod.md'), 'utf8');
ok(note.includes('Before:') && note.includes('export function changed(kind) {') && note.includes('export function changed(kind, more) {'), 'the old and new code are shown');
ok(fs.readFileSync(path.join(ws, '.updates/extensions_shipped-x.original/index.js'), 'utf8').includes("api.css('x.css'); }"), 'the old original of a fork is kept for merging');
ok(fs.readFileSync(path.join(ws, '.updates/app_js_render.js.original/render.js'), 'utf8').includes('return 1'), 'the old original of a replaced file is kept for merging');

// Marked as updated: no longer told, and later changes are measured from now.
ok(check.updated('extensions/shipped-x'), 'marked as updated');
issues = check.run({ apiKeys: ['css', 'onDispose'] });
ok(!of('extensions/shipped-x').length && of('extensions/mymod').length, 'only the one marked stops being told');
mc.writeUpdates(ws, check, [], appDir);
ok(!fs.existsSync(path.join(ws, '.updates')), 'nothing left to read once all is well');

// A moved module answers at its old path.
const stub = mc.stubFor('/js/old.js', appDir);
ok(stub && stub.includes('export { moving } from "/js/new.js";'), `a stub forwards a moved module (${stub})`);
ok(mc.stubFor('/js/editor.js', appDir) === null, 'only moved modules get a stub');

fs.rmSync(root, { recursive: true, force: true });

// ---------- merging the app's update into a copy ----------

// Line by line: changes in different places both land; the same change on
// both sides is no conflict; overlapping changes are marked; line endings and
// a missing last newline survive.
{
  const base = 'a\nb\nc\nd\ne\nf\ng\n';
  let r = mc.mergeText(base, 'a\nB\nc\nd\ne\nf\ng\n', 'a\nb\nc\nd\ne\nF\ng\n');
  ok(r.clean && r.text === 'a\nB\nc\nd\ne\nF\ng\n', `changes in different places merge (${JSON.stringify(r)})`);
  r = mc.mergeText(base, 'a\nB\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\ne\nf\ng\n');
  ok(r.clean && r.text === 'a\nB\nc\nd\ne\nf\ng\n', 'the same change on both sides merges');
  r = mc.mergeText(base, 'a\nmine\nc\nd\ne\nf\ng\n', 'a\ntheirs\nc\nd\ne\nf\ng\n');
  ok(!r.clean && r.text.includes('<<<<<<< yours\nmine\n||||||| the original\nb\n=======\ntheirs\n>>>>>>> the app\'s update\n'), `overlapping changes are marked (${JSON.stringify(r.text)})`);
  r = mc.mergeText('x\r\ny\r\nz', 'X\r\ny\r\nz', 'x\r\ny\r\nZ');
  ok(r.clean && r.text === 'X\r\ny\r\nZ', `line endings and a missing last newline survive (${JSON.stringify(r.text)})`);
}

// File by file.
{
  const B = (s) => Buffer.from(s);
  const png = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, n]);
  const original = { 'same.js': B('1\n'), 'mine.js': B('1\n'), 'theirs.js': B('1\n'), 'gone.js': B('1\n'), 'dropped.js': B('1\n'), 'logo.png': png(1), 'clash.js': B('1\n') };
  const mine = { 'same.js': B('1\n'), 'mine.js': B('2\n'), 'theirs.js': B('1\n'), 'gone.js': B('1\n'), 'logo.png': png(2), 'clash.js': B('1\n'), 'own.js': B('own\n') };
  const theirs = { 'same.js': B('1\n'), 'mine.js': B('1\n'), 'theirs.js': B('3\n'), 'dropped.js': B('changed\n'), 'logo.png': png(3), 'new.js': B('new\n') };
  const r = mc.mergeFiles(original, mine, theirs);
  const txt = (f) => r.files[f]?.toString();
  ok(txt('mine.js') === '2\n' && txt('theirs.js') === '3\n' && txt('same.js') === '1\n', 'a file one side changed takes that side');
  ok(!('gone.js' in r.files) && !('clash.js' in r.files), 'a file the update took out, unchanged in the copy, goes');
  ok(txt('new.js') === 'new\n' && txt('own.js') === 'own\n', 'files either side added are kept');
  const why = Object.fromEntries(r.conflicts.map((c) => [c.file, c.why]));
  ok(why['logo.png']?.includes('not text') && why['dropped.js']?.includes('taken out of yours'), `pictures changed on both sides, and a file one side took out and the other changed, conflict (${JSON.stringify(r.conflicts)})`);
  ok(r.conflicts.length === 2, 'nothing else conflicts');
}

// The whole round: a copy of a shipped extension and a replaced file, an
// update to both, the merge offered, conflicts told, then merged.
{
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-merge-'));
  const app2 = path.join(root2, 'app'), ws2 = path.join(root2, 'workspace'), data2 = path.join(root2, 'data');
  fs.mkdirSync(data2, { recursive: true });
  const lines = (n, f = (k) => `line ${k}`) => Array.from({ length: n }, (_, k) => f(k + 1)).join('\n') + '\n';
  write(path.join(app2, 'compat.json'), '{ "moved": {}, "removed": [] }');
  write(path.join(app2, 'extensions/feat/index.js'), lines(10));
  write(path.join(app2, 'extensions/feat/panel.js'), lines(3));
  write(path.join(app2, 'extensions/feat/old.js'), 'old\n');
  write(path.join(app2, 'js/r.js'), lines(8));
  // The user's copies, made from those.
  fs.cpSync(path.join(app2, 'extensions/feat'), path.join(ws2, 'extensions/feat'), { recursive: true });
  write(path.join(ws2, 'extensions/feat/index.js'), lines(10, (k) => (k === 2 ? 'mine 2' : `line ${k}`)));
  write(path.join(ws2, 'extensions/feat/panel.js'), lines(3, (k) => (k === 1 ? 'mine 1' : `line ${k}`)));
  write(path.join(ws2, 'extensions/feat/own.js'), 'own\n');
  write(path.join(ws2, 'app/js/r.js'), lines(8, (k) => (k === 1 ? 'mine 1' : `line ${k}`)));
  const c2 = mc.create({ workspaceDir: ws2, appDir: app2, userData: data2 });
  ok(c2.run({ apiKeys: [] }).length === 0, 'copies start with nothing to tell');
  ok(c2.mergeOf('extensions/feat') === null, 'nothing to merge before the update');

  // The update.
  write(path.join(app2, 'extensions/feat/index.js'), lines(10, (k) => (k === 9 ? 'app 9' : `line ${k}`)));
  write(path.join(app2, 'extensions/feat/panel.js'), lines(3, (k) => (k === 1 ? 'app 1' : `line ${k}`)));
  fs.rmSync(path.join(app2, 'extensions/feat/old.js'));
  write(path.join(app2, 'extensions/feat/new.js'), 'new\n');
  write(path.join(app2, 'js/r.js'), lines(8, (k) => (k === 7 ? 'app 7' : `line ${k}`)));

  let found = c2.run({ apiKeys: [] });
  const fork = found.find((i) => i.unit === 'extensions/feat')?.problems.find((p) => p.dep === 'fork:feat');
  const file = found.find((i) => i.unit === 'app/js/r.js')?.problems.find((p) => p.dep === 'file:js/r.js');
  ok(fork?.merge && !fork.merge.clean && fork.merge.conflicts.map((x) => x.file).join() === 'panel.js', `the copy's merge is offered, with its conflict (${JSON.stringify(fork?.merge)})`);
  ok(file?.merge?.clean, 'the replaced file merges cleanly');
  ok(mc.guideSection(found).includes('(1 file conflicts)') && mc.guideSection(found).includes('(it merges cleanly)'), 'the agent is told which merge cleanly');

  const m = c2.mergeOf('extensions/feat');
  ok(m.files['index.js'].toString() === lines(10, (k) => (k === 2 ? 'mine 2' : k === 9 ? 'app 9' : `line ${k}`)), 'both changes to one file land');
  ok(m.files['new.js'] && !m.files['old.js'] && m.files['own.js'], 'the update\'s new and removed files follow, the copy\'s own stay');
  ok(m.marked['panel.js'].includes('mine 1') && m.marked['panel.js'].includes('app 1'), 'the conflict is marked with both sides');
  ok(c2.mergeOf('app/js/r.js').files['r.js'].toString() === lines(8, (k) => (k === 1 ? 'mine 1' : k === 7 ? 'app 7' : `line ${k}`)), 'a replaced file merges too');

  mc.writeUpdates(ws2, c2, found, app2);
  const md = fs.readFileSync(path.join(ws2, '.updates/extensions_feat.md'), 'utf8');
  ok(md.includes('`panel.js`: changed on both sides in the same places') && md.includes('.updates/extensions_feat.merged/'), 'the notes list the conflicts and where the merge is');
  ok(fs.readFileSync(path.join(ws2, '.updates/extensions_feat.merged/panel.js'), 'utf8').includes('<<<<<<< yours') && fs.existsSync(path.join(ws2, '.updates/extensions_feat.merged/new.js')), 'the merge as far as it goes is there to finish');
  ok(fs.readFileSync(path.join(ws2, '.updates/app_js_r.js.md'), 'utf8').includes('It merges cleanly'), 'a clean one says so');

  // The agent settles the conflict in the copy: now it merges cleanly.
  write(path.join(ws2, 'extensions/feat/panel.js'), lines(3));
  found = c2.run({ apiKeys: [] });
  ok(found.find((i) => i.unit === 'extensions/feat').problems.find((p) => p.dep === 'fork:feat').merge.clean, 'once settled, it merges cleanly');

  // Kept as it is (or merged): measured from the new original, the rest still told.
  write(path.join(app2, 'js/lib.js'), 'export const gone = 1;\n');
  write(path.join(ws2, 'extensions/feat/uses.js'), "import { gone } from '/js/lib.js';\n");
  c2.run({ apiKeys: [] });
  write(path.join(app2, 'js/lib.js'), 'export const other = 1;\n');
  c2.run({ apiKeys: [] });
  ok(c2.issues().find((i) => i.unit === 'extensions/feat').problems.some((p) => p.dep === 'export:/js/lib.js#gone'), 'a copy can lean on other things too');
  ok(c2.updated('extensions/feat', ['fork:feat']), 'kept as it is');
  const left = c2.issues().find((i) => i.unit === 'extensions/feat')?.problems || [];
  ok(!left.some((p) => p.dep === 'fork:feat') && left.some((p) => p.dep === 'export:/js/lib.js#gone'), `only the original stops being told (${JSON.stringify(left.map((p) => p.dep))})`);
  ok(!c2.run({ apiKeys: [] }).find((i) => i.unit === 'extensions/feat')?.problems.some((p) => p.dep === 'fork:feat') && c2.mergeOf('extensions/feat') === null, 'and stays so');
  fs.rmSync(root2, { recursive: true, force: true });
}

// The same check in a thread of its own (mod-checker.js), and without one.
{
  const { create, serve } = require('../electron/mod-checker.js'), { soon } = require('../electron/soon.js');
  const root3 = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-checker-'));
  const make = (n) => {
    const where = { workspaceDir: path.join(root3, n, 'workspace'), appDir: path.join(root3, n, 'app'), userData: path.join(root3, n, 'data') };
    fs.mkdirSync(where.userData, { recursive: true });
    write(path.join(where.appDir, 'js/lib.js'), 'export const a = 1;\n');
    write(path.join(where.appDir, 'extensions/feat/index.js'), 'one\ntwo\nthree\nfour\nfive\n');
    write(path.join(where.workspaceDir, 'extensions/feat/index.js'), 'ONE\ntwo\nthree\nfour\nfive\n');
    write(path.join(where.workspaceDir, 'extensions/leans/index.js'), "import { a } from '/js/lib.js';\n");
    return where;
  };
  const seen = {};
  for (const [n, opts] of [['thread', {}], ['none', { file: path.join(root3, 'missing.js') }]]) {
    const where = make(n), c = create(where, opts), say = console.error;
    if (n === 'none') console.error = () => {};
    ok((await c.run({ apiKeys: [] })).length === 0, `${n}: nothing to tell at first`);
    write(path.join(where.appDir, 'js/lib.js'), 'export const b = 1;\n');
    write(path.join(where.appDir, 'extensions/feat/index.js'), 'one\ntwo\nthree\nfour\nFIVE\n');
    const [found] = await Promise.all([c.run({}), c.writeUpdates(where.appDir)]);
    seen[n] = JSON.stringify(found);
    ok(found.length === 2 && !/nowText|nowFiles/.test(seen[n]), `${n}: both told, without the app's code (${seen[n]})`);
    ok(fs.existsSync(path.join(where.workspaceDir, '.updates/extensions_feat.md')), `${n}: written for the agent`);
    const m = await c.mergeOf('extensions/feat');
    ok(Buffer.isBuffer(m.files['index.js']) && m.files['index.js'].toString() === 'ONE\ntwo\nthree\nfour\nFIVE\n', `${n}: merged`);
    ok(await c.updated('extensions/leans') === true && await c.updated('extensions/nope') === false, `${n}: marked as updated`);
    ok(c.issues().length === 1, `${n}: one left`);
    c.stop();
    ok((await c.run({})).length === 1, `${n}: carries on after its thread ended`);
    c.stop();
    console.error = say;
  }
  ok(seen.thread === seen.none, 'the same either way');
  let threw = false;
  try { serve(make('bad'))('nothing', []); } catch { threw = true; }
  ok(threw, 'only what it knows');

  let runs = 0;
  const ask = soon(async () => ++runs, () => 30);
  const all = [];
  for (let i = 0; i < 5; i++) { all.push(ask()); await new Promise((r) => setTimeout(r, 5)); }
  ok((await Promise.all(all)).every((v) => v === 1) && runs === 1, 'asked five times, done once');
  ok(await ask() === 2, 'and again when asked later');
  fs.rmSync(root3, { recursive: true, force: true });
}

if (failed) { console.error(`mod-check: ${failed} failed`); process.exit(1); }
console.log('mod-check: all good');
