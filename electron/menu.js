// The application menu, built from the data the page sends (app/js/menus.js),
// since the page owns the commands and extensions add items there. Every item
// sends its command id back to the page. Before the page has sent anything,
// only File > Exit is there.
//
// The data comes from the page, which runs extensions, so it is checked here:
// plain strings only, a known role, limited depth and size.

const { Menu, nativeImage } = require('electron');

// The stark dot by items whose extension has changes waiting for review
// (app/js/review.js): a magenta disc, drawn once.
let dotImage = null;
function dot() {
  if (dotImage) return dotImage;
  const size = 16, px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2), a = Math.max(0, Math.min(1, 5.5 - d));
      const i = (y * size + x) * 4;
      px[i] = 0xc8 * a; px[i + 1] = 0x00; px[i + 2] = 0xff * a; px[i + 3] = 255 * a;   // BGRA, premultiplied
    }
  }
  dotImage = nativeImage.createFromBitmap(px, { width: size, height: size });
  return dotImage;
}

const { fit } = require('./menu-fit');

const ID = /^[\w.:\-/]{1,200}$/;
const MAX_ITEMS = 3000;
const ROLES = new Set(['quit']);

// recent is the newest files, [{ path, name, dir, missing }]. tree is the
// page's menu, or null. help: the main process's own items (safe mode, going
// back a version), which go in a Help menu at the end and work even when the
// page doesn't. pause: { label, toggle, stop: { label, press } or null }, items of their own at the end.
function buildMenu(run, developer, recent = [], tree = null, help = [], pause = null) {
  const sep = { type: 'separator' };
  // An & in a label marks the next letter as its shortcut, so real ones double.
  const plain = (text) => text.replace(/&/g, '&&');
  const openRecent = (label) => ({
    label,
    submenu: [
      ...recent.map((f, i) => ({
        label: `${i < 9 ? `&${i + 1}` : '1&0'}  ${plain(f.name)}   ${plain(f.dir)}`,
        enabled: !f.missing,
        click: () => run(`file.recent:${f.path}`),
      })),
      ...(recent.length ? [sep] : []),
      { label: '&More…', accelerator: 'CmdOrCtrl+Alt+O', click: () => run('file.open-recent') },
      sep,
      { label: '&Clear Recently Opened', enabled: recent.length > 0, click: () => run('file.clear-recent') },
    ],
  });

  let count = 0;
  // withKeys false leaves out the shortcuts extensions gave, in case one of
  // them is something Electron won't take.
  const convert = (list, depth, withKeys) => {
    const out = [];
    if (!Array.isArray(list) || depth > 6) return out;
    for (const x of list) {
      if (++count > MAX_ITEMS || !x || typeof x !== 'object') break;
      const label = typeof x.label === 'string' ? x.label.slice(0, 200) : '';
      if (x.type === 'separator') { if (out.length && out[out.length - 1].type !== 'separator') out.push(sep); continue; }
      if (x.special === 'open-recent') { out.push(openRecent(label || 'Open &Recent')); continue; }
      if (typeof x.role === 'string') { if (ROLES.has(x.role)) out.push({ role: x.role, ...(label && { label }) }); continue; }
      if (!label) continue;
      if (Array.isArray(x.submenu)) { out.push({ label, submenu: convert(x.submenu, depth + 1, withKeys) }); continue; }
      if (typeof x.id !== 'string' || !ID.test(x.id)) continue;
      const id = x.id;
      const item = { label, click: () => run(id) };
      const key = typeof x.accelerator === 'string' && x.accelerator.length <= 60 ? x.accelerator : null;
      if (key && (withKeys || !x.ext)) item.accelerator = key;
      if (x.type === 'checkbox') { item.type = 'checkbox'; item.checked = !!x.checked; }
      if (x.enabled === false) item.enabled = false;
      // A checkbox can't carry an icon, so its label gets the dot.
      if (x.pending) { if (item.type === 'checkbox') item.label = `${label}   \u25CF`; else item.icon = dot(); }
      out.push(item);
    }
    while (out.length && out[out.length - 1].type === 'separator') out.pop();
    return out;
  };

  const make = (withKeys) => {
    count = 0;
    const template = tree ? convert(tree, 0, withKeys) : [{ label: '&File', submenu: [{ role: 'quit', label: 'E&xit' }] }];
    if (help.length) {
      const own = template.find((m) => m.submenu && m.label.replace(/&/g, '').toLowerCase() === 'help');
      if (own) own.submenu.push(sep, ...help);
      else template.push({ label: '&Help', submenu: help });
    }
    // developer: { reload }, the page reloading with its work kept (the plain
    // reload role threw the open document away without asking).
    if (developer) template.push({ label: '&Developer', submenu: [{ label: '&Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => developer.reload() }, { role: 'toggleDevTools' }] });
    if (pause?.stop) template.push({ label: pause.stop.label, click: () => pause.stop.press() });
    if (pause) template.push({ label: pause.label, click: () => pause.toggle() });
    return Menu.buildFromTemplate(fit(template));
  };
  let menu;
  try {
    menu = make(true);
  } catch (err) {
    console.error('An extension menu shortcut was refused; building the menu without them:', err);
    menu = make(false);
  }
  Menu.setApplicationMenu(menu);
}

module.exports = { buildMenu };
