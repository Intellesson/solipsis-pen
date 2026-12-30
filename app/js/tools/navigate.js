// The Hand (H) and Zoom (Z) tools, which move the view and never the artwork.

import { ed } from '../editor.js';
import { tools as toolRegistry } from '../registry.js';
import { panBy, zoomStep } from '../view.js';
import { setCursor } from './common.js';

let last = null;
export const handTool = {
  cursor: 'grab',
  down(p) {
    last = p;
    setCursor('grabbing');
  },
  move(p) {
    if (!last) return;
    panBy(p.sx - last.sx, p.sy - last.sy);
    last = p;
  },
  up() {
    last = null;
    setCursor(ed.tool === 'hand' ? 'grab' : toolRegistry.get(ed.tool)?.handlers?.cursor);
  },
};

// Click to zoom in, Alt-click to zoom out.
export const zoomTool = {
  cursor: 'zoom-in',
  down(p) { zoomStep(p.alt ? -1 : 1, p.sx, p.sy); },
  move() {},
  up() {},
  hover(p) { setCursor(p.alt ? 'zoom-out' : 'zoom-in'); },
};
