// Extensions > Themes Library: every theme on a card, in the window the
// Extensions Library and the Tools Library use (js/library.js). The picture is
// a small window in the theme's own colours, read from its stylesheet, so a
// theme needs nothing extra to be shown. New Theme, Copy, Edit and Delete are
// the user's own (own.js). Clicking a card puts the theme on and
// the library stays open. A theme's name, description and whether it is Core,
// Modded or Custom are its extension's.

import * as registry from '/js/registry.js';
import { el, makeCard, openWindow } from '/js/library.js';
import { isCore, backToOriginal } from '/js/extensions-library.js';
import { pendingOf, onReview } from '/js/review.js';
import { onOff } from '/js/library-state.js';
import { keep } from '/js/reload.js';
import { askAgent } from '/js/claude.js';
import { newTheme, copyTheme, editTheme, deleteTheme } from './own.js';
import { stripeOf, fullColours } from './skin.js';
import { patternUrl } from './patterns.js';

const FILTERS = [['all', 'All'], ['core', 'Core'], ['custom', 'Custom']];
const COLOUR = /^(#[0-9a-f]{3,8}|rgba?\([\d.,%\s/]+\))$/i;
let open = null, source = null;   // the window; index.js's { list, current, use }

// The custom properties a stylesheet sets on :root.
async function rootVars(href) {
  const out = {};
  try {
    const css = (await (await fetch(href)).text()).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, body] of css.matchAll(/:root[^{}]*\{([^}]*)\}/g)) {
      for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) out[name] = value.trim();
    }
  } catch (err) { console.error(`No colours from ${href}:`, err); }
  return out;
}

async function picture({ css, look, picture: own }) {
  const k = look && fullColours(look);
  const v = k ? { '--bg': k.panels, '--line': k.borders, '--text': k.text, '--accent': k.accent, '--canvas': k.canvas, '--stripe': `linear-gradient(${stripeOf(look).join()})` }
    : Object.assign({}, ...await Promise.all(['/styles.css', ...css].map(rootVars)));
  const behind = own?.url.startsWith('data:') ? own.url : look?.pattern ? patternUrl(look.pattern, k) : '';
  const c = (name, or) => (COLOUR.test(v[name] || '') ? v[name] : or);
  const bg = c('--bg', '#323232'), line = c('--line', '#1b1b1b'), text = c('--text', '#ddd'), accent = c('--accent', '#2f8cff');
  // A theme with a gradient of its own wears it along the top.
  const ramp = Object.values(v).find((x) => /^linear-gradient\(/.test(x) && (x.match(/#[0-9a-f]{6}\b/gi) || []).length > 2)?.match(/#[0-9a-f]{6}\b/gi) || [accent, accent];
  const stops = ramp.map((x, i) => `<stop offset="${i / (ramp.length - 1)}" stop-color="${x}"/>`).join('');
  const dots = [9, 14, 19, 24].map((y, i) => `<rect x="4" y="${y}" width="4" height="3" rx=".8" fill="${i === 1 ? accent : text}" fill-opacity="${i === 1 ? 1 : 0.65}"/>`).join('');
  const lines = [10, 15, 20, 28].map((y, i) => `<rect x="36" y="${y}" width="${[8, 6, 8, 5][i]}" height="1.8" rx=".9" fill="${text}" fill-opacity=".65"/>`).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g">${stops}</linearGradient><clipPath id="c"><rect x="1" y="4" width="46" height="40" rx="4"/></clipPath><clipPath id="s"><rect x="11" y="4" width="22" height="40"/></clipPath></defs>
<g clip-path="url(#c)"><rect width="48" height="48" fill="${bg}"/><rect x="11" y="4" width="22" height="40" fill="${c('--canvas', '#535353')}"/>${behind ? `<image href="${behind}" x="11" y="4" width="40" height="40" preserveAspectRatio="xMinYMin slice" clip-path="url(#s)"/>` : ''}<path d="M11 4v40M33 4v40" stroke="${line}"/><rect x="15" y="12" width="14" height="19" fill="#fff"/>${dots}${lines}<rect y="4" width="48" height="2.5" fill="url(#g)"/></g>
<rect x="1" y="4" width="46" height="40" rx="4" fill="none" stroke="${line}"/></svg>`)}`;
}

async function list() {
  const exts = new Map(((await window.bridge?.workspace?.extensions?.()) || []).map((e) => [e.id, e]));
  const all = await Promise.all(source.list().map(async (t) => {
    const e = t.owner && exts.get(t.owner);
    return {
      ...t, ext: e || null, core: !t.own && (!t.owner || !!(e && isCore(e))), modded: !!e?.forked, fix: !!e?.bugFix, picture: await picture(t),
      description: t.own ? '' : t.owner ? e?.description || '' : 'The app\'s own grey.', features: e?.features || [], pending: t.owner ? pendingOf(t.owner) : null,
    };
  }));
  return all.sort((a, b) => (a.core === b.core ? a.name.localeCompare(b.name) : a.core ? 1 : -1));
}

function focusPrompt(t) {
  if (t.own) return `Let's focus on themes. I made one called ${t.name} in the Themes Library: ${JSON.stringify(t.look)}. A theme can also be a small extension that requires themes and calls addTheme() with the same list (app/extensions/themes/index.js in the app's own folder says how). Look at how it works, then ask me what I'd like to do with mine.`;
  if (!t.ext) return 'Let\'s focus on themes. Original is the app\'s own look (app/styles.css in the app\'s own folder); a theme is a small extension of its own that requires themes and adds itself with addTheme() (app/extensions/themes/index.js). Look at how it works, then ask me what I\'d like a theme of my own to look like.';
  const where = t.core && !t.modded ? `ships with the app, at app/extensions/${t.owner}/ in the app's own folder (to change it, fork it into my workspace first with the extensions tool)` : `is in my workspace at extensions/${t.owner}/`;
  return `Let's focus on the ${t.name} theme. Its extension (id ${t.owner}) ${where}. Read its files, then tell me in a few lines what it looks like, and ask me what I'd like to do with it.`;
}

// The library steps aside while a theme is made, so the app can be seen.
async function aside(make) {
  const back = { query: open?.search.value, filter: open?.filter };
  open?.close();
  await make();
  openThemesLibrary(back);
}

function card(t) {
  const pic = el('img');
  pic.alt = '';
  pic.src = t.picture;
  const use = () => { source.use(t.id); open?.refresh(); };
  return makeCard({
    id: t.id, name: t.name, core: t.core, modded: t.modded, picture: pic,
    tags: [t.fix && ['Bug Fix', 'lib-fix'], t.pending && [t.pending === 'new' ? 'New' : 'Changed', 'lib-pending']].filter(Boolean),
    description: t.description, features: t.features, note: t.ext?.version ? `v${t.ext.version}` : '',
    inUse: source.current() === t.id, toggle: use, open: use,
    buttons: [
      t.own && ['Delete', () => deleteTheme(t.id).then(() => open?.refresh())],
      t.own && ['Edit', () => aside(() => editTheme(t.id))],
      (t.look || t.id === 'default') && ['Copy', () => aside(() => copyTheme(t.id))],
    ].filter(Boolean),
    back: () => backToOriginal(t.ext), focus: () => { open?.close(); askAgent(focusPrompt(t)); },
  });
}

export function openThemesLibrary(state = {}) {
  if (open) { open.search.focus(); return; }
  open = openWindow({
    command: 'themes.library', placeholder: 'Search themes', none: 'No themes match.', filters: FILTERS, load: list, add: ['New Theme', () => aside(newTheme)],
    passes: (t, filter) => filter === 'all' || (filter === 'core') === t.core,
    text: (t) => [t.name, t.id, t.description, ...t.features, t.core ? 'core' : 'custom', t.modded ? 'modded modified' : ''].join(' '),
    card,
    count: (all) => {
      const core = all.filter((t) => t.core).length;
      return `${all.length} themes: ${core} core, ${all.length - core} custom`;
    },
    closed: () => { open = null; },
  }, state);
}

export function addLibrary(api, themes) {
  source = themes;
  api.commands.add('themes.library', () => openThemesLibrary(), { label: 'Themes Library' });
  registry.menuItems.add('themes.library', { path: 'E&xtensions', label: 'T&hemes Library…', command: 'themes.library', top: true }, 'themes');
  window.bridge?.workspace?.onChanged?.(() => open?.refresh());
  onReview(() => open?.refresh());
  onOff(() => open?.refresh());
  // Open across a reload (going back to an original reloads the page).
  keep('themes-library', {
    save: () => (open ? { query: open.search.value, filter: open.filter } : null),
    restore: (s) => { if (s) openThemesLibrary(s); },
  });
  api.onDispose(() => open?.close());
}
