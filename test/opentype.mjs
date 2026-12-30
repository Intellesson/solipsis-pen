// OpenType features applied through GSUB (app/js/ot-features.js), measured on
// fonts Windows ships. A font that isn't there is skipped.
import { readFileSync, existsSync } from 'node:fs';
import { parse } from '../app/vendor/opentype.min.mjs';
import { cleanFeatures, featuresOf, substitute } from '../app/js/ot-features.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };

check(cleanFeatures('onum liga bogus liga') === 'liga onum', 'cleaning keeps known tags once, in order');
check(cleanFeatures(5) === undefined, 'cleaning refuses what is not a string');

const fonts = 'C:/Windows/Fonts/';
const run = (font, text, tags) => substitute(font, [...text].map((c) => font.charToGlyphIndex(c)), tags);
let tried = 0;
for (const file of ['calibri.ttf', 'segoeui.ttf', 'constan.ttf']) {
  if (!existsSync(fonts + file)) continue;
  const b = readFileSync(fonts + file);
  const font = parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const have = featuresOf(font);
  if (have.includes('liga')) {
    tried++;
    const plain = run(font, 'fit', ''), liga = run(font, 'fit', 'liga');
    check(plain.length === 3, `${file}: three glyphs without features`);
    check(liga.length === 2 && liga[0].n === 2 && liga[0].g !== plain[0].g && liga[1].from === 2, `${file}: "fi" becomes one glyph with liga`);
  }
  if (have.includes('onum') && have.includes('lnum')) {
    const a = run(font, '1234', 'lnum'), b2 = run(font, '1234', 'onum');
    check(a.some((x, i) => x.g !== b2[i].g), `${file}: oldstyle and lining figures differ`);
  }
  if (have.includes('sups')) check(run(font, '2', 'sups')[0].g !== run(font, '2', '')[0].g, `${file}: sups changes a figure`);
}
console.log(`opentype: ${tried ? `${tried} fonts measured` : 'no fonts to measure'}${failed ? `, ${failed} failed` : ', ok'}`);
process.exit(failed ? 1 : 0);
