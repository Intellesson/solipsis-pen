// A sheet's artwork made into a job, and what can be asked of one.
//   { name, board, width, height, machine, ops, warnings }, in mm. board, width
//   and height are the bed's, with the sheet in its bottom left corner
//   op: { id, name, color, cut, shapes, paths }

import { ed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { breathe } from '/js/loading.js';
import { PT, cutModes, stages, sorterNow, resolveCut, cleanCut, machineNow, bedOf } from './library.js';
import { shapesOf } from './art.js';

const stagesAt = (at) => stages.values().filter((s) => s.at === at).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));

// only: a set of object ids. wanted(op): which ops to work out, for something
// that needs part of a job quickly (they come out as in the whole of it).
export async function buildJob({ doc = ed.doc, board = activeBoard(doc), only = null, wanted = null } = {}) {
  const shapes = await shapesOf(doc, board, only), sorter = sorterNow();
  const bed = bedOf(board), job = { name: board.name, board: bed, width: bed.width / PT, height: bed.height / PT, machine: machineNow(), ops: [], warnings: [] };
  const warn = (text) => { if (!job.warnings.includes(text)) job.warnings.push(text); };
  job.warn = warn;
  const sorted = sorter ? sorter.sort(shapes, doc, job) : [{ id: 'all', name: 'Everything', color: '#e0503a', cut: resolveCut({}, doc), shapes }];
  // Shapes with settings of their own burn apart from the rest of their op.
  for (const op of sorted) {
    const apart = new Map();
    for (const s of op.shapes) { const k = s.own ? JSON.stringify(s.own) : ''; if (!apart.has(k)) apart.set(k, []); apart.get(k).push(s); }
    for (const [k, list] of apart) {
      const own = cleanCut(list[0].own), base = own.mode && own.mode !== op.cut.mode ? resolveCut({ mode: own.mode, purpose: own.purpose || op.cut.purpose }, doc) : op.cut;
      job.ops.push({ ...op, id: k ? `${op.id} ${k}` : op.id, cut: { ...base, ...own }, shapes: list, paths: [] });
    }
  }
  if (wanted) job.ops = job.ops.filter(wanted);
  for (const op of job.ops) {
    const mode = cutModes.get(op.cut.mode);
    if (!mode) { warn(`${op.name} was left out: its cut mode (${op.cut.mode || 'none'}) is turned off.`); continue; }
    if (mode.pictures !== true && op.shapes.some((s) => s.use === 'picture')) {
      warn(`${op.name} has a picture, which ${mode.name} can't engrave.`);
      op.shapes = op.shapes.filter((s) => s.use !== 'picture');
    }
    for (const s of stagesAt('shapes')) await s.run(op, job);
    op.paths = ((await mode.make(op, job)) || []).filter((p) => p.pts.length > 1);
    for (const s of stagesAt('paths')) await s.run(op, job);
    await breathe();
  }
  job.ops = job.ops.filter((op) => op.paths.length);
  for (const s of stagesAt('job')) await s.run(job, job);
  const b = boundsOf(job, true), slack = 0.05;
  if (b && job.machine.width) {
    const all = boundsOf(job), put = placer(job), art = job.machine.start === 'art', centre = job.machine.origin === 'c';
    const [ax, ay] = put(all.x, all.y), [cx, cy] = put(all.x + all.w, all.y + all.h), lo = centre ? -0.5 : 0, hi = centre ? 0.5 : 1, m = job.machine;
    const off = art ? all.w > m.width + slack || all.h > m.height + slack
      : Math.min(ax, cx) < lo * m.width - slack || Math.max(ax, cx) > hi * m.width + slack || Math.min(ay, cy) < lo * m.height - slack || Math.max(ay, cy) > hi * m.height + slack;
    if (off) warn(`The job moves outside the ${m.width} × ${m.height} mm bed.`);
  }
  return job;
}

// Everything the head reaches; burned: only where the laser is on.
export function boundsOf(job, burned = false) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  for (const op of job.ops) for (const p of op.paths) p.pts.forEach((q, i) => { if (!burned) add(q); else if (i && q.s !== 0) { add(p.pts[i - 1]); add(q); } });
  return x0 > x1 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// (x, y) on the bed -> [X, Y] on the machine: from the corner it counts from,
// either the bed's or the artwork's.
export function placer(job) {
  const { origin = 'bl', start = 'board' } = job.machine;
  const b = (start === 'art' && boundsOf(job, true)) || { x: 0, y: 0, w: job.width, h: job.height };
  if (origin === 'c') return (x, y) => [x - b.x - b.w / 2, b.y + b.h / 2 - y];
  const right = origin.endsWith('r'), bottom = origin.startsWith('b');
  return (x, y) => [right ? b.x + b.w - x : x - b.x, bottom ? b.y + b.h - y : y - b.y];
}
// Where the head starts, on the bed.
export function home(job) {
  const put = placer(job), [x0, y0] = put(0, 0), [x1] = put(1, 0), [, y1] = put(0, 1);
  return { x: -x0 / (x1 - x0), y: -y0 / (y1 - y0) };
}

// The job as moves, in order: { x0, y0, x, y, s, v, op, pass, travel }. s is
// the power from 0 to 1, v the speed in mm/s.
export function* moves(job) {
  let { x, y } = home(job);
  for (const op of job.ops) {
    const power = Math.min(1, Math.max(0, (op.cut.power ?? 0) / 100)), v = Math.max(0.01, op.cut.speed || 1);
    for (let pass = 1; pass <= Math.max(1, op.cut.passes || 1); pass++) {
      for (const p of op.paths) {
        const a = p.pts[0];
        if (Math.hypot(a.x - x, a.y - y) > 1e-4) yield { x0: x, y0: y, x: a.x, y: a.y, s: 0, v: job.machine.rapid || 100, op, pass, travel: true };
        ({ x, y } = a);
        for (let i = 1; i < p.pts.length + (p.closed ? 1 : 0); i++) {
          const q = p.pts[i % p.pts.length];
          yield { x0: x, y0: y, x: q.x, y: q.y, s: power * (q.s ?? 1), v, op, pass, travel: false };
          ({ x, y } = q);
        }
      }
    }
  }
}

// How long it takes, near enough: the head speeds up and slows down at each
// corner. { time (s), cut, travel (mm), ops: [{ op, time, cut }] }
export function measure(job, list = moves(job)) {
  const accel = Math.max(1, job.machine.accel || 1000), out = { time: 0, cut: 0, travel: 0, ops: new Map() };
  let run = null;
  const end = () => {
    if (!run) return;
    const { d, v, op } = run, t = d >= (v * v) / accel ? d / v + v / accel : 2 * Math.sqrt(d / accel);
    out.time += t;
    if (op) out.ops.get(op).time += t;
    run = null;
  };
  for (const m of list) {
    const dx = m.x - m.x0, dy = m.y - m.y0, d = Math.hypot(dx, dy);
    if (!out.ops.has(m.op)) out.ops.set(m.op, { op: m.op, time: 0, cut: 0 });
    if (!d) continue;
    if (m.travel) out.travel += d; else if (m.s > 0) { out.cut += d; out.ops.get(m.op).cut += d; }
    if (!run || run.travel !== m.travel || run.v !== m.v || run.op !== m.op || (dx * run.dx + dy * run.dy) / d < 0.985) { end(); run = { d: 0, v: m.v, op: m.op, travel: m.travel }; }
    run.d += d;
    run.dx = dx / d;
    run.dy = dy / d;
  }
  end();
  return { ...out, ops: [...out.ops.values()] };
}

export function timeText(s) {
  const n = Math.round(s), h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), two = (v) => String(v).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(n % 60)}` : `${m}:${two(n % 60)}`;
}
