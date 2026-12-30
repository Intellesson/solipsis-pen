// Windows metafiles (app/extensions/format-emf/emf-file.js): EMF records
// read back as shapes, colours and units; WMF (placeable); pictures; clips;
// writing, then reading back.
// node test/emf.mjs

import { readMetafile, writeEmf, isEmf, isWmf, readDib } from '../app/extensions/format-emf/emf-file.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const MM = 72 / 25.4;

// An EMF from records [type, ...int32s] (or Uint8Array bodies), with a
// header whose reference device is 96 dpi and whose frame is w by h mm.
function emf(records, { w = 100, h = 50 } = {}) {
  const bodies = records.map(([type, ...vals]) => {
    const parts = vals.flatMap((v) => (v instanceof Uint8Array ? [v] : [Int32Array.of(v)]));
    const len = parts.reduce((n, p) => n + ((p.byteLength + 3) & ~3), 0);
    const out = new Uint8Array(8 + len), d = new DataView(out.buffer);
    d.setUint32(0, type, true); d.setUint32(4, 8 + len, true);
    let at = 8;
    for (const p of parts) { out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at); at += (p.byteLength + 3) & ~3; }
    return out;
  });
  bodies.push(Uint8Array.from([14, 0, 0, 0, 20, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 20, 0, 0, 0]));
  const head = new Uint8Array(108), d = new DataView(head.buffer);
  const ints = [1, 108, 0, 0, 0, 0, 0, 0, w * 100 - 1, h * 100 - 1, 0x464D4520, 0x10000, 0, 0, 0, 0, 0, 0, 960, 960, 254, 254, 0, 0, 0, 254000, 254000];
  ints.forEach((v, i) => d.setInt32(i * 4, v, true));
  const all = [head, ...bodies], size = all.reduce((n, b) => n + b.length, 0), out = new Uint8Array(size);
  let at = 0;
  for (const b of all) { out.set(b, at); at += b.length; }
  new DataView(out.buffer).setUint32(48, size, true);
  return out;
}
const PX = 0.75;                                                    // a 96 dpi pixel in points
const items = (art) => art.layers[0].items;

// Sniffing and the board from the frame.
{
  const b = emf([]);
  check(isEmf(b) && !isWmf(b), 'sniff: EMF');
  const art = readMetafile(b);
  check(near(art.width, 100 * MM) && near(art.height, 50 * MM), 'board: the frame in points');
}

// Lines in pixels (MM_TEXT), a pen's colour and width, y down.
{
  const art = readMetafile(emf([
    [38, 1, 0, 4, 0, 0x0000ff],                                      // CREATEPEN 1: solid, 4 px, red
    [37, 1],                                                          // SELECTOBJECT
    [27, 10, 20], [54, 110, 20], [54, 110, 60],                       // MOVETO, LINETO, LINETO
  ]));
  const [o] = items(art);
  check(items(art).length === 1, 'lines: consecutive LINETOs make one path');
  check(o && o.stroke === '#ff0000' && o.fill === 'none' && near(o.strokeWidth, 4 * PX), 'pen: colour and width');
  check(o && near(o.nodes[0].x, 10 * PX) && near(o.nodes[0].y, 20 * PX) && near(o.nodes[2].y, 60 * PX), 'lines: pixels to points');
}

// A filled ellipse with a brush and the null pen; a rectangle; a polygon.
{
  const art = readMetafile(emf([
    [39, 2, 0, 0x00ff00, 0],                                         // CREATEBRUSHINDIRECT 2: green
    [37, 2], [37, 0x80000008],                                        // brush, NULL_PEN
    [42, 0, 0, 40, 20],                                               // ELLIPSE
    [37, 0x80000007],                                                 // BLACK_PEN
    [43, 50, 0, 90, 30],                                              // RECTANGLE
    [37, 0x80000005],                                                 // NULL_BRUSH
    [3, 0, 0, 0, 0, 3, 0, 0, 10, 0, 10, 10],                          // POLYGON, 3 points
  ]));
  const [e, r, p] = items(art);
  check(e.fill === '#00ff00' && e.stroke === 'none' && e.closed && e.nodes.length === 4, 'ellipse: filled, no pen, four curves');
  const xs = e.nodes.map((n) => n.x), ys = e.nodes.map((n) => n.y);
  check(near(Math.max(...xs), 40 * PX) && near(Math.min(...xs), 0) && near(Math.max(...ys), 20 * PX), 'ellipse: its box');
  check(near(e.nodes[0].ix, e.nodes[0].x) === false || near(e.nodes[0].iy, e.nodes[0].y) === false, 'ellipse: curved');
  check(r.fill === '#00ff00' && r.stroke === '#000000' && r.nodes.length === 4 && near(r.nodes[2].x, 90 * PX), 'rectangle: brush and pen');
  check(p.fill === 'none' && p.stroke === '#000000' && p.closed && p.nodes.length === 3, 'polygon: null brush');
}

// A path bracket with a Bézier, filled and stroked; the fill mode.
{
  const art = readMetafile(emf([
    [39, 1, 0, 0xff0000, 0], [37, 1],                                 // blue brush
    [19, 2],                                                          // WINDING
    [59],                                                             // BEGINPATH
    [27, 0, 0], [5, 0, 0, 0, 0, 3, 10, 0, 20, 10, 20, 20],            // MOVETO, POLYBEZIERTO
    [6, 0, 0, 0, 0, 1, 0, 20],                                        // POLYLINETO
    [61], [60], [63],                                                 // CLOSEFIGURE, ENDPATH, STROKEANDFILLPATH
  ]));
  const [o] = items(art);
  check(items(art).length === 1 && o.fill === '#0000ff' && o.stroke === '#000000' && o.closed, 'path: one shape, filled and stroked');
  check(near(o.nodes[0].ox, 10 * PX) && near(o.nodes[1].ix, 20 * PX) && near(o.nodes[1].iy, 10 * PX), 'path: Bézier handles');
}

// Map modes: MM_HIMETRIC (0.01 mm, y up) with a window origin.
{
  const art = readMetafile(emf([
    [17, 3],                                                          // SETMAPMODE HIMETRIC
    [4, 0, 0, 0, 0, 2, 0, 0, 1000, -2000],                            // POLYLINE (0,0) to (10 mm, -20 mm)
  ]));
  const [o] = items(art);
  check(near(o.nodes[1].x, 10 * MM, 1e-4) && near(o.nodes[1].y, 20 * MM, 1e-4), 'map mode: himetric, y up');
}

// MM_ANISOTROPIC with window and viewport extents, and a world transform.
{
  const f = (v) => { const a = new Float32Array([v]); return new Int32Array(a.buffer)[0]; };
  const art = readMetafile(emf([
    [17, 8], [9, 200, 200], [11, 100, 100],                           // half size
    [35, f(1), f(0), f(0), f(1), f(40), f(0)],                        // SETWORLDTRANSFORM: move 40 right
    [4, 0, 0, 0, 0, 2, 0, 0, 100, 0],
    [33], [36, f(2), f(0), f(0), f(2), f(0), f(0), 2],                // SAVEDC, scale twice (left multiply)
    [4, 0, 0, 0, 0, 2, 0, 0, 100, 0],
    [34, -1],                                                         // RESTOREDC
    [4, 0, 0, 0, 0, 2, 0, 0, 100, 0],
  ]));
  const [a, b, c] = items(art);
  check(near(a.nodes[0].x, 20 * PX) && near(a.nodes[1].x, 70 * PX), 'anisotropic and world transform');
  check(near(b.nodes[1].x, 120 * PX), 'modify world transform, left multiply');
  check(near(c.nodes[1].x, 70 * PX), 'restore the saved state');
}

// Type: the font's face, height, weight and italic, colour and alignment.
{
  const face = new Uint8Array(64);
  [...'Georgia'].forEach((ch, i) => { face[i * 2] = ch.charCodeAt(0); });
  const font = new Uint8Array(92);
  const fd = new DataView(font.buffer);
  fd.setInt32(0, -24, true); fd.setInt32(16, 700, true); font[20] = 1; font.set(face, 28);
  const text = new Uint8Array(new Uint16Array([...'Hi'].map((c) => c.charCodeAt(0))).buffer);
  const art = readMetafile(emf([
    [82, 3, font],                                                    // EXTCREATEFONTINDIRECTW 3
    [37, 3], [24, 0x0000ff], [22, 24 | 6],                            // text colour red, TA_BASELINE | TA_CENTER
    [84, 0, 0, 0, 0, 1, 0, 0, 100, 40, 2, 76, 0, 0, 0, 0, 0, 0, text],
  ]));
  const [t] = items(art);
  check(t?.text && t.text.content === 'Hi' && t.text.family === 'Georgia' && t.text.style === 'Bold Italic', 'type: face and style');
  check(t && near(t.text.size, 24 * PX) && t.fill === '#ff0000' && t.text.align === 'center', 'type: size, colour, alignment');
  check(t && near(t.text.m[4], 100 * PX) && near(t.text.m[5], 40 * PX), 'type: baseline at the reference point');
}

// Clipping: INTERSECTCLIPRECT makes a clip group closed by its clipping path.
{
  const art = readMetafile(emf([
    [33], [30, 0, 0, 20, 20],
    [43, 0, 0, 50, 50],
    [34, -1],
    [43, 60, 0, 80, 20],
  ]));
  const [r, clip, r2] = items(art);
  check(r.groups?.length === 1 && clip.clip && clip.groups[0] === r.groups[0] && !r2.groups, 'clip: a group with its clipping path last');
  check(art.groups.get(r.groups[0]) === 'Clip Group', 'clip: the group\'s name');
}

// Pictures: a 2 by 2 24-bit DIB, bottom-up, stretched.
{
  const bmi = new Uint8Array(40), d = new DataView(bmi.buffer);
  d.setUint32(0, 40, true); d.setInt32(4, 2, true); d.setInt32(8, 2, true); d.setUint16(12, 1, true); d.setUint16(14, 24, true);
  // Rows are 8 bytes (6 padded): bottom row blue, white; top row red, green.
  const bits = Uint8Array.from([255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0]);
  const raw = new Uint8Array(56); raw.set(bmi); raw.set(bits, 40);
  const art = readMetafile(emf([[81, 0, 0, 0, 0, 10, 10, 0, 0, 2, 2, 80, 40, 120, 16, 0, 0x00CC0020, 40, 20, raw]]));
  const [p] = items(art);
  const px = p?.picture;
  check(px && px.width === 2 && px.height === 2, 'picture: size');
  check(px && px.rgba[0] === 255 && px.rgba[1] === 0 && px.rgba[5] === 255 && px.rgba[10] === 255 && px.rgba[3] === 255, 'picture: top row first, BGR to RGB');
  check(p && near(p.m[0], 40 * PX) && near(p.m[3], 20 * PX) && near(p.m[4], 10 * PX), 'picture: placed');
}

// EMF+ comments are skipped and said.
{
  const art = readMetafile(emf([[70, 8, 0x2B464D45, 0], [43, 0, 0, 10, 10]]));
  check(items(art).length === 1 && [...art.warnings].some((w) => /EMF\+/.test(w)), 'EMF+: skipped, with a warning');
  const odd = readMetafile(emf([[118, 0, 0, 0, 0], [118, 0, 0, 0, 0]]));
  check([...odd.warnings].some((w) => /gradient fills.*\(2\)/.test(w)), 'unsupported records counted');
}

// WMF, placeable: the window onto the box, 1440 units an inch.
{
  const words = [];
  const rec = (fn, ...params) => words.push([3 + params.length, fn, params]);
  rec(0x020B, 0, 0);                                                  // SETWINDOWORG
  rec(0x020C, 1000, 2000);                                            // SETWINDOWEXT y, x
  rec(0x02FC, 0, 0x00ff, 0, 0);                                        // CREATEBRUSHINDIRECT: solid red (colour as two words)
  rec(0x012D, 0);                                                     // SELECTOBJECT 0
  rec(0x041B, 500, 1000, 0, 0);                                       // RECTANGLE bottom, right, top, left
  const body = [];
  for (const [n, fn, params] of words) body.push(n & 0xffff, n >> 16, fn, ...params);
  body.push(3, 0, 0);
  const std = [1, 9, 0x300, 0, 0, 1, 0, 0, 0];
  const total = std.length + body.length;
  std[3] = total & 0xffff; std[4] = total >> 16;
  const head = new Uint8Array(22), hd = new DataView(head.buffer);
  hd.setUint32(0, 0x9AC6CDD7, true); hd.setInt16(10, 1440, true); hd.setInt16(12, 720, true); hd.setUint16(14, 1440, true);
  const b = new Uint8Array(22 + total * 2);
  b.set(head); b.set(new Uint8Array(Int16Array.from([...std, ...body]).buffer), 22);
  check(isWmf(b) && !isEmf(b), 'sniff: placeable WMF');
  const art = readMetafile(b);
  check(art.kind === 'wmf' && near(art.width, 72) && near(art.height, 36), 'WMF: the placeable box, an inch wide');
  const [r] = items(art);
  check(r && r.fill === '#ff0000' && near(r.nodes[2].x, 36) && near(r.nodes[2].y, 18), 'WMF: window mapped onto the box');
}

// A DIB with a colour table: 1 bit, two colours.
{
  const b = new Uint8Array(40 + 8 + 4), d = new DataView(b.buffer);
  d.setUint32(0, 40, true); d.setInt32(4, 3, true); d.setInt32(8, -1, true); d.setUint16(12, 1, true); d.setUint16(14, 1, true);
  b.set([0, 0, 0, 0, 255, 255, 255, 0], 40); b[48] = 0b10100000;
  const pic = readDib(b, 0, 48, 48, 4);
  check(pic && pic.rgba[0] === 255 && pic.rgba[4] === 0 && pic.rgba[8] === 255, 'DIB: 1 bit with a palette, top-down');
}

// Writing, then reading back: shapes, colours, units, clips and pictures.
{
  const N = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
  const curve = { x: 100, y: 20, ix: 100, iy: 50, ox: 100, oy: 20 };
  const board = { x: 10, y: 10, width: 300, height: 200 };
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]);
  const bytes = writeEmf([
    { subpaths: [{ nodes: [N(20, 20), N(120, 20), N(120, 80)], closed: true }], fill: '#123456', stroke: '#abcdef', strokeWidth: 2.5, cap: 'round', join: 'bevel', rule: 'nonzero' },
    { subpaths: [{ nodes: [{ ...N(20, 120), ox: 50, oy: 90 }, { ...curve, x: 150, y: 150, ix: 120, iy: 180 }], closed: false }], fill: null, stroke: '#ff0000', strokeWidth: 1, dash: [4, 2] },
    { subpaths: [{ nodes: [N(200, 20), N(260, 20), N(260, 60), N(200, 60)], closed: true }], fill: '#00ff00', stroke: null, rule: 'evenodd',
      clips: [[{ nodes: [N(210, 10), N(250, 10), N(250, 100), N(210, 100)], closed: true }]] },
    { picture: { width: 2, height: 1, rgba }, m: [40, 0, 0, 20, 30, 150] },
  ], { board });
  check(isEmf(bytes) && new DataView(bytes.buffer).getUint32(48, true) === bytes.length, 'write: an EMF, nBytes right');
  const art = readMetafile(bytes);
  check(near(art.width, 300, 0.02) && near(art.height, 200, 0.02), 'round trip: board size');
  const [a, b, c, clip, p] = items(art);
  check(a.fill === '#123456' && a.stroke === '#abcdef' && near(a.strokeWidth, 2.5) && a.join === 'bevel' && a.cap === 'round', 'round trip: paint and pen');
  check(near(a.nodes[0].x, 10) && near(a.nodes[0].y, 10) && near(a.nodes[2].x, 110) && near(a.nodes[2].y, 70) && a.closed, 'round trip: points from the board');
  check(b.fill === 'none' && b.stroke === '#ff0000' && !b.closed && near(b.nodes[0].ox, 40) && near(b.nodes[1].ix, 110) && near(b.dash?.[0], 4), 'round trip: curve and dashes');
  check(c.fill === '#00ff00' && c.stroke === 'none' && c.groups?.length === 1 && clip?.clip && near(clip.nodes[1].x, 240), 'round trip: clip group');
  check(p?.picture && p.picture.width === 2 && p.picture.rgba[0] === 255 && p.picture.rgba[5] === 255 && p.picture.rgba[4] === 127, 'round trip: picture, see-through over white');
  check(p && near(p.m[0], 40, 1e-3) && near(p.m[3], 20, 1e-3) && near(p.m[4], 20, 1e-3) && near(p.m[5], 140, 1e-3), 'round trip: picture placed');
}

if (failed) { console.log(`${failed} EMF check(s) failed`); process.exit(1); }
console.log('EMF: all checks passed');
