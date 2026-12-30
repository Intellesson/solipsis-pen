// The mini map's sums (app/extensions/mini-map/map.js).
// Run: node test/mini-map.mjs
import assert from 'node:assert/strict';
import { worldOf, sizeOf, frameOf, marker, within } from '../app/extensions/mini-map/map.js';

const canvas = { w: 1200, h: 800 }, rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => ({ x: a, y: b }));
const one = worldOf([{ x: 0, y: 0, width: 1000, height: 600 }]);
const book = worldOf(Array.from({ length: 30 }, (_, i) => ({ x: 0, y: i * 900, width: 600, height: 800 })));
for (const world of [one, book, worldOf([])]) {
  const size = sizeOf(world, canvas);
  assert.ok(size.w >= 64 && size.h >= 64 && size.w <= 240 && size.h <= 360, JSON.stringify(size));
  // Wherever the view is, it is on the map, and a point goes there and back.
  for (const view of [rect(100, 100, 200, 100), rect(-9000, 5000, 400, 300), rect(-5000, -5000, 40000, 30000)]) {
    const f = frameOf(world, view, size);
    for (const p of view) {
      const q = f.to(p.x, p.y), back = f.from(q.x, q.y);
      assert.ok(q.x >= 4.99 && q.y >= 4.99 && q.x <= size.w - 4.99 && q.y <= size.h - 4.99);
      assert.ok(Math.hypot(back.x - p.x, back.y - p.y) < 1e-6);
    }
  }
}
assert.ok(sizeOf(book, canvas).h > sizeOf(one, canvas).h);
assert.ok(marker(rect(10, 10, 3, 2)) && !marker(rect(10, 10, 30, 2)));
// A picture bigger than the path it is clipped to shows no further than the path.
const pic = { x: 0, y: 0, w: 100, h: 100 };
assert.deepEqual(within(pic, []), pic);
assert.deepEqual(within(pic, [undefined, { x: 20, y: 30, w: 200, h: 10 }]), { x: 20, y: 30, w: 80, h: 10 });
assert.equal(within(pic, [{ x: 200, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 10, h: 10 }]), null);
console.log('mini-map: ok');
