// The Burn Ward's window (app/extensions/burn-ward): a screensaver lying over
// the app's own window, its title and menu line too, which a page can't
// cover. It never takes the keyboard; the page beneath hears the keys and
// says hide, and the ward's page says when the mouse moves.

const { BrowserWindow, ipcMain, screen } = require('electron');

let ward = null, page = null;   // page(): the address of ward.html, given by each app

// Where the window shows. A maximised one says it is a little larger than the screen.
function placeOf(win) {
  const b = win.getBounds(), a = screen.getDisplayMatching(b)[win.isFullScreen() ? 'bounds' : 'workArea'];
  const x = Math.max(b.x, a.x), y = Math.max(b.y, a.y);
  const width = Math.min(b.x + b.width, a.x + a.width) - x, height = Math.min(b.y + b.height, a.y + a.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : b;   // on no screen at all, as in the tests
}

const hide = () => { if (ward && !ward.isDestroyed()) ward.destroy(); };

// Resolves true once it has gone, false if the window can't be seen anyway.
async function show(win) {
  if (ward || !win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return false;
  const p = placeOf(win);
  if (p.width < 50 || p.height < 50) return false;
  const w = ward = new BrowserWindow({
    parent: win, ...p, show: false, frame: false, thickFrame: false, roundedCorners: false, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true,
    title: 'Burn Ward', backgroundColor: '#000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  w.setMenu(null);
  // Its page has no way to us but this: opening a window, which is refused.
  w.webContents.setWindowOpenHandler(() => { setImmediate(hide); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('render-process-gone', hide);
  // Moved, resized or put away: someone is there.
  const events = ['move', 'resize', 'minimize', 'hide', 'closed', 'enter-full-screen', 'leave-full-screen'];
  for (const ev of events) win.on(ev, hide);
  const gone = new Promise((done) => {
    w.once('closed', () => {
      for (const ev of events) win.removeListener(ev, hide);
      if (ward === w) ward = null;
      done(true);
    });
  });
  try {
    await w.loadURL(page());
    if (!w.isDestroyed()) { w.showInactive(); w.setBounds(p); }
  } catch { hide(); }
  return gone;
}

// getWin gives the app's window; only its page may ask. at: where ward.html is, if not at ours.
function register(getWin, at) {
  page = at;
  const ours = (e) => { const win = getWin(); return win && !win.isDestroyed() && e.sender === win.webContents ? win : null; };
  ipcMain.handle('burn-ward:show', (e) => show(ours(e)));
  ipcMain.on('burn-ward:hide', (e) => { if (ours(e)) hide(); });
}

module.exports = { register };
