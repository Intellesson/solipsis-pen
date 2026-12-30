// The Preflight panel (preflight.js), in the dock beside Layers and the
// Artboards (or Pages) panel. It measures with the PDF export's settings, so it
// needs the PDF format.

import { mount, renderPreflight } from './preflight.js';

const ICON = '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l3 3 5.2-6"/>';

export function activate(api) {
  api.css('preflight.css');
  api.panels.add({ id: 'preflight', name: 'Preflight', label: 'Pre&flight', icon: ICON, key: 'CmdOrCtrl+Alt+Shift+F', group: 'pages', fill: true, mount });
  // It looks again a moment after each change while it is open.
  api.onChange((kinds) => {
    if (!(kinds.size === 1 && (kinds.has('view') || kinds.has('overlay')))) renderPreflight(kinds);
  });
}
