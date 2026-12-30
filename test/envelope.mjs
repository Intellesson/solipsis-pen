// Envelope Distort's mappings (app/js/envelope.js): at no bend, an untouched
// mesh or a rectangle as the top object nothing may move; every warp style
// must stay finite; Arc keeps its middle row's length; Reset with Mesh keeps
// the shape; distorting keeps an object's id and its subpaths.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'js');
const E = await import(pathToFileURL(join(root, 'envelope.js')).href);
const { node, bounds } = await import(pathToFileURL(join(root, 'geometry.js')).href);

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };

const box = { x: 100, y: 50, w: 200, h: 80 };
const pts = [[100, 50], [300, 130], [180, 90], [250, 60], [120, 125], [300, 50]];
const guide = (spec, top) => ({ name: E.GUIDE, fill: 'none', stroke: 'none', nodes: E.guideNodes(spec, box, top) });
const worst = (F, G = (x, y) => [x, y]) => Math.max(...pts.map(([x, y]) => { const [a, b] = F(x, y), [c, d] = G(x, y); return Math.hypot(a - c, b - d); }));

for (const [style] of E.WARPS) {
  for (const vertical of [false, true]) {
    const flat = { ...E.WARP_DEFAULT, style, bend: 0, vertical };
    check(worst(E.mapperOf(flat, guide(flat))) < 1e-9, `${style}${vertical ? ' (vertical)' : ''} moves points at no bend`);
    for (const bend of [-1, -0.3, 0.5, 1]) {
      const spec = { ...flat, bend, h: 0.4, v: -0.6 }, F = E.mapperOf(spec, guide(spec));
      check(pts.every(([x, y]) => F(x, y).every(Number.isFinite)), `${style} at bend ${bend} gives a non-finite point`);
    }
  }
}

const mesh = { kind: 'mesh', rows: 4, cols: 3 };
check(worst(E.mapperOf(mesh, guide(mesh))) < 1e-9, 'an untouched mesh moves points');

const rect = [node(100, 50), node(300, 50), node(300, 130), node(100, 130)];
for (const outline of [rect, [...rect].reverse()]) check(worst(E.mapperOf({ kind: 'top' }, guide({ kind: 'top' }, outline))) < 1e-9, 'a rectangle as the top object moves points');

const arc = { ...E.WARP_DEFAULT, bend: 1 }, Fa = E.mapperOf(arc, guide(arc));
let length = 0, prev = Fa(100, 90);
for (let k = 1; k <= 400; k++) { const p = Fa(100 + k / 2, 90); length += Math.hypot(p[0] - prev[0], p[1] - prev[1]); prev = p; }
check(Math.abs(length - 200) < 0.01, `Arc changes the middle row's length (${length.toFixed(3)} for 200)`);

const reset = { name: E.GUIDE, fill: 'none', stroke: 'none', nodes: E.meshFrom(arc, guide(arc), { rows: 6, cols: 6 }) };
const drift = worst(E.mapperOf({ kind: 'mesh', rows: 6, cols: 6 }, reset), Fa);
check(drift < 1, `Reset with Mesh moves the shape ${drift.toFixed(2)} pt`);

const obj = {
  id: 'o1', fill: '#ff0000', stroke: 'none', visible: true, closed: true,
  nodes: [node(100, 50), node(300, 50), node(300, 130), node(100, 130), node(150, 70), node(160, 70), node(160, 80)],
  subs: [{ n: 4, closed: true }, { n: 3, closed: true }],
};
const bent = E.distortObject(obj, Fa, 3);
check(bent.id === 'o1' && bent.subs?.length === 2 && bent.nodes.length > obj.nodes.length, 'distorting loses the id or the subpaths');
const ob = E.outlineBounds(arc, guide(arc)), bb = bounds(bent);
check(Math.abs(ob.x - bb.x) < 0.5 && Math.abs(ob.w - bb.w) < 1, 'the outline\u2019s box differs from the distorted box\u2019s');

check(E.cleanEnvelope({ kind: 'warp', style: '<x>', bend: 9, h: NaN })?.bend === 1, 'a bad warp from a file is not cleaned');
check(E.cleanEnvelope({ kind: 'mesh', rows: 0, cols: 999 })?.cols === 50, 'a bad mesh from a file is not cleaned');
check(E.cleanEnvelope({ kind: 'nope' }) === null, 'an unknown envelope from a file is kept');

if (failures.length) {
  console.log(`envelope: ${failures.length} failed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('envelope: all good');
