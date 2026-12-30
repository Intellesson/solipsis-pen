// The bed round the first sheet, which is in its bottom left corner, and the
// millimetre grid on it and on the sheets, under the artwork. The grid counts
// from the machine's origin corner. The bed lies under the artboards (#lz-bed),
// so other sheets that come to lie on it cover it.

import { ed, changed } from '/js/editor.js';
import { pagesOf } from '/js/boards.js';
import { snapSource } from '/js/snap.js';
import { refreshMenu } from '/js/menus.js';
import { ask } from '/js/dialog.js';
import { extensionsStarted } from '/js/extensions.js';
import { PT, load, store, machineNow, bedOf, primaryBoard, make, form } from '/ext/lasercutting/index.js';

const r2 = (v) => Math.round(v * 100) / 100;
const num = (v, fallback, lo, hi) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(hi, Math.max(lo, Number(v))) : fallback);
const tidy = (s) => ({ on: s.on !== false, snap: s.snap !== false, every: num(s.every, 10, 0.1, 1000), parts: Math.round(num(s.parts, 10, 1, 100)) });
let set = tidy(load('grid', {}));

// The spacing of the finest lines at this zoom, in mm.
const fineStep = () => { const z = ed.view.zoom * PT, { every, parts } = set; return [every / parts, every, every * 5, every * 10, every * 50].find((s) => s * z >= 6) || every * 100; };

// Where 0, 0 is on a bed, and which way the numbers go, in the document.
function originOf(b, m) {
  if (m.origin === 'c') return { x: b.x + b.width / 2, y: b.y + b.height / 2, dx: 1, dy: -1 };
  const right = m.origin.endsWith('r'), bottom = m.origin.startsWith('b');
  return { x: b.x + (right ? b.width : 0), y: b.y + (bottom ? b.height : 0), dx: right ? -1 : 1, dy: bottom ? -1 : 1 };
}
// The lines from lo to hi, step mm apart, as [number in mm, position].
function* lines(at, dir, lo, hi, step) {
  const s = step * PT, a = Math.ceil((lo - at) / s - 1e-6), b = Math.floor((hi - at) / s + 1e-6);
  for (let i = a; i <= b; i++) yield [i * step * dir, at + i * s];
}

// What the grid covers: { box, bed, words? }, the first sheet's bed, then every sheet.
const areas = () => { const first = primaryBoard(); return first ? [{ box: bedOf(first), bed: bedOf(first), words: true }, ...pagesOf().map((b) => ({ box: b, bed: bedOf(b), words: b !== first }))] : []; };

function markup() {
  if (!ed.doc) return ['', ''];
  const [bed, ...sheets] = areas();
  if (!bed) return ['', ''];
  const k = bed.box, frame = (c) => `<path class="${c}" d="M${r2(k.x)} ${r2(k.y)}h${r2(k.width)}v${r2(k.height)}h${r2(-k.width)}z"/>`;
  const first = primaryBoard(), over = first.width > k.width + 0.5 || first.height > k.height + 0.5;
  return [frame('bed') + gridOn([bed]), gridOn(sheets) + (over ? frame('edge') : '')];
}
function gridOn(list) {
  if (!set.on) return '';
  const m = machineNow(), step = fineStep(), z = ed.view.zoom, size = 10 / z, mid = Math.max(set.every, step), major = Math.max(set.every * 10, mid);
  const every = [step, mid, major].find((s) => s * PT * z >= 34) || major * 5;
  let out = '';
  for (const { box: b, bed, words: named } of list) {
    const o = originOf(bed, m), d = { fine: '', mid: '', major: '' }, x1 = b.x + b.width, y1 = b.y + b.height;
    const on = (n, s) => Math.abs(n / s - Math.round(n / s)) < 1e-6, kind = (n) => (on(n, major) ? 'major' : on(n, mid) ? 'mid' : 'fine');
    let words = '';
    const below = o.dy < 0 && m.origin !== 'c', ty = below ? y1 + size * 1.4 : b.y - size * 0.6, left = !m.origin.endsWith('r');
    for (const [n, x] of lines(o.x, o.dx, b.x, x1, step)) {
      d[kind(n)] += `M${r2(x)} ${r2(b.y)}V${r2(y1)}`;
      if (named && on(n, every)) words += `<text x="${r2(x)}" y="${r2(ty)}" text-anchor="middle">${r2(n) || 0}</text>`;
    }
    for (const [n, y] of lines(o.y, o.dy, b.y, y1, step)) {
      d[kind(n)] += `M${r2(b.x)} ${r2(y)}H${r2(x1)}`;
      if (named && on(n, every)) words += `<text x="${r2(left ? b.x - size * 0.6 : x1 + size * 0.6)}" y="${r2(y + size * 0.35)}" text-anchor="${left ? 'end' : 'start'}">${r2(n) || 0}</text>`;
    }
    out += `<g font-size="${size}">${Object.entries(d).filter(([, p]) => p).map(([k, p]) => `<path class="${k}" d="${p}"/>`).join('')}${words}`;
    out += '</g>';
  }
  return out;
}

export function activate(api) {
  api.css('grid.css');
  const layer = (id) => { const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.id = id; g.setAttribute('pointer-events', 'none'); return g; };
  const under = layer('lz-bed'), g = layer('lz-grid'), boards = document.getElementById('artboards'), was = ['', ''];
  boards.before(under);
  boards.after(g);
  const draw = () => { const now = api.medium.is() ? markup() : ['', '']; [under, g].forEach((el, i) => { if (now[i] !== was[i]) el.innerHTML = was[i] = now[i]; }); };
  api.onChange(draw);
  api.medium.follow(draw);
  api.onDispose(() => { under.remove(); g.remove(); });

  api.onDispose(snapSource((p0, p1) => {
    if (!set.on || !set.snap || !api.medium.is()) return null;
    const step = fineStep(), m = machineNow(), x = [], y = [], reach = Math.min(6, step * PT * ed.view.zoom * 0.45);
    const t = (v) => ({ v, a: Infinity, b: -Infinity, r: reach, quiet: true });
    for (const { box: b, bed } of areas()) {
      const o = originOf(bed, m);
      for (const [, v] of lines(o.x, 1, Math.max(b.x, p0.x), Math.min(b.x + b.width, p1.x), step)) x.push(t(v));
      for (const [, v] of lines(o.y, 1, Math.max(b.y, p0.y), Math.min(b.y + b.height, p1.y), step)) y.push(t(v));
    }
    return { x, y };
  }));

  const save = (patch) => { set = tidy({ ...set, ...patch }); store('grid', set); refreshMenu(); changed('selection'); };
  // The app's own grid commands, which in this medium are this grid's. The last
  // to add a command has it, so these wait until every extension has started.
  let here = true;
  api.onDispose(() => { here = false; });
  api.medium.follow((is) => document.body.classList.toggle('lz-bed-grid', is));
  api.onDispose(() => document.body.classList.remove('lz-bed-grid'));
  extensionsStarted.then(() => { if (here) { takeCommands(); refreshMenu(); } });
  const takeCommands = () => {
  api.commands.add('view.grid', () => save({ on: !set.on }), { label: 'Show Gri&d', menu: 'View', after: 'view.print-tiling', accelerator: "CmdOrCtrl+'", checked: () => set.on });
  api.commands.add('view.snap-grid', () => save({ snap: !set.snap }), { label: 'Snap to Grid', menu: 'View', after: 'view.grid', accelerator: "CmdOrCtrl+Shift+'", checked: () => set.snap });
  api.commands.add('edit.guides-grid', async () => {
    const v = await ask('Guides & Grid', [
      { key: 'every', label: 'Gridline every (mm)', value: set.every, min: 0.1, max: 1000 },
      { key: 'parts', label: 'Subdivisions', value: set.parts, min: 1, max: 100, step: 1 },
      { key: 'on', label: 'Show Grid', value: set.on, check: true },
      { key: 'snap', label: 'Snap to Grid', value: set.snap, check: true },
    ]);
    if (v) save(v);
  }, { label: 'Guides && Grid…', menu: 'Edit', after: 'edit.preferences', dialog: true });
  };

  const fields = [
    { key: 'on', label: 'Show Grid', check: true, value: true }, { key: 'snap', label: 'Snap to Grid', check: true, value: true },
    { key: 'every', label: 'Every', unit: 'mm', value: 10, min: 0.1, max: 1000 }, { key: 'parts', label: 'Subdivisions', value: 10, min: 1, max: 100, step: 1 },
  ];
  let ui = null;
  api.properties.add({
    id: 'laser-grid', title: 'Grid', when: (kind) => kind === 'none' || kind === 'artboard',
    mount(el) { const host = make('div'); el.append(host); ui = form(host, (k, v) => { save({ [k]: v }); }); },
    render() { ui?.draw(fields, (k) => ({ value: set[k], own: true })); },
  });
}
