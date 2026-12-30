// Illustrator's Object > Transform > Transform Each… (Alt+Shift+Ctrl+D):
// scale, move, rotate and reflect each selected object (a group counts as
// one) about its own reference point, with a live preview. Random takes each
// amount at random between none and the one typed, object by object. Cancel
// puts everything back; OK is one undo step, Copy transforms copies.

import { ed, checkpoint, changed, selectedObjects, selectedUnits, boundsOf, unitOf, flash } from '/js/editor.js';
import { withoutShades } from '/js/shades.js';
import { geometryOf, transformObject, multiply, applyMatrix } from '/js/geometry.js';
import { duplicateSelection } from '/js/tools/select.js';
import { ask } from '/js/dialog.js';

const RAD = Math.PI / 180;
let last = { sx: 100, sy: 100, dx: 0, dy: 0, a: 0, objects: true, patterns: true, strokes: false, rx: false, ry: false, random: false, ref: 4 };

// The selection as units: each group selected whole, and each loose object.
function unitsOf() {
  const { groups, objs } = selectedUnits();
  const sel = selectedObjects();
  const loose = new Set(objs.map((o) => o.id));
  const out = groups.map((g) => sel.filter((o) => unitOf(o) === g && !loose.has(o.id)));
  for (const o of sel) if (loose.has(o.id)) out.push([o]);
  return out.filter((u) => u.length);
}

// The matrix for one unit with box b, the amounts scaled by k (Random).
function matrixFor(v, b, k) {
  const [fx, fy] = [(v.ref % 3) / 2, Math.floor(v.ref / 3) / 2];
  const cx = b.x + b.w * fx, cy = b.y + b.h * fy;
  const sx = (1 + (v.sx / 100 - 1) * k.s) * (v.ry ? -1 : 1);
  const sy = (1 + (v.sy / 100 - 1) * k.t) * (v.rx ? -1 : 1);
  const a = -v.a * RAD * k.a, c = Math.cos(a), s = Math.sin(a);
  let m = [1, 0, 0, 1, -cx, -cy];
  m = multiply([sx, 0, 0, sy, 0, 0], m);
  m = multiply([c, s, -s, c, 0, 0], m);
  m = multiply([1, 0, 0, 1, cx + v.dx * k.x, cy + v.dy * k.y], m);
  return { m, stroke: Math.sqrt(Math.abs(sx * sy)) };
}

function apply(kept, v) {
  for (const { objs, b, k } of kept) {
    const { m, stroke } = matrixFor(v, b, v.random ? k : { s: 1, t: 1, a: 1, x: 1, y: 1 });
    const fn = applyMatrix(m);
    for (const { o, from, width } of objs) {
      if (v.objects) transformObject(o, from, fn);
      // Patterns (gradients) go with the object only when asked; without the
      // object, they move alone.
      const paint = (p) => (typeof p === 'object' ? { ...p, m: multiply(m, p.m) } : p);
      if (!v.patterns) { o.fill = from.fill; o.stroke = from.stroke; } else if (!v.objects) { o.fill = paint(from.fill); o.stroke = paint(from.stroke); }
      if (width !== undefined) o.strokeWidth = v.strokes && v.objects ? width * stroke : width;
    }
  }
}

function putBack(kept) {
  for (const { objs } of kept) {
    for (const { o, from, width } of objs) {
      Object.assign(o, { nodes: from.nodes, fill: from.fill, stroke: from.stroke });
      for (const key of ['text', 'image', 'mesh']) if (from[key]) o[key] = from[key];
      if (width !== undefined) o.strokeWidth = width;
    }
  }
}

const keep = (units, rand) => units.map((objs, i) => ({
  b: boundsOf(objs) || { x: 0, y: 0, w: 0, h: 0 },
  k: rand[i],
  objs: objs.map((o) => ({ o, from: geometryOf(o), width: o.strokeWidth })),
}));

// Turns the dialog's Reference Point menu into Illustrator's 3x3 grid.
function refGrid(select) {
  const grid = document.createElement('div');
  grid.className = 'refpt transform-each-ref';
  grid.innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" data-ref="${i}" title="Reference point"></button>`).join('');
  const show = () => { for (const b of grid.children) b.classList.toggle('active', b.dataset.ref === select.value); };
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ref]');
    if (!b) return;
    select.value = b.dataset.ref;
    show();
    select.dispatchEvent(new Event('input', { bubbles: true }));
  });
  select.hidden = true;
  select.after(grid);
  show();
}

async function transformEach() {
  const units = unitsOf();
  if (!units.length) { flash('Select the objects to transform.'); return; }
  const rand = units.map(() => ({ s: Math.random(), t: Math.random(), a: Math.random(), x: Math.random(), y: Math.random() }));
  const kept = keep(units, rand);
  const preview = (v) => { putBack(kept); apply(kept, v); changed(); };
  const REFS = Array.from({ length: 9 }, (_, i) => [String(i), String(i)]);
  const asking = ask('Transform Each', [
    { key: 'sx', label: 'Scale Horizontal %', value: last.sx },
    { key: 'sy', label: 'Scale Vertical %', value: last.sy },
    { key: 'dx', label: 'Move Horizontal', value: last.dx },
    { key: 'dy', label: 'Move Vertical', value: last.dy },
    { key: 'a', label: 'Rotate Angle °', value: last.a },
    { key: 'objects', label: 'Transform Objects', value: last.objects, check: true },
    { key: 'patterns', label: 'Transform Patterns', value: last.patterns, check: true },
    { key: 'strokes', label: 'Scale Strokes & Effects', value: last.strokes, check: true },
    { key: 'rx', label: 'Reflect X', value: last.rx, check: true },
    { key: 'ry', label: 'Reflect Y', value: last.ry, check: true },
    { key: 'random', label: 'Random', value: last.random, check: true },
    { key: 'ref', label: 'Reference Point', value: String(last.ref), options: REFS },
  ], ['OK', 'Copy'], '', (v) => preview({ ...v, ref: Number(v.ref) }));
  // ask() puts its dialog in the page at once.
  const dlg = [...document.querySelectorAll('dialog')].pop();
  const sel = dlg?.querySelector('select');
  if (sel) refGrid(sel);
  const v = await asking;
  putBack(kept);
  if (!v) { changed(); return; }
  last = { ...v, ref: Number(v.ref) };
  delete last.button;
  checkpoint();
  if (v.button === 'Copy') {
    duplicateSelection();
    apply(keep(unitsOf(), rand), last);
  } else apply(kept, last);
  changed();
}

export function activate(api) {
  api.css('transform-each.css');
  api.commands.add('transform.each', transformEach, {
    label: 'Transform &Each…', menu: 'Object/Transform', after: 'transform.shear', accelerator: 'CmdOrCtrl+Alt+Shift+D', dialog: true,
  });
}
