// How hard the computer is working, for the Speed Diagnostic: measured over
// half a second. No names of other programs, only their share together.
//
// { others: share (0..1) of the whole processor used by other programs,
//   page, gpu, main: processor cores our own processes use (1 = one core full),
//   cores, free, total (bytes) }

const os = require('os');

const times = () => os.cpus().reduce((t, c) => { for (const [k, v] of Object.entries(c.times)) { t.all += v; if (k !== 'idle') t.used += v; } return t; }, { all: 0, used: 0 });

function load(app, over = 500) {
  const cores = os.cpus().length || 1;
  const own = () => app.getAppMetrics().map((p) => ({ pid: p.pid, type: p.type, used: p.cpu.cumulativeCPUUsage || 0 }));
  const t0 = Date.now(), a = times(), o0 = new Map(own().map((p) => [p.pid, p.used]));
  return new Promise((done) => {
    setTimeout(() => {
      const secs = Math.max(0.05, (Date.now() - t0) / 1000), b = times(), out = { page: 0, gpu: 0, main: 0 };
      for (const p of own()) {
        const n = Math.max(0, p.used - (o0.get(p.pid) ?? p.used)) / secs;
        out[p.type === 'GPU' ? 'gpu' : p.type === 'Tab' ? 'page' : 'main'] += n;
      }
      const all = (b.used - a.used) / Math.max(1, b.all - a.all), ours = (out.page + out.gpu + out.main) / cores;
      done({ others: Math.max(0, Math.min(1, all - ours)), ...out, cores, free: os.freemem(), total: os.totalmem() });
    }, over);
  });
}

module.exports = { load };
