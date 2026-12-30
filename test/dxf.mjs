// DXF (app/extensions/format-dxf/dxf-file.js): reading each entity, bulges
// as arcs, blocks with inserts, units and layers; writing, then reading back.
// node test/dxf.mjs

import { readDxf, writeDxf, parseDxf, nearestAci, ACI, mtextPlain, isBinaryDxf } from '../app/extensions/format-dxf/dxf-file.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const MM = 72 / 25.4;

// A DXF from [code, value] pairs, sections in order.
const dxf = (...sections) => [...sections.flatMap(([name, pairs]) => [[0, 'SECTION'], [2, name], ...pairs, [0, 'ENDSEC']]), [0, 'EOF']]
  .map(([c, v]) => `${String(c).padStart(3)}\n${v}`).join('\n');
const header = (units) => ['HEADER', [[9, '$INSUNITS'], [70, units]]];
const ents = (...list) => ['ENTITIES', list.flat()];
const items = (art) => art.layers.flatMap((l) => l.items);
// A point on a cubic.
const bez = (a, b, t) => {
  const u = 1 - t;
  return [u ** 3 * a.x + 3 * u * u * t * a.ox + 3 * u * t * t * b.ix + t ** 3 * b.x, u ** 3 * a.y + 3 * u * u * t * a.oy + 3 * u * t * t * b.iy + t ** 3 * b.y];
};
const segs = (o) => o.nodes.map((n, i) => [n, o.nodes[(i + 1) % o.nodes.length]]).slice(0, o.closed ? undefined : -1);

// Units: millimetres to points, y flipped, the board fits the drawing.
{
  const art = readDxf(dxf(header(4), ents([[0, 'LINE'], [8, 'A'], [10, 0], [20, 0], [11, 100], [21, 50]])));
  const [o] = items(art);
  check(near(art.width, 100 * MM) && near(art.height, 50 * MM), 'units: mm board size');
  check(near(o.nodes[0].x, 0) && near(o.nodes[0].y, 50 * MM) && near(o.nodes[1].x, 100 * MM) && near(o.nodes[1].y, 0), 'line: y flipped');
  check(o.fill === 'none' && o.stroke === '#000000' && o.strokeWidth >= 0.25 && o.strokeWidth <= 0.5, 'line: hairline, no fill');
  const inch = readDxf(dxf(header(1), ents([[0, 'LINE'], [10, 0], [20, 0], [11, 2], [21, 0]])));
  check(near(inch.width, 144), 'units: inches');
}

// Layers: colours from ACI, off and frozen hidden, entity colour over ByLayer.
{
  const tables = ['TABLES', [[0, 'TABLE'], [2, 'LAYER'],
    [0, 'LAYER'], [2, 'Red'], [70, 0], [62, 1],
    [0, 'LAYER'], [2, 'Off'], [70, 0], [62, -3],
    [0, 'LAYER'], [2, 'Frozen'], [70, 1], [62, 5], [0, 'ENDTAB']]];
  const art = readDxf(dxf(header(4), tables, ents(
    [[0, 'LINE'], [8, 'Red'], [10, 0], [20, 0], [11, 10], [21, 0]],
    [[0, 'LINE'], [8, 'Red'], [62, 3], [10, 0], [20, 5], [11, 10], [21, 5]],
    [[0, 'LINE'], [8, 'Off'], [10, 0], [20, 10], [11, 10], [21, 10]],
    [[0, 'LINE'], [8, 'Frozen'], [420, 0x123456], [10, 0], [20, 15], [11, 10], [21, 15]],
  )));
  check(art.layers.map((l) => l.name).join() === 'Red,Off,Frozen', 'layers: one per DXF layer, in table order');
  check(art.layers.map((l) => l.visible).join() === 'true,false,false', 'layers: off and frozen are hidden');
  const [a, b] = art.layers[0].items;
  check(a.stroke === '#ff0000' && b.stroke === '#00ff00', 'colours: ByLayer and ACI');
  check(art.layers[2].items[0].stroke === '#123456', 'colours: true colour');
  check(ACI[30] === '#ff7f00' && ACI[21] === '#ff9f7f' && ACI[12] === '#a50000' && ACI[250] === '#333333', 'ACI palette');
  check(nearestAci('#ff0000') === 1 && nearestAci('#000000') === 7 && nearestAci('#a50000') === 12, 'nearest ACI');
}

// LWPOLYLINE with a bulge of 1: a half circle.
{
  const art = readDxf(dxf(header(4), ents([[0, 'LWPOLYLINE'], [90, 3], [70, 1], [10, 0], [20, 0], [42, 1], [10, 20], [20, 0], [10, 20], [20, -30]])));
  const [o] = items(art);
  check(o.closed && o.nodes.length >= 3, 'lwpolyline: closed');
  // The half circle from (0,0) to (20,0) anticlockwise bulges below (y < 0 in DXF).
  check(near(art.height, 30 * MM, 1e-3), 'bulge: below the chord, inside the box');
  let worst = 0;
  for (const [a, b] of segs(o)) {
    if (a.ox === a.x && a.oy === a.y && b.ix === b.x) continue;
    for (const t of [0.25, 0.5, 0.75]) {
      const [x, y] = bez(a, b, t), dx = x / MM - 10, dy = y / MM;
      worst = Math.max(worst, Math.abs(Math.hypot(dx, dy) - 10));
    }
  }
  check(worst > 0 && worst < 0.01, `bulge: on the circle (off by ${worst})`);
}

// POLYLINE with VERTEX and a negative bulge; CIRCLE; ARC; ELLIPSE; SOLID.
{
  const art = readDxf(dxf(header(4), ents(
    [[0, 'POLYLINE'], [66, 1], [70, 0], [0, 'VERTEX'], [10, 0], [20, 0], [42, -0.5], [0, 'VERTEX'], [10, 10], [20, 0], [0, 'SEQEND']],
    [[0, 'CIRCLE'], [10, 50], [20, 50], [40, 10]],
    [[0, 'ARC'], [10, 50], [20, 50], [40, 20], [50, 0], [51, 90]],
    [[0, 'ELLIPSE'], [10, 100], [20, 0], [11, 20], [21, 0], [40, 0.5], [41, 0], [42, 6.283185307179586]],
    [[0, 'SOLID'], [10, 0], [20, 80], [11, 10], [21, 80], [12, 0], [22, 90], [13, 10], [23, 90]],
  )));
  const [pl, circle, arc, ell, solid] = items(art);
  check(pl.nodes.length >= 2 && !pl.closed && pl.nodes[0].oy !== pl.nodes[0].y, 'polyline: bulge makes a curve');
  check(circle.closed && circle.nodes.length === 4, 'circle: four Béziers, closed');
  check(!arc.closed && arc.nodes.length === 2, 'arc: a quarter, one Bézier');
  check(ell.closed && ell.nodes.length === 4, 'ellipse: closed');
  check(solid.fill !== 'none' && solid.stroke === 'none' && solid.nodes.length === 4, 'solid: filled quad');
  // SOLID's 3rd and 4th points are swapped: the outline must not cross.
  const s = solid.nodes.map((n) => [n.x / MM , 90 - n.y / MM]);
  check(near(s[1][0], 10) && near(s[1][1], 80) && near(s[2][0], 10) && near(s[2][1], 90) && near(s[3][0], 0), 'solid: point order');
}

// SPLINE: a clamped cubic is exact; an unclamped (uniform) one too; fit points only.
{
  const ctrl = [[0, 0], [10, 20], [30, 20], [40, 0], [60, -10], [70, 10]];
  const spline = (knots, extra = []) => [[0, 'SPLINE'], [70, 8], [71, 3], ...knots.map((k) => [40, k]), ...ctrl.flatMap(([x, y]) => [[10, x], [20, y], [30, 0]]), ...extra];
  // A line pins the drawing's left (-100) and top (100).
  const pin = [[0, 'LINE'], [10, -100], [20, 100], [11, -99], [21, 100]];
  const art = readDxf(dxf(header(4), ents(pin, spline([0, 0, 0, 0, 1, 2, 3, 3, 3, 3]), spline([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))), {});
  const [, clamped, uniform] = items(art);
  check(clamped.nodes.length === 4 && uniform.nodes.length === 4, 'spline: three Bézier spans each');
  // De Boor, to compare.
  const deBoor = (U, u) => {
    let k = 3; while (k < ctrl.length - 1 && U[k + 1] <= u) k++;
    let d = ctrl.slice(k - 3, k + 1).map((p) => p.slice());
    for (let r = 1; r <= 3; r++) for (let j = 3; j >= r; j--) { const i = k - 3 + j, a = (u - U[i]) / (U[i + 3 - r + 1] - U[i]); d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]]; }
    return d[3];
  };
  for (const [o, U, name] of [[clamped, [0, 0, 0, 0, 1, 2, 3, 3, 3, 3], 'clamped'], [uniform, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'uniform']]) {
    const a = U[3];
    let worst = 0;
    segs(o).forEach(([p, q], i) => {
      for (const t of [0.3, 0.7]) {
        const [x, y] = bez(p, q, t), want = deBoor(U, a + i + t);
        worst = Math.max(worst, Math.abs(x / MM - 100 - want[0]), Math.abs(100 - y / MM - want[1]));
      }
    });
    check(worst < 1e-6, `spline ${name}: exact (off by ${worst})`);
  }
  const fit = readDxf(dxf(header(4), ents([[0, 'SPLINE'], [70, 8], [71, 3], [74, 3], [11, 0], [21, 0], [11, 10], [21, 10], [11, 20], [21, 0]])));
  check(items(fit)[0].nodes.length === 3, 'spline: through fit points');
}

// Blocks: INSERT with scale, rotation and an array; ByBlock colour and layer 0.
{
  const blocks = ['BLOCKS', [[0, 'BLOCK'], [2, 'Tick'], [70, 0], [10, 5], [20, 0],
    [0, 'LINE'], [8, '0'], [62, 0], [10, 5], [20, 0], [11, 15], [21, 0],
    [0, 'ENDBLK']]];
  const art = readDxf(dxf(header(4), blocks, ents(
    [[0, 'INSERT'], [8, 'Marks'], [62, 1], [2, 'Tick'], [10, 100], [20, 100], [41, 2], [42, 2], [50, 90]],
    [[0, 'INSERT'], [8, 'Marks'], [2, 'Tick'], [10, 0], [20, 0], [70, 3], [71, 2], [44, 20], [45, 10]],
  )));
  const list = items(art);
  check(art.layers.length === 1 && art.layers[0].name === 'Marks', 'insert: layer 0 takes the insert\'s layer');
  check(list.length === 7, `insert: 1 + a 3 by 2 array (${list.length})`);
  check(list[0].stroke === '#ff0000', 'insert: ByBlock takes the insert\'s colour');
  check(list[0].groups?.length === 1 && art.groups.get(list[0].groups[0]) === 'Tick', 'insert: a group named after the block');
  // Rotated 90° and doubled around its base point (5,0) placed at (100,100): (100,100) to (100,120).
  const [a, b] = list[0].nodes, H = art.height;
  check(near(a.x / MM, 100) && near((H - a.y) / MM, 100) && near(b.x / MM, 100) && near((H - b.y) / MM, 120), 'insert: scale and rotation');
}

// Type: TEXT and MTEXT as point type, with their height.
{
  const art = readDxf(dxf(header(4), ents(
    [[0, 'TEXT'], [10, 0], [20, 0], [40, 5], [1, 'Hello %%c10']],
    [[0, 'MTEXT'], [10, 0], [20, 50], [40, 2.5], [71, 1], [1, '{\\fArial|b1;Two}\\Plines']],
  )));
  const [t, m] = items(art);
  check(t.text.content === 'Hello \u230010' && near(t.text.size, (5 * MM) / 0.716), 'text: content and size');
  check(m.text.content === 'Two\nlines', 'mtext: codes stripped');
  check(mtextPlain('\\S1^2;') === '1/2', 'mtext: stacked');
}

// HATCH: a polyline loop and an edge loop, filled, with a hole.
{
  const art = readDxf(dxf(header(4), ents([[0, 'HATCH'], [10, 0], [20, 0], [30, 0], [2, 'SOLID'], [70, 1], [71, 0], [91, 2],
    [92, 2], [72, 0], [73, 1], [93, 4], [10, 0], [20, 0], [10, 40], [20, 0], [10, 40], [20, 40], [10, 0], [20, 40], [97, 0],
    [92, 1], [93, 1], [72, 2], [10, 20], [20, 20], [40, 5], [50, 0], [51, 360], [73, 1], [97, 0],
    [75, 0], [76, 1], [98, 0]])));
  const [h] = items(art);
  check(h.fill === '#000000' && h.stroke === 'none' && h.subs?.length === 2 && h.rule === 'evenodd', 'hatch: compound fill with a hole');
}

// DIMENSION: drawn as its block.
{
  const blocks = ['BLOCKS', [[0, 'BLOCK'], [2, '*D1'], [10, 0], [20, 0], [0, 'LINE'], [10, 0], [20, 0], [11, 30], [21, 0], [0, 'ENDBLK']]];
  const art = readDxf(dxf(header(4), blocks, ents([[0, 'DIMENSION'], [2, '*D1'], [10, 0], [20, 0]])));
  check(items(art).length === 1 && art.groups.get(items(art)[0].groups[0]) === 'Dimension', 'dimension: its block');
}

check(isBinaryDxf(new TextEncoder().encode('AutoCAD Binary DXF\r\n\x1a\0')), 'binary DXF is told apart');

// Writing, then reading back.
{
  const corner = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
  const square = { subpaths: [{ nodes: [corner(0, 0), corner(72, 0), corner(72, 72), corner(0, 72)], closed: true }], stroke: '#ff0000', fill: null };
  const k = 0.5523 * 36;
  const circle = { subpaths: [{ closed: true, nodes: [
    { x: 136, y: 36, ix: 136, iy: 36 - k, ox: 136, oy: 36 + k }, { x: 100, y: 72, ix: 100 + k, iy: 72, ox: 100 - k, oy: 72 },
    { x: 64, y: 36, ix: 64, iy: 36 + k, ox: 64, oy: 36 - k }, { x: 100, y: 0, ix: 100 - k, iy: 0, ox: 100 + k, oy: 0 }] }], stroke: null, fill: '#3366cc' };
  const layers = [{ name: 'Shapes', hidden: false, items: [square] }, { name: 'Round/Things', hidden: true, items: [circle] }];
  const board = { x: 0, y: 0, width: 200, height: 72 };
  for (const curves of ['spline', 'polyline']) {
    const bytes = writeDxf(layers, { board, units: 4, curves, tolerance: 0.05 });
    const text = new TextDecoder().decode(bytes);
    check(/AC1015/.test(text) && /\$INSUNITS\r\n 70|\$INSUNITS\r\n70/.test(text), `write ${curves}: version and units`);
    const parsed = parseDxf(text);
    check(parsed.layers.has('Shapes') && parsed.layers.has('Round_Things'), `write ${curves}: layer names cleaned`);
    check(parsed.entities.some((e) => e.type === (curves === 'spline' ? 'SPLINE' : 'LWPOLYLINE')) && parsed.entities.some((e) => e.type === 'HATCH'), `write ${curves}: entities`);
    const back = readDxf(text);
    check(near(back.width, 136, 0.01) && near(back.height, 72, 0.01), `round trip ${curves}: size (${back.width} x ${back.height})`);
    check(back.layers.find((l) => l.name === 'Round_Things')?.visible === false, `round trip ${curves}: hidden layer`);
    const sq = back.layers.find((l) => l.name === 'Shapes').items[0];
    check(sq.closed && sq.nodes.length === 4 && sq.stroke === '#ff0000', `round trip ${curves}: square`);
    const round = back.layers.find((l) => l.name === 'Round_Things').items;
    const outline = round.find((o) => o.fill === 'none'), fill = round.find((o) => o.fill !== 'none');
    check(outline?.stroke === '#3366cc' && fill?.fill === '#3366cc', `round trip ${curves}: colours`);
    check(outline.closed && (curves === 'polyline' || outline.nodes.length === 4), `round trip ${curves}: circle outline`);
    if (curves === 'spline') {
      const n = outline.nodes[0];
      check(near(n.x, 136, 1e-3) && near(n.y, 36, 1e-3) && near(n.oy, 36 + k, 1e-3), 'round trip spline: exact handles');
    }
  }
}

// A single point with a line goes out as the dot it shows.
{
  const { pointDots, showPoint, isPoint, node } = await import('../app/js/geometry.js');
  const o = { nodes: [node(50, 40)], closed: false, stroke: '#000000', strokeWidth: 10, cap: 'butt' };
  check(isPoint(o) && pointDots(o).length === 0, 'point: flat ends from a file show nothing');
  showPoint(o);
  check(o.cap === 'round', 'point: a line given shows it');
  const list = [{ subpaths: [{ nodes: o.nodes, closed: false }], stroke: '#000000', fill: null }, { subpaths: pointDots(o), stroke: null, fill: '#000000' }];
  const art = readDxf(writeDxf([{ name: 'A', hidden: false, items: list }], { board: { x: 0, y: 0, width: 100, height: 100 }, units: 0, curves: 'spline', tolerance: 0.1, hatch: true }));
  const xs = items(art).flatMap((i) => i.nodes.map((n) => n.x));
  check(xs.length > 0 && Math.max(...xs) - Math.min(...xs) > 9.8, 'point: a dot of its weight in DXF');
  const sq = { ...o, cap: 'butt' };
  showPoint(sq, true);
  check(sq.cap === 'square' && pointDots(sq)[0].nodes.length === 4, 'point: flat asked for is a square');
  const line = { ...o, nodes: [node(0, 0), node(5, 0)], cap: 'butt' };
  showPoint(line);
  check(line.cap === 'butt', 'point: a line keeps its flat ends');
}

if (failed) { console.log(`${failed} DXF check(s) failed`); process.exit(1); }
console.log('DXF: all checks passed');
