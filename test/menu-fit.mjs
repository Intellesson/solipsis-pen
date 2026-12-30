// Menus that are never longer than the room under the menu bar (electron/menu-fit.js).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';

const load = Module._load;
Module._load = function (name, ...more) { return name === 'electron' ? { screen: {} } : load.call(this, name, ...more); };
const { fitAll, tall } = createRequire(import.meta.url)('../electron/menu-fit.js');
const item = (i) => (i % 7 === 6 ? { type: 'separator' } : { label: `Item ${i}` }), many = (n) => Array.from({ length: n }, (_, i) => item(i));
const names = (list) => list.flatMap((x) => (x.label === 'More' ? names(x.submenu) : x.type === 'separator' ? [] : [x.label, ...(x.submenu ? names(x.submenu) : [])]));
const check = (list, room, top = true, whole = 700) => { assert.ok(tall(list) <= (top ? room : whole)); for (const x of list) if (x.submenu) check(x.submenu, room, false, whole); };

const short = [{ label: 'Edit', submenu: many(10) }];
assert.deepEqual(fitAll(short, 600, 700), short, 'one that fits is left as it is');
for (const n of [26, 40, 90, 400]) for (const room of [192, 400, 650]) {
  const before = [{ label: 'Extensions', submenu: [...many(n), { label: 'Deep', submenu: many(80) }] }], out = fitAll(before, room, 700);
  check(out[0].submenu, room);
  assert.deepEqual(names(out), names(before), 'nothing is lost, and the order stays');
  assert.equal(before[0].submenu.length, n + 1, 'what it was given is not touched');
}
assert.deepEqual(fitAll([{ label: 'Pause', click: 1 }], 300, 700), [{ label: 'Pause', click: 1 }]);
console.log('Menus fit under the bar.');
