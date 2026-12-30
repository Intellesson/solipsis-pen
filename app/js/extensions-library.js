// Extensions > Extensions Library: every extension there is, shipped ones
// (Core, and Modded once the user has changed one) and the user's own
// (Custom) in containers of their own colours, to
// search and browse. Each card shows the extension's picture (its manifest's
// icon, or one made from its name), what it does (description and features),
// whether it is on, and Agent Focus, which hands it to the Agent Backdoor: the
// agent reads it and asks the user what they want to do with it.
//
// The list comes from the main process (workspace:extensions), the ones that
// are off included; whether one failed to start comes from the host. Turning
// one on or off reloads the page keeping the work, and the library opens
// again where it was. The window and the cards are library.js's, shared with
// the Tools Library (tools-library.js).

import * as registry from './registry.js';
import { extensionStatus } from './extensions.js';
import { pendingOf } from './review.js';
import { confirm, notify } from './dialog.js';
import { keep } from './reload.js';
import { askAgent } from './claude.js';
import { el, makeCard, openWindow } from './library.js';
import { onOff } from './library-state.js';

const FILTERS = [['all', 'All'], ['core', 'Core'], ['custom', 'Custom'], ['on', 'On'], ['off', 'Off']];
let open = null;   // the window (library.js), while it is open

// An icon drawn in currentColor has no colour to take in an <img> and came out
// black, as if it were inactive: it gets the light one the others are drawn in.
const LIGHT = '#dce6f5', SVG_DATA = 'data:image/svg+xml;base64,';
function lightIcon(url) {
  if (!url?.startsWith(SVG_DATA)) return url;
  try { return SVG_DATA + btoa(atob(url.slice(SVG_DATA.length)).replace(/currentColor/gi, LIGHT)); } catch { return url; }
}
// A picture for an extension that brings none: its initials on a colour taken
// from its id, so the same extension always looks the same.
function madeIcon(e) {
  let h = 0;
  for (const c of e.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360, hue2 = (hue + 40) % 360;
  const words = String(e.name || e.id).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 46%)"/><stop offset="1" stop-color="hsl(${hue2} 60% 32%)"/></linearGradient></defs><rect width="48" height="48" rx="10" fill="url(#g)"/><text x="24" y="30.5" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="17" font-weight="600" fill="#fff">${letters.replace(/[<&]/g, '')}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// A shipped extension the user changed (a copy in the workspace in its place)
// is still Core, marked Modded, in a colour of its own, and Bug Fix as well
// when the agent that changed it says it repaired something.
export const isCore = (e) => e.source === 'base' || e.forked;
// What it is for: its category, and for a medium that others belong to, its
// own name too, so it is found with them.
const groupsOf = (e, all) => [e.category, all.some((x) => x.medium === e.id) && e.name].filter(Boolean);

// Sets: one of the user's own that others of theirs need, with all of those.
// [[ids, that one first]].
export function setsOf(all) {
  const own = new Map(all.filter((e) => e.source === 'workspace' && !e.error).map((e) => [e.id, e]));
  const needs = (e, id, seen = new Set()) => !!e.requires?.some((r) => r === id || (own.has(r) && !seen.has(r) && needs(own.get(r), id, seen.add(r))));
  return [...own.values()].filter((e) => !e.requires?.some((r) => own.has(r)))
    .map((e) => [e.id, ...[...own.values()].filter((x) => needs(x, e.id)).map((x) => x.id)]).filter((ids) => ids.length > 1);
}
// The Extension Sharing extension's window over the library, with these ticked.
const canExport = () => registry.commands.has('extensions.export');
const exportOf = (ids) => () => registry.commands.get('extensions.export').run(ids);
// By a heading most of a set is under: the whole set.
function setBeside(name, all) {
  const under = all.filter((e) => (e.groups || [e.category])[0] === name).map((e) => e.id);
  const sets = canExport() ? setsOf(all).filter((ids) => ids.filter((id) => under.includes(id)).length > 1) : [];
  return sets.length === 1 ? ['Export Set…', exportOf(sets[0])] : null;
}

async function list() {
  const all = (await window.bridge?.workspace?.extensions?.()) || [];
  const running = new Map(extensionStatus().map((s) => [s.id, s]));
  return all.map((e) => {
    const r = running.get(e.id);
    const failed = e.error || (r?.status === 'failed' ? r.error || 'it failed to start' : null);
    return { ...e, failed, groups: groupsOf(e, all) };
  }).sort((a, b) => (isCore(a) === isCore(b) ? String(a.name).localeCompare(String(b.name)) : isCore(a) ? 1 : -1));
}

// Turning one off also turns off what requires it, so the user is told first.
async function toggle(e, all) {
  const ws = window.bridge?.workspace;
  if (!ws) return;
  if (!e.disabled) {
    const needing = all.filter((x) => !x.disabled && x.requires?.includes(e.id));
    if (needing.length) {
      const names = needing.map((x) => x.name).join(', ');
      const ok = await confirm(`Turn off ${e.name}?`, { detail: `${names} ${needing.length > 1 ? 'need' : 'needs'} it, and won't start without it.`, ok: 'Turn Off' });
      if (!ok) return;
    }
  }
  const r = await ws.extension(e.disabled ? 'enable' : 'disable', e.id);
  if (r && r.ok === false) notify(r.message || `Couldn't turn ${e.name} ${e.disabled ? 'on' : 'off'}.`);
}

// A modded core extension as it was shipped (with the app's updates), the mod
// staying in Versions.
export async function backToOriginal(e) {
  if (!(await confirm(`Go back to the original ${e.name}?`, { detail: 'Changes made with Agent Backdoor stay in Versions.', ok: 'Back to Original' }))) return;
  const r = await window.bridge?.workspace?.extension('original', e.id);
  if (r && r.ok === false) notify(r.message || `Couldn't go back to the original ${e.name}.`);
}

function focusPrompt(e) {
  const where = e.forked
    ? `It ships with the app, and I have changed it: my copy is in my workspace at extensions/${e.id}/ (the app's original is at app/extensions/${e.id}/ in the app's own folder).`
    : isCore(e)
    ? `It ships with the app, at app/extensions/${e.id}/ in the app's own folder (to change it, fork it into my workspace first with the extensions tool).`
    : e.source === 'added'
    ? `It is mine, though it lies in the app's own folder at app/extensions/${e.id}/ (to change it, fork it into my workspace first with the extensions tool).`
    : `It is mine, in my workspace at extensions/${e.id}/.`;
  return `Let's focus on the ${e.name} extension (id ${e.id}). ${where} Read its files and get to know what it does and how, then tell me in a few lines what it is, and ask me what I'd like to do with it.`;
}

function card(e, all) {
  const pic = el('img');
  pic.alt = '';
  pic.src = lightIcon(e.icon) || madeIcon(e);
  pic.addEventListener('error', () => { pic.src = madeIcon(e); }, { once: true });
  const failed = e.failed && !e.disabled ? e.failed : '', pending = pendingOf(e.id);
  const needs = (e.requires || []).map((id) => all.find((x) => x.id === id)?.name || id);
  return makeCard({
    id: e.id, name: e.name, core: isCore(e), modded: e.forked, off: e.disabled, picture: pic,
    tags: [
      e.agent && ['Agent Exclusive'], e.bugFix && ['Bug Fix', 'lib-fix'],
      e.imported && [e.imported.checked === 'library' ? 'From the Library' : 'Imported'], e.imported && !['clear', 'library'].includes(e.imported.checked) && [e.imported.checked === 'none' ? 'Not Checked' : 'Check Found Problems', 'lib-failed'],
      pending && [pending === 'new' ? 'New' : 'Changed', 'lib-pending'], failed && ['Failed', 'lib-failed'],
    ].filter(Boolean),
    about: e.category, description: e.description, features: e.features, error: failed, needs: needs.length ? `Needs ${needs.join(', ')}` : '',
    note: [e.version && `v${e.version}`, e.author].filter(Boolean).join(' · '),
    buttons: [
      ...(e.source === 'workspace' && !e.error && canExport() ? [['Export…', exportOf([e.id])], ...setsOf(all).filter((ids) => ids[0] === e.id).map((ids) => ['Export Set…', exportOf(ids)])] : []),
      // The Write Extensions extension's: one that failed too, to put it right.
      ...(registry.commands.has('extensions.code') ? [['Code', () => registry.commands.get('extensions.code').run(e)]] : []),
    ],
    toggle: () => toggle(e, all), back: () => backToOriginal(e),
    focus: () => { close(); askAgent(focusPrompt(e)); },
    // The library closes and what the extension adds opens.
    open: () => openExtension(e, all),
  });
}

// Its panel opens, floating, whatever medium the document is in (the user: if
// it is no use there, they can try it and change it); else its tool is picked,
// else where it is in the menus is said in the status bar.
async function openExtension(e, all) {
  const c = registry.contributions(e.id);
  close();
  if (registry.foreign(e.id)) {
    // What it needs of the same medium comes with it.
    const needs = new Set(), add = (id) => { for (const r of all.find((x) => x.id === id)?.requires || []) if (!needs.has(r)) { needs.add(r); add(r); } };
    add(e.id);
    registry.lend(e.id, [...needs], { passing: !c.panels?.length });
    await new Promise((done) => setTimeout(done));   // the dock makes its panel
  }
  if (c.panels?.length) {
    const { floatPanel } = await import('./dock.js');
    floatPanel(c.panels[0]);
    return;
  }
  if (c.tools?.length) {
    const { chooseTool } = await import('./toolbar.js');
    if (chooseTool(c.tools[0])) return;
  }
  // A medium named after its extension, such as Page Previews.
  if (registry.commands.has(`mode.${e.id}`)) {
    const { run } = await import('./commands.js');
    run(`mode.${e.id}`);
    return;
  }
  const { flash } = await import('./editor.js');
  const words = (t) => String(t).replace(/&&/g, '\0').replace(/&/g, '').replace(/\0/g, '&');
  const item = (c['menu items'] || []).map((id) => registry.menuItems.get(id)).find((m) => m?.path);
  if (item) flash(`${e.name}: ${words(item.path).split('/').join(' > ')}`);
  else if (c.formats?.length) flash(`${e.name}: File > Open, File > Export`);
  else if (document.querySelector(`#claude [data-ext="${CSS.escape(e.id)}"]`)) (await import('./claude.js')).toggleBackdoor(true);   // a button in its prompt box
  else flash(`${e.name} has nothing to open.`);
}

const close = () => open?.close();

export function openLibrary(state = {}) {
  if (open) { open.search.focus(); return; }
  open = openWindow({
    command: 'extensions.library', placeholder: 'Search extensions', none: 'No extensions match.', filters: FILTERS, load: list,
    passes: (e, filter) => !((filter === 'core' && !isCore(e)) || (filter === 'custom' && isCore(e))
      || (filter === 'on' && e.disabled) || (filter === 'off' && !e.disabled)),
    text: (e) => [e.name, e.id, e.description, ...(e.features || []), isCore(e) ? 'core' : 'custom', e.forked ? 'modded modified' : '', ...e.groups, e.agent ? 'agent exclusive' : '', e.imported ? 'imported' : '', e.bugFix ? 'bug fix bugfix' : ''].join(' '),
    card, beside: setBeside, groups: (e) => e.groups,
    count: (all) => {
      const core = all.filter(isCore).length;
      return `${all.length} extensions: ${core} core, ${all.length - core} custom, ${all.filter((e) => e.disabled).length} off`;
    },
    closed: () => { open = null; },
  }, state);
}

// An extension added, changed or removed while it is open.
window.bridge?.workspace?.onChanged?.(() => open?.refresh?.());
onOff(() => open?.refresh());

// Open across a reload (turning an extension on or off reloads the page).
keep('extensions-library', {
  save: () => (open ? { query: open.search.value, filter: open.filter, group: open.group } : null),
  restore: (s) => { if (s) openLibrary(s); },
});

registry.commands.add('extensions.library', { run: () => openLibrary(), label: 'Extensions Library' }, 'core');
registry.menuItems.add('extensions.library', { path: 'E&xtensions', label: 'Extensions &Library…', command: 'extensions.library', top: true }, 'core');
