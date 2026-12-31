// What the Burn Ward shows: lines and shapes in the colours of a bismuth
// crystal, each growing somewhere at random, drifting and fading away again,
// on black. Every one is drawn afresh each frame, so nothing is left behind
// and nothing stays where it was. The mouse moving, a press or a key ends it:
// asking for a window is this page's one way to say so (electron/burn-ward.js).

const canvas = document.querySelector('canvas'), g = canvas.getContext('2d', { alpha: false });
const COLOURS = ['#f2c35b', '#ff9a5c', '#e65a8c', '#c45be8', '#8f5cf0', '#4a7cf0', '#35c6d4', '#4fe0a8'];
const rnd = (a, b) => a + Math.random() * (b - a), pick = (list) => list[Math.floor(Math.random() * list.length)];
const TAU = Math.PI * 2, HOW_MANY = 16, FPS = 20;
let W = 0, H = 0;
function size() {
  // Half as fine as the screen, and few frames: other programs need the graphics card meanwhile.
  const k = (devicePixelRatio || 1) / 2;
  W = innerWidth; H = innerHeight;
  canvas.width = Math.round(W * k); canvas.height = Math.round(H * k);
  g.setTransform(k, 0, 0, k, 0, 0);
}
addEventListener('resize', size);
size();

// Shapes as lists of points about 0, 0, in a size of 1.
const spiral = () => {   // a hopper crystal's stairs: a square spiral, its steps a little uneven
  const pts = [[0, 0]], n = Math.floor(rnd(9, 20)), hand = pick([1, -1]);
  let x = 0, y = 0, d = 0;
  for (let i = 0; i < n; i++) {
    const l = (Math.floor(i / 2) + 1) * rnd(0.9, 1.1);
    x += [1, 0, -1, 0][d] * l; y += [0, 1, 0, -1][d] * l * hand;
    pts.push([x, y]);
    d = (d + 1) % 4;
  }
  const m = Math.max(...pts.flat().map(Math.abs));
  return pts.map(([a, b]) => [a / m, b / m]);
};
const polygon = (n) => Array.from({ length: n + 1 }, (_, i) => [Math.cos((i / n) * TAU), Math.sin((i / n) * TAU)]);
const zigzag = () => {   // straight runs at right angles and halves of them
  const pts = [[0, 0]];
  let x = 0, y = 0, a = pick([0, 1, 2, 3, 4, 5, 6, 7]);
  for (let i = 0; i < rnd(4, 10); i++) { const l = rnd(0.2, 0.7); x += Math.cos((a * TAU) / 8) * l; y += Math.sin((a * TAU) / 8) * l; pts.push([x, y]); a += pick([-2, -1, 1, 2]); }
  return pts;
};
const line = () => { const a = pick([0, 1, 2, 3]) * (TAU / 8); return [[-1.6 * Math.cos(a), -1.6 * Math.sin(a)], [1.6 * Math.cos(a), 1.6 * Math.sin(a)]]; };
const KINDS = [
  () => ({ paths: [spiral()], width: rnd(2, 7) }),
  () => { const p = polygon(4).map(([x, y]) => [x * Math.SQRT2 * 0.7, y * Math.SQRT2 * 0.7]), n = Math.floor(rnd(3, 8)); return { paths: Array.from({ length: n }, (_, i) => p.map(([x, y]) => [x * (1 - i / n) + i * 0.02, y * (1 - i / n) - i * 0.02])), width: rnd(1.5, 5), turn: TAU / 8 }; },
  () => { const n = pick([3, 5, 6, 8]), p = polygon(n), k = Math.floor(rnd(1, 5)); return { paths: Array.from({ length: k }, (_, i) => p.map(([x, y]) => [x * (1 - i * 0.18), y * (1 - i * 0.18)])), width: rnd(1.5, 6) }; },
  () => ({ paths: [polygon(pick([3, 4, 6]))], width: 1.5, filled: true }),
  () => ({ paths: [zigzag()], width: rnd(2, 6) }),
  () => { const l = line(), n = Math.floor(rnd(1, 7)), dx = rnd(0.04, 0.12); return { paths: Array.from({ length: n }, (_, i) => l.map(([x, y]) => [x + i * dx, y - i * dx])), width: rnd(1, 4) }; },
];

function born(now, young) {
  const s = pick(KINDS)(), life = rnd(7000, 15000), first = Math.floor(rnd(0, COLOURS.length)), step = pick([1, 1, 2, -1]);
  const lengths = s.paths.map((p) => p.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0));
  return {
    ...s, lengths, life, start: now - (young ? rnd(0, life * 0.6) : 0),
    x: rnd(-0.05, 1.05), y: rnd(-0.05, 1.05), vx: rnd(-14, 14), vy: rnd(-14, 14),
    size: Math.min(W, H) * rnd(0.05, 0.3), turn: (s.turn || 0) + pick([0, 0, 1, 2, 3]) * (TAU / 8), spin: rnd(-0.05, 0.05),
    colours: Array.from({ length: 4 }, (_, i) => COLOURS[(first + i * step + COLOURS.length * 4) % COLOURS.length]),
  };
}

function draw(s, now) {
  const t = (now - s.start) / s.life, secs = (now - s.start) / 1000;
  const grow = Math.min(1, t / 0.45), ease = 1 - (1 - grow) ** 3, show = Math.min(1, t / 0.08) * Math.min(1, (1 - t) / 0.3);
  g.save();
  g.translate(s.x * W + s.vx * secs, s.y * H + s.vy * secs);
  g.rotate(s.turn + s.spin * secs);
  // The sheen moves over the shape as it lives.
  const slide = Math.sin(secs * 0.5) * 0.5, ramp = g.createLinearGradient((-1 + slide) * s.size, -s.size, (1 + slide) * s.size, s.size);
  s.colours.forEach((c, i) => ramp.addColorStop(i / (s.colours.length - 1), c));
  g.strokeStyle = g.fillStyle = ramp;
  g.lineWidth = s.width;
  g.lineJoin = 'miter';
  g.lineCap = 'square';
  s.paths.forEach((p, i) => {
    const path = new Path2D();
    p.forEach(([x, y], j) => (j ? path.lineTo(x * s.size, y * s.size) : path.moveTo(x * s.size, y * s.size)));
    if (s.filled) { g.globalAlpha = show * ease * 0.4; g.fill(path); }
    const l = s.lengths[i] * s.size;
    g.globalAlpha = show * 0.9;
    g.setLineDash([l * ease, l + 1]);
    g.stroke(path);
  });
  g.restore();
}

let shapes = Array.from({ length: HOW_MANY }, () => born(performance.now(), true)), drawn = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (now - drawn < 1000 / FPS - 2) return;
  drawn = now;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  shapes = shapes.map((s) => (now - s.start > s.life ? born(now) : s));
  for (const s of shapes) draw(s, now);
}
requestAnimationFrame(frame);

// Ending it. The first place the mouse is said to be is where it already was.
let from = null, over = false;
const end = () => { if (!over) { over = true; window.open('about:blank'); } };
addEventListener('pointermove', (e) => { from ||= [e.screenX, e.screenY]; if (Math.hypot(e.screenX - from[0], e.screenY - from[1]) > 3) end(); });
for (const ev of ['pointerdown', 'wheel', 'keydown']) addEventListener(ev, end);
