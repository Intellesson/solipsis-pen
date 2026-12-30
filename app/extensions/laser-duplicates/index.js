// Skip Doubled Lines: a step after the paths are made, dropping every piece
// already in the cut. What is left of a path that lost some keeps its whole
// outline, so that Cut Order still knows what is inside it.

import { addField, addStage } from '/ext/lasercutting/index.js';

const at = (p) => `${Math.round(p.x * 50)},${Math.round(p.y * 50)}`;   // to 0.02 mm

export function activate(api) {
  addField(api, { key: 'skipDoubled', label: 'Skip Doubled', value: true, check: true, modes: ['line'], title: 'Lines on top of each other are cut once' });
  addStage(api, {
    id: 'duplicates', at: 'paths', order: 20,
    run(op) {
      if (op.cut.mode !== 'line' || !op.cut.skipDoubled) return;
      const seen = new Set();
      op.paths = op.paths.flatMap((path) => {
        if (path.raster) return [path];
        const list = path.closed ? [...path.pts, path.pts[0]] : path.pts, runs = [];
        let run = null, lost = false;
        for (let i = 1; i < list.length; i++) {
          const a = at(list[i - 1]), b = at(list[i]), key = a < b ? `${a} ${b}` : `${b} ${a}`;
          if (a !== b && seen.has(key)) { lost = true; run = null; continue; }
          seen.add(key);
          if (!run) runs.push(run = [list[i - 1]]);
          run.push(list[i]);
        }
        if (!lost) return [path];
        // Closed, the last piece runs on into the first.
        if (path.closed && runs.length > 1 && at(runs[0][0]) === at(list[0]) && at(runs.at(-1).at(-1)) === at(list[0])) runs[0] = [...runs.pop(), ...runs[0].slice(1)];
        return runs.map((pts) => ({ pts, outline: path.closed ? path.pts : undefined }));
      });
    },
  });
}
