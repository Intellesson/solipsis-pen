// Where the holding tabs fall, as dots over the artwork. They are taken from the
// job itself, its tabbed layers only, a moment after the document settles.

import { ed, changed, behindScreen } from '/js/editor.js';
import { pagesOf } from '/js/boards.js';
import { refreshMenu } from '/js/menus.js';
import { buildJob, sorterNow, isLaser, load, store, PT } from '/ext/lasercutting/index.js';

const SETTLE = 200;   // ms
const r2 = (v) => Math.round(v * 100) / 100;

// The pieces of a job's paths the laser is off for, as path data in the document.
function dataOf(job) {
  let d = '';
  const put = (p) => `${r2(job.board.x + p.x * PT)} ${r2(job.board.y + p.y * PT)}`;
  for (const op of job.ops) {
    for (const { pts, raster } of op.paths) {
      if (raster) continue;
      for (let i = 1; i < pts.length; i++) if (pts[i].s === 0) d += `${pts[i - 1].s === 0 && i > 1 ? '' : `M${put(pts[i - 1])}`}L${put(pts[i])}`;
    }
  }
  return d;
}

export function showMarks(api, hasTabs) {
  let on = load('tab-marks', true) !== false, marks = '', timer = 0, turn = 0, seen = null;

  const set = (d) => { if (d === marks) return; marks = d; changed('overlay'); };
  async function work() {
    const mine = ++turn, doc = ed.doc;
    if (behindScreen()) { later(); return; }
    const sorter = sorterNow();
    if (!on || !api.medium.is() || !isLaser(doc) || (sorter?.cuts && !sorter.cuts(doc).some(hasTabs))) { set(''); return; }
    let d = '';
    try {
      for (const board of pagesOf(doc)) {
        d += dataOf(await buildJob({ doc, board, wanted: (op) => hasTabs(op.cut) }));
        if (mine !== turn) return;
      }
    } catch (err) { console.error('The holding tabs could not be shown:', err); d = ''; }
    if (mine !== turn) return;
    if (behindScreen() || ed.doc !== doc) { later(); return; }
    set(d);
  }
  function later() { clearTimeout(timer); timer = setTimeout(work, SETTLE); }

  api.css('tabs.css');
  api.render.overlay('holding-tabs', () => (marks && ed.doc === seen ? { doc: `<path class="lz-tab-under" d="${marks}"/><path class="lz-tab" d="${marks}"/>` } : ''));
  api.onChange((kinds) => {
    if (ed.doc !== seen) { seen = ed.doc; turn++; marks = ''; later(); } else if (kinds.has('doc') || kinds.has('style')) { turn++; later(); }
  });
  api.commands.add('laser.show-tabs', () => { on = !on; store('tab-marks', on); refreshMenu(); if (on) later(); else { turn++; clearTimeout(timer); set(''); } }, { label: 'Show &Holding Tabs', menu: 'E&xtensions/&Lasercutting', checked: () => on });
  api.onDispose(() => { turn++; clearTimeout(timer); });
}
