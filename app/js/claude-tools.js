// What an agent can do in the open document: the tools of the Agent
// Backdoor (claude.js), their JSON schemas and their handlers. The same tools
// serve every way in: the Claude API loop in the panel, and Claude Code, Codex
// or any other MCP client through the main process's local server.
//
// Objects, groups, layers and boards go by short names (o12, g3, L1, b1)
// rather than their uuids, which cost tokens and are easy to mistype. A name
// keeps meaning the same thing until the panel's New chat, and is never
// reused for anything else.
//
// Positions an agent reads and writes are measured from the top-left of a
// board: the board an object is on (boards.js homeOf, the same rule the page
// layout uses), or the board a tool is told to work on. An agent comparing
// "the same spot on every page" then compares the same numbers. Objects on no
// board at all are in document coordinates, and say so.
//
// Each tool has a kind, which the panel's mode checks before running it:
// 'read' (looks only), 'view' (selection, zoom, panels: nothing to undo),
// 'edit' (changes the document), 'outward' (files, other windows, or
// swapping the document for another) and 'script' (any JavaScript at all).

import {
  ed, changed, checkpoint, select, selectedObjects, selectionBounds, boundsOf, drawingLayer, insertObjects, flushChanges, setKeyObject,
} from './editor.js';
import {
  eachObject, findObject, activeBoard, activeLayer, newLayer, newPath, uid, groupLooks, DEFAULT_STYLE, BLENDS, CAPS, JOINS, assets,
} from './doc.js';
import { translate, scaleAbout, rotateAbout, reflectAbout, applyMatrix, multiply, transformNow } from './geometry.js';
import { transformSelection, align } from './transform.js';
import { offsetPath } from './paths.js';
import { toSVG } from './markup.js';
import { pngOf } from './raster.js';
import { tracesReady } from './trace.js';
import { readFormat } from './formats.js';
import { applyStyle, prepareText, relayout, typeStyle } from './type.js';
import { run, commandIds } from './commands.js';
import { finishType } from './tools/type.js';
import { fontFamilies } from './fonts.js';
import { PAGE_MARK, PAGES_MARK, pagesOf, parentsOf, overflowOf, labels, boardTitle, homeOf, modeOf } from './boards.js';
import * as loading from './loading.js';
import { commandOff } from './library-state.js';
import { agentWork, guarded, Halted } from './halt.js';
import { NAME, EXT } from './brand.js';
import { agentTools, agentNotes, commands as commandRegistry } from './registry.js';
import { tabCount, listText, behind, aside, surface } from './tabs.js';
import { extensionStatus } from './extensions.js';
import { nameHooks } from './page-links.js';
import { saveFile } from './save-file.js';
import { exportFormats, saveFormatFor } from './formats.js';

// ---------- short names ----------

const toShort = new Map(), toLong = new Map();
const counters = { o: 0, g: 0, L: 0, b: 0 };

// The document each name was given in (its path or name), for links to it in the chat.
const namedIn = new Map();
nameHooks.of = (s) => (toLong.has(s) ? { id: toLong.get(s), doc: namedIn.get(s) || '' } : null);

function short(id, prefix) {
  if (!toShort.has(id)) {
    const s = `${prefix}${++counters[prefix]}`;
    toShort.set(id, s);
    toLong.set(s, id);
  }
  namedIn.set(toShort.get(id), ed.filePath || ed.docName);
  return toShort.get(id);
}
const long = (s) => toLong.get(String(s).trim()) || String(s).trim();

// New chat starts the names afresh, but never hands out an old name again: an
// agent elsewhere (Claude Code in an editor, say) may still be using them,
// and an old name had better fail than mean another object.
export function forgetNames() {
  toShort.clear();
  toLong.clear();
  namedIn.clear();
}

// The objects named by ids: objects, or groups (all their members). Throws on
// a name that matches nothing.
function objectsOf(ids) {
  if (!ids?.length) return selectedObjects();
  const out = new Set();
  for (const s of ids) {
    const id = long(s);
    const f = findObject(ed.doc, id);
    if (f) { out.add(f.obj); continue; }
    const members = [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(id)).map(([o]) => o);
    if (!members.length) throw new Error(`Nothing is called ${s}. Call get_document for the current names.`);
    for (const o of members) out.add(o);
  }
  return [...out];
}

const layerOf = (s) => {
  const id = long(s);
  const layer = ed.doc.layers.find((l) => l.id === id);
  if (!layer) throw new Error(`There is no layer ${s}.`);
  return layer;
};

// ---------- boards ----------

// A board by its short name (b3), or in a page layout by what the Pages panel
// calls it: a page's printed number ("3", "iv", "page 3"), a parent's letter
// ("A", "A-Parent") or "overflow".
function findBoard(s) {
  const doc = ed.doc, key = String(s).trim();
  const byId = doc.artboards.find((b) => b.id === long(key));
  if (byId) return byId;
  const want = key.toLowerCase().replace(/^page\s+/, '').replace(/-parent$/, '');
  const names = labels(doc);
  const found = (doc.pdf && want === 'overflow' && overflowOf(doc))
    || pagesOf(doc).find((b) => names.get(b.id)?.toLowerCase() === want)
    || parentsOf(doc).find((b) => names.get(b.id)?.toLowerCase() === want);
  if (found) return found;
  throw new Error(`There is no board ${s}. Boards are called b1, b2… in get_document.`);
}

// What a board is, in a few words: "page 3", "A-Parent", "Overflow", or an
// artboard's number and name.
function boardWords(b, names = labels(ed.doc)) {
  if (!ed.doc.pdf) return `artboard ${boardTitle(ed.doc, b, names)}`;
  return b.parent || b.overflow ? boardTitle(ed.doc, b, names) : `page ${names.get(b.id)}`;
}
const boardRef = (b, names) => `${short(b.id, 'b')} (${boardWords(b, names)})`;

// Object id -> the board it is on, or null. A group goes as one, by its
// outermost group, as the page layout moves it.
function homes(doc = ed.doc) {
  const out = new Map();
  for (const layer of doc.layers) {
    let unit = [], key = null;
    const settle = () => {
      if (!unit.length) return;
      const b = boundsOf(unit), home = b ? homeOf(b, doc.artboards) : null;
      for (const o of unit) out.set(o.id, home || null);
      unit = [];
    };
    for (const o of layer.objects) {
      const k = o.groups?.[0] || null;
      if (!k || k !== key) settle();
      unit.push(o);
      key = k;
    }
    settle();
  }
  return out;
}

// The board a set of objects is on as one (null: none).
const homeOfObjects = (objs) => {
  const b = boundsOf(objs);
  return b ? homeOf(b, ed.doc.artboards) : null;
};

// Coordinates relative to a board, and back. No board: document coordinates.
const rel = (b, board) => (b && board ? { ...b, x: b.x - board.x, y: b.y - board.y } : b);
const docPoint = (x, y, board) => ({ x: Number(x) + (board?.x || 0), y: Number(y) + (board?.y || 0) });

// ---------- describing the document ----------

const r = (v) => Math.round(v * 100) / 100;
const paint = (p) => {
  if (p == null || p === 'none') return 'none';
  if (typeof p === 'string') return p;
  return `${p.kind} gradient ${p.stops.map((s) => s[1]).join('→')}`;
};
const box = (b) => (b ? `at ${r(b.x)},${r(b.y)} size ${r(b.w)}×${r(b.h)}` : 'empty');

// Page number markers go to agents as {page} and {pages}, and come back so.
const toTokens = (s) => String(s).replaceAll(PAGE_MARK, '{page}').replaceAll(PAGES_MARK, '{pages}');
const fromTokens = (s) => String(s).replace(/\{page\}/g, PAGE_MARK).replace(/\{pages\}/g, PAGES_MARK);
const hasMarks = (t) => t.content.includes(PAGE_MARK) || t.content.includes(PAGES_MARK);
const readsAs = (t) => t.content.replaceAll(PAGE_MARK, t.page ?? '#').replaceAll(PAGES_MARK, t.pages ?? '#');

function describeObject(o, home) {
  const parts = [short(o.id, 'o')];
  if (o.text) {
    const t = o.text, words = toTokens(t.content);
    parts.push(`type "${words.slice(0, 60)}${words.length > 60 ? '…' : ''}" ${t.family} ${t.style} ${r(t.size)}px align ${t.align || 'left'}`);
    if (hasMarks(t)) parts.push(`(automatic page number, reads "${readsAs(t)}" here)`);
    if (!t.path && !t.area) {
      const a = rel({ x: t.m[4], y: t.m[5] }, home);
      parts.push(`baseline start ${r(a.x)},${r(a.y)}`);
    }
  } else if (o.image) parts.push('picture');
  else if (o.mesh) parts.push('mesh');
  else parts.push(o.subs ? `compound path (${o.subs.length} parts)` : `${o.closed ? 'closed' : 'open'} path`);
  if (o.name && !['Path', 'Type'].includes(o.name) && o.name !== o.text?.content) parts.push(`"${o.name}"`);
  parts.push(home ? `on ${short(home.id, 'b')}` : 'on no board (document coordinates)');
  parts.push(box(rel(boundsOf([o]), home)));
  if (!o.image) {
    parts.push(`fill ${paint(o.fill)}`);
    parts.push(`stroke ${paint(o.stroke)}${o.stroke && o.stroke !== 'none' ? ` ${r(o.strokeWidth)}px` : ''}`);
  }
  if (o.opacity != null && o.opacity !== 1) parts.push(`opacity ${Math.round(o.opacity * 100)}%`);
  if (o.blend && o.blend !== 'normal') parts.push(`blend ${o.blend}`);
  if (o.clip) parts.push('CLIPPING PATH');
  if (o.mask) parts.push('MASK');
  if (!o.visible) parts.push('hidden');
  if (o.locked) parts.push('locked');
  if (o.groups) parts.push(`in ${o.groups.map((g) => short(g, 'g')).join('>')}`);
  return parts.join(' ');
}

// The panel says what mode it is in (claude.js), for get_document to report:
// an agent outside the panel gets no other word of it.
let modeLine = () => '';
export function setModeLine(fn) { modeLine = fn; }

const countOn = (home) => {
  const out = new Map();
  for (const b of home.values()) if (b) out.set(b.id, (out.get(b.id) || 0) + 1);
  return out;
};

// The boards: artboards, or a page layout's pages in order, parents, overflow.
function boardLines(counts) {
  const doc = ed.doc, names = labels(doc), act = activeBoard(doc).id, lines = [];
  const star = (b) => (b.id === act ? '*' : ' ');
  const n = (b) => { const k = counts.get(b.id) || 0; return `${k} object${k === 1 ? '' : 's'}`; };
  const mode = modeOf(doc);
  if (!mode?.describe) {
    lines.push('Artboards (* is the active one; "at" is where each sits in the document):');
    for (const b of doc.artboards) lines.push(`  ${star(b)} ${short(b.id, 'b')} "${b.name}" at ${r(b.x)},${r(b.y)} size ${r(b.width)}×${r(b.height)}, ${n(b)}`);
    return lines;
  }
  return [...lines, ...mode.describe(doc, { short, star, count: n, round: r, boardRef, names })];
}

const MAX_LISTED = 400;

function outline({ layer: onlyLayer, board: onlyBoard } = {}) {
  const doc = ed.doc;
  const lines = [];
  const name = ed.filePath ? ed.filePath.split(/[\\/]/).pop() : ed.docName;
  lines.push(`Document "${name}"${ed.dirty ? ' (unsaved changes)' : ''}${modeOf(doc) ? `, in ${modeOf(doc).name}` : ''}. Units are px; y grows downwards. Every position is measured from the top-left of the board the object is on.`);
  // The other documents open in tabs (tabs.js), which the documents tool switches to.
  if (tabCount() > 1) lines.push(`${listText()}\nThe documents tool takes you to another.`);
  const mode = modeLine();
  if (mode) lines.push(mode);
  const home = homes(doc);
  // Boards are named in their own order, so b1, b2… read as the pages do.
  for (const b of doc.artboards) short(b.id, 'b');
  const sel = selectedObjects();
  const selHome = sel.length ? homeOfObjects(sel) : null;
  lines.push(`Selected: ${sel.length ? sel.map((o) => short(o.id, 'o')).join(', ') : 'nothing'}${sel.length ? ` (${selHome ? `on ${short(selHome.id, 'b')} ` : ''}${box(rel(selectionBounds(), selHome))})` : ''}. Tool: ${ed.tool}.${ed.isolate ? ` Isolating ${short(ed.isolate, 'g')}.` : ''}`);
  lines.push(...boardLines(countOn(home)));
  const keepTo = tell();
  if (keepTo) lines.push(keepTo);
  const groups = new Set();
  for (const [o] of eachObject(doc)) for (const g of o.groups || []) groups.add(g);
  const named = [...groups].filter((g) => groupLooks.get(g)?.name);
  if (named.length) lines.push(`Named groups: ${named.map((g) => `${short(g, 'g')} "${groupLooks.get(g).name}"`).join(', ')}`);
  const only = onlyBoard ? findBoard(onlyBoard) : null;
  lines.push(`Layers, top first (* is where new artwork goes); objects top first${only ? `, only those on ${boardRef(only)}` : ''}:`);
  let listed = 0, skipped = 0;
  for (const layer of [...doc.layers].reverse()) {
    if (onlyLayer && layer.id !== long(onlyLayer)) continue;
    lines.push(`  ${layer.id === activeLayer(doc).id ? '*' : ' '} ${short(layer.id, 'L')} "${layer.name}"${layer.visible ? '' : ' hidden'}${layer.locked ? ' locked' : ''}, ${layer.objects.length} objects`);
    for (const o of [...layer.objects].reverse()) {
      if (only && home.get(o.id) !== only) continue;
      if (listed >= MAX_LISTED) { skipped++; continue; }
      lines.push(`      ${describeObject(o, home.get(o.id))}`);
      listed++;
    }
  }
  if (skipped) lines.push(`(${skipped} more objects not listed. Ask for one layer or one board at a time.)`);
  return lines.join('\n');
}

// A line on where things stand, sent with each message from the user.
// What extensions have agents keep to in this document (agent.note()), and the
// words an agent was last given.
let told = '';
function notes(brief = false) {
  return agentNotes.entries().map(([id, fn]) => { try { return String(fn(brief) || ''); } catch (err) { console.error(`The note ${id} failed:`, err); return ''; } }).filter(Boolean).join('\n');
}
const tell = () => { const n = notes(); if (n) told = n; return n; };

export function contextNote() {
  const sel = selectedObjects();
  const b = activeBoard(ed.doc);
  const name = ed.filePath ? ed.filePath.split(/[\\/]/).pop() : ed.docName;
  const selHome = sel.length ? homeOfObjects(sel) : null;
  return `Now: document "${name}"${modeOf() ? ` (in ${modeOf().name})` : ''}, active board ${boardRef(b)} ${r(b.width)}×${r(b.height)}, ${
    sel.length ? `selected ${sel.slice(0, 30).map((o) => short(o.id, 'o')).join(', ')}${sel.length > 30 ? ` and ${sel.length - 30} more` : ''} (${selHome ? `on ${short(selHome.id, 'b')} ` : ''}${box(rel(selectionBounds(), selHome))})` : 'nothing selected'}.${[tell()].filter(Boolean).map((n) => `\n${n}`).join('')}`;
}

// One object as JSON, its coordinates (anchor points, type, picture and
// gradient placement) moved to be relative to its board like everything else.
function objectJson(o) {
  const home = homes().get(o.id) || null;
  const moved = structuredClone(o);
  if (home) transformNow(moved, translate(-home.x, -home.y));
  const round = (n) => ({ x: r(n.x), y: r(n.y), ix: r(n.ix), iy: r(n.iy), ox: r(n.ox), oy: r(n.oy) });
  const copy = {
    id: short(o.id, 'o'),
    board: home ? short(home.id, 'b') : null,
    coordinates: home ? `relative to the top-left of ${boardRef(home)}` : 'document coordinates (on no board)',
    ...moved,
  };
  copy.id = short(o.id, 'o');
  if (o.groups) copy.groups = o.groups.map((g) => short(g, 'g'));
  const n = moved.nodes.length;
  copy.nodes = moved.nodes.slice(0, 300).map(round);
  if (n > 300) copy.nodes_note = `${n - 300} more nodes not shown`;
  if (o.text) {
    // Type's nodes are its letters' outlines, remade from the text: noise here.
    copy.nodes = `(${n} outline points made from the type, not shown)`;
    delete copy.subs;
    delete copy.nodes_note;
    copy.text = { ...moved.text, glyphs: undefined, content: toTokens(o.text.content) };
    if (hasMarks(o.text)) copy.text.marks_note = '{page} and {pages} are automatic page numbers; page and pages are what they read on this board. In runs, each counts as one character.';
  }
  if (o.mesh) copy.mesh = '(gradient mesh data)';
  if (o.image) copy.image = '(picture)';
  return JSON.stringify(copy);
}

// ---------- looking ----------

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// The user's own window, not the document an agent works in behind it.
async function lookWindow({ area } = {}) {
  const s = await aside(() => window.bridge.backdoor.lookWindow(area));
  if (!s?.ok) throw new Error(s?.message || 'The window could not be seen.');
  return [
    { type: 'text', text: `${s.area.width}×${s.area.height} px of the window at ${s.area.x},${s.area.y} (the whole window is ${s.window.join('×')}), as a ${s.size.width}×${s.size.height} px picture.` },
    { type: 'image', source: { type: 'base64', media_type: s.type, data: s.data } },
  ];
}
async function look({ target = 'board', board, max = 1024 }) {
  let area, words;
  if (target === 'selection') {
    const b = selectionBounds();
    if (!b) throw new Error('Nothing is selected.');
    const pad = Math.max(b.w, b.h) * 0.08 + 4;
    area = { x: b.x - pad, y: b.y - pad, width: b.w + pad * 2, height: b.h + pad * 2 };
    const home = homeOfObjects(selectedObjects()), at = rel({ x: area.x, y: area.y }, home);
    words = `the selection${home ? ` on ${boardRef(home)}` : ''}: the picture's top-left is ${r(at.x)},${r(at.y)}${home ? ' on that board' : ' in the document'}, size ${r(area.width)}×${r(area.height)}`;
  } else if (target === 'everything') {
    const b = boundsOf([...eachObject(ed.doc)].map(([o]) => o).filter((o) => o.visible));
    if (!b) throw new Error('The document is empty.');
    area = { x: b.x - 10, y: b.y - 10, width: b.w + 20, height: b.h + 20 };
    words = `all the artwork, document coordinates ${r(area.x)},${r(area.y)} size ${r(area.width)}×${r(area.height)} (parent page artwork is not repeated on the pages here; look at a page for that)`;
  } else {
    // The board itself, so a page brings its parent's artwork along (the page layout's underlay).
    area = board ? findBoard(board) : activeBoard(ed.doc);
    const names = labels(ed.doc), parent = area.uses && ed.doc.artboards.find((b) => b.id === area.uses);
    words = `${boardRef(area, names)}, the board's top-left at the picture's top-left, size ${r(area.width)}×${r(area.height)}`;
    if (parent) words += `, as it prints: with the artwork of its parent ${boardTitle(ed.doc, parent, names)}`;
    if (area.parent) words += '. Page numbers on a parent show its letter here and each page\'s own number on the pages';
  }
  max = Math.min(1568, Math.max(256, Number(max) || 1024));
  const k = Math.min(4, max / Math.max(area.width, area.height));
  const w = Math.max(1, Math.round(area.width * k)), h = Math.max(1, Math.round(area.height * k));
  await tracesReady();
  const svg = toSVG(ed.doc, { board: area, crop: true, size: `width="${w}" height="${h}"` });
  const png = await aside(() => pngOf(svg, w, h, true));
  return [
    { type: 'text', text: `${w}×${h} px picture of ${words} (1 px there = ${r(k)} picture px), on white.` },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(png) } },
  ];
}

// ---------- commands ----------

// Commands that only change what is shown or selected.
const VIEW_COMMANDS = /^(view\.|window\.|edit\.(copy|deselect|select-all)$|pdf\.show-|object\.isolate$)/;
// Commands that write files, open other windows or replace the document.
const OUTWARD_COMMANDS = /^(file\.|assets\.export$|pdf\.(convert|release)$)/;
// These wait for the user to fill in a dialog; the tools below do the same by number.
const LEFT_OUT = new Set([
  'transform.move', 'transform.rotate', 'transform.reflect', 'transform.scale', 'transform.shear', 'object.offset',
  'window.backdoor', 'file.recent', 'file.clear-recent', 'file.save-and-close',
]);
// Extensions' commands say so themselves (commands.add with dialog).
const DIALOG_IDS = /^(file\.(open|save-as|place|export-|open-recent)|pdf\.section|object\.blend-options|assets\.export)/;
const DIALOGS = { test: (id) => DIALOG_IDS.test(id) || !!commandRegistry.get(id)?.dialog };

export const commandKind = (id) => (VIEW_COMMANDS.test(id) ? 'view' : OUTWARD_COMMANDS.test(id) ? 'outward' : 'edit');
const commandList = () => commandIds().filter((id) => !LEFT_OUT.has(id) && !commandOff(id) && !id.startsWith('file.recent:'));

const selectedNow = () => {
  const sel = selectedObjects();
  return `Selected now: ${sel.length ? sel.map((o) => short(o.id, 'o')).join(', ') : 'nothing'}.`;
};

// A save window is the system's, and only a person can press Save in it.
const SAVE_WINDOW = (id) => /^file\.(save-as|export-)/.test(id) || (id === 'file.save' && !ed.filePath);
async function saveAsFile({ file, options, command }) {
  let to = String(file).trim();
  const ext = /\.([a-z0-9]+)$/i.exec(to)?.[1].toLowerCase() || '';
  if (!/[\\/]/.test(to) && ed.filePath) to = ed.filePath.replace(/[^\\/]*$/, to);
  let id = command;
  if (!id && (!ext || ext === EXT || saveFormatFor(to))) id = ed.filePath && to.toLowerCase() === ed.filePath.toLowerCase() ? 'file.save' : 'file.save-as';
  if (!id) {
    const f = exportFormats().find((x) => x.exts.includes(ext));
    if (!f) throw new Error(`There is no .${ext} export. There are: ${exportFormats().map((x) => `.${x.exts[0]}`).join(', ')}.`);
    id = `file.export-${f.id}`;
  }
  if (!commandList().includes(id)) throw new Error(`There is no command ${id}.`);
  if (id === 'file.save') { await run(id); if (ed.dirty) throw new Error('It was not saved.'); return `Saved ${ed.filePath}.`; }
  const { file: at, said } = await saveFile({ file: to, options, run: () => run(id) });
  return [`Saved as ${at}.`, ...said].join(' ');
}

async function runCommand({ id }) {
  if (!commandList().includes(id)) throw new Error(`There is no command ${id}.`);
  if (SAVE_WINDOW(id)) throw new Error('That opens a save window, which only the user can use. Use save_file with where it should go; if you don\'t know where, ask the user.');
  const status = document.getElementById('status-msg');
  status.textContent = '';
  const before = ed.version;
  await run(id);
  flushChanges();
  const said = status.textContent.trim();
  return [
    `Ran ${id}.`,
    ed.version !== before ? 'The document changed.' : 'The document did not change.',
    said && `${NAME} said: "${said}"`,
    selectedNow(),
  ].filter(Boolean).join(' ');
}

// ---------- editing ----------

const HEX = /^#[0-9a-f]{6}$/i;
function paintValue(v, key) {
  if (v === 'none') return 'none';
  if (typeof v === 'string' && /^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  if (typeof v === 'string' && HEX.test(v)) return v.toLowerCase();
  throw new Error(`${key} must be "none" or a colour like #ff8800.`);
}

function setStyle(args) {
  const objs = objectsOf(args.ids);
  if (!objs.length) throw new Error('Nothing is selected and no ids were given.');
  const patch = {};
  for (const k of ['fill', 'stroke']) if (args[k] !== undefined) patch[k] = paintValue(args[k], k);
  if (args.strokeWidth !== undefined) patch.strokeWidth = Math.max(0, Number(args.strokeWidth));
  if (args.cap !== undefined) { if (!CAPS.includes(args.cap)) throw new Error(`cap must be one of ${CAPS.join(', ')}`); patch.cap = args.cap; }
  if (args.join !== undefined) { if (!JOINS.includes(args.join)) throw new Error(`join must be one of ${JOINS.join(', ')}`); patch.join = args.join; }
  if (args.dash !== undefined) patch.dash = args.dash.map(Number).filter((n) => n >= 0);
  const own = {};
  if (args.opacity !== undefined) own.opacity = Math.min(1, Math.max(0, Number(args.opacity)));
  if (args.blend !== undefined) { if (!BLENDS.includes(args.blend)) throw new Error(`blend must be one of ${BLENDS.join(', ')}`); own.blend = args.blend; }
  if (args.name !== undefined) own.name = String(args.name);
  if (args.visible !== undefined) own.visible = !!args.visible;
  if (args.locked !== undefined) own.locked = !!args.locked;
  if (!Object.keys(patch).length && !Object.keys(own).length) throw new Error('Nothing to change was given.');
  checkpoint();
  for (const o of objs) {
    if (Object.keys(patch).length) applyStyle(o, patch);
    Object.assign(o, own);
  }
  changed();
  return `Changed ${objs.length} object${objs.length === 1 ? '' : 's'}.`;
}

const RAD = Math.PI / 180;
function transform(args) {
  const objs = objectsOf(args.ids);
  if (!objs.length) throw new Error('Nothing is selected and no ids were given.');
  const b = boundsOf(objs);
  if (!b) throw new Error('Those objects have no size.');
  // move_to and origin are measured on the board given, else the one they are on.
  const board = args.board ? findBoard(args.board) : homeOf(b, ed.doc.artboards);
  const o = args.origin ? docPoint(args.origin.x, args.origin.y, board) : { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const n = (k, d = 0) => (args[k] === undefined ? d : Number(args[k]));
  const make = {
    move: () => translate(n('dx'), n('dy')),
    move_to: () => {
      const to = docPoint(n('x', b.x - (board?.x || 0)), n('y', b.y - (board?.y || 0)), board);
      return translate(to.x - b.x, to.y - b.y);
    },
    scale: () => {
      const sx = n('sx', 100) / 100, sy = n('sy', n('sx', 100)) / 100;
      if (!sx || !sy) throw new Error('Scale by 0% would flatten it.');
      return scaleAbout(o.x, o.y, sx, sy);
    },
    resize: () => {
      const sx = args.width ? n('width') / b.w : args.height ? n('height') / b.h : 1;
      const sy = args.height ? n('height') / b.h : sx;
      if (!sx || !sy) throw new Error('Give a width or height above 0.');
      return scaleAbout(o.x, o.y, sx, sy);
    },
    rotate: () => rotateAbout(o.x, o.y, -n('angle') * RAD),
    reflect: () => reflectAbout(o.x, o.y, args.axis === 'horizontal' ? 0 : Math.PI / 2),
    shear: () => applyMatrix(multiply([1, 0, -Math.tan(n('angle') * RAD), 1, o.x, o.y], [1, 0, 0, 1, -o.x, -o.y])),
  }[args.op];
  if (!make) throw new Error(`Unknown op ${args.op}.`);
  const fn = make();
  select(objs.map((x) => x.id));
  transformSelection(fn, !!args.copy);
  flushChanges();
  const sel = selectedObjects(), home = homeOfObjects(sel);
  return `Done. ${args.copy ? 'The copies are' : 'They are'} now ${home ? `on ${boardRef(home)} ` : 'on no board, '}${box(rel(boundsOf(sel), home))}: ${sel.map((x) => short(x.id, 'o')).join(', ')}.`;
}

function alignTool(args) {
  const objs = objectsOf(args.ids);
  if (!objs.length) throw new Error('Nothing is selected and no ids were given.');
  // Aligning to the artboard means the board they are on (align() uses the active one).
  if (args.to === 'artboard') {
    const home = homeOfObjects(objs);
    if (home) ed.doc.activeArtboard = home.id;
  }
  select(objs.map((x) => x.id));
  if (args.key) {
    const [key] = objectsOf([args.key]);
    if (!key || !ed.selection.has(key.id)) throw new Error('key must be one of the things being aligned.');
    setKeyObject(key);
  }
  const before = ed.version;
  align(args.how, args.to === 'artboard', { gap: args.gap });
  return ed.version === before ? 'Nothing moved (distributing needs three or more things).' : `Aligned ${args.how}.`;
}

function offsetTool(args) {
  const objs = objectsOf(args.ids);
  select(objs.map((x) => x.id));
  const before = new Set([...eachObject(ed.doc)].map(([o]) => o.id));
  offsetPath(Number(args.distance), args.join || 'miter');
  const made = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => !before.has(o.id));
  return made.length ? `Made ${made.map((o) => short(o.id, 'o')).join(', ')}.` : 'Nothing was made (offset needs paths with an area).';
}

function deleteTool(args) {
  if (!args.ids?.length) throw new Error('Name what to delete in ids.');
  const objs = objectsOf(args.ids);
  for (const o of objs) {
    const f = findObject(ed.doc, o.id);
    if (o.locked || f?.layer.locked) throw new Error(`${short(o.id, 'o')} is locked${f?.layer.locked ? ` (its layer ${short(f.layer.id, 'L')} is)` : ''}. Unlock it first; nothing was deleted.`);
  }
  const gone = new Set(objs.map((o) => o.id));
  finishType();
  checkpoint();
  for (const l of ed.doc.layers) l.objects = l.objects.filter((o) => !gone.has(o.id));
  for (const id of gone) { ed.selection.delete(id); ed.anchors.delete(id); }
  changed();
  return `Deleted ${objs.length} object${objs.length === 1 ? '' : 's'}: ${objs.map((o) => short(o.id, 'o')).join(', ')}.`;
}

// Chromium reads the installed fonts only for a page that shows, so type
// can't be set the first time while our window is hidden or minimised
// (after that the list is kept). Better to say so before making anything.
async function fontsReady() {
  try {
    await fontFamilies();
  } catch (err) {
    if (err?.name !== 'SecurityError') throw err;
    throw new Error(`${NAME} can't read the installed fonts while its window is hidden or minimised, so it can't set type yet. Nothing was changed. Ask the user to bring ${NAME}'s window into view once, then try again.`);
  }
}

// The board new artwork goes on: the one named, else the active one.
const targetBoard = (s) => (s ? findBoard(s) : activeBoard(ed.doc));

async function insertSvg(args) {
  const layer = drawingLayer();
  if (!layer) throw new Error('The current layer is locked or hidden.');
  const board = targetBoard(args.board);
  if (/<text\b/i.test(String(args.svg))) await fontsReady();
  const art = await readFormat('svg', new TextEncoder().encode(String(args.svg)));
  const objs = art.layers.filter((l) => l.visible !== false).flatMap((l) => l.objects);
  if (!objs.length) throw new Error('There is no artwork in that SVG.');
  checkpoint();
  if (objs.length > 1 && args.group !== false) {
    const g = uid();
    for (const o of objs) o.groups = [g, ...(o.groups || [])];
    if (args.name) groupLooks.set(g, { name: String(args.name) });
  } else if (args.name && objs.length === 1) objs[0].name = String(args.name);
  if (board.x || board.y) for (const o of objs) transformNow(o, translate(board.x, board.y));
  for (const o of objs) if (o.text) o.text = { ...o.text, content: fromTokens(o.text.content) };
  insertObjects(layer, objs);
  select(objs.map((o) => o.id));
  changed();
  await prepareText(objs);
  for (const o of objs.filter((x) => x.text && (!x.nodes.length || hasMarks(x.text)))) await relayout(o, true);
  flushChanges();
  const notes = [...(art.warnings || [])];
  return `Added ${objs.map((o) => short(o.id, 'o')).join(', ')} on ${boardRef(board)} (${box(rel(boundsOf(objs), board))}), selected.${notes.length ? ` Notes: ${notes.join('; ')}.` : ''}`;
}

// Where a piece of type is now and, for a page number, what it reads.
function placedText(id) {
  const now = findObject(ed.doc, id)?.obj;
  if (!now) return '';
  const home = homeOfObjects([now]);
  const reads = now.text && hasMarks(now.text) ? `, reading "${readsAs(now.text)}" there${home?.parent ? ' (each page using this parent shows its own number)' : ''}` : '';
  return `on ${home ? boardRef(home) : 'no board'} (${box(rel(boundsOf([now]), home))})${reads}`;
}

async function createText(args) {
  const layer = drawingLayer();
  if (!layer) throw new Error('The current layer is locked or hidden.');
  const board = targetBoard(args.board);
  const at = docPoint(args.x, args.y, board);
  await fontsReady();
  finishType();
  checkpoint();
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: args.fill ? paintValue(args.fill, 'fill') : '#000000', stroke: 'none' }, 'Type');
  o.text = {
    ...typeStyle, content: fromTokens(args.content),
    ...(args.family && { family: String(args.family) }),
    ...(args.style && { style: String(args.style) }),
    ...(args.size && { size: Number(args.size) }),
    ...(args.tracking !== undefined && { tracking: Number(args.tracking) }),
    ...(args.leading !== undefined && { leading: Number(args.leading) }),
    ...(args.align && { align: args.align }),
    w: 0, m: [1, 0, 0, 1, at.x, at.y], glyphs: [],
  };
  if (args.name) o.name = String(args.name);
  insertObjects(layer, [o]);
  select([o.id]);
  changed();
  await relayout(o, true);
  flushChanges();
  return `Added type ${short(o.id, 'o')} ${placedText(o.id)}.`;
}

async function setText(args) {
  const [o] = objectsOf([args.id]);
  if (!o?.text) throw new Error(`${args.id} is not type.`);
  await fontsReady();
  finishType();
  checkpoint();
  const t = { ...o.text };
  const content = args.content === undefined ? undefined : fromTokens(args.content);
  if (content !== undefined && content !== t.content) {
    t.content = content;
    delete t.runs;   // letter-by-letter settings no longer line up with the wording
  }
  for (const k of ['family', 'style']) if (args[k] !== undefined) t[k] = String(args[k]);
  for (const k of ['size', 'tracking', 'leading']) if (args[k] !== undefined) t[k] = Number(args[k]);
  if (args.align !== undefined) t.align = args.align;
  o.text = t;
  changed();
  await relayout(o, true);
  flushChanges();
  return `Updated ${args.id} ${placedText(o.id)}.`;
}

function layerTool(args) {
  const doc = ed.doc;
  const need = () => layerOf(args.layer);
  checkpoint();
  switch (args.action) {
    case 'new': {
      const l = newLayer(args.name || `Layer ${doc.layers.length + 1}`);
      doc.layers.push(l);
      doc.activeLayer = l.id;
      changed();
      return `Made ${short(l.id, 'L')} "${l.name}" on top; new artwork goes there.`;
    }
    case 'rename': need().name = String(args.name || 'Layer'); break;
    case 'activate': doc.activeLayer = need().id; break;
    case 'show': need().visible = true; break;
    case 'hide': need().visible = false; break;
    case 'lock': need().locked = true; break;
    case 'unlock': need().locked = false; break;
    case 'delete': {
      if (doc.layers.length < 2) throw new Error('A document keeps at least one layer.');
      const l = need();
      doc.layers = doc.layers.filter((x) => x !== l);
      if (doc.activeLayer === l.id) doc.activeLayer = doc.layers[doc.layers.length - 1].id;
      break;
    }
    case 'move_objects': {
      const to = need();
      const objs = objectsOf(args.ids);
      const set = new Set(objs.map((o) => o.id));
      for (const l of doc.layers) l.objects = l.objects.filter((o) => !set.has(o.id));
      to.objects.push(...objs);
      break;
    }
    default: throw new Error(`Unknown action ${args.action}.`);
  }
  changed();
  return 'Done.';
}

// ---------- for extensions ----------

// The names agents know things by, for the tools extensions add (api.agent.names).
export const agentNames = () => ({
  short, long, board: findBoard, boardRef, round: r, boardInput,
  // The boards as get_document lists them.
  boards: () => boardLines(countOn(homes())).join('\n'),
});

// ---------- scripts ----------

// The program, as the one object a script receives as `app`. Loaded once,
// and kept on window, where the source the main process runs in this page
// (backdoor.script, which gets past the page's CSP) can reach it.
let scriptApi = null;
async function loadScriptApi() {
  if (scriptApi) return scriptApi;
  const names = ['editor', 'doc', 'geometry', 'commands', 'boards', 'type', 'structure', 'paths', 'transform', 'artboards', 'markup', 'render', 'view', 'runs', 'ink'];
  const mods = await Promise.all(names.map((n) => import(`./${n}.js`)));
  // Print Pages' own functions, when its extension is on.
  const layout = await import('/ext/print-pages/layout.js').catch(() => ({}));
  scriptApi = {
    ...mods[0],
    ...Object.fromEntries(names.map((n, i) => [n, mods[i]])),
    pages: { ...mods[4], ...layout },
    idOf: (name) => long(name),
    nameOf: (id, prefix = 'o') => short(id, prefix),
    runTool,
  };
  window.__app = scriptApi;
  return scriptApi;
}

const SCRIPT_LIMIT = 20000;
const SCRIPT_WAIT = 45000;   // how long a call waits for a script

// The scripts under way, those left running included: { app, stopped, nested, end }.
const scripts = new Map();
let nextScript = 1;
export const scriptsRunning = () => scripts.size;
// Stops them: each ends at the next thing it asks of the app. One waiting on
// something that never comes can't be ended, and does nothing meanwhile.
export function stopScripts() {
  for (const job of scripts.values()) { job.stopped = true; job.end(); }
  scripts.clear();
}

async function runScript({ code }) {
  const backdoor = window.bridge?.backdoor;
  if (!backdoor?.script) throw new Error(`run_script needs the Agent Backdoor in ${NAME}'s main process, which this build does not have.`);
  await loadScriptApi();
  finishType();
  const before = ed.version;
  const id = nextScript++, job = { stopped: false, nested: new Set([scriptApi.pages]) };
  const ended = new Promise((resolve) => { job.end = () => resolve({ halted: true }); });
  job.app = guarded(scriptApi, job);
  scripts.set(id, job);
  window.__scripts = scripts;
  // The answer comes back as JSON made here, so cycles and BigInts can't break it.
  const source = `(async () => {
  const app = window.__scripts.get(${id}).app;
  const safe = (value) => {
    const seen = new WeakSet();
    return JSON.stringify(value, (k, v) => {
      if (typeof v === 'bigint') return String(v);
      if (typeof v === 'function') return '[function]';
      if (v && typeof v === 'object') { if (seen.has(v)) return '[circular]'; seen.add(v); }
      return v;
    });
  };
  try {
    const value = await (async function (app) {
${code}
    })(app);
    return { ok: true, json: value === undefined ? undefined : safe(value) };
  } catch (err) {
    return { ok: false, error: String((err && err.stack) || err) };
  }
})()`;
  // Calls run one at a time, so a script that waits for ever (on a dialog
  // the user never sees, say) would stop every call after it. Past the limit
  // the agent is answered and the script left running.
  let late;
  const going = backdoor.script(source);
  const over = () => scripts.delete(id);
  going.then(over, over);
  const res = await Promise.race([
    going,
    ended,
    new Promise((resolve) => { late = setTimeout(() => resolve({ late: true }), SCRIPT_WAIT); }),
  ]);
  clearTimeout(late);
  flushChanges();
  if (res?.halted) throw new Halted();
  if (res?.late) {
    // It goes on by itself, so its document stays in front of it.
    surface();
    throw new Error(`The script had not finished after ${SCRIPT_WAIT / 1000} s and was left running: it is probably waiting on something, such as a dialog that waits for the user (a dialog's own promise only settles when it is closed). Don't await dialogs or anything else the user must do; open them without awaiting, look, then close them (dialog elements have close()). ${ed.version !== before ? 'The document changed.' : 'The document did not change.'}`);
  }
  // A script that doesn't parse fails in the main process ({ message, stack });
  // one that throws is caught by the source above (a string).
  const out = res?.ok ? res.value : res;
  const why = (e) => (typeof e === 'object' && e ? e.stack || e.message : e) || 'no answer came back';
  const lines = [];
  // Electron reports a script that doesn't parse only as "failed to execute".
  const unparsed = !res?.ok && /failed to execute/i.test(String(why(out?.error)));
  if (unparsed) lines.push('The script failed before it started, which almost always means it doesn\'t parse: check its brackets, quotes and that it is a function body (use return, not a bare expression at the end).');
  else if (!out?.ok) lines.push(`The script failed: ${String(why(out?.error)).slice(0, 4000)}`);
  else if (out.json === undefined) lines.push('The script ran and returned nothing.');
  else lines.push(`The script ran and returned: ${out.json.length > SCRIPT_LIMIT ? `${out.json.slice(0, SCRIPT_LIMIT)}… (${out.json.length - SCRIPT_LIMIT} more characters cut)` : out.json}`);
  lines.push(ed.version !== before ? 'The document changed.' : 'The document did not change.');
  lines.push(selectedNow());
  if (!out?.ok) throw new Error(lines.join('\n'));
  return lines.join('\n');
}

// ---------- the tool list ----------

const ids = { type: 'array', items: { type: 'string' }, description: 'Object or group names (o12, g3). Leave out to use the current selection.' };
const boardInput = (what) => ({ type: 'string', description: `The board ${what}: its short name (b3) or, in Print Pages, a page number as printed ("3"), a parent ("A-Parent") or "overflow".` });
const POSITIONS = 'Positions are px from the top-left of a board, y downwards.';

export const TOOLS = [
  {
    kind: 'read',
    name: 'get_document',
    description: `Lists the document in front (and names the others open in tabs): its boards (in Print Pages: the pages in order with their printed numbers, sides and parents, the parent pages, the overflow), layers, every object (short name, kind, the board it is on, position and size on that board, paint; type with its wording, font, alignment and baseline start) and the selection, plus the panel's mode. Page numbers in type show as {page} and {pages}. Call it first, and again after big changes. ${POSITIONS}`,
    input_schema: {
      type: 'object',
      properties: { layer: { type: 'string', description: 'Only this layer (L2), for big documents.' }, board: boardInput('whose objects alone to list, for big documents') },
    },
    run: (a) => outline(a),
  },
  {
    kind: 'read',
    name: 'get_object',
    description: 'One object in full as JSON: its anchor points ({x, y, ix, iy, ox, oy} with absolute handle positions), paint, stroke settings and type settings (text.m is its placement matrix; m[4], m[5] the baseline start). All coordinates are relative to the top-left of the board it is on, named in "board". Page numbers in the wording show as {page} and {pages}.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: (a) => objectJson(objectsOf([a.id])[0]),
  },
  {
    kind: 'read',
    name: 'look_window',
    description: "Shows the app's window as the user sees it: the panels, the toolbar, the canvas with the document in front and any menu or dialog of the page's that is open (not the menu bar, which is the system's). Use it to check anything you changed in the app itself; look shows only the artwork. area looks closer at a part of it, in the window's pixels.",
    input_schema: { type: 'object', properties: { area: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'] } } },
    run: lookWindow,
  },
  {
    kind: 'read',
    name: 'look',
    description: 'Renders part of the document to a picture so you can see it: a board (the active one unless named), the selection, or everything. A page is drawn as it prints, with its parent page\'s artwork and its own page numbers. Use it to check your work.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['board', 'page', 'artboard', 'selection', 'everything'], description: 'board (page and artboard mean the same): one board. Default board.' },
        board: boardInput('to show; default the active one'),
        max: { type: 'number', description: 'Longest side of the picture in px, 256 to 1568. Default 1024.' },
      },
    },
    run: look,
  },
  {
    kind: 'view',
    name: 'select',
    description: 'Selects objects or groups, as clicking them would. Many commands act on the selection.',
    input_schema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, description: 'Empty to select nothing.' }, mode: { type: 'string', enum: ['replace', 'add', 'remove'] } },
      required: ['ids'],
    },
    run: (a) => {
      const objs = a.ids.length ? objectsOf(a.ids) : [];
      if (a.mode === 'remove') { for (const o of objs) ed.selection.delete(o.id); changed('selection'); } else select(objs.map((o) => o.id), a.mode === 'add');
      return `Selected: ${selectedObjects().map((o) => short(o.id, 'o')).join(', ') || 'nothing'}.`;
    },
  },
  {
    kind: 'command',
    name: 'run_command',
    description: `Runs a ${NAME} menu command, exactly as choosing it from the menu would; most act on the selection, so select first. Names say what they do (pathfinder.unite, object.group, object.outline-stroke, type.outlines, edit.undo, view.fit...). Commands marked with a dialog wait for the user to fill it in.`,
    input_schema: { type: 'object', properties: { id: { type: 'string', description: 'The command id.' } }, required: ['id'] },
    run: runCommand,
  },
  {
    kind: 'outward',
    name: 'save_file',
    description: `Saves or exports the open document as a file, with no save window to wait for. file is the whole path, or only a name to put it beside the document (in the user's Documents if it has never been saved). Its ending says what is made: .${EXT} (or .ai) saves the document itself there, as Save As does; .png, .pdf, .svg and the other export formats export it. options fills in the export's own settings by the names on screen, as { "Scale": "2x", "Background": "White" }; the rest stay as the app has them. Save only what the user asked to have saved, where they said. A file already there is only replaced if the user says so when asked. For anything else that asks where to save (assets.export, slices), give its command id as command, and a folder as file if it wants one.`,
    input_schema: { type: 'object', properties: { file: { type: 'string', description: 'The whole path, or a name.' }, options: { type: 'object', description: 'Settings by their names on screen.' }, command: { type: 'string', description: 'The command to save with, when the ending doesn\'t say.' } }, required: ['file'] },
    run: saveAsFile,
  },
  {
    kind: 'edit',
    name: 'delete',
    description: 'Deletes objects, or whole groups by their group name.',
    input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, description: 'Object or group names (o12, g3).' } }, required: ['ids'] },
    run: deleteTool,
  },
  {
    kind: 'edit',
    name: 'set_style',
    description: 'Changes paint and other settings of objects. Colours are "#rrggbb" or "none".',
    input_schema: {
      type: 'object',
      properties: {
        ids,
        fill: { type: 'string' }, stroke: { type: 'string' }, strokeWidth: { type: 'number' },
        cap: { type: 'string', enum: CAPS }, join: { type: 'string', enum: JOINS },
        dash: { type: 'array', items: { type: 'number' }, description: 'Dash and gap lengths; [] for a solid line.' },
        opacity: { type: 'number', description: '0 to 1.' }, blend: { type: 'string', enum: BLENDS },
        name: { type: 'string' }, visible: { type: 'boolean' }, locked: { type: 'boolean' },
      },
    },
    run: setStyle,
  },
  {
    kind: 'edit',
    name: 'transform',
    description: `Moves, scales, resizes, rotates, reflects or shears objects as one, about the centre of their bounds unless an origin is given. Angles are degrees, anticlockwise. Set copy to transform a copy instead. move_to's x, y (the new top-left of the bounds) and origin are measured from the top-left of the board given in board, else of the board the objects are on now; move_to with another board moves them onto it. ${POSITIONS}`,
    input_schema: {
      type: 'object',
      properties: {
        ids,
        op: { type: 'string', enum: ['move', 'move_to', 'scale', 'resize', 'rotate', 'reflect', 'shear'] },
        dx: { type: 'number' }, dy: { type: 'number' },
        x: { type: 'number', description: 'move_to: new left edge on the board.' }, y: { type: 'number', description: 'move_to: new top edge on the board.' },
        board: boardInput('move_to and origin are measured on; default the one the objects are on'),
        sx: { type: 'number', description: 'scale: horizontal %.' }, sy: { type: 'number', description: 'scale: vertical % (default same as sx).' },
        width: { type: 'number', description: 'resize: new width in px.' }, height: { type: 'number', description: 'resize: new height in px.' },
        angle: { type: 'number' }, axis: { type: 'string', enum: ['vertical', 'horizontal'] },
        origin: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
        copy: { type: 'boolean' },
      },
      required: ['op'],
    },
    run: transform,
  },
  {
    kind: 'edit',
    name: 'align',
    description: 'Aligns objects (groups count as one) to each other or to the board they are on (to: artboard), or distributes three or more evenly (hspace, vspace). With key, one of the ids, the others are aligned to it and it stays put; gap then distributes with exactly that many points between them.',
    input_schema: {
      type: 'object',
      properties: { ids, how: { type: 'string', enum: ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom', 'hspace', 'vspace'] }, to: { type: 'string', enum: ['selection', 'artboard'] }, key: { type: 'string' }, gap: { type: 'number' } },
      required: ['how'],
    },
    run: alignTool,
  },
  {
    kind: 'edit',
    name: 'offset_path',
    description: 'Object > Path > Offset Path: adds an outline the given distance outside each path (inside if negative).',
    input_schema: { type: 'object', properties: { ids, distance: { type: 'number' }, join: { type: 'string', enum: ['miter', 'round', 'bevel'] } }, required: ['distance'] },
    run: offsetTool,
  },
  {
    kind: 'edit',
    name: 'insert_svg',
    description: 'Draws new artwork from SVG markup, as File > Place would, onto the current layer. SVG coordinates are px from the top-left of the board given (default the active one; any page, parent page or the overflow will do). <text> becomes live type, and {page} / {pages} in it become automatic page numbers. Several shapes come in as one group unless group is false.',
    input_schema: {
      type: 'object',
      properties: {
        svg: { type: 'string', description: 'A complete <svg> element with xmlns.' },
        board: boardInput('to draw on; default the active one'),
        name: { type: 'string' }, group: { type: 'boolean' },
      },
      required: ['svg'],
    },
    run: insertSvg,
  },
  {
    kind: 'edit',
    name: 'create_text',
    description: `Adds point type, as clicking with the Type tool and typing would. x, y is where the first line's baseline is anchored (its start; with align right, its end; centre, its middle), in px from the top-left of the board given (default the active one). {page} in the wording is an automatic page number and {pages} the page count: on a page it shows that page's number; on a parent page each page using the parent shows its own number (on a mirrored parent, left-hand pages show it mirrored across the page with left and right alignment swapped).`,
    input_schema: {
      type: 'object',
      properties: {
        content: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
        board: boardInput('to put it on; default the active one'),
        family: { type: 'string', description: 'An installed font family, e.g. Arial.' }, style: { type: 'string', description: 'e.g. Regular, Bold.' },
        size: { type: 'number' }, tracking: { type: 'number' }, leading: { type: 'number' },
        fill: { type: 'string' }, align: { type: 'string', enum: ['left', 'center', 'right'] }, name: { type: 'string' },
      },
      required: ['content', 'x', 'y'],
    },
    run: createText,
  },
  {
    kind: 'edit',
    name: 'set_text',
    description: 'Changes the wording or type settings of live type. Changing the wording drops letter-by-letter styling. {page} and {pages} in the wording are automatic page numbers, as in create_text.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, content: { type: 'string' }, family: { type: 'string' }, style: { type: 'string' },
        size: { type: 'number' }, tracking: { type: 'number' }, leading: { type: 'number' }, align: { type: 'string', enum: ['left', 'center', 'right'] },
      },
      required: ['id'],
    },
    run: setText,
  },
  {
    kind: 'edit',
    name: 'layer',
    description: 'Makes, renames, shows, hides, locks, unlocks, activates or deletes a layer, or moves objects onto one (move_objects puts them on top of it).',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['new', 'rename', 'activate', 'show', 'hide', 'lock', 'unlock', 'delete', 'move_objects'] },
        layer: { type: 'string', description: 'The layer (L2); not for new.' }, name: { type: 'string' }, ids,
      },
      required: ['action'],
    },
    run: layerTool,
  },
  {
    kind: (a) => (a?.action === 'list' || !a?.action ? 'read' : 'code'),
    name: 'extensions',
    description: `The app's extensions: every feature added to ${NAME} beyond its core, shipped or the user's own. list (the default) says where each comes from (shipped, or the user's workspace), whether it is turned off, a copy of a shipped one, waiting for review, or failed to start. disable and enable turn one off or on; fork copies a shipped one into the workspace (extensions/<id>), where it takes the shipped one's place and can be changed. remove takes one of the user's own out of the workspace (it stays in Versions, and the user can put it back): only when they ask, or when what you made replaces it. disable, enable, fork and remove reload the page, keeping the document. list also names the user's mods that the app has changed under since they were written; once one is brought up to date (or found still to work), updated says so (id: the extension's id, or a replaced file's path such as app/js/render.js). For a copy of a shipped extension or a replaced file whose original changed, merge carries the app's update into it, keeping the user's changes, and reloads the page; when something conflicts it changes nothing and says what, and .updates/ has the merge done as far as it goes with the conflicts marked: show the user both versions and let them choose, never pick one quietly. bug-fix gives a changed core extension the Bug Fix tag in the Extensions Library, beside Modded: call it when your change made something work that didn't work as it was meant to, once you have seen it work. Not for a new option, a different look or behaviour the user prefers: that is Modded alone. A change with both gets it too. not-bug-fix takes the tag off.`,
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['list', 'disable', 'enable', 'fork', 'remove', 'updated', 'merge', 'bug-fix', 'not-bug-fix'] }, id: { type: 'string', description: 'The extension, for every action but list (or a replaced file\'s path, for updated and merge).' } },
    },
    run: extensionsTool,
  },
  {
    kind: (a) => (a?.action === 'list' || !a?.action ? 'read' : 'code'),
    name: 'library',
    description: `The Tools Library: every tool, panel and menu function of ${NAME} that isn't an extension, with the files each lives in. list (the default; find narrows it) gives their ids (tool:curvature, panel:pathfinder, function:group) and whether each is core, modded, custom or turned off. To change a built-in one, call change with its id: it copies the part's main file (or file, another one of its files) into the workspace at the same path under app/, where the copy takes the shipped one's place, and marks that part Modded; edit the copy, then reload_app. on and off turn one on or off at once. bug-fix tags a changed one Bug Fix, once your change made something work that didn't work as it was meant to; not-bug-fix takes the tag off. original puts one back as it shipped (the mod stays in Versions) and reloads the page: only when the user asks for it. A tool that comes from an extension is changed with the extensions tool.`,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'change', 'on', 'off', 'original', 'bug-fix', 'not-bug-fix'] }, id: { type: 'string', description: 'The part, for every action but list.' },
        find: { type: 'string', description: 'For list: words to look for.' }, file: { type: 'string', description: 'For change: another file of the app\'s to copy, such as js/geometry.js.' },
      },
    },
    run: async (input) => (await import('./tools-library.js')).libraryAction(input),
  },
  {
    kind: 'code',
    name: 'save_picture',
    description: 'Puts a picture into the user\'s workspace as a file, so a theme, brush, icon or anything else in an extension can use it. Your file tools write only text; this is how a picture gets there. The picture is one the user gave in this chat (picture: its number, told with the prompt it came with; the latest if you name neither), or a picture in the open document (object: its short name, o12), which comes at its full size. file is where it goes in the workspace, under extensions/<id>/ or app/; its ending (.png, .jpg, .webp, .gif) says the format, and the picture is converted if it is another. max_side makes it smaller: give about twice the size it will be shown at, since a big picture costs memory for as long as it is on screen. Afterwards, name the file in the extension (a stylesheet beside it: url("sky.png"); a theme: addTheme\'s picture: \'sky.png\') and call reload_app.',
    input_schema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Such as extensions/summer-theme/sky.png.' },
        picture: { type: 'number', description: 'The number of a picture the user gave in this chat.' },
        object: { type: 'string', description: 'A picture in the open document instead, by its short name.' },
        max_side: { type: 'number', description: 'The longer side, in pixels, at most.' },
      },
      required: ['file'],
    },
    run: savePicture,
  },
  {
    kind: 'script',
    name: 'run_script',
    description: `Runs JavaScript inside ${NAME}, with the whole program at hand, for what the other tools can't do. The code is the body of an async function that receives one object, app, and returns a JSON-safe value (keep it small; answers are cut at ${SCRIPT_LIMIT} characters). Outside Auto mode the user is shown the code and asked first, every time.
app holds everything editor.js exports at the top level (app.ed is the editor state and app.ed.doc the open document; app.checkpoint, app.changed, app.select, app.selectedObjects, app.boundsOf…), and the modules by name: app.doc (doc.js, the document model; not the document itself), app.geometry, app.commands (app.commands.run(id) runs a menu command), app.boards (pages, numbering, whose artwork is whose), app.pages (that and Print Pages's own functions), app.type, app.structure, app.paths, app.transform, app.artboards, app.markup, app.render, app.view, app.runs, app.ink. app.idOf('o12') turns a short name into an object's id, app.nameOf(id) back; app.runTool(name, input) calls the other tools.
Rules: call app.checkpoint() before changing the document (that is what makes it undoable) and app.changed() after. The document itself is in document coordinates (each board has its own x, y), not board-relative ones. Never change doc.pdf, doc.slices, doc.perspective, a board's section or a group look in place: replace them with new objects. Page numbers in text.content are the characters U+FFFC (page number) and U+FFFB (page count). If ${NAME}'s source is at hand (its CLAUDE.md, app/js), read it for the API.`,
    input_schema: { type: 'object', properties: { code: { type: 'string', description: 'The body of an async function (app) => { … }.' } }, required: ['code'] },
    run: runScript,
  },
];

// The tools extensions add (registry.js agentTools), shaped as the built-in ones.
const KINDS = new Set(['read', 'view', 'edit', 'outward', 'script', 'code']);

// save_picture: the bytes as they are when the format and size already do,
// else drawn again.
const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
async function savePicture({ file, picture, object, max_side: most }) {
  const ws = window.bridge?.workspace;
  if (!ws?.savePicture) throw new Error(`${NAME} has to be restarted before pictures can be saved.`);
  const type = PICTURE_TYPES[/\.(\w+)$/.exec(file)?.[1]?.toLowerCase()];
  if (!type) throw new Error('The file\'s name has to end in .png, .jpg, .webp or .gif.');
  let url;
  if (object) {
    const o = findObject(ed.doc, long(object))?.obj;
    url = o?.image && assets.get(o.image.ref);
    if (!url) throw new Error(`${object} isn't a picture in the open document.`);
  } else url = (await import('./claude.js')).givenPicture(picture);
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(typeof url === 'string' ? url : '');
  if (!m) throw new Error('That picture can\'t be read.');
  const raw = atob(m[2]);
  let bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: m[1] }));
  const scale = most > 0 ? Math.min(1, most / Math.max(bitmap.width, bitmap.height)) : 1;
  const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
  if (scale < 1 || m[1] !== type) {
    if (type === 'image/gif') throw new Error('A picture can\'t be made into a GIF or made smaller as one. Use .png, .jpg or .webp.');
    const canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    g.drawImage(bitmap, 0, 0, w, h);
    bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.9 })).arrayBuffer());
  }
  bitmap.close();
  const r = await ws.savePicture(file, bytes);
  if (!r?.ok) throw new Error(r?.message || 'The picture could not be saved.');
  return `${r.message} (${w}×${h} px, ${Math.max(1, Math.round(bytes.length / 1024))} KB).`;
}

// The extensions tool: the list comes from the main process (what is there,
// turned off, forked), the page (started or failed) and the review.
async function extensionsTool({ action = 'list', id } = {}) {
  const ws = window.bridge?.workspace;
  if (!ws?.extensions) throw new Error(`This copy of ${NAME} can't manage extensions.`);
  if (action !== 'list') {
    if (!id) throw new Error(`${action} needs the id of an extension.`);
    const r = await ws.extension(action, id);
    if (!r?.ok) throw new Error(r?.message || 'That did not work.');
    return r.message;
  }
  const [found, waiting, mods] = await Promise.all([ws.extensions(), ws.review().catch(() => []), ws.mods?.().catch(() => []) || []]);
  const status = new Map(extensionStatus().map((x) => [x.id, x]));
  const lines = found.map((e) => {
    const st = status.get(e.id);
    const notes = [e.source === 'base' ? 'shipped' : e.forked ? `the user's copy of a shipped one${e.bugFix ? ' (tagged Bug Fix)' : ''}` : 'the user\'s own'];
    if (e.disabled) notes.push('turned off');
    else if (e.error || st?.status === 'failed') notes.push(`failed to start: ${e.error || st?.error}`);
    if (waiting.some((w) => w.unit === `extensions/${e.id}`)) notes.push('waiting for the user to accept it');
    if (e.category) notes.push(`for ${e.category}`);
    if (e.medium) notes.push(`only in ${e.medium} documents`);
    const mod = mods.find((m) => m.unit === `extensions/${e.id}`);
    if (mod) notes.push(`needs updating for this version of the app: ${mod.lines.join('; ')}`);
    return `- ${e.id} (${e.name}${e.version ? ` ${e.version}` : ''}): ${notes.join(', ')}${e.description ? `. ${e.description}` : ''}`;
  });
  for (const m of mods.filter((x) => x.unit.startsWith('app/'))) lines.push(`- ${m.unit} (a replaced file of the app): needs updating for this version of the app: ${m.lines.join('; ')}`);
  if (mods.length) lines.push('', 'The workspace\'s CLAUDE.md lists what changed under each mod, and .updates/ has the old and new code.');
  return lines.length ? lines.join('\n') : 'No extensions.';
}
function extensionTools() {
  return agentTools.entries().filter(([name]) => !TOOLS.some((t) => t.name === name)).map(([name, t]) => ({
    name,
    description: String(t.description || name),
    input_schema: t.input_schema && typeof t.input_schema === 'object' ? t.input_schema : { type: 'object', properties: {} },
    kind: typeof t.kind === 'function' || KINDS.has(t.kind) ? t.kind : 'edit',
    run: t.run,
    label: t.label,
  }));
}
const allTools = () => [...TOOLS, ...extensionTools()];
const toolNamed = (name) => TOOLS.find((x) => x.name === name) || extensionTools().find((x) => x.name === name);

// The command list goes in run_command's description once the commands are known.
export function toolDefinitions() {
  const list = commandList().map((id) => (DIALOGS.test(id) ? `${id} (dialog)` : id)).join(', ');
  return allTools().map((t) => ({
    name: t.name,
    description: t.name === 'run_command' ? `${t.description}\nCommands: ${list}` : t.description,
    input_schema: t.input_schema,
    eager_input_streaming: true,
  }));
}

// What a call would do, for the mode to judge: 'read', 'view', 'edit',
// 'outward', 'script' or 'code' (a change to the app's own files).
export function kindOf(name, input) {
  const t = toolNamed(name);
  if (!t) return 'read';
  if (typeof t.kind === 'function') return t.kind(input || {});
  return t.kind === 'command' ? commandKind(String(input?.id || '')) : t.kind;
}

// A line for the panel saying what a call does.
export function labelOf(name, input = {}) {
  const list = (v) => (v?.length ? v.join(', ') : 'selection');
  // A board given by its printed page number reads better as "page 3".
  const on = (b) => (/^(\d+|[ivxlcdm]+)$/i.test(String(b)) ? `page ${b}` : b);
  switch (name) {
    case 'get_document': return input.board ? `Read what is on ${on(input.board)}` : 'Read the document';
    case 'get_object': return `Read ${input.id}`;
    case 'look': return input.target === 'selection' || input.target === 'everything' ? `Look at the ${input.target}` : `Look at ${input.board ? on(input.board) : 'the board'}`;
    case 'select': return input.ids?.length ? `Select ${list(input.ids)}` : 'Deselect';
    case 'run_command': return `Run ${input.id}`;
    case 'delete': return `Delete ${list(input.ids)}`;
    case 'set_style': return `Restyle ${list(input.ids)}`;
    case 'transform': return `${input.op ?? 'Transform'} ${list(input.ids)}`;
    case 'align': return `Align ${input.how} ${list(input.ids)}`;
    case 'offset_path': return `Offset ${input.distance}px`;
    case 'insert_svg': return `Draw ${input.name ? `"${input.name}"` : 'artwork'}${input.board ? ` on ${on(input.board)}` : ''}`;
    case 'create_text': return `Type "${String(input.content ?? '').slice(0, 30)}"${input.board ? ` on ${on(input.board)}` : ''}`;
    case 'set_text': return `Edit type ${input.id}`;
    case 'layer': return `Layer: ${input.action}${input.layer ? ` ${input.layer}` : ''}`;
    case 'look_window': return 'Look at the window';
    case 'run_script': return 'Run a script';
    case 'save_file': return `Save as ${input.file}`;
    case 'save_picture': return `Save ${input.object ? `picture ${input.object}` : input.picture ? `picture ${input.picture}` : 'your picture'} as ${input.file}`;
    case 'library': return input.action && input.action !== 'list' ? { change: 'Change', on: 'Turn on', off: 'Turn off', original: 'Go back to the original', 'bug-fix': 'Tag as a bug fix', 'not-bug-fix': 'Untag as a bug fix' }[input.action] + ` ${input.id}` : 'List the tools';
    case 'extensions': return input.action && input.action !== 'list' ? `${input.action[0].toUpperCase()}${input.action.slice(1)} the ${input.id} extension` : 'List the extensions';
    default: {
      const t = toolNamed(name);
      if (typeof t?.label === 'function') { try { return String(t.label(input)); } catch { /* the name will do */ } }
      return name;
    }
  }
}

// Checks input against the tool's schema: required keys and plain types. With
// eager input streaming the API leaves this to us, and a reply cut short can
// leave a tool's input incomplete.
function check(schema, input, where = 'input') {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return `${where} must be an object`;
  for (const k of schema.required || []) if (input[k] === undefined) return `${where} is missing ${k}`;
  for (const [k, v] of Object.entries(input)) {
    const s = schema.properties?.[k];
    if (!s || v === undefined) continue;
    const t = Array.isArray(v) ? 'array' : typeof v;
    if (s.type === 'number' && (t !== 'number' || !Number.isFinite(v))) return `${k} must be a number`;
    if (s.type !== 'number' && s.type && s.type !== t) return `${k} must be ${s.type === 'array' ? 'an' : 'a'} ${s.type}`;
    if (s.enum && !s.enum.includes(v)) return `${k} must be one of ${s.enum.join(', ')}`;
    if (s.type === 'object') { const e = check(s, v, k); if (e) return e; }
  }
  return null;
}

// Runs one call. Resolves { content, isError }. The change it made is
// delivered before it answers (flushChanges), so the page layout and page
// numbers are already right for the next call, frames or no frames.
// One of an agent's calls, run in the agent's own place (tabs.js behind()), so
// what the user is looking at stays put.
export async function runBehind(name, input) {
  try {
    return await behind(() => runTool(name, input));
  } catch (err) {
    return { content: String(err?.message || err), isError: true };
  }
}
export async function runTool(name, input) {
  const t = toolNamed(name);
  if (!t) return { content: `There is no tool ${name}.`, isError: true };
  const bad = check(t.input_schema, input);
  if (bad) return { content: `Invalid input: ${bad}.`, isError: true };
  if (loading.busy()) return { content: `${NAME} is busy opening, placing or exporting a file. Try again in a moment.`, isError: true };
  const makes = name !== 'run_command' && ['edit', 'script'].includes(kindOf(name, input)), keepTo = makes && notes();
  if (keepTo && keepTo !== told) { told = keepTo; return { content: `Nothing has been done yet. First read this, make what you were about to do fit it, then call again.\n${keepTo}`, isError: true }; }
  try {
    const out = await agentWork(() => t.run(input));
    flushChanges();
    const brief = makes && notes(true);
    return { content: brief && typeof (out ?? '') === 'string' ? `${out ?? 'Done.'}\n${brief}` : out ?? 'Done.', isError: false };
  } catch (err) {
    flushChanges();
    return { content: String(err?.message || err), isError: true };
  }
}
