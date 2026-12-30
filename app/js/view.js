// The viewport: pan, zoom and turn, and conversion between document
// and screen (canvas-relative pixel) coordinates. ed.view.angle (radians) is
// set by the Rotate View tool; the document itself never turns.

import { ed, changed, selectionBounds, setTurner, setLimiter } from './editor.js';
import { onPlane } from './plane.js';
import { activeBoard } from './doc.js';

// Illustrator's zoom steps, as fractions.
const STEPS = [
  0.0313, 0.0417, 0.0625, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667,
  1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64,
];
const MIN_ZOOM = STEPS[0];
const MAX_ZOOM = STEPS[STEPS.length - 1];

const canvasRect = () => document.getElementById('canvas').getBoundingClientRect();

export function toDoc(sx, sy) {
  const v = ed.view, x = (sx - v.x) / v.zoom, y = (sy - v.y) / v.zoom;
  if (!v.angle) return { x, y };
  const c = Math.cos(v.angle), s = Math.sin(v.angle);
  return { x: x * c + y * s, y: y * c - x * s };
}

export function toScreen(x, y) {
  const v = ed.view;
  if (v.angle) {
    const c = Math.cos(v.angle), s = Math.sin(v.angle);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  return { x: x * v.zoom + v.x, y: y * v.zoom + v.y };
}

// Pans so that document point p is at screen point (sx, sy).
function pin(p, sx, sy) {
  ed.view.x = ed.view.y = 0;
  const s = toScreen(p.x, p.y);
  ed.view.x = sx - s.x;
  ed.view.y = sy - s.y;
}

// Turns the view to `angle` about the middle of the window.
export function rotateView(angle) {
  const r = canvasRect(), p = toDoc(r.width / 2, r.height / 2);
  ed.view.angle = angle || 0;
  pin(p, r.width / 2, r.height / 2);
  changed('view');
}

setTurner(rotateView);   // undo and redo turn it too

export function viewCenter() {
  const r = canvasRect();
  return toDoc(r.width / 2, r.height / 2);
}

// The middle of the view never leaves the canvas (plane.js), however it was moved.
function keepOnPlane() {
  const c = viewCenter(), k = onPlane(c), r = canvasRect();
  if (r.width && (Math.abs(k.x - c.x) > 0.01 || Math.abs(k.y - c.y) > 0.01)) pin(k, r.width / 2, r.height / 2);
}
setLimiter(keepOnPlane);

// Zooms keeping the document point under (sx, sy) fixed. Defaults to the centre.
export function zoomTo(zoom, sx, sy) {
  if (sx === undefined) {
    const r = canvasRect();
    sx = r.width / 2;
    sy = r.height / 2;
  }
  zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  const p = toDoc(sx, sy);
  ed.view.zoom = zoom;
  pin(p, sx, sy);
  changed('view');
}

const nextStep = (dir) => {
  const z = ed.view.zoom;
  return dir > 0
    ? STEPS.find((s) => s > z * 1.001) ?? MAX_ZOOM
    : [...STEPS].reverse().find((s) => s < z / 1.001) ?? MIN_ZOOM;
};

// One Illustrator zoom step in (dir 1) or out (dir -1).
export const zoomStep = (dir, sx, sy) => zoomTo(nextStep(dir), sx, sy);

// View > Zoom In and Zoom Out: as Illustrator does, anything selected ends up
// in the middle of the window.
export function zoomMenu(dir) {
  const b = selectionBounds();
  if (!b) { zoomStep(dir); return; }
  const r = canvasRect(), zoom = nextStep(dir);
  ed.view.zoom = zoom;
  pin({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, r.width / 2, r.height / 2);
  changed('view');
}

export function panBy(dx, dy) {
  ed.view.x += dx;
  ed.view.y += dy;
  changed('view');
}

export const fitArtboard = () => fit(activeBoard(ed.doc));

export function fitAll(list = ed.doc.artboards) {
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  fit({ x, y, width: Math.max(...list.map((b) => b.x + b.width)) - x, height: Math.max(...list.map((b) => b.y + b.height)) - y });
}

export function fit({ x, y, width, height }) {
  const r = canvasRect();
  // Turned, the box takes up more of the window.
  const c = Math.abs(Math.cos(ed.view.angle || 0)), s = Math.abs(Math.sin(ed.view.angle || 0));
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((r.width - 80) / (width * c + height * s), (r.height - 80) / (width * s + height * c))));
  ed.view.zoom = zoom;
  pin({ x: x + width / 2, y: y + height / 2 }, r.width / 2, r.height / 2);
  changed('view');
}
