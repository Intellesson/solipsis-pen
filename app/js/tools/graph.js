// The nine graph tools (Column Graph is J). Drag out the plot area, or
// click for a standard size, then fill in the Graph Data window. Clicking a
// graph that is already there opens its data again, and redraws it as the
// kind of graph the tool makes; so does double-clicking the tool while a
// graph is selected.

import { ed, changed, checkpoint, select, drawingLayer, insertObjects, selectedObjects, flash } from '../editor.js';
import { findObject, uid, groupLooks, eachObject } from '../doc.js';
import { bounds } from '../geometry.js';
import { buildGraph, parseCells, cellsToText, SAMPLE, FRAME } from '../graphs.js';
import { relayout } from '../type.js';
import { movedEnough, rectFrom, setHover, crossCursor } from './common.js';

const NAMES = {
  column: 'Column', 'stacked-column': 'Stacked Column', bar: 'Bar', 'stacked-bar': 'Stacked Bar',
  line: 'Line', area: 'Area', scatter: 'Scatter', pie: 'Pie', radar: 'Radar',
};
const HINTS = {
  scatter: 'Columns go in pairs: the y values, then the x values. The first row can name each pair.',
  pie: 'Each row is one pie and each column a wedge. The first row names the wedges, the first column the pies.',
};
const HINT = 'Each column is a series and each row a category. The first row names the series, the first column the categories.';
let lastData = SAMPLE;

// The Graph Data window: resolves the cells typed, or null if cancelled.
function askData(kind, cells) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'graph-data';
    const form = Object.assign(document.createElement('form'), { method: 'dialog' });
    const h = Object.assign(document.createElement('h2'), { textContent: `Graph Data - ${NAMES[kind]} Graph` });
    const hint = Object.assign(document.createElement('p'), { textContent: `${HINTS[kind] || HINT} Put a tab or a comma between cells; a table copied from a spreadsheet can be pasted in.` });
    const area = Object.assign(document.createElement('textarea'), { value: cellsToText(cells), rows: 12, spellcheck: false });
    // Tab moves to the next cell rather than out of the box.
    area.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      area.setRangeText('\t', area.selectionStart, area.selectionEnd, 'end');
    });
    const row = Object.assign(document.createElement('div'), { className: 'buttons' });
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dlg.close());
    const apply = Object.assign(document.createElement('button'), { value: 'ok', textContent: 'OK', className: 'default' });
    row.append(cancel, apply);
    form.append(h, hint, area, row);
    dlg.append(form);
    document.body.append(dlg);
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); form.requestSubmit(apply); } });
    dlg.addEventListener('close', () => {
      dlg.remove();
      const typed = dlg.returnValue ? parseCells(area.value) : null;
      resolve(typed?.length ? typed : null);
    });
    dlg.showModal();
    area.focus();
    area.select();
  });
}

// The graph obj belongs to: { group, look }, or null.
function graphOf(obj) {
  for (const g of [...(obj?.groups || [])].reverse()) {
    const look = groupLooks.get(g);
    if (look?.graph) return { group: g, look };
  }
  return null;
}

// Puts a graph's objects into the document as the group `group`, in place of
// `old` (its members before, if it is being redrawn), then sets the labels.
async function place(kind, box, data, layer, old) {
  const objs = buildGraph(kind, box, data);
  const group = uid();
  groupLooks.set(group, { ...old?.look, name: 'Graph', graph: { kind, data } });
  if (old) {
    const members = [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(old.group));
    const [first, home] = members[0];
    const outer = first.groups.slice(0, first.groups.indexOf(old.group));
    for (const o of objs) o.groups = [...outer, group];
    const gone = new Set(members.map(([o]) => o.id)), at = home.objects.indexOf(first);
    home.objects = home.objects.filter((o) => !gone.has(o.id));
    home.objects.splice(at, 0, ...objs);
  } else {
    for (const o of objs) o.groups = [group];
    insertObjects(layer, objs);
  }
  select(objs.map((o) => o.id));
  changed();
  let missing = false;
  for (const o of objs) if (o.text && !await relayout(o, true)) missing = true;
  if (missing) flash('Could not load a font for the labels.');
}

// Opens the data of the graph obj is in, and redraws it as `kind`.
async function reopen(obj, kind) {
  const g = graphOf(obj);
  if (!g) return false;
  const frame = [...eachObject(ed.doc)].map(([o]) => o).find((o) => o.groups?.includes(g.group) && o.name === FRAME);
  if (!frame) { flash('This graph has been taken apart, so its data can no longer be edited.'); return true; }
  const data = await askData(kind, g.look.graph.data);
  if (!data) return true;
  // The graph may have been deleted or undone while the window was open.
  const still = findObject(ed.doc, frame.id)?.obj;
  if (!still || !graphOf(still)) return true;
  checkpoint();
  const b = bounds(still);
  lastData = data;
  await place(kind, { x: b.x, y: b.y, w: b.w, h: b.h }, data, null, graphOf(still));
  return true;
}

function graphTool(kind) {
  let drag = null;
  const draw = async (box, layer) => {
    const data = await askData(kind, lastData);
    if (!data) return;
    lastData = data;
    checkpoint();
    await place(kind, box, data, layer, null);
  };
  return {
    cursor: crossCursor('graph'),

    down(p) {
      const obj = p.id ? findObject(ed.doc, p.id)?.obj : null;
      if (obj && graphOf(obj)) { drag = null; reopen(obj, kind); return; }
      const layer = drawingLayer();
      drag = layer && { layer, start: p, moved: false };
    },

    move(p) {
      if (!drag) return;
      if (!drag.moved && !movedEnough(p, drag.start)) return;
      drag.moved = true;
      ed.ui.marquee = rectFrom(drag.start, p);
      changed('overlay');
    },

    up(p) {
      const d = drag;
      this.deactivate();
      if (!d) return;
      let box = rectFrom(d.start, p);
      if (p.shift) box.w = box.h = Math.max(box.w, box.h);
      // A click makes a graph of a standard size with its corner there.
      if (!d.moved || box.w < 8 || box.h < 8) box = { x: d.start.x, y: d.start.y, w: 300, h: 200 };
      draw(box, d.layer);
    },

    hover(p) {
      const obj = p.id ? findObject(ed.doc, p.id)?.obj : null;
      setHover(obj && graphOf(obj) ? p.id : null);
    },

    // Double-clicking the tool: the data of the selected graph.
    options() {
      const obj = selectedObjects().find((o) => graphOf(o));
      if (obj) reopen(obj, kind);
      else flash('Select a graph first, or drag with the tool to draw one.');
    },

    deactivate() {
      drag = null;
      ed.ui.marquee = null;
      changed('overlay');
    },
  };
}

export const graphTools = Object.fromEntries(Object.keys(NAMES).map((kind) => [`${kind}-graph`, graphTool(kind)]));
