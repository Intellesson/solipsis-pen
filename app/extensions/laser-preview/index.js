// Job Preview: the job as the laser runs it, in a window of its own. The moves
// go into flat arrays; what is done so far is painted on a canvas that is only
// added to while it plays, and painted again when it goes back.

import { ed } from '/js/editor.js';
import { working } from '/js/working.js';
import { addQuickAction, buildJob, moves, measure, timeText, outputs, make } from '/ext/lasercutting/index.js';

const SPEEDS = [1, 5, 20, 60, 300];
const metres = (mm) => (mm >= 1000 ? `${(mm / 1000).toFixed(1)} m` : `${Math.round(mm)} mm`);

function flat(job, total) {
  const list = [];
  let t = 0, top = 0;
  for (const m of moves(job)) { t += Math.hypot(m.x - m.x0, m.y - m.y0) / m.v; list.push(m.x0, m.y0, m.x, m.y, m.s, t, job.ops.indexOf(m.op), m.travel ? 1 : 0); top = Math.max(top, m.s); }
  const a = Float64Array.from(list), n = a.length / 8, k = t ? total / t : 1;
  for (let i = 0; i < n; i++) a[i * 8 + 5] *= k;
  return { a, n, top: top || 1 };
}

async function open(only = null) {
  const job = await working('Preparing', 'Preview', () => buildJob({ only }), { text: 'Working out the job' });
  const sum = measure(job), { a, n, top } = flat(job, sum.time);
  let at = sum.time, playing = false, drawn = 0, travel = false, last = 0, frame = 0, scale = 1, ox = 0, oy = 0;

  const canvas = make('canvas'), under = document.createElement('canvas'), slider = make('input', { type: 'range', min: 0, max: 1000, value: 1000, title: 'Time' });
  const play = make('button', { type: 'button', textContent: 'Play' }), time = make('span', { className: 'lzp-time' });
  const speed = make('select', { title: 'Playing speed' }), show = make('input', { type: 'checkbox' });
  for (const s of SPEEDS) speed.add(new Option(`${s}×`, s));
  speed.value = String(sum.time > 600 ? 300 : sum.time > 60 ? 60 : 5);
  const ops = make('div', { className: 'lzp-ops' });
  for (const { op, time: t, cut } of sum.ops) {
    const chip = make('i');
    chip.style.background = op.color;
    ops.append(chip, make('span', { textContent: op.name }), make('b', { textContent: timeText(t) }), make('small', { textContent: `${op.cut.speed} mm/s · ${op.cut.power}% · ${op.cut.passes}× · ${metres(cut)}` }));
  }
  const facts = make('div', { className: 'lzp-sum' }, ...[['Time', `about ${timeText(sum.time)}`], ['Burning', metres(sum.cut)], ['Travel', metres(sum.travel)]].flatMap(([k, v]) => [make('span', { textContent: k }), make('b', { textContent: v })]));
  const side = make('div', { className: 'lzp-side' }, ops, facts);
  if (!job.ops.length) ops.append(make('span'), make('span', { textContent: 'Nothing to burn' }));
  if (job.warnings.length) side.append(make('ul', { className: 'lzp-warn' }, ...job.warnings.map((w) => make('li', { textContent: w }))));
  const close = make('button', { type: 'button', textContent: 'Close' }), row = make('div', { className: 'buttons' }, close);
  const dlg = make('dialog', { className: 'lz-preview' },
    make('h2', { textContent: 'Preview' }),
    make('div', { className: 'lzp-main' }, make('div', { className: 'lzp-view' }, canvas), side),
    make('div', { className: 'lzp-bar' }, play, slider, time, speed, make('label', {}, show, 'Travel')), row);
  for (const o of job.ops.length && !only ? outputs.values() : []) {
    const b = make('button', { type: 'button', className: 'default', textContent: o.name });
    b.addEventListener('click', () => { dlg.close(); o.run(); });
    row.append(b);
  }

  // Moves from i to j on a canvas, as one path for each run of one look.
  const paint = (c, i, j) => {
    let look = '', open = false;
    for (; i < j; i++) {
      const k = i * 8, s = a[k + 4], moving = a[k + 7] === 1 || !s;
      if (moving && !travel) continue;
      const now = moving ? 'travel' : `${a[k + 6]} ${Math.ceil((s / top) * 12)}`;
      if (now !== look) {
        if (open) c.stroke();
        look = now;
        c.beginPath();
        open = true;
        c.globalAlpha = moving ? 0.5 : 0.25 + 0.75 * (Math.ceil((s / top) * 12) / 12);
        c.strokeStyle = moving ? '#3aa0ff' : job.ops[a[k + 6]].color;
        c.lineWidth = moving ? 0.6 * devicePixelRatio : Math.max(1, 0.1 * scale);
      }
      c.moveTo(ox + a[k] * scale, oy + a[k + 1] * scale);
      c.lineTo(ox + a[k + 2] * scale, oy + a[k + 3] * scale);
    }
    if (open) c.stroke();
    c.globalAlpha = 1;
  };
  const upTo = (t) => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m * 8 + 5] <= t) lo = m + 1; else hi = m; } return lo; };
  const draw = () => {
    const w = canvas.clientWidth * devicePixelRatio, h = canvas.clientHeight * devicePixelRatio, u = under.getContext('2d');
    if (!w || !h) return;
    if (canvas.width !== Math.round(w) || canvas.height !== Math.round(h)) {
      canvas.width = under.width = Math.round(w);
      canvas.height = under.height = Math.round(h);
      scale = Math.min((w - 30) / job.width, (h - 30) / job.height);
      ox = (w - job.width * scale) / 2;
      oy = (h - job.height * scale) / 2;
      drawn = -1;
    }
    const to = upTo(at), c = canvas.getContext('2d');
    if (to < drawn || drawn < 0) { u.clearRect(0, 0, w, h); u.fillStyle = '#fff'; u.fillRect(ox, oy, job.width * scale, job.height * scale); drawn = 0; }
    paint(u, drawn, to);
    drawn = to;
    c.clearRect(0, 0, w, h);
    c.drawImage(under, 0, 0);
    if (to < n && n) {
      // Where the head is, part of the way along the move it is on.
      const k = to * 8, t0 = to ? a[k - 3] : 0, part = Math.min(1, Math.max(0, (at - t0) / (a[k + 5] - t0 || 1))), x = ox + (a[k] + (a[k + 2] - a[k]) * part) * scale, y = oy + (a[k + 1] + (a[k + 3] - a[k + 1]) * part) * scale;
      c.strokeStyle = '#e0503a';
      c.lineWidth = 1.5 * devicePixelRatio;
      c.beginPath();
      c.arc(x, y, 5 * devicePixelRatio, 0, 7);
      c.stroke();
    }
    time.textContent = `${timeText(at)} / ${timeText(sum.time)}`;
    slider.value = sum.time ? String((at / sum.time) * 1000) : '1000';
  };
  const step = (now) => {
    if (!playing) return;
    at = Math.min(sum.time, at + ((now - last) / 1000) * Number(speed.value));
    last = now;
    draw();
    if (at >= sum.time) stop(); else frame = requestAnimationFrame(step);
  };
  const stop = () => { playing = false; cancelAnimationFrame(frame); play.textContent = 'Play'; };
  play.addEventListener('click', () => {
    if (playing) { stop(); return; }
    if (at >= sum.time) at = 0;
    playing = true;
    play.textContent = 'Pause';
    last = performance.now();
    frame = requestAnimationFrame(step);
  });
  slider.addEventListener('input', () => { stop(); at = (Number(slider.value) / 1000) * sum.time; draw(); });
  show.addEventListener('change', () => { travel = show.checked; drawn = -1; draw(); });
  close.addEventListener('click', () => dlg.close());
  const watch = new ResizeObserver(draw);
  dlg.addEventListener('close', () => { stop(); watch.disconnect(); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  watch.observe(canvas);
  draw();
}

export function activate(api) {
  api.css('preview.css');
  api.commands.add('laser.preview', () => open(), { label: '&Preview…', menu: 'E&xtensions/&Lasercutting', at: 'laser.preview', dialog: true });
  api.commands.add('laser.preview-selection', () => open(new Set(ed.selection)), { label: 'Previe&w Selection…', menu: 'E&xtensions/&Lasercutting', enabled: () => ed.selection.size > 0, dialog: true });
  addQuickAction(api, { id: 'preview', label: 'Preview', command: 'laser.preview' });
  api.onDispose(() => document.querySelector('dialog.lz-preview')?.close());
}
