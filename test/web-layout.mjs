// Web Layout's pure parts: which paths are boxes, refitting a page to another
// width, and the CSS written for several sizes.
import assert from 'node:assert/strict';
import { boxShape, resizeBox } from '../app/extensions/web-layout/shape.js';
import { nest, refit, pinOf, typeSize } from '../app/extensions/web-layout/fit.js';
import { stylesheet, listing } from '../app/extensions/web-layout/css.js';

const n = (x, y, ix = x, iy = y, ox = x, oy = y) => ({ x, y, ix, iy, ox, oy }), K = 0.5523;
const rect = (x, y, w, h) => ({ closed: true, nodes: [n(x, y), n(x + w, y), n(x + w, y + h), n(x, y + h)] });
const round = (x, y, w, h, r) => { const c = r * (1 - K), X = x + w, Y = y + h; return { closed: true, nodes: [
  n(x + r, y, x + c, y), n(X - r, y, X - r, y, X - c, y), n(X, y + r, X, y + c), n(X, Y - r, X, Y - r, X, Y - c),
  n(X - r, Y, X - c, Y), n(x + r, Y, x + r, Y, x + c, Y), n(x, Y - r, x, Y - c), n(x, y + r, x, y + r, x, y + c)] }; };

// ---------- shapes ----------
assert.deepEqual(boxShape(rect(10, 20, 300, 40)), { x: 10, y: 20, w: 300, h: 40, r: [0, 0, 0, 0] });
const rb = boxShape(round(0, 0, 200, 80, 16));
assert.ok(rb && rb.r.every((r) => Math.abs(r - 16) < 0.05), 'rounded corners are read');
const pill = boxShape(round(0, 0, 200, 40, 20));
assert.ok(pill && pill.r.every((r) => Math.abs(r - 20) < 0.05), 'a pill is a box');
const oval = { closed: true, nodes: [n(50, 0, 50 - 50 * K, 0, 50 + 50 * K, 0), n(100, 30, 100, 30 - 30 * K, 100, 30 + 30 * K), n(50, 60, 50 + 50 * K, 60, 50 - 50 * K, 60), n(0, 30, 0, 30 + 30 * K, 0, 30 - 30 * K)] };
assert.equal(boxShape(oval).r, 'ellipse');
assert.equal(boxShape({ closed: true, nodes: [n(0, 0), n(100, 0), n(50, 80)] }), null, 'a triangle is no box');
assert.equal(boxShape({ closed: true, nodes: [n(0, 0), n(100, 0), n(80, 50), n(-20, 50)] }), null, 'nor a slanted one');
assert.ok(boxShape({ closed: false, nodes: [n(0, 5), n(90, 5)] }).line);
assert.equal(boxShape({ closed: false, nodes: [n(0, 5), n(90, 25)] }), null);
const wide = boxShape({ closed: true, nodes: resizeBox(round(0, 0, 200, 80, 16).nodes, rb, { x: 5, y: 5, w: 400, h: 300 }) });
assert.ok(wide.w === 400 && wide.h === 300 && wide.r.every((r) => Math.abs(r - 16) < 0.05), 'corners keep their radius');

// ---------- refitting ----------
const box = (id, x, y, w, h, o) => ({ id, kind: 'box', x, y, w, h, ...o });
const text = (id, x, y, w, h, size, o) => ({ id, kind: 'text', x, y, w, h, size, ...o });
const pic = (id, x, y, w, h) => ({ id, kind: 'picture', x, y, w, h });
// Type as a brick of letters: it takes more lines when narrower.
const measure = (el, w, size) => { const k = size / el.size, long = el.w * k; if (long <= w) return { w: long, h: el.h * k }; return { w, h: el.h * k * Math.ceil((long * k) / w) }; };
const page = () => [
  box('head', 0, 0, 1440, 80), text('logo', 60, 28, 120, 24, 20), text('m1', 1100, 30, 60, 20, 16), text('m2', 1190, 30, 60, 20, 16), text('m3', 1280, 30, 100, 20, 16),
  text('title', 220, 160, 1000, 70, 64), text('intro', 420, 260, 600, 60, 18),
  box('c1', 120, 400, 380, 260), text('t1', 144, 424, 300, 30, 24), box('c2', 530, 400, 380, 260), text('t2', 554, 424, 300, 30, 24), box('c3', 940, 400, 380, 260), text('t3', 964, 424, 300, 30, 24),
  text('side', 120, 740, 500, 120, 18), pic('photo', 720, 720, 600, 400),
];
const all = (els) => els.flatMap((e) => [e, ...all(e.children || [])]);
for (const to of [320, 390, 768, 1280, 1920]) {
  const roots = nest(page()), low = refit(roots, 1440, to, measure), by = Object.fromEntries(all(roots).map((e) => [e.id, e]));
  assert.ok(by.logo.parent === by.head && by.t2.parent === by.c2, 'things are inside what holds them');
  for (const e of Object.values(by)) {
    assert.ok(e.to && Object.values(e.to).every(Number.isFinite), `${e.id} at ${to}`);
    assert.ok(e.to.x >= -0.01 && e.to.x + e.to.w <= to + 0.01, `${e.id} is on the page at ${to}: ${e.to.x} + ${e.to.w}`);
    if (e.parent) assert.ok(e.to.y >= e.parent.to.y - 0.01 && e.to.y + e.to.h <= e.parent.to.y + e.parent.to.h + 0.5, `${e.id} stays in ${e.parent.id} at ${to}`);
    assert.ok(e.to.y + e.to.h <= low + 0.5, 'the bottom is under everything');
  }
  const list = all(roots);
  for (const a of list) for (const b of list) if (a.id < b.id && a.parent === b.parent) assert.ok(a.to.x + a.to.w <= b.to.x + 0.5 || b.to.x + b.to.w <= a.to.x + 0.5 || a.to.y + a.to.h <= b.to.y + 0.5 || b.to.y + b.to.h <= a.to.y + 0.5, `${a.id} and ${b.id} don't meet at ${to}`);
  assert.equal(Math.round(by.head.to.w), to, 'the header goes right across');
  assert.ok(Math.abs(by.photo.to.h / by.photo.to.w - 2 / 3) < 0.001, 'pictures keep their shape');
  if (to < 400) assert.ok(by.c2.to.y > by.c1.to.y + by.c1.to.h - 1 && by.photo.to.y > by.side.to.y, 'cards and columns go one under another');
  if (to === 1920) assert.ok(Math.abs(by.c1.to.y - by.c3.to.y) < 0.01 && by.c1.to.w === 380, 'content held to the middle keeps its width on a wider page');
}
{ const roots = nest(page()); refit(roots, 1440, 1440, measure); for (const e of all(roots)) assert.ok(Math.abs(e.to.x - e.x) < 0.6 && Math.abs(e.to.y - e.y) < 0.6, `${e.id} stays put at its own width`); }
// A heading, words and a button beside a photo: a column of it, wherever it goes.
for (const to of [390, 768]) {
  const roots = nest([text('h', 120, 120, 620, 130, 56), text('p', 120, 300, 560, 60, 20), box('b', 120, 430, 200, 56), pic('i', 800, 120, 520, 346)]);
  refit(roots, 1440, to, measure);
  const [h, p, b, i] = roots.map((e) => e.to);
  assert.ok(p.y - h.y - h.h > 20 && b.y > p.y + p.h && b.w === 200, 'the column keeps its order and its spaces');
  assert.ok(to > 700 ? i.x > h.x + h.w : i.y > b.y + b.h, 'the photo stays beside it while there is room');
}
// A row of different things that still fits stays a row, its things as wide.
{
  const roots = nest([pic('a', 200, 980, 300, 120), pic('b', 600, 980, 120, 120), pic('c', 1000, 980, 220, 60)]);
  refit(roots, 1440, 1200, measure);
  const [a, b, c] = roots.map((e) => e.to);
  assert.ok(a.y === b.y && a.w === 300 && b.w === 120 && b.x > a.x + 300 && c.x > b.x + 120 && c.x + c.w <= 1200, 'only the spaces shrink');
}
// A photo sticking out of its section stays with it.
for (const y of [150, 250, 330]) {
  const roots = nest([box('hero', 0, 80, 1440, 480), text('h', 120, 170, 620, 130, 56), text('p', 120, 330, 560, 60, 20), pic('i', 800, y, 520, 347), box('foot', 0, 900, 1440, 100)], true);
  refit(roots, 1440, 390, measure);
  const [hero, foot] = roots, [h, p, i] = hero.children.map((e) => e.to);
  assert.ok(p.y >= h.y + h.h, `words don't meet with the photo at ${y}`);
  assert.ok(hero.children.length === 3 && i.w > 300 && i.y >= p.y + p.h && h.y < p.y && foot.to.y > hero.to.y + hero.to.h - 1, `the photo at ${y} goes under the words`);
}
{ const roots = nest([box('b', 600, 900, 300, 40)]); refit(roots, 1440, 390, measure); assert.ok(roots[0].to.w === 300 && roots[0].to.x >= 40, 'a wide margin gives way before the thing does'); }
// A photo across a row of cards goes along with the one it lies on most; the
// cards stay as they would without it, over them or under.
for (const [x, y, under] of [[550, 491, true], [550, 491, false], [300, 700, true], [900, 560, false]]) {
  const cards = () => [0, 1, 2].map((i) => box('c' + i, 120 + i * 410, 640, 380, 240)), photo = Object.assign(box('photo', x, y, 520, 347), { kind: 'picture', float: under });
  const plain = nest(cards(), true), all = cards(), roots = nest(under ? [photo, ...all] : [...all, photo], true);
  refit(plain, 1440, 390, measure); refit(roots, 1440, 390, measure);
  assert.deepEqual(all.map((c) => c.to), plain.map((c) => c.to), 'cards are laid out without it');
  assert.ok(photo.to.w <= 390 && photo.to.w > 250 && photo.to.x >= 0 && photo.to.x + photo.to.w <= 390 && photo.to.y < plain[2].to.y + 240, `it goes with them ${JSON.stringify(photo.to)}`);
}
// What stays while the page scrolls keeps its place on the screen.
{
  const roots = nest([box('bar', 0, 820, 1440, 80, { fixed: true }), text('say', 600, 850, 240, 20, 16), box('up', 0, 0, 1440, 60, { fixed: true }), text('t', 100, 300, 600, 60, 18), text('u', 100, 950, 600, 60, 18)]);
  refit(roots, 1440, 390, measure, [900, 844]);
  const [bar, up] = roots.map((e) => e.to);
  assert.ok(bar.y + bar.h === 844 && bar.w === 390 && up.y === 0, 'it keeps to the bottom or the top');
  assert.ok(roots[0].children[0].to.y > bar.y, 'with what is in it');
}
assert.equal(refit([], 100, 50, measure), 0);
assert.equal(pinOf({ x: 0, w: 100 }, { x: 0, w: 100 }), 'stretch');
assert.equal(pinOf({ x: 45, w: 10 }, { x: 0, w: 100 }), 'center');
assert.equal(pinOf({ x: 85, w: 10 }, { x: 0, w: 100 }), 'right');
assert.equal(typeSize(16, 0.3), 16);
assert.ok(typeSize(64, 0.27) < 64 && typeSize(64, 0.27) > 30);

// ---------- the stylesheet ----------
const head = { name: 'top', as: 'header', parent: null, pin: 'stretch', fixed: true, at: [{ x: 0, y: 0, w: 390, h: 60, edge: 0, order: 1, css: { background: '#112233' } }, { x: 0, y: 0, w: 1440, h: 80, edge: 0, order: 1, css: { background: '#112233' } }] };
const card = { name: 'card', as: 'box', parent: null, pin: 'center', at: [null, { x: 620, y: 200, w: 200, h: 100, edge: 2, order: 2, css: { border: '2px solid #000000', 'border-radius': '8px' } }] };
const words = { name: 'say', as: 'paragraph', words: 'Hello', parent: card, pin: 'left', at: [null, { x: 642, y: 222, w: 90, h: 20, edge: 0, order: 3, css: { color: '#ff0000' } }] };
const site = { name: 'Site', background: [null, '#fafafa'], things: [head, card, words], sizes: [{ name: 'Phone', width: 390, screen: 844, height: 900, picture: 'p.png' }, { name: 'Desktop', width: 1440, screen: 900, height: 1200, picture: 'd.png' }] };
const css = stylesheet(site), [small, big] = css.split('\n@media');
assert.match(small, /\.top \{\n  position: fixed;\n  left: 0;\n  width: 100%;\n  top: 0;\n  height: 60px;/);
assert.match(small, /\.card \{\n  display: none;/);
assert.match(big, /^ \(min-width: 1440px\)/);
assert.match(big, /\.top \{\n    height: 80px;\n  \}/, 'only what changes is said again');
assert.match(big, /display: block;/, 'what was hidden shows');
assert.match(big, /left: calc\(50% - 100px\)/);
assert.match(big, /\.say \{[^}]*left: 20px;[^}]*top: 20px;/, 'inside a border, from inside it');
assert.match(big, /background: #fafafa/);
const list = listing(site, { fonts: ['Arial: 400'], colours: ['#112233'] });
assert.match(list, /- `\.card`: box; stays in the middle\n  - Phone: not shown; Desktop: 620, 200, 200 × 100\n  - `\.say`/);
assert.ok(!/undefined|NaN/.test(css + list));
// Simultaneous View: what an edit at one size is at another.
{
  const { narrower, wider } = await import('../app/extensions/web-layout/carry.js');
  const at = (x, y, w, h, more = {}) => ({ x, y, w, h, kind: 'box', home: null, ...more }), M = (o) => new Map(Object.entries(o));
  // Narrower: only the difference, so what was moved by hand there stays moved.
  assert.deepEqual([...narrower(M({ a: at(10, 10, 100, 50), b: at(10, 80, 100, 50) }), M({ a: at(10, 10, 100, 70), b: at(10, 100, 100, 50) }), M({ a: at(10, 10, 100, 50), b: at(25, 90, 100, 50) }))].map(([k, v]) => [k, v.x, v.y, v.w, v.h]), [['a', 10, 10, 100, 70], ['b', 25, 110, 100, 50]]);
  // Type of a size there keeps its proportion.
  assert.equal(narrower(M({ t: at(0, 0, 100, 40, { kind: 'text', size: 40 }) }), M({ t: at(0, 0, 150, 60, { kind: 'text', size: 60 }) }), M({ t: at(0, 0, 60, 24, { kind: 'text', size: 24 }) })).get('t').size, 36);
  // Wider: cards in a column that changed places change places in the row.
  const col = (order) => M(Object.fromEntries(order.map((k, i) => [k, at(20, 100 + i * 220, 350, 200)]))), row = M({ a: at(120, 600, 380, 240), b: at(530, 600, 380, 240), c: at(940, 600, 380, 240) });
  const swapped = wider(col(['a', 'b', 'c']), col(['b', 'a', 'c']), row, 1440);
  assert.deepEqual([swapped.get('a').x, swapped.get('b').x, swapped.has('c'), swapped.get('a').y], [530, 120, false, 600]);
  // A move within a card moves it as far there, and nothing else.
  const card = (y) => M({ card: at(20, 100, 350, 200), t: at(40, y, 200, 30, { home: 'card' }) }), there = M({ card: at(120, 600, 380, 240), t: at(140, 620, 200, 30, { home: 'card' }) });
  assert.deepEqual([...wider(card(120), card(132), there, 1440)].map(([k, v]) => [k, v.x, v.y]), [['t', 140, 632]]);
  // Nothing done, nothing carried; other wording alone moves nothing.
  assert.equal(wider(card(120), card(120), there, 1440).size, 0);
  assert.equal(narrower(card(120), card(150), there, new Set(['t'])).get('t')?.x ?? 140, 140);
}

console.log('web-layout: all good');
