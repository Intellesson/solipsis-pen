// The extensions there are, for the page to load (app/js/extensions.js). An
// extension is a folder holding extension.json and its ES modules:
//
//   { "id": "my-tool", "name": "My Tool", "version": "1.0.0",
//     "description": "…", "author": "…", "apiVersion": 1,
//     "icon": "icon.svg", "features": ["what it does, briefly", …],
//     "category": "Themes", "medium": "web-layout",
//     "main": "index.js", "requires": ["other-id"], "node": "main.js" }
//
// id is the folder's name. main is the page module exporting activate(api).
// requires lists extensions that must start first. node names a module run in
// the main process, with Node's powers: it is only ever loaded with the user's
// consent, and not before that is built (it is listed, never run, for now).
//
// The base extensions ship with the app in app/extensions; the user's own are
// in the workspace (electron/workspace.js), where one with a shipped one's id
// takes its place. The page loads an
// extension's files as app://<id>/ext/<extension id>/…, which resolve() maps to
// its folder. The pure parts (check, order) are tested in test/extensions.mjs.

const fs = require('fs');
const path = require('path');

const API_VERSION = 1;
const ID = /^[a-z][a-z0-9-]{1,40}$/;
// A path inside the extension's folder: no "..", no drive or leading slash.
const ICON = /\.(svg|png|jpe?g|webp)$/i;
const INSIDE = /^(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))[\w\-./]{1,200}$/;
const BASE = path.join(__dirname, '..', 'app', 'extensions');

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Shipped extensions that were renamed: former id -> id now. A user's choice
// made under the old id (turned off, a copy in the workspace, a requirement)
// carries over: renamed() is applied wherever an id is read.
const RENAMED = { maps: 'role-play', 'page-layout': 'print-pages', 'document-mode': 'print-pages', 'document-workspace': 'print-pages' };
const renamed = (id) => (Object.prototype.hasOwnProperty.call(RENAMED, id) ? RENAMED[id] : id);

// The manifest from a folder, checked. Returns { manifest } or { error }.
function check(raw, folder) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'extension.json is not an object' };
  const id = str(raw.id, 41);
  if (!ID.test(id)) return { error: `"${raw.id}" won't do as an id (lowercase letters, digits and dashes, starting with a letter)` };
  if (folder && id !== folder) return { error: `its id "${id}" isn't its folder's name "${folder}"` };
  const apiVersion = Number.isInteger(raw.apiVersion) ? raw.apiVersion : 1;
  if (apiVersion > API_VERSION) return { error: `it needs a newer version of the app (extension API ${apiVersion})` };
  const main = str(raw.main, 200) || 'index.js';
  if (!INSIDE.test(main) || !/\.m?js$/.test(main)) return { error: `"${raw.main}" won't do as its main module` };
  const node = raw.node === undefined ? null : str(raw.node, 200);
  if (node !== null && (!INSIDE.test(node) || !/\.c?js$/.test(node))) return { error: `"${raw.node}" won't do as its Node module` };
  const requires = Array.isArray(raw.requires) ? raw.requires.slice(0, 50).map((r) => str(r, 41)) : [];
  // The medium it only works in (the id of the extension that is the medium):
  // it needs that one, and what it adds shows only in documents of that medium
  // (app/js/registry.js tie()).
  const medium = raw.medium === undefined ? '' : renamed(str(raw.medium, 41));
  if (raw.medium !== undefined && (!ID.test(medium) || medium === id)) return { error: `"${raw.medium}" in medium isn't an extension id` };
  if (medium) requires.push(medium);
  const bad = requires.find((r) => !ID.test(r));
  if (bad !== undefined) return { error: `"${bad}" in requires isn't an extension id` };
  // What it is for, in a word or two ("Themes"), as the library groups it.
  // Without one it takes that of what it needs (categorised()).
  const category = str(raw.category, 30).replace(/[^\p{L}\p{N} &-]/gu, '');
  // For the Extensions Library: a picture of what it does (a file in its
  // folder), and what it does in a few short phrases. Neither is required.
  const icon = str(raw.icon, 200);
  const features = Array.isArray(raw.features) ? raw.features.map((f) => str(f, 120)).filter(Boolean).slice(0, 8) : [];
  return {
    manifest: {
      id,
      name: str(raw.name, 80) || id,
      version: str(raw.version, 20) || '0.0.0',
      description: str(raw.description, 500),
      author: str(raw.author, 100),
      category,
      medium,
      apiVersion,
      main,
      node,
      requires: [...new Set(requires)].filter((r) => r !== id),
      // It works only through an agent: the library's card says so.
      agent: raw.agent === true,
      icon: INSIDE.test(icon) && ICON.test(icon) ? icon : '',
      features,
    },
  };
}

// What each is for, filled in where a manifest doesn't say: the medium it
// belongs to, else the category of the first it needs that has one.
function categorised(list) {
  const byId = new Map(list.map((e) => [e.id, e]));
  const of = (e, seen = new Set()) => {
    if (!e || seen.has(e.id)) return '';
    seen.add(e.id);
    if (e.medium && byId.get(e.medium)) return byId.get(e.medium).name;
    return e.category || (e.requires || []).map((id) => of(byId.get(id), seen)).find(Boolean) || '';
  };
  return list.map((e) => ({ ...e, category: of(e) || 'Other' }));
}

// Puts extensions in an order where each comes after those it requires. One
// whose requirement is missing, failed or in a loop gets an error instead.
// list: [{ id, requires, error? }]. Returns a new list.
function order(list) {
  const byId = new Map(list.map((e) => [e.id, e]));
  const out = [], state = new Map();   // id -> 'visiting' | 'done'
  const visit = (e, trail) => {
    if (state.get(e.id) === 'done') return;
    if (state.get(e.id) === 'visiting') { e.error = e.error || `it requires itself, through ${trail.join(' → ')}`; return; }
    state.set(e.id, 'visiting');
    for (const r of e.requires || []) {
      const dep = byId.get(r);
      if (!dep) { e.error = e.error || `it requires ${r}, which isn't installed`; continue; }
      visit(dep, [...trail, r]);
      if (dep.error) e.error = e.error || `it requires ${r}, which can't start`;
    }
    state.set(e.id, 'done');
    out.push(e);
  };
  for (const e of [...list].sort((a, b) => a.id.localeCompare(b.id))) visit(e, [e.id]);
  return out;
}

// make(bytes) of a file, kept until the file changes: the lists are asked for
// again and again, and reading two hundred files each time held the window.
const files = new Map();   // file -> { mark, value }
function kept(file, make) {
  const s = fs.statSync(file), mark = `${s.mtimeMs} ${s.ctimeMs} ${s.size}`, had = files.get(file);
  if (had?.mark === mark) return had.value;
  const value = make(fs.readFileSync(file));
  files.set(file, { mark, value });
  return value;
}

// Every extension in the given folders, ordered; a later folder's extension
// shadows an earlier one's with the same id. Each is the checked manifest plus
// { source, dir }, or { id, source, dir, error } for one that won't load.
function scan(roots = [{ dir: BASE, source: 'base' }]) {
  const found = new Map();
  for (const { dir, source } of roots) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    for (const folder of names) {
      const at = path.join(dir, folder);
      let raw;
      try {
        raw = kept(path.join(at, 'extension.json'), (bytes) => JSON.parse(bytes.toString('utf8')));
      } catch (err) {
        if (err.code === 'ENOENT') continue;   // not an extension
        found.set(folder, { id: folder, name: folder, source, dir: at, requires: [], error: `extension.json can't be read: ${err.message}` });
        continue;
      }
      const { manifest, error } = check(raw, folder);
      if (manifest && !manifest.icon && fs.existsSync(path.join(at, 'icon.svg'))) manifest.icon = 'icon.svg';
      // A copy of a renamed shipped extension, made under its old id, takes the new one's place.
      const id = renamed(folder);
      found.set(id, error ? { id: folder, name: folder, source, dir: at, requires: [], error } : { ...manifest, id, requires: manifest.requires.map(renamed).filter((r) => r !== id), source, dir: at });
    }
  }
  return order([...found.values()]);
}

let current = [];
// Looks again in the given folders, and returns what the page needs (no folders).
// disabled: ids the user turned off, left out as if they weren't there.
function list(roots, disabled = []) {
  const off = new Set(disabled.map(renamed));
  current = scan(roots).filter((e) => !off.has(e.id));
  // own: the user's, not a copy of one of ours (house-style.js).
  return current.map(({ dir, ...rest }) => ({ ...rest, own: rest.source === 'workspace' && !fs.existsSync(path.join(BASE, rest.id)) }));
}

// The file for app://…/ext/<id>/<rest>, or null: inside the extension's
// folder only.
function resolve(id, rest) {
  const e = current.find((x) => x.id === id && !x.error);
  if (!e || !INSIDE.test(rest)) return null;
  const file = path.normalize(path.join(e.dir, rest));
  return file.startsWith(e.dir + path.sep) ? file : null;
}

module.exports = { kept, API_VERSION, check, categorised, order, scan, list, resolve, renamed, BASE };
