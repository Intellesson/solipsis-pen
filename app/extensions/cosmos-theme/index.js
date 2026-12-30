// The Cosmos theme: a list and nothing else. What each part means is at the top of
// skin.js in the Themes extension; Copy in the Themes Library makes one to
// change without code.

import { addTheme } from '/ext/themes/index.js';

export function activate(api) {
  addTheme(api, {
    id: 'cosmos', name: 'Cosmos',
    colors: {
      background: '#14152b', text: '#d6d9f4', accent: '#7f9bff', canvas: '#080a16',
      panels: '#181a35', buttons: '#292d57', fields: '#0b0c1c', selected: '#3d2f82', pattern: '#9a4fd0',
    },
    stripe: ['#3a2a8c', '#7d55f5', '#e56bc0', '#ffc98a', '#66d2ff'],
    glow: ['#66d2ff', '#7f9bff', '#a45cf5', '#e56bc0'],
    pattern: 'stars',
    motion: true,
    corners: 1.3,
    css: ['cosmos.css'],   // the app's pink Stop button in violet
  });
}
