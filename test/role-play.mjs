// Role Play: the grid, how terrain is drawn, the stamps, and the Universal VTT file.
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const app = join(dirname(fileURLToPath(import.meta.url)), '..', 'app');
// '/js/…' and '/ext/…' as the page serves them.
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (s, c, next) => s.startsWith('/js/') ? next(${JSON.stringify(pathToFileURL(app).href)} + s, c) : s.startsWith('/ext/') ? next(${JSON.stringify(pathToFileURL(join(app, 'extensions')).href)} + s.slice(4), c) : next(s, c);`)}`);
const load = (f) => import(pathToFileURL(join(app, 'extensions', f)).href);
const G = await load('role-play/grid.js'), T = await load('map-terrain/terrain.js'), S = await load('map-stamps/stamps.js'), U = await load('map-export/uvtt.js'), geo = await import(pathToFileURL(join(app, 'js/geometry.js')).href);
let bad = 0;
const ok = (name, v, got) => { if (!v) { bad++; console.log('FAIL', name, got === undefined ? '' : JSON.stringify(got)); } };

// The grid: a size and its squares go both ways, and every square is found where it is.
for (const [kind] of G.KINDS) {
  for (const [c, r] of [[1, 1], [1, 5], [30, 20], [7, 1], [200, 200]]) ok(`${kind} ${c}x${r}`, JSON.stringify(G.squaresOf(kind, G.sizeOf(kind, c, r))) === JSON.stringify({ cols: c, rows: r }), G.squaresOf(kind, G.sizeOf(kind, c, r)));
  const box = { x: 100, y: -50, ...G.sizeOf(kind, 9, 7) };
  for (let c = 0; c < 9; c++) for (let r = 0; r < 7; r++) { const p = G.centreOf(kind, box, c, r), q = G.cellAt(kind, box, p.x + 9, p.y - 9); ok(`${kind} found ${c},${r}`, q?.c === c && q?.r === r, q); }
  ok(`${kind} outside`, G.cellAt(kind, box, box.x - 5, box.y - 5) === null);
  const all = [...Array(9)].flatMap((_, c) => [...Array(7)].flatMap((__, r) => G.cornersOf(kind, box, c, r)));
  ok(`${kind} fits its box`, all.every(([x, y]) => x > box.x - 0.01 && y > box.y - 0.01 && x < box.x + box.width + 0.01 && y < box.y + box.height + 0.01));
}
ok('an inch a square', G.sizeOf('square', 30, 20).width === 30 * 72);
const m = G.cleanMaps({ grid: { kind: 'odd', color: 'red', opacity: 9 }, gm: ['a', 'gone', 4], layers: { terrain: 'a', x9: 'a' }, was: { b: { w: 1, h: 2, W: 3, H: 4 }, c: { w: -1 } } }, { layers: [{ id: 'a' }] });
ok('cleaned', m.grid.kind === 'square' && m.grid.color === '#000000' && m.grid.opacity === 1 && m.gm.join() === 'a' && Object.keys(m.layers).join() === 'terrain' && Object.keys(m.was).join() === 'b', m);
const sq = { x: 0, y: 0, width: 720, height: 720 };
ok('odd things in the middle of a square, even ones on its corner', G.snapTo('square', sq, 80, 80, 1).x === 108 && G.snapTo('square', sq, 80, 80, 2).x === 72);

// Terrain: every kind draws, always the same, and inside or near its shape.
for (const kind of Object.keys(T.KINDS)) {
  const obj = { nodes: geo.rectNodes(0, 0, 300, 200), closed: true, ext: { terrain: T.cleanTerrain({ kind, seed: 7 }) } }, a = T.parts(obj), b = T.parts(structuredClone(obj));
  ok(`${kind} draws`, a.d && a.list.length > 0 && !a.list.some((p) => /NaN|undefined/.test(p.d)), a.list.length);
  ok(`${kind} is always the same`, JSON.stringify(a) === JSON.stringify(b));
}
ok('unknown terrain', T.cleanTerrain({ kind: 'constructor' }) === undefined && T.cleanTerrain({ kind: 'grass', ink: '"><script>' }).ink === T.KINDS.grass.ink);

// Tiles fill their square, their ground first.
for (const s of S.STAMPS.filter((q) => q.tile)) ok(`${s.id} fills its square`, s.size === 1 && s.parts[0][0] === 'M-50 -50h100v100h-100Z' && s.parts.length <= 5 && s.ground);
{
  const E = await load('map-edges/edges.js'), box = { x: 0, y: 0, width: 720, height: 720 }, one = (...c) => G.loopsOf('square', box, c).map((l) => E.bubble(l, box, {})), a = one([3, 3], [4, 3])[0], b = one([3, 3], [4, 3], [5, 3])[0];
  ok('an edge goes outside its squares', a.every((n) => n.x < 216 || n.x > 360 || n.y < 216 || n.y > 288), a);
  ok('and not over the next one', a.every((n) => n.x > 216 - 30 && n.x < 390 && n.y > 186 && n.y < 318));
  ok('a square added leaves the rest alone', a.filter((n) => n.x < 330).every((n) => b.some((m) => m.x === n.x && m.y === n.y)));
  ok('it stays on the map', one([0, 0])[0].every((n) => Math.min(n.x, n.y, n.ix, n.iy, n.ox, n.oy) >= 0));
  // Two squares that touch at a corner only: one outline through it, crossing nothing.
  const flat = (l) => l.flatMap((p, i) => { const q = l[(i + 1) % l.length]; return [...Array(8)].map((_, k) => { const t = k / 8, u = 1 - t, at = (a, b, c, d) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; return [at(p.x, p.ox, q.ix, q.x), at(p.y, p.oy, q.iy, q.y)]; }); });
  const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const crossings = (loops) => { const s = loops.flatMap((l, n) => { const f = flat(l); return f.map((p, i) => [p, f[(i + 1) % f.length], n, i, f.length]); }); let n = 0; for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) { const [a, b, l, x, c] = s[i], [p, q, m, y] = s[j]; if (l === m && (Math.abs(x - y) < 2 || Math.abs(x - y) > c - 2)) continue; if (turn(a, b, p) * turn(a, b, q) < 0 && turn(p, q, a) * turn(p, q, b) < 0) n++; } return n; };
  for (const cells of [[[3, 3], [4, 4]], [[4, 3], [3, 4]], [[4, 4], [3, 3], [5, 5]], [[3, 3], [4, 3], [5, 4], [2, 4]]]) for (const bulge of [0.3, 0.6, 1]) for (const bumps of [1, 2, 3, 4]) {
    const got = E.outlines('square', box, cells, { bulge, bumps }); ok(`${JSON.stringify(cells)} is one outline`, got.length === 1 && !crossings(got), [bulge, bumps, got.length, crossings(got)]);
  }
  const ring = E.outlines('square', box, [[3, 2], [2, 3], [4, 3], [3, 4]], {}); ok('round a gap, an outside and an inside', ring.length === 2 && !crossings(ring), [ring.length, crossings(ring)]);
  for (const kind of ['square', 'hex-rows']) { const c = [[3, 3], [4, 3], [4, 4]]; ok(`${kind}: the rest as it was`, JSON.stringify(E.outlines(kind, box, c, {})) === JSON.stringify(G.loopsOf(kind, box, c).map((l) => E.bubble(l, box, {})))); }
  ok('solid lowest, then the most', E.ranked([{ ground: 'lava', cells: [1] }, { ground: 'cave', cells: [1, 2] }, { ground: 'rock', solid: true, cells: [] }]).map((g) => g.ground).join() === 'rock,cave,lava');
}
// Walls round squares: rooms that touch are one, a hole is a loop of its own, two that meet at a corner stay apart.
{
  const box = { x: 0, y: 0, width: 720, height: 720 }, sq = (...l) => G.loopsOf('square', box, l), round = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]];
  ok('an L has six corners', sq([0, 0], [0, 1], [1, 1])[0].length === 6 && sq([0, 0], [0, 1], [1, 1]).length === 1);
  ok('a hole', sq(...round).map((l) => l.length).join() === '4,4');
  ok('meeting at a corner', sq([0, 0], [1, 1]).map((l) => l.length).join() === '4,4');
  ok('hexes', G.loopsOf('hex-rows', box, [[0, 0], [1, 0]]).map((l) => l.length).join() === '10');
}
// Stamps: named once each, drawn within their square.
ok('stamp ids', new Set(S.STAMPS.map((s) => s.id)).size === S.STAMPS.length);
for (const s of S.STAMPS) ok(`${s.id} is sound`, s.size > 0 && s.parts.length && s.parts.every(([d, f]) => /^M/.test(d) && !/NaN|undefined/.test(d) && /^(#[0-9a-f]{6}|none)$/.test(f)));

// Universal VTT: a room of 4 x 3 squares with a door in its top wall, a window, a light.
const path = (pts, closed, wall) => ({ nodes: pts.map(([x, y]) => geo.node(x * 72 + 10, y * 72 + 20)), closed, ext: { wall } });
const box = { x: 10, y: 20, width: 720, height: 720 };
const light = { nodes: geo.ellipseNodes(10 + 3 * 72, 20 + 2.5 * 72, 9, 9), closed: true, ext: { light: { range: 6, color: '#FFCF80', intensity: 1, shadows: true } } };
const got = U.sightOf([path([[1, 1], [5, 1], [5, 4], [1, 4]], true, { type: 'wall' }), path([[2, 1], [3, 1]], false, { type: 'door' }), path([[5, 2], [5, 3]], false, { type: 'window' }), light, path([[50, 50], [60, 50]], false, { type: 'wall' })], box, 72);
ok('two runs of wall', got.walls.length === 2, got.walls);
const len = got.walls.reduce((n, w) => n + w.slice(1).reduce((k, p, i) => k + Math.hypot(p.x - w[i].x, p.y - w[i].y), 0), 0);
ok('all the wall but the door and window', Math.abs(len - 12) < 1e-3, len);
ok('nothing over the door', !got.walls.some((w) => w.slice(1).some((p, i) => p.y === 1 && w[i].y === 1 && Math.min(p.x, w[i].x) < 2.9 && Math.max(p.x, w[i].x) > 2.1)), got.walls);
ok('door and window', got.portals.length === 2 && got.portals[0].closed && !got.portals[1].closed && got.portals[0].bounds[0].x === 2 && got.portals[0].position.x === 2.5, got.portals);
ok('light', got.lights[0].color === 'ffffcf80' && got.lights[0].position.x === 3 && got.lights[0].position.y === 2.5, got.lights);
const file = JSON.parse(U.uvttOf({ cols: 10, rows: 10, pixels: 70, ...got, image: 'AAAA' }));
ok('the file', file.format === 0.3 && file.resolution.map_size.x === 10 && file.resolution.pixels_per_grid === 70 && file.line_of_sight.length === 2 && file.image === 'AAAA');
const two = U.sightOf([path([[0, 0], [10, 0]], false, { type: 'wall' }), path([[1, 0], [2, 0]], false, { type: 'door' }), path([[4, 0], [5, 0]], false, { type: 'door' })], box, 72);
ok('three pieces round two doors', JSON.stringify(two.walls.map((w) => w.map((p) => p.x))) === '[[0,1],[2,4],[5,10]]', two.walls);

// The design style: words added and taken out, what agents are told.
{
  const Y = await load('map-style/style.js');
  ok('a common word goes in and out', Y.toggle('thick outlines', 'Cartoony') === 'thick outlines, Cartoony' && Y.toggle('cartoony, thick outlines', 'Cartoony') === 'thick outlines');
  ok('nothing written is nothing', Y.clean({ text: '  ' }) === undefined && Y.clean(null) === undefined && Y.noteFor('') === '');
  ok('cut to size, one line', Y.clean({ text: `a\nb ${'x'.repeat(900)}` }).text.length === 600 && !/\n/.test(Y.clean({ text: 'a\nb' }).text));
  ok('agents are told', Y.noteFor('Serious').includes('"Serious"') && Y.noteFor('Serious', true).length < 60);
}
console.log(bad ? `${bad} failed` : 'role play: all passed');
process.exit(bad ? 1 : 0);
