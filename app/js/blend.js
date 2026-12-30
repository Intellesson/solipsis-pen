// Blends, as Illustrator makes them (Blend tool W, Object > Blend).
// A blend is a group whose look holds blendSteps: { spacing, value }, with
// spacing 'smooth' (Smooth Color: as many steps as the colours need),
// 'steps' (value of them) or 'distance' (one every value points). Its members
// are the key objects, back to front. The steps between each pair of keys are
// made as it is drawn, so editing a key reshapes the blend; Expand makes them
// real objects.

import { groupLooks } from './doc.js';
import { subpaths, setSubpaths, splitSegment, bounds } from './geometry.js';

export const DEFAULT_BLEND = { spacing: 'smooth', value: 10 };

export const blendOf = (group) => groupLooks.get(group)?.blendSteps || null;

// ---------- matching two shapes ----------

const segLength = (a, b) => Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(a.ox - a.x, a.oy - a.y) + Math.hypot(b.ix - b.x, b.iy - b.y);

// Adds nodes to the longest segments until there are n, keeping the shape.
function padNodes(nodes, closed, n) {
  let out = nodes.slice();
  while (out.length < n) {
    let best = -1, len = -1;
    const last = closed ? out.length : out.length - 1;
    for (let i = 0; i < last; i++) {
      const l = segLength(out[i], out[(i + 1) % out.length]);
      if (l > len) { len = l; best = i; }
    }
    if (best < 0) { out.push({ ...out[out.length - 1] }); continue; }
    const j = (best + 1) % out.length;
    const [a, mid, b] = splitSegment(out[best], out[j], 0.5);
    out[best] = a;
    out[j] = b;
    out.splice(best + 1, 0, mid);
  }
  return out;
}

const area = (nodes) => nodes.reduce((s, p, i) => {
  const q = nodes[(i + 1) % nodes.length];
  return s + p.x * q.y - q.x * p.y;
}, 0);

const reverse = (nodes) => nodes.slice().reverse().map((n) => ({ ...n, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy }));

function centre(nodes) {
  let x = 0, y = 0;
  for (const n of nodes) { x += n.x; y += n.y; }
  return { x: x / nodes.length, y: y / nodes.length };
}

// Two node lists of the same length that correspond point for point. Closed
// shapes are turned the same way round and started where they line up best.
function matchSub(a, b) {
  const n = Math.max(a.nodes.length, b.nodes.length);
  const na = padNodes(a.nodes, a.closed, n);
  let nb = padNodes(b.nodes, b.closed, n);
  if (a.closed && b.closed && n > 2) {
    if (Math.sign(area(na)) !== Math.sign(area(nb))) nb = reverse(nb);
    const ca = centre(na), cb = centre(nb);
    let best = 0, cost = Infinity;
    for (let k = 0; k < n; k++) {
      let c = 0;
      for (let i = 0; i < n; i++) {
        const p = na[i], q = nb[(i + k) % n];
        c += Math.hypot(p.x - ca.x - (q.x - cb.x), p.y - ca.y - (q.y - cb.y));
      }
      if (c < cost) { cost = c; best = k; }
    }
    nb = [...nb.slice(best), ...nb.slice(0, best)];
  }
  return [na, nb];
}

// ---------- mixing ----------

const mix = (a, b, t) => a + (b - a) * t;
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const isColour = (p) => typeof p === 'string' && /^#[0-9a-f]{6}$/i.test(p);

function mixPaint(p, q, t) {
  if (isColour(p) && isColour(q)) {
    const a = hex(p), b = hex(q);
    return toHex(a.map((v, i) => mix(v, b[i], t)));
  }
  if (typeof p === 'object' && typeof q === 'object' && p.kind === q.kind && p.stops.length === q.stops.length) {
    return {
      kind: p.kind,
      m: p.m.map((v, i) => mix(v, q.m[i], t)),
      stops: p.stops.map(([o, c, al], i) => [mix(o, q.stops[i][0], t), toHex(hex(c).map((v, k) => mix(v, hex(q.stops[i][1])[k], t))), mix(al, q.stops[i][2], t)]),
    };
  }
  return t < 0.5 ? p : q;
}

// The biggest difference between the two keys' colours, 0 to 255.
function colourGap(a, b) {
  let most = 0;
  for (const k of ['fill', 'stroke']) {
    if (isColour(a[k]) && isColour(b[k])) {
      const x = hex(a[k]), y = hex(b[k]);
      for (let i = 0; i < 3; i++) most = Math.max(most, Math.abs(x[i] - y[i]));
    } else if (a[k] !== b[k]) most = Math.max(most, 64);
  }
  return most;
}

function stepCount(a, b, spec) {
  const ba = bounds(a), bb = bounds(b);
  const dist = ba && bb ? Math.hypot(bb.x + bb.w / 2 - (ba.x + ba.w / 2), bb.y + bb.h / 2 - (ba.y + ba.h / 2)) : 0;
  if (spec.spacing === 'steps') return Math.max(1, Math.min(1000, Math.round(spec.value)));
  if (spec.spacing === 'distance') return Math.max(1, Math.min(1000, Math.floor(dist / Math.max(0.1, spec.value)) - 1));
  // Smooth Color: a step for each level of colour change, or, with the same
  // colours, enough to look continuous.
  const gap = colourGap(a, b);
  return Math.max(1, Math.min(256, gap > 0 ? gap : Math.round(dist / 2)));
}

// The objects between keys a and b of a blend, back to front. They are made
// fresh, not part of the document.
export function blendSteps(a, b, spec) {
  const sa = subpaths(a).filter((s) => s.nodes.length), sb = subpaths(b).filter((s) => s.nodes.length);
  const pairs = [];
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) pairs.push(matchSub(sa[i], sb[i]));
  if (!pairs.length) return [];
  const n = stepCount(a, b, spec), out = [];
  for (let k = 1; k <= n; k++) {
    const t = k / (n + 1);
    const lerp = (p, q) => ({
      x: mix(p.x, q.x, t), y: mix(p.y, q.y, t), ix: mix(p.ix, q.ix, t), iy: mix(p.iy, q.iy, t), ox: mix(p.ox, q.ox, t), oy: mix(p.oy, q.oy, t),
    });
    const o = {
      id: `${a.id}-${k}`, type: 'path', name: 'Blend step', visible: true, locked: false,
      fill: mixPaint(a.fill, b.fill, t), stroke: mixPaint(a.stroke, b.stroke, t),
      strokeWidth: mix(a.strokeWidth, b.strokeWidth, t), cap: a.cap, join: a.join, miter: a.miter, dash: a.dash,
      opacity: mix(a.opacity ?? 1, b.opacity ?? 1, t),
    };
    if (a.rule) o.rule = a.rule;
    setSubpaths(o, pairs.map(([na, nb], i) => ({ nodes: na.map((p, j) => lerp(p, nb[j])), closed: sa[i].closed })));
    out.push(o);
  }
  return out;
}

// Whether two members of a blend can have steps between them.
export const blendable = (o) => !!o && !o.group && !o.text && !o.image && !o.clip && !o.mask && o.visible && o.nodes.length > 1;
