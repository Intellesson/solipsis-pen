// The drawing modes (Draw Normal, Draw Behind, Draw Inside; Shift+D
// steps through them) and the screen modes (F steps through them; Tab hides
// the panels), as at the foot of Illustrator's toolbar.

import { ed, changed, checkpoint, selectedObjects, insideClip, flash } from './editor.js';
import { findObject, uid, isLive } from './doc.js';

const DRAW_MODES = ['normal', 'behind', 'inside'];

// Draw Inside needs one shape selected: it becomes the clip of a new group,
// and new artwork goes into that group. The shape keeps showing its paint.
function startInside() {
  const objs = selectedObjects();
  const [obj] = objs;
  if (objs.length !== 1 || isLive(obj) || obj.clip || obj.mask || obj.nodes.length < 2) {
    flash('Draw Inside needs one shape selected to draw into.');
    return false;
  }
  checkpoint();
  const g = uid(), f = findObject(ed.doc, obj.id);
  const groups = [...(obj.groups || []), g];
  obj.groups = groups;
  const clip = {
    ...structuredClone(obj), id: uid(), name: 'Clipping Path', groups, clip: true, fill: 'none', stroke: 'none', opacity: 1,
  };
  delete clip.blend;
  f.layer.objects.splice(f.index + 1, 0, clip);
  ed.drawInside = g;
  changed();
  return true;
}

export function setDrawMode(mode) {
  if (mode === ed.drawMode && (mode !== 'inside' || insideClip())) return;
  if (mode === 'inside' && !startInside()) return;
  if (mode !== 'inside') ed.drawInside = null;
  ed.drawMode = mode;
  changed('style');
}

export function cycleDrawMode() {
  const next = DRAW_MODES[(DRAW_MODES.indexOf(ed.drawMode) + 1) % DRAW_MODES.length];
  // Without a shape to draw into, Draw Inside is passed over.
  if (next === 'inside' && selectedObjects().length !== 1) setDrawMode('normal');
  else setDrawMode(next);
}

// ---------- screen modes ----------

const SCREEN_MODES = ['normal', 'menus', 'full'];
let screen = 'normal';

export function setScreenMode(mode) {
  screen = mode;
  document.body.classList.toggle('full-screen', mode === 'full');
  window.bridge?.setScreenMode(mode);
  changed('style');
}

export const cycleScreenMode = () => setScreenMode(SCREEN_MODES[(SCREEN_MODES.indexOf(screen) + 1) % SCREEN_MODES.length]);

// Tab: the panels and toolbar come and go.
export function togglePanels() {
  document.body.classList.toggle('bare');
  window.dispatchEvent(new Event('resize'));
}

// ---------- buttons ----------

const $ = (id) => document.getElementById(id);

export function bindModes() {
  for (const mode of DRAW_MODES) $(`draw-${mode}`).addEventListener('click', () => setDrawMode(mode));
  $('screen-mode').addEventListener('click', cycleScreenMode);
}

export function renderModes() {
  if (ed.drawMode === 'inside' && !insideClip()) {
    ed.drawMode = 'normal';
    ed.drawInside = null;
  }
  for (const mode of DRAW_MODES) $(`draw-${mode}`).classList.toggle('active', ed.drawMode === mode);
  $('screen-mode').title = `Change Screen Mode (F): ${{ normal: 'Normal Screen Mode', menus: 'Full Screen Mode with Menus', full: 'Full Screen Mode' }[screen]}`;
}
