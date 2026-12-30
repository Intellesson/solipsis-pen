// Where a file goes when an agent is the one saving. The system's save window
// can only be used by a person, so the agent's save_file tool says the place
// beforehand (bridge.saveTo) and the next save or folder window answers with it
// instead of opening. Narrow on purpose, since it is the page that says it: the
// file's kind is the window's own, never a program; only the user's own folders;
// used once and soon; and a file already there is replaced only if the user says so.

const { app, dialog, ipcMain } = require('electron');
const fs = require('fs'), path = require('path');

const SOON = 10 * 60 * 1000;
let given = null, d = null, last = null;

const inside = (dir, file) => { const r = path.relative(dir, file); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };
// Why a file can't go there, or ''. home: the user's folder.
function refusal(file, home) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.length > 1000) return 'Give the whole path, from the drive on.';
  if (/^[\\/]{2}/.test(file)) return 'Only folders on this computer can be saved to.';
  const full = path.resolve(file), root = path.parse(full).root;
  if (/[<>"|?*\x00-\x1f]|:/.test(full.slice(root.length))) return "That name has characters a file's name can't have.";
  const parts = full.slice(root.length).split(/[\\/]/);
  if (parts.some((p) => p.startsWith('.') || /^(appdata|node_modules)$/i.test(p))) return 'Programs keep their own files there. Choose one of the user\'s folders.';
  if (!inside(home, full) && root.toLowerCase() === path.parse(home).root.toLowerCase()) return `Choose a folder in ${home}.`;
  return '';
}
// The nearest folder there is, links followed, so a link can't lead elsewhere.
function real(file) {
  let at = path.resolve(file); const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(at), ...rest); } catch { /* not there yet */ }
    const up = path.dirname(at);
    if (up === at) return path.resolve(file);
    rest.unshift(path.basename(at)); at = up;
  }
}
const take = () => { const g = given; given = null; return g && Date.now() - g.at < SOON ? g.file : ''; };

// Whether a file was written where g says since it was said: that one, one with
// more on its name (several artboards), or anything in the folder.
function made(g) {
  const { dir, name } = path.parse(g.file), fresh = (f) => { try { const s = fs.statSync(f); return s.isFile() && Math.max(s.mtimeMs, s.ctimeMs) >= g.at; } catch { return false; } };
  const among = (at, start) => { try { return fs.readdirSync(at).some((f) => f.startsWith(start) && fresh(path.join(at, f))); } catch { return false; } };
  return fresh(g.file) || among(g.file, '') || among(dir, name);
}

// deps: ours(event), win(), ask({ message, detail, buttons, defaultId, cancelId }) -> index.
function register(deps) {
  d = deps;
  // Resolves { file } when it is taken (a bare name goes in Documents), or
  // { why } not. Without a file, forgets it: { made }, whether anything was
  // written there since.
  ipcMain.handle('save:to', (e, file) => {
    if (!d.ours(e)) return { why: 'Not this window.' };
    if (!file) { const g = last; given = last = null; return { made: !!g && made(g) }; }
    if (typeof file === 'string' && !/[\\/]/.test(file)) file = path.join(app.getPath('documents'), file);
    const why = refusal(file, app.getPath('home')) || refusal(real(file), fs.realpathSync(app.getPath('home')));
    if (why) return { why };
    given = last = { file: path.resolve(file), at: Date.now() };
    return { file: given.file };
  });
}

// As dialog.showSaveDialog().
async function save(win, opts) {
  let file = take();
  if (!file) return dialog.showSaveDialog(win, opts);
  const exts = (opts.filters || []).flatMap((f) => f.extensions), ext = path.extname(file).slice(1).toLowerCase();
  if (!exts.includes(ext)) file += `.${exts[0]}`;
  if (fs.existsSync(file) && (await d.ask({ type: 'warning', message: `${path.basename(file)} already exists. Replace?`, detail: path.dirname(file), buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1 })) !== 0) return { canceled: true, filePath: '' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { canceled: false, filePath: file };
}
// As dialog.showOpenDialog() for a folder to write in.
async function folder(win, opts) {
  const dir = take();
  if (!dir) return dialog.showOpenDialog(win, opts);
  fs.mkdirSync(dir, { recursive: true });
  return { canceled: false, filePaths: [dir] };
}

module.exports = { register, save, folder, refusal };
