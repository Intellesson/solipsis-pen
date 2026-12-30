// Boards that take G-code and say ok to each line, and little else (Marlin,
// Smoothieware and the many made from them). There is nothing to ask for its
// state or stop it with in the middle of a line, so lines go one at a time and
// stopping is as quick as the few moves it has already taken.

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const n3 = (v) => v.toFixed(3);

export const plain = {
  id: 'gcode', name: 'Other G-code', baud: 115200,
  async start(link, tell) {
    const status = { state: 'Idle', x: 0, y: 0, atX: 0, atY: 0, switches: '' };
    let waiting = null, said = [], gone = false, spoke = false, heard = Date.now(), job = null, laser = '', power = '';

    const hear = (line) => {
      heard = Date.now();
      spoke = true;
      const at = /^X:\s*(-?[\d.]+)\s+Y:\s*(-?[\d.]+)/.exec(line.replace(/^ok\s+/, ''));
      if (at) { status.x = status.atX = Number(at[1]); status.y = status.atY = Number(at[2]); tell(); }
      if (/^(Error:|!!)/i.test(line)) { const w = waiting; waiting = null; w?.done(line); return; }
      if (/^ok\b/i.test(line)) { const w = waiting, bad = said.find((s) => /unknown command/i.test(s)); waiting = null; said = []; w?.done(bad || 'ok'); return; }
      said.push(line);
    };
    // Quiet for a minute with nothing about being busy: it has gone.
    const send = async (text, ms = 60000) => {
      while (waiting && !gone) await wait(5);
      if (gone) return 'gone';
      return new Promise((done) => {
        heard = Date.now();
        const w = { done(a) { clearInterval(timer); done(a); } };
        const timer = setInterval(() => { if (Date.now() - heard > ms) { if (waiting === w) waiting = null; w.done('silent'); } }, 200);
        waiting = w;
        link.write(`${text}\n`).catch(() => {});
      });
    };
    const must = async (text, ms) => {
      const a = await send(text, ms);
      if (a === 'silent') throw new Error('The laser did not answer.');
      if (a === 'gone') throw new Error('The laser is not connected.');
      if (/^(error|!!)/i.test(a)) throw new Error(`The laser refused ${text} (${a}).`);
      return a;
    };
    // Both ways a board like this may have its laser wired.
    const dark = async () => { await must('M5'); await must('M107'); };
    const moved = async () => { await must('M400', 120000); await must('M114'); };
    const go = async (x, y, speed) => { status.state = 'Jog'; tell(); await dark(); await must('G21'); await must('G90'); await must(`G0 X${n3(x)} Y${n3(y)} F${Math.round(speed * 60)}`); await moved(); status.state = 'Idle'; tell(); };

    async function run(j) {
      let read = 0;
      for (const raw of j.lines) {
        read++;
        const text = String(raw).replace(/;.*$/, '').replace(/[^\x20-\x7e]/g, '').trim();
        if (!text || text === 'G94' || text === 'G54') continue;
        while (j.held && !j.stop && !gone) await wait(50);
        if (j.stop) return false;
        if (gone) throw new Error('The connection was lost. If the laser is still on, turn it off at its switch.');
        const on = /^M0*(3|4|106)\b/.exec(text), s = /\bS([\d.]+)/.exec(text);
        if (on) laser = on[0]; else if (/^M0*(5|107)\b/.test(text)) laser = '';
        if (s) power = s[1];
        const a = await send(text);
        if (j.stop) return false;
        if (a === 'silent') throw new Error('It stopped answering. Turn it off at its switch.');
        if (a !== 'ok' && a !== 'gone') throw new Error(`It refused line ${read}, ${text} (${a}).`);
        j.answered = read;
      }
      await must('M400', 600000);
      return true;
    }
    const machine = {
      hear, status,
      get alive() { return !gone; },
      async read() { await must('M115').catch(() => {}); await must('M114'); return { width: 0, height: 0, maxS: 0, limits: false, homing: true, laserMode: null }; },
      async jog(dx, dy, speed) { await go(status.x + dx, status.y + dy, speed); return true; },
      go, async rest() { /* go() waits for it */ },
      stop: () => link.write('M410\n'),
      off: dark,
      async free() { await must('M999'); },
      home: async () => { status.state = 'Home'; tell(); try { await dark(); await must('G28 X Y', 120000); await must('M114'); } finally { status.state = 'Idle'; tell(); } },
      zero: async () => { await must('G92 X0 Y0'); await must('M114'); },
      burn(lines) {
        if (job) throw new Error('A job is already running.');
        const j = job = { lines, answered: 0, held: false, stop: false };
        laser = power = '';
        status.state = 'Run';
        tell();
        return run(j).finally(async () => { try { if (!gone) await dark(); } catch { /* it said so already */ } job = null; status.state = 'Idle'; tell(); });
      },
      get burning() { return !!job; },
      get answered() { return job?.answered || 0; },
      // What it has already taken runs out, then the laser goes off.
      async hold() { if (!job || job.held) return; job.held = true; status.state = 'Hold'; tell(); await send('M400', 600000); if (laser) await send(laser === 'M106' ? 'M107' : 'M5'); },
      async resume() { if (!job?.held) return; if (laser) await send(`${laser}${power ? ` S${power}` : ''}`); job.held = false; status.state = 'Run'; tell(); },
      async halt() { if (!job) return; job.stop = true; link.write('M410\n').catch(() => {}); while (job) await wait(50); },
      async end() {
        if (!gone) { try { if (job) await link.write('M410\n'); await link.write('M5\nM107\n'); } catch { /* unplugged */ } }
        gone = true;
        const w = waiting;
        waiting = null;
        w?.done('gone');
      },
    };
    machine.ready = (async () => {
      // Many start again when the port opens.
      for (let i = 0; i < 5 && !spoke; i++) { link.write('\nM115\n').catch(() => {}); await wait(1000); }
      if (!/ok|FIRMWARE|start/i.test(said.join(' ')) && !spoke) { await machine.end(); throw new Error('Nothing on that port answered as a G-code laser.'); }
      await wait(600);
      waiting = null;
      said = [];
      if (/^(silent|gone)$/.test(await send('M114', 4000))) { await machine.end(); throw new Error('Nothing on that port answered as a G-code laser.'); }
    })();
    return machine;
  },
};
