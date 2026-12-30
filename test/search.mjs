// What the search bar finds, and in what order (app/extensions/search/find.js).
// Run: node test/search.mjs
import assert from 'node:assert/strict';
import { find, score } from '../app/extensions/search/find.js';

const items = [
  { kind: 'panel', name: 'Align', words: 'Lines objects up and spaces them evenly.' },
  { kind: 'panel', name: 'Color', words: 'Mixes colours.' },
  { kind: 'panel', name: 'Color Guide', words: 'Harmony rules' },
  { kind: 'tool', name: 'Pen Tool', words: 'Draws paths' },
  { kind: 'tool', name: 'Pencil Tool', words: 'Draws freehand' },
  { kind: 'menu', name: 'Open\u2026', path: 'File' },
  { kind: 'menu', name: 'Round Corners\u2026', path: 'Effect > Stylize', words: '' },
  { kind: 'menu', name: 'Center on Artboard', path: 'Object' },
  { kind: 'menu', name: 'Outline Stroke', path: 'Object > Path' },
];
const names = (q) => find(items, q).map((x) => x.name);
assert.equal(names('align')[0], 'Align');
assert.deepEqual(names('pen').slice(0, 2), ['Pen Tool', 'Pencil Tool']);
assert.deepEqual(names('colour'), ['Color', 'Color Guide']);
assert.deepEqual(names('centre'), ['Center on Artboard']);
assert.equal(names('effect round')[0], 'Round Corners\u2026');
assert.equal(names('corners round')[0], 'Round Corners\u2026');
assert.equal(names('spaces')[0], 'Align', 'by what it does');
assert.deepEqual(names('zzz'), []);
assert.deepEqual(names('  '), []);
assert.ok(score(items[5], 'open') > 200, 'the dots do not count');
assert.deepEqual(names('a(b['), [], 'odd characters do no harm');
console.log('search: all good');
