// Curvature tool against Illustrator.
// Replays the clicks recorded from Illustrator's Curvature tool
// (fixtures/illustrator-curvature.json) through our curvatureHandles(),
// the same way the tool calls it, and measures how far our path lies from
// Illustrator's after every click and after closing.
//   node test/curvature.mjs            summary
//   node test/curvature.mjs --detail   every shape
// It also nudges every anchor by a point and measures how far the path moves.
// Exits non-zero if the averages drift above the limits at the bottom, or if
// a nudge makes the path jump.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { node, curvatureHandles, curvatureWindow } from '../app/js/geometry.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const { shapes } = JSON.parse(readFileSync(`${here}fixtures/illustrator-curvature.json`, 'utf8'));
const detail = process.argv.includes('--detail');

const asNode = ([x, y, ix, iy, ox, oy]) => ({ x, y, ix, iy, ox, oy });

function bez(a, b, t) {
  const u = 1 - t;
  const f = (p, c1, c2, q) => u * u * u * p + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * q;
  return [f(a.x, a.ox, b.ix, b.x), f(a.y, a.oy, b.iy, b.y)];
}
function samples(nodes, closed, per = 40) {
  const out = [], n = nodes.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    for (let k = 0; k <= per; k++) out.push(bez(nodes[i], nodes[(i + 1) % n], k / per));
  }
  return out;
}
// Mean and worst distance from Illustrator's outline to ours.
function distance(ai, ve, closed) {
  const A = samples(ai, closed), B = samples(ve, closed, 80);
  let sum = 0, worst = 0;
  for (const [x, y] of A) {
    let d = Infinity;
    for (const [u, v] of B) d = Math.min(d, Math.hypot(x - u, y - v));
    sum += d;
    worst = Math.max(worst, d);
  }
  return { mean: sum / A.length, worst };
}
// Mean distance between matching handles.
function handleError(ai, ve) {
  let sum = 0, count = 0;
  ai.forEach((a, i) => {
    const v = ve[i];
    sum += Math.hypot(a.ix - v.ix, a.iy - v.iy) + Math.hypot(a.ox - v.ox, a.oy - v.oy);
    count += 2;
  });
  return sum / count;
}

const totals = { final: [], steps: [] };
for (const shape of shapes) {
  const last = shape.states[shape.states.length - 1];
  const clicks = last.nodes.map(asNode);
  const corner = shape.alt.slice(0, clicks.length);
  // Click by click, as the tool does it: each new point refits the points near it.
  let nodes = [];
  const stepScores = [];
  shape.states.forEach((state, s) => {
    if (state.after === 'click') {
      const p = clicks[nodes.length];
      nodes = [...nodes, node(p.x, p.y)];
      const n = nodes.length;
      nodes = curvatureHandles(nodes, false, (i) => corner[i], curvatureWindow(n, false, [n - 1]));
    } else if (state.after === 'close') {
      const n = nodes.length;
      nodes = curvatureHandles(nodes, true, (i) => corner[i], curvatureWindow(n, true, [0, n - 1]));
    }
    if (state.nodes.length !== nodes.length || nodes.length < 2) return;
    const ai = state.nodes.map(asNode);
    const score = { ...distance(ai, nodes, state.closed), handles: handleError(ai, nodes) };
    if (s === shape.states.length - 1) totals.final.push(score);
    else totals.steps.push(score);
    stepScores.push(score);
  });
  if (detail) {
    const f = totals.final[totals.final.length - 1];
    console.log(`${shape.name.padEnd(14)} final ${f.mean.toFixed(2)} / ${f.worst.toFixed(2)} pt, handles ${f.handles.toFixed(1)} pt`);
  }
}

const avg = (list, key) => list.reduce((s, x) => s + x[key], 0) / list.length;
const max = (list, key) => Math.max(...list.map((x) => x[key]));
for (const [name, list] of Object.entries(totals)) {
  console.log(`${name.padEnd(6)} ${String(list.length).padStart(3)} paths: outline ${avg(list, 'mean').toFixed(2)} pt average, ${max(list, 'worst').toFixed(2)} pt worst; handles ${avg(list, 'handles').toFixed(1)} pt average`);
}

// Steadiness: move each anchor of each recorded state one point in eight
// directions. The path may only follow: a curve that jumps means the handles
// flipped between two shapes, which is what makes the tool feel erratic.
function along(nodes, closed) {
  return samples(nodes, closed, 24);
}
let jump = 0, jumpAt = '';
for (const shape of shapes) {
  shape.states.forEach((state, s) => {
    if (state.nodes.length < 3) return;
    const corner = (i) => !!shape.alt[i];
    const place = (pts) => curvatureHandles(pts.map(([x, y]) => node(x, y)), state.closed, corner);
    const pts = state.nodes.map(([x, y]) => [x, y]);
    const before = along(place(pts), state.closed);
    pts.forEach((p, i) => {
      for (let d = 0; d < 8; d++) {
        const moved = pts.map((q) => [...q]);
        moved[i] = [p[0] + Math.cos(d * Math.PI / 4), p[1] + Math.sin(d * Math.PI / 4)];
        const after = along(place(moved), state.closed);
        let far = 0;
        before.forEach(([x, y], k) => { far = Math.max(far, Math.hypot(x - after[k][0], y - after[k][1])); });
        if (far > jump) { jump = far; jumpAt = `${shape.name}, state ${s}, point ${i}`; }
      }
    });
  });
}
console.log(`nudge  an anchor moved 1 pt moves the path at most ${jump.toFixed(2)} pt (${jumpAt})`);

// Limits: a little above the result this code reached. Lower them as the
// match improves.
const LIMITS = { final: { mean: 0.7, handles: 10.5 }, steps: { mean: 0.6, handles: 11 } };
const NUDGE_LIMIT = 2.2;
let failed = false;
for (const [name, lim] of Object.entries(LIMITS)) {
  if (avg(totals[name], 'mean') > lim.mean || avg(totals[name], 'handles') > lim.handles) {
    console.log(`FAIL: ${name} is further from Illustrator than the limit (${lim.mean} pt outline, ${lim.handles} pt handles)`);
    failed = true;
  }
}
if (jump > NUDGE_LIMIT) {
  console.log(`FAIL: the path jumps when an anchor is nudged (limit ${NUDGE_LIMIT} pt)`);
  failed = true;
}
process.exit(failed ? 1 : 0);
