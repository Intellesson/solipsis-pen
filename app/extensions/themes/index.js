// Themes: the interface's look, chosen from a library that grows. This
// extension is the library (Extensions > Themes, and Extensions > Themes
// Library… with a card for each, library.js; one theme in use at a time,
// Bismuth until another is chosen, Original being the app's own grey). Each theme is an extension of its own
// that requires this one and adds itself:
//
//   import { addTheme } from '/ext/themes/index.js';
//   export function activate(api) {
//     addTheme(api, { id: 'summer', name: 'Summer', colors: { background: '#fff3ea', text: '#4a3f55', accent: '#e8705f', canvas: '#bfe3ee' }, picture: 'sky.webp' });
//   }
//
// with "requires": ["themes"] in its extension.json. That is a whole theme, as
// long as it needs to be: four colours, from which the rest of the interface is
// worked out, light or dark. More of it may be said, all of it a short list
// (skin.js): seven more colours, the stripe, the loading bar, the glow of the
// tool in hand, a pattern behind the artwork, how round the corners and how
// strong the shadows are; and picture: a file of its own to go behind the
// artwork ({ file, tile: true } to repeat it). For what none of that covers:
// css: stylesheets of its own, over everything; apply(): anything else it does
// while in use, returning what undoes it. The interface is recoloured from the
// page's own stylesheets, the extensions' and the user's too (recolour.js).
// The theme's menu item is its own (added through its api), so turning it off
// or removing it takes the item
// away, and a pending theme is marked like any change.
//
// The user makes themes too, in the library's New Theme (own.js), with no code.
//
// The choice is the user's, kept in the page's storage. A chosen theme whose
// extension is gone leaves Bismuth showing, and comes back with it. What the
// theme in use needs is also kept under EARLY, so the next start can put it
// on before the first paint (app/js/early-theme.js); this takes that over
// once every extension has started.

import { ID } from '/js/brand.js';
import { refreshMenu } from '/js/menus.js';
import { extensionsStarted } from '/js/extensions.js';
import { ed, changed } from '/js/editor.js';
import { addLibrary } from './library.js';
import { mapper, recolourRule } from './recolour.js';
import { cleanLook, fullColours, paletteOf, skinCss } from './skin.js';
import { PATTERNS, patternUrl, shownSize, tilesOf, takeDrawn } from './patterns.js';
import { loadOwn } from './own.js';

const KEY = `${ID}.theme`;
const EARLY = `${ID}.theme-early`;
const MENU = 'E&xtensions/&Themes';
const THEME_ID = /^[a-z][a-z0-9-]{0,40}$/;

const themes = new Map();   // id -> { id, name, css: [urls], apply, look (skin.js), picture: { url, tile }, owner (its extension), own (the user's) }
const FIRST = 'bismuth';    // until another is chosen
let wanted = FIRST;         // the user's choice
let shown = null;           // { id, undo: [functions] }

// The custom properties set on the root, by name.
const rootProps = () => {
  const st = document.documentElement.style, out = {};
  for (let i = 0; i < st.length; i++) if (st[i].startsWith('--')) out[st[i]] = st.getPropertyValue(st[i]);
  return out;
};

// Takes away what early-theme.js put on (the theme itself is on by now).
function dropEarly() {
  const root = document.documentElement;
  if (root.dataset.themeEarly === undefined) return;
  for (const name of root.dataset.themeEarly.split(' ').filter(Boolean)) root.style.removeProperty(name);
  delete root.dataset.themeEarly;
  document.head.querySelectorAll('[data-theme-early]').forEach((el) => el.remove());
}

// The pictures in it, so a start on the same day draws none again.
function takeTiles() {
  try {
    const { tiles, text } = JSON.parse(localStorage.getItem(EARLY) || '{}');
    if (Array.isArray(tiles) && typeof text === 'string') takeDrawn(tiles, [...text.matchAll(/url\("(data:image\/webp;base64,[A-Za-z0-9+/=]+)"\)/g)].map((m) => m[1]));
  } catch { /* drawn again */ }
}

// Keeps what the theme in use needs for the next start's first paint.
function keepEarly(t, props, text) {
  try {
    if (!t || t.id === 'default') localStorage.removeItem(EARLY);
    else localStorage.setItem(EARLY, JSON.stringify({ id: t.id, css: t.css, props, text, tiles: t.look?.pattern && !t.picture ? tilesOf(t.look.pattern, fullColours(t.look), t.look.motion ? [0, 1, 2] : [-1]) : [] }));
  } catch {
    // Storage refused or full: the next start shows Original first.
    try { localStorage.removeItem(EARLY); } catch { /* refused */ }
  }
}

// ---------- recolouring ----------

const own = (node) => node && (node.dataset?.theme !== undefined || node.dataset?.themeEarly !== undefined);
function recoloured(map) {
  let out = '';
  const walk = (rules) => {
    for (const r of rules) {
      if (r.selectorText) out += recolourRule(r.selectorText, r.style.cssText, map);
      else if (r.cssRules && /^@(media|supports|container)/.test(r.cssText)) {
        out += `${r.cssText.slice(0, r.cssText.indexOf('{'))}{\n`;
        walk(r.cssRules);
        out += '}\n';
      }
    }
  };
  for (const sheet of document.styleSheets) {
    if (own(sheet.ownerNode) || sheet.disabled) continue;
    try { walk(sheet.cssRules); } catch { /* not ours to read */ }
  }
  return out;
}

// What a look's pattern puts behind the artwork. quick: a colour is being
// dragged in the theme maker, so the picture there is stays until it rests.
let last = null;
function drawnBehind(look, quick) {
  if (quick && last?.name === look.pattern && last.motion === look.motion) return last.behind;
  const k = fullColours(look), part = (i) => patternUrl(look.pattern, k, i);
  const tile = { tile: true, size: shownSize(look.pattern) };
  const behind = look.motion ? { ...tile, url: part(0), moving: [part(1), part(2)], moves: PATTERNS[look.pattern].moves } : { ...tile, url: part(-1) };
  last = { name: look.pattern, motion: look.motion, behind };
  return behind;
}

// Nothing behind the artwork moves while the window isn't the one in use.
function still() { document.documentElement.toggleAttribute('data-theme-still', !document.hasFocus()); }

// Keeps a recoloured copy of the page's stylesheets while the theme is in use:
// extensions' own come as they start. kept(text) hears each time it changes.
function recolour({ look, picture, quick }, kept) {
  const behind = picture || (look.pattern ? drawnBehind(look, quick) : null);
  const map = mapper(paletteOf(look)), skin = skinCss(look, behind), style = document.createElement('style');
  style.dataset.theme = '';
  let timer = 0;
  const make = () => {
    const text = recoloured(map) + skin;
    if (text !== style.textContent) { style.textContent = text; kept(text); }
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(make, 60); };
  const came = (e) => { if (!e.target || !own(e.target)) soon(); };
  document.head.append(style);
  document.head.addEventListener('load', came, true);
  const seen = new MutationObserver((list) => { if (list.some((m) => [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1 && !own(n)))) soon(); });
  seen.observe(document.head, { childList: true });
  make();
  return () => { clearTimeout(timer); seen.disconnect(); document.head.removeEventListener('load', came, true); style.remove(); };
}

// Puts a theme on: { props (custom properties it set), loaded (its stylesheets
// are in), off() }.
function wear(t, kept = () => {}) {
  const undo = [], loaded = [], props = {};
  if (t.look) undo.push(recolour(t, kept));
  for (const href of t.css) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.theme = t.id;
    loaded.push(new Promise((resolve) => { link.onload = link.onerror = resolve; }));
    document.head.append(link);
    undo.push(() => link.remove());
  }
  if (t.apply) {
    try {
      const before = rootProps();
      const off = t.apply();
      if (typeof off === 'function') undo.push(off);
      for (const [name, value] of Object.entries(rootProps())) if (before[name] !== value) props[name] = value;
    } catch (err) {
      console.error(`The ${t.name} theme failed to apply:`, err);
    }
  }
  return { props, loaded: Promise.all(loaded), off() { for (const fn of undo.reverse()) { try { fn(); } catch (err) { console.error(err); } } } };
}
// What reads the interface's colours as it draws (the rulers) draws again.
const redraw = () => { if (ed.doc) changed('view'); };

function show(id) {
  if (shown?.id === id) { dropEarly(); return; }
  shown?.off();
  shown = null;
  const t = themes.get(id);
  if (!t) return;
  let now = null;
  now = wear(t, (text) => { if (now && shown === now) keepEarly(t, now.props, text); });
  now.id = id;
  shown = now;
  // The early one goes once this one's stylesheets are in, so nothing flashes.
  now.loaded.then(() => { if (shown === now) { dropEarly(); redraw(); } });
  keepEarly(t, now.props, t.look && document.head.querySelector('style[data-theme]')?.textContent);
}

// Shows a theme being made, at most once a frame; null takes it off again.
let trying = null, next = 0, rest = 0;
function preview(def) {
  cancelAnimationFrame(next);
  clearTimeout(rest);
  const put = (quick) => {
    const was = trying;
    trying = def && wear({ id: 'preview', name: 'preview', css: [], ...def, quick });
    was?.off();
    redraw();
  };
  if (!def) { put(); return; }
  next = requestAnimationFrame(() => { shown?.off(); shown = null; put(true); if (def.look.pattern && !def.picture) rest = setTimeout(put, 250); });
}

// The theme in use: the chosen one if it is there, else Bismuth. Until every
// extension has started, a chosen theme not here yet may still come, so the
// early one stays on rather than another showing in between.
let started = false;
const settle = () => {
  if (!started && !themes.has(wanted)) return;
  show([wanted, FIRST].find((id) => themes.has(id)) || 'default');
  refreshMenu();
};

export function useTheme(id) {
  wanted = themes.has(id) ? id : 'default';
  try { localStorage.setItem(KEY, wanted); } catch { /* storage refused: for this session only */ }
  settle();
}

export const currentTheme = () => shown?.id || 'default';
export const listThemes = () => [...themes.values()].map(({ id, name }) => ({ id, name }));

// The user's own themes, in the menu with the rest.
const items = new Map();   // id -> takes its menu item away
let host = null;           // this extension's own api
function put(t) {
  drop(t.id, true);
  themes.set(t.id, { ...t, css: [], own: true });
  items.set(t.id, host.commands.add(`themes.use-${t.id}`, () => useTheme(t.id), { label: t.name, menu: MENU, checked: () => currentTheme() === t.id }));
  if (wanted === t.id) settle();
}
function drop(id, again = false) {
  items.get(id)?.();
  items.delete(id);
  themes.delete(id);
  if (shown?.id !== id) return;
  shown.off();
  shown = null;
  if (!again) useTheme(FIRST);
}

// Adds a theme to the library, through the theme extension's own api.
export function addTheme(api, { id, name, picture, css = [], apply, ...look } = {}) {
  if (!THEME_ID.test(String(id)) || themes.has(id)) throw new Error(`addTheme: "${id}" won't do as a theme id (lowercase, unique)`);
  if (!name) throw new Error(`addTheme: the ${id} theme needs a name`);
  const pic = typeof picture === 'string' ? { file: picture } : picture;
  themes.set(id, {
    id, name: String(name).replace(/&/g, ''), css: [].concat(css).map((f) => api.url(f)), apply, owner: api.id,
    look: look.colors && cleanLook(look), picture: pic?.file ? { url: api.url(pic.file), tile: !!pic.tile } : null,
  });
  api.commands.add(`themes.use-${id}`, () => useTheme(id), { label: String(name), menu: MENU, checked: () => currentTheme() === id });
  api.onDispose(() => {
    themes.delete(id);
    if (shown?.id === id) settle();
  });
  if (wanted === id) settle();
}

export function activate(api) {
  host = api;
  try { wanted = localStorage.getItem(KEY) || FIRST; } catch { /* none */ }
  themes.set('default', { id: 'default', name: 'Original', css: [] });
  api.commands.add('themes.use-default', () => useTheme('default'), { label: '&Original', menu: MENU, checked: () => currentTheme() === 'default' });
  api.css('themes.css');
  loadOwn({ get: (id) => themes.get(id), current: currentTheme, use: useTheme, put, drop, preview });
  addLibrary(api, { list: () => [...themes.values()], current: currentTheme, use: useTheme });
  for (const kind of ['focus', 'blur']) window.addEventListener(kind, still);
  still();
  takeTiles();
  settle();
  extensionsStarted.then(() => { started = true; settle(); });
  api.onDispose(() => { for (const kind of ['focus', 'blur']) window.removeEventListener(kind, still); show(null); themes.clear(); items.clear(); });
}
