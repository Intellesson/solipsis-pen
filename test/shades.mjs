// Shadows that are pictures (app/js/shades.js): which they are, and what leaves them out.
import assert from 'node:assert/strict';
import { shadePixels, liesBehind, isShade, withoutShades, withoutLoneShades } from '../app/js/shades.js';

const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => ({ x: a, y: b, ix: a, iy: b, ox: a, oy: b }));
const obj = (id, b, more = {}) => ({ id, visible: true, closed: true, nodes: box(...b), groups: ['g'], fill: '#ffffff', stroke: 'none', ...more });
const shadow = (id, b, more = {}) => obj(id, b, { image: { ref: `ref-${id}` }, blend: 'multiply', fill: 'none', ...more });

const s = shadow('s', [0, 0, 500, 600]), card = obj('c', [48, 48, 400, 500]);
const doc = { layers: [{ id: 'l', visible: true, objects: [s, card, shadow('s2', [440, 0, 500, 600], { groups: ['h'] }), obj('c2', [490, 48, 400, 500], { groups: ['h'] })] }] };
const [, , s2, card2] = doc.layers[0].objects;
assert.ok(isShade(doc, s) && isShade(doc, s2) && !isShade(doc, card));
assert.deepEqual(withoutShades([s, card]), [card]);
assert.deepEqual(withoutShades([s]), [s], 'alone it is a picture like any other');
assert.deepEqual(withoutLoneShades(doc, [card, s2]), [card], 'a marquee on a shadow alone leaves its card');
assert.deepEqual(withoutLoneShades(doc, [s, card, s2, card2]).length, 4, 'with its card it comes along');

// Not shadows: a picture in front, one inside the artwork, a loose one, one that doesn't multiply (its pixels unread).
const one = (...objects) => ({ layers: [{ id: 'l', visible: true, objects }] });
assert.ok(!isShade(one(card, s), s));
const inside = shadow('i', [100, 100, 50, 50]);
assert.ok(!isShade(one(inside, card), inside));
const loose = shadow('x', [0, 0, 500, 600], { groups: undefined });
assert.ok(!isShade(one(loose, card), loose));
const photo = shadow('p', [0, 0, 500, 600], { blend: undefined });
assert.ok(!isShade(one(photo, card), photo));
assert.ok(liesBehind(shadow('o', [60, 60, 400, 500]), [card]), 'an offset shadow');
assert.ok(!liesBehind(shadow('f', [400, 400, 400, 500]), [card]), 'a picture off to one side');

// Pixels: a soft black square, the same in two colours, a full picture.
const pixels = (fn) => { const a = new Uint8Array(48 * 48 * 4); for (let i = 0; i < 48 * 48; i++) a.set(fn(i % 48, Math.floor(i / 48)), i * 4); return a; };
const soft = (x, y) => Math.max(0, Math.min(1, (Math.min(x, y, 47 - x, 47 - y) - 2) / 8)) * 255;
assert.ok(shadePixels(pixels((x, y) => [0, 0, 0, soft(x, y)]), 48));
assert.ok(shadePixels(pixels((x, y) => [120, 40, 200, soft(x, y)]), 48), 'a coloured glow');
assert.ok(!shadePixels(pixels((x, y) => [x * 5, 0, 0, soft(x, y)]), 48));
assert.ok(!shadePixels(pixels(() => [0, 0, 0, 255]), 48));
assert.ok(!shadePixels(pixels(() => [0, 0, 0, 0]), 48));
console.log('shades: all good');
