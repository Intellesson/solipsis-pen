// Brushes' pure geometry (app/extensions/brushes/brush-geometry.js): the
// track along a path, art bent along it, scatter placement (seeded, so the
// same every time), pattern tiles fitted to lengths and corners, and the
// calligraphic outline.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const G = await import(pathToFileURL(join(here, '..', 'app', 'extensions', 'brushes', 'brush-geometry.js')).href);

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const K = 0.5522847498307936;
const allNodes = (paths) => paths.flatMap((p) => p.subs.flatMap((s) => s.nodes));
const finite = (paths) => allNodes(paths).every((n) => [n.x, n.y, n.ix, n.iy, n.ox, n.oy].every(Number.isFinite));

// ---- the track ----
const line = [node(0, 0), node(100, 0)];
const tr = G.track(line, false);
check(near(tr.total, 100), `a 100 pt line is ${tr.total} long`);
const mid = tr.at(50);
check(near(mid.x, 50) && near(mid.y, 0) && near(mid.nx, 0) && near(mid.ny, 1), 'halfway along a line, the normal points down (right of the way it goes)');
const past = tr.at(110);
check(near(past.x, 110), 'past the end the track carries straight on');

// A quarter circle of radius 100: its length is about 157.08.
const arc = [{ x: 100, y: 0, ix: 100, iy: 0, ox: 100, oy: 100 * K }, { x: 0, y: 100, ix: 100 * K, iy: 100, ox: 0, oy: 100 }];
const ta = G.track(arc, false, { step: 1 });
check(Math.abs(ta.total - (Math.PI * 50)) < 0.1, `a quarter circle's length ${ta.total.toFixed(3)} is not π·50`);
for (const u of [10, 60, 120]) {
  const p = ta.at(u);
  check(Math.abs(Math.hypot(p.x, p.y) - 100) < 0.1, `a point along the quarter circle is off its radius at ${u}`);
  check(Math.abs(p.tx * p.x + p.ty * p.y) < 0.02 * 100, `the tangent along the quarter circle isn't square to the radius at ${u}`);
}

// A corner: blended tangents mitre the offset; split keeps the turn.
const corner = [node(0, 0), node(50, 0), node(50, 50)];
const tb = G.track(corner, false);
check(near(tb.turn[1], Math.PI / 2, 1e-9), `a right turn down the screen is +90°, not ${tb.turn[1]}`);
check(near(tb.nodeU[1], 50) && near(tb.total, 100), 'the corner is halfway along');
const atCorner = tb.at(50);
check(near(Math.hypot(atCorner.nx, atCorner.ny), Math.SQRT2, 1e-6), 'at a square corner the offset reaches √2 further (mitred)');
const ts = G.track(corner, false, { corners: 'split' });
check(ts.s.filter((p) => near(p.x, 50) && near(p.y, 0)).length > 3, 'a split corner turns in steps on the spot');

// A closed square: four corners, its length 400, wrapping round.
const square = [node(0, 0), node(100, 0), node(100, 100), node(0, 100)];
const tq = G.track(square, true);
check(near(tq.total, 400), `a closed square is ${tq.total} round`);
check(tq.turn.every((a) => near(a, Math.PI / 2, 1e-9)), 'a square drawn clockwise turns right at every corner');
check(near(tq.at(450).x, 50) && near(tq.at(450).y, 0), 'round a closed path u wraps');

// ---- art bent along a path ----
const bar = { w: 10, h: 2, paths: [{ subs: [{ closed: true, pts: [0, -1, 0, -1, 0, -1, 10, -1, 10, -1, 10, -1, 10, 1, 10, 1, 10, 1, 0, 1, 0, 1, 0, 1] }], fill: '#000000', stroke: 'none', sw: 0 }] };
const straight = G.artBrush({ nodes: line, closed: false }, { art: bar, width: 100, stretch: 'stretch' }, 3);
const sn = allNodes(straight);
check(Math.min(...sn.map((n) => n.x)) === 0 && near(Math.max(...sn.map((n) => n.x)), 100), 'an art brush stretches to the path\'s length');
check(near(Math.max(...sn.map((n) => n.y)), 3) && near(Math.min(...sn.map((n) => n.y)), -3), 'its width is the art\'s times the stroke weight');
const flipped = allNodes(G.artBrush({ nodes: line, closed: false }, { art: { ...bar, paths: [{ ...bar.paths[0], subs: [{ closed: false, pts: [0, -1, 0, -1, 0, -1, 10, -1, 10, -1, 10, -1] }] }] }, width: 100, stretch: 'stretch', flipAcross: true }, 1));
check(flipped.every((n) => near(n.y, 1)), 'Flip Across puts the top edge underneath');
const half = allNodes(G.artBrush({ nodes: line, closed: false }, { art: bar, width: 100, stretch: 'proportional' }, 2));
check(near(Math.max(...half.map((n) => n.x)), 100) && near(Math.max(...half.map((n) => n.y)), 20), 'in proportion, the art is scaled evenly to the path\'s length (10 × 2 at 2 pt along 100 → 100 × 40)');
// Stretch Between Guides: 2 at each end keep their shape, the middle stretches.
const ends = G.guided(10, [2, 2], 1, 100);
check(near(ends(0), 0) && near(ends(2), 2) && near(ends(8), 98) && near(ends(10), 100) && near(ends(5), 50), 'between guides only the middle stretches');
check(near(G.guided(10, [2, 2], 30, 100)(5), 50) && near(G.guided(10, [2, 2], 30, 100)(2), 20), 'ends longer than the path shrink with it');
const bent = G.artBrush({ nodes: arc, closed: false }, { art: bar, width: 100, stretch: 'stretch' }, 4);
const radii = allNodes(bent).map((n) => Math.hypot(n.x, n.y));
check(finite(bent) && Math.min(...radii) > 95.9 && Math.min(...radii) < 96.1 && Math.max(...radii) > 103.9 && Math.max(...radii) < 104.1, `bent round a circle the art's edges stay at radius 96 and 104 (${Math.min(...radii).toFixed(2)}–${Math.max(...radii).toFixed(2)})`);
check(allNodes(bent).length > 20, 'bending cuts the art\'s curves finer');

// ---- scatter ----
const sb = { art: bar, size: [50, 150], spacing: [100, 200], scatter: [-100, 100], rotation: [-45, 45], relative: 'path', seed: 42 };
const p1 = G.scatterPlaces(G.track(line, false), sb, 1), p2 = G.scatterPlaces(G.track(line, false), sb, 1);
check(p1.length > 3 && JSON.stringify(p1) === JSON.stringify(p2), 'a scatter brush lays out the same copies every time');
check(JSON.stringify(G.scatterPlaces(G.track(line, false), { ...sb, seed: 43 }, 1)) !== JSON.stringify(p1), 'another seed scatters differently');
check(p1.every((c) => c.scale >= 0.5 - 1e-9 && c.scale <= 1.5 + 1e-9 && Math.abs(c.y) <= 2 * 1.5 + 1e-9), 'copies keep within their size and scatter ranges');
const fixed = G.scatterPlaces(G.track(line, false), { ...sb, size: [100, 100], spacing: [100, 100], scatter: [0, 0], rotation: [0, 0] }, 1);
check(fixed.length === 11 && fixed.every((c, i) => near(c.x, i * 10) && near(c.y, 0) && near(c.angle, 0)), `fixed settings: a copy every 10 pt along a 100 pt line (${fixed.length})`);
const page = G.scatterPlaces(G.track(arc, false), { ...sb, rotation: [0, 0], relative: 'page' }, 1);
check(page.every((c) => c.angle === 0), 'rotation relative to the page ignores the path\'s turn');
check(G.seeded(5)() === G.seeded(5)() && G.seeded(5)() !== G.seeded(6)(), 'the seeded random is repeatable');

// ---- pattern tiles ----
check(JSON.stringify(G.fitTiles(100, 30, 'stretch')) === JSON.stringify({ n: 3, len: 100 / 3, gap: 0 }), 'stretch: 3 tiles of 33.3 in 100');
const sp = G.fitTiles(100, 30, 'space');
check(sp.n === 3 && near(sp.len, 30) && near(sp.gap, 10 / 3), 'space: 3 tiles of 30 with the 10 left shared out');
check(G.fitTiles(20, 30, 'space').n === 1, 'space: a stretch shorter than a tile still gets one, squeezed');
const tile = (w) => ({ w, h: 6, paths: [] });
const pb = { tiles: { side: tile(10), outer: tile(6), inner: tile(6), start: tile(4), end: tile(4) }, scale: 100, fit: 'stretch' };
const plan = G.patternPlan(tq, square, true, pb, 1);
check(plan.filter((x) => x.tile === 'outer').length === 4 && !plan.some((x) => x.tile === 'inner'), 'a clockwise square gets four outer corners');
const sides = plan.filter((x) => x.tile === 'side');
check(sides.length === 4 * 9 && sides.every((x) => near(x.len, 94 / 9)), `each side (100 less two half-corners) is 9 side tiles (${sides.length})`);
const ccw = [...square].reverse();
check(G.patternPlan(G.track(ccw, true), ccw, true, pb, 1).filter((x) => x.tile === 'inner').length === 4, 'drawn the other way they are inner corners');
const openPlan = G.patternPlan(G.track(line, false), line, false, pb, 2);
check(openPlan.some((x) => x.tile === 'start' && x.u0 === 0 && x.len === 8) && openPlan.some((x) => x.tile === 'end' && near(x.u0, 92)), 'start and end tiles at the ends, scaled by the weight');
const os = openPlan.filter((x) => x.tile === 'side');
check(os.length === 4 && near(os[0].u0, 8) && near(os.reduce((s, x) => s + x.len, 0), 84), 'side tiles fill what the ends leave');
const drawn = G.patternBrush({ nodes: square, closed: true }, { ...pb, tiles: { side: bar, outer: { w: 2, h: 2, paths: bar.paths } } }, 1);
check(drawn.length > 0 && finite(drawn), 'a pattern brush draws a closed square');

// ---- calligraphic ----
const round = G.calligraphicOutline(line, false, { angle: 0, roundness: 100, size: 4 }, 1);
const rn = round[0].nodes;
check(round.length === 1 && Math.max(...rn.map((n) => n.y)) <= 2 + 1e-9 && near(Math.max(...rn.map((n) => n.y)), 2, 1e-6), 'a round 4 pt nib is 4 pt wide along a line');
check(near(Math.max(...rn.map((n) => n.x)), 102, 0.05) && near(Math.min(...rn.map((n) => n.x)), -2, 0.05), 'its ends are rounded off half the nib past each end');
const flat = G.calligraphicOutline(line, false, { angle: 0, roundness: 10, size: 10 }, 1)[0].nodes;
check(near(Math.max(...flat.map((n) => n.y)), 0.5, 1e-6), 'a flat nib at 0° drawn along 0° is thin (its minor axis)');
const across = G.calligraphicOutline(line, false, { angle: 90, roundness: 10, size: 10 }, 1)[0].nodes;
check(near(Math.max(...across.map((n) => n.y)), 5, 1e-6), 'turned 90° the same nib is at its widest');
const ring = G.calligraphicOutline(square, true, { angle: 0, roundness: 100, size: 2 }, 1);
check(ring.length === 2 && ring.every((s) => s.closed), 'a closed path gives an outer and an inner loop');
const area = (ns) => ns.reduce((s, n, i) => { const m = ns[(i + 1) % ns.length]; return s + n.x * m.y - m.x * n.y; }, 0) / 2;
check(Math.sign(area(ring[0].nodes)) !== Math.sign(area(ring[1].nodes)), 'the loops wind opposite ways, so nonzero fills only the band');
// A path of one point is a dab of the nib: an exclamation mark's dot.
const dabs = (b, sw) => G.brushPaths([{ nodes: [{ x: 5, y: 7, ix: 5, iy: 7, ox: 5, oy: 7 }], closed: false }], b, sw);
const wide = (p, k) => { const v = p.subs[0].nodes.map((n) => n[k]); return Math.max(...v) - Math.min(...v); };
const dot = dabs({ kind: 'calligraphic', angle: 0, roundness: 100, size: 3 }, 2);
check(dot.length === 1 && dot[0].fill === 'stroke' && Math.abs(wide(dot[0], 'x') - 6) < 1e-9 && Math.abs(wide(dot[0], 'y') - 6) < 1e-9, 'one point with a 3 pt round nib at 2 pt is a dot 6 pt across');
const oval = dabs({ kind: 'calligraphic', angle: 90, roundness: 50, size: 4 }, 1)[0];
check(Math.abs(wide(oval, 'x') - 2) < 1e-9 && Math.abs(wide(oval, 'y') - 4) < 1e-9, 'one point with an oval nib is turned as the nib is');
check(Math.abs(wide(dabs({ kind: 'bristle' }, 5)[0], 'x') - 5) < 1e-9, 'one point with another brush is a dot as wide as the stroke');
check(G.calligraphicOutline(corner, false, { angle: 30, roundness: 0, size: 6 }, 1)[0].nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)), 'a nib of no roundness round a corner stays finite');

// ---- bristle ----
const bristle = { kind: 'bristle', shape: 'round-point', size: 3, length: 150, density: 40, thickness: 50, opacity: 75, stiffness: 50, seed: 1 };
const long = [node(0, 0), node(200, 0)];
const br1 = G.bristleBrush({ nodes: long, closed: false }, bristle, 1), br2 = G.bristleBrush({ nodes: long, closed: false }, bristle, 1);
check(br1.length > 10 && JSON.stringify(br1) === JSON.stringify(br2), 'a bristle brush draws the same bristles every time');
check(br1.length <= G.MAX_BRISTLES && G.bristleSet({ ...bristle, density: 100 }, 1).list.length <= G.MAX_BRISTLES, 'bristles are capped');
check(finite(br1) && br1.every((p) => p.fill === 'none' && p.stroke === 'stroke' && p.opacity > 0 && p.opacity <= 0.75 + 1e-9 && p.cap === 'round'), 'bristles are see-through strokes in the stroke\'s paint, no more opaque than Paint Opacity');
const W = 3 * 72 / 25.4, ys = allNodes(br1).map((n) => n.y);
check(Math.min(...ys) < -W / 2 + 0.3 && Math.max(...ys) > W / 2 - 0.3 && Math.min(...ys) > -W / 2 - 0.5 && Math.max(...ys) < W / 2 + 0.5, `the bristles cover the brush's width (${Math.min(...ys).toFixed(2)} to ${Math.max(...ys).toFixed(2)} of ±${(W / 2).toFixed(2)})`);
const lines = G.bristleLines({ nodes: long, closed: false }, bristle, 1);
const startOf = (l) => l.pts[0][0], mids = lines.filter((l) => Math.abs(l.pts[0][1]) < W / 6), edges = lines.filter((l) => Math.abs(l.pts[0][1]) > W / 3);
check(mids.length && edges.length && Math.min(...mids.map(startOf)) < Math.min(...edges.map(startOf)), 'a pointed tip: bristles at the edges start later than those in the middle');
const blunt = G.bristleLines({ nodes: long, closed: false }, { ...bristle, shape: 'flat-blunt' }, 1);
check(Math.max(...blunt.map(startOf)) < Math.max(...lines.map(startOf)), 'a blunt tip starts its bristles closer together than a pointed one');
check(JSON.stringify(G.bristleBrush({ nodes: long, closed: false }, { ...bristle, seed: 2 }, 1)) !== JSON.stringify(br1), 'another seed lays the bristles differently');
check(G.bristleSet(bristle, 2).W === 2 * G.bristleSet(bristle, 1).W, 'the brush\'s width follows the stroke weight');

// ---- image ----
const pic = { kind: 'image', ref: 'p1', w: 40, h: 10, width: 100, fit: 'stretch' };
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const im = G.imageSlices(G.track(line, false), pic, 1);
check(near(im.H, 10) && im.slices.length >= 20 && im.slices.length <= 30, `stretched along 100 pt, about a strip every 4 pt (${im.slices.length})`);
check(im.slices.every((s, i) => { const [x, y] = apply(s.m, (s.f0 + s.f1) / 2, 0.5); return near(y, 0, 1e-9) && near(x, ((s.f0 + s.f1) / 2) * 100, 1e-9); }), 'each strip\'s middle lies on the path');
check(im.slices.every((s) => near(apply(s.m, s.f0, 0)[1], -5) && near(apply(s.m, s.f0, 1)[1], 5)), 'the picture\'s top is on the left of the path, its height the stroke\'s');
const round2 = G.imageSlices(G.track(arc, false, { step: 1 }), pic, 2);
check(round2.slices.every((s) => { const [x, y] = apply(s.m, (s.f0 + s.f1) / 2, 0.5); return Math.abs(Math.hypot(x, y) - 100) < 0.1; }), 'round a curve the strips follow it');
check(round2.slices.every((s) => { const [x, y] = apply(s.m, (s.f0 + s.f1) / 2, 0); return Math.abs(Math.hypot(x, y) - 110) < 0.2; }), 'round a curve the picture\'s edge stays its height off the path');
check(round2.slices.slice(1).every((s, i) => Math.hypot(s.quad[0][0] - round2.slices[i].quad[1][0], s.quad[0][1] - round2.slices[i].quad[1][1]) < 0.2), 'each strip\'s piece starts where the last one ended');
const tiled = G.imageSlices(G.track(line, false), { ...pic, fit: 'tile' }, 1);
const tiles = [...new Set(tiled.slices.map((s) => s.tile))];
check(tiles.length === 3, `tiled, a 40 × 10 picture fits 100 pt about 3 times (${tiles.length})`);
check(tiles.every((t) => { const ss = tiled.slices.filter((s) => s.tile === t); return near(ss[0].f0, 0) && near(ss[ss.length - 1].f1, 1) && near(apply(ss[0].m, 0, 0.5)[0], (t * 100) / 3, 1e-6); }), 'each tile is the whole picture, starting where the last ended');
const prop = G.imageSlices(G.track(line, false), { ...pic, fit: 'proportional' }, 1);
check(near(prop.H, 25), 'in proportion, the picture is scaled evenly to the path\'s length (40 × 10 along 100 → 25 high)');
const fl = G.imageSlices(G.track(line, false), { ...pic, flipAlong: true, flipAcross: true }, 1);
check(near(apply(fl.slices[0].m, 0, 0)[0], 100) && near(apply(fl.slices[0].m, 0, 0)[1], 5), 'flipped both ways the picture\'s top-left is at the far end, underneath');
check(G.imageSlices(G.track(line, false), pic, 1, { step: 0.001 }).slices.length <= G.MAX_SLICES, 'strips are capped');

// ---- all together ----
const out = G.brushPaths([{ nodes: line, closed: false }], { kind: 'art', art: bar, width: 100, stretch: 'stretch', colorize: 'tints' }, 1, '#ff0000');
check(out[0].fill === '#ff0000', 'tints: black art takes the stroke colour');
check(G.tint('#ffffff', '#336699') === '#ffffff' && G.tint('#808080', '#000000') === '#808080' && G.tint('#000000', '#336699') === '#336699', 'white stays white, grey becomes a tint');
check(G.brushPaths([{ nodes: line, closed: false }], { kind: 'calligraphic', angle: 0, roundness: 100, size: 3 }, 1)[0].fill === 'stroke', 'a calligraphic stroke is filled with the stroke\'s paint');
check(/^M0 -3C/.test(G.pathD(straight[0].subs)), 'path data starts where the art does');
const made = G.artFrom([{ subs: [{ nodes: [node(10, 20), node(30, 20), node(30, 26)], closed: true }], fill: '#000000', stroke: 'none', sw: 0 }]);
check(made.w === 20 && made.h === 6 && made.paths[0].subs[0].pts[0] === 0 && made.paths[0].subs[0].pts[1] === -3, 'art from artwork runs from x 0, centred on y 0');

if (failures.length) {
  console.error(`Brushes: ${failures.length} failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('Brushes: all good.');
