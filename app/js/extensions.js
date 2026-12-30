// The extension host. Each extension (electron/extensions.js lists them, in
// order) is a module whose activate(api) adds what it brings through the api
// below; everything it adds is tagged with its id in the registries
// (registry.js), so turning it off, or its failing to start, takes all of it
// back. An extension may also import any of the app's modules directly
// ('/js/editor.js' and so on): the api is the tidy way in, not the only one.
//
// One extension failing never stops the others or the app: its error is kept
// for the Extensions panel and the agents (extensionStatus()).

import * as registry from './registry.js';
import { ed, changed, checkpoint, onChange, selectedObjects } from './editor.js';
import { run, commandIds } from './commands.js';
import { togglePanel, showPanel, closePanel, isOpen } from './dock.js';
import { houseSheet, housedOne } from './house-style.js';
import { controls, settings } from './setting-rows.js';
import { ID } from './brand.js';
import { agentNames } from './claude-tools.js';

export const API_VERSION = 1;

const NAME = /^[a-z][a-z0-9-]{0,60}$/;
const COMMAND = /^[\w.:-]{1,100}$/;
const EXT = /^[a-z0-9]{1,12}$/;
const state = new Map();     // id -> { manifest, status: 'active' | 'failed' | 'off', error?, module? }
const cleanups = new Map();  // id -> [functions to run when it goes]

function need(ok, what) { if (!ok) throw new Error(what); }
const later = (owner, fn) => { if (!cleanups.has(owner)) cleanups.set(owner, []); cleanups.get(owner).push(fn); return fn; };

// What an extension is handed. owner: its id.
function makeApi(manifest) {
  const owner = manifest.id, house = housedOne(manifest);
  // A mount() whose body gets the app's look for what the extension leaves unsaid.
  const looked = (mount) => (house && mount ? function (body, ...more) { body.classList.add('ext-ui'); return mount.call(this, body, ...more); } : mount);
  const tools = {
    // { id, name, shortcut?, icon?, slot?, description?, features? (its card in the Tools Library), handlers: { down, move, up, hover?, key?, activate?, deactivate?, options?, cursor? } }
    add(t) {
      need(NAME.test(t?.id), `tools.add: "${t?.id}" won't do as a tool id`);
      need(t.handlers && typeof t.handlers.down === 'function', `tools.add: the ${t.id} tool needs handlers with down(), move() and up()`);
      const handlers = { move() {}, up() {}, ...t.handlers };
      return registry.tools.add(t.id, { name: t.name || t.id, shortcut: t.shortcut || '', icon: t.icon || '', slot: t.slot, handlers,
        ...(t.description && { description: String(t.description) }), ...(Array.isArray(t.features) && { features: t.features.map(String).slice(0, 8) }) }, owner);
    },
  };
  const commands = {
    // id, run(), { label, menu: 'Object/My Things', accelerator, before, after,
    // separator, checked(), enabled(), dialog, offer(), panel }. dialog: it opens a
    // dialog, so an agent's run_command doesn't wait for it. offer(): while it
    // says yes, the command is offered for the selection (the canvas's
    // right-click menu, Properties' Quick Actions) under its label. panel:
    // 'pages' puts it in the Artboards panel's menu (the Pages panel's in
    // Print Pages), greyed while enabled() says no.
    add(id, fn, opts = {}) {
      need(COMMAND.test(id), `commands.add: "${id}" won't do as a command id`);
      need(typeof fn === 'function', `commands.add: ${id} needs a function to run`);
      need(opts.offer === undefined || typeof opts.offer === 'function', `commands.add: ${id}'s offer must be a function`);
      const offs = [registry.commands.add(id, { run: fn, label: opts.label, ...(opts.dialog && { dialog: true }), ...(opts.offer && { offer: opts.offer }), ...(opts.panel && { panels: [String(opts.panel)], enabled: opts.enabled }) }, owner)];
      if (opts.menu) {
        offs.push(registry.menuItems.add(id, {
          path: String(opts.menu), label: String(opts.label || id), command: id,
          accelerator: opts.accelerator, before: opts.before, after: opts.after, separator: !!opts.separator, at: opts.at,
          checked: opts.checked, enabled: opts.enabled,
        }, owner));
      }
      return () => offs.forEach((off) => off());
    },
    run: (id) => run(id),
    ids: () => commandIds(),
  };
  const menus = {
    // Puts a command (its own or the app's) in the menu bar: { path, label,
    // command, accelerator, before, after, separator, at, checked(), enabled() }.
    // at: where a submenu the path makes goes, after the item with that id
    // (for a new top-level menu, after the menu with that label, as 'Type').
    add(it) {
      need(it?.path && it.label && COMMAND.test(it.command || ''), 'menus.add: needs a path, a label and a command');
      return registry.menuItems.add(`${owner}:${it.command}:${it.path}`, { ...it, path: String(it.path), label: String(it.label) }, owner);
    },
  };
  const formats = {
    // A file format: { id, name, exts, order?, open?, place?, save?, export? }
    // (formats.js lists the parts). export.run becomes command file.export-<id>.
    add(f) {
      need(NAME.test(f?.id), `formats.add: "${f?.id}" won't do as a format id`);
      need(typeof f.name === 'string' && f.name && Array.isArray(f.exts) && f.exts.length && f.exts.every((e) => EXT.test(e)), `formats.add: the ${f.id} format needs a name and extensions (lowercase letters and digits)`);
      need(!f.open || (typeof f.open.sniff === 'function' && typeof f.open.read === 'function'), `formats.add: the ${f.id} format's open needs sniff(head, ext) and read(bytes, ctx)`);
      need(!f.save || typeof f.save.write === 'function', `formats.add: the ${f.id} format's save needs write(path, opts)`);
      need(!f.export || (f.export.label && typeof f.export.run === 'function'), `formats.add: the ${f.id} format's export needs a label and run()`);
      const offs = [registry.formats.add(f.id, { ...f, exts: [...f.exts] }, owner)];
      if (f.export) offs.push(registry.commands.add(`file.export-${f.id}`, { run: f.export.run, label: f.export.label }, owner));
      return () => offs.forEach((off) => off());
    },
    // Runs after any format reads a file: async (art, { format, name, purpose })
    // => …, which may change art or give it ext (extension data for the
    // document). A format can leave more for it (the .ai reader's art.native).
    onRead(id, fn) {
      need(NAME.test(id) && typeof fn === 'function', 'formats.onRead: needs an id and a function');
      return registry.readHooks.add(`${owner}:${id}`, fn, owner);
    },
    // While a file is being opened: { start(opening), pressure(opening),
    // document(doc, opening) }, each optional and awaited. start comes before it
    // is read, pressure when memory runs short meanwhile, document when it has
    // been read but not yet shown; document may change doc, and returns true
    // if it did, which makes it an untitled copy with unsaved changes.
    // opening is { name, size, maxPpi }; setting maxPpi has readers keep
    // pictures no finer than that.
    onOpen(id, hook) {
      need(NAME.test(id) && ['before', 'start', 'pressure', 'document', 'opened'].some((k) => typeof hook?.[k] === 'function'), 'formats.onOpen: needs an id and before, start, pressure, document or opened');
      return registry.openHooks.add(`${owner}:${id}`, hook, owner);
    },
  };
  const panels = {
    // { id, name, label?, icon?, key?, group?, after?, fill?, mount(body), render?(), menu?() }
    // label: the Window menu's, with an & before its shortcut letter; window:
    // a submenu of Window to list it in instead ('Type'). fill:
    // the body has no padding and fills the flyout, which is as tall as a list's.
    add(p) {
      need(NAME.test(p?.id), `panels.add: "${p?.id}" won't do as a panel id`);
      need(typeof p.mount === 'function', `panels.add: the ${p.id} panel needs mount(body)`);
      const offs = [
        registry.panels.add(p.id, { name: p.name || p.id, label: p.label, icon: p.icon || '', key: p.key, group: p.group, after: p.after, fill: !!p.fill, remember: p.remember !== false, mount: looked(p.mount), render: p.render, menu: p.menu, ...(p.window && { window: String(p.window) }) }, owner),
        registry.commands.add(`window.${p.id}`, { run: () => togglePanel(p.id) }, owner),
      ];
      return () => offs.forEach((off) => off());
    },
    show: showPanel, close: closePanel, toggle: togglePanel, isOpen,
  };
  const properties = {
    // { id, title, when(kind, objects), mount(body), render?(kind, objects) }
    add(sec) {
      need(NAME.test(sec?.id), `properties.add: "${sec?.id}" won't do as a section id`);
      need(typeof sec.when === 'function', `properties.add: the ${sec.id} section needs when(kind, objects)`);
      return registry.sections.add(sec.id, { ...sec, mount: looked(sec.mount) }, owner);
    },
  };
  const doc = {
    // Claims obj.ext[key], looks[g].ext[key] and doc.ext[key]: clean(value)
    // returns what to keep from a file, or undefined to drop it. For doc.ext
    // it is clean(value, doc), with the document as cleaned so far (its layers
    // and objects), to drop what refers to objects that are gone.
    extend(key, clean) {
      need(NAME.test(key), `doc.extend: "${key}" won't do as a data key`);
      need(typeof clean === 'function', `doc.extend: ${key} needs a clean(value) function`);
      return registry.docData.add(key, clean, owner);
    },
    // A mode a document can be in, beyond plain artboards, as Print Pages is:
    // { id, name, is(doc), …hooks } (the hooks are listed in boards.js). It
    // shows in Extensions > Mode.
    mode(def) {
      need(NAME.test(def?.id), `doc.mode: "${def?.id}" won't do as a mode id`);
      need(typeof def.is === 'function', `doc.mode: the ${def.id} mode needs is(doc)`);
      const off = registry.modes.add(def.id, def, owner);
      changed('selection');
      return () => { off(); changed('selection'); };
    },
  };
  const render = {
    // Draws objects carrying obj.ext[key]: (obj, { d, extra, shared }) => SVG markup, or null to draw it as usual.
    // opts.art(obj): the same as plain objects (paths), or null, for what can't
    // take markup: .ai files and Expand Appearance (markup.js extensionArt()).
    object(key, fn, opts = {}) {
      need(NAME.test(key) && typeof fn === 'function', `render.object: needs a data key and a function`);
      need(!opts.art || typeof opts.art === 'function', `render.object: ${key}'s art must be a function`);
      const offs = [registry.objectRenderers.add(key, fn, owner)];
      if (opts.art) offs.push(registry.objectArts.add(key, opts.art, owner));
      return () => offs.forEach((off) => off());
    },
    // Wraps objects carrying obj.ext[key] (and groups whose look carries
    // looks[g].ext[key]) without changing how they are drawn: { wrap?(target,
    // ctx) -> { defs, attrs } or null, shape?(obj) -> obj, lost?(target) ->
    // [names] }. wrap's attrs go on a <g> around the markup (a filter, a mask),
    // after its defs; ctx is { obj } or { group, look }, with items (the
    // objects inside, for bounds). shape gives the object with other outlines,
    // drawn and given to .ai and Expand Appearance but never stored. lost says
    // what .ai's native data leaves out (markup.js leftOut()).
    wrap(key, def) {
      need(NAME.test(key) && def && typeof def === 'object', 'render.wrap: needs a data key and { wrap, shape }');
      for (const k of ['wrap', 'shape', 'lost']) need(def[k] === undefined || typeof def[k] === 'function', `render.wrap: ${key}'s ${k} must be a function`);
      const off = registry.objectWrappers.add(key, { wrap: def.wrap, shape: def.shape, lost: def.lost }, owner);
      changed();
      return () => { off(); changed(); };
    },
    // How obj.ext[key] follows the object's transforms: (value, m) => new
    // value (transformObject in geometry.js), as a pattern's tiles do.
    transform(key, fn) {
      need(NAME.test(key) && typeof fn === 'function', 'render.transform: needs a data key and a function');
      return registry.objectTransforms.add(key, fn, owner);
    },
    // Draws over the artwork each frame: () => screen-space markup, or { doc, screen }.
    overlay(id, fn) {
      need(NAME.test(id) && typeof fn === 'function', `render.overlay: needs an id and a function`);
      return registry.overlays.add(`${owner}:${id}`, fn, owner);
    },
    // A layer of its own over the artwork on the canvas, in <g id="<id>">:
    // { id, items() -> [{ key, html }] (document-space markup, one piece per
    // key, redrawn when the document or its style changes), live?() (drawn
    // every frame while it says so), pickable?(), marks?() -> [{ cls, x, y,
    // w, h }] (boxes drawn over the canvas), gesture? }. An element in an
    // item's markup with data-pick="<key>" can be picked by the Selection
    // tool, which hands the press to gesture: { down(p, dbl), move(p), up(p),
    // key(e) -> true if it took the key, drop() }; p.pick is { layer, key }.
    layer(def) {
      need(NAME.test(def?.id) && typeof def.items === 'function', 'render.layer: needs an id and items()');
      return registry.canvasLayers.add(def.id, def, owner);
    },
    // Markup over a board's artwork in every export (SVG, PNG, PDF, print,
    // thumbnails), in a group named after it: { id, name, draw(doc, board) ->
    // markup, art?(art, doc) -> art with the same as plain objects, for .ai }.
    // board.sheet lists the boards of a spread; a box that is no board (an
    // asset) has no id. under: true draws it beneath the artwork instead.
    exportLayer(def) {
      need(NAME.test(def?.id) && typeof def.draw === 'function', 'render.exportLayer: needs an id and draw(doc, board)');
      return registry.exportLayers.add(`${owner}:${def.id}`, { name: String(def.name || def.id), draw: def.draw, art: def.art, under: !!def.under }, owner);
    },
    // Where artwork may show, on the canvas and in every export:
    // { clips(doc, board) -> Map(object or group id -> path data, or null for
    // not at all), lost?(doc) } (registry.js artClips).
    clip(id, def) {
      need(NAME.test(id) && typeof def?.clips === 'function', 'render.clip: needs an id and { clips }');
      const off = registry.artClips.add(id, { clips: def.clips, lost: def.lost }, owner);
      changed();
      return () => { off(); changed(); };
    },
    // Something every export waits for first (fonts loading): async (doc) => ….
    ready(id, fn) {
      need(NAME.test(id) && typeof fn === 'function', 'render.ready: needs an id and a function');
      return registry.readyHooks.add(`${owner}:${id}`, fn, owner);
    },
  };
  const agent = {
    // { name, description, input_schema, kind: 'read' | 'view' | 'edit' | 'outward' | 'script', run(input), label?(input) }
    tool(def) {
      need(/^[a-z][a-z0-9_]{1,60}$/.test(def?.name), `agent.tool: "${def?.name}" won't do as a tool name (lowercase, digits, underscores)`);
      need(typeof def.run === 'function', `agent.tool: ${def.name} needs run(input)`);
      return registry.agentTools.add(def.name, def, owner);
    },
    // What an agent has to keep to in the document it works in: fn(brief) gives
    // the words, '' when there is nothing to say. They go with every prompt and
    // get_document, an agent's first change waits until it has been told, and
    // the brief words follow each thing it makes.
    note(id, fn) {
      need(NAME.test(id) && typeof fn === 'function', 'agent.note: needs an id and a function');
      return registry.agentNotes.add(`${owner}:${id}`, fn, owner);
    },
    // The names agents know things by: short(id, 'b') -> 'b3', long('b3') -> the
    // id, board('b3' or a page's number) -> the board, as the built-in tools do.
    get names() { return agentNames(); },
  };
  return {
    id: owner,
    manifest,
    // The extension's own files: url('icon.svg') -> '/ext/<id>/icon.svg'.
    url: (file) => `/ext/${owner}/${String(file).replace(/^\/+/, '')}`,
    tools, commands, menus, formats, panels, properties, doc, render, agent,
    // Kinds of swatch shown in the Swatches panel after the colours:
    // { items() -> [{ name, thumb, picked }], apply(i), edit?(i) }.
    swatches: {
      add(id, def) {
        need(NAME.test(id) && def && typeof def.items === 'function' && typeof def.apply === 'function', 'swatches.add: needs an id and { items, apply }');
        return registry.swatchKinds.add(id, def, owner);
      },
    },
    // Marks on the document tabs: fn(documentList()) -> Map(tab id ->
    // { icon (SVG), text, title, name (shown in place of the document's) }), asked whenever the tabs are drawn;
    // renderTabs() (/js/tabs.js) draws them again.
    tabs: {
      mark(id, fn) {
        need(NAME.test(id) && typeof fn === 'function', 'tabs.mark: needs an id and a function');
        return registry.tabMarks.add(id, fn, owner);
      },
    },
    // Settings the app draws and keeps: list them, and s = settings([{ key,
    // label, kind, value, … }], (key, values) => …) gives s.values (live),
    // s.mount(body) (the labelled rows with Reset) and s.reset(). The fields are
    // listed in setting-rows.js. name: when it has more than one set.
    settings: (fields, fn, name = '') => settings(`${ID}.ext.${owner}${name && `.${name}`}`, fields, fn),
    // The same rows for values kept elsewhere, in the document say:
    // controls(host, fields, { read(key), write(key, value), doc, reset }).
    controls,
    // A stylesheet of its own, taken away when it goes. In one of the user's
    // own it is put in the app's colours and lettering (house-style.js).
    css(file) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `/ext/${owner}/${String(file).replace(/^\/+/, '')}`;
      link.dataset.ext = owner;
      // Before a theme's, which goes over them all.
      document.head.insertBefore(link, document.head.querySelector('[data-theme], [data-theme-early]'));
      if (house) link.addEventListener('load', () => houseSheet(link.sheet));
      return later(owner, () => link.remove());
    },
    // After each change to the document, the selection or the view: fn(kinds).
    // always: also as an agent changes a document the user isn't looking at,
    // for what puts the document right (ed holds that one then).
    onChange(fn, { always = false } = {}) {
      let on = true;
      onChange((kinds) => { if (on) fn(kinds); }, { always });
      return later(owner, () => { on = false; });
    },
    // The editor's state and its mutation helpers: checkpoint() before a
    // change, changed(kind) after it.
    editor: { ed, changed, checkpoint, selectedObjects },
    // For one that belongs to a medium (extension.json's medium): whether the
    // document in front is in it, and fn(is) now and whenever that changes, for
    // what it puts on the page itself. What it adds through the api follows by
    // itself.
    medium: {
      is: () => !registry.away(owner),
      follow(fn) {
        let was = null;
        const look = () => { const is = !registry.away(owner); if (is !== was) { was = is; fn(is); } };
        look();
        let on = true;
        onChange(() => { if (on) look(); });
        return later(owner, () => { on = false; });
      },
    },
    // Runs fn when the extension goes, for anything it set up itself.
    onDispose: (fn) => later(owner, fn),
  };
}

function takeBack(id) {
  for (const fn of (cleanups.get(id) || []).reverse()) { try { fn(); } catch { /* going anyway */ } }
  cleanups.delete(id);
  registry.removeOwner(id);
  registry.tie(id, '');
}

async function start(manifest) {
  const id = manifest.id;
  const unmet = manifest.requires.find((r) => state.get(r)?.status !== 'active');
  if (unmet) {
    state.set(id, { manifest, status: 'failed', error: `it requires ${unmet}, which didn't start` });
    return;
  }
  try {
    const module = await import(`/ext/${id}/${manifest.main}`);
    if (typeof module.activate !== 'function') throw new Error(`${manifest.main} has no activate(api)`);
    registry.extensionNames.set(id, manifest.name);
    registry.tie(id, manifest.medium);
    await module.activate(makeApi(manifest));
    state.set(id, { manifest, status: 'active', module });
  } catch (err) {
    takeBack(id);
    state.set(id, { manifest, status: 'failed', error: String(err?.message || err) });
    console.error(`The ${manifest.name} extension failed to start:`, err);
  }
}

// Resolves once loadExtensions() has started every extension (those that
// failed included), for what must wait until they all could have added
// themselves (the Themes library's chosen theme).
let allStarted;
export const extensionsStarted = new Promise((resolve) => { allStarted = resolve; });

// Loads every extension the main process lists. Called once at startup,
// before a file is opened, so their document data is known.
export async function loadExtensions() {
  const list = (await window.bridge?.extensions?.()) || [];
  for (const m of list) {
    if (m.error) {
      state.set(m.id, { manifest: m, status: 'failed', error: m.error });
      console.error(`The ${m.name || m.id} extension can't be loaded: ${m.error}`);
      continue;
    }
    await start(m);
  }
  if (list.length) redrawAll();
  allStarted();
  // A theme put on before the first paint (early-theme.js) that no extension
  // took over (the theme's extension or the library turned off) goes now.
  setTimeout(() => {
    const root = document.documentElement;
    if (root.dataset.themeEarly === undefined) return;
    for (const name of root.dataset.themeEarly.split(' ').filter(Boolean)) root.style.removeProperty(name);
    delete root.dataset.themeEarly;
    document.querySelectorAll('link[data-theme-early]').forEach((el) => el.remove());
    try { localStorage.removeItem(`${location.hostname}.theme-early`); } catch { /* none */ }
  }, 0);
}

// After extensions come or go: the artwork again (their renderers may draw
// it), and everything that follows the selection. Neither marks the document
// as changed.
function redrawAll() {
  changed('style');
  changed('selection');
}

// Turns an extension off for this session: its deactivate() runs and
// everything it added goes.
export async function stopExtension(id) {
  const s = state.get(id);
  if (!s || s.status !== 'active') return;
  try { await s.module.deactivate?.(); } catch (err) { console.error(`The ${s.manifest.name} extension failed to stop cleanly:`, err); }
  takeBack(id);
  state.set(id, { manifest: s.manifest, status: 'off' });
  redrawAll();
}

// Every extension and how it is: [{ id, name, version, status, error?, adds }].
// The api's members, as mods name them (tools.add, css): the main process
// checks the user's mods against them (electron/mod-check.js).
export function apiMembers() {
  const api = makeApi({ id: 'probe' });
  const out = [];
  for (const k of Object.keys(api)) {
    out.push(k);
    const v = Object.getOwnPropertyDescriptor(api, k).value;
    if (v && typeof v === 'object' && k !== 'manifest') for (const s of Object.keys(v)) out.push(`${k}.${s}`);
  }
  return out;
}

export function extensionStatus() {
  return [...state.values()].map(({ manifest: m, status, error }) => ({
    id: m.id, name: m.name, version: m.version, description: m.description, source: m.source,
    status, ...(error && { error }), adds: registry.contributions(m.id),
  }));
}
