// The Shape Builder tool (Shift+M), as in Illustrator. With shapes
// selected it lights up the separate areas they make where they overlap.
// Click an area to make it a shape of its own, or drag across areas to merge
// them into one, which takes the look of the area the drag started in.
// Alt-click or Alt-drag takes areas away. What is left stays in pieces.

import { ed, changed, selectedObjects, flash } from '../editor.js';
import { isLive } from '../doc.js';
import { shapeFaces, buildShapes, faceAt } from '../paths.js';
import { setCursor, selectCursor } from './common.js';

let cache = null;   // the faces of the current selection
let drag = null;

const usable = (o) => !isLive(o) && !o.image && !o.clip && o.nodes.length > 1 && (o.closed || o.fill !== 'none');

// The selection's faces, worked out again only when the selection or its shapes change.
function faces() {
  const objs = selectedObjects().filter(usable);
  if (!objs.length) return null;
  const same = cache && cache.objs.length === objs.length && cache.objs.every((o, i) => o === objs[i] && cache.nodes[i] === o.nodes);
  if (!same) cache = { objs, nodes: objs.map((o) => o.nodes), faces: shapeFaces(objs) };
  return cache;
}

function show(list, erase) {
  ed.ui.builder = list.length ? { d: list.map((f) => f.d).join(''), erase } : null;
  changed('overlay');
}

export const shapeBuilderTool = {
  cursor: selectCursor('+'),

  down(p) {
    const c = faces();
    if (!c) {
      flash('Select the shapes to build with first.');
      return;
    }
    const f = faceAt(c.faces, p.x, p.y);
    drag = f ? { c, picked: [f], alt: p.alt } : null;
    if (drag) show(drag.picked, drag.alt);
  },

  move(p) {
    if (!drag) {
      this.hover(p);
      return;
    }
    const f = faceAt(drag.c.faces, p.x, p.y);
    if (f && !drag.picked.includes(f)) drag.picked.push(f);
    show(drag.picked, drag.alt);
  },

  up() {
    const d = drag;
    drag = null;
    ed.ui.builder = null;
    if (!d) return;
    buildShapes(d.c.objs, d.c.faces, d.alt ? [] : d.picked, d.alt ? d.picked : []);
    cache = null;
  },

  hover(p) {
    const c = selectedObjects().some(usable) ? faces() : null;
    const f = c && faceAt(c.faces, p.x, p.y);
    setCursor(selectCursor(p.alt ? '-' : '+'));
    show(f ? [f] : [], p.alt);
  },

  deactivate() {
    drag = null;
    cache = null;
    ed.ui.builder = null;
    changed('overlay');
  },
};
