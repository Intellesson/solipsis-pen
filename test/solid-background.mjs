// Solid Background: what is kept, and where it paints.
import assert from 'node:assert/strict';
import { cleanSolid, withColor, colorOf, paintsOn, boxesOf } from '../app/extensions/solid-background/solid.js';

const boards = [{ id: 'a', x: 0, y: 0, width: 100, height: 50 }, { id: 'b', x: 120, y: 0, width: 100, height: 50 }, { id: 'spare', overflow: true, x: -900, y: 0, width: 100, height: 50 }];
const doc = { artboards: boards };

// What is kept: colours only, for boards there are.
assert.equal(cleanSolid(null, doc), undefined);
assert.equal(cleanSolid({ color: '"/><script>' }, doc), undefined);
assert.deepEqual(cleanSolid({ color: '#FFFFFF', boards: { a: '#ff0000', b: '#ffffff', gone: '#00ff00', spare: 'red' } }, doc), { color: '#ffffff', boards: { a: '#ff0000' } });
assert.deepEqual(cleanSolid({ color: null, boards: { a: '#ff0000', b: null } }, doc), { color: null, boards: { a: '#ff0000' } });

let v = withColor(undefined, '#ffffff');
assert.deepEqual(v, { color: '#ffffff', boards: {} });
const before = JSON.stringify(v), two = withColor(v, '#0000ff', 'b');
assert.equal(JSON.stringify(v), before, 'replaced, never changed');
assert.equal(colorOf(two, boards[1]), '#0000ff');
assert.equal(colorOf(withColor(v, null, 'b'), boards[1]), null, 'one board without');
assert.equal(colorOf(v, boards[2]), null, 'never the overflow board');
assert.deepEqual(withColor(two, '#111111'), { color: '#111111', boards: {} }, 'all of them again');
assert.equal(withColor(two, null), undefined);

// One board: exactly its own box.
const box = (r) => [r.x, r.y, r.width, r.height, r.color];
assert.deepEqual(paintsOn(v, boards, boards[0]).map(box), [[0, 0, 100, 50, '#ffffff']]);
assert.deepEqual(paintsOn(undefined, boards, boards[0]), []);
assert.deepEqual(paintsOn(v, boards, boards[2]), []);
// With bleed: out to the sheet's edge, then the page.
assert.deepEqual(paintsOn(v, boards, { id: 'a', x: -9, y: -9, width: 118, height: 68 }).map(box), [[-9, -9, 118, 68, '#ffffff'], [0, 0, 100, 50, '#ffffff']]);
// A spread in two colours: neither page's bleed covers the other.
const spread = [boards[0], { ...boards[1], x: 100 }];
const on = paintsOn(two, spread, { id: 'a', sheet: ['a', 'b'], x: -9, y: -9, width: 218, height: 68 });
const at = (x, y) => on.filter((r) => x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height).at(-1)?.color;
assert.deepEqual([at(-5, 20), at(50, 20), at(99, 20), at(101, 20), at(205, 20)], ['#ffffff', '#ffffff', '#ffffff', '#0000ff', '#0000ff']);
// A slice over two boards: only the boards, not the gap between.
assert.deepEqual(paintsOn(two, boards, { x: 50, y: 10, width: 100, height: 20 }).map(box), [[50, 10, 50, 20, '#ffffff'], [120, 10, 30, 20, '#0000ff']]);

// As objects: the bleed, but never past halfway to the next board.
assert.deepEqual(boxesOf(v, boards.slice(0, 2), 9).map(box), [[-9, -9, 118, 68, '#ffffff'], [111, -9, 118, 68, '#ffffff']]);
assert.deepEqual(boxesOf(v, boards.slice(0, 2), 40).map(box)[0], [-10, -10, 120, 70, '#ffffff']);
assert.deepEqual(boxesOf(v, boards.slice(0, 2)).map(box)[0], [0, 0, 100, 50, '#ffffff']);
console.log('solid-background: all good');
