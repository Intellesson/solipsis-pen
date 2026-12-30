// Material Test: squares with a speed and a power of their own (the medium's
// settings on a shape), and labels engraved beside them.

import { ed, checkpoint, changed, select, drawingLayer } from '/js/editor.js';
import { newPath, activeBoard, uid, groupLooks, DEFAULT_STYLE } from '/js/doc.js';
import { node } from '/js/geometry.js';
import { typeStyle, relayout } from '/js/type.js';
import { ask, notify } from '/js/dialog.js';
import { cutModes, addQuickAction, SHAPE, PT, load, store } from '/ext/lasercutting/index.js';

const r1 = (v) => Math.round(v * 10) / 10;
const between = (a, b, i, n) => r1(n < 2 ? a : a + ((b - a) * i) / (n - 1));

export async function materialTest(v) {
  const layer = drawingLayer(), board = activeBoard(ed.doc);
  if (!layer) { notify('The layer is locked or hidden.'); return null; }
  const cols = Math.round(v.cols), rows = Math.round(v.rows), size = v.size * PT, pitch = (v.size + v.gap) * PT, group = uid(), made = [];
  const fills = cutModes.get(v.mode)?.paints === 'fill', x0 = board.x + 25 * PT, y0 = board.y + 20 * PT;
  const label = async (content, x, y, align) => {
    const o = newPath([node(x, y)], false, { ...DEFAULT_STYLE, fill: '#000000', stroke: 'none' }, content);
    o.text = { ...typeStyle, content, size: 9, leading: 0, tracking: 0, align, w: 0, m: [1, 0, 0, 1, x, y], glyphs: [] };
    await relayout(o, true);
    made.push(o);
  };
  for (let r = 0; r < rows; r++) {
    const speed = between(v.speed0, v.speed1, r, rows);
    await label(`${speed} mm/s`, x0 - 2 * PT, y0 + r * pitch + size / 2 + 3, 'right');
    for (let c = 0; c < cols; c++) {
      const power = between(v.power0, v.power1, c, cols), x = x0 + c * pitch, y = y0 + r * pitch;
      if (!r) await label(`${power}%`, x + size / 2, y0 - 2 * PT, 'center');
      const o = newPath([node(x, y), node(x + size, y), node(x + size, y + size), node(x, y + size)], true, { ...DEFAULT_STYLE, ...(fills ? { fill: '#000000', stroke: 'none' } : { fill: 'none', stroke: '#ff0000', strokeWidth: 1 }) }, `${speed} mm/s ${power}%`);
      o.ext = { [SHAPE]: { mode: v.mode, speed, power, passes: Math.round(v.passes) } };
      made.push(o);
    }
  }
  for (const o of made) o.groups = [group];
  checkpoint();
  groupLooks.set(group, { name: 'Material Test' });
  layer.objects.push(...made);
  select(made.map((o) => o.id));
  changed();
  return group;
}

export function activate(api) {
  api.commands.add('laser.material-test', async () => {
    const was = { mode: 'fill', rows: 5, cols: 5, speed0: 20, speed1: 100, power0: 20, power1: 100, passes: 1, size: 10, gap: 3, ...load('test', {}) };
    const num = (key, label, min, max, step = 'any') => ({ key, label, value: was[key], min, max, step });
    const v = await ask('Material Test', [
      { key: 'mode', label: 'Mode', value: was.mode, options: cutModes.values().filter((m) => !m.pictures).map((m) => [m.id, m.name]) },
      num('rows', 'Rows', 1, 30, 1), num('speed0', 'Speed From (mm/s)', 0.1, 10000), num('speed1', 'Speed To (mm/s)', 0.1, 10000),
      num('cols', 'Columns', 1, 30, 1), num('power0', 'Power From (%)', 0, 100), num('power1', 'Power To (%)', 0, 100),
      num('passes', 'Passes', 1, 100, 1), num('size', 'Square (mm)', 1, 200), num('gap', 'Gap (mm)', 0, 100),
    ]);
    if (!v) return;
    const { button, ...keep } = v;
    store('test', keep);
    await materialTest(v);
  }, { label: '&Material Test…', menu: 'E&xtensions/&Lasercutting', dialog: true });
  addQuickAction(api, { id: 'material-test', label: 'Material Test', command: 'laser.material-test' });
}
