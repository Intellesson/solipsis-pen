// Windows lays a menu over the menu bar when it is too long to go under it, with the
// first item right under the pointer, which the same click then presses. So a menu
// never gets longer than the room there is below the bar: what doesn't fit goes in More,
// at its end. Worked out again as the window moves, changes size or changes screen.
// The same file in every app of the suite that has one of Windows' own menu bars.
const { screen } = require('electron');

const ROW = 28, LINE = 17, EDGE = 48, LEAST = 8 * ROW;   // measured on the menus Electron draws (28, 17 and 16), the edge with room for the shadow
const high = (x) => (x.type === 'separator' ? LINE : ROW);
const tall = (list) => list.reduce((n, x) => n + high(x), EDGE);

// The items, the last of them in More if they are taller than room.
function fitted(items, room) {
  if (tall(items) <= room) return items;
  let n = 0;
  for (let h = EDGE + ROW + LINE; n < items.length && h + high(items[n]) <= room; n++) h += high(items[n]);
  const first = items.slice(0, n), rest = items.slice(n);
  while (first[first.length - 1]?.type === 'separator') first.pop();
  while (rest[0]?.type === 'separator') rest.shift();
  return [...first, { type: 'separator' }, { label: 'More', submenu: rest }];
}
// A whole menu bar. below: the room under it; whole: a screen's height, which is all a submenu has.
function fitAll(template, below, whole) {
  const deep = (x) => (Array.isArray(x.submenu) ? { ...x, submenu: fitted(x.submenu, whole).map(deep) } : x);
  return template.map((m) => (Array.isArray(m.submenu) ? { ...m, submenu: fitted(m.submenu, below).map(deep) } : m));
}

let win = null, last = '';
function room() {
  if (!win || win.isDestroyed()) return null;
  const at = win.getContentBounds(), { workArea } = screen.getDisplayMatching(at), end = workArea.y + workArea.height;
  return { below: Math.max(LEAST, Math.min(workArea.height, end - Math.max(workArea.y, at.y))), whole: Math.max(LEAST, workArea.height) };
}
const fit = (template) => { const r = process.platform === 'darwin' ? null : room(); last = JSON.stringify(r); return r ? fitAll(template, r.below, r.whole) : template; };
// The window whose menu it is, and what builds the menu again.
function follow(w, rebuild) {
  win = w;
  let later = null;
  const look = () => { clearTimeout(later); later = setTimeout(() => { if (win === w && !w.isDestroyed() && JSON.stringify(room()) !== last) rebuild(); }, 150); };
  for (const e of ['move', 'resize', 'show', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) w.on(e, look);
  screen.on('display-metrics-changed', look);
  w.on('closed', () => { clearTimeout(later); screen.removeListener('display-metrics-changed', look); });
}
module.exports = { fit, follow, fitAll, tall };
