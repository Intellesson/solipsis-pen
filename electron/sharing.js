// The main process's side of sharing extensions (app/extensions/extension-sharing):
// making a package of the user's own, and installing one from a file. The
// packages (ext-package.js), what the check said of each (ext-check.js) and
// the warnings live here, not in the page: what is written or installed is
// exactly the bytes that were checked, and nothing is installed without the
// user being warned, whatever the page asks for.

const { app, dialog, ipcMain, net } = require('electron');
const fs = require('fs/promises');
const { existsSync } = require('fs');
const path = require('path');
const crypto = require('crypto');
const brand = require('./brand');
const extPackage = require('./ext-package');
const extCheck = require('./ext-check');
const { writeAtomic } = require('./write-file');
const { createLibrary } = require('./ext-library');
const { renamed } = require('./extensions');
const compat = require('../app/compat.json');

const HOST = path.join(__dirname, '../app/js/extensions.js');   // what an extension can add to here
const FILTER = { name: 'Extension Package', extensions: [brand.packExt] };
// What shows and undoes changes to the app, and this: never replaced by a package.
const KEPT = new Set(['versions', 'extension-sharing']);

const WARNING = 'Extensions made by other people may not be stable or secure. An extension can see and change your open documents. Install it only if you trust where it came from.';

// What to say of a package made for another app of the suite, '' for one of ours.
// It can still be installed: one app's may work in another.
function unfit(p) {
  if (!p.from) return '';
  const fit = p.check?.fit, first = `It was made for ${p.from}, not ${brand.name}. `;
  if (p.lacks.length) return `${first}It won't work here: it uses parts ${brand.name} doesn't have.\n\n`;
  if (fit === 'no') return `${first}It has no place here${p.check.fitWhy ? `: ${p.check.fitWhy}` : '.'}\n\n`;
  return `${first}${fit === 'yes' ? `${p.check.by} thinks it will work here.` : fit === 'partly' ? 'Only some of it is likely to work here.' : 'It may not work here.'}\n\n`;
}

// d: { ours(event), win(), ask(question), extensions(), dirOf(id), workspace,
// backdoor, mayRead(path), installed(), savePlace(options)?, libraryFrom? (a
// pretend library, only from source) }
function register(d) {
  const held = new Map();   // token -> { kind, extensions, bytes, hash, name, found, check, run }
  const handle = (channel, fn) => ipcMain.handle(channel, async (e, ...args) => {
    if (!d.ours(e)) return { error: 'Not this window.' };
    try { return await fn(...args); } catch (err) {
      if (!err.plain) console.error(err);
      return { error: err.plain ? err.message : `That didn't work: ${String(err?.message || err).slice(0, 300)}` };
    }
  });
  const get = (token) => {
    const p = held.get(String(token));
    if (!p) throw Object.assign(new Error('That package is no longer open.'), { plain: true });
    return p;
  };
  // Whether an app module a package loads is there: in the app, or in it.
  const has = (p, inPack) => { const ext = /^\/ext\/([^/]+)\//.exec(p)?.[1]; return ext ? inPack.has(ext) || d.extensions().some((e) => e.id === renamed(ext)) : existsSync(path.join(__dirname, '../app', p)) || !!compat.moved?.[p] || !!compat.moved?.[p.slice(1)]; };
  const no = (message) => { throw Object.assign(new Error(message), { plain: true }); };

  // One of each kind at a time.
  function hold(p) {
    for (const [t, x] of held) if (x.kind === p.kind) { x.run?.stop(); held.delete(t); }
    const token = crypto.randomUUID();
    held.set(token, { check: null, run: null, ...p });
    return token;
  }

  function summary(p, token) {
    const all = d.extensions(), here = new Set([...all.map((e) => e.id), ...p.extensions.map((e) => renamed(e.id))]);
    return {
      token, name: p.name, official: !!p.official, from: p.from || '', app: brand.name, lacks: p.lacks || [], size: p.bytes.length,
      extensions: p.extensions.map(({ id, manifest, files }) => {
        const now = all.find((e) => e.id === renamed(id));
        return {
          id, name: manifest.name, version: manifest.version, author: manifest.author, description: manifest.description, files: files.length,
          replaces: p.kind === 'import' && now ? { core: now.source === 'base' || now.forked, name: now.name, version: now.version } : null,
          needs: manifest.requires.map(renamed).filter((r) => !here.has(r)),
        };
      }),
      found: p.found.map(({ level, file, what }) => ({ level, file, what })), left: p.left || [],
    };
  }

  // ---------- making one ----------

  // ids: the user's own extensions, or their changed copies of core ones. What
  // they need that isn't core goes too.
  handle('sharing:pack', (ids) => {
    const all = d.extensions(), take = new Map();
    const add = (id) => {
      const e = all.find((x) => x.id === id);
      if (!e || take.has(id) || e.source === 'base') return;
      take.set(id, e);
      e.requires.forEach(add);
    };
    (Array.isArray(ids) ? ids : []).forEach((id) => add(String(id)));
    if (!take.size) no('Choose an extension of your own.');
    const { extensions, left } = extPackage.collect([...take.keys()].map((id) => ({ id: path.basename(d.dirOf(id)), dir: d.dirOf(id) })));
    const bytes = extPackage.pack(extensions);
    // Read back as whoever installs it will.
    extPackage.unpack(bytes);
    const p = { kind: 'export', extensions, bytes, left, hash: extPackage.hashOf(bytes), found: extCheck.scan(extensions, { sharing: true }), name: extensions[0].id };
    return summary(p, hold(p));
  });

  handle('sharing:save', async (token) => {
    const p = get(token);
    if (p.kind !== 'export') no('That package can\'t be saved.');
    if (p.check?.state !== 'clear') {
      const checked = !!p.check?.state && p.check.state !== 'none';
      const n = await d.ask({
        type: 'warning', buttons: ['Export Anyway', 'Cancel'], defaultId: 1, cancelId: 1,
        message: checked ? 'Export it though the check found problems?' : 'Export it without a check?',
        detail: checked ? 'It isn\'t recommended: whoever installs it is exposed to what the check found.' : 'It isn\'t recommended: a check looks for anything harmful, and for private details of yours.',
      });
      if (n !== 0) return null;
    }
    const r = await (d.savePlace || ((o) => dialog.showSaveDialog(d.win(), o)))({ title: 'Export Extensions', defaultPath: path.join(app.getPath('documents'), `${p.name}.${brand.packExt}`), filters: [FILTER] });
    if (r.canceled || !r.filePath) return null;
    // The system's box asked about replacing the name it was given only.
    let file = r.filePath;
    if (path.extname(file).toLowerCase() !== `.${brand.packExt}`) {
      file += `.${brand.packExt}`;
      if (await fs.access(file).then(() => true, () => false)) no(`${path.basename(file)} is already there. Choose another name.`);
    }
    await writeAtomic(file, p.bytes);
    return { path: file };
  });

  // ---------- installing one ----------

  async function open(file) {
    if ((await fs.stat(file)).size > 64 * 1048576) no('The package is too large.');
    return take(await fs.readFile(file), path.basename(file));
  }
  // official: from the library, exactly as it was approved there.
  function take(bytes, name, official = false) {
    const { from, extensions } = extPackage.read(bytes);
    for (const e of extensions) if (KEPT.has(renamed(e.id))) no(`${name} would replace ${e.id}, which keeps the app safe to change. It can't be installed.`);
    const p = { kind: 'import', extensions, bytes, hash: extPackage.hashOf(bytes), found: extCheck.scan(extensions), name, official, from, lacks: from ? extCheck.missing(extensions, (m) => has(m, new Set(extensions.map((e) => e.id)))) : [] };
    return summary(p, hold(p));
  }
  handle('sharing:choose', async () => {
    const r = await dialog.showOpenDialog(d.win(), { title: 'Import Extensions', filters: [FILTER], properties: ['openFile'] });
    return r.canceled || !r.filePaths.length ? null : open(r.filePaths[0]);
  });
  // One opened as a file (File > Open, dropped, double-clicked).
  handle('sharing:read', async (file) => {
    if (typeof file !== 'string' || path.extname(file).toLowerCase() !== `.${brand.packExt}` || !(await d.mayRead(file))) no('That file can\'t be read.');
    return open(file);
  });

  // From the official library (ext-library.js).
  const at = brand.library, library = at || d.libraryFrom ? createLibrary(d.libraryFrom || `https://raw.githubusercontent.com/${at.repo}/HEAD/${at.folder}/`) : null;
  handle('sharing:library', () => (library ? library.list() : null));
  handle('sharing:get', async (id) => {
    if (!library) no('There is no library.');
    const { entry, bytes } = await library.get(id), core = new Set(d.extensions().filter((e) => e.source === 'base' || e.forked).map((e) => e.id));
    const s = take(bytes, `${entry.name} ${entry.version}`, true), stands = s.extensions.find((e) => core.has(renamed(e.id)));
    if (stands) { held.delete(s.token); no(`${stands.name} is part of ${brand.name} already.`); }
    return s;
  });

  handle('sharing:install', async (token) => {
    const p = get(token), ws = d.workspace;
    if (p.kind !== 'import') no('That package can\'t be installed.');
    if (p.run) no('It is still being checked.');
    if (ws.isSafe()) no('Nothing can be installed in safe mode.');
    const names = p.extensions.map((e) => e.manifest.name), what = names.length > 1 ? `${names.length} extensions` : names[0];
    const state = p.check?.state || (p.official ? 'library' : 'none');
    const said = {
      library: 'It was checked before it went into the official library, but a check can miss things.',
      clear: `${p.check?.by} found nothing harmful, but a check can miss things.`,
      caution: `${p.check?.by} found things to be careful of. Installing it isn't recommended unless you know what they are.`,
      danger: `${p.check?.by} found something that looks harmful. Installing it isn't recommended.`,
      none: `It hasn't been checked by an agent${net.isOnline() ? '' : ', since you\'re offline'}. Installing it isn't recommended until it has been.`,
    }[state];
    const n = await d.ask({
      type: 'warning', buttons: [(state === 'clear' || state === 'library') && !unfit(p) ? 'Install' : 'Install Anyway', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Install ${what}?`, detail: `${unfit(p)}${said}\n\n${WARNING}`,
    });
    if (n !== 0) return { cancelled: true };
    // An agent's run holds the workspace: its files and these would be one change.
    if (d.backdoor.holding()) no('An agent is at work. Install it once it has finished.');
    const all = d.extensions();
    await ws.install(p.extensions.map((e) => {
      const now = all.find((x) => x.id === renamed(e.id)), core = !!now && (now.source === 'base' || now.forked);
      return { id: renamed(e.id), files: renamed(e.id) === e.id ? e.files : e.files.map((f) => (f.path === 'extension.json' ? { path: f.path, bytes: Buffer.from(JSON.stringify({ ...JSON.parse(f.bytes.toString('utf8')), id: renamed(e.id) }, null, 2)) } : f)), core, version: core ? now.version : '' };
    }), `Installed ${names.join(', ')} from ${p.official ? 'the official library' : p.name}`, { from: p.official ? 'library' : p.name, hash: p.hash, checked: state });
    held.delete(String(token));
    d.installed();
    return { ok: true, names };
  });

  // ---------- the check ----------

  // by: { agent, model, effort } as picked in the Agent Backdoor, or null when
  // it is off. Resolves { state: 'clear' | 'caution' | 'danger' | 'none', by,
  // summary, findings, why }: none with why when it couldn't be checked.
  handle('sharing:check', async (token, by) => {
    const p = get(token);
    if (p.run) no('It is already being checked.');
    p.check = null;
    const none = (why, stopped = false) => ({ state: 'none', by: '', summary: '', findings: [], why, stopped });
    const asked = extCheck.prompt(p.extensions, p.found, { sharing: p.kind === 'export', other: p.from ? { from: p.from, app: brand.name, lacks: p.lacks, host: await fs.readFile(HOST, 'utf8') } : null });
    if (!by) return none('Agent Backdoor is off, so there is no agent to check it.');
    if (!net.isOnline()) return none('You\'re offline, so no agent can check it.');
    if (!asked) return none('It is too large for an agent to read in full.');
    const run = p.run = d.backdoor.review({ ...asked, agent: by.agent, model: by.model, effort: by.effort });
    try {
      const r = await run.promise;
      if (r.error) return none(r.error.kind === 'stopped' ? 'The check was stopped.' : r.error.message, r.error.kind === 'stopped');
      const v = extCheck.verdictOf(r.text, p.found);
      if (!v) return none(`${r.name} gave no clear answer.`);
      p.check = { ...v, by: r.name, why: '' };
      return p.check;
    } finally {
      p.run = null;
    }
  });
  handle('sharing:stop', (token) => { held.get(String(token))?.run?.stop(); });
  handle('sharing:drop', (token) => { held.get(String(token))?.run?.stop(); held.delete(String(token)); });
}

module.exports = { register };
