// Rotate View (Shift+H), Slice (Shift+K), Slice Selection and Print Tiling.
// Rotate View: drag to turn the canvas about the middle of the window; Shift
// keeps to steps of 15 degrees. Esc, or a double-click on the tool, sets it
// straight again. The angle can be typed in the status bar, and in Properties
// while the tool is in hand. Only the view turns, never the artwork; each turn
// is an undo step (editor.js noteTurn).
// Slice: drag out a box to export on its own. Slices are kept in the
// document (doc.slices) and File > Export > Slices writes each as a PNG.
// Slice Selection: click a slice to pick it, drag it to move it, drag its
// handles to resize it, Delete to remove it.

import { notify } from '../dialog.js';
import { ed, changed, checkpoint, flash, noteTurn, onChange } from '../editor.js';
import { sections } from '../registry.js';
import { bindNumber, setField } from '../fields.js';
import { uid } from '../doc.js';
import { rotateView } from '../view.js';
import { toSVG } from '../markup.js';
import { tracesReady } from '../trace.js';
import * as loading from '../loading.js';
import { working, writing } from '../working.js';
import { pngOf } from '../raster.js';
import { bboxHandles } from '../render.js';
import { movedEnough, rectFrom, setCursor, selectCursor, SLICE_CURSOR } from './common.js';
import { tilingOf, settingsOf } from '../print.js';
import { cleanPrint } from '../print-layout.js';

// ---------- Rotate View ----------

let turn = null;
const middle = () => { const r = document.getElementById('canvas').getBoundingClientRect(); return { x: r.width / 2, y: r.height / 2 }; };
const degrees = () => Math.round(((ed.view.angle || 0) * 1800) / Math.PI) / 10;

export function resetRotateView() {
  noteTurn(ed.view.angle || 0, 0);
  rotateView(0);
  flash('View reset.');
}

// The angle typed, in degrees.
export function turnViewTo(deg) {
  const r = (deg * Math.PI) / 180, a = Math.atan2(Math.sin(r), Math.cos(r)), to = Math.abs(a) < 1e-6 ? 0 : a;
  noteTurn(ed.view.angle || 0, to);
  rotateView(to);
}
const angleFields = new Set();
const showAngle = () => { for (const el of angleFields) setField(el, `${degrees()}°`); };
function angleField(el) {
  if (!el) return;
  angleFields.add(el);
  bindNumber(el, turnViewTo);
  el.addEventListener('focus', () => el.select());
  el.addEventListener('blur', showAngle);
  showAngle();
}
onChange((kinds) => { if (kinds.has('view') || kinds.has('doc')) showAngle(); });
angleField(globalThis.document?.getElementById('status-turn'));
sections.add('rotate-view', {
  title: 'Rotate View',
  when: () => ed.tool === 'rotate-view',
  mount(body) {
    body.innerHTML = '<label class="turn-row"><span>Angle:</span><input type="text" inputmode="decimal" aria-label="View angle"></label>';
    angleField(body.querySelector('input'));
  },
}, 'core');
function endTurn() {
  if (turn) noteTurn(turn.from, ed.view.angle || 0);
  turn = null;
}

export const rotateViewTool = {
  cursor: 'grab',

  down(p) {
    const c = middle();
    turn = { from: ed.view.angle || 0, start: Math.atan2(p.sy - c.y, p.sx - c.x), c };
    setCursor('grabbing');
  },

  move(p) {
    if (!turn) return;
    let a = turn.from + Math.atan2(p.sy - turn.c.y, p.sx - turn.c.x) - turn.start;
    if (p.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
    a = Math.atan2(Math.sin(a), Math.cos(a));
    rotateView(Math.abs(a) < 1e-4 ? 0 : a);
    flash(`View turned ${degrees()}°`);
  },

  up() {
    endTurn();
    setCursor('grab');
  },

  key(e) {
    if (e.key !== 'Escape' || !ed.view.angle) return false;
    resetRotateView();
    return true;
  },

  options: resetRotateView,
  deactivate: endTurn,
};

// ---------- Slices ----------

// The list is replaced, never changed in place, so undo snapshots keep theirs.
const slices = () => ed.doc.slices || [];
const sliceAt = (p) => [...slices()].reverse().find((s) => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h) || null;
const picked = () => slices().find((s) => s.id === ed.ui.slice) || null;

function nextName() {
  const used = new Set(slices().map((s) => s.name));
  for (let i = 1; ; i++) if (!used.has(`Slice ${i}`)) return `Slice ${i}`;
}

let cut = null;
export const sliceTool = {
  cursor: SLICE_CURSOR,

  down(p) { cut = { start: p, moved: false }; },

  move(p) {
    if (!cut) return;
    if (!cut.moved && !movedEnough(p, cut.start)) return;
    cut.moved = true;
    const b = rectFrom(cut.start, p);
    if (p.shift) b.w = b.h = Math.max(b.w, b.h);
    ed.ui.marquee = b;
    changed('overlay');
  },

  up(p) {
    const c = cut;
    this.deactivate();
    if (!c?.moved) { if (c) flash('Drag out the area to slice. File > Export > Slices writes each slice as a PNG.'); return; }
    const b = rectFrom(c.start, p);
    if (p.shift) b.w = b.h = Math.max(b.w, b.h);
    if (b.w < 1 || b.h < 1) return;
    checkpoint();
    // Whole pixels, as slices are for the web.
    const x = Math.round(b.x), y = Math.round(b.y);
    const slice = { id: uid(), name: nextName(), x, y, w: Math.max(1, Math.round(b.x + b.w) - x), h: Math.max(1, Math.round(b.y + b.h) - y) };
    ed.doc.slices = [...slices(), slice];
    ed.ui.slice = slice.id;
    changed();
  },

  deactivate() {
    cut = null;
    ed.ui.marquee = null;
    changed('overlay');
  },
};

let hold = null;
const handleOf = (p, s) => bboxHandles(s).find((h) => Math.abs(p.sx - h.x) <= 6 && Math.abs(p.sy - h.y) <= 6)?.k || null;

export const sliceSelectTool = {
  cursor: selectCursor('blade'),

  down(p) {
    const now = picked(), handle = now && handleOf(p, now);
    const s = handle ? now : sliceAt(p);
    ed.ui.slice = s?.id || null;
    hold = s ? { id: s.id, handle, start: p, from: { ...s }, moved: false } : null;
    changed('overlay');
  },

  move(p) {
    if (!hold) return;
    const s = slices().find((q) => q.id === hold.id);
    if (!s) { hold = null; return; }
    if (!hold.moved) {
      if (!movedEnough(p, hold.start)) return;
      hold.moved = true;
      checkpoint();
    }
    const dx = Math.round(p.x - hold.start.x), dy = Math.round(p.y - hold.start.y), f = hold.from, k = hold.handle;
    let x0 = f.x, y0 = f.y, x1 = f.x + f.w, y1 = f.y + f.h;
    if (!k) { x0 += dx; x1 += dx; y0 += dy; y1 += dy; }
    else {
      if (k.includes('w')) x0 += dx;
      if (k.includes('e')) x1 += dx;
      if (k.includes('n')) y0 += dy;
      if (k.includes('s')) y1 += dy;
    }
    const to = { ...s, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.max(1, Math.abs(x1 - x0)), h: Math.max(1, Math.abs(y1 - y0)) };
    ed.doc.slices = slices().map((q) => (q.id === s.id ? to : q));
    changed();
  },

  up() { hold = null; },

  hover(p) {
    const now = picked(), k = now && handleOf(p, now);
    setCursor(k ? ({ n: 'ns', s: 'ns', e: 'ew', w: 'ew', nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw' })[k] + '-resize' : sliceAt(p) ? 'move' : selectCursor('blade'));
  },

  key(e) {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || !picked()) return false;
    checkpoint();
    ed.doc.slices = slices().filter((s) => s.id !== ed.ui.slice);
    ed.ui.slice = null;
    changed();
    return true;
  },

  deactivate() { hold = null; },
};

// ---------- Print Tiling ----------
// Shows where the sheets of a print fall on the active artboard (View > Print
// Tiling stays on), and dragging moves them: the same thing as moving the
// artwork on the paper in File > Print. Double-click the tool to put them back.

let tiling = null;
export const printTilingTool = {
  cursor: 'move',

  activate() {
    ed.ui.printTiling = true;
    changed('overlay');
  },

  down(p) {
    const t = tilingOf();
    if (!t) { flash('Print tiling shows on an artboard.'); return; }
    tiling = { start: p, from: settingsOf(), k: t.lay.k, moved: false };
  },

  move(p) {
    if (!tiling) return;
    if (!tiling.moved) {
      if (!movedEnough(p, tiling.start)) return;
      tiling.moved = true;
      checkpoint();
    }
    // Moving the sheets one way moves the artwork on them the other.
    const s = tiling.from, k = tiling.k;
    ed.doc.print = cleanPrint({ ...s, dx: s.dx - (p.x - tiling.start.x) * k, dy: s.dy - (p.y - tiling.start.y) * k });
    changed('overlay');
  },

  up() {
    if (tiling?.moved) {
      const t = tilingOf();
      if (t) flash(`${t.boxes.length} sheet${t.boxes.length === 1 ? '' : 's'}.`);
    }
    tiling = null;
  },

  options() {
    const s = settingsOf();
    if (!s.dx && !s.dy) return;
    checkpoint();
    ed.doc.print = cleanPrint({ ...s, dx: 0, dy: 0 });
    changed('overlay');
    flash('Print tiling put back.');
  },

  deactivate() { tiling = null; },
};

// File > Export > Slices: every slice as a PNG, in a folder that is asked for.
export async function exportSlices() {
  const list = slices();
  if (!list.length) { flash('There are no slices. Drag some out with the Slice tool (Shift+K).'); return; }
  try {
    const files = [], names = new Set();
    await working('Exporting', 'Slices', async () => {
      await tracesReady();
      for (const [i, s] of list.entries()) {
        await loading.measure(`Slice ${i + 1} of ${list.length}`, 0, 1, i, list.length);
        const svg = toSVG(ed.doc, { board: { x: s.x, y: s.y, width: s.w, height: s.h }, crop: true });
        const base = s.name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Slice';
        let name = `${base}.png`;
        for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base}-${n}.png`;
        names.add(name.toLowerCase());
        files.push({ name, data: await pngOf(svg, s.w, s.h, false) });
      }
    }, { cancel: true });
    const dir = await writing('Exporting', () => window.bridge.exportToFolder(files));
    flash(dir ? `Exported ${files.length} slice${files.length === 1 ? '' : 's'}.` : '');
  } catch (err) {
    flash('');
    if (err instanceof loading.Cancelled) return;
    notify(`Could not export the slices:\n${err.message}`);
  }
}
