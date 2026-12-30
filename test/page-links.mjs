// The places an agent's writing names (app/js/link-words.js).
import assert from 'node:assert/strict';
import { placesIn, placeOf } from '../app/js/link-words.js';

const go = (t, named) => placesIn(t, named).map((p) => `${t.slice(p.from, p.to)}>${p.go}`);
assert.deepEqual(go('On page 95, "thier".'), ['page 95>page:95']);
assert.deepEqual(go('Pages 95 and 142 have typos'), ['Pages 95>page:95', '142>page:142']);
assert.deepEqual(go('pages 4-6, 9, and 12.'), ['pages 4>page:4', '6>page:6', '9>page:9', '12>page:12']);
assert.deepEqual(go('see p95, p. 7 and pp. 3–4'), ['p95>page:95', 'p. 7>page:7', 'pp. 3>page:3', '4>page:4']);
assert.deepEqual(go('Chain page 3:4'), ['page 3:4>page:3:4']);
assert.deepEqual(go('page 5 to page 8'), ['page 5>page:5', 'page 8>page:8']);
// Not places: sizes, counts, other words.
assert.deepEqual(go('191 pages, 12 px, a page 40px wide, page 1.5, help 3, 20%'), []);
assert.deepEqual(go('page 2, 14px type'), ['page 2>page:2']);
// Objects, only by names that are known.
assert.deepEqual(go('o12 and g3 on b1, not o99', (s) => s !== 'o99'), ['o12>o12', 'g3>g3', 'b1>b1']);
assert.deepEqual(go('photo12 co2'), []);
for (const ok of ['page:95', 'page:3:4', 'o12', 'g3', 'b1']) assert.equal(placeOf(ok), ok);
for (const no of ['https://x.y', 'page:', 'file:///c', 'javascript:1', 'o', 'page:1/2', 'L1']) assert.equal(placeOf(no), null);
console.log('page links: all good');
