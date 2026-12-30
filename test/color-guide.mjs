// The Color Guide's colours (app/extensions/color-guide/guide.js).
import { toHsb, fromHsb, harmony, variations, RULES } from '../app/extensions/color-guide/guide.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };

for (const hex of ['#d4322c', '#00ff00', '#123456', '#ffffff', '#000000', '#808080'])
  check(fromHsb(toHsb(hex)) === hex, `HSB round trip ${hex}`);
check(harmony('#FF0000', 'Complementary').join() === '#ff0000,#00ffff', 'complement of red is cyan');
check(harmony('#ff0000', 'Triad').join() === '#ff0000,#00ff00,#0000ff', 'triad of red');
for (const [name] of RULES) {
  const c = harmony('#d4322c', name);
  check(c[0] === '#d4322c' && c.length >= 2 && c.every((h) => /^#[0-9a-f]{6}$/.test(h)), `${name} starts with the base and gives colours`);
}
const row = variations('#d4322c', 'shades', 4, 1);
check(row.length === 9 && row[4] === '#d4322c' && row[0] === '#000000' && row[8] === '#ffffff', 'shades run from black through the colour to white');
const warm = variations('#3366cc', 'warm', 3, 0.6);
const arc = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
check(arc(toHsb(warm[6])[0], 30) < arc(toHsb(warm[3])[0], 30) && arc(toHsb(warm[0])[0], 210) < arc(toHsb(warm[3])[0], 210), 'warm turns towards orange, cool towards blue');
const vivid = variations('#996666', 'vivid', 2, 1);
check(toHsb(vivid[0])[1] < 0.01 && toHsb(vivid[4])[1] > 0.99, 'muted reaches grey, vivid full saturation');
check(variations('#996666', 'vivid', 99, 1).length === 41, 'steps are capped at 20');

if (failed) { console.error(`${failed} color guide check(s) failed`); process.exit(1); }
console.log('color guide: ok');
