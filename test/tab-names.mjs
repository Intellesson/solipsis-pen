// The document tabs' names when they are squeezed (app/js/tab-names.js).
import assert from 'node:assert/strict';
import { tightNames } from '../app/js/tab-names.js';

assert.deepEqual(tightNames(['Field Guide Unit 5 STORY', 'Field Guide Unit 6 Content', 'Logo']), ['5 STORY', '6 Content', 'Logo']);
assert.deepEqual(tightNames(['Unit 1', 'unit 2', 'Unit']), ['Unit 1', 'unit 2', 'Unit']);
assert.deepEqual(tightNames(['Same Name', 'Same Name']), ['Name', 'Name']);
assert.deepEqual(tightNames(['Untitled-1', 'Untitled-2', '']), ['Untitled-1', 'Untitled-2', '']);
assert.deepEqual(tightNames(['Alone with words']), ['Alone with words']);
assert.deepEqual(tightNames([]), []);
console.log('tab-names: all good');
