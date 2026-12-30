// Emergency Downsize: what counts as oversized (app/extensions/emergency-downsize/picture-size.js).
import assert from 'node:assert/strict';
import { pixelsOf, targetOf, isDense } from '../app/extensions/emergency-downsize/picture-size.js';

const url = (kind, bytes) => `data:image/${kind};base64,${Buffer.from(bytes).toString('base64')}`;
const be = (n, k) => Array.from({ length: k }, (_, i) => (n >> (8 * (k - 1 - i))) & 255);
const pad = new Array(40).fill(0);

// Sizes from each kind's first bytes.
assert.deepEqual(pixelsOf(url('png', [0x89, 80, 78, 71, 13, 10, 26, 10, ...be(13, 4), 73, 72, 68, 82, ...be(5760, 4), ...be(70000, 4), ...pad])), [5760, 70000]);
assert.deepEqual(pixelsOf(url('gif', [71, 73, 70, 56, 57, 97, 0x2c, 1, 10, 0, ...pad])), [300, 10]);
assert.deepEqual(pixelsOf(url('jpeg', [0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc2, 0, 17, 8, ...be(1845, 2), ...be(2694, 2), 3, ...pad])), [2694, 1845]);
const riff = (form, rest) => [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from(form), 0, 0, 0, 0, ...rest, ...pad];
assert.deepEqual(pixelsOf(url('webp', riff('VP8X', [0, 0, 0, 0, 0xff, 0x0e, 0, 0x99, 0x15, 0]))), [3840, 5530]);
const v = (639) | (479 << 14);
assert.deepEqual(pixelsOf(url('webp', riff('VP8L', [0x2f, v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255]))), [640, 480]);
assert.equal(pixelsOf('data:text/plain;base64,AAAA'), null);

// Only pictures well over the ppi are made smaller, and keep their shape.
assert.deepEqual(targetOf([3000, 1500], { w: 720, h: 360 }, 150), [1500, 750]);
assert.equal(targetOf([2000, 1000], { w: 720, h: 360 }, 150), null, '200 ppi is not worth it');
assert.equal(targetOf([100, 100], { w: 720, h: 720 }, 72), null, 'never larger');
assert.equal(targetOf([100, 100], { w: 0, h: 0 }, 72), null);

// Dense plain paths only.
const nodes = new Array(501).fill({});
assert.equal(isDense({ nodes }), true);
for (const k of ['text', 'image', 'mesh', 'widths', 'guide', 'ext']) assert.equal(isDense({ nodes, [k]: {} }), false);
assert.equal(isDense({ nodes: nodes.slice(1) }), false);
console.log('downsize: sizes read, targets and dense paths right');
