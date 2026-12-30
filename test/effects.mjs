// Live effects' pure part (app/extensions/effects/effects-core.js): cleaning
// from files, Round Corners' geometry, and the SVG filter the raster effects
// draw with (its steps, its region, ids that differ when what it draws does).
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const E = await import(pathToFileURL(join(here, '..', 'app', 'extensions', 'effects', 'effects-core.js')).href);

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const finite = (nodes) => nodes.every((n) => [n.x, n.y, n.ix, n.iy, n.ox, n.oy].every(Number.isFinite));

// Cleaning.
check(E.cleanEffects('x') === undefined && E.cleanEffects([]) === undefined, 'nothing to keep is undefined');
const c = E.cleanEffects([{ kind: 'drop-shadow', opacity: 500, color: 'red', mode: 'bogus', x: '3' }, { kind: 'nope' }, { kind: 'feather', radius: -4, hidden: true, extra: 1 }]);
check(c.length === 2, 'an unknown kind is dropped');
check(c[0].opacity === 100 && c[0].color === '#000000' && c[0].mode === 'multiply' && c[0].x === 3 && c[0].blur === 5, `numbers clamped, bad values defaulted: ${JSON.stringify(c[0])}`);
check(c[1].radius === 0 && c[1].hidden === true && !('extra' in c[1]), 'hidden kept, strangers dropped');
check(E.shown(c).length === 1, 'hidden effects are not shown');

// The Effects panel's angle and distance.
const p = E.polar({ x: 7, y: 7 });
check(p.angle === 135 && Math.abs(p.distance - 9.8995) < 0.001, `7, 7 is light from the top left: ${JSON.stringify(p)}`);
check(JSON.stringify(E.offset(90, 10)) === '{"x":0,"y":10}' && JSON.stringify(E.offset(0, 10)) === '{"x":-10,"y":0}', 'light from above throws the shadow down, from the right to the left');
const back = E.offset(p.angle, p.distance);
check(Math.abs(back.x - 7) < 0.01 && Math.abs(back.y - 7) < 0.01, 'and back again');

// Round Corners on a 100 x 100 square, radius 10: eight anchors, arcs of radius 10.
const square = [node(0, 0), node(100, 0), node(100, 100), node(0, 100)];
const r = E.roundNodes(square, true, 10);
check(r.length === 8 && finite(r), `a square gets 8 anchors (${r.length})`);
check(Math.abs(r[0].x - 0) < 1e-6 && Math.abs(r[0].y - 10) < 1e-6 && Math.abs(r[1].x - 10) < 1e-6 && Math.abs(r[1].y) < 1e-6, `the corner is cut 10 back on each side: ${JSON.stringify(r.slice(0, 2))}`);
const h = Math.hypot(r[0].ox - r[0].x, r[0].oy - r[0].y);
check(Math.abs(h - 10 * 0.5522847498) < 0.01, `a right angle's handles are kappa long (${h})`);
check(square[0].ox === 0 && square.length === 4, 'the input is left alone');
// Too big a radius stops at half of each side.
const big = E.roundNodes(square, true, 500);
check(big.every((n) => Math.abs(n.x - 50) < 1e-6 || Math.abs(n.y - 50) < 1e-6 || [0, 100].includes(Math.round(n.x))), 'a huge radius cuts no further than the middle of a side');
// An open path keeps its ends; a smooth anchor stays.
const open = E.roundNodes([node(0, 0), node(50, 0), node(50, 50)], false, 5);
check(open.length === 4 && open[0].x === 0 && open[3].y === 50, 'an open path keeps its ends sharp');
const smooth = { x: 50, y: 0, ix: 40, iy: 0, ox: 60, oy: 0 };
check(E.roundNodes([node(0, 0), smooth, node(100, 0)], false, 5).length === 3, 'smooth anchors are not rounded');

// The filter.
const box = { x: 0, y: 0, w: 100, h: 50 };
check(E.filterOf([{ kind: 'round-corners', radius: 5 }], box, 'fx-a') === null, 'Round Corners alone needs no filter');
const shadow = { kind: 'drop-shadow', mode: 'multiply', opacity: 75, x: 7, y: 7, blur: 5, color: '#000000' };
const f = E.filterOf([shadow, { kind: 'outer-glow', mode: 'screen', color: '#ffff00', opacity: 75, blur: 10 }, { kind: 'gaussian-blur', radius: 2 }], box, 'fx-a');
check(f && f.id.startsWith('fx-a-') && f.defs.includes(`id="${f.id}"`), 'the filter has its id');
check(/feOffset[^>]*dx="7" dy="7"/.test(f.defs) && f.defs.includes('flood-opacity="0.75"'), 'the shadow is offset and 75% opaque');
const reach = E.reachOf([shadow]);
check(reach >= 7 + 7.5, `a shadow reaches past its offset and blur (${reach})`);
const m = f.defs.match(/x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/);
check(m && Number(m[1]) < -20 && Number(m[3]) > 140, `the region takes in the shadow and glow: ${m && m.slice(1).join(' ')}`);
check(f.defs.includes('filterUnits="userSpaceOnUse"'), 'the region is in the artwork\'s own units');
const moved = E.filterOf([shadow], { ...box, x: 300 }, 'fx-a'), same = E.filterOf([shadow], { ...box }, 'fx-a');
check(moved.id !== same.id && same.id === E.filterOf([shadow], box, 'fx-a').id, 'the same object drawn elsewhere gets another id; the same drawing the same one');
const glow = E.filterOf([{ kind: 'inner-glow', mode: 'screen', color: '#ffffff', opacity: 75, blur: 5, from: 'edge' }], box, 'fx-b');
check(glow.defs.includes('operator="out"') && glow.defs.includes('mode="screen"'), 'an edge inner glow is the outside of the blurred shape, blended in');
const feather = E.filterOf([{ kind: 'feather', radius: 6 }], box, 'fx-c');
check(feather.defs.includes('operator="erode"') && feather.defs.includes('operator="in"'), 'feather fades the edge inwards');

if (failures.length) {
  console.error(`effects: ${failures.length} failed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('effects: all passed');
