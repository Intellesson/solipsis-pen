// Extensions people write themselves (the Write Extensions extension): what a
// new one starts as, and opening an extension's code in a code editor. The same
// file in all the apps; what each starts with is in extension-starters.js. No
// Electron here, so test/extension-code.mjs runs it in Node: register() is
// handed what it needs.

const fs = require('fs');
const path = require('path');
const { KINDS, ABOUT, CODE, MORE } = require('./extension-starters');

const ID = /^[a-z][a-z0-9-]{1,40}$/;

// An id from the name it was given, that nothing in taken has yet.
function idFor(name, taken) {
  let id = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '');
  if (!/^[a-z]/.test(id)) id = id ? `my-${id}`.slice(0, 36) : 'my-extension';
  if (!ID.test(id)) id = `my-${id}`;
  let out = id;
  for (let n = 2; taken(out); n++) out = `${id}-${n}`;
  return out;
}

// { 'extension.json', 'index.js' } for a new extension of a kind.
function starter(kind, id, name) {
  if (!Object.hasOwn(CODE, kind)) throw new Error('That is not a kind of extension.');
  const manifest = { id, name, category: 'My Extensions', version: '1.0.0', description: ABOUT[kind], apiVersion: 1, main: 'index.js', ...MORE[kind] };
  return { 'extension.json': `${JSON.stringify(manifest, null, 2)}\n`, 'index.js': CODE[kind](id, name) };
}

// ---------- the editor ----------

// Editors that open a whole folder; any other is given a file.
const FOLDERS = /^(code|code - insiders|cursor|vscodium|codium|windsurf|zed|sublime_text|subl|webstorm64|webstorm)(\.exe)?$/i;
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

// The one the user chose, else Visual Studio Code or Cursor where they are
// installed, else ''.
function editorOf(chosen, env = process.env, platform = process.platform) {
  if (chosen && isFile(chosen)) return chosen;
  const at = platform === 'win32'
    ? [[env.LOCALAPPDATA, 'Programs/Microsoft VS Code/Code.exe'], [env.ProgramFiles, 'Microsoft VS Code/Code.exe'], [env.LOCALAPPDATA, 'Programs/cursor/Cursor.exe']]
    : [['/usr', 'bin/code'], ['/snap', 'bin/code'], ['/usr', 'bin/codium']];
  return at.filter(([d]) => d).map(([d, f]) => path.join(d, f)).find(isFile) || '';
}
// What an editor is started with for an extension's folder.
const argsFor = (editor, dir, main) => (FOLDERS.test(path.basename(editor)) ? [dir] : [path.join(dir, main)]);

// ---------- what the page may ask ----------

// The page names an extension, never a file or a program.
// o: { ipcMain, shell, dialog, win(), workspace, extensions (extensions.js),
// list() (every extension's { id }), reload(), guide (its file), store (where
// the editor chosen is kept), dry (for tests: nothing is started) }.
function register(o) {
  const { ipcMain, shell, dialog, workspace, extensions } = o;
  const chosen = () => { try { return String(JSON.parse(fs.readFileSync(o.store, 'utf8')).editor || ''); } catch { return ''; } };
  const start = (editor, args, file) => {
    if (o.dry) return;
    // Never opened by its type: Windows runs a .js file.
    if (!editor) { shell.showItemInFolder(file); return; }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const p = require('child_process').spawn(editor, args, { detached: true, stdio: 'ignore', env });
    p.on('error', (err) => { console.error('The code editor did not start:', err); shell.showItemInFolder(file); });
    p.unref();
  };
  const open = (id, main) => { const dir = path.join(workspace.dir(), 'extensions', id), editor = editorOf(chosen()); start(editor, argsFor(editor, dir, main), path.join(dir, main)); };
  const none = () => (workspace.isSafe() || !workspace.dir() ? { error: 'Extensions of your own are off in safe mode.' } : null);

  ipcMain.handle('extension-code:kinds', () => KINDS);
  ipcMain.handle('extension-code:create', async (_e, name, kind) => {
    if (none()) return none();
    if (!Object.hasOwn(CODE, kind)) return { error: 'That is not a kind of extension.' };
    const called = String(name).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 60) || 'My Extension';
    const has = new Set(o.list().map((e) => e.id));
    const id = idFor(called, (x) => has.has(x) || extensions.renamed(x) !== x || fs.existsSync(path.join(workspace.dir(), 'extensions', x)));
    await workspace.setUnit(`extensions/${id}`, starter(kind, id, called), `Started the ${called} extension`);
    await workspace.accept([`extensions/${id}`]);   // the user made it themselves
    open(id, 'index.js');
    o.reload();
    return { id };
  });
  ipcMain.handle('extension-code:open', async (_e, id) => {
    if (none()) return none();
    const e = extensions.scan(workspace.extensionRoots(extensions.BASE)).find((x) => x.id === id);
    if (!e) return { error: 'That extension is no longer there.' };
    const copy = e.source !== 'workspace';
    if (copy) await workspace.fork(id, e.dir, e.version, `the ${e.name} extension`);
    open(id, e.main || 'extension.json');
    if (copy) o.reload();
    return { id };
  });
  ipcMain.handle('extension-code:guide', () => { start(editorOf(chosen()) || (process.platform === 'win32' ? 'notepad.exe' : ''), [o.guide], o.guide); return {}; });
  ipcMain.handle('extension-code:choose-editor', async () => {
    const r = await dialog.showOpenDialog(o.win(), {
      title: 'Choose Editor', defaultPath: editorOf(chosen()) || process.env.ProgramFiles, properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : [],
    });
    if (r.canceled || !r.filePaths[0]) return {};
    fs.writeFileSync(o.store, JSON.stringify({ editor: r.filePaths[0] }));
    return { name: path.basename(r.filePaths[0]).replace(/\.exe$/i, '') };
  });
}

module.exports = { KINDS, idFor, starter, editorOf, argsFor, register };
