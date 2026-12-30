// Undoing one author's step from under another's (app/js/history.js).
import assert from 'node:assert/strict';
import { changeOf, carry } from '../app/js/history.js';

const N = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const box = (id, x, y, w = 10, h = 10, more = {}) => ({ id, type: 'path', name: id, nodes: [N(x, y), N(x + w, y), N(x + w, y + h), N(x, y + h)], closed: true, fill: '#ff0000', stroke: 'none', opacity: 1, ...more });
const doc = (layers, more = {}) => ({ artboards: [{ id: 'b1', name: 'A', x: 0, y: 0, width: 100, height: 100 }], activeArtboard: 'b1', activeLayer: layers[0][0], ...more,
  layers: layers.map(([id, objs, m]) => ({ id, name: id, visible: true, ...m, objects: objs.map((o) => JSON.stringify(o)) })) });
const objs = (d) => d.layers.flatMap((l) => l.objects.map((j) => JSON.parse(j)));
const ids = (d) => d.layers.map((l) => l.objects.map((j) => JSON.parse(j).id).join(' ')).join(' | ');
const get = (d, id) => objs(d).find((o) => o.id === id);
// Undo of the step a -> b in now.
const back = (now, a, b) => carry(now, changeOf(b, a));
const again = (now, a, b) => carry(now, changeOf(a, b));

const A = box('a', 0, 0), B = box('b', 20, 0), C = box('c', 40, 0), D = box('d', 60, 0);
let s0 = doc([['l', [A, B, C]]]);

// Nothing since: exactly as it was.
let s1 = doc([['l', [A, box('b', 25, 5), C]]]);
assert.deepEqual(back(s1, s0, s1), s0);

// The agent moves b, the user recolours it: each comes out alone.
let s2 = doc([['l', [A, box('b', 25, 5, 10, 10, { fill: '#00ff00' }), C]]]);
let r = back(s2, s0, s1);
assert.equal(get(r, 'b').nodes[0].x, 20); assert.equal(get(r, 'b').fill, '#00ff00');
r = back(s2, s1, s2);
assert.equal(get(r, 'b').nodes[0].x, 25); assert.equal(get(r, 'b').fill, '#ff0000');

// Both move it: the other's move stays.
s2 = doc([['l', [A, box('b', 25, 25), C]]]);
r = back(s2, s0, s1);
assert.deepEqual([get(r, 'b').nodes[0].x, get(r, 'b').nodes[0].y], [20, 20]);

// One reshapes it, the other had moved it: the shape stays, moved back.
s2 = doc([['l', [A, box('b', 25, 5, 30, 10), C]]]);
r = back(s2, s0, s1);
assert.equal(get(r, 'b').nodes[0].x, 20); assert.equal(get(r, 'b').nodes[1].x, 50);
r = back(s2, s1, s2);
assert.equal(get(r, 'b').nodes[1].x, 35);

// Made by one, others made since; then again.
s1 = doc([['l', [A, B, C, D]]]);
s2 = doc([['l', [A, B, C, D, box('e', 80, 0)]]]);
r = back(s2, s0, s1);
assert.equal(ids(r), 'a b c e');
assert.equal(ids(again(r, s0, s1)), 'a b c d e');

// Deleted by one: comes back where it was, though the other deleted a neighbour.
s1 = doc([['l', [A, C]]]);
s2 = doc([['l', [C]]]);
assert.equal(ids(back(s2, s0, s1)), 'b c');
// Deleted by the other since: stays deleted, whatever was done to it before.
s1 = doc([['l', [A, box('b', 25, 5), C]]]);
s2 = doc([['l', [A, C]]]);
assert.equal(ids(back(s2, s0, s1)), 'a c');

// Order, and moving to another layer.
s1 = doc([['l', [C, A, B]]]);
s2 = doc([['l', [C, A, B, D]]]);
assert.equal(ids(back(s2, s0, s1)), 'a b c d');
s0 = doc([['l', [A, B]], ['m', [C]]]);
s1 = doc([['l', [A]], ['m', [C, B]]]);
s2 = doc([['l', [A]], ['m', [C, box('b', 20, 0, 10, 10, { fill: '#0000ff' }), D]]]);
r = back(s2, s0, s1);
assert.equal(ids(r), 'a b | c d'); assert.equal(get(r, 'b').fill, '#0000ff');

// A layer made by one with the other's work on it since stays; an empty one goes.
s0 = doc([['l', [A]]]);
s1 = doc([['l', [A]], ['m', [B]]]);
s2 = doc([['l', [A]], ['m', [B, C]]]);
assert.equal(ids(back(s2, s0, s1)), 'a | c');
assert.equal(ids(back(s1, s0, s1)), 'a');
// Layers' own settings.
s1 = doc([['l', [A], { visible: false }]]);
s2 = doc([['l', [A], { visible: false, name: 'Mine' }]]);
r = back(s2, s0, s1);
assert.equal(r.layers[0].visible, true); assert.equal(r.layers[0].name, 'Mine');

// Boards and what the document holds, key by key.
s0 = doc([['l', [A]]], { ext: { x: { on: false } } });
s1 = doc([['l', [A]]], { ext: { x: { on: true } }, artboards: [{ id: 'b1', name: 'A', x: 0, y: 0, width: 200, height: 100 }] });
s2 = doc([['l', [A]]], { ext: { x: { on: true }, y: 1 }, artboards: [{ id: 'b1', name: 'Mine', x: 0, y: 0, width: 200, height: 100 }, { id: 'b2', name: 'B', x: 300, y: 0, width: 50, height: 50 }] });
r = back(s2, s0, s1);
assert.deepEqual(r.ext, { x: { on: false }, y: 1 });
assert.deepEqual(r.artboards.map((b) => [b.name, b.width]), [['Mine', 100], ['B', 50]]);

// A group's members stay together, whatever came between.
const g = (id, x) => box(id, x, 0, 10, 10, { groups: ['g'] });
s0 = doc([['l', [g('a', 0), g('b', 20), C]]]);
s1 = doc([['l', [g('a', 0), C]]]);
s2 = doc([['l', [C, g('a', 0)]]]);
assert.match(ids(back(s2, s0, s1)), /a b/);

// Wording goes with its outlines, as one.
const T = (x, words, m = [1, 0, 0, 1, x, 0]) => box('t', x, 0, words.length, 10, { text: { content: words, m } });
s0 = doc([['l', [T(0, 'hello')]]]);
s1 = doc([['l', [T(0, 'hello there')]]]);
s2 = doc([['l', [T(30, 'hello there')]]]);
r = back(s2, s0, s1);
assert.equal(get(r, 't').text.content, 'hello'); assert.equal(get(r, 't').text.m[4], 30); assert.equal(get(r, 't').nodes[0].x, 30);
r = back(s2, s1, s2);
assert.equal(get(r, 't').text.content, 'hello there'); assert.equal(get(r, 't').text.m[4], 0);
console.log('ok');
