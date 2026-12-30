// How GRBL boards talk (GRBL 1.1, grblHAL, FluidNC). A line is answered ok or
// error:n; ? asks for the status at any time, 0x85 stops a jog, 0x18 resets,
// ! holds and ~ goes on. burn() is the only thing here that can fire a laser,
// and only laser-job calls it, once the user has said so.

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// The board keeps 128 characters it hasn't read yet; one more and it loses some.
const ROOM = 120;
const ERRORS = { 2: 'a number it can\'t read', 9: 'it is locked', 15: 'it goes outside the machine\'s limits', 20: 'a command it doesn\'t know', 22: 'no speed was set', 33: 'an arc it can\'t make' };
const ALARMS = { 1: 'It ran into a limit switch.', 2: 'The job goes outside the machine\'s limits.', 3: 'It was stopped while moving, so it no longer knows where it is.', 8: 'Homing failed.', 9: 'Homing failed: no switch was found.' };

export const grbl = {
  id: 'grbl', name: 'GRBL', baud: 115200,
  // link: { write(text) }, tell(): the status changed. Gives the machine,
  // once it has answered.
  async start(link, tell) {
    const status = { state: '', x: 0, y: 0, atX: 0, atY: 0, switches: '' }, waiting = [];
    let settings = {}, gone = false, seen = 0, offset = [0, 0], job = null, silent = 0;

    const hear = (line) => {
      if (line === 'ok' || line.startsWith('error:')) { const w = waiting.shift(); if (w) { clearTimeout(w.timer); w.done(line); } return; }
      if (line.startsWith('<')) {
        seen = Date.now();
        silent = 0;
        const [state, ...parts] = line.slice(1, line.endsWith('>') ? -1 : undefined).split('|'), at = Object.fromEntries(parts.map((p) => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)]));
        const nums = (v) => v.split(',').map(Number);
        if (at.WCO) offset = nums(at.WCO);
        // Where it is on the machine itself, whichever way it reports.
        const p = at.MPos ? nums(at.MPos) : at.WPos ? nums(at.WPos).map((v, i) => v + (offset[i] || 0)) : null;
        if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) { status.x = p[0]; status.y = p[1]; status.atX = p[0] - (offset[0] || 0); status.atY = p[1] - (offset[1] || 0); }
        status.state = state.split(':')[0];
        status.switches = (at.Pn || '').replace(/[^XY]/g, '');
        tell();
        return;
      }
      if (line.startsWith('ALARM')) { status.state = 'Alarm'; ended(new Error(ALARMS[line.slice(6)] || `It stopped itself (${line}).`)); tell(); return; }
      if (/^grbl /i.test(line) && job && !job.stopping) { ended(new Error('It started again in the middle of the job. Check its power supply.')); drop('reset'); return; }
      const s = /^\$(\d+)=([-\d.]+)/.exec(line);
      if (s) settings[s[1]] = Number(s[2]);
    };
    const send = (text, ms = 4000) => new Promise((done, fail) => {
      if (gone) { fail(new Error('The laser is not connected.')); return; }
      const w = { done, timer: setTimeout(() => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); fail(new Error('The laser did not answer.')); }, ms) };
      waiting.push(w);
      link.write(`${text}\n`).catch(fail);
    });
    // Everything sent and not answered will never be.
    const drop = (why) => { for (const w of waiting.splice(0)) { clearTimeout(w.timer); w.done(why); } };
    const now = (code) => link.write(String.fromCharCode(code));
    const must = async (text, ms) => { const a = await send(text, ms); if (a !== 'ok') throw new Error(`The laser refused ${text.split('=')[0]} (${a}).`); };

    // ---------- a job ----------
    // Lines go out as long as the board has room for them, each ok making some.
    const ended = (err) => { const j = job; if (!j) return; job = null; if (err) j.fail(err); else j.done(true); tell(); };
    const halt = async (err) => {
      if (!job || job.stopping) return;
      job.stopping = true;
      try {
        // Held first, so it comes to rest and still knows where it is.
        await link.write('!');
        for (let i = 0; i < 12 && !/^(Hold|Idle)/.test(status.state); i++) await wait(50);
        await now(0x18);
        await wait(300);
        drop('reset');
        await wait(900);
        await link.write('M5\n');
      } catch { /* unplugged */ }
      ended(err);
    };
    const pump = () => {
      while (job && !job.stopping && !job.over) {
        if (job.next === null) {
          const n = job.lines.next();
          if (n.done) { job.over = true; break; }
          job.next = String(n.value).replace(/;.*$/, '').replace(/[^\x20-\x7e]/g, '').trim();
          if (!job.next) { job.next = null; job.read++; continue; }
        }
        const text = job.next, size = text.length + 1, j = job;
        if (j.out && j.out + size > ROOM) break;
        j.next = null;
        j.out += size;
        const at = ++j.read;
        waiting.push({ done(answer) {
          if (job !== j || j.stopping) return;
          j.out -= size;
          if (answer !== 'ok') { const why = ERRORS[answer.slice(6)]; halt(new Error(`It refused line ${at}, ${text}${why ? `: ${why}` : ` (${answer})`}.`)); return; }
          j.answered = at;
          pump();
          if (j.over && !j.out) ended();
        } });
        link.write(`${text}\n`).catch(() => {});
      }
    };

    const poll = setInterval(() => {
      if (gone) return;
      // Asked 30 times in a row and nothing said.
      if (job && !job.stopping && ++silent > 30) { const err = new Error('It stopped answering. Turn it off at its switch.'); halt(err); }
      link.write('?').catch(() => {});
    }, 150);
    const machine = {
      hear, status,
      // Whether it is still answering.
      get alive() { return !gone && Date.now() - seen < 1500; },
      async read() {
        settings = {};
        await must('$$');
        await wait(50);
        return { width: settings[130] || 0, height: settings[131] || 0, maxS: settings[30] || 0, limits: settings[21] === 1, homing: settings[22] === 1, laserMode: settings[32] === undefined ? null : settings[32] === 1 };
      },
      // One short move; ok when the board has taken it, not when it is done.
      // False at the end of its soft limits.
      async jog(dx, dy, speed) {
        const a = await send(`$J=G91 G21 X${dx.toFixed(3)} Y${dy.toFixed(3)} F${Math.round(speed * 60)}`);
        if (a === 'error:15') return false;
        if (a !== 'ok') throw new Error(`The laser refused to move (${a}).`);
        return true;
      },
      stop: () => link.write('\x85'),
      // Straight to a place, counted from the origin, the laser off.
      async go(x, y, speed) {
        const a = await send(`$J=G90 G21 X${x.toFixed(3)} Y${y.toFixed(3)} F${Math.round(speed * 60)}`, 60000);
        if (a === 'error:15') throw new Error('That is outside the machine\'s limits.');
        if (a !== 'ok' && a !== 'reset') throw new Error(`The laser refused to move (${a}).`);
      },
      // Once it stands still.
      async rest() { do await wait(200); while (!gone && ['Jog', 'Run', 'Home'].includes(status.state)); },
      home: () => must('$H', 120000),
      // Where the head is becomes 0, 0. The board keeps it.
      zero: () => must('G10 L20 P1 X0 Y0'),
      laserMode: () => must('$32=1'),
      // Runs lines of G-code, and may fire the laser: only for a job the user
      // has said to begin. Resolves true when it is done, false when stopped.
      burn(lines) {
        if (job) throw new Error('A job is already running.');
        silent = 0;
        return new Promise((done, fail) => { job = { lines: lines[Symbol.iterator](), next: null, read: 0, answered: 0, out: 0, over: false, stopping: false, done, fail }; pump(); tell(); });
      },
      get burning() { return !!job; },
      // Lines done, of those given to burn().
      get answered() { return job?.answered || 0; },
      hold: () => link.write('!'),
      resume: () => link.write('~'),
      async halt() { const j = job; if (!j) return; const { done } = j; j.fail = () => done(false); await halt(new Error('Stopped.')); },
      off: () => must('M5'),
      // After a limit switch: a reset, which keeps the position, then unlocked.
      async free() {
        drop('reset');
        await now(0x18);
        await wait(1200);
        await must('$X');
      },
      async end() {
        gone = true;
        clearInterval(poll);
        // In the middle of a job a reset is what turns the laser off at once.
        try { await link.write(job ? '\x18' : '\x85'); await link.write('M5\n'); } catch { /* it is unplugged */ }
        ended(new Error('The connection was lost. If the laser is still on, turn it off at its switch.'));
        drop('gone');
      },
    };
    // Many boards start again when the port opens.
    machine.ready = (async () => {
      for (let i = 0; i < 40 && !seen; i++) await wait(150);
      if (!seen) { await machine.end(); throw new Error('Nothing on that port answered as a GRBL laser.'); }
    })();
    return machine;
  },
};
