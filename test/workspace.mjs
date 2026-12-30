// The workspace's versions (electron/workspace.js), in a temporary folder:
// creation, committing changes, the version list with the files each touched,
// restoring an earlier version (deleting what it didn't have, keeping what was
// not yet committed), the overlay of app files, and safe mode turning it off.
// Run: node test/workspace.mjs

import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ws = require('../electron/workspace.js');

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };

const userData = mkdtempSync(path.join(tmpdir(), 'workspace-test-'));
try {
  const root = await ws.init(userData);
  const first = await ws.log(100, { all: true });
  check(first.length === 1 && first[0].message === 'Workspace created', 'a new workspace starts with one version');

  const put = (file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  put('extensions/dot/extension.json', '{"id":"dot"}');
  put('extensions/dot/index.js', 'export function activate() {}');
  const v2 = await ws.commitAll('Added the dot tool', { name: 'Claude Code' });
  check(v2, 'a change makes a version');
  check((await ws.commitAll('Nothing')) === null, 'no change, no version');

  put('app/styles.css', 'body { background: red; }');
  rmSync(path.join(root, 'extensions/dot/index.js'));
  put('extensions/later/deep/part.js', 'x');
  const v3 = await ws.commitAll('Red background, dot tool broken');
  const list = await ws.log(100, { all: true });
  check(list.length === 3 && list[0].id === v3, 'the newest version comes first');
  check(list[1].author === 'Claude Code', 'a version keeps its author');
  check(JSON.stringify(list[0].files.sort()) === '["app/styles.css","extensions/dot/index.js","extensions/later/deep/part.js"]', `a version lists the files it touched (${list[0].files})`);

  // The overlay serves the workspace's copy of an app file.
  check(ws.overlay('/styles.css') === path.join(root, 'app', 'styles.css'), 'an app file in the workspace is served instead');
  check(ws.overlay('/js/doc.js') === null, 'an app file not in the workspace is not');
  check(ws.overlay('/../README.md') === null, 'nothing outside the overlay folder is served');

  // Restore version 2: styles.css goes, index.js comes back, a note made since stays kept in history.
  put('notes.txt', 'not committed yet');
  await ws.restore(v2);
  check(!existsSync(path.join(root, 'app/styles.css')), 'restoring takes away files the old version didn\'t have');
  check(readFileSync(path.join(root, 'extensions/dot/index.js'), 'utf8').includes('activate'), 'restoring brings back files the old version had');
  const after = await ws.log(100, { all: true });
  check(after[0].message === 'Went back to an earlier version', 'restoring makes a new version');
  check(after[1].message.startsWith('Kept before'), 'what wasn\'t committed is kept as a version first');
  check(after.length === 5, 'no version is lost by restoring');
  check(!existsSync(path.join(root, 'extensions/later')), 'folders emptied by restoring go too');
  check(existsSync(path.join(root, 'app')) && existsSync(path.join(root, 'extensions')), 'but never the workspace\'s own folders');
  check(!existsSync(path.join(root, 'notes.txt')), 'the uncommitted file is in history, not in the restored files');

  // The version that last started.
  const good = await ws.markGood();
  check(ws.lastGood() === good && good === after[0].id, 'the version that started is remembered');

  // Review: what differs from what was accepted.
  await ws.accept();
  check((await ws.review()).length === 0, 'after accepting everything nothing is waiting');
  put('extensions/stamp/extension.json', '{"id":"stamp"}');
  put('extensions/stamp/index.js', 'export function activate() { /* v1 */ }');
  await ws.commitAll('Stamp tool');
  let waiting = await ws.review();
  check(waiting.length === 1 && waiting[0].unit === 'extensions/stamp' && waiting[0].change === 'new' && waiting[0].id === 'stamp', 'a new extension waits as new');
  await ws.accept(['extensions/stamp']);
  put('extensions/stamp/index.js', 'export function activate() { /* v2 */ }');
  put('app/js/render.js', '// replaced');
  await ws.commitAll('Stamp v2 and a new render.js');
  waiting = await ws.review();
  check(JSON.stringify(waiting.map((w) => `${w.unit}:${w.change}`)) === '["app/js/render.js:new","extensions/stamp:changed"]', `changes wait by unit (${waiting.map((w) => w.unit)})`);
  await ws.reject('extensions/stamp');
  check(readFileSync(path.join(root, 'extensions/stamp/index.js'), 'utf8').includes('v1'), 'rejecting a changed extension puts back what was accepted');
  await ws.reject('app/js/render.js');
  check(!existsSync(path.join(root, 'app/js/render.js')), 'rejecting a new file takes it away');
  check((await ws.review()).length === 0, 'after rejecting both nothing is waiting');
  rmSync(path.join(root, 'extensions/stamp'), { recursive: true });
  await ws.commitAll('Stamp removed');
  waiting = await ws.review();
  check(waiting.length === 1 && waiting[0].change === 'removed', 'a removed extension waits as removed');
  await ws.reject('extensions/stamp');
  check(existsSync(path.join(root, 'extensions/stamp/index.js')), 'rejecting a removal brings it back');
  check((await ws.log(1, { all: true }))[0].message === 'Undid the change to the stamp extension', 'rejecting is a version of its own');
  var threw = false;
  try { await ws.reject('../outside'); } catch { threw = true; }
  check(threw, 'only units can be rejected');

  // Safe mode: no overlay, no workspace extensions.
  put('app/styles.css', 'x');
  ws.setSafe(true);
  check(ws.overlay('/styles.css') === null, 'safe mode serves the app as shipped');
  check(ws.extensionRoots('/base').length === 1, 'safe mode loads only the shipped extensions');
  ws.setSafe(false);
  check(ws.extensionRoots('/base').length === 2, 'out of safe mode the workspace extensions load too');

  // An agent's run: nothing is committed on its own; release makes one version.
  ws.hold();
  put('extensions/run/extension.json', '{"id":"run"}');
  put('extensions/run/index.js', 'export function activate() {}');
  const runBefore = (await ws.log(1, { all: true }))[0].id;
  const made = await ws.release('Add a run tool', { name: 'Claude Code' });
  const runAfter = (await ws.log(1, { all: true }))[0];
  check(made && runAfter.id === made && runAfter.id !== runBefore && runAfter.message === "Add a run tool" && runAfter.author === "Claude Code", 'a run becomes one version named after its prompt');
  ws.hold();
  check((await ws.release('Nothing')) === null, 'a run that changed nothing makes no version');

  // Extensions turned off, and forks.
  check(ws.disabled().length === 0, 'nothing is off at first');
  await ws.setDisabled('run', true, 'the Run extension');
  check(JSON.stringify(ws.disabled()) === '["run"]' && (await ws.log(1, { all: true }))[0].message === 'Turned off the Run extension', 'turning off is a version');
  check((await ws.setDisabled('run', true)) === null, 'turning off twice does nothing');
  await ws.setDisabled('run', false);
  check(ws.disabled().length === 0, 'turning on again');
  const shipped = mkdtempSync(path.join(tmpdir(), 'shipped-'));
  mkdirSync(path.join(shipped, 'lines'));
  writeFileSync(path.join(shipped, 'lines', 'extension.json'), '{"id":"lines"}');
  await ws.fork('lines', path.join(shipped, 'lines'), '1.2.0', 'the Lines extension');
  check(existsSync(path.join(root, 'extensions/lines/extension.json')), 'a fork copies the shipped extension');
  check(JSON.parse(readFileSync(path.join(root, 'settings/forks.json'), 'utf8')).lines.version === '1.2.0', 'a fork remembers the version it came from');
  check((await ws.setBugFix('lines', true, 'the Lines extension')) && ws.forksOf().lines.fix === true && ws.forksOf().lines.version === '1.2.0' && (await ws.log(1, { all: true }))[0].message === 'Marked the Lines extension as a bug fix', 'a copy can be tagged a bug fix');
  check((await ws.setBugFix('lines', true)) === false, 'tagging twice does nothing');
  await ws.setBugFix('lines', false);
  check(!('fix' in ws.forksOf().lines), 'and the tag taken off');
  ws.hold();
  const beforeTag = await ws.head();
  await ws.setBugFix('lines', true);
  check((await ws.head()) === beforeTag, 'in a run the tag waits for the run\'s own version');
  await ws.release('Mend the lines', { name: 'Claude Code' });
  check((await ws.log(1, { all: true }))[0].message === 'Mend the lines', 'and goes in with it');
  threw = false;
  try { await ws.setBugFix('nothing', true); } catch { threw = true; }
  check(threw, 'only a copy can be tagged');
  threw = false;
  try { await ws.fork('lines', path.join(shipped, 'lines'), '1.2.0'); } catch { threw = true; }
  check(threw, 'forking twice is refused');
  rmSync(shipped, { recursive: true, force: true });

  // A copy taking the app's update: merged files in its place, or taken away.
  writeFileSync(path.join(root, 'extensions/lines/stray.js'), 'not committed yet');
  await ws.setUnit('extensions/lines', { 'extension.json': Buffer.from('{"id":"lines","v":2}'), 'sub/part.js': Buffer.from('part') }, 'Merged the app\'s update into the lines extension', { version: '1.3.0' });
  check(readFileSync(path.join(root, 'extensions/lines/sub/part.js'), 'utf8') === 'part' && !existsSync(path.join(root, 'extensions/lines/stray.js')), 'a merge replaces the copy\'s files');
  check((await ws.log(2, { all: true })).map((v) => v.message).join('|') === 'Merged the app\'s update into the lines extension|Kept before taking the app\'s update', 'what was pending is kept first, then the merge is a version');
  check(JSON.parse(readFileSync(path.join(root, 'settings/forks.json'), 'utf8')).lines.version === '1.3.0' && ws.forksOf().lines.fix === true, 'the copy now comes from the new version, still a bug fix');
  put('app/js/thing.js', 'mine');
  await ws.setUnit('app/js/thing.js', { 'thing.js': Buffer.from('merged') }, 'Merged into thing.js');
  check(readFileSync(path.join(root, 'app/js/thing.js'), 'utf8') === 'merged', 'a replaced file takes its merge');
  await ws.setUnit('extensions/lines', null, 'Took the app\'s new lines extension in place of the copy', null);
  check(!existsSync(path.join(root, 'extensions/lines')) && !('lines' in JSON.parse(readFileSync(path.join(root, 'settings/forks.json'), 'utf8'))), 'taking the new one removes the copy and its fork entry');
  await ws.setUnit('app/js/thing.js', null, 'Took the app\'s new thing.js');
  check(!existsSync(path.join(root, 'app/js/thing.js')), 'and a replaced file');
  threw = false;
  try { await ws.setUnit('../outside', null, 'x'); } catch { threw = true; }
  check(threw, 'only mods can be replaced');

  // The guide for agents: written, rewritten when ours, left alone when the user's.
  await ws.writeGuide('/shipped/app');
  const guide = readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  check(guide.includes('/shipped/app') && readFileSync(path.join(root, 'AGENTS.md'), 'utf8') === guide, 'the guide is written for both');
  // The commandments are in it with the Agent Guidebook off (no rules), and
  // say first that core extensions may be changed.
  const never = readFileSync(new URL('../app/commandments.md', import.meta.url), 'utf8');
  ws.setRules(() => '');
  ws.setCommandments(() => never);
  await ws.writeGuide('/shipped/app');
  const ruled = readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  check(ruled.includes('## The Commandments') && ruled.includes('core extensions and the built-in tools included') && ruled.includes('Never pass a custom extension off as core') && ruled.includes('never pick a winner quietly'), 'the commandments are in the guide');
  const versions = (await ws.log(100, { all: true })).length;
  await ws.writeGuide('/shipped/app');
  check((await ws.log(100, { all: true })).length === versions, 'an unchanged guide makes no version');
  // Only what was made through the Agent Backdoor is listed.
  const agent = { name: 'Claude Code' };
  put('extensions/mine/index.js', 'one');
  await ws.commitAll('Made one', agent);
  await ws.markGood();
  ws.setCommandments(() => `${never}\n12. **New.**\n`);
  put('extensions/mine/index.js', 'two');
  await ws.writeGuide('/shipped/app');
  check(ws.lastGood() === await ws.head(), 'a new guide leaves nothing to go back from');
  let shown = await ws.log();
  check(shown[0].message === 'Made one' && shown[0].now && shown[0].good, `the guide being updated is not listed (${JSON.stringify(shown[0])})`);
  check((await ws.commitAll('Made two', agent)) && (await ws.log())[0].files.join() === 'extensions/mine/index.js', 'the guide took nothing else along');
  put('extensions/mine/index.js', 'by hand');
  await ws.commitAll('Changed outside the app');
  put('extensions/other/index.js', 'x');
  await ws.commitAll('Moved into the app', { name: 'Someone', email: 'someone@example.com' });
  shown = await ws.log();
  check(shown[0].message === 'Made two' && !shown.some((v) => v.now), 'changes from outside are not listed, and nothing listed is in use');
  check(shown.every((v) => v.author === 'Claude Code'), 'only agents\' versions');
  const guided = readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  await ws.restore(shown[1].id, 'Back');
  shown = await ws.log();
  check(shown[0].message === 'Made two' && !shown[0].now && shown[1].now, 'after going back, the older version is the one in use');
  check(readFileSync(path.join(root, 'extensions/mine/index.js'), 'utf8') === 'one' && readFileSync(path.join(root, 'CLAUDE.md'), 'utf8') === guided && guided.includes('12. **New.**'), 'going back keeps the guide as it is now');
  writeFileSync(path.join(root, 'CLAUDE.md'), 'mine');
  await ws.writeGuide('/elsewhere/app');
  check(readFileSync(path.join(root, 'CLAUDE.md'), 'utf8') === 'mine' && readFileSync(path.join(root, 'AGENTS.md'), 'utf8').includes('/elsewhere/app'), 'a guide the user made their own is kept');

  // Which files an agent may change (backdoor.js).
  const { insideWorkspace, offLimits, reportText } = require('../electron/backdoor.js');
  check(insideWorkspace(path.join(root, 'extensions/new/index.js'), root) === 'extensions/new/index.js', 'a new file in the workspace may be written');
  check(insideWorkspace('app/styles.css', root) === 'app/styles.css', 'a relative path is taken from the workspace');
  check(insideWorkspace(path.join(root, '..', 'outside.js'), root) === null, 'a file outside may not');
  check(insideWorkspace(path.join(root, 'extensions', '..', '..', 'x.js'), root) === null, 'climbing out with .. may not');
  check(insideWorkspace(path.join(root, '.git', 'config'), root) === null, 'the repository itself may not');
  check(insideWorkspace(root, root) === null, 'the folder itself is not a file');
  // What agents may never change, and what they always may: core extensions.
  for (const f of ['app/js/extensions-library.js', 'app/js/tools-library.js', 'app/js/library.js', 'app/js/library-parts.js', 'app/js/library-state.js', 'app/js/review.js', 'app/commandments.md', 'CLAUDE.md', 'agents.md', 'settings/settings.json']) check(offLimits(f), `an agent may not change ${f}`);
  for (const f of ['extensions/brushes/index.js', 'extensions/versions/index.js', 'extensions/mine/CLAUDE.md', 'app/styles.css', 'app/js/render.js', 'app/js/tools/curvature.js', 'app/guidebook.md']) check(!offLimits(f), `an agent may change ${f}`);
  const said = reportText({ started: false, reason: 'It crashed.', failed: [{ id: 'x', error: 'boom' }], errors: [{ text: 'TypeError', source: 'app://id/ext/x/index.js', line: 3 }] }, true);
  check(said.includes('did not start: It crashed.') && said.includes('- x: boom') && said.includes('(/ext/x/index.js:3)'), `reload_app reports what went wrong (${said})`);
} finally {
  rmSync(userData, { recursive: true, force: true });
}

console.log(failed ? `workspace: ${failed} failed` : 'workspace: all good');
process.exit(failed ? 1 : 0);
