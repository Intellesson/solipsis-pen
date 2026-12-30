// Updates: the page's side of electron/updater.js, which looks, downloads and
// installs. A button in the status bar once a new version is ready, and
// Extensions > Updates. Without a place to look (updates in brand.json), or in
// a copy run from source, there is nothing here. The same file in all the apps
// but for where flash() is.

import { flash } from '/js/editor.js';
import { notify, confirm } from '/js/dialog.js';

const MENU = 'E&xtensions/&Updates';

export async function activate(api) {
  const bridge = window.bridge?.updates;
  let now = await bridge?.status?.().catch(() => null);
  if (!now) return;
  api.css('updates.css');
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'up-ready', textContent: 'Restart to Update', onclick: restart });
  const ready = () => now.state === 'ready';
  function draw() {
    button.hidden = !ready();
    button.title = ready() ? [`Version ${now.version} is ready`, now.notes].filter(Boolean).join('\n\n') : '';
  }
  document.getElementById('statusbar').append(button);
  const off = bridge.onState((s) => { now = s; draw(); });
  api.onDispose(() => { off?.(); button.remove(); });
  draw();

  async function restart() {
    const r = await bridge.restart();
    if (r?.others) notify(`Close the other ${r.others > 1 ? `${r.others} windows` : 'window'} first.`, 'The update replaces the program they are using.');
  }
  async function check() {
    if (ready()) { if (await confirm(`Version ${now.version} is ready. Restart now?`, { detail: now.notes || '', ok: 'Restart' })) restart(); return; }
    flash('Checking for updates…');
    const s = await bridge.check();
    if (s.state === 'ready') flash(`Version ${s.version} is ready.`);
    else if (s.state === 'error') notify('Could not check for updates.', s.error);
    else notify(`You have the latest version (${s.current}).`);
  }
  api.commands.add('updates.check', check, { label: '&Check Now', menu: MENU });
  api.commands.add('updates.restart', restart, { label: '&Restart to Update', menu: MENU, enabled: ready });
  api.commands.add('updates.auto', async () => { now = await bridge.setAuto(!now.auto); draw(); }, { label: 'Update &Automatically', menu: MENU, checked: () => now.auto, separator: true });
}
