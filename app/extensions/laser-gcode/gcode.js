// A job as G-code. Only names go in from the document, as comments with
// nothing but letters, digits and spaces, so a file can't slip a command in;
// the start and end lines are the user's own.

import { moves, placer, measure, timeText, boundsOf } from '/ext/lasercutting/index.js';
import { breathe } from '/js/loading.js';

const words = (v) => String(v ?? '').replace(/[^A-Za-z0-9 .,_#%/-]+/g, ' ').trim().slice(0, 60);
const n3 = (v) => String(Math.round(v * 1000) / 1000 || 0);
const lines = (v) => String(v || '').split('\n').map((s) => s.trim()).filter(Boolean);

export async function gcodeOf(job) {
  const m = job.machine, put = placer(job), out = [], b = boundsOf(job, true), cmd = m.laserOn || 'M4';
  const fan = cmd === 'M106', apart = fan || !!m.powerApart, top = m.maxS || 1000, off = fan ? 'M107' : 'M5';
  const power = (s) => Math.round(s * top);
  out.push(`; ${words(job.name)}`, `; ${words(m.name)}`, `; ${b ? `${n3(b.w)} x ${n3(b.h)} mm, ` : ''}about ${timeText(measure(job).time)}`, 'G21', 'G90', off, ...lines(m.startLines));

  let op = null, pass = 0, x = null, y = null, f = null, s = 0, on = false, air = false, n = 0;
  // Power on a line of its own, for machines that don't take S in a move.
  const set = (v) => { if (v === s) return; s = v; out.push(v ? `${cmd} S${v}` : off); };
  for (const mv of moves(job)) {
    if (mv.op !== op) {
      op = mv.op;
      pass = 0;
      if (apart) set(0); else if (on) { out.push(off); on = false; }
      out.push('', `; ${words(op.name)}, ${words(op.cut.mode)}: ${n3(op.cut.speed)} mm/s, ${n3(op.cut.power)}%, ${op.cut.passes}x`);
      if (!!op.cut.air !== air) { air = !!op.cut.air; out.push(...lines(air ? m.airOn : m.airOff)); }
      if (!apart) { out.push(`${cmd} S0`); on = true; s = 0; }
    }
    if (mv.pass !== pass) { pass = mv.pass; if (op.cut.passes > 1) out.push(`; pass ${pass}`); }
    const [px, py] = put(mv.x, mv.y), nx = n3(px), ny = n3(py), at = `${nx !== x ? ` X${nx}` : ''}${ny !== y ? ` Y${ny}` : ''}`;
    if (!at) continue;
    x = nx;
    y = ny;
    if (mv.travel) {
      if (apart) { set(0); out.push(`G0${at}`); } else { out.push(`G0${at}${s ? ' S0' : ''}`); s = 0; }
    } else {
      const want = power(mv.s), feed = n3(mv.v * 60), now = feed !== f ? ` F${feed}` : '';
      f = feed;
      if (apart) { set(want); out.push(`G1${at}${now}`); } else { out.push(`G1${at}${want !== s ? ` S${want}` : ''}${now}`); s = want; }
    }
    if (++n % 20000 === 0) await breathe();
  }
  out.push('', off, ...(air ? lines(m.airOff) : []), ...(m.finish === 'stay' ? [] : ['G0 X0 Y0']), ...lines(m.endLines), '');
  return out.join('\n');
}
