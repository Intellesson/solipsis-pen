// Burn Ward (Extensions > Burn Ward): a screensaver over the app's window
// after some minutes without the mouse or the keyboard, so nothing on it
// burns into the screen. On by default, after 3 minutes; the settings are the
// user's (localStorage <id>.burn-ward). It is a window of its own lying on
// ours (electron/burn-ward.js), menu line and title included, showing
// ward.html, so the page beneath draws nothing and its work goes on.

import { ask } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { idle } from './idle.js';
import { cleanSettings, LEAST, MOST } from './minutes.js';

const MENU = 'Extensions/Burn Ward', bridge = () => window.bridge?.burnWard;
// For trying it from DevTools: settings, store, up, idle(ms).
export const debug = {};

export function activate(api) {
  // Not over a machine at work (laser-job): its Stop has to be in sight.
  const busy = () => 'machineRunning' in document.documentElement.dataset;
  const ward = idle({ key: `${ID}.burn-ward`, bridge, busy }), enabled = () => !!bridge();
  Object.assign(debug, ward);
  api.onDispose(ward.dispose);
  api.commands.add('burn-ward.on', () => ward.store({ on: !ward.settings().on }), { label: '&On', menu: MENU, checked: () => ward.settings().on, enabled });
  api.commands.add('burn-ward.minutes', async () => {
    const v = await ask('Burn Ward', [{ key: 'minutes', label: 'Minutes', value: ward.settings().minutes, min: LEAST, max: MOST, step: 0.5 }]);
    if (v) ward.store({ minutes: cleanSettings(v).minutes, on: true });
  }, { label: '&Minutes…', menu: MENU, dialog: true, enabled });
  api.commands.add('burn-ward.start', () => { ward.now(); }, { label: '&Start Now', menu: MENU, enabled });
}
