// Canvas Edges: the canvas is a sheet of a set size (size.js), not endless. The
// middle of the view stays on it (view.js), new artboards go in rows on it
// (plane.js), and what lies beyond is dark. It only grows when the user says so
// (View > Expand Canvas): one undo step, kept with the document.
//
// Artwork further out than that, as a file from elsewhere may have, counts as
// canvas too, or it could never be reached. Measuring it all takes a moment in
// a big document, so it is only done when the view comes to the edge.

import { ed, changed, checkpoint } from '/js/editor.js';
import { boardsShown, modeOf } from '/js/boards.js';
import { bounds } from '/js/geometry.js';
import { choose, notify } from '/js/dialog.js';
import { setPlane, within } from '/js/plane.js';
import { toDoc, toScreen } from '/js/view.js';
import { BASE, canvasBox, cleanSize, next, around } from './size.js';

const KEY = 'canvas-edges';
const sizeNow = () => ed.doc.ext?.[KEY]?.size || BASE;
const plain = () => canvasBox(sizeNow(), boardsShown(), !!modeOf());

let art = { doc: null, version: -1, box: null };
function artBox() {
  if (art.doc !== ed.doc || art.version !== ed.version) {
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const layer of ed.doc.layers) for (const o of layer.objects) {
      const k = bounds(o);
      if (!k || !Number.isFinite(k.x + k.y + k.w + k.h)) continue;
      l = Math.min(l, k.x); t = Math.min(t, k.y); r = Math.max(r, k.x + k.w); b = Math.max(b, k.y + k.h);
    }
    art = { doc: ed.doc, version: ed.version, box: r >= l ? { x: l, y: t, width: r - l, height: b - t } : null };
  }
  return art.box;
}
function viewBox() {
  const { width: w, height: h } = document.getElementById('canvas').getBoundingClientRect();
  return around([[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => ({ ...toDoc(x, y), width: 0, height: 0 })));
}
const box = () => {
  const b = plain();
  return within(viewBox(), b) ? b : around([b, artBox()]);
};

let asking = false;
async function expand(then = null) {
  if (asking) return;
  const size = next(sizeNow()), n = boardsShown().length;
  if (!size) { await notify('The canvas is as big as it goes', then ? 'Start another document for more artboards.' : ''); return; }
  asking = true;
  try {
    const doc = ed.doc;
    const said = await choose(then ? 'There’s no room for another artboard' : 'Expand the canvas?', {
      detail: `This document has ${n} artboard${n === 1 ? '' : 's'}. Expanding makes the canvas twice as wide and tall.\n\nThe more you put in one document, the more memory it needs. One that gets too big may not open again.`,
      buttons: ['Expand Canvas', 'Cancel'],
    });
    if (said !== 0 || ed.doc !== doc) return;
    checkpoint();
    ed.doc.ext = { ...ed.doc.ext, [KEY]: { size } };
    changed();
    then?.();
  } finally { asking = false; }
}

function edges() {
  const b = box();
  if (within(viewBox(), b)) return '';
  const { width: w, height: h } = document.getElementById('canvas').getBoundingClientRect();
  const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]].map(([x, y]) => toScreen(x, y));
  const d = `M${pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`;
  return `<path class="ce-beyond" fill-rule="evenodd" d="M-9 -9H${w + 9}V${h + 9}H-9Z${d}"/><path class="ce-edge" d="${d}"/>`;
}

export function activate(api) {
  api.css('canvas-edges.css');
  api.doc.extend(KEY, cleanSize);
  setPlane({ box, full: expand });
  api.onChange((kinds) => { if (kinds.has('doc')) art.doc = null; });   // a drag changes artwork without a new version
  api.render.overlay('edges', edges);
  api.commands.add('view.expand-canvas', () => expand(), { label: 'E&xpand Canvas…', menu: 'View', dialog: true });
  api.onDispose(() => { setPlane(null); changed('view'); });
  changed('view');
}
