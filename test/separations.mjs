// Separations Preview's maths (app/extensions/separations/plates.js), checked
// against the app's own ink rules (app/js/ink.js).
import { proxyHex, plateHex, proxyRules, filterMarkup, allShown } from '../app/extensions/separations/plates.js';
import { hexToInk } from '../app/js/ink.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };
const near = (a, b) => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 1);

// The stand-in reads back as the same inks, and an RGB colour is its own stand-in.
for (const hex of ['#d4322c', '#2c6fd4', '#808080', '#000000', '#ffffff', '#e0a020'])
  check(near(proxyHex(hexToInk(hex)), hex), `an RGB colour stands for itself ${hex}`);
for (const ink of [[1, 0, 0, 0], [0, 1, 0.5, 0.2], [0.6, 0.4, 0.4, 1]]) {
  const back = hexToInk(proxyHex(ink));
  check(ink[3] === 1 || back.every((v, i) => Math.abs(v - ink[i]) < 0.02 || (i < 3 && ink[3] === 1)), `stand-in reads back as ${ink}`);
}
const all = { c: true, m: true, y: true, k: true };
check(allShown(all) && !allShown({ ...all, k: false }), 'all shown');
check(plateHex([1, 0, 0, 0], { ...all, c: false }) === '#ffffff', 'hiding cyan leaves a cyan colour white');
check(plateHex([0, 0, 0, 1], { ...all, k: false }) === '#ffffff', 'hiding black leaves black white');
check(plateHex([0.5, 0.5, 0, 0], { c: true, m: false, y: false, k: false }) === '#80ffff', 'cyan plate alone');
check(proxyRules({ '00aeef': [1, 0, 0, 0] }).includes('[fill="#00aeef" i]{fill:#00ffff}'), 'rules swap a colour with inks for its stand-in');
const f = filterMarkup('x', { ...all, m: false });
check(f.includes('color-interpolation-filters="sRGB"') && f.includes('mode="color-dodge"') && f.includes('1 0 0 0 0 0 0 0 0 1 0 0 1 0 0'), 'filter drops magenta');

if (failed) { console.error(`${failed} separations check(s) failed`); process.exit(1); }
console.log('separations: ok');
