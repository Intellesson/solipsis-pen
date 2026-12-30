// Bismuth Theme: a theme in the Themes library (Extensions > Themes). Its
// stylesheet goes over the app's own while it is in use. No drawings of
// crystals anywhere in it (the user, 2026-12-29).

import { addTheme } from '/ext/themes/index.js';

export const activate = (api) => addTheme(api, { id: 'bismuth', name: '&Bismuth', css: 'bismuth.css' });
