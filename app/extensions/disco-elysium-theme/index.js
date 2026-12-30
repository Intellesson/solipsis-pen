// The Martinaise theme (once called Disco Elysium; its id stays, so the choice
// is kept). The colours are a list; what each part means is at the top of
// skin.js in the Themes extension.
//
// Behind the artwork, in place of the brushwork pattern: watercolour. A still
// wash with paper grain, and a few splashes that bloom, drift and fade, each
// coming back somewhere else. Everything is painted once, on small canvases,
// the first time the theme is put on; after that only CSS moves opacity and
// transform (martinaise.css), which the compositor does on its own.

import { addTheme } from '/ext/themes/index.js';
import { numbers } from '/ext/themes/patterns.js';

const INK = {
  soot: '#1c1411', earth: '#2b211c', teal: '#5f7f78', deep: '#3f807c', rust: '#d9532a',
  ochre: '#e08a2c', nicotine: '#d9c469', blood: '#7d2b1b',
};
// The splashes' paints, the quiet ones more often.
const SPRITES = [
  [INK.teal, 11], [INK.soot, 23], [INK.deep, 31], [INK.rust, 47], [INK.blood, 53], [INK.teal, 61], [INK.nicotine, 71], [INK.ochre, 83], [INK.earth, 97],
];
const COUNT = 8;

const see = (hex, a) => hex + Math.round(Math.min(1, Math.max(0, a)) * 255).toString(16).padStart(2, '0');

// A ring of points, each with how far it may wander.
function ring(x, y, rad, n, r) {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return [x + Math.cos(t) * rad, y + Math.sin(t) * rad, 0.25 + r() * 0.75];
  });
}
// The wet edge: each side split at a midpoint pushed out at random, again and again.
function deform(pts, depth, r, push = 0.45) {
  const g = () => (r() + r() + r() - 1.5) / 1.5;
  for (let d = 0; d < depth; d++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay, av] = pts[i], [bx, by, bv] = pts[(i + 1) % pts.length];
      const len = Math.hypot(bx - ax, by - ay), v = (av + bv) / 2;
      out.push(pts[i], [(ax + bx) / 2 + g() * len * v * push, (ay + by) / 2 + g() * len * v * push, v * (0.6 + r() * 0.7)]);
    }
    pts = out;
  }
  return pts;
}
function trace(g, pts) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
}
// A pool of paint: many thin glazes, each edge darker where the pigment gathers.
function pool(g, x, y, rad, colour, r, { layers = 34, alpha = 0.035, rim = 0.05, wild = 1.1 } = {}) {
  const base = deform(ring(x, y, rad, 5 + Math.floor(r() * 4), r), 3, r, wild);
  g.lineWidth = Math.max(0.6, rad / 120);
  for (let i = 0; i < layers; i++) {
    const shape = deform(base, 3, r);
    trace(g, shape);
    g.fillStyle = see(colour, alpha);
    g.fill();
    if (rim) { g.strokeStyle = see(colour, rim); g.stroke(); }
  }
}

function canvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return [cv, cv.getContext('2d')];
}
const url = (cv) => cv.toDataURL('image/png');   // PNG: a tenth of WebP's time to make

function splash(colour, seed) {
  const S = 300, r = numbers(seed), [cv, g] = canvas(S, S), c = S / 2;
  // Thrown, not placed: the whole splash leans one way and is stretched along it.
  const lean = r() * Math.PI * 2, stretch = 1.15 + r() * 0.55;
  g.translate(c, c); g.rotate(lean); g.scale(stretch, 1 / Math.sqrt(stretch)); g.translate(-c, -c);
  // A few pours bleeding into each other, the first the biggest.
  const pours = 2 + Math.floor(r() * 3);
  for (let i = 0; i < pours; i++) {
    const far = i ? S * (0.06 + r() * 0.12) : 0, t = r() * Math.PI * 2;
    pool(g, c + Math.cos(t) * far, c + Math.sin(t) * far, S * (i ? 0.06 + r() * 0.08 : 0.15 + r() * 0.05), colour, r, { layers: i ? 14 : 22, alpha: i ? 0.055 : 0.05, rim: 0.07 });
  }
  // A backrun: a paler flower where water crept back in.
  g.globalCompositeOperation = 'destination-out';
  pool(g, c + (r() - 0.5) * S * 0.14, c + (r() - 0.5) * S * 0.14, S * (0.05 + r() * 0.05), '#000000', r, { layers: 10, alpha: 0.05, rim: 0, wild: 1.4 });
  g.globalCompositeOperation = 'source-over';
  // The fling: drops getting smaller along the way it was thrown, then strays.
  const way = (r() < 0.5 ? 0 : Math.PI) + (r() - 0.5) * 0.6;
  for (let i = 0, n = 4 + Math.floor(r() * 5), d = S * 0.2; i < n; i++) {
    d += S * (0.025 + r() * 0.035);
    const size = Math.max(1.2, S * 0.03 * (1 - i / n) * (0.6 + r() * 0.6)), side = (r() - 0.5) * S * 0.04;
    pool(g, c + Math.cos(way) * d - Math.sin(way) * side, c + Math.sin(way) * d + Math.cos(way) * side, size, colour, r, { layers: 8, alpha: 0.1, rim: 0.1, wild: 0.6 });
  }
  for (let i = 0, n = 6 + Math.floor(r() * 10); i < n; i++) {
    const t = r() * Math.PI * 2, d = S * (0.2 + r() * 0.24), size = 1 + r() ** 3 * 6;
    pool(g, c + Math.cos(t) * d, c + Math.sin(t) * d, size, colour, r, { layers: 6, alpha: 0.13, rim: 0.1, wild: 0.6 });
  }
  // Soaked into the paper: a soft copy under a fainter sharp one.
  const [out, o] = canvas(S, S);
  o.filter = 'blur(1.5px)';
  o.drawImage(cv, 0, 0);
  o.filter = 'none';
  o.globalAlpha = 0.6;
  o.drawImage(cv, 0, 0);
  return url(out);
}

// The still wash under everything: big pools with no edges to speak of,
// painted small, blurred, and stretched over the stage.
function wash() {
  const r = numbers(5), W = 480, H = 270, [wet, w] = canvas(W, H), [cv, g] = canvas(W, H);
  const paints = [INK.earth, INK.teal, INK.deep, INK.soot, INK.teal, INK.blood, INK.earth, INK.deep, INK.soot];
  paints.forEach((p, i) => pool(w, r() * W, r() * H, 50 + r() * 80, p, r, { layers: 12, alpha: p === INK.blood ? 0.022 : 0.04, rim: i % 3 ? 0 : 0.045, wild: 1.5 }));
  g.filter = 'blur(5px)';
  g.drawImage(wet, 0, 0);
  g.filter = 'none';
  g.globalAlpha = 0.5;
  g.drawImage(wet, 0, 0);   // a little of the edge kept, as paper keeps a tide line
  return url(cv);
}
// Cold-pressed paper.
function grain() {
  const r = numbers(9), [cv, g] = canvas(160, 160);
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = r() < 0.5 ? see('#000000', 0.04 + r() * 0.07) : see('#eadfc4', 0.02 + r() * 0.04);
    g.fillRect(Math.floor(r() * 160), Math.floor(r() * 160), 1 + Math.floor(r() * 2), 1);
  }
  return url(cv);
}

// Painted once, the first time the theme is worn, a piece at a time when the
// window is idle, so starting never stalls; the layers take each piece as it
// comes.
const art = { wash: null, grain: null, sprites: [], done: false };
const heard = new Set();
const idle = () => new Promise((go) => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 500 }) : setTimeout(go, 40)));
let painting = null;
function paint() {
  painting ||= (async () => {
    const tell = () => heard.forEach((fn) => fn());
    await idle();
    art.grain = grain();
    art.wash = wash();
    tell();
    for (const [colour, seed] of SPRITES) {
      await idle();
      art.sprites.push(splash(colour, seed));
      tell();
    }
    art.done = true;
  })().catch((err) => console.error('Martinaise: the watercolour failed to paint', err));
  return painting;
}

// Somewhere new for a splash, each time it has faded out. One already under
// way when the theme goes on starts part way through; one that arrives later
// waits a moment and fades in from nothing.
function place(el, sprites, first, under) {
  const r = Math.random, set = (k, v) => el.style.setProperty(k, v);
  set('--x', `${(r() * 104 - 2).toFixed(1)}%`);
  set('--y', `${(r() * 104 - 2).toFixed(1)}%`);
  set('--size', `${(16 + r() * 26).toFixed(1)}vmax`);
  set('--turn', `${Math.round(r() * 360)}deg`);
  set('--spin', `${Math.round((r() - 0.5) * 24)}deg`);
  set('--peak', (0.28 + r() * 0.32).toFixed(2));
  set('--sprite', `url("${sprites[Math.floor(r() * sprites.length)]}")`);
  if (first) {
    const dur = 24 + r() * 22;
    set('--dur', `${dur.toFixed(1)}s`);
    set('--delay', `${(under ? -r() * dur : r() * 6).toFixed(1)}s`);
  }
}

function watercolour() {
  const stage = document.getElementById('stage');
  if (!stage) return undefined;
  const layer = document.createElement('div'), under = art.done;
  layer.className = 'mt-wash';
  layer.setAttribute('aria-hidden', 'true');
  const fill = () => {
    if (art.wash && !layer.style.backgroundImage) layer.style.backgroundImage = `url("${art.grain}"), url("${art.wash}")`;
    // One splash for each sprite painted so far, up to COUNT.
    const want = Math.min(COUNT, Math.round((art.sprites.length / SPRITES.length) * COUNT));
    while (layer.children.length < want) {
      const el = document.createElement('div');
      el.className = 'mt-splash';
      place(el, art.sprites, true, under);
      el.addEventListener('animationiteration', () => place(el, art.sprites, false));
      layer.append(el);
    }
  };
  heard.add(fill);
  fill();
  stage.prepend(layer);
  paint();
  return () => { heard.delete(fill); layer.remove(); };
}

export function activate(api) {
  addTheme(api, {
    id: 'disco-elysium', name: 'Martinaise',
    colors: {
      background: '#2b211c', text: '#eadfc4', accent: '#d9532a', canvas: '#3d5450',
      panels: '#241a16', buttons: '#4d3425', fields: '#150f0d', borders: '#0c0807', quiet: '#b8a47e', selected: '#7d2b1b', pattern: '#5f7f78',
    },
    stripe: ['#b5321a', '#b5321a', '#e08a2c', '#e08a2c', '#d9c469', '#d9c469', '#3f807c', '#3f807c'],
    glow: ['#e08a2c', '#d9532a', '#b5321a', '#3f807c'],
    corners: 0,
    shadows: 1.7,
    css: ['martinaise.css'],
    apply: watercolour,
  });
}
