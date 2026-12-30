// The far right of the menu line: Update, with a glowing dot once a new version
// has been found (updater.js), and in an app that has them Pause Processes and,
// while it is offered, Stop All Processes (pause-watch.js). Electron's own menu bar
// can't put an item there, so this is a small window of ours lying on it,
// owned by the app's window: it moves with it, goes when it is minimised, and
// takes a click without taking the keyboard. Being outside the page, it can be
// pressed over the loading shield and any question. Windows only; elsewhere
// Pause is last on the menu line (menu.js) and Update only in Extensions. The same
// file in every app.

const { BrowserWindow } = require('electron');

// Windows won't make a window this low, so it is taller and cut to the buttons,
// which is also all of it that takes a click. The rest is see-through besides: where
// Windows let go of the cut, it was a box over the panel below. UP: from the page's
// top edge.
const W = { stop: 156, update: 82, pause: 150 }, ALL = W.stop + W.update + W.pause, H = 23, TALL = 40, UP = 24;
const LABELS = { off: 'Pause Processes', pausing: 'Pausing…', paused: 'Resume Processes' };
const HTML = `<!DOCTYPE html><meta charset="utf-8"><title>Menu</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
body{display:flex;justify-content:flex-end}
#s{width:${W.stop}px;background:#e2507a;color:#fff;font-weight:600}
#s:hover{background:#ec6a90}
#s:disabled{background:#8a4a5f;color:#f3d3dd}
[hidden]{display:none!important}
#u{width:${W.update}px}
#u i{display:none;width:9px;height:9px;border-radius:50%;background:#ff4fd8;box-shadow:0 0 4px 1px #ff4fd8;animation:glow 1.6s ease-in-out infinite alternate}
#u.found i{display:block}
@keyframes glow{to{box-shadow:0 0 7px 3px #ff4fd8}}
button{flex:none;display:flex;align-items:center;justify-content:center;gap:7px;width:${W.pause}px;height:${H}px;margin:0;padding:0;border:0;background:#3a3a3a;color:#f0f0f0;font:12px "Segoe UI",system-ui,sans-serif;white-space:nowrap;cursor:default;user-select:none}
button:hover{background:#4a4a4a}
svg{width:9px;height:10px;fill:currentColor}
[data-state=off] .go,[data-state=pausing] .go,[data-state=paused] .hold{display:none}
[data-state=pausing],[data-state=pausing]:hover{background:#5a4a24;color:#ffd98a}
[data-state=paused],[data-state=paused]:hover{background:#ffb547;color:#1c1c1c;font-weight:600}
</style><button id="s" hidden>Stop All Processes</button><button id="u" hidden title="Update"><i></i>Update</button><button id="p" data-state="off" hidden><svg class="hold" viewBox="0 0 9 10"><path d="M0 0h3v10H0zM6 0h3v10H6z"/></svg><svg class="go" viewBox="0 0 9 10"><path d="M0 0l9 5-9 5z"/></svg><span>${LABELS.off}</span></button>
<script>
const b=document.getElementById('p'),x=document.getElementById('s'),u=document.getElementById('u');
u.addEventListener('click',()=>window.open('about:blank#update'));
b.addEventListener('click',()=>window.open('about:blank'));
x.addEventListener('click',()=>window.open('about:blank#stop'));
window.setState=(s,t,o,g,p,n,f,h)=>{b.hidden=!p;u.hidden=!n;u.classList.toggle('found',f);u.title=h;b.dataset.state=s;b.lastElementChild.textContent=t;x.hidden=!o;x.disabled=g;x.textContent=g?'Stopping…':'Stop All Processes'};
</script>`;

// o: { pause() and stop(), clicks on Pause and Stop All, or neither; update(at), a
// click on Update, at being where its menu goes in the window }. Returns { show({ state,
// offer, stopping }), update(null, or { found, tip }), place() }.
function attach(win, o) {
  const corner = new BrowserWindow({
    parent: win, width: ALL, height: TALL, show: false, frame: false, transparent: true, thickFrame: false, roundedCorners: false, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true,
    title: 'Menu', backgroundColor: '#00000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  corner.setMenu(null);
  // Its page has no way to us but this: opening a window, which is refused.
  corner.webContents.setWindowOpenHandler(({ url }) => {
    if (url.endsWith('#update')) o.update?.({ x: win.getContentBounds().width - (o.pause ? W.pause : 0) - W.update, y: 0 });
    else if (url.endsWith('#stop')) o.stop?.(); else o.pause?.();
    return { action: 'deny' };
  });
  corner.webContents.on('will-navigate', (e) => e.preventDefault());

  let now = { state: 'off', offer: false, stopping: false }, news = null, ready = false;
  // Only the buttons there are count as the window: the rest is the menu line's.
  const wide = () => (o.pause ? W.pause : 0) + (news ? W.update : 0) + (now.offer ? W.stop : 0);
  const shape = () => corner.setShape([{ x: ALL - wide(), y: 0, width: Math.max(1, wide()), height: H }]);
  shape();
  const gone = () => corner.isDestroyed() || win.isDestroyed();
  const tell = () => {
    if (!ready || gone()) return;
    shape();
    corner.webContents.executeJavaScript(`setState(${[now.state, LABELS[now.state], !!now.offer, !!now.stopping, !!o.pause, !!news, !!news?.found, news?.tip || 'Update'].map((v) => JSON.stringify(v)).join(', ')})`).catch(() => {});
  };
  function place() {
    if (gone()) return;
    if (!ready || !wide() || !win.isVisible() || win.isMinimized() || !win.isMenuBarVisible()) { if (corner.isVisible()) corner.hide(); return; }
    const c = win.getContentBounds();
    corner.setBounds({ x: c.x + c.width - ALL, y: c.y - UP, width: ALL, height: TALL });
    shape();   // again, for a screen with another scale
    if (!corner.isVisible()) corner.showInactive();
  }
  // The window's new place is only known once it has settled into it.
  const settle = () => { place(); setTimeout(place, 60); setTimeout(place, 350); };
  for (const ev of ['move', 'resize']) win.on(ev, place);
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, settle);
  win.on('closed', () => { if (!corner.isDestroyed()) corner.destroy(); });
  corner.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`).then(() => { ready = true; tell(); settle(); }).catch(() => {});

  return { place: settle, update(what) { news = what; tell(); place(); }, show(what) { now = { ...what, state: LABELS[what.state] ? what.state : 'off' }; tell(); } };
}

module.exports = { attach };
