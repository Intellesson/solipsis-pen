// Electron main process. Serves app/ over the app:// scheme, owns the native
// menu, and does all file I/O on the renderer's behalf.

const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, net, powerSaveBlocker, session, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');
const brand = require('./brand');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { buildMenu } = require('./menu');
const recent = require('./recent');
const spell = require('./spell');
const readText = require('./read-text');
const splash = require('./splash');
const claude = require('./claude');
const backdoor = require('./backdoor');
const savePlace = require('./save-place');
const lastFolders = require('./last-folder');
const extensions = require('./extensions');
const workspace = require('./workspace');
const modCheck = require('./mod-check');
const modChecker = require('./mod-checker');
const { soon } = require('./soon');
const { wrap: wrapAi, isOwnAi } = require('./ai-container');
const { writeAtomic } = require('./write-file');
const { storedDocument, fileStem } = require('./stored-doc');
const { backUp } = require('./backup');

const APP_DIR = path.join(__dirname, '..', 'app');
// The same files as plain files, for an agent to read: a packaged app keeps
// app/ unpacked beside app.asar (electron-builder.config.js), since programs
// other than Electron can't look inside the archive.
const APP_SOURCE = APP_DIR.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

// The name and the user data folder come from app/brand.json, not from
// package.json, so a rename is one edit there. The folder goes by the id; one
// named by a former id is moved over the first time (and used where it is if
// it can't be, say while an older copy is still running).
app.setName(brand.name);
let cameFromFormer = false;
// Windows' taskbar goes by this id. Run from its source the program is
// Electron's own, whose name the taskbar would show, so its windows say what
// they are and how to start them again (taskbarName()); a copy with data of
// its own is an entry of its own.
let taskbarId = app.isPackaged ? brand.appId : `${brand.appId}.source`;
{
  const appData = app.getPath('appData');
  // --data-dir=<folder>: a copy with data of its own (a workspace, preferences,
  // recent files), for trying things without touching the user's.
  const own = process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length);
  let home = own ? path.resolve(own) : path.join(appData, brand.id);
  if (!own && !fsSync.existsSync(home)) {
    const old = brand.formerIds.map((id) => path.join(appData, id)).find((p) => fsSync.existsSync(p));
    if (old) {
      cameFromFormer = true;
      try { fsSync.renameSync(old, home); } catch { home = old; }
    }
  }
  app.setPath('userData', home);
  lastFolders.remember(dialog, { dir: home, home: app.getPath('documents') });
  if (own) taskbarId += `.${require('crypto').createHash('sha256').update(home).digest('hex').slice(0, 8)}`;
  // From the Microsoft Store the package says what it is.
  if (process.platform === 'win32' && !process.windowsStore) app.setAppUserModelId(taskbarId);
}
function taskbarName(w) {
  if (process.platform !== 'win32' || app.isPackaged) return;
  const own = process.argv.find((a) => a.startsWith('--data-dir='));
  w.setAppDetails({
    appId: taskbarId,
    appIconPath: path.join(__dirname, '..', 'build', 'icon.ico'), appIconIndex: 0,
    relaunchCommand: [process.execPath, app.getAppPath(), ...(own ? [own] : [])].map((a) => `"${a}"`).join(' '),
    relaunchDisplayName: brand.name,
  });
}

// A file opened while the app is running (double-clicked, "Open with") goes
// to the window already open, in a tab of its own (app/js/tabs.js), and this
// process ends. Started without a file, the app opens a window of its own as
// it always did, and so does --new-window (Open Recent's Ctrl+Enter). The lock
// goes by the user data folder, so a copy with --data-dir keeps to itself.
const fileArg = (argv) => argv.slice(1).find((a) => !a.startsWith('-') && path.extname(a).length > 1);
const startArg = fileArg(process.argv);
// --extension=<id>: show that one in the official library (from the Creative Suite).
const extensionId = (v) => (/^[a-z][a-z0-9-]{1,40}$/.test(v || '') ? v : '');
let wantedExtension = extensionId(process.argv.find((a) => a.startsWith('--extension='))?.slice('--extension='.length));
if (!process.argv.includes('--new-window')) {
  const first = app.requestSingleInstanceLock({ file: startArg ? path.resolve(startArg) : '', extension: wantedExtension });
  if (!first && (startArg || wantedExtension)) app.exit(0);
}

// The page's localStorage (toolbar layout, the agent panel's choices) belongs
// to its origin, app://<id>, so a new id leaves it behind. When the data
// folder came from a former id, copy what the former origins kept, with each
// key's `<old id>.` prefix renamed, and never over a key the new origin has.
// Each origin is visited in a hidden page that runs nothing of ours.
let carrying = false;
async function carryStorage() {
  carrying = true;
  try {
    const items = [];
    for (const id of brand.formerIds) {
      const kept = JSON.parse(await inOrigin(id, 'JSON.stringify(Object.entries(localStorage))'));
      for (const [k, v] of kept) items.push([k.startsWith(`${id}.`) ? `${brand.id}.${k.slice(id.length + 1)}` : k, v]);
    }
    if (items.length) {
      await inOrigin(brand.id, `for (const [k, v] of ${JSON.stringify(items)}) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);`);
    }
  } catch (err) {
    console.error('Could not carry the page settings over:', err);
  } finally {
    carrying = false;
  }
}
async function inOrigin(host, code) {
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await page.loadURL(`app://${host}/brand.json`);
    return await page.webContents.executeJavaScript(code);
  } finally {
    page.destroy();
  }
}

// A standard, secure scheme gives the page a real origin, so ES modules load.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let corner = null;   // Update and Pause Processes on the menu line (menu-corner.js)
let dirty = false;
// Paths the user picked in a file dialog. The renderer may only write these.
const grantedPaths = new Set();

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ---------- versions, safe mode and recovery ----------
// The page reports ready (bridge.ready) once it has started. If it doesn't in
// time, or crashes, or fails to load, the user is asked what to do: go back
// to the version of the workspace that last started, start in safe mode (the
// app as shipped, nothing from the workspace), or wait. All of this lives
// here, where nothing in the workspace can reach it.

const READY_WITHIN = 20000;
let started = false, readyTimer = null, bootErrors = [], asking = false;
let serialPorts = null;
let stash = null;   // the page's session, carried across a reload
// What agents are told about the page (reload_app, app_errors): errors in
// its console since it last loaded, when that was, the extensions that
// failed, and why it didn't start, if it didn't.
let pageErrors = [], loadedAt = 0, readyInfo = { failed: [] }, failure = null;
// While an agent reloads the page to try its change, a page that doesn't
// start is reported back to it, not put to the user: the agent fixes it.
// The user is asked if it still isn't fixed when the run ends, or a while
// after an agent elsewhere gave up.
let quietBoot = false, laterAsk = null;
const QUIET_ASK_AFTER = 90000;
let readyWaiters = [];
const settleWaiters = () => { const w = readyWaiters; readyWaiters = []; for (const f of w) f(); };

function watchStart(w) {
  const wc = w.webContents;
  // Only a page that has really taken the place of the last one counts. A
  // navigation that is only started may never get there: a link we don't
  // follow (will-navigate) leaves the page as it was, still running, and it
  // was asked about every 20 s as if it were starting over.
  const watch = () => { clearTimeout(readyTimer); readyTimer = setTimeout(() => notStarted('It did not finish starting.'), READY_WITHIN); };
  watch();
  wc.on('did-navigate', () => {
    started = false;
    dropQuestions();
    bootErrors = [];
    pageErrors = [];
    failure = null;
    readyInfo = { failed: [] };
    loadedAt = Date.now();
    watch();
  });
  wc.on('console-message', (e, level, message) => {
    const lv = e?.level ?? level, text = e?.message ?? message;
    if (lv !== 'error' && lv !== 3) return;
    if (!started && bootErrors.length < 5) bootErrors.push(String(text).slice(0, 500));
    pageErrors.push({ at: Date.now(), text: String(text).slice(0, 2000), source: String(e?.sourceId || '').slice(0, 300), line: e?.lineNumber || 0 });
    if (pageErrors.length > 40) pageErrors.shift();
  });
  wc.on('did-fail-load', (_e, code, description, _url, mainFrame) => {
    if (mainFrame && code !== -3) { started = false; notStarted(`The page could not be loaded: ${description}.`); }
  });
  wc.on('render-process-gone', (_e, details) => {
    if (details?.reason !== 'clean-exit') console.error(`The page stopped: ${details?.reason} (${details?.exitCode}).`);
    if (details?.reason !== 'clean-exit') notStarted(`The page stopped (${details?.reason || 'it crashed'}).`);
  });
}

async function notStarted(reason) {
  clearTimeout(readyTimer);
  if (quietBoot) {
    failure = reason;
    settleWaiters();
    clearTimeout(laterAsk);
    if (!backdoor.holding()) laterAsk = setTimeout(() => { if (!started && !quietBoot) notStarted(failure || reason); }, QUIET_ASK_AFTER);
    return;
  }
  if (asking || !win || win.isDestroyed()) return;
  asking = true;
  try {
    const good = workspace.lastGood(), now = await workspace.head();
    const choices = [];
    if (!workspace.isSafe() && good && good !== now) choices.push(['back', 'Go Back to the Version That Last Started']);
    if (!workspace.isSafe()) choices.push(['safe', 'Start in Safe Mode']);
    choices.push(['wait', 'Keep Waiting'], ['quit', 'Quit']);
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: brand.name,
      message: `${brand.name} didn't start properly.`,
      detail: [reason, ...bootErrors.slice(0, 3)].join('\n\n')
        + (workspace.isSafe() ? '' : '\n\nIf this came after a change to the app, going back to the version that last started, or safe mode, will bring it back.'),
      buttons: choices.map((c) => c[1]),
      defaultId: 0,
      cancelId: choices.findIndex((c) => c[0] === 'wait'),
      noLink: true,
    });
    const pick = choices[response]?.[0];
    if (pick === 'back') { await workspace.restore(good, 'Went back to the version that last started'); await workspace.accept(); reloadPage(false); }
    else if (pick === 'safe') { workspace.setSafe(true); reloadPage(false); }
    else if (pick === 'quit') { dirty = false; app.quit(); }
    else readyTimer = setTimeout(() => notStarted('It still has not finished starting.'), READY_WITHIN);
  } finally {
    asking = false;
  }
}

// Reloads the page. keep: ask the page to stash its session first (only a
// page that started can); it then asks for the reload itself.
function reloadPage(keep = true) {
  if (!win || win.isDestroyed()) return;
  if (keep && started) send('app:reload-request');
  else win.webContents.reload();
  showMenu().catch(() => {});
}

// Reloads the page keeping the work, for an agent trying its change, and
// resolves once it has started or failed (no dialog either way).
async function reloadForAgent() {
  if (!win || win.isDestroyed()) return { started: false, reason: `${brand.name} has no window open.` };
  clearTimeout(laterAsk);
  quietBoot = true;
  try {
    const done = new Promise((resolve) => readyWaiters.push(resolve));
    // A page that has loaded but threw on the way is given a few seconds,
    // not the whole wait: it isn't going to start.
    const wc = win.webContents;
    let early;
    const loaded = () => { early = setTimeout(() => { if (!started && bootErrors.some((t) => /^Uncaught/.test(t))) { failure = 'It stopped with an error while starting.'; settleWaiters(); } }, 3000); };
    wc.once('did-finish-load', loaded);
    reloadPage(true);
    await Promise.race([done, new Promise((r) => setTimeout(r, READY_WITHIN + 2000))]);
    clearTimeout(early);
    wc.off('did-finish-load', loaded);
    // Errors that come straight after starting (a first render) count too.
    if (started) await new Promise((r) => setTimeout(r, 600));
  } finally {
    quietBoot = false;
  }
  return pageReport();
}

// Where the page stands, for agents.
function pageReport() {
  return {
    started, reason: started ? null : failure || (Date.now() - loadedAt < READY_WITHIN ? 'It is still starting.' : 'It did not finish starting.'),
    loadedAt, failed: readyInfo.failed, errors: pageErrors.slice(), mods: modsSummary(),
  };
}

// After an agent's run. A page that is running reloads itself if it must
// (claude.js). One that isn't: loaded again if the run changed files since,
// with the usual watch on it, else the user is asked now.
function afterRun(reload) {
  clearTimeout(laterAsk);
  if (!win || win.isDestroyed() || started) return;
  if (reload) reloadPage(false);
  else if (failure) notStarted(failure);
}

ipcMain.on('app:ready', async (e, info) => {
  if (!win || e.sender !== win.webContents) return;
  started = true;
  failure = null;
  clearTimeout(laterAsk);
  const failed = Array.isArray(info?.failed) ? info.failed.slice(0, 100) : [];
  readyInfo = { failed: failed.map((f) => ({ id: String(f?.id || '').slice(0, 60), error: String(f?.error || '').slice(0, 1000) })) };
  stash = null;
  settleWaiters();
  clearTimeout(readyTimer);
  checkMods({ apiKeys: Array.isArray(info?.apiKeys) ? info.apiKeys.filter((k) => typeof k === 'string').slice(0, 500).map((k) => k.slice(0, 80)) : undefined });
  if (!workspace.isSafe()) await workspace.markGood().catch(() => {});
  showMenu().catch(() => {});
});
// A page that hasn't started yet hasn't taken back the stash waiting for it
// (its tabs aren't restored), so what it would stash is less than what is
// kept: the stash waiting stays. Two reloads close together (an outside edit
// reloading while another reload starts) lost every tab that way.
ipcMain.handle('app:stash', (e, session) => {
  if (!win || e.sender !== win.webContents) return;
  if (!started && stash) return;
  stash = session;
});
// The stash stays until a page has started with it, so a page that takes it
// and then fails (an agent's half-made change) leaves it for the next one.
ipcMain.handle('app:take-stash', (e) => {
  if (!win || e.sender !== win.webContents) return null;
  return stash;
});
ipcMain.on('app:reload', (e) => { if (win && e.sender === win.webContents) win.webContents.reload(); });

// The Versions panel (app/extensions/versions) and the Help menu.
ipcMain.handle('workspace:info', async () => ({
  dir: workspace.dir(), safe: workspace.isSafe(), head: await workspace.head(), good: workspace.lastGood(),
}));
ipcMain.handle('workspace:log', (_e, limit) => workspace.log(Math.min(500, Math.max(1, Number(limit) || 100))));
ipcMain.handle('workspace:restore', async (_e, id) => {
  if (typeof id !== 'string' || !/^[0-9a-f]{4,40}$/.test(id)) throw new Error('That is not a version.');
  const made = await workspace.restore(id);
  // The user chose this version: what it holds counts as accepted.
  await workspace.accept();
  reloadPage(true);
  return made;
});
// The review (phase 3): changes waiting for the user, accepting and undoing them.
const UNIT = /^(extensions\/[a-z][a-z0-9-]{1,40}|app\/[\w\-./]{1,200})$/;
ipcMain.handle('workspace:review', () => workspace.review());
ipcMain.handle('workspace:accept', async (_e, units) => {
  const list = Array.isArray(units) ? units.filter((u) => typeof u === 'string' && UNIT.test(u)) : null;
  await workspace.accept(list);
  showMenu().catch(() => {});
  return workspace.review();
});
ipcMain.handle('workspace:reject', async (_e, unit) => {
  if (typeof unit !== 'string' || !UNIT.test(unit)) throw new Error('That is not a change.');
  await workspace.reject(unit);
  reloadPage(true);
});
ipcMain.handle('workspace:open-folder', () => shell.openPath(workspace.dir()));

// The extensions, for agents (the backdoor's extensions tool) and, later, the
// Extensions panel: where each comes from, and whether it is off or a copy.
// Core is what core-extensions.json names, not whatever lies in the app's
// folder: an extension put there by hand ('added') is the user's own. A modded
// core one keeps the name it shipped with, so nothing else can pass as core.
const CORE = new Set(require('./core-extensions.json'));
function extensionList() {
  const base = new Map(extensions.scan([{ dir: extensions.BASE, source: 'base' }]).filter((e) => CORE.has(e.id)).map((e) => [e.id, e]));
  const off = new Set(workspace.disabled()), forks = workspace.forksOf(), imports = workspace.importsOf();
  return extensions.categorised(extensions.scan(workspace.extensionRoots(extensions.BASE))).map((e) => ({
    id: e.id, name: (e.source === 'workspace' && base.get(e.id)?.name) || e.name, version: e.version || '', description: e.description || '',
    source: e.source === 'base' && !CORE.has(e.id) ? 'added' : e.source,
    disabled: off.has(e.id), forked: e.source === 'workspace' && base.has(e.id), bugFix: e.source === 'workspace' && base.has(e.id) && forks[e.id]?.fix === true, error: e.error || null,
    author: e.author || '', requires: e.requires || [], features: e.features || [], category: e.category, medium: e.medium || '', agent: e.agent === true || base.get(e.id)?.agent === true, icon: iconOf(e),
    imported: e.source === 'workspace' && Object.hasOwn(imports, e.id) ? { checked: String(imports[e.id]?.checked || 'none') } : null,
  }));
}
// An extension's picture as a data URL, so it shows while the extension is
// off too (only extensions that are on are served at /ext/).
const ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
function iconOf(e) {
  if (!e.icon || !e.dir) return '';
  const file = path.join(e.dir, e.icon);
  if (!file.startsWith(e.dir + path.sep)) return '';
  try {
    return extensions.kept(file, (bytes) => (bytes.length > 256 * 1024 ? '' : `data:${ICON_TYPES[path.extname(file).slice(1).toLowerCase()]};base64,${bytes.toString('base64')}`));
  } catch { return ''; }
}
ipcMain.handle('workspace:extensions', () => extensionList());
// ---------- keeping the user's mods working (mod-check.js) ----------
// After every start and every change to the workspace, what each mod leans
// on is looked at again; what the app took away or changed under one is
// written where the user's agent reads (the guide, .updates/) and shown in
// the Changes panel.
let mods = null, modsTimer = null, modsSeen = '';
function checkMods(info = {}) {
  if (!workspace.dir() || workspace.isSafe()) return;
  mods ||= modChecker.create({ workspaceDir: workspace.dir(), appDir: APP_DIR, userData: app.getPath('userData') });
  clearTimeout(modsTimer);
  modsTimer = setTimeout(async () => {
    try {
      const issues = await mods.run({ failed: readyInfo.failed, ...info });
      const seen = JSON.stringify(issues.map(({ unit, problems }) => [unit, problems.map((p) => [p.dep, p.change, p.now, p.error, p.merge?.mine])]));
      if (seen === modsSeen) return;
      modsSeen = seen;
      workspace.pause();
      try { await mods.writeUpdates(APP_SOURCE); } finally { workspace.resume(); }
      await workspace.writeGuide(APP_SOURCE, modCheck.guideSection(issues));
      send('workspace:mods', modsSummary());
    } catch (err) {
      console.error('Could not check the workspace\'s mods:', err);
    }
  }, info.apiKeys ? 0 : 300);
}
// A copy (of a shipped extension, or a replaced file) whose original changed.
const originalChange = (unit) => mods?.issues().find((i) => i.unit === unit)?.problems.find((p) => /^(fork|file):/.test(p.dep || '') && p.change === 'changed') || null;
// For the page and the agent tools: [{ unit, name, lines: [..], original }],
// original (for such a copy): { merge: 'clean' | 'conflicts' | null }.
const modsSummary = () => (mods ? mods.issues().map(({ unit, problems }) => {
  const p = problems.find((x) => /^(fork|file):/.test(x.dep || '') && x.change === 'changed');
  return {
    unit, name: modCheck.unitName(unit).replace(/`/g, ''), lines: problems.map(modCheck.sentence),
    original: p ? { merge: p.merge ? (p.merge.clean ? 'clean' : 'conflicts') : null } : null,
  };
}) : []);
ipcMain.handle('workspace:mods', () => modsSummary());
// An extension's id or a replaced file's path (with or without app/) as a unit.
const unitOf = (which) => {
  const s = String(which || '');
  return UNIT.test(s) ? s : /^[a-z][a-z0-9-]{1,40}$/.test(s) ? `extensions/${s}` : UNIT.test(`app/${s}`) ? `app/${s}` : null;
};
// A mod brought up to date: by the agent (the extensions tool) or the user.
async function modUpdated(which) {
  const unit = unitOf(which);
  if (!unit || !mods || !await mods.updated(unit)) return false;
  modsSeen = '';
  checkMods();
  return true;
}
ipcMain.handle('workspace:mod-updated', (_e, which) => modUpdated(which));

// A copy whose original the update changed (phase 8): keep it as it is (the
// new original is what it is measured from now), take the app's new one in
// its place (the copy stays in the versions), or merge the update into it
// (by itself when nothing conflicts; otherwise .updates/ has the merge with
// the conflicts marked, for an agent). by: 'user' (the Changes panel), whose
// choice to take the new one counts as accepted, or 'agent', whose doesn't.
async function modChoice(which, choice, by) {
  const unit = unitOf(which);
  const p = unit && originalChange(unit);
  if (!p) return { ok: false, message: `${String(which).slice(0, 80)} isn't a copy of a shipped extension or a replaced file whose original has changed.` };
  const name = modCheck.unitName(unit).replace(/`/g, '');
  const id = /^extensions\/(.+)$/.exec(unit)?.[1];
  if (choice === 'keep') {
    await mods.updated(unit, [p.dep]);
    modsSeen = '';
    checkMods();
    return { ok: true, message: `Kept ${name} as it is.` };
  }
  if (choice === 'new') {
    await workspace.setUnit(unit, null, `Took the app's new ${id ? `${id} extension` : unit.slice(4)} in place of the copy`, null);
    if (by === 'user') await workspace.accept([unit]);
    modsSeen = '';
    reloadPage(true);
    return { ok: true, message: `Took the app's new ${id ? `${id} extension` : unit.slice(4)} in place of the copy; the page reloads.` };
  }
  if (choice === 'merge') {
    const m = await mods.mergeOf(unit);
    if (!m) return { ok: false, message: `The original ${name} was made from wasn't kept, so the update can't be merged into it by itself. .updates/ has the original now and the copy.` };
    if (m.conflicts.length) {
      return { ok: false, conflicts: m.conflicts.map((c) => c.file), message: `Merging the update into ${name} leaves ${m.conflicts.length} conflict${m.conflicts.length === 1 ? '' : 's'} (${m.conflicts.map((c) => `${c.file}: ${c.why}`).join('; ')}). .updates/ has the merge done as far as it goes, with the conflicts marked.` };
    }
    const version = id ? extensions.scan([{ dir: extensions.BASE, source: 'base' }]).find((x) => x.id === id)?.version : null;
    await workspace.setUnit(unit, m.files, `Merged the app's update into ${name}`, id ? { version: String(version || ''), merged: new Date().toISOString() } : undefined, by === 'agent' ? { name: 'Agent' } : undefined);
    await mods.updated(unit, [m.dep]);
    modsSeen = '';
    reloadPage(true);
    return { ok: true, message: `Merged the app's update into ${name}; the page reloads. It waits for the user to accept it, like any change.` };
  }
  return { ok: false, message: 'Unknown choice.' };
}
ipcMain.handle('workspace:mod-choice', (_e, which, choice) => modChoice(which, choice, 'user'));

ipcMain.handle('workspace:extension', async (_e, action, id) => {
  if (action === 'updated') {
    return await modUpdated(id)
      ? { ok: true, message: `Marked ${id} as up to date with this version of the app.` }
      : { ok: false, message: `${String(id).slice(0, 60)} isn't one of the workspace's mods (an extension's id, or a replaced file's path such as app/js/render.js).` };
  }
  if (action === 'merge') return modChoice(id, 'merge', 'agent');
  const e = extensionList().find((x) => x.id === id);
  if (!e) return { ok: false, message: `There is no extension called ${String(id).slice(0, 60)}.` };
  const label = `the ${e.name} extension`;
  if (action === 'disable' || action === 'enable') {
    const made = await workspace.setDisabled(id, action === 'disable', label);
    if (made) reloadPage(true);
    return { ok: true, message: made ? `${action === 'disable' ? 'Turned off' : 'Turned on'} ${label}; the page reloads.` : `${label} was already ${action === 'disable' ? 'off' : 'on'}.` };
  }
  // One of the user's own, taken out (the extensions tool): it stays in the
  // versions, and waits in Changes, where it can be put back.
  if (action === 'remove') {
    if (e.forked) return { ok: false, message: `${label} is a changed copy of one that comes with the app: the original action takes the change away.` };
    if (e.source !== 'workspace') return { ok: false, message: `${label} comes with the app, so it can be turned off but not removed.` };
    const needed = extensionList().filter((x) => x.id !== id && x.requires?.includes(id));
    if (needed.length) return { ok: false, message: `${needed.map((x) => x.name).join(', ')} need${needed.length === 1 ? 's' : ''} ${label}. Remove or change ${needed.length === 1 ? 'that' : 'those'} first.` };
    await workspace.removeExtension(id, label, { name: 'Agent' });
    modsSeen = '';
    reloadPage(true);
    return { ok: true, message: `Removed ${label}; the page reloads. It is kept in Versions, and the user can put it back from Changes.` };
  }
  // Back to the extension as shipped, from the user's modded one, at any
  // time (the library's Back to Original): the mod stays in the versions.
  if (action === 'original') {
    if (!e.forked) return { ok: false, message: `${label} isn't modded.` };
    const unit = `extensions/${id}`;
    await workspace.setUnit(unit, null, `Went back to the original ${id} extension`, null);
    await workspace.accept([unit]);
    modsSeen = '';
    reloadPage(true);
    return { ok: true, message: `Went back to the original of ${label}; the page reloads.` };
  }
  // Whether the copy repairs something: the library's Bug Fix tag, beside Modded.
  if (action === 'bug-fix' || action === 'not-bug-fix') {
    if (!e.forked) return { ok: false, message: `${label} isn't a changed core extension, so it has no Bug Fix tag.` };
    const fix = action === 'bug-fix', made = await workspace.setBugFix(id, fix, label);
    return { ok: true, message: made ? `${label} ${fix ? 'now has' : 'no longer has'} the Bug Fix tag in the Extensions Library, beside Modded.` : `${label} ${fix ? 'already has the' : 'has no'} Bug Fix tag.` };
  }
  if (action === 'fork') {
    if (e.source === 'workspace') return { ok: false, message: `${label} is already in the workspace.` };
    const from = extensions.scan([{ dir: extensions.BASE, source: 'base' }]).find((x) => x.id === id);
    await workspace.fork(id, from.dir, e.version, label);
    reloadPage(true);
    return { ok: true, message: `Copied ${label} to extensions/${id} in the workspace, where it now takes the shipped one's place. Edit it there. If the change repairs something that didn't work as it should, call bug-fix with this id once it works.` };
  }
  return { ok: false, message: 'Unknown action.' };
});

// Extensions written by hand (the Write Extensions extension).
require('./extension-code').register({
  ipcMain, shell, dialog, win: () => win, workspace, extensions, list: extensionList, reload: () => reloadPage(true),
  guide: path.join(APP_SOURCE, 'extensions', 'README.md'), store: path.join(app.getPath('userData'), 'code-editor.json'),
});

// New versions from GitHub (the Updates extension).
const updates = require('./updater').register({
  app, ipcMain, win: () => win, brand, dir: path.join(app.getPath('userData'), 'updates'), on: () => !workspace.disabled().includes('updates'),
  test: process.argv.find((a) => a.startsWith('--updates-from=http://127.0.0.1:'))?.slice('--updates-from='.length),
  seen: showUpdate,
});
// Update on the menu line (menu-corner.js): the same things as Extensions > Updates.
function showUpdate(s = updates.status()) {
  const found = !!s && (s.state === 'ready' || s.state === 'downloading');
  corner?.update(s && !workspace.disabled().includes('updates') ? { found, tip: found ? `Version ${s.version}${s.state === 'ready' ? ' is ready' : ' is downloading'}` : 'Update' } : null);
}
function updateMenu(at) {
  const s = updates.status();
  if (!s || !win) return;
  Menu.buildFromTemplate([
    ...(s.state === 'ready' ? [{ label: `Restart to Update to ${s.version}`, click: () => send('menu', 'updates.restart') }] : [{ label: 'Check Now', enabled: s.state !== 'downloading', click: () => send('menu', 'updates.check') }]),
    { type: 'separator' },
    { label: 'Update Automatically', type: 'checkbox', checked: s.auto, click: () => send('menu', 'updates.auto') },
  ]).popup({ window: win, ...at });
}

// The Tools Library's parts: tools, panels and functions that are no extension,
// changed through copies of their files under app/ in the workspace.
ipcMain.handle('workspace:parts', () => (workspace.isSafe() || !workspace.dir() ? { replaced: [], noted: {} } : { replaced: workspace.replaced(APP_DIR), noted: workspace.noted() }));
ipcMain.handle('workspace:part', async (_e, action, o) => {
  const id = String(o?.id || ''), name = String(o?.name || id).slice(0, 80), files = (Array.isArray(o?.files) ? o.files : []).map(String);
  if (workspace.isSafe() || !workspace.dir()) return { ok: false, message: 'The app is running in safe mode, without the workspace.' };
  try {
    if (action === 'change') {
      const file = String(o?.file || files[0] || '').replace(/^app\//, '');
      const why = backdoor.offLimits(`app/${file}`);
      if (why) return { ok: false, message: `app/${file} can't be changed by an agent: ${why}.` };
      const fresh = await workspace.copyForPart(id, file, APP_DIR, name);
      checkMods();
      const more = files.filter((f) => f !== file).map((f) => `app/${f}`);
      return { ok: true, file, message: `${fresh ? `Copied app/${file} to` : 'It was already copied to'} app/${file} in the workspace, where it takes the shipped one's place. Edit it there, then reload_app.${more.length ? ` ${name} also uses ${more.join(', ')}: call change again with file for one of those, only if you need it.` : ''} If the change repairs something that didn't work as it should, call bug-fix with this id once it works.` };
    }
    if (action === 'bug-fix' || action === 'not-bug-fix') {
      const fix = action === 'bug-fix', made = await workspace.fixPart(id, fix, name);
      return { ok: true, message: made ? `${name} ${fix ? 'now has' : 'no longer has'} the Bug Fix tag in the Tools Library.` : `${name} ${fix ? 'already has the' : 'has no'} Bug Fix tag.` };
    }
    if (action === 'original') {
      await workspace.originalParts(files, `Went back to the original ${name}`);
      await workspace.accept(files.map((f) => `app/${f}`));
      modsSeen = '';
      reloadPage(true);
      return { ok: true, message: `Went back to the original ${name}; the page reloads.` };
    }
  } catch (err) { return { ok: false, message: err.message }; }
  return { ok: false, message: 'Unknown action.' };
});

// A picture an agent was given, put among the workspace's files (the
// save_picture tool): agents' own file tools write only text. Only a real
// picture, only where they may write, and named as what it is.
const PICTURE_KINDS = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  gif: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)),
};
ipcMain.handle('workspace:save-picture', async (e, file, bytes) => {
  if (e.sender !== win?.webContents) return { ok: false, message: 'Not this window.' };
  if (workspace.isSafe() || !workspace.dir()) return { ok: false, message: 'The app is running in safe mode, without the workspace.' };
  const rel = backdoor.insideWorkspace(file, workspace.dir());
  if (!rel || !/^(extensions\/[a-z][a-z0-9-]{1,40}|app)\/.+/.test(rel)) return { ok: false, message: 'Give a path in the workspace, under extensions/<id>/ or app/, such as extensions/my-theme/sky.png.' };
  const why = backdoor.offLimits(rel);
  if (why) return { ok: false, message: `${rel} can't be changed by an agent: ${why}.` };
  const kind = PICTURE_KINDS[path.extname(rel).slice(1).toLowerCase().replace('jpeg', 'jpg')];
  const data = bytes instanceof Uint8Array ? Buffer.from(bytes) : Buffer.alloc(0);
  if (!kind) return { ok: false, message: 'The file\'s name has to end in .png, .jpg, .webp or .gif.' };
  if (!kind(data)) return { ok: false, message: 'That isn\'t a picture of the kind the file\'s name says.' };
  if (data.length > 16 * 1024 * 1024) return { ok: false, message: 'That picture is over 16 MB. Give max_side to make it smaller.' };
  try {
    // As it was written: rel is in small letters on Windows.
    const at = path.resolve(workspace.dir(), file), shown = path.relative(workspace.dir(), at).split(path.sep).join('/');
    await fs.mkdir(path.dirname(at), { recursive: true });
    await fs.writeFile(at, data);
    return { ok: true, file: shown, message: `Saved ${shown}` };
  } catch (err) { return { ok: false, message: String(err.message || err) }; }
});

// The Help menu's items, which work even when the page doesn't.
async function helpItems() {
  const safe = workspace.isSafe(), good = workspace.lastGood(), now = await workspace.head().catch(() => null);
  return [
    safe
      ? { label: 'Leave &Safe Mode', click: () => { workspace.setSafe(false); reloadPage(true); } }
      : { label: 'Restart in &Safe Mode', click: () => { workspace.setSafe(true); reloadPage(true); } },
    {
      label: '&Go Back to the Version That Last Started',
      enabled: !safe && !!good && good !== now,
      click: async () => { await workspace.restore(good, 'Went back to the version that last started'); await workspace.accept(); reloadPage(true); },
    },
    { type: 'separator' },
    { label: 'Open the &Workspace Folder', click: () => shell.openPath(workspace.dir()) },
  ];
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: brand.name,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    backgroundColor: '#323232',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // An agent often works in the app while its window is behind another
      // (the Agent Backdoor). A hidden page may not list the installed fonts
      // and gets no animation frames, so the page is never treated as hidden.
      backgroundThrottling: false,
    },
  });
  taskbarName(win);
  // Maximised, as a drawing program wants the whole screen.
  win.once('ready-to-show', () => splash.done(() => { if (!win.isDestroyed()) { win.maximize(); win.show(); } }));
  setTimeout(splash.close, 20000);
  if (process.platform === 'win32') { corner = require('./menu-corner').attach(win, { pause: togglePause, stop: stopAllProcesses, update: updateMenu }); showUpdate(); }
  win.on('unresponsive', () => pauseWatch.answers(false));
  win.on('responsive', () => pauseWatch.answers(true));
  // The page never leaves the app and opens no windows: an extension could
  // otherwise send what it has read to a web address that way, which the
  // page's content rules don't cover.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!ourPage(e.url || url)) e.preventDefault(); });
  watchStart(win);
  // Safe mode says so in the title bar.
  require('./menu-fit').follow(win, showMenu);
  win.on('page-title-updated', (e, title) => {
    if (!workspace.isSafe()) return;
    e.preventDefault();
    win.setTitle(`${title} (Safe Mode)`);
  });
  // The host is the id: it is the page's origin, so its localStorage stays
  // with it.
  win.loadURL(`app://${brand.id}/index.html`);

  // Alt is a modifier in a drawing app (duplicate, draw from centre, zoom out),
  // so a bare Alt release must not pull focus into the menu bar. Alt+letter
  // menu mnemonics still work.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyUp' && input.key === 'Alt') e.preventDefault();
  });

  // Unsaved changes: the page asks Save, Don't Save or Cancel in its own
  // modal, and saves before it answers (askUser).
  let closeAsked = false, sure = false;
  win.on('close', (e) => {
    // A laser at work is asked about too (commands.js beforeClosing).
    if (sure || (!dirty && !serialPorts?.working())) return;
    e.preventDefault();
    if (closeAsked) return;
    closeAsked = true;
    askUser({
      close: true, type: 'warning', message: 'Save changes to this document before closing?',
      buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
    }).then((choice) => {
      closeAsked = false;
      if (choice === 0) send('menu', 'file.save-and-close');
      else if (choice === 1 && win) { dirty = false; sure = true; win.close(); }
      else updates.stay();
    });
  });
  win.on('closed', () => { win = null; });
}

// The file formats the page's extensions read and write (app/js/formats.js),
// for the dialogs: [{ id, name, exts, open, place, export, save }]. Until the
// page says, the formats the app ships with.
const SHIPPED_FORMATS = [
  { id: 'ai', name: 'Adobe Illustrator', exts: ['ai'], open: true, place: true, save: true },
  { id: 'eps', name: 'Encapsulated PostScript', exts: ['eps', 'epsf', 'epsi'], open: true, place: true, export: true },
  { id: 'svg', name: 'SVG Image', exts: ['svg'], open: true, place: true, export: true },
  { id: 'pdf', name: 'PDF', exts: ['pdf'], open: true, place: true, export: true },
  { id: 'psd', name: 'Photoshop', exts: ['psd', 'psb'], open: true, place: true, export: true },
  { id: 'dxf', name: 'AutoCAD DXF', exts: ['dxf'], open: true, place: true, export: true },
  { id: 'emf', name: 'Windows Metafile', exts: ['emf', 'wmf'], open: true, place: true, export: true },
  { id: 'images', name: 'Images', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp'], open: true, place: true },
  { id: 'png', name: 'PNG Image', exts: ['png'], export: true },
  { id: 'ico', name: 'Windows Icon', exts: ['ico'], export: true },
];
let formats = SHIPPED_FORMATS;
const FORMAT_ID = /^[a-z][a-z0-9-]{0,60}$/, FORMAT_EXT = /^[a-z0-9]{1,12}$/;
ipcMain.on('formats:set', (e, list) => {
  if (!win || e.sender !== win.webContents || !Array.isArray(list)) return;
  formats = list.slice(0, 100).filter((f) => f && FORMAT_ID.test(f.id) && typeof f.name === 'string' && Array.isArray(f.exts)).map((f) => ({
    id: f.id, name: f.name.slice(0, 60), exts: f.exts.filter((x) => FORMAT_EXT.test(x)).slice(0, 20),
    open: !!f.open, place: !!f.place, export: !!f.export, save: !!f.save,
  })).filter((f) => f.exts.length);
});
const unique = (list) => [...new Set(list)];
// What Open and Place offer.
function openFilters(purpose) {
  const art = unique(formats.filter((f) => (purpose === 'place' ? f.place : f.open)).flatMap((f) => f.exts));
  if (purpose === 'place') return [{ name: 'Artwork and Images', extensions: art }];
  return [
    { name: 'All Formats', extensions: [...brand.exts, ...art] },
    { name: brand.docType, extensions: brand.exts },
    ...formats.filter((f) => f.open).map((f) => ({ name: f.name, extensions: f.exts })),
  ];
}

// purpose is 'open', 'place', 'data' (a data file for data sets: CSV, or
// Illustrator's XML) or 'brushes' (a brush library: one of our documents or an
// .ai, read for its brushes only). Resolves { path, bytes } or null.
const DATA_FILTERS = [{ name: 'Data Sets', extensions: ['csv', 'txt', 'xml'] }];
// 'actions': a set of actions saved from the Actions panel (JSON).
const ACTION_FILTERS = [{ name: 'Action Sets', extensions: ['json'] }];
// 'stamps': map stamps exported from another document (JSON).
const STAMP_FILTERS = [{ name: 'Map Stamps', extensions: ['json'] }];
const brushFilters = () => [{ name: 'Brush Libraries', extensions: [...brand.exts, 'ai'] }];
// Where a brush library is looked for first: Illustrator's own, if it is installed.
async function brushFolder() {
  if (process.platform !== 'win32') return undefined;
  const adobe = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Adobe');
  try {
    const apps = (await fs.readdir(adobe)).filter((n) => /^Adobe Illustrator/.test(n)).sort().reverse();
    for (const a of apps) {
      const presets = path.join(adobe, a, 'Presets');
      for (const lang of await fs.readdir(presets).catch(() => [])) {
        const dir = path.join(presets, lang, 'Brushes');
        if (await fs.stat(dir).then((st) => st.isDirectory(), () => false)) return dir;
      }
    }
  } catch { /* not installed */ }
  return undefined;
}
ipcMain.handle('file:open', async (_e, purpose) => {
  const r = await dialog.showOpenDialog(win, {
    title: purpose === 'place' ? 'Place' : purpose === 'data' ? 'Import Data Sets' : purpose === 'brushes' ? 'Open Brush Library' : purpose === 'chain' ? 'Open Chain' : purpose === 'actions' ? 'Load Actions' : purpose === 'stamps' ? 'Import Map Stamps' : 'Open',
    filters: purpose === 'data' ? DATA_FILTERS : purpose === 'actions' ? ACTION_FILTERS : purpose === 'stamps' ? STAMP_FILTERS : purpose === 'brushes' ? brushFilters() : purpose === 'chain' ? [CHAIN_FILTER] : openFilters(purpose === 'place' ? 'place' : 'open'),
    ...(purpose === 'brushes' && { place: 'brushes', defaultPath: await brushFolder() }),
    properties: purpose === 'open' ? ['openFile', 'multiSelections'] : ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  if (purpose === 'data' || purpose === 'brushes' || purpose === 'actions' || purpose === 'stamps') {
    const filePath = r.filePaths[0];
    const { size } = await fs.stat(filePath);
    if (purpose === 'actions' && size > 8 * 1048576) throw new Error('The action set is bigger than 8 MB.');
    if (purpose === 'stamps' && size > 128 * 1048576) throw new Error('The stamps file is bigger than 128 MB.');
    if (purpose === 'data' && size > 64 * 1048576) throw new Error('The data file is bigger than 64 MB.');
    if (purpose === 'brushes' && size > 512 * 1048576) throw new Error('The brush library is bigger than 512 MB.');
    return { path: filePath, bytes: new Uint8Array(await fs.readFile(filePath)) };
  }
  if (purpose === 'chain' && path.extname(r.filePaths[0]).slice(1).toLowerCase() !== brand.chainExt) return null;
  const art = await readArt(r.filePaths[0]);
  if (purpose !== 'place') await remember(art.path);
  // Several chosen: the rest open as tabs that load when brought to the front
  // (app/js/tabs.js), so only their paths go back.
  if (purpose === 'open' && r.filePaths.length > 1) art.more = laterPaths(r.filePaths.slice(1));
  return art;
});

// Files the user chose this run (opened, dropped, started with), which a tab
// that let its document go (app/js/tabs.js) may read again when it is brought
// back. Kept by the main process, so a reload keeps them.
const reopenable = new Set();
const laterPaths = (list) => list.filter((p) => typeof p === 'string' && path.isAbsolute(p)).map((p) => { reopenable.add(p); return p; });
// Resolves { path, bytes }, { missing: true } if the file has gone, or null.
// How many pages a file has, for the page lists of documents not loaded
// (peek.js). Only files the page may open.
ipcMain.handle('file:peek-pages', async (_e, filePath) => {
  if (typeof filePath !== 'string' || !(await mayRead(filePath))) return null;
  return require('./peek').peekPages(filePath).catch(() => null);
});
ipcMain.handle('file:reopen', async (_e, filePath) => {
  if (typeof filePath !== 'string' || !(reopenable.has(filePath) || await recent.has(filePath))) return null;
  let art;
  try {
    art = await readArt(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    throw err;
  }
  await remember(art.path);
  return art;
});

// ---------- tabs put away (app/js/tabs.js) ----------
// A tab behind the one in front that has unsaved changes is written here and
// its document let go, so many open documents don't fill the page's memory.
// Each file is checked against the hash of what was written before it is
// read back, so only what this run wrote comes back. Each process has a
// folder of its own (a new window is a process sharing the user data), removed
// on quitting; at start, folders of processes no longer running go. A reload
// keeps it (the page's stash names its files).
const tabStoreRoot = () => path.join(app.getPath('userData'), 'tab-store');
const tabStoreDir = () => path.join(tabStoreRoot(), String(process.pid));
function clearStaleTabStores() {
  let names = [];
  try { names = fsSync.readdirSync(tabStoreRoot()); } catch { return; }
  for (const n of names) {
    const pid = Number(n);
    let alive = false;
    if (Number.isInteger(pid) && pid !== process.pid) try { process.kill(pid, 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; }
    if (!alive) try { fsSync.rmSync(path.join(tabStoreRoot(), n), { recursive: true, force: true }); } catch { /* in use */ }
  }
}
const STORE_KEY = /^[a-z0-9-]{8,64}$/;
const stored = new Map();   // key -> its pieces: [{ at, size, hash }]
const sha256 = (text) => require('crypto').createHash('sha256').update(text).digest('hex');
const clearTabStore = () => { stored.clear(); try { fsSync.rmSync(tabStoreDir(), { recursive: true, force: true }); } catch { /* in use or gone */ } };
ipcMain.handle('tabstore:write', async (e, key, text) => {
  if (!win || e.sender !== win.webContents || !STORE_KEY.test(String(key)) || typeof text !== 'string') throw new Error('Not a tab to put away.');
  const pieces = stored.get(key) || [], last = pieces.at(-1), bytes = Buffer.from(text, 'utf8');
  if (!pieces.length) await fs.mkdir(tabStoreDir(), { recursive: true });
  await fs.appendFile(path.join(tabStoreDir(), `${key}.json`), bytes);
  pieces.push({ at: last ? last.at + last.size : 0, size: bytes.length, hash: sha256(bytes) });
  stored.set(key, pieces);
  return true;
});
// Piece n of a stored tab: undefined past the last, null if it isn't what was written.
async function storedPiece(key, n) {
  const piece = stored.get(key)?.[n];
  if (!piece) return undefined;
  const bytes = Buffer.alloc(piece.size);
  try {
    const file = await fs.open(path.join(tabStoreDir(), `${key}.json`), 'r');
    try { await file.read(bytes, 0, piece.size, piece.at); } finally { await file.close(); }
  } catch { return null; }
  return sha256(bytes) === piece.hash ? bytes : null;
}
ipcMain.handle('tabstore:read', async (e, key, n) => {
  if (!win || e.sender !== win.webContents || !stored.has(String(key)) || !Number.isInteger(n) || n < 0) return null;
  const bytes = await storedPiece(key, n);
  return bytes ? bytes.toString('utf8') : bytes;
});
// What the page has to save: a document's text, or a tab put away ({ store }),
// whose file is made from its stored one a piece at a time.
function toWrite(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  if (!stored.has(data.store)) throw new Error('Its stored copy has gone.');
  return storedDocument((n) => storedPiece(data.store, n));
}
ipcMain.handle('tabstore:drop', async (_e, key) => {
  if (!stored.delete(String(key))) return;
  await fs.rm(path.join(tabStoreDir(), `${key}.json`), { force: true }).catch(() => {});
});

async function readArt(filePath) {
  send('file:reading', path.basename(filePath));
  const bytes = new Uint8Array(await fs.readFile(filePath));
  // Saving writes our own format, so only our files can be saved over: our
  // documents, and .ai files we wrote (checked again before each save).
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (brand.exts.includes(ext)) grantedPaths.add(filePath);
  else if (ext === 'ai' && isOwnAi(bytes)) aiPaths.set(filePath, 'opened');
  else if (ext === brand.chainExt) chainFiles.add(filePath);
  reopenable.add(filePath);
  openedFrom = path.dirname(filePath);
  return { path: filePath, bytes };
}

// The file the app was started with (double-clicked, or "Open with" in
// Explorer), then each file sent here since by a copy started with one while
// this one runs (second-instance, above). Asked for once the extensions have
// started, so it can go by their formats; the page asks until there are none.
const opensAs = (file) => openFilters('open')[0].extensions.includes(path.extname(file).slice(1).toLowerCase());
const startFiles = startArg ? [path.resolve(startArg)] : [];
// The rest waiting go back as paths (more), for tabs that load when brought
// to the front.
ipcMain.handle('file:start', async (e) => {
  if (!win || e.sender !== win.webContents) return null;
  while (startFiles.length) {
    const file = startFiles.shift();
    if (!opensAs(file)) continue;
    const art = await readArt(file);
    await remember(art.path);
    const more = startFiles.splice(0).filter(opensAs);
    if (more.length) art.more = laterPaths(more);
    return art;
  }
  return null;
});
app.on('second-instance', (_e, _argv, _cwd, data) => {
  const file = typeof data?.file === 'string' && path.isAbsolute(data.file) ? data.file : '', extension = extensionId(data?.extension);
  if (!file && !extension) return;
  if (file) startFiles.push(file);
  if (extension) wantedExtension = extension;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  if (started && file) send('file:waiting');
  if (started && extension) send('library:wanted');
});
ipcMain.handle('library:wanted', (e) => {
  if (!win || e.sender !== win.webContents) return '';
  const id = wantedExtension;
  wantedExtension = '';
  return id;
});
// A file dropped on the window that opens rather than being placed (our own
// documents, anything dropped on the tabs). Only a dropped file's path comes
// here (preload.js), so it is one the user chose.
ipcMain.handle('file:open-dropped', async (e, filePath) => {
  if (!win || e.sender !== win.webContents || typeof filePath !== 'string' || !path.isAbsolute(filePath) || !opensAs(filePath)) return null;
  const art = await readArt(filePath);
  await remember(art.path);
  return art;
});
// A dropped file to open later, in a tab that loads when brought to the front:
// only its path is kept.
ipcMain.handle('file:later-dropped', async (e, filePath) => {
  if (!win || e.sender !== win.webContents || typeof filePath !== 'string' || !path.isAbsolute(filePath) || !opensAs(filePath)) return null;
  return laterPaths([filePath])[0];
});

// ---------- Document Chain files (app/extensions/document-chain) ----------
// A chain file is a small JSON file listing its documents' paths, relative to
// itself where they can be, as an InDesign book does. Opening one the user
// chose (File > Open, Open Recent, a dropped or started file) lets the page
// read the documents it lists, those that open as documents; writing one
// takes only documents the page may read already, so a chain file never
// widens what the page can read.
const CHAIN_FILTER = { name: 'Document Chain', extensions: [brand.chainExt] };
const CHAIN_FORMAT = `${brand.id}-chain`;
const chainFiles = new Set();   // chain files opened or chosen in Save
const mayRead = async (p) => reopenable.has(p) || await recent.has(p);
// What a member path in a chain file stands for: an absolute path, or one
// relative to the chain file's folder.
const memberPath = (file, p) => path.normalize(path.isAbsolute(p) ? p : path.resolve(path.dirname(file), p));
ipcMain.handle('chain:read', async (e, file) => {
  if (!win || e.sender !== win.webContents || !chainFiles.has(file)) return null;
  const text = await fs.readFile(file, 'utf8');
  if (text.length > 4 * 1048576) throw new Error('That chain file is too big.');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${path.basename(file)} isn't a document chain.`); }
  if (!data || data.format !== CHAIN_FORMAT || !Array.isArray(data.members)) throw new Error(`${path.basename(file)} isn't a document chain.`);
  const members = [];
  for (const m of data.members.slice(0, 500)) {
    if (!m || typeof m.path !== 'string' || !m.path.trim()) continue;
    const p = memberPath(file, m.path.trim());
    if (!opensAs(p) || path.extname(p).slice(1).toLowerCase() === brand.chainExt) continue;
    reopenable.add(p);
    const missing = !(await fs.access(p).then(() => true, () => false));
    members.push({ path: p, missing, pages: m.pages, first: m.first, last: m.last });
  }
  return { path: file, name: typeof data.name === 'string' ? data.name.slice(0, 120) : path.basename(file, path.extname(file)), keep: data.keep, members, pdf: data.pdf && typeof data.pdf === 'object' ? data.pdf : null };
});
// Where a new chain file goes. Resolves its path, or null.
ipcMain.handle('chain:choose-save', async (e, defaultPath) => {
  if (!win || e.sender !== win.webContents) return null;
  const r = await savePlace.save(win, { title: 'Save Chain', defaultPath: String(defaultPath || ''), filters: [CHAIN_FILTER] });
  if (r.canceled || !r.filePath) return null;
  let file = r.filePath;
  if (path.extname(file).toLowerCase() !== `.${brand.chainExt}`) file += `.${brand.chainExt}`;
  chainFiles.add(file);
  return file;
});
// Writes a chain file opened or chosen before: { name, keep, pdf, members:
// [{ path, pages, first, last }] }. Refuses documents the page may not read.
ipcMain.handle('chain:write', async (e, file, chain) => {
  if (!win || e.sender !== win.webContents || !chainFiles.has(file) || !chain || !Array.isArray(chain.members)) throw new Error('Not a chain file to write.');
  const num = (v) => (Number.isInteger(v) && v >= 0 && v < 1e6 ? v : undefined);
  const members = [], refused = [];
  for (const m of chain.members.slice(0, 500)) {
    const p = typeof m?.path === 'string' && path.isAbsolute(m.path) ? path.normalize(m.path) : '';
    if (!p || !(await mayRead(p))) { refused.push(String(m?.path || '?')); continue; }
    const rel = path.relative(path.dirname(file), p);
    members.push({ path: rel && !path.isAbsolute(rel) && !rel.startsWith(`..${path.sep}..${path.sep}..`) ? rel : p, pages: num(m.pages), first: num(m.first), last: num(m.last) });
  }
  if (refused.length) throw new Error(`These files haven't been opened here, so the chain can't list them; add them again with Edit Chain…:\n${refused.slice(0, 20).join('\n')}`);
  const data = { format: CHAIN_FORMAT, version: 1, name: String(chain.name || '').slice(0, 120), keep: num(chain.keep), members, ...(chain.pdf && typeof chain.pdf === 'object' && { pdf: chain.pdf }) };
  await writeAtomic(file, JSON.stringify(data, null, 1));
  await remember(file);
  return true;
});
// Saves our document beside a member that has no file of ours yet (an
// Illustrator file), under the member's name, or that name with a number when
// it is taken: only a member the page may read, only our kind of document,
// never over a file that is there. Resolves the path, which saves again from
// then on.
ipcMain.handle('chain:save-beside', async (e, member, text, opts) => {
  if (!win || e.sender !== win.webContents || typeof member !== 'string' || !path.isAbsolute(member) || !(await mayRead(member))) throw new Error('Not a document of the chain.');
  if (!Array.isArray(text) || !text.every((t) => typeof t === 'string') || !/^\s*\{\s*"format"\s*:/.test(String(text[0]).slice(0, 200))) throw new Error('Not a document.');
  const base = path.join(path.dirname(member), path.basename(member, path.extname(member)));
  return writeNew(base, text, opts);
});
// Writes a new document at base, or base 2, base 3… if that name is in use, so
// nothing is ever replaced. Resolves its path.
async function writeNew(base, data, opts) {
  for (let n = 1; n < 1000; n++) {
    const file = `${base}${n > 1 ? ` ${n}` : ''}.${brand.ext}`;
    // Taken by making it: fails when the name is in use.
    try { await (await fs.open(file, 'wx')).close(); } catch (err) { if (err.code === 'EEXIST') continue; throw err; }
    try { await writeAtomic(file, data, { compress: opts?.compress === true }); } catch (err) { await fs.rm(file, { force: true }).catch(() => {}); throw err; }
    grantedPaths.add(file);
    reopenable.add(file);
    await remember(file);
    return file;
  }
  throw new Error(`No free name for ${path.basename(base)}.`);
}

// Several documents saved together (app/extensions/super-saver). New files go
// only into folders given out here: beside a file the page may read, Documents,
// or one the user chose.
const saveFolders = new Set();
let lastFolder = '';
const fromPage = (e) => win && e.sender === win.webContents;
ipcMain.handle('saver:folder', async (e, source) => {
  if (!fromPage(e)) return '';
  const beside = typeof source === 'string' && path.isAbsolute(source) && await mayRead(source) ? path.dirname(source) : '';
  const dir = beside || lastFolder || await lastFolders.last('save');
  saveFolders.add(dir);
  return dir;
});
ipcMain.handle('saver:choose-folder', async (e, dir) => {
  if (!fromPage(e)) return '';
  const r = await savePlace.folder(win, { defaultPath: String(dir || ''), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return '';
  lastFolder = r.filePaths[0];
  lastFolders.saved(lastFolder);
  saveFolders.add(lastFolder);
  return lastFolder;
});
ipcMain.handle('saver:save-new', async (e, dir, name, data, opts) => {
  if (!fromPage(e) || !saveFolders.has(dir)) throw new Error('Not a folder chosen for new files.');
  if (Array.isArray(data) ? !data.every((t) => typeof t === 'string') || !/^\s*\{\s*"format"\s*:/.test(String(data[0]).slice(0, 200)) : !data?.store) throw new Error('Not a document.');
  return writeNew(path.join(dir, fileStem(name, brand.ext)), toWrite(data), opts);
});
// Copies a document the page may read to an Originals folder beside it, as it
// is on disk (backup.js). Resolves the copy's path.
ipcMain.handle('file:back-up', async (e, file) => {
  if (!win || e.sender !== win.webContents || typeof file !== 'string' || !path.isAbsolute(file) || !(grantedPaths.has(file) || aiPaths.has(file) || await mayRead(file))) throw new Error('Not an open document.');
  return backUp(file);
});
// For each path: whether the page may read it and whether it is there.
ipcMain.handle('chain:status', async (_e, paths) => Promise.all((Array.isArray(paths) ? paths : []).slice(0, 500).map(async (p) => {
  const ok = typeof p === 'string' && path.isAbsolute(p) && await mayRead(p);
  return { path: p, ok, missing: ok ? !(await fs.access(p).then(() => true, () => false)) : false };
})));

// A Document Chain's PDF: each document's pages are printed to a file in the
// job's own folder (export:pdf with opts.part), then put together, in order,
// into the file chosen at the start. Nothing else is read or written.
const chainJobs = new Map();   // token -> { dir, out }
ipcMain.handle('chain:pdf-begin', async (e, defaultPath) => {
  if (!win || e.sender !== win.webContents) return null;
  const r = await savePlace.save(win, { title: 'Export Chain PDF', defaultPath: String(defaultPath || ''), filters: [SAVE_FILTERS.pdf] });
  if (r.canceled || !r.filePath) return null;
  const token = require('crypto').randomUUID();
  chainJobs.set(token, { dir: await fs.mkdtemp(path.join(app.getPath('temp'), `${brand.id}-chain-`)), out: r.filePath });
  exported.add(r.filePath);
  return { token, path: r.filePath };
});
const partFile = (job, index) => path.join(job.dir, `part-${String(index).padStart(4, '0')}.pdf`);
ipcMain.handle('chain:pdf-end', async (_e, token, opts = {}) => {
  const job = chainJobs.get(token);
  if (!job) throw new Error('That PDF is no longer being made.');
  chainJobs.delete(token);
  try {
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber } = require('pdf-lib');
    const out = await PDFDocument.create({ updateMetadata: false });
    const nums = [];
    for (const name of (await fs.readdir(job.dir)).filter((n) => /^part-\d+\.pdf$/.test(n)).sort()) {
      const part = await PDFDocument.load(await fs.readFile(path.join(job.dir, name)), { updateMetadata: false });
      const at = out.getPageCount();
      // Its page labels, carried on from where the pages before it end.
      const labels = part.catalog.lookupMaybe(PDFName.of('PageLabels'), PDFDict)?.lookupMaybe(PDFName.of('Nums'), PDFArray);
      for (let i = 0; labels && i + 1 < labels.size(); i += 2) {
        const k = labels.lookup(i), d = labels.lookup(i + 1);
        if (!(k instanceof PDFNumber) || !(d instanceof PDFDict)) continue;
        const label = {};
        for (const key of ['S', 'St', 'P']) { const v = d.get(PDFName.of(key)); if (v) label[key] = v; }
        // One that only carries on from the run before isn't needed.
        const where = at + k.asNumber(), start = label.St instanceof PDFNumber ? label.St.asNumber() : 1, prev = nums.length ? nums[nums.length - 2] : null, run = nums.at(-1);
        if (run && String(run.S) === String(label.S) && String(run.P) === String(label.P) && (run.St instanceof PDFNumber ? run.St.asNumber() : 1) + (where - prev) === start) continue;
        nums.push(where, label);
      }
      for (const page of await out.copyPages(part, part.getPageIndices())) out.addPage(page);
    }
    if (nums.length) out.catalog.set(PDFName.of('PageLabels'), out.context.obj({ Nums: nums.map((v) => (typeof v === 'number' ? v : out.context.obj(v))) }));
    if (/^TwoPage(Left|Right)$/.test(opts.layout)) out.catalog.set(PDFName.of('PageLayout'), PDFName.of(opts.layout));
    const text = (v) => String(v ?? '').slice(0, 300);
    if (text(opts.title)) out.setTitle(text(opts.title));
    if (text(opts.author)) out.setAuthor(text(opts.author));
    out.setCreator(brand.name);
    out.setProducer(brand.name);
    out.setCreationDate(new Date());
    out.setModificationDate(new Date());
    const bytes = await out.save({ useObjectStreams: false });
    await writeAtomic(job.out, bytes);
    return { path: job.out, bytes: bytes.byteLength, pages: out.getPageCount() };
  } finally {
    await fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
  }
});
ipcMain.handle('chain:pdf-cancel', async (_e, token) => {
  const job = chainJobs.get(token);
  if (!job) return;
  chainJobs.delete(token);
  await fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
});

// ---------- questions for the user ----------
// Asked in the page's own modal (app/js/dialog.js answerMain), so they look
// like the rest of the app: { message, detail, buttons, defaultId, cancelId }
// resolves the index of the button pressed. The page says at once that it
// took the question; if it hasn't started, or doesn't take it within a moment
// (it may be broken), the system's box asks instead. close: true is the
// unsaved-changes question, which the page answers itself (1: close, 2: stay),
// saving first if asked to.
let askCount = 0;
const asked = new Map();   // id -> { resolve, timer, q }
function askUser(q) {
  const native = () => dialog.showMessageBox(win, {
    type: q.type || 'question', buttons: q.buttons, defaultId: q.defaultId, cancelId: q.cancelId,
    message: q.message, detail: q.detail, noLink: true,
  }).then((r) => r.response);
  if (!win || win.isDestroyed()) return Promise.resolve(q.cancelId ?? 0);
  if (!started) return native();
  return new Promise((resolve) => {
    const id = ++askCount;
    const timer = setTimeout(() => { asked.delete(id); native().then(resolve); }, 1500);
    asked.set(id, { resolve, timer, q });
    send('dialog:ask', id, { close: !!q.close, message: q.message, detail: q.detail || '', buttons: q.buttons, defaultId: q.defaultId, cancelId: q.cancelId });
  });
}
ipcMain.on('dialog:took', (e, id) => {
  if (win && e.sender === win.webContents) clearTimeout(asked.get(id)?.timer);
});
ipcMain.on('dialog:answer', (e, id, n) => {
  const a = asked.get(id);
  if (!a || !win || e.sender !== win.webContents) return;
  asked.delete(id);
  clearTimeout(a.timer);
  a.resolve(Number.isInteger(n) && n >= 0 && n < a.q.buttons.length ? n : (a.q.cancelId ?? 0));
});
// A page that goes away mid-question leaves it unanswered: the answer is Cancel.
function dropQuestions() {
  for (const [id, a] of asked) { clearTimeout(a.timer); asked.delete(id); a.resolve(a.q.cancelId ?? 0); }
}

// ---------- the system clipboard ----------
// Copy keeps the objects in the page and leaves a token of its own here, so
// Paste can tell whether something was copied elsewhere since. What was is
// read by the page from a paste event (Chromium's clipboard reading gives it
// files copied in Explorer, which Electron's can't), which clip:paste makes
// happen for Edit > Paste.
const CLIP_FORMAT = `application/x-${brand.id}-copy`;
let clipToken = '';
ipcMain.on('clip:mark', (e) => {
  if (!win || e.sender !== win.webContents) return;
  clipToken = `${process.pid}-${Date.now()}-${Math.random()}`;
  clipboard.writeBuffer(CLIP_FORMAT, Buffer.from(clipToken));
});
ipcMain.handle('clip:mine', (e) => !!(win && e.sender === win.webContents && clipToken
  && clipboard.readBuffer(CLIP_FORMAT).toString() === clipToken));
ipcMain.on('clip:paste', (e) => {
  if (win && e.sender === win.webContents) win.webContents.paste();
});

// ---------- recent files ----------
// The menu lists the newest; the page's picker (app/js/recent.js) lists and
// searches them all. The page can only ask for files that are on the list.

// The menu is the page's (app/js/menus.js): it sends it whenever it comes
// out different, and it is built again here when the recent files change.
let menuTree = null;
// The extensions to load, looked for afresh each time the page asks.
ipcMain.handle('extensions:list', () => extensions.list(workspace.extensionRoots(extensions.BASE), workspace.isSafe() ? [] : workspace.disabled()));
// Building the menu holds the window, and a start asks for it again with every
// extension that adds to it: once they are quiet is enough.
const showMenu = soon(async () => buildMenu((id) => send('menu', id), { reload: () => reloadPage(true) }, (await recent.list()).slice(0, 10), menuTree, await helpItems(), corner ? null : pauseItem()), () => (started ? 60 : 300));
// Pause Processes, at the far right of the menu line on Windows
// (menu-corner.js), else last on it (app/js/pause.js): the main process's
// own, so it can be pressed whatever the page is busy with.
let pauseNow = { state: 'off', offer: false, stopping: false };
const pauseWatch = require('./pause-watch').watch((now) => {
  if (Object.keys(now).every((k) => now[k] === pauseNow[k])) return;
  pauseNow = now;
  if (corner) corner.show(now); else showMenu().catch(() => {});
});
const togglePause = () => { if (pauseWatch.press()) send('menu', 'pause-processes'); };
// Stop All Processes, offered when a pause hasn't helped: the agents' programs
// from here, since the page may not be answering, and the rest by the page.
const stopAllProcesses = () => {
  if (!pauseWatch.stop()) return;
  backdoor.stopAll();
  send('menu', 'stop-all-processes');
};
const pauseItem = () => ({
  label: { off: 'Pause Processes', pausing: 'Pausing…', paused: '\u25B6 Resume Processes' }[pauseNow.state], toggle: togglePause,
  stop: pauseNow.offer ? { label: pauseNow.stopping ? 'Stopping…' : 'Stop All Processes', press: stopAllProcesses } : null,
});
ipcMain.on('menu:set', (e, tree) => {
  if (!win || e.sender !== win.webContents || !Array.isArray(tree)) return;
  menuTree = tree;
  showMenu().catch((err) => console.error('Could not build the menu:', err));
});
// Keeping the list must never stop a file opening or saving.
async function remember(filePath) {
  if (path.extname(filePath).slice(1).toLowerCase() === brand.packExt) return;   // installed, not a document
  try {
    await recent.add(filePath);
    await showMenu();
  } catch (err) {
    console.error('Could not update the recent files:', err);
  }
}

ipcMain.handle('recent:list', (_e, beside) => recent.list(beside));
// Resolves { path, bytes }, { missing: true } if the file has gone, or null.
ipcMain.handle('recent:open', async (_e, filePath) => {
  if (!(await recent.has(filePath))) return null;
  let art;
  try {
    art = await readArt(String(filePath));
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    throw err;
  }
  await remember(art.path);
  return art;
});
// Each window is a process of its own, so a new window is a new process.
ipcMain.handle('recent:open-window', async (_e, filePath) => {
  if (!(await recent.has(filePath))) return false;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Its own window, not a tab in this one (second-instance), with this one's data folder.
  const own = process.argv.filter((a) => a.startsWith('--data-dir='));
  const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--new-window', ...own, String(filePath)];
  spawn(process.execPath, args, { detached: true, stdio: 'ignore', env }).unref();
  return true;
});
ipcMain.handle('recent:remove', async (_e, filePath) => {
  await recent.remove(filePath);
  await showMenu();
});
ipcMain.handle('recent:clear', async () => {
  await recent.clear();
  await showMenu();
});

// A picture linked from the Illustrator file opened last: from where the file
// says, or else from beside the file. The path comes out of that file, so only
// pictures on this computer's own drives are read. Resolves bytes or null.
let openedFrom = '';
ipcMain.handle('file:linked', async (_e, wanted) => {
  const file = path.normalize(String(wanted)), name = path.win32.basename(file);
  if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) return null;
  const places = [path.join(openedFrom, name), path.join(openedFrom, 'Links', name)];
  if (/^[a-z]:\\/i.test(file) || (path.sep === '/' && file.startsWith('/'))) places.unshift(file);
  for (const p of places) {
    try {
      return new Uint8Array(await fs.readFile(p));
    } catch { /* try the next */ }
  }
  return null;
});

// Files exported in this session: the only ones the page may ask to have opened.
const exported = new Set();
ipcMain.handle('file:show', async (_e, filePath) => {
  if (!exported.has(filePath)) return false;
  return !(await shell.openPath(filePath));
});

// Our own document, and what exports always need even with their format's
// extension off (asset export and slices write PNG and SVG).
const SAVE_FILTERS = {
  doc: { name: brand.docType, extensions: [brand.ext] },
  svg: { name: 'SVG Image', extensions: ['svg'] },
  pdf: { name: 'PDF', extensions: ['pdf'] },
  png: { name: 'PNG Image', extensions: ['png'] },
  jpg: { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] },
};
const saveFilter = (kind) => {
  const f = kind !== 'doc' && formats.find((x) => x.id === kind && (x.export || x.save));
  return f ? { name: f.name, extensions: f.exts } : SAVE_FILTERS[kind] || SAVE_FILTERS.doc;
};

// kind is 'doc' or a format's id, data is text or bytes. Resolves the chosen
// path, or '' if cancelled. With several files ([{ suffix, data }]) each gets
// its suffix added to the chosen name.
ipcMain.handle('file:save-as', async (_e, { kind, defaultPath, data, files }) => {
  const r = await savePlace.save(win, { defaultPath, filters: [saveFilter(kind)] });
  if (r.canceled || !r.filePath) return '';
  if (kind === 'doc') grantedPaths.add(r.filePath);
  else exported.add(r.filePath);
  if (kind === 'doc' && !files) {
    await writeAtomic(r.filePath, data);
    await remember(r.filePath);
    return r.filePath;
  }
  if (files) {
    const { dir, name, ext } = path.parse(r.filePath);
    const targets = files.map((f) => ({ data: f.data, file: path.join(dir, `${name}${String(f.suffix).replace(/[\\/:*?"<>|]/g, '-')}${ext}`) }));
    const taken = [];
    for (const t of targets) if (await fs.access(t.file).then(() => true, () => false)) taken.push(path.basename(t.file));
    if (taken.length) {
      const response = await askUser({
        type: 'warning', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1,
        message: `${taken.length === 1 ? `${taken[0]} already exists` : `${taken.length} of these files already exist`}. Replace?`, detail: taken.slice(0, 12).join('\n'),
      });
      if (response) return '';
    }
    // The page's loading bar says it is being written (loading.js).
    send('file:reading', path.basename(r.filePath));
    for (const t of targets) await writeAtomic(t.file, t.data);
    return r.filePath;
  }
  send('file:reading', path.basename(r.filePath));
  await writeAtomic(r.filePath, data);
  return r.filePath;
});

// The page's CMYK table, checked: it comes from the page, so only 6-digit
// hex keys with four finite numbers (clamped to 0..1) get through.
function cmykTable(v) {
  if (!v || typeof v !== 'object') return null;
  const inks = {}, src = v.inks && typeof v.inks === 'object' ? v.inks : {};
  let kept = 0, seen = 0;
  for (const key in src) {
    if (++seen > 40000 || kept >= 20000) break;
    if (!Object.prototype.hasOwnProperty.call(src, key) || !/^[0-9a-f]{6}$/.test(key)) continue;
    const c = src[key];
    if (!Array.isArray(c) || c.length !== 4) continue;
    const n = c.map(Number);
    if (!n.every(Number.isFinite)) continue;
    inks[key] = n.map((x) => Math.min(1, Math.max(0, x)));
    kept++;
  }
  const registration = typeof v.registration === 'string' && /^[0-9a-f]{6}$/.test(v.registration) ? v.registration : null;
  return { inks, registration };
}

// What printing can't give a PDF: each page's trim and bleed boxes
// ([left, top, width, height] in points from the page's top left), page
// labels ([{ at, style, start, prefix }]: the numbers a viewer shows), the
// title and author, how facing pages open, and CMYK colour (opts.cmyk:
// { inks: { rrggbb: [c, m, y, k] }, registration: 'rrggbb' }, pdf-cmyk.js).
async function finishPdf(bytes, opts) {
  const { PDFDocument, PDFName, PDFHexString } = require('pdf-lib');
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const cmyk = cmykTable(opts.cmyk);
  if (cmyk) require('./pdf-cmyk').cmykDocument(pdf, cmyk);
  const pages = pdf.getPages(), num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  (Array.isArray(opts.boxes) ? opts.boxes : []).slice(0, pages.length).forEach((b, i) => {
    const page = pages[i], W = page.getWidth(), H = page.getHeight();
    // PDF measures from the bottom left; a box never leaves its page.
    const box = (v) => {
      const [l, t, w, h] = (Array.isArray(v) ? v : []).map(num);
      const x = Math.min(W, Math.max(0, l)), y = Math.min(H, Math.max(0, H - t - h));
      return [x, y, Math.max(0, Math.min(W - x, w)), Math.max(0, Math.min(H - y, h))];
    };
    if (b?.bleed) page.setBleedBox(...box(b.bleed));
    if (b?.trim) page.setTrimBox(...box(b.trim));
  });
  const runs = (Array.isArray(opts.labels) ? opts.labels : []).filter((r) => Number.isInteger(r?.at) && r.at >= 0 && r.at < pages.length);
  if (runs.length) {
    const nums = [];
    for (const r of runs.sort((a, b) => a.at - b.at)) {
      const label = { S: ['D', 'r', 'R', 'a', 'A'].includes(r.style) ? r.style : 'D', St: Math.max(1, Math.round(num(r.start)) || 1) };
      if (r.prefix) label.P = PDFHexString.fromText(String(r.prefix).slice(0, 20));
      nums.push(r.at, label);
    }
    pdf.catalog.set(PDFName.of('PageLabels'), pdf.context.obj({ Nums: nums }));
  }
  if (/^TwoPage(Left|Right)$/.test(opts.layout)) pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of(opts.layout));
  const text = (v) => String(v ?? '').slice(0, 300);
  if (text(opts.info?.title)) pdf.setTitle(text(opts.info.title));
  if (text(opts.info?.author)) pdf.setAuthor(text(opts.info.author));
  pdf.setCreator(brand.name);
  pdf.setProducer(brand.name);
  pdf.setCreationDate(new Date());
  pdf.setModificationDate(new Date());
  // Plain objects, not object streams: older print software reads those.
  return pdf.save({ useObjectStreams: false });
}

// One page's SVG to go into a page of several, sized in inches. Ids are
// the whole page's, so each sheet's are made its own: otherwise every sheet's
// "page-clip" would be the first sheet's, and later pages would be clipped
// away. (Type is escaped in our SVG, so id=" and href="# only ever occur as
// markup.)
function sheetMarkup(svg, i, inW, inH) {
  const p = `s${i}-`;
  return String(svg).replace(/^<\?xml[^>]*\?>\s*/, '').replace(/ width="[^"]*" height="[^"]*"/, ` width="${inW}in" height="${inH}in"`)
    .replace(/\bid="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)\s]+)\)/g, `url(#${p}$1)`).replace(/href="#([^"]+)"/g, `href="#${p}$1"`);
}

// Prints SVGs ([{ svg, width, height }]) to a vector PDF, one to a page, at
// Illustrator's 72 px to the inch. Resolves the PDF's bytes. opts, when
// given, is what finishPdf adds.
ipcMain.handle('export:pdf', async (_e, pages, opts) => {
  let css = '', body = '';
  pages.forEach(({ svg, width, height }, i) => {
    const inW = Number(width) / 72, inH = Number(height) / 72;
    css += `@page p${i}{size:${inW}in ${inH}in;margin:0}#p${i}{page:p${i};height:${inH}in;overflow:hidden;break-after:page}#p${i}:last-child{break-after:auto}`;
    body += `<div id="p${i}">${sheetMarkup(svg, i, inW, inH)}</div>`;
  });
  const html = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`
    + `<style>${css}html,body{margin:0}svg{display:block}</style>${body}`;
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), `${brand.id}-`));
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    const file = path.join(dir, 'page.html');
    await fs.writeFile(file, html);
    await page.loadFile(file);
    const bytes = new Uint8Array(await page.webContents.printToPDF({
      preferCSSPageSize: true, printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 },
    }));
    const done = opts && typeof opts === 'object' ? await finishPdf(bytes, opts) : bytes;
    // A piece of a Document Chain's PDF goes to its job's folder.
    const job = opts?.part && chainJobs.get(opts.part.token);
    if (job && Number.isInteger(opts.part.index) && opts.part.index >= 0) {
      await fs.writeFile(partFile(job, opts.part.index), done);
      return { bytes: done.byteLength };
    }
    return done;
  } finally {
    page.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------- spelling (app/extensions/spelling) ----------

// On Windows the system's checker answers (electron/spell.js), in the
// language asked for, else those the system and the session use; elsewhere
// check and suggest resolve null and the preload asks webFrame (Hunspell) itself.
const spellLanguages = (e, wanted) => {
  let own = [];
  try { own = e.sender.session.getSpellCheckerLanguages(); } catch { /* none */ }
  return [...new Set([wanted, ...app.getPreferredSystemLanguages(), app.getSystemLocale(), ...own, 'en-US'].filter((t) => typeof t === 'string' && /^[\w-]{2,20}$/.test(t)))];
};
ipcMain.handle('spell:check', (e, words, language) => spell.check(spellLanguages(e, language), words));
ipcMain.handle('spell:suggest', (e, word, language) => spell.suggest(spellLanguages(e, language), word));
ipcMain.handle('spell:languages', () => spell.languages());
// Adds a word to the session's dictionary and the system's.
ipcMain.handle('spell:add', async (e, word, language) => {
  if (typeof word !== 'string' || !word || word.length > 100 || /[\s\u0000-\u001f]/.test(word)) return false;
  let ok = false;
  try { ok = !!e.sender.session.addWordToSpellCheckerDictionary(word); } catch { /* not available */ }
  return (await spell.add(spellLanguages(e, language), word)) || ok;
});
app.on('will-quit', () => spell.stop());
// Reading the lettering in a picture (app/extensions/outline-spellcheck).
ipcMain.handle('read-text:read', (_e, png, language) => readText.read(png, language));
ipcMain.handle('read-text:languages', () => readText.languages());
app.on('will-quit', () => readText.stop());

// ---------- printing (app/js/print.js) ----------

// The system's locale ('en-GB'), which says whether Letter or A4 is the usual
// paper; the page's own language is the app's, not the region's.
ipcMain.handle('print:locale', () => app.getSystemLocale());

// The printers: [{ name, label, isDefault }].
ipcMain.handle('print:printers', async () => {
  const list = await win.webContents.getPrintersAsync().catch(() => []);
  return list.map((p) => ({ name: String(p.name), label: String(p.displayName || p.name), isDefault: !!p.isDefault }));
});

// Prints sheets ([{ svg }], all one paper size) on a printer. opts: { printer,
// copies, collate, colour, paper: { width, height } in points as the sheets
// lie, title (the job's name), dialog (show the system's print dialog instead
// of printing straight away) }. Resolves { ok, reason }.
ipcMain.handle('print:run', async (_e, sheets, opts = {}) => {
  const list = Array.isArray(sheets) ? sheets : [];
  if (!list.length) return { ok: false, reason: 'Nothing to print' };
  const W = Number(opts.paper?.width), H = Number(opts.paper?.height);
  if (!(W >= 36 && H >= 36 && W <= 14400 && H <= 14400)) return { ok: false, reason: 'Bad paper size' };
  const inW = W / 72, inH = H / 72;
  const body = list.map(({ svg }, i) => `<div class="p">${sheetMarkup(svg, i, inW, inH)}</div>`).join('');
  // The job's name in the printer's queue is the page's title.
  const title = String(opts.title || brand.name).replace(/[<>&]/g, '').slice(0, 200);
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>${title}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`
    + `<style>@page{size:${inW}in ${inH}in;margin:0}html,body{margin:0}.p{width:${inW}in;height:${inH}in;overflow:hidden;break-after:page}.p:last-child{break-after:auto}svg{display:block}</style>${body}`;
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), `${brand.id}-`));
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    const file = path.join(dir, 'print.html');
    await fs.writeFile(file, html);
    await page.loadFile(file);
    const printers = await page.webContents.getPrintersAsync().catch(() => []);
    const deviceName = printers.some((p) => p.name === opts.printer) ? opts.printer : undefined;
    // The paper as it comes out of the printer, which turns it for landscape.
    const microns = (pt) => Math.round((pt / 72) * 25400);
    const pageSize = { width: microns(Math.min(W, H)), height: microns(Math.max(W, H)) };
    return await new Promise((resolve) => {
      page.webContents.print({
        silent: !opts.dialog,
        printBackground: true,
        deviceName,
        copies: Math.min(999, Math.max(1, Math.round(Number(opts.copies)) || 1)),
        collate: opts.collate !== false,
        color: opts.colour !== false,
        landscape: W > H,
        pageSize,
        margins: { marginType: 'none' },
      }, (ok, reason) => resolve({ ok: !!ok, reason: ok ? '' : String(reason || '') }));
    });
  } finally {
    page.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// Writes files ([{ name, data }]) into a folder the user picks. A name may
// hold one sub-folder ('2x/icon@2x.png'). Resolves the folder, or ''.
const SAFE_NAME = (seg) => seg.replace(/[\\:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').slice(0, 200);
ipcMain.handle('file:export-folder', async (_e, files) => {
  const list = (Array.isArray(files) ? files : []).slice(0, 10000).map((f) => {
    const parts = String(f?.name ?? '').split('/').map(SAFE_NAME).filter((p) => p && p !== '.' && p !== '..');
    return { parts: parts.slice(-2), data: f?.data };
  }).filter((f) => f.parts.length && (typeof f.data === 'string' || f.data instanceof Uint8Array));
  if (!list.length) return '';
  const r = await savePlace.folder(win, { title: 'Choose a Location', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return '';
  const dir = r.filePaths[0];
  const targets = list.map((f) => ({ data: f.data, file: path.join(dir, ...f.parts), shown: f.parts.join('/') }));
  const taken = [];
  for (const t of targets) if (await fs.access(t.file).then(() => true, () => false)) taken.push(t.shown);
  if (taken.length) {
    const response = await askUser({
      type: 'warning', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${taken.length === 1 ? `${taken[0]} already exists` : `${taken.length} of these files already exist`}. Replace?`, detail: taken.slice(0, 12).join('\n'),
    });
    if (response) return '';
  }
  send('file:reading', targets.length > 1 ? `${targets.length} files` : path.basename(targets[0].file));
  for (const t of targets) {
    await fs.mkdir(path.dirname(t.file), { recursive: true });
    await writeAtomic(t.file, t.data);
  }
  return dir;
});

ipcMain.handle('file:write', async (_e, filePath, text, opts) => {
  if (!grantedPaths.has(filePath)) throw new Error(`${brand.name} has no permission to write ${filePath}`);
  await writeAtomic(filePath, toWrite(text), { compress: opts?.compress === true });
  if (toRemember.delete(filePath)) await remember(filePath);
  return filePath;
});

// ---------- saving as .ai (ai-container.js) ----------
// The .ai files the page may write, path -> 'chosen' (in Save As) or 'opened'
// (opened as a file we wrote). An opened one is looked at again before every
// save: if anything else has saved over it since, we won't.
const aiPaths = new Map();
// Paths chosen in Save As, added to Open Recent once written.
const toRemember = new Set();

// Save As for a document: our own document ('doc') or Adobe Illustrator
// ('ai', while its extension is on; the page says so in kinds), the kind
// named in first listed first. Resolves { path, kind } or null. Replacing an
// .ai that we didn't write asks first. Only these two can be written here.
const AI_FILTER = { name: 'Adobe Illustrator', extensions: ['ai'] };
ipcMain.handle('file:choose-save', async (_e, { defaultPath, first, kinds = ['doc', 'ai'] } = {}) => {
  const ai = Array.isArray(kinds) && kinds.includes('ai');
  const filters = !ai ? [SAVE_FILTERS.doc] : first === 'ai' ? [AI_FILTER, SAVE_FILTERS.doc] : [SAVE_FILTERS.doc, AI_FILTER];
  const r = await savePlace.save(win, { defaultPath: String(defaultPath || ''), filters });
  if (r.canceled || !r.filePath) return null;
  let file = r.filePath;
  const ext = path.extname(file).toLowerCase(), kind = ai && ext === '.ai' ? 'ai' : 'doc';
  if (kind === 'doc' && ext !== `.${brand.ext}`) file += `.${brand.ext}`;
  if (kind === 'ai') {
    const old = await fs.readFile(file).catch(() => null);
    if (old && !isOwnAi(old)) {
      const response = await askUser({
        type: 'warning', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1,
        message: `${path.basename(file)} was not saved by ${brand.name}, so whatever in it only Illustrator understands will not be in the file that replaces it.`,
      });
      if (response) return null;
    }
    aiPaths.set(file, 'chosen');
  } else grantedPaths.add(file);
  toRemember.add(file);
  return { path: file, kind };
});

// Writes an .ai from what ai-save.js put together. Resolves { path }, or
// { refused: true } when the file on disk is no longer one we wrote.
ipcMain.handle('file:write-ai', async (_e, filePath, payload) => {
  const how = aiPaths.get(filePath);
  if (!how) throw new Error(`${brand.name} has no permission to write ${filePath}`);
  if (how === 'opened') {
    const now = await fs.readFile(filePath).catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
    if (now && !isOwnAi(now)) {
      aiPaths.delete(filePath);
      return { refused: true };
    }
  }
  await writeAtomic(filePath, await wrapAi(payload));
  aiPaths.set(filePath, 'opened');
  if (toRemember.delete(filePath)) await remember(filePath);
  return { path: filePath };
});

ipcMain.on('window:screen-mode', (_e, mode) => {
  if (!win) return;
  win.setFullScreen(mode !== 'normal');
  win.setMenuBarVisibility(mode !== 'full');
  corner?.place();
});

// The loading bar (app/js/loading.js) on the taskbar button.
ipcMain.on('window:progress', (_e, value) => {
  if (!win || win.isDestroyed()) return;
  if (value === 'none') win.setProgressBar(-1);
  else if (typeof value === 'number' && value >= 0 && value <= 1) win.setProgressBar(value);
});

ipcMain.on('doc:dirty', (_e, value) => {
  dirty = !!value;
  if (win) win.setDocumentEdited(dirty);
});

// Closes without asking again; the renderer has already saved or discarded.
ipcMain.on('window:close', () => {
  dirty = false;
  if (win) win.close();
});

claude.register(() => win);
// Outside agents (Claude Code, Codex) through a local MCP server.
backdoor.register(() => win, {
  ready: () => started,
  reloadForAgent,
  pageReport,
  afterRun,
  workspaceDir: () => workspace.dir(),
  appSource: APP_SOURCE,
  hold: () => workspace.hold(),
  onPause: (state, short) => pauseWatch.heard(state, short),
  release: async (message, author) => {
    const made = await workspace.release(message, author);
    // The page may have loaded the new files before they were a version (an agent
    // reloads as it works), so it is told: Changes lists what waits now.
    if (made) send('workspace:changed', []);
    checkMods();
    return made;
  },
  lastEventAt: () => workspace.lastEventAt(),
  loadedAt: () => loadedAt,
  extensions: () => extensionList(),
});
// Windows tells Chromium when a window is fully covered by another, and the
// page then counts as hidden whatever backgroundThrottling says. An agent
// working through the backdoor from an editor in front of our window would find
// the installed fonts unreadable and no frames drawn.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// The page clears its leftovers itself while it reads big files (app/js/memory.js).
app.commandLine.appendSwitch('js-flags', '--expose-gc');
// Interface and accessibility settings, shared by every window (prefs.json).
require('./prefs').register();
require('./printinfo').register();
// Speech to text and text to speech for voice calls (electron/voice.js,
// electron/speak.js), for our window only.
ipcMain.handle('load:measure', (e) => (win && e.sender === win.webContents ? require('./load').load(app) : null));
require('./burn-ward').register(() => win, () => `app://${brand.id}/ext/burn-ward/ward.html`);
// Where an agent's saves go (its save_file tool).
savePlace.register({ ours: (e) => !!win && e.sender === win.webContents, ask: askUser });
// Packages of extensions, to share and to install (app/extensions/extension-sharing).
require('./sharing').register({
  ours: (e) => !!win && e.sender === win.webContents,
  win: () => win,
  ask: askUser,
  extensions: extensionList,
  dirOf: (id) => extensions.scan(workspace.extensionRoots(extensions.BASE)).find((e) => e.id === id)?.dir,
  workspace, backdoor, mayRead,
  libraryFrom: !app.isPackaged && process.argv.find((a) => a.startsWith('--library-from=http://127.0.0.1:'))?.slice('--library-from='.length),
  installed: () => { modsSeen = ''; reloadPage(true); },
});
require('./voice').register((e) => !!win && e.sender === win.webContents);
require('./speak').register((e) => !!win && e.sender === win.webContents);
// The Agent Backdoor's past conversations (backdoor-chats/), for our page only.
require('./chats').register((e) => !!win && e.sender === win.webContents);

// The microphone, for voice calls with the agent (app/extensions/voice-calls):
// sound only, never the camera or the screen, and only for our own page.
// Every other permission is answered as Electron does without a handler.
const ourPage = (url) => { try { const u = new URL(url); return u.protocol === 'app:' && u.host === brand.id; } catch { return false; } };
function guardPermissions() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== 'media') return callback(true);
    const types = details?.mediaTypes || [];
    callback(ourPage(details?.requestingUrl || wc.getURL()) && types.length > 0 && types.every((t) => t === 'audio'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (permission !== 'media') return true;
    return ourPage(details?.requestingUrl || origin) && details?.mediaType === 'audio';
  });
}

// A file of the app's, never cached: the app's own files and extensions
// change while it runs (an agent editing them), and a reload must see that.
async function serve(file) {
  const res = await net.fetch(pathToFileURL(file).toString());
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-store');
  // Lets the page look at where its own time goes (the Speed Diagnostic).
  if (file.endsWith('.html')) headers.set('Document-Policy', 'js-profiling');
  return new Response(res.body, { status: res.status, headers });
}

app.whenReady().then(() => {
  splash.show();
  guardPermissions();
  require('./laser-link').register({
    ipcMain, allowed: ourPage, dir: path.join(app.getPath('userData'), 'laser-jobs'), store: path.join(app.getPath('userData'), 'laser-program.json'),
    ask: async (place) => await askUser({ type: 'question', message: `Connect to ${place}?`, detail: 'Something on your own network. Say yes only if this is your laser\'s address.', buttons: ['Connect', 'Cancel'], defaultId: 1, cancelId: 1 }) === 0,
    choose: async () => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose the Laser\'s Own Program', defaultPath: process.env.ProgramFiles, properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : [] });
      return r.canceled ? '' : r.filePaths[0];
    },
    // Asking for the program itself, never by the file's type.
    launch: (program, file) => new Promise((done, fail) => {
      const p = require('child_process').spawn(program, [file], { detached: true, stdio: 'ignore', cwd: path.dirname(program) });
      p.once('error', () => fail(new Error('That program could not be started.')));
      p.once('spawn', () => { p.unref(); done(); });
    }),
  });
  serialPorts = require('./serial').serial({ session: session.defaultSession, ipcMain, powerSaveBlocker, allowed: ourPage });
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    // An extension's files: /ext/<id>/<path> (electron/extensions.js).
    const ext = /^\/ext\/([a-z][a-z0-9-]{1,40})\/(.+)$/.exec(pathname);
    if (ext) {
      const file = extensions.resolve(ext[1], decodeURIComponent(ext[2]));
      if (file) return serve(file);
      // A module of an extension that was renamed or moved still answers (app/compat.json).
      const stub = pathname.endsWith('.js') ? modCheck.stubFor(decodeURIComponent(pathname), APP_DIR) : null;
      return stub ? new Response(stub, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' } }) : new Response('Not found', { status: 404 });
    }
    const wanted = decodeURIComponent(pathname);
    // The workspace's copy of an app file goes over the shipped one (not in safe mode).
    const own = workspace.overlay(wanted);
    if (own) return serve(own);
    const file = path.normalize(path.join(APP_DIR, wanted));
    if (!file.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    // A module that moved still answers where it was (app/compat.json).
    if (wanted.endsWith('.js') && !fsSync.existsSync(file)) {
      const stub = modCheck.stubFor(wanted, APP_DIR);
      if (stub) return new Response(stub, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' } });
    }
    return serve(file);
  });
  showMenu().catch(() => {});
  clearStaleTabStores();
  workspace.init(app.getPath('userData'), { safeMode: process.argv.includes('--safe') })
    .catch((err) => console.error('The workspace could not be opened:', err))
    .then(() => {
      // Edits from outside (an editor, an agent elsewhere) become versions; the page hears of them.
      workspace.watch((files) => {
        send('workspace:changed', files);
        checkMods();
        showMenu().catch(() => {});
        // The page shows the edit at once, unless the user said not to, an
        // agent's run is under way (it reloads when it wants to) or the
        // page has reloaded since (an agent elsewhere called reload_app).
        if (started && !backdoor.holding() && require('./prefs').readChanges().reloadOnChange && workspace.lastEventAt() > loadedAt) reloadPage(true);
      });
      // The Agent Guidebook goes into the guide while the user has it on: the
      // workspace's own app/guidebook.md if they wrote one, else the app's.
      const prefs = require('./prefs');
      // The commandments are always in it, and only ever the app's own.
      workspace.setCommandments(() => fsSync.readFileSync(path.join(APP_SOURCE, 'commandments.md'), 'utf8'));
      workspace.setRules(() => {
        if (!prefs.readChanges().guidebook) return '';
        for (const f of [path.join(workspace.dir(), 'app', 'guidebook.md'), path.join(APP_SOURCE, 'guidebook.md')]) {
          try { return fsSync.readFileSync(f, 'utf8').slice(0, 100000); } catch { /* the next */ }
        }
        return '';
      });
      prefs.onChanges((now, before) => {
        if (now.guidebook !== before.guidebook) workspace.writeGuide(APP_SOURCE).catch((err) => console.error('Could not write the guide for agents:', err));
      });
      workspace.writeGuide(APP_SOURCE).catch((err) => console.error('Could not write the guide for agents:', err));
      checkMods();
      return cameFromFormer ? carryStorage() : null;
    })
    .then(createWindow);
});

app.on('window-all-closed', () => { if (!carrying) app.quit(); });
app.on('will-quit', clearTabStore);
