// The folder something was last opened from and the one something was last saved
// in, kept in folders.json in the user data folder. The system's own windows
// open there: left to itself, Windows picks a folder by the program's name, which
// is electron.exe for several apps at once. The same file in every app of the suite.

const fs = require('fs'), path = require('path');

const WAIT = 800;   // ms for a folder to answer: a drive that has gone can take much longer
let file = '', home = '', soon = '';   // soon: where a download would go, known beforehand

const read = () => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const good = (d) => typeof d === 'string' && path.isAbsolute(d);
function keep(kind, dir) {
  if (!good(dir)) return;
  if (kind === 'save') soon = dir;
  const v = read();
  if (v[kind] === dir) return;
  try { fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify({ ...v, [kind]: dir }, null, 1)); fs.renameSync(`${file}.${process.pid}.tmp`, file); } catch { /* it isn't remembered */ }
}
const there = (dir) => Promise.race([fs.promises.stat(dir).then((s) => s.isDirectory(), () => false), new Promise((r) => { setTimeout(r, WAIT, false); })]);
// kind: 'open', 'save' or a name of its own. With none yet it is the other one's, then Documents.
async function last(kind) {
  const v = read();
  for (const dir of [v[kind], v[kind === 'save' ? 'open' : 'save']]) if (good(dir) && await there(dir)) return dir;
  return home;
}

// Has dialog's windows open where the last did. A window given a folder of its
// own opens there: a save is remembered all the same, an open is not. place: a
// name, for windows that keep a folder apart from the rest (brushes), starting
// at their defaultPath.
function remember(dialog, o) {
  file = path.join(o.dir, 'folders.json'); home = o.home;
  last('save').then((dir) => { soon ||= dir; });
  const show = { open: dialog.showOpenDialog.bind(dialog), save: dialog.showSaveDialog.bind(dialog) };
  const call = (how, win, opts) => (win ? show[how](win, opts) : show[how](opts));
  const args = (a) => (a.length > 1 ? a : [undefined, a[0]]);

  dialog.showSaveDialog = async (...a) => {
    const [win, opts = {}] = args(a), given = String(opts.defaultPath || ''), own = path.isAbsolute(given) && path.relative(home, path.dirname(given));
    const r = await call('save', win, own ? opts : { ...opts, defaultPath: path.join(await last('save'), path.basename(given)) });
    if (!r.canceled && r.filePath) keep('save', path.dirname(r.filePath));
    return r;
  };
  dialog.showOpenDialog = async (...a) => {
    const [win, { place, ...opts } = {}] = args(a), folder = opts.properties?.includes('openDirectory');
    // A folder that may be made there and then is one to write in.
    const kind = place || (folder && opts.properties.includes('createDirectory') ? 'save' : 'open');
    if (opts.defaultPath && !place) return call('open', win, opts);
    const kept = place && read()[place], from = place ? (good(kept) && await there(kept) ? kept : opts.defaultPath || await last('open')) : await last(kind);
    const r = await call('open', win, { ...opts, defaultPath: from });
    if (!r.canceled && r.filePaths?.[0]) keep(kind, folder ? r.filePaths[0] : path.dirname(r.filePaths[0]));
    return r;
  };
}
// The same for what a page downloads, which asks where to go.
function downloads(session) {
  session.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(soon || home, item.getFilename()) });
    item.once('done', (_d, state) => { if (state === 'completed' && item.getSavePath()) keep('save', path.dirname(item.getSavePath())); });
  });
}

module.exports = { remember, downloads, last, saved: (dir) => keep('save', dir) };
