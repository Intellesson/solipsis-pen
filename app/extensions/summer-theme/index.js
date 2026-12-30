// The Summer theme: a list and nothing else. What each part means is at the top of
// skin.js in the Themes extension; Copy in the Themes Library makes one to
// change without code.

import { addTheme } from '/ext/themes/index.js';

export function activate(api) {
  addTheme(api, {
    id: 'summer', name: 'Summer',
    colors: {
      background: '#fff1e6', text: '#4a3f5c', accent: '#e8636b', canvas: '#c3e5f0',
      panels: '#fff8f0', buttons: '#ffdccb', borders: '#f0cdb9', selected: '#ffe6a6', pattern: '#ffffff',
    },
    stripe: ['#f58f8f', '#f9b98a', '#f7dc85', '#a9dcb4', '#8fcbe8', '#c3a9e8'],
    glow: ['#ffd35c', '#ff9a76', '#f583a8', '#7cc8ea'],
    pattern: 'clouds',
    motion: true,
    corners: 2,
    shadows: 0.7,
  });
}
