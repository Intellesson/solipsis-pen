// Text boxes out of type that isn't one. Files that passed through a PDF have
// each line of a paragraph as point type of its own, so typing in one ran on
// past the others (and out of the clipping path such files put round things).
// A click with the Type tool on a line that reads on from another (lines.js)
// joins the paragraph into one box, set as the lines were, and edits that; if
// nothing is changed the lines are put back. Type > Join Lines into Text Box
// does it to the selected lines. Convert to Area Type / Point Type are the
// usual commands.

import { ed, changed, checkpoint, select, selectedObjects, flash, boundsOf } from '/js/editor.js';
import { findObject, uid, groupLooks } from '/js/doc.js';
import { applyMatrix, invert, multiply, bounds } from '/js/geometry.js';
import { layoutOf, setTypeNow, relayoutNow, isFrame } from '/js/type.js';
import { charStyles, setChars } from '/js/runs.js';
import { beforeEdit, finishType } from '/js/tools/type.js';
import { editableObjects } from '/js/tools/common.js';
import { paragraphOf, alignmentOf, leadingOf } from './lines.js';

const nameOf = (s) => s.replace(/[\uFFFC\uFFFB]/g, '#').split('\n')[0].trim().slice(0, 40) || 'Type';
const isPoint = (o) => !!(o?.text && !o.text.path && !o.text.area && !o.text.w && !o.text.vertical);
const isLine = (o) => isPoint(o) && !o.clip && !o.mask && !o.text.content.includes('\n') && !!o.text.content.trim() && !Object.keys(o.ext || {}).length;

// Line o in the space of type matrix m, or null if it is turned or scaled otherwise.
function lineIn(o, m) {
  const l = layoutOf(o), inv = invert(m), n = o.text.m;
  if (!l || !inv || [0, 1, 2, 3].some((i) => Math.abs(n[i] - m[i]) > 0.002)) return null;
  const [x, y] = applyMatrix(inv)(n[4], n[5]), row = l.lines[0], c = o.text.content;
  const last = c.trimEnd().length, first = c.length - c.trimStart().length;
  // The letters' tracking falls after each, so not after the last.
  return { o, content: c, size: o.text.size, y: y + row.y, left: x + row.xs[first], right: x + row.xs[last] };
}

const layerOf = (o) => findObject(ed.doc, o.id)?.layer;

// ---------- joining ----------

// One text box set as lines are (top to bottom), not in the document yet, or
// null. strict: only if it wraps where they did by itself, or if a line typed
// into since has run on past the others: then it wraps to their width.
function boxOf(lines, strict) {
  const [first] = lines, { align, at, kept } = alignmentOf(lines);
  if (strict && kept.length < Math.max(2, lines.length * 0.6)) return null;
  const chars = [], styles = [], starts = [];
  lines.forEach((l, i) => {
    let content = l.content.trimStart(), own = charStyles(l.o).slice(l.content.length - content.length);
    if (i < lines.length - 1) {
      const cut = content.trimEnd().length;
      const space = own[cut] || own[cut - 1];
      content = `${content.slice(0, cut)} `;
      own = [...own.slice(0, cut), space];
    }
    starts.push(chars.length);
    chars.push(...content);
    styles.push(...own);
  });
  if (chars.length !== styles.length) return null;   // letters of two code units
  const o = structuredClone(first.o), { runs, glyphs, h, ...text } = o.text;
  o.id = uid();
  o.text = { ...text, align, leading: leadingOf(lines), glyphs: [] };
  const wide = Math.max(...kept.map((l) => l.right - l.left));
  const breaks = (w) => {
    o.text = { ...o.text, w };
    setChars(o, chars.join(''), styles);
    return setTypeNow(o) ? layoutOf(o).lines.map((l) => l.start) : null;
  };
  const same = (list) => list?.length === starts.length && list.every((s, i) => s === starts[i]);
  let w = wide + 0.05;
  if (lines.some((l) => !kept.includes(l) && l.right - l.left > wide)) {
    w = wide * 1.02;
    if (!breaks(w)) return null;
  } else {
    // A line that would take up words from the next ends in a return instead.
    for (let i = 1, got = breaks(w); !same(got); i++, got = breaks(w)) {
      if (strict || !got || i > starts.length) return null;
      const k = starts.findIndex((s, n) => got[n] !== s);
      if (k < 1 || chars[starts[k] - 1] === '\n') return null;
      chars[starts[k] - 1] = '\n';
    }
    // Half way to the width that would wrap it otherwise, for a little room.
    let low = w, high = wide * 1.6;
    if (same(breaks(high))) low = Math.max(w, wide * 1.05);
    else for (let i = 0; i < 12; i++) { const mid = (low + high) / 2; if (same(breaks(mid))) low = mid; else high = mid; }
    w = (w + low) / 2;
    if (!same(breaks(w))) return null;
  }
  const x = align === 'left' ? at : align === 'right' ? at - w : at - w / 2;
  o.text = { ...o.text, m: multiply(first.o.text.m, [1, 0, 0, 1, x, first.y - layoutOf(o).lines[0].y]) };
  o.name = nameOf(o.text.content);
  setTypeNow(o);
  return { box: o, kept: kept.map((l) => l.o), starts };
}

const within = (a, b, by = 1) => a.x >= b.x - by && a.y >= b.y - by && a.x + a.w <= b.x + b.w + by && a.y + a.h <= b.y + b.h + by;
const touch = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// Puts box in the lines' place in layer. It leaves clipping groups that cut
// nothing off the lines still in place (a PDF's), which would cut off what is typed.
function swap(layer, objs, { box, kept }) {
  const list = layer.objects, first = objs[0];
  let deep = (first.groups || []).length;
  for (const o of objs) { let k = 0; while (k < deep && o.groups?.[k] === first.groups[k]) k++; deep = k; }
  const b = bounds(box);
  let out = null;
  for (let k = 0; k < deep && out === null; k++) {
    const g = first.groups[k], inside = list.filter((o) => o.groups?.includes(g));
    const clip = inside.find((o) => o.clip && o.groups[o.groups.length - 1] === g);
    if (!clip) continue;
    const above = inside.slice(Math.max(...objs.map((o) => inside.indexOf(o))) + 1).filter((o) => !o.clip && !objs.includes(o));
    const whole = kept.every((o) => { const c = bounds(o); return !c || within(c, bounds(clip)); });
    const plain = first.groups.slice(k, deep).every((id) => !groupLooks.has(id));
    if (plain && b && whole && !above.some((o) => { const c = boundsOf([o]); return c && touch(c, b); })) out = k;
    break;
  }
  const gone = new Set(objs);
  if (out !== null) {
    const g = first.groups[out], at = list.findLastIndex((o) => o.groups?.includes(g));
    deep = out;
    list.splice(at + 1, 0, box);
  } else {
    // Before the smaller group the first line is in, if it is in one.
    const sub = first.groups?.[deep];
    list.splice(sub ? list.findIndex((o) => o.groups?.includes(sub)) : list.indexOf(first), 0, box);
  }
  if (deep) box.groups = first.groups.slice(0, deep); else delete box.groups;
  // Groups left with nothing but their clipping path go too.
  for (const g of new Set(objs.flatMap((o) => o.groups || []))) {
    const left = list.filter((o) => o.groups?.includes(g) && !gone.has(o));
    if (left.every((o) => o.clip)) for (const o of left) gone.add(o);
  }
  layer.objects = list.filter((o) => !gone.has(o));
}

// ---------- editing a line ----------

let joined = null;   // the last paragraph joined by a click: { id, layer, before, after, text }
const stateOf = (o) => JSON.stringify([o.fill, o.stroke, { ...o.text, glyphs: 0, runs: o.text.runs?.map(({ c, ...r }) => r) }]);

function start(obj, at) {
  if (!isLine(obj)) return null;
  const layer = layerOf(obj), one = lineIn(obj, obj.text.m);
  if (!layer || !one) return null;
  const editable = new Set(editableObjects());
  const mates = layer.objects.filter((o) => o !== obj && isLine(o) && editable.has(o) && o.groups?.[0] === obj.groups?.[0]
    && o.text.family === obj.text.family && o.opacity === obj.opacity && o.blend === obj.blend);
  const lines = paragraphOf(one, mates.map((o) => lineIn(o, obj.text.m)).filter(Boolean));
  const made = lines.length > 1 && boxOf(lines, true);
  if (!made) return null;
  const { box } = made;
  finishType();
  checkpoint();
  const before = layer.objects;
  layer.objects = [...before];
  swap(layer, lines.map((l) => l.o), made);
  joined = { id: box.id, layer: layer.id, before, after: layer.objects, text: stateOf(box) };
  changed();
  // The caret goes where it was clicked in the wording, wherever that is now.
  const k = lines.indexOf(one), lead = one.content.length - one.content.trimStart().length;
  return { obj: findObject(ed.doc, box.id).obj, at: made.starts[k] + Math.max(0, Math.min(at - lead, one.content.trim().length)) };
}

// Nothing was changed: the lines go back as they were.
function done(obj) {
  const j = joined;
  joined = null;
  if (!j || obj.id !== j.id || stateOf(obj) !== j.text) return;
  const layer = ed.doc.layers.find((l) => l.id === j.layer);
  if (layer?.objects !== j.after && !(layer?.objects.length === j.after.length && layer.objects.every((o, i) => o === j.after[i]))) return;
  layer.objects = j.before;
  select([]);
}

// ---------- the commands ----------

const lines = () => selectedObjects().filter(isLine);

function join() {
  finishType();
  const objs = lines();
  const all = objs.length > 1 ? objs.map((o) => lineIn(o, objs[0].text.m)) : [];
  if (!all.length || all.includes(null)) { flash('Select two or more lines of point type, set the same way up.'); return; }
  const layer = layerOf(objs[0]);
  if (objs.some((o) => layerOf(o) !== layer)) { flash('Select lines on one layer.'); return; }
  all.sort((a, b) => a.y - b.y);
  const made = boxOf(all, false);
  if (!made) { flash('These lines could not be joined.'); return; }
  checkpoint();
  layer.objects = [...layer.objects];
  swap(layer, all.map((l) => l.o), made);
  select([made.box.id]);
  changed();
}

function toArea() {
  finishType();
  const objs = selectedObjects().filter((o) => isPoint(o) && layoutOf(o));
  if (!objs.length) { flash('Select point type.'); return; }
  checkpoint();
  for (const o of objs) {
    const { lines: rows } = layoutOf(o), t = o.text;
    const x0 = Math.min(...rows.map((r) => r.xs[0])), x1 = Math.max(...rows.map((r) => r.xs[r.xs.length - 1]));
    const w = Math.max(t.size, x1 - x0 + 0.05);
    o.text = { ...t, w };
    relayoutNow(o, true);
    o.text = { ...o.text, m: multiply(t.m, [1, 0, 0, 1, x0, rows[0].y - (layoutOf(o)?.lines[0].y ?? t.size)]) };
    relayoutNow(o, true);
  }
  changed();
}

function toPoint() {
  finishType();
  const objs = selectedObjects().filter((o) => isFrame(o) && !o.text.vertical && !o.ext?.thread && layoutOf(o));
  if (!objs.length) { flash('Select area type.'); return; }
  checkpoint();
  for (const o of objs) {
    // Wording below the foot of the box isn't lost: it comes out as lines too.
    if (o.text.h) { const { h, ...rest } = o.text; o.text = rest; relayoutNow(o, true); }
    const l = layoutOf(o), t = o.text, chars = [...Array(t.content.length)].map((_, i) => t.content[i]), styles = charStyles(o);
    const [row] = l.lines, wide = t.area ? null : t.w;
    // Where a line only wrapped, a return.
    for (const line of l.lines.slice(1)) {
      const k = line.start - 1;
      if (chars[k] === ' ') chars[k] = '\n'; else if (chars[k] !== '\n') chars[k] += '\n';
    }
    const content = [], own = [];
    chars.forEach((c, i) => { for (const u of c) { content.push(u); own.push(styles[i]); } });
    const { area, w, h, ...text } = t, mid = (row.xs[0] + row.xs[row.xs.length - 1]) / 2;
    const x = t.align === 'center' ? (wide ? wide / 2 : mid) : t.align === 'right' ? wide ?? row.xs[row.xs.length - 1] : wide ? 0 : row.xs[0];
    o.text = { ...text, w: 0, align: t.align.startsWith('justify') ? 'left' : t.align, m: multiply(t.m, [1, 0, 0, 1, x, row.y]) };
    setChars(o, content.join(''), own);
    relayoutNow(o, true);
  }
  changed();
}

export function activate(api) {
  const hook = { start, done };
  beforeEdit.add(hook);
  api.onDispose(() => beforeEdit.delete(hook));
  const has = (test) => () => selectedObjects().some(test);
  api.commands.add('type.join-lines', join, { label: '&Join Lines into Text Box', menu: '&Type', separator: true, enabled: () => lines().length > 1, offer: () => lines().length > 1 });
  api.commands.add('type.to-area', toArea, { label: 'Convert to &Area Type', menu: '&Type', enabled: has(isPoint) });
  api.commands.add('type.to-point', toPoint, { label: 'Convert to &Point Type', menu: '&Type', enabled: has((o) => isFrame(o) && !o.text.vertical) });
}
