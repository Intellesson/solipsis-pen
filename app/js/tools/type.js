// The type tools. Type (T): click for point type, drag a box for area
// type that wraps, click existing type to edit it. Esc (or Ctrl+Enter)
// finishes and selects the type. Clicking the edge of a path puts the type in
// it (a closed path) or along it (an open one), and Alt swaps the two; the
// Area Type and Type on a Path tools do one or the other wherever the path is
// clicked. The Vertical tools set columns. Touch Type (Shift+T) moves, turns
// and stretches single letters.
// A hidden textarea takes the typing, so the keyboard, clipboard and input
// methods all work as usual; the letters and caret are drawn on the canvas.

import {
  ed, changed, checkpoint, select, drawingLayer, insertObjects, flash,
} from '../editor.js';
import { findObject, newPath, DEFAULT_STYLE } from '../doc.js';
import { applyMatrix, invert, subpaths, mapNodes, pathData, pointInPolygon, flatten } from '../geometry.js';
import { relayout, relayoutNow, layoutOf, typeStyle, alongPath, isFrame, frameHeight, frameShapes, resizeFrame } from '../type.js';
import { respell, styleAt, styleRange } from '../runs.js';
import { movedEnough, rectFrom, setHover, editableObjects, setCursor, typeCursor, selectCursor } from './common.js';
import { nearestOnPath, nearScreen, HIT } from './pathedit.js';
import { typeHooks } from './select.js';

const input = document.getElementById('type-input');
// The text being edited: { id, version, typedAt, was }. version and typedAt are
// for undo steps; was is the path the type was put on, to give back if nothing
// is typed.
let session = null;
let held = false;   // highlighted letters kept while the Eyedropper is in hand
let drag = null;

const current = () => {
  const obj = session && findObject(ed.doc, session.id)?.obj;
  return obj?.text ? obj : null;
};

// ---------- caret ----------

const lineAt = (lines, i) => lines.findLastIndex((l) => i >= l.start);

function renderCaret() {
  const obj = current(), l = obj && layoutOf(obj);
  if (!l) {
    ed.ui.caret = null;
    changed('overlay');
    return;
  }
  const map = applyMatrix(obj.text.m);
  const path = (...pts) => `M${pts.map(([x, y]) => map(x, y).join(' ')).join('L')}`;
  const a = input.selectionStart, b = input.selectionEnd;
  // The panels show, and change, the letters in this range.
  const was = ed.ui.typing;
  if (was?.id !== obj.id || was.from !== a || was.to !== b) {
    ed.ui.typing = { id: obj.id, from: a, to: b, next: null };
    changed('style');
  }
  const xAt = (line, i) => line.xs[Math.min(line.xs.length - 1, Math.max(0, i - line.start))];
  // Points along a line from one distance to another, `off` below its baseline.
  const trace = (line, from, to, off) => {
    const n = line.curved ? Math.max(2, Math.min(200, Math.ceil(Math.abs(to - from) / 3))) : 1;
    return Array.from({ length: n + 1 }, (_, k) => line.map(from + ((to - from) * k) / n, off));
  };
  const { text } = obj;
  const outline = (s) => pathData({ nodes: mapNodes(s.nodes, map), closed: !!s.closed });
  const caret = {
    at: null, boxes: [],
    // The baselines, or the path the type is on, and the shape it fills.
    lines: text.path ? [outline(text.path)]
      : [...l.lines.map((n) => path(...trace(n, n.xs[0], Math.max(n.xs[n.xs.length - 1], n.xs[0] + 1), 0))),
        ...(isFrame(obj) ? frameShapes(obj).map((s) => pathData(s)) : [])],
  };
  if (a === b) {
    const line = l.lines[lineAt(l.lines, a)], x = xAt(line, a);
    caret.at = path(line.map(x, line.descent), line.map(x, -line.ascent));
  } else {
    l.lines.forEach((line, k) => {
      const end = k + 1 < l.lines.length ? l.lines[k + 1].start : line.end;
      if (b <= line.start || a >= end) return;
      const x0 = xAt(line, a), x1 = xAt(line, b);
      caret.boxes.push(`${path(...trace(line, x0, x1, -line.ascent), ...trace(line, x1, x0, line.descent))}Z`);
    });
  }
  ed.ui.caret = caret;
  changed('overlay');
}

// The character position nearest to canvas point p.
function indexAt(obj, p) {
  const l = layoutOf(obj), inv = invert(obj.text.m);
  if (!l || !inv) return obj.text.content.length;
  const [x, y] = applyMatrix(inv)(p.x, p.y);
  const line = l.lineAt ? l.lineAt(x, y) : l.lines.find((n) => y <= n.y + n.descent) || l.lines[l.lines.length - 1];
  return indexIn(l, line, line.along ? line.along(x, y) : x);
}

// The last place for the caret on a line. Where the wording only wraps, the
// place after its last letter is the start of the next line, so it is the one
// before the space there.
function endOf(l, line) {
  const next = l.lines[l.lines.indexOf(line) + 1], last = line.start + line.xs.length - 1;
  return next && next.start === last && last > line.start ? last - 1 : last;
}

// The place on a line nearest to s along it.
function indexIn(l, line, s) {
  const most = endOf(l, line) - line.start;
  let best = 0;
  line.xs.forEach((v, i) => { if (i <= most && Math.abs(v - s) < Math.abs(line.xs[best] - s)) best = i; });
  return line.start + best;
}

// Selects from where a selection began (from) to where it is now (to).
const selectTo = (from, to) => input.setSelectionRange(Math.min(from, to), Math.max(from, to), to < from ? 'backward' : 'forward');

// Up, Down, Home and End go by the lines as they are set, which the hidden
// field knows nothing of. True if the key was one of them.
let upDown = null;   // how far along the line Up and Down keep to: { x, at }
function moveCaret(e) {
  const obj = current(), l = obj && layoutOf(obj);
  if (!l || obj.text.vertical || e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return false;
  const back = input.selectionDirection === 'backward';
  const at = back ? input.selectionStart : input.selectionEnd, from = back ? input.selectionEnd : input.selectionStart;
  const k = lineAt(l.lines, at), line = l.lines[k];
  let to;
  if (e.key === 'Home') to = line.start;
  else if (e.key === 'End') to = Math.max(at, endOf(l, line));
  else {
    const x = upDown?.at === at ? upDown.x : line.xs[Math.min(line.xs.length - 1, at - line.start)];
    const next = l.lines[k + (e.key === 'ArrowUp' ? -1 : 1)];
    to = next ? indexIn(l, next, x) : e.key === 'ArrowUp' ? 0 : obj.text.content.length;
    upDown = { x, at: to };
  }
  selectTo(e.shiftKey ? from : to, to);
  renderCaret();
  return true;
}

// The word at place i, or with whole the paragraph: [from, to].
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
function wordAt(content, i, whole) {
  const from = content.lastIndexOf('\n', i - 1) + 1, cut = content.indexOf('\n', i), to = cut < 0 ? content.length : cut;
  if (whole || from === to) return [from, to];
  const parts = [...words.segment(content.slice(from, to))], at = i - from;
  const w = parts.find((s) => at >= s.index && at < s.index + s.segment.length) || parts[parts.length - 1];
  return [from + w.index, from + w.index + w.segment.length];
}

// The letter whose box is under p, in the topmost type there: { obj, at }.
// Letters have gaps and holes, so this is what counts as clicking on type.
export function letterAt(p) {
  for (const obj of editableObjects()) {
    const l = obj.text && layoutOf(obj), inv = l && invert(obj.text.m);
    if (!inv) continue;
    const [x, y] = applyMatrix(inv)(p.x, p.y);
    for (const [at, cell] of l.cells) {
      if (pointInPolygon({ x, y }, cell.pts.map(([px, py]) => ({ x: px, y: py })))) return { obj, at };
    }
  }
  return null;
}

// The topmost text box p is in, on its letters or not.
function boxAt(p) {
  return editableObjects().find((o) => isFrame(o) && frameShapes(o).some((s) => pointInPolygon(p, flatten(s, 8)))) || null;
}

// ---------- editing ----------

// Extensions' say before type is edited by a click at letter at of it:
// start(obj, at) gives { obj, at } to edit instead, or nothing. done(obj) hears
// when editing ends.
export const beforeEdit = new Set();

let begun = null;
export function onBeginType(fn) { begun = fn; }

async function edit(obj, from, to = from, fresh = false) {
  if (!session || session.id !== obj.id) {
    finishType();
    if (!fresh) checkpoint();
    session = { id: obj.id, version: ed.version, typedAt: 0 };
    begun?.();
  }
  upDown = null;
  select([obj.id]);
  const { family, style, size, tracking } = styleAt(obj, Math.max(0, Math.min(from, to) - (from === to ? 1 : 0)));
  Object.assign(typeStyle, { family, style, size, tracking, leading: obj.text.leading, align: obj.text.align });
  input.value = obj.text.content;
  input.focus({ preventScroll: true });
  selectTo(from, to);
  if (!layoutOf(obj) && !await relayout(obj, true)) flash('Could not load a font for this text.');
  renderCaret();
}

// What is being typed, put aside while an agent's call has the editor (tabs.js
// behind()) and given back after it.
export function takeTyping() {
  const kept = { session, held, upDown };
  session = upDown = null;
  held = false;
  return kept;
}
export function giveTyping(kept) {
  ({ session, held, upDown } = kept);
  if (!session) return;
  const obj = current();
  if (!obj) finishType();
  else if (input.value !== obj.text.content) reloadType();
}

// Extensions' say over emptied type: a test (obj) => true keeps it.
export const keepEmptyType = new Set();

// Ends editing. Text left empty goes away; a path that was to carry it comes back.
export function finishType() {
  if (!session) return;
  const f = findObject(ed.doc, session.id), { was } = session;
  session = null;
  held = false;
  upDown = null;
  ed.ui.typing = null;
  if (f?.obj.text && !f.obj.text.content.trim() && ![...keepEmptyType].some((keep) => keep(f.obj))) {
    if (was) f.layer.objects[f.index] = was;
    else f.layer.objects.splice(f.index, 1);
    select([]);
  }
  ed.ui.caret = null;
  if (document.activeElement === input) input.blur();
  if (f?.obj) for (const h of beforeEdit) { try { h.done?.(f.obj); } catch (err) { console.error(err); } }
  changed();
}

input.addEventListener('input', async () => {
  const obj = current();
  if (!obj) return;
  // A pause, or a change of style, starts a new undo step.
  const now = Date.now();
  if (session.version !== ed.version || (session.typedAt && now - session.typedAt > 1000)) checkpoint();
  session.version = ed.version;
  session.typedAt = now;
  respell(obj, input.value.replace(/\r/g, ''), input.selectionStart, ed.ui.typing?.next);
  obj.name = obj.text.content.replace(/[\uFFFC\uFFFB]/g, '#').split('\n')[0].slice(0, 40) || 'Type';
  await relayout(obj, true);
  renderCaret();
});
// The field's own undo gives back only the wording, and the letters then took
// the look of their neighbours. Undo is the document's (app.js, reloadType()).
input.addEventListener('beforeinput', (e) => { if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') e.preventDefault(); });
document.addEventListener('selectionchange', () => { if (session && document.activeElement === input) renderCaret(); });

// Puts text in at the caret of the type being edited (a page number marker,
// say). False when nothing is being edited.
export function typeText(text) {
  if (!current()) return false;
  if (!held) input.focus({ preventScroll: true });
  input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input'));
  return true;
}

// The type being edited and the letters selected in it: { id, from, to }, or null.
export const typingAt = () => (current() ? { id: session.id, from: input.selectionStart, to: input.selectionEnd } : null);

// Carries editing on in object id, with letters from..to selected, in the
// same undo step: for extensions that move wording between objects
// (threaded text), after the one being edited changed or in another.
export function moveType(id, from, to = from) {
  const obj = findObject(ed.doc, id)?.obj;
  if (!session || !obj?.text) return;
  if (session.id !== id) {
    session.id = id;
    delete session.was;
    select([id]);
  }
  input.value = obj.text.content;
  input.setSelectionRange(from, to);
  renderCaret();
}

// Undo and redo while editing: takes up the wording the document now has.
export function reloadType() {
  const obj = current();
  if (!obj) { finishType(); return; }
  // Undoing a colour leaves the wording, and what is highlighted, as it was.
  if (input.value !== obj.text.content) {
    const at = Math.max(0, input.selectionStart + obj.text.content.length - input.value.length);
    input.value = obj.text.content;
    input.setSelectionRange(at, at);
  }
  if (!held) input.focus({ preventScroll: true });
  session.version = null;
  renderCaret();
}

// Hands a key back to the text being edited, after the panels had the focus.
export function resumeType(e) {
  if (!session || held) return false;
  input.focus({ preventScroll: true });
  if (e.key === 'Escape') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return true;
}

// The Eyedropper works on the letters highlighted with the Type tool: they stay
// highlighted while it is in hand (holdType(true), false if none are), but keys
// are the tools' then, not typing. holdType(false) carries on typing there.
export function holdType(on) {
  if (!session || (on && input.selectionStart === input.selectionEnd)) return false;
  held = on;
  if (on) input.blur(); else input.focus({ preventScroll: true });
  renderCaret();
  return true;
}
export const typeHeld = () => held && !!current();

let leave = null;
export function onLeaveType(fn) { leave = fn; }
input.addEventListener('keydown', (e) => {
  // Tab types a tab, as in Illustrator, rather than leaving the type.
  if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    e.stopPropagation();
    input.setRangeText('\t', input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input'));
    return;
  }
  if (moveCaret(e)) { e.preventDefault(); e.stopPropagation(); return; }
  if (e.key !== 'Escape' && !(e.key === 'Enter' && e.ctrlKey)) return;
  e.preventDefault();
  e.stopPropagation();
  const id = session?.id;
  finishType();
  leave();
  if (id && findObject(ed.doc, id)) select([id]);
});

// ---------- tool ----------

const blank = () => newPath([], true, { ...DEFAULT_STYLE, fill: '#000000', stroke: 'none' }, 'Type');

function create(p, w, vertical, h = 0) {
  const layer = drawingLayer();
  if (!layer) return;
  finishType();
  checkpoint();
  const o = blank();
  o.text = { content: '', ...typeStyle, w, ...(h > 0 && { h }), m: [1, 0, 0, 1, p.x, p.y], glyphs: [], ...(vertical && { vertical: true }) };
  insertObjects(layer, [o]);
  edit(o, 0, 0, true);
}

// What clicking obj at p with a type tool would do with it: 'area' to fill
// it, 'path' to run along it, or null to leave it alone. `on` is what the
// tool always does; the Type tool decides by the path, and only on its edge.
function useFor(obj, p, on) {
  if (!obj || obj.text || obj.image || obj.clip || obj.mask || obj.nodes.length < 2) return null;
  if (!editableObjects().includes(obj)) return null;
  if (!on && !(nearestOnPath(obj, p)?.dist <= HIT + 1)) return null;
  const kind = on || (obj.closed ? 'area' : 'path');
  return p.alt ? (kind === 'area' ? 'path' : 'area') : kind;
}

// Turns a path into type: the path stops being artwork and becomes the line
// the type follows, or the shape it fills, as in Illustrator.
function putOn(obj, kind, vertical, p) {
  finishType();
  const f = findObject(ed.doc, obj.id);
  if (!f) return;
  checkpoint();
  const parts = subpaths(obj).map((s) => ({ nodes: structuredClone(s.nodes), closed: !!s.closed }));
  const o = blank();
  if (obj.groups) o.groups = [...obj.groups];
  o.text = { content: '', ...typeStyle, w: 0, m: [1, 0, 0, 1, 0, 0], glyphs: [], ...(vertical && { vertical: true }) };
  const start = kind === 'path' ? alongPath(parts[0], p.x, p.y) : 0;
  if (kind === 'path') o.text.path = { ...parts[0], ...(start > 0 && { start }) };
  else o.text.area = parts.map((s) => ({ ...s, closed: true }));
  f.layer.objects[f.index] = o;
  edit(o, 0, 0, true);
  session.was = obj;
}

// What a click at p on obj edits, and from which letter: { obj, at }.
function clicked(obj, p) {
  const at = layoutOf(obj) ? indexAt(obj, p) : obj.text.content.length;
  if (session?.id !== obj.id) for (const h of beforeEdit) {
    try { const o = h.start?.(obj, at); if (o?.obj?.text) return o; } catch (err) { console.error(err); }
  }
  return { obj, at };
}

let press = null;   // the last press on type: { id, t, sx, sy, n }

// The Type tool and its variants. `on` is 'area' or 'path' for the tools that
// only work on a path.
const typeToolFor = (vertical, on) => ({
  cursor: typeCursor(on || 'new', vertical),

  down(p) {
    let obj = p.id ? findObject(ed.doc, p.id).obj : null;
    if (!obj?.text) obj = letterAt(p)?.obj || obj;
    if (!obj?.text) obj = boxAt(p) || obj;
    drag = null;
    if (obj?.text) {
      const hit = clicked(obj, p), { at } = hit;
      obj = hit.obj;
      // Two presses take a word, three the paragraph; Shift goes on from the caret.
      const now = performance.now(), again = press && press.id === obj.id && now - press.t < 400 && Math.hypot(p.sx - press.sx, p.sy - press.sy) <= 5;
      press = { id: obj.id, t: now, sx: p.sx, sy: p.sy, n: again ? press.n + 1 : 1 };
      const on = session?.id === obj.id;
      if (press.n > 1) {
        edit(obj, ...wordAt(obj.text.content, at, press.n > 2));
        return;
      }
      const from = on && p.shift ? (input.selectionDirection === 'backward' ? input.selectionEnd : input.selectionStart) : at;
      drag = { mode: 'select', id: obj.id, from };
      edit(obj, from, at);
      return;
    }
    const kind = useFor(obj, p, on);
    if (kind) putOn(obj, kind, vertical, p);
    else if (on) flash(on === 'path' ? 'Click a path to set type along it.' : 'Click a path to fill it with type.');
    else drag = { mode: 'new', start: p, moved: false };
  },

  move(p) {
    if (!drag) return;
    if (drag.mode === 'select') {
      const obj = current();
      if (!obj) return;
      const to = indexAt(obj, p);
      selectTo(drag.from, to);
      renderCaret();
    } else if (drag.moved || movedEnough(p, drag.start)) {
      drag.moved = true;
      ed.ui.marquee = rectFrom(drag.start, p);
      changed('overlay');
    }
  },

  up(p) {
    const d = drag;
    drag = null;
    if (d?.mode !== 'new') return;
    ed.ui.marquee = null;
    const box = rectFrom(d.start, p);
    // Columns hang from the top right corner of their box and fill its height.
    if (!d.moved || (vertical ? box.h : box.w) <= 4) create(d.start, 0, vertical);
    else if (vertical) create({ x: box.x + box.w, y: box.y }, box.h, true);
    // Too low for a line is as good as no height: the box is as tall as its lines.
    else create(box, box.w, false, box.h >= typeStyle.size * 1.3 ? box.h : 0);
  },

  hover(p) {
    const obj = p.id ? findObject(ed.doc, p.id)?.obj : null;
    const use = useFor(obj, p, on);
    setHover(obj?.text || use ? p.id : null);
    // What a click would do: edit type, set it along or in a path, or start new type.
    setCursor(typeCursor(obj?.text ? '' : use || (letterAt(p) || boxAt(p) ? '' : on || 'new'), vertical));
  },

  deactivate(next) {
    drag = null;
    ed.ui.marquee = null;
    if (next !== 'eyedropper' || !holdType(true)) finishType();
  },
});

export const typeTool = typeToolFor(false, null);
export const areaTypeTool = typeToolFor(false, 'area');
export const pathTypeTool = typeToolFor(false, 'path');
export const verticalTypeTool = typeToolFor(true, null);
export const verticalAreaTypeTool = typeToolFor(true, 'area');
export const verticalPathTypeTool = typeToolFor(true, 'path');

// ---------- Touch Type ----------
// Click a letter, then drag it or the corners of its box: the letter itself or
// the bottom left corner moves it (baseline shift, and the gap before it), top
// left stretches it upwards, bottom right sideways, top right both, and the
// circle above turns it. The settings are kept on that one letter (runs.js).

let touch = null;   // the letter picked: { id, at }
let grab = null;    // a drag on it

function touched() {
  const obj = touch && findObject(ed.doc, touch.id)?.obj;
  const cell = obj?.text && layoutOf(obj)?.cells.get(touch.at);
  return cell ? { obj, cell } : null;
}

// The corners of the letter's box and its grips, on the canvas.
function touchBox(obj, cell) {
  const map = applyMatrix(obj.text.m);
  const [tl, tr, br, bl] = cell.pts.map(([x, y]) => { const [cx, cy] = map(x, y); return { x: cx, y: cy }; });
  const up = Math.hypot(tl.x - bl.x, tl.y - bl.y) || 1, reach = 18 / ed.view.zoom;
  const top = { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 };
  const turn = { x: top.x + ((tl.x - bl.x) / up) * reach, y: top.y + ((tl.y - bl.y) / up) * reach, round: true, kind: 'turn' };
  return {
    corners: [tl, tr, br, bl],
    grips: [turn, { ...tl, kind: 'tall' }, { ...tr, kind: 'both' }, { ...br, kind: 'wide' }, { ...bl, kind: 'move' }],
  };
}

function showTouch() {
  const t = touched();
  if (!t) touch = null;
  const box = t && touchBox(t.obj, t.cell);
  ed.ui.touch = box && { d: `M${box.corners.map((c) => `${c.x} ${c.y}`).join('L')}Z`, grips: box.grips };
  changed('overlay');
}

const clampScale = (v) => Math.round(Math.min(10, Math.max(0.1, v)) * 1000) / 1000;

export const touchTypeTool = {
  cursor: selectCursor('T'),

  down(p) {
    grab = null;
    const t = touched(), box = t && touchBox(t.obj, t.cell);
    let kind = box?.grips.find((g) => nearScreen(p, g.x, g.y, HIT + 2))?.kind;
    if (!kind && box && pointInPolygon(p, box.corners)) kind = 'move';
    if (!kind) {
      const hit = letterAt(p);
      touch = hit && { id: hit.obj.id, at: hit.at };
      if (touch) { select([touch.id]); kind = 'move'; }
      else if (p.id) flash('Touch Type works on the letters of live type.');
      showTouch();
      if (!touch) return;
    }
    const { obj, cell } = touched(), inv = invert(obj.text.m);
    if (!inv) return;
    const here = applyMatrix(inv);
    const { rot, hs, vs, kx, shift } = styleAt(obj, touch.at);
    grab = { kind, here, from: { rot, hs, vs, kx, shift }, start: here(p.x, p.y), pts: cell.pts, angle: cell.angle, len: cell.len, down: p, moved: false };
  },

  move(p) {
    if (!grab) return;
    const t = touched();
    if (!t) { grab = null; return; }
    if (!grab.moved) {
      if (!movedEnough(p, grab.down)) return;
      grab.moved = true;
      checkpoint();
    }
    const { from, pts: [tl, tr, br, bl], start } = grab, q = grab.here(p.x, p.y);
    const along = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / (l * l); };
    const patch = {};
    if (grab.kind === 'move') {
      const dx = q[0] - start[0], dy = q[1] - start[1], cos = Math.cos(grab.angle), sin = Math.sin(grab.angle);
      patch.kx = Math.round((from.kx + dx * cos + dy * sin) * 100) / 100;
      patch.shift = Math.round((from.shift - (dy * cos - dx * sin)) * 100) / 100;
    } else if (grab.kind === 'turn') {
      const cx = (tl[0] + br[0]) / 2, cy = (tl[1] + br[1]) / 2;
      let by = (Math.atan2(q[1] - cy, q[0] - cx) - Math.atan2(start[1] - cy, start[0] - cx)) * 180 / Math.PI;
      if (p.shift) by = Math.round(by / 45) * 45;
      patch.rot = Math.round((((from.rot + by + 180) % 360 + 360) % 360 - 180) * 10) / 10;
    } else if (grab.kind === 'wide') patch.hs = clampScale(from.hs * along(bl, br));
    else if (grab.kind === 'tall') patch.vs = clampScale(from.vs * along(bl, tl));
    else {
      const by = Math.hypot(q[0] - bl[0], q[1] - bl[1]) / (Math.hypot(tr[0] - bl[0], tr[1] - bl[1]) || 1);
      patch.hs = clampScale(from.hs * by);
      patch.vs = clampScale(from.vs * by);
    }
    styleRange(t.obj, touch.at, touch.at + grab.len, patch, true);
    relayoutNow(t.obj, true);
    changed();
    showTouch();
  },

  up() {
    grab = null;
    showTouch();
  },

  hover() {
    // Undo may have changed the letter since the box was drawn.
    if (touch) showTouch();
  },

  activate() {
    touch = null;
    showTouch();
  },

  deactivate() {
    touch = grab = null;
    ed.ui.touch = null;
    changed('overlay');
  },
};

// Settings changed in the panel show up in the caret at once.
export const refreshCaret = () => { if (session) renderCaret(); };

typeHooks.relayout = relayoutNow;
typeHooks.resize = resizeFrame;
typeHooks.height = frameHeight;
let enter = null;
export function onEnterType(fn) { enter = fn; }
typeHooks.edit = (obj, p) => {
  enter();
  const hit = clicked(obj, p);
  edit(hit.obj, hit.at);
};
