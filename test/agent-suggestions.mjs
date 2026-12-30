// Agent Suggestions: what a file may hold, and what counts as edited.
import assert from 'node:assert/strict';
import { clean, markOf } from '../app/extensions/agent-suggestions/marks.js';

assert.equal(clean('x'), undefined);
assert.equal(clean([{ id: 'a' }, { what: 'no id' }, { id: '<b>', what: 'x' }]), undefined);
assert.deepEqual(clean([{ id: 'a', what: ' Bigger ', sure: 'very', ids: ['o', 4, '"'], was: 'q', state: 'odd', more: 1 }, { id: 'a', what: 'twice' }]),
  [{ id: 'a', what: 'Bigger', why: '', sure: 'likely', ids: ['o'], was: 'q' }]);
assert.deepEqual(clean([{ id: 'p', what: 'x', board: 'b1', was: 'q', state: 'dismissed' }]), [{ id: 'p', what: 'x', why: '', sure: 'likely', board: 'b1', state: 'dismissed' }]);

const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const path = (dx, more) => ({ id: 'o', name: 'Path', nodes: [node(10.255 + dx, 5), node(60.005 + dx, 40.1)], fill: '#ff0000', opacity: 1, ...more });
const was = markOf([path(0)]);
assert.equal(markOf([path(0, { name: 'Renamed', locked: true })]), was, 'a name or a lock is no edit');
assert.equal(markOf([JSON.parse(JSON.stringify(path(0)))]), was, 'nor saving it');
for (const dx of [0.1, 612.33, 1e4 / 3, -7000.7]) assert.equal(markOf([path(dx)], { x: dx, y: 0 }), was, 'nor moving its page');
assert.notEqual(markOf([path(5)]), was, 'moving it is');
assert.notEqual(markOf([path(0, { fill: '#ff0001' })]), was, 'and recolouring it');
assert.notEqual(markOf([null]), was, 'and deleting it');

const type = (more, m = [1, 0, 0, 1, 30, 40]) => ({ id: 't', nodes: [node(1, 1)], text: { content: 'Hello', size: 12, m, page: '4', ...more } });
const said = markOf([type()]);
assert.equal(markOf([{ ...type({ page: '9' }), nodes: [] }]), said, 'type goes by its wording, not its outlines or page number');
assert.equal(markOf([type({}, [1, 0, 0, 1, 130, 40])], { x: 100, y: 0 }), said);
assert.notEqual(markOf([type({ content: 'Hallo' })]), said);

const looks = new Map([['g', { opacity: 1 }]]), member = path(0, { groups: ['g'] }), worn = markOf([member], undefined, looks);
assert.notEqual(markOf([member], undefined, new Map([['g', { opacity: 0.5 }]])), worn, 'its group fading is an edit');
assert.equal(markOf([path(0, { groups: ['h'] })], undefined, new Map([['h', { opacity: 1 }]])), worn, 'a group under a new id is not');
console.log('agent-suggestions: all passed');
