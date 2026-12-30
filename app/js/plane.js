// How far the canvas goes. The canvas-edges extension says (setPlane); with it
// off there are no edges and everything here says there is room.
//
// box(): the canvas in document units { x, y, width, height }.
// full(then): an artboard has no room left; asks to expand, then runs then().

let plane = null;

export const setPlane = (p) => { plane = p; };
export const planeBox = () => plane?.box() || null;
export const planeFull = (then) => plane?.full(then);

export const within = (box, b = planeBox()) => !b || (box.x >= b.x - 0.01 && box.y >= b.y - 0.01 && box.x + box.width <= b.x + b.width + 0.01 && box.y + box.height <= b.y + b.height + 0.01);

// p kept on the canvas.
export const onPlane = (p, b = planeBox()) => (b ? { ...p, x: Math.min(b.x + b.width, Math.max(b.x, p.x)), y: Math.min(b.y + b.height, Math.max(b.y, p.y)) } : p);

// The next free place for an artboard: right of the last one, in a new row
// under them all once the row reaches the edge, or null when there is none.
export function placeFor(boards, { width, height }, gap, b = planeBox()) {
  const last = boards[boards.length - 1];
  const beside = { x: Math.max(...boards.filter((k) => k.y < last.y + last.height && k.y + k.height > last.y).map((k) => k.x + k.width)) + gap, y: last.y, width, height };
  if (within(beside, b)) return beside;
  const under = { x: Math.min(...boards.map((k) => k.x)), y: Math.max(...boards.map((k) => k.y + k.height)) + gap, width, height };
  return within(under, b) ? under : null;
}
