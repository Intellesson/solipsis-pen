// The job's G-code sent to the laser, and nothing else: no page, so it can be
// tried in Node (test/laser.mjs). index.js asks the user first.

// Before the job: the origin and speeds it counts on. After it: a wait until
// the head has really stopped, and the laser off once more.
const FIRST = ['G54', 'G94'], LAST = ['G4 P0.01', 'M5'];

export const count = (text) => { let n = 0; for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++; return n + FIRST.length + LAST.length + 1; };
export function* lines(text) {
  yield* FIRST;
  for (let i = 0; i <= text.length;) { const end = text.indexOf('\n', i), to = end < 0 ? text.length : end; yield text.slice(i, to); i = to + 1; }
  yield* LAST;
}
export const runGcode = (machine, text) => machine.burn(lines(text));

// Round the job's edges with the laser off: jogs can't fire it. on(): whether
// to go on.
export async function frame(machine, [x0, y0, x1, y1], speed, on) {
  await machine.off();
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) { if (!on()) return false; await machine.go(x, y, speed); }
  await machine.rest();
  return on();
}
