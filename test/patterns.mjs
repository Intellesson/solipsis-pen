// Pattern swatches' and Recolor Artwork's pure parts
// (app/extensions/patterns/pattern-core.js, app/extensions/recolor/recolor-core.js):
// tiling on each lattice, cleaning, the fallback colour, and colour maths.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const ext = (p) => import(pathToFileURL(join(here, '..', 'app', 'extensions', ...p.split('/'))).href);
const P = await ext('patterns/pattern-core.js');
const R = await ext('recolor/recolor-core.js');

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const key = (offs) => offs.map(([x, y]) => `${x},${y}`).sort().join(' ');

// Lattices.
check(JSON.stringify(P.lattice('grid', 10, 20)) === JSON.stringify({ a: [10, 0], b: [0, 20], cw: 10, ch: 20 }), 'grid lattice');
check(P.lattice('brick-row', 10, 20).ch === 40 && P.lattice('brick-col', 10, 20).cw === 20, 'brick cells are two tiles');

// Art inside its tile shows once per cell; spilling art brings its neighbours.
const inner = { x: 2, y: 2, w: 6, h: 6 };
check(key(P.cellOf('grid', 10, 10, inner).offsets) === '0,0', `art inside the tile is drawn once: ${key(P.cellOf('grid', 10, 10, inner).offsets)}`);
const spill = { x: -2, y: 2, w: 14, h: 6 };
check(key(P.cellOf('grid', 10, 10, spill).offsets) === '-10,0 0,0 10,0', `spilling art brings its neighbours: ${key(P.cellOf('grid', 10, 10, spill).offsets)}`);
const brick = P.cellOf('brick-row', 10, 10, inner).offsets;
check(key(brick).includes('5,10') && key(brick).includes('-5,10') && key(brick).includes('0,0'), `brick by row shifts the second row by half: ${key(brick)}`);
const col = P.cellOf('brick-col', 10, 10, inner).offsets;
check(key(col).includes('10,5') && key(col).includes('0,0'), `brick by column shifts the second column by half: ${key(col)}`);

// Covering a region: every tile touching it, and nothing past the cap.
const over = P.tilesOver('grid', 10, 10, { x: 0, y: 0, w: 10, h: 10 }, { x: 0.5, y: 0.5, w: 29, h: 19 });
check(over.length === 6, `a 3 by 2 region takes 6 tiles: ${over.length}`);
check(P.tilesOver('grid', 1, 1, { x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1000, h: 1000 }, 100) === null, 'too many tiles is null');

// The region in pattern space through the pattern's matrix.
const r = P.regionIn([2, 0, 0, 2, 10, 10], { x: 10, y: 10, w: 20, h: 40 });
check(r.x === 0 && r.y === 0 && r.w === 10 && r.h === 20, `regionIn undoes the matrix: ${JSON.stringify(r)}`);

// Fallback colour.
check(P.mainColor([{ fill: '#ff0000', stroke: 'none' }, { fill: '#00ff00', stroke: '#00ff00' }, { fill: '#ff0000', stroke: 'none' }]) === '#ff0000', 'the colour used most');
check(P.freeHex('#ff0000', (k) => k === 'ff0000') === '#ff0001', `a taken colour is nudged: ${P.freeHex('#ff0000', (k) => k === 'ff0000')}`);

// Cleaning.
const clean = (list) => list.filter((o) => Array.isArray(o.nodes));
check(P.cleanPattern({ id: 'bad id!', art: [{ nodes: [] }] }, clean) === null, 'a bad id is dropped');
const c = P.cleanPattern({ id: 'p1', kind: 'nope', w: -5, h: 'x', hex: '#ABCDEF', art: [{ nodes: [1, 2] }] }, clean);
check(c && c.kind === 'grid' && c.w === 0.1 && c.h === 100 && c.hex === '#abcdef', `values clamped: ${JSON.stringify(c)}`);
check(P.cleanFill({ id: 'p1', m: [1, 0, 0, 1, 'x', 0], hex: '#000000' }).m.join() === '1,0,0,1,0,0', 'a bad matrix is the identity');
check(P.cleanFill({ id: 'p1', hex: 'red' }) === undefined, 'no fallback colour, no pattern fill');

// Recolor: colours counted, mapped, merged.
const objs = [
  { fill: '#ff0000', stroke: '#000000' },
  { fill: { kind: 'linear', stops: [[0, '#ff0000', 1], [1, '#0000ff', 1]] }, stroke: 'none' },
  { fill: '#000000', stroke: 'none', text: { runs: [{ c: 2, fill: '#00ff00' }, { c: 1 }] } },
];
const cs = R.colorsOf(objs);
check(JSON.stringify(cs) === JSON.stringify([['#000000', 2], ['#ff0000', 2], ['#0000ff', 1], ['#00ff00', 1]]), `colours counted: ${JSON.stringify(cs)}`);
check(R.colorsOf(objs, (o) => o.fill === '#000000').find(([h]) => h === '#000000')[1] === 1, 'a skipped fill is not counted');
const look = R.mappedLook(objs[2], (h) => (h === '#00ff00' ? '#123456' : h));
check(look.text?.runs[0].fill === '#123456' && !('fill' in look.text.runs[1]) && look.text !== objs[2].text && !('fill' in look), `runs recoloured on a new text object: ${JSON.stringify(look)}`);
const g = R.mappedLook(objs[1], (h) => (h === '#0000ff' ? '#ffffff' : h));
check(g.fill.stops[1][1] === '#ffffff' && objs[1].fill.stops[1][1] === '#0000ff', 'gradient stops mapped without changing the original');
const red = R.reduce([['#ff0000', 5], ['#fe0101', 1], ['#0000ff', 3]], 2);
check(red.get('#fe0101') === '#ff0000' && red.get('#0000ff') === '#0000ff', 'the nearest merge into the most used');
check(new Set(R.reduce(cs, 1).values()).size === 1, 'down to one colour');
let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const sh = R.shuffle(['a', 'b', 'c', 'd'], rand);
check(sh.length === 4 && new Set(sh).size === 4 && sh.join() !== 'a,b,c,d', `shuffled: ${sh}`);

// Edit Colors.
check(R.invertHex('#ff8000') === '#007fff', 'invert');
check(R.grayHex('#ffffff') === '#ffffff' && R.grayHex('#000000') === '#000000', 'grey ends');
check(R.balanceRgb('#808080', [100, -100, 0]) === '#ff0080', `balance in RGB: ${R.balanceRgb('#808080', [100, -100, 0])}`);
check(R.balanceInk([0.5, 0.5, 0, 1], [10, -60, 0, 5]).join() === '0.6,0,0,1', 'balance in CMYK clamps');

if (failures.length) { console.error(`patterns: ${failures.length} failed\n  ${failures.join('\n  ')}`); process.exit(1); }
console.log('patterns: ok');
