// The canvas's edges: its size, and where artboards go on it.
// Run: node test/canvas-edges.mjs
import assert from 'node:assert/strict';
import { BASE, MOST, canvasBox, cleanSize, next } from '../app/extensions/canvas-edges/size.js';
import { setPlane, planeBox, planeFull, within, onPlane, placeFor } from '../app/js/plane.js';

const A4 = { width: 595, height: 842 };
const fill = (size) => {
  const boards = [{ x: 0, y: 0, ...A4 }], b = canvasBox(size, boards, false);
  for (let p; (p = placeFor(boards, A4, 20, b)); ) { assert.ok(within(p, b)); boards.push(p); assert.ok(boards.length < 20000); }
  for (let i = 1; i < boards.length; i++) assert.ok(boards[i].y > boards[i - 1].y || boards[i].x >= boards[i - 1].x + 595 + 20);
  return boards.length;
};
const n = fill(BASE);
assert.ok(n > 200, `only ${n} artboards`);
assert.ok(fill(BASE * 2) > n * 3.5);
// Boards a file has further out are on the canvas; pages have room round them.
assert.ok(within({ x: 90000, y: 0, ...A4 }, canvasBox(BASE, [{ x: 90000, y: 0, ...A4 }], false)));
assert.deepEqual(canvasBox(BASE, [{ x: 0, y: 0, width: 100, height: 90000 }], true), { x: -2000, y: -2000, width: 4100, height: 94000 });
assert.equal(next(MOST), null);
assert.deepEqual([cleanSize({ size: BASE * 4 }), cleanSize({ size: 1e12 }), cleanSize(null), cleanSize({ size: 'x' })], [{ size: BASE * 4 }, undefined, undefined, undefined]);
// With the extension off there are no edges.
assert.equal(planeBox(), null); assert.equal(planeFull(), undefined);
assert.ok(within({ x: 1e9, y: 0, ...A4 })); assert.equal(onPlane({ x: 1e9, y: 2 }).x, 1e9);
setPlane({ box: () => ({ x: 0, y: 0, width: 10, height: 10 }) });
assert.deepEqual(onPlane({ x: 99, y: -5, shift: true }), { x: 10, y: 0, shift: true });
console.log(`canvas-edges: ok (${n} A4 artboards before the canvas is full)`);
