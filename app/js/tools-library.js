// Extensions > Tools Library: everything the app can do that isn't an
// extension, as the Extensions Library shows those: the tools (an extension's
// too), the panels and the functions in the menus (library-parts.js). Each card
// has the icon the toolbar or the dock draws, what it is for, whether it is
// Core, Modded or Custom, a switch (library-state.js) and Agent Focus.
//
// A part is changed through copies of its files in the workspace (app/…, the
// workspace:part actions in main.js), so a change is reviewed, kept as a
// version, merged with updates and taken back like any other. A tool that an
// extension adds is changed, and goes back, as that extension does.

import * as registry from './registry.js';
import { PARTS, partOf, backWith } from './library-parts.js';
import { isOff, setOff, onOff, readModded, moddedNow } from './library-state.js';
import { el, makeCard, openWindow } from './library.js';
import { isCore, backToOriginal } from './extensions-library.js';
import { pendingOf, onReview } from './review.js';
import { confirm, notify } from './dialog.js';
import { keep } from './reload.js';
import { askAgent } from './claude.js';
import { flash } from './editor.js';

const FILTERS = [['all', 'All'], ['tool', 'Tools'], ['panel', 'Panels'], ['function', 'Functions'], ['core', 'Core'], ['custom', 'Custom'], ['on', 'On'], ['off', 'Off']];
// Every tool is, for now (the user, 2026-12-23).
const isBeta = (p) => p.kind === 'tool';
const KINDS = { tool: 'Tool', panel: 'Panel', function: 'Function' };
let open = null;

// Every part as it is now: { ...part, name, icon, shortcut, core, modded, fix,
// off, ext (the extension a tool comes from), pending }.
export async function parts() {
  const [{ TOOLS }, dock, exts, modded] = await Promise.all([
    import('./toolbar.js'), import('./dock.js'), window.bridge?.workspace?.extensions?.() || [], readModded(),
  ]);
  const byId = new Map((exts || []).map((e) => [e.id, e])), out = [];
  const own = (p, more) => out.push({ ...p, core: true, modded: modded.has(p.id), fix: !!modded.get(p.id)?.fix, off: isOff(p.id), ext: null, pending: pendingOf(p.id), ...more });
  for (const [id, t] of registry.tools.entries()) {
    const [name, shortcut, icon] = TOOLS[id], owner = registry.tools.ownerOf(id), known = partOf(`tool:${id}`);
    if (owner === 'core') { own(known || { id: `tool:${id}`, kind: 'tool', tool: id, files: [], description: '', features: [] }, { name, shortcut, icon }); continue; }
    const e = byId.get(owner) || { id: owner, name: owner };
    out.push({
      id: `tool:${id}`, kind: 'tool', tool: id, files: [], fixed: !!known?.fixed, name, shortcut, icon,
      description: t.description || known?.description || e.description || '', features: t.features || known?.features || [],
      core: isCore(e), modded: !!e.forked, fix: !!e.bugFix, off: isOff(`tool:${id}`), ext: e, pending: pendingOf(owner),
    });
  }
  for (const p of PARTS) {
    if (p.kind === 'panel') own(p, { name: dock.panelName(p.panel), icon: dock.panelIcon(p.panel) });
    else if (p.kind === 'function') own(p, {});
  }
  return out.sort((a, b) => (a.core === b.core ? a.name.localeCompare(b.name) : a.core ? 1 : -1));
}

// The icon as the toolbar and the dock draw it. An id in it (a gradient's) is
// made this picture's own, or it would point into another one.
let drawn = 0;
function picture(p) {
  const n = ++drawn, d = el('div', 'lib-svg');
  d.innerHTML = `<svg viewBox="0 0 24 24">${String(p.icon || '').replace(/\bid="([^"]+)"/g, `id="$1-l${n}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-l${n})`)}</svg>`;
  return d;
}

function where(p) {
  if (p.ext) {
    if (p.ext.forked) return `It comes from the ${p.ext.name} extension (id ${p.ext.id}), which ships with the app and which I have changed: my copy is in my workspace at extensions/${p.ext.id}/.`;
    if (p.ext.source === 'workspace') return `It comes from my own extension ${p.ext.name}, in my workspace at extensions/${p.ext.id}/.`;
    return `It comes from the ${p.ext.name} extension, at app/extensions/${p.ext.id}/ in the app's own folder (to change it, fork it into my workspace first with the extensions tool).`;
  }
  const files = p.files.map((f) => `app/${f}`).join(', '), mine = moddedNow().get(p.id)?.files;
  if (mine) return `It is built into the app, and I have changed it: my copy is in my workspace at ${mine.map((f) => `app/${f}`).join(', ')} (it lives in ${files} in the app's own folder).`;
  return `It is built into the app, in ${files} in the app's own folder (to change it, call the library tool's change action with this id first, which copies its file into my workspace).`;
}
const focusPrompt = (p) => `Let's focus on ${/ (Tool|Library)$/.test(p.name) ? 'the ' : ''}${p.name} (${p.id} in the Tools Library). ${where(p)} Read its files and get to know what it does and how, then tell me in a few lines what it is, and ask me what I'd like to do with it.`;

const nameOf = (id, all) => all.find((p) => p.id === id)?.name || id;

// A modded part as it was shipped, its mod staying in Versions. Parts modded in
// the same file go back with it, so they are named first.
async function goBack(p, all) {
  if (p.ext) return backToOriginal(p.ext);
  const { others } = backWith(p.id, moddedNow()), also = others.map((id) => nameOf(id, all));
  const detail = [also.length && `${also.join(', ')} ${also.length > 1 ? 'go' : 'goes'} back too: changed in the same file.`, 'Changes made with Agent Backdoor stay in Versions.'].filter(Boolean).join('\n');
  if (!(await confirm(`Go back to the original ${p.name}?`, { detail, ok: 'Back to Original' }))) return;
  const r = await original(p.id, p.name);
  if (!r.ok) notify(r.message);
}
async function original(id, name) {
  const { files, others } = backWith(id, moddedNow());
  if (!files.length) return { ok: false, message: `${name} isn't modded.` };
  return (await window.bridge?.workspace?.part?.('original', { id, name, files, ids: [id, ...others] })) || { ok: false, message: `Couldn't go back to the original ${name}.` };
}

const card = (p, all) => makeCard({
  id: p.id, name: p.name, core: p.core, modded: p.modded, off: p.off, picture: picture(p),
  tags: [[KINDS[p.kind]], isBeta(p) && ['Beta', 'lib-beta'], p.fix && ['Bug Fix', 'lib-fix'], p.pending && [p.pending === 'new' && !p.core ? 'New' : 'Changed', 'lib-pending']].filter(Boolean),
  description: p.description, features: p.features, note: [p.shortcut, p.ext?.name].filter(Boolean).join(' · '), fixed: p.fixed,
  toggle: () => setOff(p.id, !p.off), back: () => goBack(p, all),
  focus: () => { close(); askAgent(focusPrompt(p)); },
  open: () => openPart(p),
});

// A tool is picked, a panel opened; where a function is in the menus is said
// in the status bar.
async function openPart(p) {
  close();
  if (p.kind === 'tool') { (await import('./toolbar.js')).chooseTool(p.tool); return; }
  if (p.kind === 'panel') { (await import('./dock.js')).showPanel(p.panel); return; }
  const { menuPath } = await import('./menus.js');
  const at = p.commands.map(menuPath).find(Boolean) || p.features[0];
  flash(at ? `${p.name}: ${at}` : p.name);
}

const close = () => open?.close();

export function openToolsLibrary(state = {}) {
  if (open) { open.search.focus(); return; }
  open = openWindow({
    command: 'tools.library', placeholder: 'Search tools', none: 'No tools match.', filters: FILTERS, load: parts,
    passes: (p, filter) => filter === 'all' || p.kind === filter || (filter === 'core' && p.core) || (filter === 'custom' && !p.core) || (filter === 'on' && !p.off) || (filter === 'off' && p.off),
    text: (p) => [p.name, p.id, p.description, ...(p.features || []), p.shortcut, p.ext?.name, p.kind, p.core ? 'core' : 'custom', p.modded ? 'modded modified' : '', p.fix ? 'bug fix bugfix' : '', isBeta(p) ? 'beta' : ''].join(' '),
    card,
    count: (all) => {
      const n = (kind) => all.filter((p) => p.kind === kind).length, core = all.filter((p) => p.core).length;
      return `${n('tool')} tools, ${n('panel')} panels, ${n('function')} functions: ${core} core, ${all.length - core} custom, ${all.filter((p) => p.off).length} off`;
    },
    closed: () => { open = null; },
  }, state);
}

// The agents' library tool (claude-tools.js).
export async function libraryAction({ action = 'list', id, find, file } = {}) {
  const all = await parts();
  if (action === 'list') {
    const q = String(find || '').toLowerCase().split(/\s+/).filter(Boolean);
    const some = all.filter((p) => q.every((w) => `${p.id} ${p.name} ${p.description}`.toLowerCase().includes(w)));
    return some.map((p) => {
      const notes = [p.core ? 'core' : 'custom', p.modded && 'modded', p.fix && 'tagged Bug Fix', p.off && 'turned off', p.pending && 'waiting for the user to accept it', p.fixed && 'can\'t be turned off'].filter(Boolean);
      const at = p.ext ? `the ${p.ext.id} extension` : p.files.map((f) => `app/${f}`).join(', ');
      return `- ${p.id} (${p.name}): ${notes.join(', ')}; in ${at}. ${p.description}`;
    }).join('\n') || 'Nothing in the Tools Library matches.';
  }
  const p = all.find((x) => x.id === id);
  if (!p) throw new Error(`${id ? `Nothing in the Tools Library is called ${id}` : `${action} needs an id`}: list gives the ids (tool:curvature, panel:pathfinder, function:group).`);
  if (action === 'off' || action === 'on') {
    if (p.fixed) throw new Error(`${p.name} can't be turned off.`);
    if (p.id === 'function:backdoor') throw new Error('Only the user turns Agent Backdoor off, in the Tools Library.');
    return setOff(p.id, action === 'off') ? `Turned ${action} ${p.name}.` : `${p.name} was already ${action}.`;
  }
  if (p.ext) throw new Error(`${p.name} comes from the ${p.ext.id} extension: use the extensions tool on ${p.ext.id}.`);
  if (action === 'original') {
    const { others } = backWith(p.id, moddedNow()), r = await original(p.id, p.name);
    if (!r.ok) throw new Error(r.message);
    return r.message + (others.length ? ` ${others.map((x) => nameOf(x, all)).join(', ')} went back too, having been changed in the same file.` : '');
  }
  const r = await window.bridge?.workspace?.part?.(action, { id: p.id, name: p.name, files: p.files, file });
  if (!r?.ok) throw new Error(r?.message || 'That did not work.');
  readModded();
  const shared = action === 'change' ? PARTS.filter((x) => x.id !== p.id && x.files[0] === r.file).map((x) => nameOf(x.id, all)) : [];
  return r.message + (shared.length ? ` The file also holds ${shared.join(', ')}: leave those as they are.` : '');
}

window.bridge?.workspace?.onChanged?.(() => open?.refresh());
onReview(() => open?.refresh());
onOff(() => open?.refresh());

// Open across a reload (going back to an original reloads the page).
keep('tools-library', {
  save: () => (open ? { query: open.search.value, filter: open.filter } : null),
  restore: (s) => { if (s) openToolsLibrary(s); },
});

registry.commands.add('tools.library', { run: () => openToolsLibrary(), label: 'Tools Library' }, 'core');
registry.menuItems.add('tools.library', { path: 'E&xtensions', label: '&Tools Library…', command: 'tools.library', top: true }, 'core');
