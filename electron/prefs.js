// The user's preferences, as opposed to the document's: the
// interface and accessibility settings (font, text size, letter spacing,
// weight), the panel dock (which panels are open, whether it is collapsed,
// the Properties panel's reference point; app/js/dock.js), and the printer
// and print presets (app/js/print.js). They live in the
// user data folder as prefs.json. Every window is a program of its own,
// so the file is read afresh each time and never held in memory; a window
// picks up interface changes made in another when it gains focus.

const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const DEFAULTS = Object.freeze({ font: '', size: 12, spacing: 0, weight: 400 });
const LIMITS = { size: [10, 20], spacing: [0, 15] };
const WEIGHTS = [400, 500, 600];
const MAX_NAME = 100;

const store = () => path.join(app.getPath('userData'), 'prefs.json');

const number = (v, [lo, hi], fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

// A font family name is untrusted text: control characters go, spaces are
// tidied, and it is capped. '' means the default interface font.
const fontName = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim() : '');

// Only known settings, each in range. Anything else in the file is dropped.
function clean(p) {
  const ui = p && typeof p === 'object' ? p : {};
  return {
    font: fontName(ui.font),
    size: number(ui.size, LIMITS.size, DEFAULTS.size),
    spacing: number(ui.spacing, LIMITS.spacing, DEFAULTS.spacing),
    weight: WEIGHTS.includes(Number(ui.weight)) ? Number(ui.weight) : DEFAULTS.weight,
  };
}

// The whole file; a missing or damaged one is empty. Read synchronously so
// the preload can apply the settings before the window first paints.
function readAll() {
  try {
    const all = JSON.parse(fs.readFileSync(store(), 'utf8'));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

const read = () => clean(readAll().ui);

function write(ui) {
  const all = { ...readAll(), ui: clean(ui) };
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
  fs.renameSync(tmp, file);
  return all.ui;
}

// The panel dock. Panel names are kept if they look like one, since
// extensions add panels of their own; Layers alone is open the first time.
const DOCK_DEFAULTS = Object.freeze({ open: ['layers'], collapsed: false, propsCollapsed: false, ref: 4 });
function cleanDock(d) {
  if (!d || typeof d !== 'object') return { ...DOCK_DEFAULTS, open: [...DOCK_DEFAULTS.open] };
  const open = Array.isArray(d.open) ? [...new Set(d.open.filter((n) => typeof n === 'string' && /^[a-z][a-z0-9-]{0,60}$/.test(n)))].slice(0, 40) : [...DOCK_DEFAULTS.open];
  // The panels pulled out of the dock, and where: { name: { x, y } }.
  const floats = {};
  for (const [n, at] of Object.entries(d.floats && typeof d.floats === 'object' ? d.floats : {}).slice(0, 40)) {
    if (/^[a-z][a-z0-9-]{0,60}$/.test(n) && Number.isFinite(at?.x) && Number.isFinite(at?.y)) floats[n] = { x: number(at.x, [-20000, 20000], 0), y: number(at.y, [-20000, 20000], 0) };
  }
  return { open, collapsed: !!d.collapsed, propsCollapsed: !!d.propsCollapsed, ref: number(d.ref, [0, 8], DOCK_DEFAULTS.ref), floats };
}
const readDock = () => cleanDock(readAll().dock);
function writeDock(dock) {
  const all = { ...readAll(), dock: cleanDock(dock) };
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
  fs.renameSync(tmp, file);
  return all.dock;
}

// Printing (app/js/print.js): the printer last used and the print presets,
// [{ name, settings }]. The page cleans a preset's settings when it uses one;
// here they only have to be small objects.
function cleanPrintPrefs(p) {
  const q = p && typeof p === 'object' ? p : {};
  const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, max) : '');
  const presets = [], names = new Set();
  for (const x of Array.isArray(q.presets) ? q.presets.slice(0, 50) : []) {
    const name = text(x?.name, 60);
    if (!name || names.has(name) || !x.settings || typeof x.settings !== 'object' || Array.isArray(x.settings)) continue;
    if (JSON.stringify(x.settings).length > 4000) continue;
    names.add(name);
    presets.push({ name, settings: x.settings });
  }
  return { printer: text(q.printer, 200), presets };
}
const readPrint = () => cleanPrintPrefs(readAll().print);
function writePrint(p) {
  const all = { ...readAll(), print: cleanPrintPrefs(p) };
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
  fs.renameSync(tmp, file);
  return all.print;
}

// Changes to the app (the workspace): whether the page reloads by itself
// when its files are edited from outside, and whether agents get the Agent
// Guidebook (app/guidebook.md) in the workspace's guide. Both default to on.
const cleanChanges = (c) => {
  const o = c && typeof c === 'object' ? c : {};
  return { reloadOnChange: o.reloadOnChange !== false, guidebook: o.guidebook !== false };
};
const readChanges = () => cleanChanges(readAll().changes);
let changesListener = () => {};
const onChanges = (fn) => { changesListener = fn; };
function writeChanges(c) {
  const before = readChanges();
  const all = { ...readAll(), changes: cleanChanges({ ...before, ...(c && typeof c === 'object' ? c : {}) }) };
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
  fs.renameSync(tmp, file);
  try { changesListener(all.changes, before); } catch (err) { console.error(err); }
  return all.changes;
}

function register() {
  ipcMain.handle('prefs:changes', () => readChanges());
  ipcMain.handle('prefs:set-changes', (_e, c) => writeChanges(c));
  ipcMain.handle('prefs:print', () => readPrint());
  ipcMain.handle('prefs:set-print', (_e, p) => writePrint(p));
  ipcMain.on('prefs:dock-sync', (e) => { e.returnValue = readDock(); });
  ipcMain.handle('prefs:set-dock', (_e, dock) => writeDock(dock));
  // The preload asks once, synchronously, before the page's first paint.
  ipcMain.on('prefs:ui-sync', (e) => { e.returnValue = read(); });
  ipcMain.handle('prefs:ui', () => read());
  // Resolves what was stored, which may differ from what was sent.
  ipcMain.handle('prefs:set-ui', (_e, ui) => write(ui));
}

module.exports = { register, read, write, clean, readChanges, onChanges, readDock, writeDock, cleanDock, DEFAULTS, LIMITS, WEIGHTS };
