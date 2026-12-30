// Tab stops (app/js/tab-stops.js).
import { cleanTabs, stopAfter, tabWidth } from '../app/js/tab-stops.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };

check(cleanTabs('x') === null && cleanTabs([]) === null, 'no stops is null');
const t = cleanTabs([{ x: 100, kind: 'right', leader: '.' }, { x: 20, kind: 'bogus' }, { x: -5 }, { x: 'a' }, { x: 60, kind: 'decimal', on: ',x' }, { x: 20, kind: 'center' }]);
check(JSON.stringify(t) === JSON.stringify([{ x: 20, kind: 'left' }, { x: 60, kind: 'decimal', on: ',' }, { x: 100, kind: 'right', leader: '.' }]), 'cleaning sorts, drops bad and repeated stops, keeps one align-on character');
check(cleanTabs([{ x: 10, kind: 'decimal' }])[0].on === '.', 'decimal lines up on a full stop by default');
check(stopAfter(null, 0).x === 36 && stopAfter(null, 36).x === 72 && stopAfter(null, 50).x === 72, 'default stops every half inch');
check(stopAfter(t, 20).x === 60 && stopAfter(t, 100).x === 108 && stopAfter(t, 120).x === 144, 'set stops, then default ones past the last');
const seg = (width, before = null) => () => ({ width, before });
check(tabWidth(t, 5, seg(10)).width === 15, 'left stop');
check(tabWidth([{ x: 50, kind: 'center' }], 10, seg(20)).width === 30, 'centre stop');
check(tabWidth([{ x: 50, kind: 'right' }], 10, seg(20)).width === 20, 'right stop');
check(tabWidth([{ x: 50, kind: 'decimal', on: '.' }], 10, seg(20, 12)).width === 28, 'decimal stop lines up its point');
check(tabWidth([{ x: 50, kind: 'decimal', on: '.' }], 10, seg(20, null)).width === 20, 'decimal stop with no point acts as right');
check(tabWidth([{ x: 50, kind: 'right' }], 10, seg(80)).width === 0, 'text wider than the room just carries on');

if (failed) { console.error(`${failed} tab check(s) failed`); process.exit(1); }
console.log('tabs: ok');
