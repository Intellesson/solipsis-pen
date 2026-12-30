// Stopping what an agent has the app doing. Ending the agent's program isn't
// enough: a call it already made carries on in the page, and one that goes
// through a whole Document Chain opens every document in it. So each tool runs
// inside agentWork(), halt() asks the ones under way to end, and work that
// takes many steps calls checkHalt() before each. No DOM.
//
// Pausing (pause.js is the button): while paused() is on, whatever awaits
// gate() between its steps waits there until it is off again or the agent
// whose work it is has been stopped.

let working = 0, halted = false, held = false, pauses = 0, stops = 0;
const waiting = new Set(), pausers = new Set();
const watchers = new Set();

// Thrown out of checkHalt() once the user has stopped the agent.
export class Halted extends Error {
  constructor() { super('The user stopped this. Do nothing more until they ask.'); }
}

// Whether an agent's tool is running in the page.
export const atWork = () => working > 0;
export const halting = () => halted;
// fn() whenever atWork() may have changed. Returns what stops it.
export const onWork = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
const tell = () => { for (const fn of [...watchers]) { try { fn(); } catch (err) { console.error(err); } } };

// Runs one tool. Tools may run others: it is over when the outermost is.
export async function agentWork(fn) {
  checkHalt();
  working++;
  if (working === 1) tell();
  try {
    return await fn();
  } finally {
    working--;
    if (!working) { halted = false; tell(); }
  }
}

export function halt() { if (working) halted = true; wake(); }

export const paused = () => held;
// fn() whenever paused() changes. Returns what stops it.
export const onPause = (fn) => { pausers.add(fn); return () => pausers.delete(fn); };
export function setPaused(on) {
  if (held === !!on) return;
  held = !!on;
  if (held) pauses++;
  for (const fn of [...pausers]) { try { fn(); } catch (err) { console.error(err); } }
  if (!held) wake();
}
// Whether something is waiting at a gate.
export const stuck = () => waiting.size > 0;
// Those waiting look again whether they still have to.
export function wake() { for (const go of [...waiting]) go(); }
// Waits while paused. off() says that what waits is no longer wanted.
export async function gate(off = null) {
  while (held && !halted && !off?.()) {
    await new Promise((resolve) => {
      const go = () => { waiting.delete(go); resolve(); };
      waiting.add(go);
      tell();
    });
  }
  checkHalt();
}
// A gate for work of many steps, made as the work begins: it waits as gate()
// does, but not for a pause the work was begun in, since that is the user
// doing something while everything else is held. Let go again, it first lets
// what the user began meanwhile finish, or the two would take turns at the
// document in front.
export function stepGate() {
  const own = held ? pauses : 0, born = stops;
  const over = () => born !== stops;
  const check = () => { if (over()) throw new Gone(); };
  return async (off = null) => {
    check();
    if (held && pauses === own) { checkHalt(); return; }
    const waits = held, let_go = () => over() || off?.();
    await gate(let_go);
    check();
    if (!waits) return;
    if (!own) await ownDone();
    while (isBusy()) await new Promise((r) => setTimeout(r, 100));
    await gate(let_go);
    check();
  };
}
// Stop All Processes: every job going by stepGate() ends at its next step, the
// user's own too, and what waits to begin again on Resume is dropped.
export function stopSteps() { stops++; wake(); }
export const stopCount = () => stops;
// Whether a file is loading or being written, and what a job stopped that way
// is ended with, the same as by Cancel (pause.js says).
let isBusy = () => false, Gone = Halted;
export const setBusy = (fn, Ended = Halted) => { isBusy = fn; Gone = Ended; };
// What the user begins while paused and that takes a while (Save All in Chain).
const mine = new Set();
export async function whilePaused(fn) {
  if (!held) return fn();
  const job = Promise.resolve().then(fn);
  mine.add(job);
  try { return await job; } finally { mine.delete(job); }
}
export async function ownDone() { while (mine.size) await Promise.allSettled([...mine]); }
export function checkHalt() { if (halted) throw new Halted(); }

// The app as a script gets it: once job.stopped, every function it calls
// throws, which ends a script going round a loop.
export function guarded(app, job) {
  const seen = new Map();
  const wrap = (v, owner) => {
    if (typeof v !== 'function' && Object.prototype.toString.call(v) !== '[object Module]' && !job.nested?.has(v)) return v;
    if (!seen.has(v)) {
      seen.set(v, typeof v === 'function'
        ? new Proxy(v, { apply: (f, self, args) => { if (job.stopped) throw new Halted(); return Reflect.apply(f, self === seen.get(owner) ? owner : self, args); } })
        : layer(v));
    }
    return seen.get(v);
  };
  const layer = (o) => new Proxy(o, { get: (t, k) => wrap(Reflect.get(t, k), o) });
  const top = layer(app);
  seen.set(app, top);
  return top;
}
