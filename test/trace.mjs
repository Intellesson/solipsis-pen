// Checks Image Trace's tracer (app/js/trace-core.js) on pictures drawn
// here: flat shapes must come back within a few percent of the pixels, every
// opaque pixel must be painted (no gaps) in both methods, the same picture must
// trace the same way twice, and the settings must do what they say.
// Run: node --no-warnings test/trace.mjs   (add "time" to print timings)

import { traceImage, presetSettings, cleanTrace, reversedNodes } from '../app/js/trace-core.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) pass++;
  else { fail++; console.log('FAIL', name, extra); }
};
const timing = process.argv.includes('time');

// ---------- pictures ----------

// A picture painted by colourAt(x, y) -> [r, g, b, a], 4x4 supersampled so
// edges are anti-aliased as a real picture's are.
function picture(w, h, colourAt, ss = 4) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const acc = [0, 0, 0, 0];
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
        const c = colourAt(x + (i + 0.5) / ss, y + (j + 0.5) / ss);
        for (let k = 0; k < 3; k++) acc[k] += c[k] * c[3];
        acc[3] += c[3];
      }
      const p = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) px[p + k] = acc[3] ? acc[k] / acc[3] : 0;
      px[p + 3] = (acc[3] / (ss * ss)) * 255;
    }
  }
  return px;
}

const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const inTri = (x, y, [ax, ay], [bx, by], [cx, cy]) => {
  const s = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = s(ax, ay, bx, by, x, y), d2 = s(bx, by, cx, cy, x, y), d3 = s(cx, cy, ax, ay, x, y);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

// Flat-colour art: a few shapes in four colours on white.
const flat = (w, h) => (x, y) => {
  if (inCircle(x, y, w * 0.3, h * 0.35, w * 0.18)) return inCircle(x, y, w * 0.3, h * 0.35, w * 0.08) ? [255, 255, 255, 1] : [220, 30, 40, 1];
  if (x > w * 0.55 && x < w * 0.9 && y > h * 0.15 && y < h * 0.5) return [30, 90, 200, 1];
  if (inTri(x, y, [w * 0.2, h * 0.9], [w * 0.5, h * 0.55], [w * 0.8, h * 0.9])) return [20, 20, 20, 1];
  return [255, 255, 255, 1];
};

// Something like a photo: smooth colour fields, soft blobs and grain.
function photo(w, h) {
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const grain = new Float32Array(w * h).map(() => (rand() - 0.5) * 24);
  return (x, y) => {
    const u = x / w, v = y / h, g = grain[Math.min(h - 1, Math.floor(y)) * w + Math.min(w - 1, Math.floor(x))];
    let r = 120 + 100 * Math.sin(u * 5 + v * 2), gg = 110 + 90 * Math.cos(v * 6 - u), b = 140 + 80 * Math.sin((u + v) * 4);
    const blob = Math.exp(-(((u - 0.6) ** 2 + (v - 0.4) ** 2) / 0.02));
    r = r * (1 - blob) + 250 * blob; gg = gg * (1 - blob) + 210 * blob; b = b * (1 - blob) + 60 * blob;
    return [r + g, gg + g, b + g, 1];
  };
}

// ---------- drawing a result back ----------

// The curve as a polygon, curves cut into short lines.
function polygon(nodes) {
  const n = nodes.length / 6, pts = [];
  for (let i = 0; i < n; i++) {
    const a = i * 6, b = ((i + 1) % n) * 6;
    const [x0, y0, ox, oy] = [nodes[a], nodes[a + 1], nodes[a + 4], nodes[a + 5]];
    const [ix, iy, x1, y1] = [nodes[b + 2], nodes[b + 3], nodes[b], nodes[b + 1]];
    pts.push([x0, y0]);
    if (ox === x0 && oy === y0 && ix === x1 && iy === y1) continue;
    for (let k = 1; k < 12; k++) {
      const t = k / 12, s = 1 - t;
      pts.push([s * s * s * x0 + 3 * s * s * t * ox + 3 * s * t * t * ix + t * t * t * x1, s * s * s * y0 + 3 * s * s * t * oy + 3 * s * t * t * iy + t * t * t * y1]);
    }
  }
  return pts;
}

// Paints each layer's shape (nonzero, sampled at pixel centres) into an RGBA
// buffer, bottom first. lists picks 'over' or 'abut'. covered counts how many
// shapes painted each pixel.
function draw(result, which) {
  const { width: w, height: h } = result, out = new Uint8ClampedArray(w * h * 4), covered = new Uint8Array(w * h);
  for (const layer of result.layers) {
    const rgb = [1, 3, 5].map((i) => parseInt(layer.color.slice(i, i + 2), 16));
    const edges = [];
    for (const c of layer[which]) {
      const pts = polygon(c < 0 ? reversedNodes(result.curves[~c].nodes) : result.curves[c].nodes);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if (a[1] !== b[1]) edges.push(a[1] < b[1] ? [a[0], a[1], b[0], b[1], 1] : [b[0], b[1], a[0], a[1], -1]);
      }
    }
    // Edges by the first row they cross, so each row looks only at its own.
    const rows = Array.from({ length: h }, () => []);
    for (const e of edges) {
      const from = Math.max(0, Math.ceil(e[1] - 0.5)), to = Math.min(h - 1, Math.ceil(e[3] - 0.5) - 1);
      for (let y = from; y <= to; y++) rows[y].push(e);
    }
    for (let y = 0; y < h; y++) {
      const sy = y + 0.5, xs = [];
      for (const [x0, y0, x1, y1, dir] of rows[y]) if (sy >= y0 && sy < y1) xs.push([x0 + ((sy - y0) / (y1 - y0)) * (x1 - x0), dir]);
      xs.sort((a, b) => a[0] - b[0]);
      // Spans where the winding number isn't zero.
      const spans = [];
      for (let k = 0, wind = 0; k < xs.length; k++) {
        const was = wind;
        wind += xs[k][1];
        if (!was && wind) spans.push(xs[k][0]);
        else if (was && !wind) spans.push(xs[k][0]);
      }
      for (let k = 0; k + 1 < spans.length; k += 2) {
        for (let x = Math.max(0, Math.ceil(spans[k] - 0.5)); x < Math.min(w, Math.ceil(spans[k + 1] - 0.5)); x++) {
          const p = (y * w + x) * 4;
          out[p] = rgb[0]; out[p + 1] = rgb[1]; out[p + 2] = rgb[2]; out[p + 3] = 255;
          covered[y * w + x]++;
        }
      }
    }
  }
  return { out, covered };
}

// The share of opaque source pixels the drawing matches within tol per channel.
function match(src, out, tol = 48) {
  let same = 0, all = 0;
  for (let p = 0; p < src.length; p += 4) {
    if (src[p + 3] < 128) continue;
    all++;
    if (out[p + 3] && Math.abs(src[p] - out[p]) <= tol && Math.abs(src[p + 1] - out[p + 1]) <= tol && Math.abs(src[p + 2] - out[p + 2]) <= tol) same++;
  }
  return same / all;
}
const gaps = (src, covered) => {
  let n = 0;
  for (let i = 0; i < covered.length; i++) if (src[i * 4 + 3] >= 128 && !covered[i]) n++;
  return n;
};

// ---------- the checks ----------

const W = 400, H = 300;
const art = picture(W, H, flat(W, H));
const six = { ...presetSettings('6colors'), noise: 4 };
const r6 = traceImage(art, W, H, six);
const over = draw(r6, 'over'), abut = draw(r6, 'abut');
const m6 = match(art, over.out);
ok(m6 > 0.97, 'flat art traced in colour matches the source', m6);
ok(Math.abs(match(art, abut.out) - m6) < 0.01, 'abutting looks like overlapping', match(art, abut.out));
ok(gaps(art, over.covered) === 0, 'overlapping leaves no pixel unpainted', gaps(art, over.covered));
ok(gaps(art, abut.covered) === 0, 'abutting leaves no pixel unpainted', gaps(art, abut.covered));
let twice = 0;
for (let i = 0; i < abut.covered.length; i++) if (abut.covered[i] > 1) twice++;
ok(twice < W * H * 0.005, 'abutting shapes hardly overlap', twice);
const colours = r6.layers.map((l) => l.color);
ok(colours.includes('#ffffff') && colours.includes('#dc1e28') && colours.includes('#1e5ac8') && colours.includes('#141414'), 'the palette finds the exact colours', colours);
ok(r6.layers[r6.layers.length - 1].color === '#141414', 'darkest on top', colours);
ok(JSON.stringify(traceImage(art, W, H, six).curves.map((c) => c.d)) === JSON.stringify(r6.curves.map((c) => c.d)), 'the same picture traces the same way twice');

// Abutting shares edges: every curve used as a hole in one colour is an outline of the next.
const shared = r6.layers.every((l, i) => i === r6.layers.length - 1 || l.abut.filter((c) => c < 0).every((c) => r6.layers[i + 1].over.includes(~c)));
ok(shared, 'abutting holes are the next colour\'s own curves');

// Black and white.
const bw = traceImage(art, W, H, presetSettings('default'));
ok(bw.layers.length === 2 && bw.layers[0].color === '#ffffff' && bw.layers[1].color === '#000000', 'black and white gives white then black', bw.layers.map((l) => l.color));
const bwDraw = draw(bw, 'over').out;
let bwRight = 0, bwAll = 0;
for (let p = 0; p < art.length; p += 4) {
  const dark = 0.2126 * art[p] + 0.7152 * art[p + 1] + 0.0722 * art[p + 2] < 128;
  bwAll++;
  if ((bwDraw[p] === 0) === dark) bwRight++;
}
ok(bwRight / bwAll > 0.98, 'black and white follows the threshold', bwRight / bwAll);
const greys = picture(256, 64, (x) => [x, x, x, 1], 1);
const area = (r) => draw(r, 'over').out.reduce((n, v, i) => n + (i % 4 === 0 && v === 0 ? 1 : 0), 0);
const sil = traceImage(greys, 256, 64, presetSettings('silhouettes')), half = traceImage(greys, 256, 64, presetSettings('default'));
ok(Math.abs(area(half) / 64 - 128) <= 1 && Math.abs(area(sil) / 64 - 230) <= 1, 'the threshold says where black stops', [area(half) / 64, area(sil) / 64]);
const iw = traceImage(art, W, H, { ...presetSettings('default'), ignoreWhite: true });
ok(iw.layers.length === 1 && iw.layers[0].color === '#000000', 'Ignore White leaves white out', iw.layers.map((l) => l.color));

// Transparency: a disc on nothing.
const disc = picture(200, 200, (x, y) => (inCircle(x, y, 100, 100, 70) ? [0, 120, 60, 1] : [0, 0, 0, 0]));
const rd = traceImage(disc, 200, 200, presetSettings('3colors'));
const dd = draw(rd, 'over');
let outside = 0;
for (let i = 0; i < 200 * 200; i++) if (disc[i * 4 + 3] < 128 && dd.covered[i]) outside++;
ok(rd.layers.length === 1 && outside < 200, 'transparent pixels are not traced', [rd.layers.length, outside]);
const discCurve = rd.curves[rd.layers[0].over[0]].nodes;
ok(rd.layers[0].over.length === 1 && discCurve.length / 6 <= 16, 'a circle comes back as one smooth curve of few anchors', discCurve.length / 6);

// Noise: specks merge into their surroundings.
const specks = picture(200, 200, (x, y) => ((Math.floor(x) % 20 < 2 && Math.floor(y) % 20 < 2) || inCircle(x, y, 100, 100, 40) ? [0, 0, 0, 1] : [255, 255, 255, 1]), 1);
const quiet = traceImage(specks, 200, 200, { ...presetSettings('default'), noise: 5 });
const loud = traceImage(specks, 200, 200, { ...presetSettings('default'), noise: 1 });
ok(quiet.layers[1].over.length === 1 && loud.layers[1].over.length > 50, 'Noise drops specks smaller than it', [quiet.layers[1].over.length, loud.layers[1].over.length]);

// Corners and Paths.
const square = picture(200, 200, (x, y) => (x > 50 && x < 150 && y > 50 && y < 150 ? [0, 0, 0, 1] : [255, 255, 255, 1]));
const sq = traceImage(square, 200, 200, presetSettings('default'));
const sqNodes = sq.curves[sq.layers[1].over[0]].nodes;
ok(sqNodes.length / 6 === 4, 'a square comes back as four corners', sqNodes.length / 6);
const rounded = traceImage(art, W, H, { ...presetSettings('default'), corners: 0 });
const sharp = traceImage(art, W, H, { ...presetSettings('default'), corners: 100 });
const lines = (r) => r.curves.reduce((n, c) => { let k = 0; for (let i = 0; i < c.nodes.length; i += 6) if (c.nodes[i] === c.nodes[i + 2] && c.nodes[i + 1] === c.nodes[i + 3]) k++; return n + k; }, 0);
ok(lines(sharp) > lines(rounded), 'more Corners gives more corner anchors', [lines(sharp), lines(rounded)]);
const loose = traceImage(art, W, H, { ...presetSettings('default'), paths: 0 }), tight = traceImage(art, W, H, { ...presetSettings('default'), paths: 100 });
ok(tight.counts.abutting.anchors > loose.counts.abutting.anchors, 'more Paths gives a tighter fit with more anchors', [tight.counts.abutting.anchors, loose.counts.abutting.anchors]);

// Snap Curves To Lines straightens a nearly straight edge.
const tilted = picture(200, 200, (x, y) => (y > 60 + x * 0.03 && y < 140 && x > 40 && x < 160 ? [0, 0, 0, 1] : [255, 255, 255, 1]));
const snapped = traceImage(tilted, 200, 200, { ...presetSettings('default'), snap: true }), free = traceImage(tilted, 200, 200, presetSettings('default'));
const flatTop = (r) => { const nd = r.curves[r.layers[1].over[0]].nodes; const ys = []; for (let i = 0; i < nd.length; i += 6) ys.push(nd[i + 1]); return ys.filter((y) => y < 100); };
ok(new Set(flatTop(snapped)).size === 1, 'Snap Curves To Lines levels a slightly tilted edge', flatTop(snapped));
ok(new Set(flatTop(free)).size > 1 || flatTop(free).length !== flatTop(snapped).length, 'without it the tilt stays', flatTop(free));

// Greys.
const ramp = picture(256, 64, (x) => [x, x, x, 1], 1);
const g8 = traceImage(ramp, 256, 64, { ...presetSettings('grays'), grays: 8 });
ok(g8.layers.length === 8, 'eight greys give eight layers', g8.layers.length);
ok(g8.layers.every((l, i) => i === 0 || parseInt(l.color.slice(1, 3), 16) < parseInt(g8.layers[i - 1].color.slice(1, 3), 16)), 'greys stack light to dark', g8.layers.map((l) => l.color));

// Settings are cleaned.
const c = cleanTrace({ mode: 'nonsense', colors: 1000, threshold: -5, view: 'x', preset: 'hifi' });
ok(c.mode === 'bw' && c.colors === 64 && c.threshold === 0 && c.view === 'result' && c.preset === 'hifi', 'settings from a file are made valid', c);

// ---------- speed ----------

const big = picture(1000, 1000, flat(1000, 1000), 2);
let t = Date.now();
const bigBw = traceImage(big, 1000, 1000, presetSettings('default'));
const tBw = Date.now() - t;
ok(tBw < 1000, '1000 x 1000 black and white in under a second', tBw);
const pic = picture(1000, 1000, photo(1000, 1000), 1);
t = Date.now();
const p16 = traceImage(pic, 1000, 1000, presetSettings('16colors'));
const t16 = Date.now() - t;
ok(t16 < 3000, '1000 x 1000 photo in 16 colours within 3 seconds', t16);
const p16draw = draw(p16, 'abut');
ok(gaps(pic, p16draw.covered) === 0, 'the photo has no gaps when abutting', gaps(pic, p16draw.covered));
if (timing) {
  t = Date.now();
  const hf = traceImage(pic, 1000, 1000, presetSettings('hifi'));
  console.log(`bw ${tBw} ms (${bigBw.counts.abutting.anchors} anchors), 16 colours ${t16} ms (${p16.counts.abutting.paths} paths, ${p16.counts.abutting.anchors} anchors), high fidelity ${Date.now() - t} ms (${hf.counts.abutting.paths} paths)`);
}

console.log(`pass ${pass} fail ${fail}`);
process.exitCode = fail ? 1 : 0;
