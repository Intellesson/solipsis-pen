// Path clean-up's geometry (app/extensions/simplify/simplify-geometry.js):
// Simplify gives fewer anchors, stays within its tolerance, keeps corners and
// keeps closed paths closed; Average and the Smooth tool.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const G = await import(pathToFileURL(join(here, '..', 'app', 'extensions', 'simplify', 'simplify-geometry.js')).href);

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const finite = (nodes) => nodes.every((n) => [n.x, n.y, n.ix, n.iy, n.ox, n.oy].every(Number.isFinite));
const has = (nodes, x, y, e = 1e-6) => nodes.some((n) => Math.abs(n.x - x) <= e && Math.abs(n.y - y) <= e);

// A wobbly pencil line: 200 straight steps along a gentle wave.
const wave = [];
for (let i = 0; i <= 200; i++) wave.push(node(i * 2, 40 * Math.sin(i / 25) + 0.3 * Math.sin(i * 1.7)));
for (const tol of [0.5, 1, 3]) {
  const r = G.simplifyNodes(wave, false, { tolerance: tol, angle: 0 });
  check(r.nodes.length < wave.length / 4, `tolerance ${tol}: ${wave.length} anchors became ${r.nodes.length}`);
  check(!r.closed, 'an open path stays open');
  check(finite(r.nodes), 'every number is a number');
  check(has(r.nodes, 0, wave[0].y) && has(r.nodes, 400, wave[200].y), 'an open path keeps its ends');
  const there = G.deviation({ nodes: wave, closed: false }, r, 0.5), back = G.deviation(r, { nodes: wave, closed: false }, 0.5);
  check(there <= tol * 1.5 && back <= tol * 1.5, `tolerance ${tol}: strays ${there.toFixed(2)} / ${back.toFixed(2)}`);
}
const loose = G.simplifyNodes(wave, false, { tolerance: 3, angle: 0 }).nodes.length;
const tight = G.simplifyNodes(wave, false, { tolerance: 0.5, angle: 0 }).nodes.length;
check(loose <= tight, `a looser tolerance gives no more anchors (${loose} vs ${tight})`);

// A circle drawn as 72 straight steps, closed: comes back closed, smooth, lighter, round.
const ring = [];
for (let i = 0; i < 72; i++) ring.push(node(100 + 50 * Math.cos((i / 72) * 2 * Math.PI), 100 + 50 * Math.sin((i / 72) * 2 * Math.PI)));
const rr = G.simplifyNodes(ring, true, { tolerance: 0.5, angle: 90 });
check(rr.closed, 'a closed path stays closed');
check(rr.nodes.length < 20, `a 72-step circle became ${rr.nodes.length} anchors`);
check(G.deviation({ nodes: ring, closed: true }, rr, 0.5) <= 0.75 && G.deviation(rr, { nodes: ring, closed: true }, 0.5) <= 0.75, 'the circle keeps its shape');
const seam = G.insideAngle(rr.nodes, 0, true);
check(seam > 175, `the circle closes smoothly (inside angle ${seam.toFixed(1)} at the seam)`);
check(rr.nodes.every((_, i) => G.insideAngle(rr.nodes, i, true) > 170), 'no corners appear on the circle');

// A star with sharp points between wobbly edges: its points stay corners, where they were.
const tips = [], star = [];
for (let k = 0; k < 5; k++) {
  const a = (k / 5) * 2 * Math.PI, b = ((k + 0.5) / 5) * 2 * Math.PI;
  const tip = { x: 200 + 100 * Math.cos(a), y: 200 + 100 * Math.sin(a) }, dip = { x: 200 + 40 * Math.cos(b), y: 200 + 40 * Math.sin(b) };
  const next = { x: 200 + 100 * Math.cos(a + (2 * Math.PI) / 5), y: 200 + 100 * Math.sin(a + (2 * Math.PI) / 5) };
  tips.push(tip);
  for (let i = 0; i < 10; i++) star.push(node(tip.x + ((dip.x - tip.x) * i) / 10, tip.y + ((dip.y - tip.y) * i) / 10 + (i % 2 ? 0.05 : 0)));
  for (let i = 0; i < 10; i++) star.push(node(dip.x + ((next.x - dip.x) * i) / 10, dip.y + ((next.y - dip.y) * i) / 10));
}
const sr = G.simplifyNodes(star, true, { tolerance: 0.5, angle: 120 });
check(sr.closed, 'the star stays closed');
check(sr.nodes.length <= 12, `a 100-anchor star became ${sr.nodes.length} anchors`);
for (const t of tips) check(has(sr.nodes, t.x, t.y), `the star's point at ${t.x.toFixed(1)}, ${t.y.toFixed(1)} is kept`);
const tipAngles = tips.map((t) => sr.nodes.findIndex((n) => Math.abs(n.x - t.x) < 1e-6 && Math.abs(n.y - t.y) < 1e-6)).filter((i) => i >= 0).map((i) => G.insideAngle(sr.nodes, i, true));
check(tipAngles.length === 5 && tipAngles.every((a) => a < 60), `the star's points stay sharp (${tipAngles.map((a) => a.toFixed(0)).join(', ')}°)`);
check(G.deviation({ nodes: star, closed: true }, sr, 0.5) <= 0.75, 'the star keeps its shape');

// Convert to Straight Lines: no handles, fewer anchors, within tolerance.
const lines = G.simplifyNodes(wave, false, { tolerance: 1, angle: 0, straight: true });
check(lines.nodes.every((n) => n.ix === n.x && n.iy === n.y && n.ox === n.x && n.oy === n.y), 'straight lines have no handles');
check(lines.nodes.length < wave.length / 3, `straight lines: ${lines.nodes.length} anchors`);
check(G.deviation({ nodes: wave, closed: false }, lines, 0.5) <= 1.5, 'straight lines stay within tolerance');

// A rectangle has nothing to lose: it comes back as it was.
const rect = [node(0, 0), node(100, 0), node(100, 50), node(0, 50)];
const rs = G.simplifyNodes(rect, true, { tolerance: 1, angle: 135 });
check(rs.nodes === rect, 'a rectangle is left alone');

// Average.
const pts = [node(0, 0), node(10, 20), { x: 20, y: 10, ix: 15, iy: 10, ox: 25, oy: 10 }];
const m = G.averageOf(pts);
check(m.x === 10 && m.y === 10, 'the average of three points');
const both = pts.map((n) => G.averaged(n, m, 'both'));
check(both.every((n) => n.x === 10 && n.y === 10), 'Both puts every point on the average');
check(both[2].ix === 5 && both[2].ox === 15, 'handles move with their anchor');
const h = pts.map((n) => G.averaged(n, m, 'h'));
check(h.every((n, i) => n.y === 10 && n.x === pts[i].x), 'Horizontal lines the points up horizontally');
const v = pts.map((n) => G.averaged(n, m, 'v'));
check(v.every((n, i) => n.x === 10 && n.y === pts[i].y), 'Vertical lines the points up vertically');

// The Smooth tool: brushing the middle of the wave smooths only that part, with fewer anchors.
const near = (x) => x >= 150 && x <= 250;
const sm = G.smoothStretch(wave, false, (x) => near(x), { tolerance: 2, radius: 10 });
check(sm && sm.nodes.length < wave.length, `smoothing took ${wave.length} anchors to ${sm?.nodes.length}`);
check(sm && finite(sm.nodes), 'smoothing gives numbers');
check(sm && has(sm.nodes, 0, wave[0].y) && has(sm.nodes, 400, wave[200].y), 'smoothing leaves the ends alone');
check(sm && sm.nodes.filter((n) => n.x < 140).length === wave.filter((n) => n.x < 140).length, 'smoothing leaves what the brush missed alone');
check(G.smoothStretch(wave, false, () => false) === null, 'a brush that misses changes nothing');
const smr = G.smoothStretch(ring, true, (x) => x > 140, { tolerance: 1, radius: 5 });
check(smr && smr.closed && smr.nodes.length < ring.length, 'smoothing part of a closed path keeps it closed');

// A point by itself is a line of no length, so its stroke's round ends show.
const { pathData } = await import(pathToFileURL(join(here, '..', 'app', 'js', 'geometry.js')).href);
check(pathData({ nodes: [node(3, 4)], closed: false }) === 'M3 4L3 4', 'a single point is drawn as a dot');
check(pathData({ nodes: [node(0, 0), node(9, 0), node(5, 5)], subs: [{ n: 2, closed: false }, { n: 1, closed: false }] }) === 'M0 0L9 0M5 5L5 5', 'and one inside a compound path');
check(pathData({ nodes: [node(0, 0), node(9, 0)], closed: true }) === 'M0 0L9 0Z', 'other paths are written as before');

if (failures.length) {
  console.error(`simplify: ${failures.length} failed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('simplify: all passed');
