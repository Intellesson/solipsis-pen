// The workspace: the user's own changes to the app, in a git repository in
// the user data folder (workspace/). The app as shipped is never changed;
// what is here goes over it:
//
//   extensions/<id>/   the user's own extensions and installed ones. One with
//                      the id of a shipped extension takes its place (a fork).
//   app/               any file of the app at the same path (app/js/render.js,
//                      styles.css, index.html…) takes the shipped one's place.
//   settings/          settings that travel with the versions.
//
// Every change becomes a version (a commit): an agent's run, a restore, or
// files edited from outside (watched, committed after a quiet spell). Old
// versions are never rewritten: restoring one makes a new version with its
// files. In safe mode nothing here is used, only the app as shipped.
//
// What isn't versioned (the version that last started, review state) is kept
// beside the repository in workspace-state.json.

const fs = require('fs');
const path = require('path');
const git = require('isomorphic-git');
const brand = require('./brand');
const { MARK, guideText } = require('./workspace-guide');

let root = null;            // the workspace folder
let statePath = null;
let safe = false;
let watcher = null, quiet = null, paused = 0, held = 0, lastEvent = 0;
let onChanged = () => {};

const AUTHOR = { name: 'You', email: '' };
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

// Makes the workspace and its repository the first time, with a first version.
async function init(userData, { safeMode = false } = {}) {
  root = path.join(userData, 'workspace');
  statePath = path.join(userData, 'workspace-state.json');
  safe = safeMode;
  for (const d of ['', 'extensions', 'app', 'settings']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const readme = path.join(root, 'README.md');
  if (!exists(readme)) {
    fs.writeFileSync(readme, `# Your changes to ${brand.name}\n\nWhat is here goes over the app as shipped: extensions in \`extensions/\`, replacement files in \`app/\`. Every change is kept as a version, so any of them can be brought back from the Versions panel.\n`);
  }
  // .updates/ (mod-check.js) is written afresh by the app: not a version.
  const ignore = path.join(root, '.gitignore');
  const ignored = exists(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\/?\.updates\/?$/m.test(ignored)) fs.writeFileSync(ignore, `${ignored}${ignored && !ignored.endsWith('\n') ? '\n' : ''}.updates/\n`);
  if (!exists(path.join(root, '.git'))) {
    await git.init({ fs, dir: root, defaultBranch: 'main' });
    await commitAll('Workspace created', AUTHOR);
  }
  return root;
}

const dir = () => root;
const isSafe = () => safe;
function setSafe(on) { safe = !!on; }

// ---------- what the page is served ----------

// The workspace's copy of an app file (pathname like '/js/render.js'), or null.
function overlay(pathname) {
  if (safe || !root) return null;
  const base = path.join(root, 'app');
  const file = path.normalize(path.join(base, pathname));
  if (!file.startsWith(base + path.sep)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

// Where extensions are looked for: the shipped ones, then the user's.
function extensionRoots(baseDir) {
  const roots = [{ dir: baseDir, source: 'base' }];
  if (!safe && root) roots.push({ dir: path.join(root, 'extensions'), source: 'workspace' });
  return roots;
}

// ---------- versions ----------

// Stages every change (new, changed and deleted files) and commits it.
// Returns the new version's id, or null when nothing changed.
async function commitAll(message, author = AUTHOR) {
  const matrix = await git.statusMatrix({ fs, dir: root });
  let changes = 0;
  for (const [file, inHead, work, stage] of matrix) {
    if (inHead === work && work === stage) continue;
    changes++;
    if (work === 0) await git.remove({ fs, dir: root, filepath: file });
    else await git.add({ fs, dir: root, filepath: file });
  }
  const hasHead = await head().then(Boolean);
  if (!changes && hasHead) return null;
  return git.commit({ fs, dir: root, message: String(message).slice(0, 5000), author: { name: author.name || 'You', email: author.email || '' } });
}

async function head() {
  try { return await git.resolveRef({ fs, dir: root, ref: 'HEAD' }); } catch { return null; }
}

// The files that differ between two versions (b may be null: the first version).
const changedIn = new Map();   // a version never changes, so what is found out about one is kept
async function changedFiles(a, b) {
  const key = `${a} ${b || ''}`;
  if (changedIn.has(key)) return [...changedIn.get(key)];
  const out = [];
  await git.walk({
    fs, dir: root, trees: [git.TREE({ ref: a }), ...(b ? [git.TREE({ ref: b })] : [])],
    map: async (file, [x, y]) => {
      if (file === '.') return true;
      const tx = x && await x.type(), ty = y && await y.type();
      if (tx === 'tree' || ty === 'tree') return true;
      const ox = x && await x.oid(), oy = y && await y.oid();
      if (ox !== oy) out.push(file);
      return true;
    },
  });
  changedIn.set(key, [...out]);
  return out;
}

const GUIDE_FILES = ['AGENTS.md', 'CLAUDE.md'];

// Whether a version was made through the Agent Backdoor: those carry the
// agent's name. The app's own (the guide brought up to date), the user's
// clicks (undo, going back) and edits from outside are 'You' or the app; a
// commit made with git by hand has an email.
const byAgent = ({ name, email }) => !email && !!name && name !== AUTHOR.name && name !== brand.name && !brand.formerNames.includes(name);

// The newest versions made through the Agent Backdoor: [{ id, message,
// author, time, files, now, good }]. The rest are kept too, but not listed.
// now: the extensions and app files in use are this version's; good: those
// the app last started with. Neither is on any when what is in use came from
// elsewhere. all: every version, whoever made it.
async function log(limit = 100, { all = false } = {}) {
  let commits = [];
  try { commits = await git.log({ fs, dir: root }); } catch { return []; }
  const parts = async (ref) => { try { return JSON.stringify(Object.entries(await unitsAt(ref)).sort()); } catch { return null; } };
  const out = [];
  let now = await parts(await head()), good = await parts(readState().good);
  for (const c of commits) {
    if (out.length >= limit) break;
    if (!all && !byAgent(c.commit.author)) continue;
    let files = [];
    try { files = await changedFiles(c.oid, c.commit.parent[0] || null); } catch { /* listed without its files */ }
    const its = now || good ? await parts(c.oid) : null;
    const v = { id: c.oid, message: c.commit.message.trim(), author: c.commit.author.name, time: c.commit.author.timestamp * 1000, files, now: !!its && its === now, good: !!its && its === good };
    if (v.now) now = null;
    if (v.good) good = null;
    out.push(v);
  }
  return out;
}

const readGuide = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

// Makes a new version whose files are those of an earlier one.
async function restore(id, message) {
  const at = await git.expandOid({ fs, dir: root, oid: id });
  pause();
  try {
    // Anything not yet kept becomes a version first, so restoring loses nothing.
    await commitAll('Kept before going back to an earlier version', AUTHOR);
    const now = await git.listFiles({ fs, dir: root, ref: 'HEAD' });
    const keep = new Set(await git.listFiles({ fs, dir: root, ref: at }));
    // The guide for agents is the app's, so an old one never comes back; one
    // the user made their own is theirs and does.
    const guides = GUIDE_FILES.map((f) => [path.join(root, f), readGuide(path.join(root, f))]).filter(([, text]) => text?.startsWith(MARK));
    // Put the old files in place without moving the branch, take away the
    // files it didn't have, then commit the lot as a new version.
    await git.checkout({ fs, dir: root, ref: at, force: true, noUpdateHead: true });
    for (const file of now) {
      if (keep.has(file)) continue;
      try { fs.rmSync(path.join(root, file)); } catch { /* gone already */ }
      // And the folders that leaves empty, short of the workspace's own (app, extensions…).
      for (let d = path.dirname(path.join(root, file)); path.dirname(d).startsWith(root + path.sep); d = path.dirname(d)) {
        try { fs.rmdirSync(d); } catch { break; }
      }
    }
    for (const [file, text] of guides) {
      const old = readGuide(file);
      if (old === null || old.startsWith(MARK)) fs.writeFileSync(file, text);
    }
    return await commitAll(message || 'Went back to an earlier version', AUTHOR);
  } finally {
    resume();
  }
}

// ---------- review ----------
// A unit is an extension folder (extensions/<id>) or one replaced app file
// (app/<path>). It is pending while its contents differ from what the user
// last accepted: new, changed or removed. Accepting records its contents
// (the git tree or blob id) in workspace-state.json; rejecting puts the
// accepted contents back, as a new version.

// unit -> git id, for a version.
const unitsIn = new Map();
async function unitsAt(ref) {
  const out = {};
  if (!ref) return out;
  if (unitsIn.has(ref)) return { ...unitsIn.get(ref) };
  await git.walk({
    fs, dir: root, trees: [git.TREE({ ref })],
    map: async (file, [entry]) => {
      if (!entry || file === '.') return true;
      const type = await entry.type();
      if (type === 'tree' && /^extensions\/[^/]+$/.test(file)) out[file] = await entry.oid();
      else if (type === 'blob' && file.startsWith('app/')) out[file] = await entry.oid();
      return true;
    },
  });
  if (/^[0-9a-f]{40}$/.test(ref)) unitsIn.set(ref, { ...out });
  return out;
}

const describe = (unit) => {
  const ext = /^extensions\/(.+)$/.exec(unit);
  return ext ? { unit, kind: 'extension', id: ext[1] } : { unit, kind: 'file', path: unit.slice(4) };
};

// What is waiting for the user: [{ unit, kind, id | path, change }].
async function review() {
  const now = await unitsAt(await head());
  const accepted = readState().accepted || {};
  const out = [];
  for (const unit of new Set([...Object.keys(now), ...Object.keys(accepted)])) {
    if (now[unit] === accepted[unit]) continue;
    out.push({ ...describe(unit), change: !accepted[unit] ? 'new' : !now[unit] ? 'removed' : 'changed' });
  }
  return out.sort((a, b) => a.unit.localeCompare(b.unit));
}

// Accepts the given units (or all of them) as they are now.
async function accept(units = null) {
  const now = await unitsAt(await head());
  const accepted = { ...(readState().accepted || {}) };
  for (const unit of units || new Set([...Object.keys(now), ...Object.keys(accepted)])) {
    if (now[unit]) accepted[unit] = now[unit];
    else delete accepted[unit];
  }
  writeState({ accepted });
}

// Puts a unit back as it was last accepted (taking it away if it was new),
// as a new version.
async function reject(unit) {
  const accepted = (readState().accepted || {})[unit] || null;
  const full = path.normalize(path.join(root, unit));
  if (!full.startsWith(root + path.sep) || !/^(extensions\/[^/]+|app\/.+)$/.test(unit)) throw new Error('That is not a change.');
  pause();
  try {
    await commitAll('Kept before undoing a change', AUTHOR);
    fs.rmSync(full, { recursive: true, force: true });
    if (accepted) {
      if (unit.startsWith('app/')) {
        const { blob } = await git.readBlob({ fs, dir: root, oid: accepted });
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, Buffer.from(blob));
      } else {
        await writeTree(accepted, full);
      }
    }
    const what = describe(unit);
    return await commitAll(`Undid the change to ${what.kind === 'extension' ? `the ${what.id} extension` : what.path}`, AUTHOR);
  } finally {
    resume();
  }
}
async function writeTree(oid, into) {
  const { tree } = await git.readTree({ fs, dir: root, oid });
  fs.mkdirSync(into, { recursive: true });
  for (const e of tree) {
    const at = path.join(into, e.path);
    if (e.type === 'tree') await writeTree(e.oid, at);
    else if (e.type === 'blob') fs.writeFileSync(at, Buffer.from((await git.readBlob({ fs, dir: root, oid: e.oid })).blob));
  }
}

// ---------- state beside the repository ----------

function readState() {
  try { return JSON.parse(fs.readFileSync(statePath, 'utf8')) || {}; } catch { return {}; }
}
function writeState(patch) {
  const next = { ...readState(), ...patch };
  fs.writeFileSync(statePath, JSON.stringify(next, null, 2));
  return next;
}
// The version the app last started with, for rolling back to.
async function markGood() { const id = await head(); if (id) writeState({ good: id, goodAt: Date.now() }); return id; }
const lastGood = () => readState().good || null;

// ---------- the guide for agents ----------

// CLAUDE.md and AGENTS.md (workspace-guide.js), written when missing or when
// ours and out of date; one the user made their own (no mark) is left alone.
// base: the shipped app's folder (app/), which agents read.
// mods: what the mod check has to tell (mod-check.js guideSection), or ''.
// rules: what gives the Agent Guidebook's text, or '' when it is off (main.js).
// commandments: what gives the text of app/commandments.md, always in.
let lastMods = '', rules = () => '', commandments = () => '';
const setRules = (fn) => { rules = fn; };
const setCommandments = (fn) => { commandments = fn; };
async function writeGuide(base, mods = lastMods) {
  lastMods = mods;
  let book = '', never = '';
  try { book = rules() || ''; } catch (err) { console.error('Could not read the Agent Guidebook:', err); }
  try { never = commandments() || ''; } catch (err) { console.error('Could not read the commandments:', err); }
  const text = guideText({ workspace: root, base, mods, rules: book, commandments: never });
  const wrote = [];
  for (const name of GUIDE_FILES) {
    const file = path.join(root, name);
    const now = readGuide(file);
    if (now === text || (now !== null && !now.startsWith(MARK))) continue;
    fs.writeFileSync(file, text);
    wrote.push(name);
  }
  if (!wrote.length) return;
  // Only the guide: what else has changed is the user's, for a version of its own.
  const before = await head();
  for (const f of wrote) await git.add({ fs, dir: root, filepath: f });
  const id = await git.commit({ fs, dir: root, message: 'Updated the guide for agents', author: { name: brand.name, email: '' } });
  // It can't stop the app starting, so it isn't something to go back from.
  if (before && readState().good === before) writeState({ good: id });
}

// ---------- settings: extensions turned off, forks ----------

const settingsFile = () => path.join(root, 'settings', 'settings.json');
function readSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch { return {}; }
}
const ID = /^[a-z][a-z0-9-]{1,40}$/;
// An id a shipped extension had before it was renamed counts as its id now
// (extensions.renamed), so turning it off carries over.
const disabled = () => {
  const list = readSettings().disabled;
  const { renamed } = require('./extensions');
  return Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === 'string' && ID.test(id)).map(renamed))] : [];
};

// Turns an extension off or on, as a version of its own.
async function setDisabled(id, off, label = id) {
  if (!ID.test(id)) throw new Error('That is not an extension.');
  const list = new Set(disabled());
  if (off === list.has(id)) return null;
  if (off) list.add(id); else list.delete(id);
  pause();
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), disabled: [...list].sort() }, null, 2));
    return await commitAll(`${off ? 'Turned off' : 'Turned on'} ${label}`, AUTHOR);
  } finally { resume(); }
}

// Copies a shipped extension into the workspace, where it takes the shipped
// one's place and can be changed. forks.json keeps the version it came from.
async function fork(id, fromDir, version, label = id) {
  if (!ID.test(id)) throw new Error('That is not an extension.');
  const into = path.join(root, 'extensions', id);
  if (exists(into)) throw new Error(`The workspace already has its own ${label} (extensions/${id}).`);
  pause();
  try {
    fs.cpSync(fromDir, into, { recursive: true });
    const file = path.join(root, 'settings', 'forks.json');
    let forks = {};
    try { forks = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none yet */ }
    forks[id] = { version: String(version || ''), at: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(forks, null, 2));
    forgetImport(id);
    return await commitAll(`Made a copy of ${label} to change`, AUTHOR);
  } finally { resume(); }
}

// Takes one of the user's own extensions out of the workspace, with what the
// settings say of it: it stays in the versions. In a run it goes into the
// run's own version.
async function removeExtension(id, label = id, author = AUTHOR) {
  const full = path.join(root, 'extensions', id);
  if (!ID.test(id) || !exists(full)) throw new Error('That is not an extension in the workspace.');
  pause();
  try {
    if (!held) await commitAll(`Kept before removing ${label}`, AUTHOR);
    fs.rmSync(full, { recursive: true, force: true });
    const forks = forksOf();
    if (forks[id]) { delete forks[id]; fs.writeFileSync(path.join(root, 'settings', 'forks.json'), JSON.stringify(forks, null, 2)); }
    forgetImport(id);
    const off = disabled();
    if (off.includes(id)) fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), disabled: off.filter((x) => x !== id) }, null, 2));
    if (!held) await commitAll(`Removed ${label}`, author);
  } finally { resume(); }
}

// ---------- installed from a package (sharing.js) ----------

// settings/imports.json: { <id>: { from, hash, checked, at } }, the extensions
// that came from someone else's package and what the check said of it.
const importsFile = () => path.join(root, 'settings', 'imports.json');
function importsOf() {
  try {
    const v = JSON.parse(fs.readFileSync(importsFile(), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function forgetImport(id) {
  const all = importsOf();
  if (!Object.hasOwn(all, id)) return;
  delete all[id];
  fs.writeFileSync(importsFile(), JSON.stringify(all, null, 2));
}

// Puts a package's extensions in, as one version: list is [{ id, files: [{
// path, bytes }], core, version }], each in place of what is there under its
// id. core: it stands in for a core extension of that version, as a copy the
// user changed does. They wait in Changes like any change.
async function install(list, message, record) {
  const within = (e, f) => path.normalize(path.join(root, 'extensions', e.id, f.path)).startsWith(path.join(root, 'extensions', e.id) + path.sep);
  if (!list.length || list.some((e) => !ID.test(e.id) || !e.files.every((f) => within(e, f)))) throw new Error('Those are not extensions.');
  pause();
  try {
    await commitAll('Kept before installing extensions', AUTHOR);
    const forks = forksOf(), imports = importsOf(), at = new Date().toISOString();
    for (const e of list) {
      const full = path.join(root, 'extensions', e.id);
      fs.rmSync(full, { recursive: true, force: true });
      for (const f of e.files) {
        const to = path.join(full, f.path);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, f.bytes);
      }
      if (e.core) forks[e.id] = { version: String(e.version || ''), at }; else delete forks[e.id];
      imports[e.id] = { ...record, at };
    }
    fs.writeFileSync(path.join(root, 'settings', 'forks.json'), JSON.stringify(forks, null, 2));
    fs.writeFileSync(importsFile(), JSON.stringify(imports, null, 2));
    const off = disabled(), ids = new Set(list.map((e) => e.id));
    if (off.some((id) => ids.has(id))) fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), disabled: off.filter((id) => !ids.has(id)) }, null, 2));
    return await commitAll(message, AUTHOR);
  } finally { resume(); }
}

// What forks.json says of the workspace's copies: { <id>: { version, at, fix } }.
function forksOf() {
  try {
    const f = JSON.parse(fs.readFileSync(path.join(root, 'settings', 'forks.json'), 'utf8'));
    return f && typeof f === 'object' ? f : {};
  } catch { return {}; }
}
// Whether a copy repairs a bug (the library's Bug Fix tag), as the agent that
// changed it says. In a run it goes into the run's own version.
async function setBugFix(id, fix, label = id) {
  if (!ID.test(id) || !exists(path.join(root, 'extensions', id))) throw new Error('That is not a copy in the workspace.');
  const forks = forksOf();
  if (!!forks[id]?.fix === !!fix) return false;
  const { fix: _was, ...rest } = forks[id] || {};
  forks[id] = fix ? { ...rest, fix: true } : rest;
  pause();
  try {
    fs.writeFileSync(path.join(root, 'settings', 'forks.json'), JSON.stringify(forks, null, 2));
    if (!held) await commitAll(`${fix ? 'Marked' : 'No longer marked'} ${label} as a bug fix`, AUTHOR);
  } finally { resume(); }
  return true;
}

// ---------- parts of the Tools Library (app/js/library-parts.js) ----------

// The app's files the workspace replaces with something else, as paths under
// app/ ('js/tools/pen.js'). A copy nobody changed yet replaces nothing.
function replaced(appDir) {
  if (safe || !root) return [];
  const base = path.join(root, 'app'), out = [];
  const walk = (dir, rel) => {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(path.join(dir, e.name), at); continue; }
      try {
        const shipped = path.join(appDir, at);
        if (fs.existsSync(shipped) && !fs.readFileSync(shipped).equals(fs.readFileSync(path.join(dir, e.name)))) out.push(at);
      } catch { /* gone meanwhile */ }
    }
  };
  walk(base, '');
  return out;
}

// settings/parts.json: { <part id>: { files, fix } }, the parts whose files
// were copied here to be changed, and which of those changes repair something.
const PART = /^(tool|panel|function):[a-z0-9-]{1,40}$/;
const PART_FILE = /^js\/(?:[a-z0-9-]+\/)?[a-z0-9-]+\.js$/;
const partsFile = () => path.join(root, 'settings', 'parts.json');
function noted() {
  try {
    const v = JSON.parse(fs.readFileSync(partsFile(), 'utf8')), out = {};
    for (const [id, p] of Object.entries(v || {})) if (PART.test(id) && Array.isArray(p?.files)) out[id] = { files: p.files.filter((f) => PART_FILE.test(f)), ...(p.fix === true && { fix: true }) };
    return out;
  } catch { return {}; }
}
// Written without the parts whose copies have all gone. In a run it goes into
// the run's own version, as the copies do.
async function writeNoted(all, message) {
  const here = Object.fromEntries(Object.entries(all).filter(([, p]) => p.files.some((f) => exists(path.join(root, 'app', f)))));
  fs.writeFileSync(partsFile(), JSON.stringify(here, null, 2));
  if (!held) await commitAll(message, AUTHOR);
}

// Copies one of the app's files here for a part, to be changed. Returns
// whether it was copied now; one already here is left as it is.
async function copyForPart(id, file, appDir, label = id) {
  if (!PART.test(id) || !PART_FILE.test(file) || !fs.existsSync(path.join(appDir, file))) throw new Error(`${String(file).slice(0, 80)} isn't one of the app's files.`);
  const into = path.join(root, 'app', file), fresh = !exists(into);
  pause();
  try {
    if (fresh) { fs.mkdirSync(path.dirname(into), { recursive: true }); fs.copyFileSync(path.join(appDir, file), into); }
    const all = noted();
    all[id] = { ...all[id], files: [...new Set([...(all[id]?.files || []), file])] };
    await writeNoted(all, `Made a copy of ${label} to change`);
  } finally { resume(); }
  return fresh;
}

async function fixPart(id, fix, label = id) {
  const all = noted();
  if (!all[id]) throw new Error(`${label} hasn't been changed through the library tool.`);
  if (!!all[id].fix === !!fix) return false;
  const { fix: _was, ...rest } = all[id];
  all[id] = fix ? { ...rest, fix: true } : rest;
  pause();
  try { await writeNoted(all, `${fix ? 'Marked' : 'No longer marked'} ${label} as a bug fix`); } finally { resume(); }
  return true;
}

// Takes the workspace's copies of files away, so the app's own are used again:
// one version, with what was there kept in the one before it.
async function originalParts(files, message) {
  if (!files.length || !files.every((f) => PART_FILE.test(f))) throw new Error('Those are not files of the app\'s.');
  pause();
  try {
    await commitAll('Kept before going back to the original', AUTHOR);
    for (const f of files) fs.rmSync(path.join(root, 'app', f), { force: true });
    const all = noted();
    for (const p of Object.values(all)) p.files = p.files.filter((f) => !files.includes(f));
    fs.writeFileSync(partsFile(), JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, p]) => p.files.length)), null, 2));
    return await commitAll(message, AUTHOR);
  } finally { resume(); }
}

// Replaces a mod's files (extensions/<id>: { path: Buffer }; app/<path>: one
// file, the first given) or, with null, takes the mod away, as a version of its
// own. fork: what forks.json says of it now (null: no longer a copy;
// undefined: as it was).
async function setUnit(unit, files, message, fork = undefined, author = AUTHOR) {
  const full = path.normalize(path.join(root, unit));
  if (!full.startsWith(root + path.sep) || !/^(extensions\/[a-z][a-z0-9-]{1,40}|app\/.+)$/.test(unit)) throw new Error('That is not a mod.');
  pause();
  try {
    await commitAll('Kept before taking the app\'s update', AUTHOR);
    fs.rmSync(full, { recursive: true, force: true });
    const put = (at, data) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, data); };
    if (files && unit.startsWith('app/')) { const data = Object.values(files)[0]; if (data) put(full, data); }
    else if (files) {
      for (const [f, data] of Object.entries(files)) {
        const at = path.normalize(path.join(full, f));
        if (at.startsWith(full + path.sep)) put(at, data);
      }
    }
    const id = /^extensions\/(.+)$/.exec(unit)?.[1];
    if (id && fork !== undefined) {
      const file = path.join(root, 'settings', 'forks.json');
      let forks = {};
      try { forks = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none yet */ }
      if (fork) forks[id] = { ...forks[id], ...fork }; else delete forks[id];
      fs.writeFileSync(file, JSON.stringify(forks, null, 2));
    }
    return await commitAll(message, author);
  } finally { resume(); }
}

// ---------- edits from outside ----------

// Watches the workspace; files changed from outside (an editor, an agent
// running elsewhere) are committed after a quiet second and a half, then
// changed(files) is told.
function watch(changed) {
  onChanged = changed || (() => {});
  if (watcher || !root) return;
  try {
    watcher = fs.watch(root, { recursive: true }, (_kind, file) => {
      if (!file || /^\.(git|updates)([\\/]|$)/.test(file)) return;
      // Windows also reports a file being read (its last-access time): an
      // agent reading CLAUDE.md is no change. A file whose contents and
      // details haven't changed for a while is left alone; one that is gone
      // counts.
      if (!touched(file)) return;
      // Even while the app writes or an agent's run holds the workspace, the
      // time is noted: it says whether the page has seen the latest files.
      lastEvent = Date.now();
      if (paused || held) return;
      // Another window of the app (a program of its own) has a run going:
      // it makes the version; this one catches up once it is done.
      if (foreignHold()) { waitForeign(); return; }
      settle();
    });
  } catch (err) {
    console.error('Could not watch the workspace:', err);
  }
}
function settle() {
  clearTimeout(quiet);
  quiet = setTimeout(async () => {
    try {
      const id = await commitAll('Changed outside the app', AUTHOR);
      if (id) onChanged(await changedFiles(id, (await git.log({ fs, dir: root, depth: 2 }))[1]?.oid || null));
    } catch (err) {
      console.error('Could not keep the workspace change as a version:', err);
    }
  }, 1500);
}
// Whether a file the watcher heard of was written, made, renamed or removed
// just now, rather than only read.
function touched(file) {
  try {
    const st = fs.statSync(path.join(root, file));
    return Date.now() - Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) < 5000;
  } catch {
    return true;
  }
}

// While the app writes the workspace itself, the watcher stays out of it, and
// afterwards looks whether anyone else wrote meanwhile (an agent editing the
// copy it was just given).
function pause() { paused++; }
function resume() {
  setTimeout(() => {
    paused = Math.max(0, paused - 1);
    if (!paused && !held && watcher && Date.now() - lastEvent < 1000 && !foreignHold()) settle();
  }, 300);
}

// While an agent's run works in the workspace, nothing is committed on its
// own; release() then makes the whole run one version. Returns its id, or
// null when the run changed nothing.
// Each window is a program of its own, all sharing this workspace, so a
// hold is also a file beside it (workspace-hold-<pid>) that the others see.
const holdFile = () => path.join(path.dirname(root), `workspace-hold-${process.pid}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
function foreignHold() {
  let names = [];
  try { names = fs.readdirSync(path.dirname(root)); } catch { return false; }
  return names.some((n) => {
    const m = /^workspace-hold-(\d+)$/.exec(n);
    if (!m || Number(m[1]) === process.pid) return false;
    if (alive(Number(m[1]))) return true;
    try { fs.unlinkSync(path.join(path.dirname(root), n)); } catch { /* another got it */ }
    return false;
  });
}
let waiting = null;
function waitForeign() {
  if (waiting) return;
  waiting = setInterval(async () => {
    if (foreignHold()) return;
    clearInterval(waiting);
    waiting = null;
    // The other window made its version; anything left (it may have
    // crashed) is kept here. Either way this window hears of the change.
    try { await commitAll('Changed outside the app', AUTHOR); } catch { /* the other may be committing */ }
    onChanged([]);
  }, 2000);
}

function hold() {
  held++;
  clearTimeout(quiet);
  try { fs.writeFileSync(holdFile(), String(Date.now())); } catch { /* best effort */ }
}
async function release(message, author) {
  held = Math.max(0, held - 1);
  if (!held) try { fs.unlinkSync(holdFile()); } catch { /* gone */ }
  return commitAll(message, author);
}
// When a file in the workspace last changed (ms), as far as the watcher saw.
const lastEventAt = () => lastEvent;

module.exports = {
  init, dir, isSafe, setSafe, overlay, extensionRoots,
  commitAll, head, log, restore, changedFiles, markGood, lastGood, readState, writeState,
  unitsAt, review, accept, reject,
  watch, pause, resume, hold, release, lastEventAt,
  replaced, noted, copyForPart, fixPart, originalParts,
  writeGuide, setRules, setCommandments, disabled, setDisabled, fork, forksOf, setBugFix, setUnit, removeExtension, install, importsOf,
};
