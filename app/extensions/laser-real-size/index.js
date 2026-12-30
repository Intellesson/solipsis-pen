// Real Size: X, Y, W and H in mm. X and Y are those of the corner nearest the
// machine's origin, counted from it, as the bed's grid is numbered.

import { activeBoard } from '/js/doc.js';
import { transformNow, translate, scaleAbout } from '/js/geometry.js';
import { selectionBounds } from '/js/editor.js';
import { PT, machineNow, bedOf, make, form, load, store } from '/ext/lasercutting/index.js';

const FIELDS = [
  { key: 'x', label: 'X', unit: 'mm', step: 'any' }, { key: 'y', label: 'Y', unit: 'mm', step: 'any' },
  { key: 'w', label: 'Width', unit: 'mm', min: 0, step: 'any' }, { key: 'h', label: 'Height', unit: 'mm', min: 0, step: 'any' },
  { key: 'keep', label: 'Keep Proportions', check: true },
];
const r2 = (v) => Math.round(v * 100) / 100;

export function activate(api) {
  const { ed, checkpoint, changed, selectedObjects } = api.editor;
  let ui = null, keep = load('proportions', true);

  // The corner measured to, in the document, and where it counts from.
  function measure() {
    const b = selectionBounds();
    if (!b) return null;
    const { origin } = machineNow(), board = bedOf(activeBoard(ed.doc)), c = origin === 'c', right = origin.endsWith('r'), bottom = c || origin.startsWith('b');
    const ax = right ? b.x + b.w : b.x, ay = bottom ? b.y + b.h : b.y;
    const ox = c ? board.x + board.width / 2 : right ? board.x + board.width : board.x, oy = c ? board.y + board.height / 2 : bottom ? board.y + board.height : board.y;
    return { b, ax, ay, ox, oy, dx: right ? -1 : 1, dy: bottom ? -1 : 1 };
  }
  const apply = (fn) => { checkpoint(); for (const o of selectedObjects()) transformNow(o, fn); changed(); };

  api.properties.add({
    id: 'laser-size', title: 'Real Size', when: (kind, objs) => kind !== 'none' && kind !== 'artboard' && !!objs?.length,
    mount(el) {
      const host = make('div');
      el.append(host);
      ui = form(host, (key, v) => {
        if (key === 'keep') { keep = v; store('proportions', v); return; }
        const m = measure();
        if (!m || v === null) { changed('selection'); return; }
        if (key === 'x') apply(translate(m.ox + m.dx * v * PT - m.ax, 0));
        else if (key === 'y') apply(translate(0, m.oy + m.dy * v * PT - m.ay));
        else {
          const was = key === 'w' ? m.b.w : m.b.h, k = (v * PT) / was;
          if (!was || !(k > 0)) { changed('selection'); return; }
          apply(scaleAbout(m.ax, m.ay, key === 'w' || keep ? k : 1, key === 'h' || keep ? k : 1));
        }
      });
    },
    render() {
      const m = measure();
      if (!m || !ui) return;
      const now = { x: r2(((m.ax - m.ox) * m.dx) / PT), y: r2(((m.ay - m.oy) * m.dy) / PT), w: r2(m.b.w / PT), h: r2(m.b.h / PT), keep };
      ui.draw(FIELDS, (k) => ({ value: now[k], own: true }));
    },
  });
}
