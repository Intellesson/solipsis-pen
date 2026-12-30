// Holding Tabs: a step after the order is settled, turning the laser off for
// short pieces of each closed outline, so that parts stay in the sheet.
// marks.js shows on the canvas where they fall.

import { addField, addStage } from '/ext/lasercutting/index.js';
import { showMarks } from './marks.js';

export const hasTabs = (cut) => cut.mode === 'line' && (cut.tabs > 0 || cut.tabEvery > 0);

// A path with its tabs: points whose s is 0 where the laser is off. An outline
// that lost an edge to Skip Doubled Lines gets them along what it has left.
// Null when there is no room for one.
export function tabbed(path, cut) {
  const list = path.closed ? [...path.pts, path.pts[0]] : path.pts, at = [0], width = cut.tabWidth;
  for (let i = 1; i < list.length; i++) at.push(at[i - 1] + Math.hypot(list[i].x - list[i - 1].x, list[i].y - list[i - 1].y));
  const all = at.at(-1), asked = Math.max(cut.tabs, cut.tabEvery > 0 ? Math.max(2, Math.ceil(all / cut.tabEvery - 1e-6)) : 0);
  // At least two thirds of an outline is cut.
  const count = Math.min(asked, Math.floor(all / (width * 3)));
  if (count < 1) return null;

  // Counted from the outline's top left point, wherever the cut starts, so
  // that they stay put when the order changes.
  let first = 0;
  if (path.closed) path.pts.forEach((p, i) => { const q = path.pts[first]; if (p.y < q.y || (p.y === q.y && p.x < q.x)) first = i; });
  const gaps = [];
  for (let k = 0; k < count; k++) {
    const mid = (at[first] + ((k + 0.5) * all) / count) % all, a = mid - width / 2, b = mid + width / 2;
    if (a < 0) gaps.push([0, b], [a + all, all]); else if (b > all) gaps.push([a, all], [0, b - all]); else gaps.push([a, b]);
  }
  gaps.sort((p, q) => p[0] - q[0]);
  const ends = gaps.flat(), pts = [{ ...list[0] }];
  let e = 0, g = 0;
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i], d = at[i] - at[i - 1], stops = [];
    while (e < ends.length && ends[e] < at[i]) { if (ends[e] > at[i - 1]) stops.push(ends[e]); e++; }
    let from = at[i - 1];
    for (const to of [...stops, at[i]]) {
      const mid = (from + to) / 2, k = d ? (to - at[i - 1]) / d : 1;
      while (g < gaps.length && gaps[g][1] <= mid) g++;
      const off = g < gaps.length && gaps[g][0] < mid;
      pts.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, s: off ? 0 : b.s ?? 1 });
      from = to;
    }
  }
  return { ...path, pts, closed: false, outline: path.outline || path.pts };
}

export function activate(api) {
  addField(api, { key: 'tabs', label: 'Holding Tabs', value: 0, min: 0, max: 100, step: 1, modes: ['line'], title: 'The least number of uncut gaps left in each closed outline' });
  addField(api, { key: 'tabEvery', label: 'Tab Every', unit: 'mm', value: 0, min: 0, max: 1000, modes: ['line'], title: 'Bigger outlines get more: one for each this far round. 0 is off' });
  addField(api, { key: 'tabWidth', label: 'Tab Width', unit: 'mm', value: 0.5, min: 0.05, max: 20, step: 0.05, modes: ['line'], title: 'How much is left uncut, before the width of the beam' });
  addStage(api, {
    id: 'tabs', at: 'paths', order: 80,
    run(op, job) {
      if (!hasTabs(op.cut)) return;
      let small = 0;
      op.paths = op.paths.map((p) => {
        if (p.raster || !(p.closed || p.outline)) return p;
        const got = tabbed(p, op.cut);
        if (!got && p.closed) small++;
        return got || p;
      });
      if (small) job.warn(`${op.name}: ${small === 1 ? '1 shape is' : `${small} shapes are`} too small for a holding tab, and will be cut right through.`);
    },
  });
  showMarks(api, hasTabs);
}
