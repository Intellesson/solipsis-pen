// The Speed Diagnostic's judgement (app/extensions/speed-diagnostic) and the
// Burn Ward's settings. node test/speed.mjs
import assert from 'node:assert/strict';
import { middle, isSlow, placeOf, byPlace, inCode, causes } from '../app/extensions/speed-diagnostic/diagnose.js';
import { cleanSettings } from '../app/extensions/burn-ward/minutes.js';

const times = (n, v) => Array(n).fill(v);
assert.equal(middle([5, 1, 9]), 5);
assert.equal(isSlow(times(40, 17), times(40, 15)), false);
assert.equal(isSlow(times(40, 28), times(40, 30)), false, 'a little slow is not slow');
assert.equal(isSlow(times(40, 33), []), true, 'half speed is');
assert.equal(isSlow(times(40, 80), times(40, 30)), true);
assert.equal(isSlow(times(40, 17), times(40, 200)), true, 'frames on time but moves waiting');
assert.equal(isSlow(times(5, 80), []), false, 'too little to go by');
assert.equal(isSlow(times(5, 400), []), true, 'few frames, but a long time of them');
assert.equal(isSlow([...times(30, 17), 900, 900], times(30, 10)), false, 'a hiccup is not a slow mouse');

// Whose code it was: an extension answers for what it calls.
const f = (url, name = 'x') => ({ url: `app://any${url}`, name });
assert.equal(placeOf([f('/js/geometry.js'), f('/ext/some-mod/index.js', 'spin'), f('/js/editor.js')]).id, 'some-mod');
assert.deepEqual(placeOf([f('/js/geometry.js'), f('/js/tools/direct.js', 'hover'), f('/js/app.js')]), { kind: 'tool', id: 'direct.js', where: 'direct.js hover' });
assert.equal(placeOf([f('/js/editor.js', 'deliver')]).id, 'editor.js');
assert.equal(placeOf([{ url: '', name: 'gc' }]), null);
const trace = {
  resources: ['app://any/ext/slow-mod/index.js', 'app://any/js/render.js'], frames: [{ name: 'spin', resourceId: 0 }, { name: 'draw', resourceId: 1 }],
  stacks: [{ frameId: 0 }, { frameId: 1 }], samples: [{ stackId: 0 }, { stackId: 0 }, { stackId: 0 }, { stackId: 1 }, {}],
};
assert.deepEqual(byPlace(trace).map((p) => [p.id, p.share]), [['slow-mod', 0.6], ['render.js', 0.2]]);
assert.deepEqual(byPlace(null), []);
assert.equal(inCode(trace), 0.8);
assert.equal(inCode(null), 0);

// What it comes to.
const GB = 1024 ** 3;
const m = (o) => ({ total: 2000, code: 0, draw: 0, places: [], objects: 21133, selected: 0, effects: 0, pictures: 0, heap: GB, limit: 4 * GB, free: 8 * GB, others: 0.1, gpu: 0, busy: [], ...o });
const first = (o) => causes(m(o))[0]?.id;
const c = causes(m({ code: 1600, draw: 200, places: byPlace(trace) }))[0];
assert.equal(c.id, 'extension'); assert.equal(c.of, 'slow-mod'); assert.ok(Math.abs(c.share - 0.6) < 1e-9);
assert.equal(first({ draw: 1500 }), 'drawing');
assert.equal(first({ draw: 900, code: 700, selected: 21133, places: [{ kind: 'app', id: 'render.js', where: '', share: 0.4 }] }), 'selection');
assert.equal(first({ others: 0.9 }), 'others');
assert.equal(first({}), 'drawing', 'the page idle and the picture late: drawing');
assert.equal(first({ total: 2000, code: 1900 }), 'code');
assert.equal(first({ draw: 1500, heap: 3.7 * GB }), 'heap', 'nearly out of memory comes first');
assert.equal(first({ code: 1500, places: [{ kind: 'extension', id: 'burn-ward', where: 'index.js active', share: 0.7 }], heap: 2.6 * GB }), 'heap', 'a full page is not blamed on what hears the mouse first');
assert.equal(first({ draw: 1500, free: 0.2 * GB }), 'memory');
assert.ok(causes(m({ draw: 1500, busy: [{ id: 'agent', name: 'Agent' }] })).length === 2);

// The Burn Ward is on after 3 minutes unless told otherwise.
assert.deepEqual(cleanSettings(null), { on: true, minutes: 3 });
assert.deepEqual(cleanSettings({ on: false, minutes: 10 }), { on: false, minutes: 10 });
assert.deepEqual(cleanSettings({ minutes: 'x' }), { on: true, minutes: 3 });
assert.equal(cleanSettings({ minutes: -4 }).minutes, 3);
assert.equal(cleanSettings({ minutes: 0.01 }).minutes, 0.5);
assert.equal(cleanSettings({ minutes: 9999 }).minutes, 240);
console.log('speed: all good');
