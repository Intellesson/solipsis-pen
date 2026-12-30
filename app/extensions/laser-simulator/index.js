// Simulated Laser: a port with a pretend GRBL board on the end of it. It starts
// somewhere on its bed, keeps a queue of moves, runs jobs as fast as they ask,
// holds, goes on and resets, and trips a limit switch where the bed ends.
// Nothing is burned; board.burnt says where it would have been.

import { addPort } from '/ext/laser-connection/index.js';

const BED = { w: 415, h: 390 }, PLANNER = 15, BUFFER = 128;

export function board(say, { fast = 1 } = {}) {
  // at: where the head is on the bed; it reports from where it was turned on.
  const start = { x: 150, y: 120 }, at = { ...start }, set = { 20: 0, 21: 1, 22: 0, 30: 1000, 32: 1, 130: 430, 131: 400 };
  // unread: lines it was sent and hasn't taken; origin: where 0, 0 is; aim: where the last move ends.
  let state = 'Idle', queue = [], unread = [], pin = '', last = performance.now(), line = '', chars = 0;
  let origin = { x: 0, y: 0 }, aim = { x: 0, y: 0 }, feed = 0, power = 0, on = '', mode = 1;
  const burnt = [], me = { burnt, lost: 0, jogged: 0 };

  const wipe = () => { queue = []; unread = []; chars = 0; line = ''; power = 0; on = ''; mode = 1; aim = { x: at.x - start.x, y: at.y - start.y }; };
  const answer = (t) => say(`${t}\r\n`);

  const move = (left) => {
    while (left > 0 && queue.length && (state === 'Jog' || state === 'Run')) {
      const j = queue[0], far = Math.hypot(j.dx, j.dy), go = Math.min(far, j.v * left), k = far ? go / far : 1, from = { ...at };
      left -= far ? go / j.v : 0;
      at.x += j.dx * k;
      at.y += j.dy * k;
      if (j.s > 0 && far) burnt.push({ x0: from.x - start.x - origin.x, y0: from.y - start.y - origin.y, x: at.x - start.x - origin.x, y: at.y - start.y - origin.y, s: j.s, jog: j.jog });
      if (j.jog) me.jogged += go;
      j.dx *= 1 - k;
      j.dy *= 1 - k;
      if (far - go < 1e-6) queue.shift();
      const x = at.x <= 0 || at.x >= BED.w, y = at.y <= 0 || at.y >= BED.h;
      if (x || y) {
        // The head stops against the frame.
        at.x = Math.min(BED.w, Math.max(0, at.x));
        at.y = Math.min(BED.h, Math.max(0, at.y));
        pin = `${x ? 'X' : ''}${y ? 'Y' : ''}`;
        wipe();
        state = 'Alarm';
        answer('ALARM:1');
      } else pin = '';
    }
    if ((state === 'Jog' || state === 'Run') && !queue.length) state = 'Idle';
  };

  const push = (x, y, v, s, jog) => { queue.push({ dx: x - aim.x, dy: y - aim.y, v: Math.max(0.1, v) * fast, s, jog }); aim = { x, y }; if (state === 'Idle') state = jog ? 'Jog' : 'Run'; };
  // One line taken and answered; false while it has to wait.
  const take = (text) => {
    if (text === '$$') { answer(`${Object.entries(set).map(([k, v]) => `$${k}=${v}`).join('\r\n')}\r\nok`); return true; }
    if (text === '$X') { if (state === 'Alarm') state = 'Idle'; answer('[MSG:Caution: Unlocked]\r\nok'); return true; }
    if (state === 'Alarm') { answer('error:9'); return true; }
    const s = /^\$(\d+)=([\d.]+)$/.exec(text);
    if (s) { set[s[1]] = Number(s[2]); answer('ok'); return true; }
    const jog = /^\$J=(G9[01]) G21 X(-?[\d.]+) Y(-?[\d.]+) F([\d.]+)$/.exec(text);
    if (jog) {
      if (state === 'Run' || state === 'Hold') { answer('error:8'); return true; }
      if (queue.length >= PLANNER) return false;
      const abs = jog[1] === 'G90', x = Number(jog[2]), y = Number(jog[3]);
      push(abs ? x + origin.x : aim.x + x, abs ? y + origin.y : aim.y + y, Number(jog[4]) / 60, on && !set[32] ? power : 0, true);
      answer('ok');
      return true;
    }
    if (text.startsWith('$')) { answer('error:3'); return true; }
    const words = [...text.matchAll(/([A-Z])\s*(-?[\d.]+)/g)].map((m) => [m[1], Number(m[2])]), has = (l, n) => words.some(([a, b]) => a === l && (n === undefined || b === n)), get = (l) => words.find(([a]) => a === l)?.[1];
    if (words.some(([l, n]) => (l === 'G' && ![0, 1, 4, 10, 17, 21, 54, 90, 94].includes(n)) || (l === 'M' && ![2, 3, 4, 5, 7, 8, 9, 30].includes(n)))) { answer('error:20'); return true; }
    // These wait until the head has stopped.
    const waits = has('G', 4) || has('G', 10) || has('M');
    if (waits && queue.length) return false;
    if (queue.length >= PLANNER) return false;
    if (has('G', 4)) { answer('ok'); return true; }
    if (has('G', 10)) { origin = { x: at.x - start.x, y: at.y - start.y }; answer('ok'); return true; }
    if (has('M', 3) || has('M', 4)) on = has('M', 3) ? 'M3' : 'M4';
    if (has('M', 5) || has('M', 2) || has('M', 30)) { on = ''; power = 0; }
    if (has('S')) power = Math.min(1, get('S') / set[30]);
    if (has('F')) feed = get('F') / 60;
    if (has('G', 0)) mode = 0; else if (has('G', 1)) mode = 1;
    if (has('X') || has('Y')) {
      if (mode && !feed) { answer('error:22'); return true; }
      push(has('X') ? get('X') + origin.x : aim.x, has('Y') ? get('Y') + origin.y : aim.y, mode ? feed : 150, on && (mode || !set[32]) ? power : 0, false);
    }
    answer('ok');
    return true;
  };
  const read = () => { while (unread.length && state !== 'Hold') { const [text, size] = unread[0]; if (!take(text)) break; unread.shift(); chars -= size; } };

  const timer = setInterval(() => {
    const now = performance.now();
    // Short steps, so what is waiting goes in as room is made.
    for (let left = Math.min(0.5, (now - last) / 1000); left > 0; left -= 0.002) { move(Math.min(left, 0.002)); read(); }
    last = now;
  }, 10);

  return Object.assign(me, {
    take(c) {
      if (c === '?') say(`<${state === 'Hold' ? 'Hold:0' : state}|MPos:${(at.x - start.x).toFixed(3)},${(at.y - start.y).toFixed(3)},0.000|FS:0,0${pin ? `|Pn:${pin}` : ''}|WCO:${origin.x.toFixed(3)},${origin.y.toFixed(3)},0.000>\r\n`);
      else if (c === '\x85') { if (state === 'Jog') { queue = []; aim = { x: at.x - start.x, y: at.y - start.y }; state = 'Idle'; } } else if (c === '!') { if (state === 'Run' || state === 'Jog') state = 'Hold'; } else if (c === '~') { if (state === 'Hold') state = queue.length ? 'Run' : 'Idle'; } else if (c === '\x18') {
        if (state === 'Run') { state = 'Alarm'; answer('ALARM:3'); } else if (state !== 'Alarm') state = 'Idle';
        wipe();
        say("\r\nGrbl 1.1h ['$' for help]\r\n");
      } else {
        // Past what it can hold, a real board loses characters.
        if (++chars > BUFFER) { me.lost++; return; }
        if (c === '\n') { const t = line.trim(); const size = line.length + 1; line = ''; if (t) { unread.push([t, size]); read(); } else chars -= size; } else line += c;
      }
    },
    get state() { return state; },
    get laserOn() { return on; },
    end: () => clearInterval(timer),
  });
}

export function activate(api) {
  addPort(api, {
    id: 'simulated', name: 'Simulated Laser',
    async open({ hear }) {
      let on = true;
      const b = board((text) => setTimeout(() => { if (on) hear(text); }, 2));
      return { async write(text) { if (on) for (const c of text) b.take(c); }, async close() { on = false; b.end(); } };
    },
  });
}
