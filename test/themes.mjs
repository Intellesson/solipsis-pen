// Themes made from a few colours: what is worked out can be read, the whole
// interface is recoloured and paper stays white. node test/themes.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { mapper, recolourRule, parseColour, declarations, toLab, fromLab } from '../app/extensions/themes/recolour.js';
import { cleanLook, fullColours, paletteOf, skinCss, stripeOf, contrast, isLight, START, MORE } from '../app/extensions/themes/skin.js';
import { PATTERNS, numbers } from '../app/extensions/themes/patterns.js';
import { field, tint } from '../app/extensions/themes/sky.js';

const ext = new URL('../app/extensions/', import.meta.url);
const css = [new URL('../app/styles.css', import.meta.url), ...readdirSync(ext).flatMap((d) => (/-theme$|\./.test(d) ? [] : readdirSync(new URL(`${d}/`, ext)).filter((f) => f.endsWith('.css')).map((f) => new URL(`${d}/${f}`, ext))))]
  .map((u) => readFileSync(u, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
assert.ok(rules.length > 900);

// Colours there and back.
assert.deepEqual(parseColour('#abc'), [170, 187, 204, 1]);
assert.deepEqual(parseColour('rgba(1, 2, 3, 0.5)'), [1, 2, 3, 0.5]);
for (const c of [[0, 0, 0], [255, 255, 255], [47, 140, 255], [200, 30, 90]]) assert.deepEqual(fromLab(toLab(c)), c);
assert.deepEqual(declarations('a: url(data:x;y); b: "p;q"; c: 1'), [['a', 'url(data:x;y)'], ['b', '"p;q"'], ['c', '1']]);

// Nothing but what is known gets in.
const odd = cleanLook({ colors: { background: 'red;}', text: '#FFF000', evil: '#000000', panels: 'url(x)' }, stripe: ['#111111', '}'], glow: ['x'], pattern: 'constructor', corners: 99, shadows: 'a' });
assert.deepEqual(odd, { colors: { ...START, text: '#fff000' }, corners: 3, shadows: 1 });
assert.equal(cleanLook({ glow: false }).glow, false);

// The shipped ones, and a few anybody might make, unreadable text included.
const shipped = readdirSync(ext).filter((d) => d.endsWith('-theme') && existsSync(new URL(`${d}/index.js`, ext))).map((d) => readFileSync(new URL(`${d}/index.js`, ext), 'utf8')).map((t) => t.match(/addTheme\(api, (\{[\s\S]*?\n {2}\})\);/)?.[1]).map((t) => t?.replace(/^ {4}(css|apply): .*$/gm, '')).filter((t) => t && /colors:/.test(t)).map((t) => new Function(`return ${t}`)());
assert.deepEqual(shipped.map((t) => t.id).sort(), ['cosmos', 'disco-elysium', 'summer']);
const looks = [...shipped, { name: 'plain', colors: {} }, { name: 'white', colors: { background: '#ffffff', text: '#222222', accent: '#0050d0', canvas: '#dddddd' } }, { name: 'black', colors: { background: '#000000', text: '#ffffff', accent: '#ffff00', canvas: '#101010' } }, { name: 'faint', colors: { background: '#808080', text: '#8a8a8a', accent: '#909090', canvas: '#777777' } }];
for (const t of looks) {
  const look = cleanLook(t), full = fullColours(look), map = mapper(paletteOf(look));
  if (shipped.includes(t)) for (const k of Object.keys(t).filter((x) => !['id', 'name'].includes(x))) assert.deepEqual(look[k], t[k], `${t.name}: ${k} is kept as written`);
  for (const k of [...Object.keys(START), ...MORE]) assert.match(full[k], /^#[0-9a-f]{6}$/, `${t.name} has ${k}`);
  const least = t.name === 'faint' ? 3 : 4.5;
  for (const [a, b] of [['text', 'background'], ['text', 'panels'], ['text', 'fields'], ['text', 'buttons'], ['text', 'selected']]) if (t.name !== 'faint') assert.ok(contrast(full[a], full[b]) >= least, `${t.name}: ${a} on ${b} ${contrast(full[a], full[b]).toFixed(1)}`);
  assert.ok(contrast(full.text, full.background) >= least);
  assert.ok(stripeOf(look).length >= 2);
  assert.ok(isLight(look.colors) === /color-scheme: light/.test(skinCss(look)));
  // Lettering that could be read on the app's own grey still can be.
  for (const [sel, body] of rules) {
    const d = Object.fromEntries(declarations(body));
    const was = /^#[0-9a-f]{3,6}$/i.test(d.color || '') && d.color;
    if (!was || d.background || d['background-color'] || contrast(was, '#323232') < 5 || t.name === 'faint') continue;
    const said = recolourRule(sel, body, map).match(/[ {]color: (#[0-9a-f]{6})/)?.[1];
    if (said && said !== was) assert.ok(contrast(said, full.panels) >= 2.8, `${t.name}: ${sel} ${was} -> ${said} on ${full.panels}`);
  }
}

// What is not interface keeps its colours.
const light = mapper(paletteOf(cleanLook(shipped.find((t) => t.id === 'summer'))));
for (const s of ['.artboard', 'dialog.print-dialog .pv-paper', '.ov-handle', '.sw', '.spell-squiggle', '.tool.active']) assert.equal(recolourRule(s, 'fill: #fff', light), `${s} { fill: #fff }\n`, s);
assert.equal(recolourRule('.gs-item', 'background: #fff', light), '.gs-item { background: #ffffff }\n', 'white behind something is paper');
assert.notEqual(recolourRule('.ov-name', 'fill: #fff', light), '.ov-name { fill: #fff }\n');
assert.equal(recolourRule('.x', 'width: 3px; display: none', light), '');
assert.match(recolourRule('.a, .dock-home', 'color: #fff', light), /^\.a \{ color: #(?!fff)[0-9a-f]{6} \}\n.dock-home \{ color: #fff \}\n$/, 'a rule for both is said twice');
assert.match(recolourRule('.x', 'border-radius: 4px 50%', mapper({ ...paletteOf(cleanLook({})), corners: 0 })), /border-radius: 0px 50%/);

// Only a pattern that can move does.
assert.equal(cleanLook({ pattern: 'stars', motion: true }).motion, true);
assert.equal(cleanLook({ pattern: 'dots', motion: true }).motion, undefined);
assert.ok(!/animation/.test(skinCss(cleanLook({ pattern: 'stars' }), { url: 'x', tile: true })));
assert.match(skinCss(cleanLook({ pattern: 'stars', motion: true }), { url: 'x', tile: true, size: 512, moves: 'twinkle', moving: ['y', 'z'] }), /prefers-reduced-motion/);

// Clouds: as much of the sky as asked, the same for the same numbers, and no
// seam: the last row and column go on into the first as smoothly as any other.
{
  const size = 96, make = (seed) => field(size, numbers(seed), { cells: [3, 5], cover: 0.3 }), f = make(1);
  assert.deepEqual(f, make(1));
  assert.notDeepEqual(f, make(2));
  assert.ok(Math.abs(f.filter((v) => v > 0).length / f.length - 0.3) < 0.02);
  const jump = (a, b) => { let s = 0; for (let i = 0; i < size; i++) s += Math.abs(f[a(i)] - f[b(i)]); return s / size; };
  let row = 0, col = 0;
  for (let i = 0; i < size - 1; i++) { row = Math.max(row, jump((x) => i * size + x, (x) => (i + 1) * size + x)); col = Math.max(col, jump((y) => y * size + i, (y) => y * size + i + 1)); }
  assert.ok(jump((x) => (size - 1) * size + x, (x) => x) <= row * 1.2 && jump((y) => y * size + size - 1, (y) => y * size) <= col * 1.2, 'no seam');
  const px = tint(f, size, { lit: [255, 255, 255], shade: [150, 180, 200] });
  assert.ok(f.every((v, i) => (v === 0) === (px[i * 4 + 3] === 0) || px[i * 4 + 3] === 0));
}

// Patterns come out the same every time.
const a = numbers(7), b = numbers(7);
for (let i = 0; i < 50; i++) { const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1); }
assert.ok(Object.values(PATTERNS).every((p) => p.name && typeof p.draw === 'function'));
console.log('themes: ok');
