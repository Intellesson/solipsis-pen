// Stopping an agent's work in the page (app/js/halt.js).
import assert from 'node:assert/strict';
import { agentWork, atWork, halt, halting, checkHalt, onWork, guarded, Halted } from '../app/js/halt.js';
import * as mod from '../app/js/runs.js';

const tick = () => new Promise((r) => setTimeout(r, 1));
let told = 0;
onWork(() => { told++; });

// A stop with nothing going leaves nothing behind.
halt();
assert.equal(halting(), false);
assert.equal(await agentWork(async () => 5), 5);
assert.equal(told, 2);

// A job of many steps ends at its next step, and the tools inside it too.
let steps = 0;
const job = agentWork(async () => {
  for (let i = 0; i < 100; i++) { checkHalt(); steps++; await agentWork(tick); }
});
await tick(); await tick();
assert.equal(atWork(), true);
halt();
await assert.rejects(job, Halted);
assert.ok(steps < 100);
// Over: the next job runs.
assert.equal(atWork(), false);
assert.equal(halting(), false);
assert.equal(await agentWork(async () => 'next'), 'next');

// A script's app: the same until it is stopped, then every call throws.
class Shape { constructor(n) { this.n = n; } }
const pages = { count: () => 3 }, state = { list: [1] };
const app = { add: (a, b) => a + b, Shape, state, pages, runs: mod, self() { return this === app; } };
const s = { stopped: false, nested: new Set([pages]) }, a = guarded(app, s);
assert.equal(a.add(1, 2), 3);
assert.equal(new a.Shape(4).n, 4);
assert.equal(a.state, state);
assert.equal(a.pages.count(), 3);
assert.equal(a.self(), true);
assert.equal(a.add, a.add);
assert.equal(Object.keys(a.runs).length, Object.keys(mod).length);
let rounds = 0;
const loop = (async () => { for (;;) { a.add(1, 1); rounds++; await tick(); } })();
await tick();
s.stopped = true;
await assert.rejects(loop, Halted);
assert.throws(() => a.pages.count(), Halted);
assert.equal(app.add(1, 2), 3);
// Paused: work waits at its next gate, and goes on from there.
{
  const { setPaused, paused, gate, stuck } = await import('../app/js/halt.js');
  let n = 0;
  const count = agentWork(async () => { for (let i = 0; i < 5; i++) { await gate(); n++; await tick(); } return 'done'; });
  await tick();
  setPaused(true);
  await tick(); await tick();
  const at = n;
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(n, at);
  assert.equal(stuck(), true);
  setPaused(false);
  assert.equal(await count, 'done');
  assert.equal(n, 5);
  assert.equal(stuck(), false);
  // Stopping while paused ends it, and it stays paused.
  setPaused(true);
  const never = agentWork(async () => { await gate(); return 'ran'; });
  await tick();
  halt();
  await assert.rejects(never, Halted);
  assert.equal(paused(), true);
  setPaused(false);
  // Work begun during a pause runs through it, and waits at the next one.
  {
    const { stepGate } = await import('../app/js/halt.js');
    const before = stepGate();
    setPaused(true);
    const during = stepGate();
    let waits = true;
    const held = before().then(() => { waits = false; });
    await during();
    await tick();
    assert.equal(waits, true);
    setPaused(false);
    await held;
    setPaused(true);
    let next = true;
    const later = during().then(() => { next = false; });
    await tick();
    assert.equal(next, true);
    setPaused(false);
    await later;
    // Let go, held work waits for what the user began in the pause.
    const { whilePaused } = await import('../app/js/halt.js');
    const third = stepGate(), order = [];
    setPaused(true);
    const old = third().then(() => order.push('held'));
    const own = whilePaused(async () => { for (let i = 0; i < 4; i++) await tick(); order.push('own'); });
    await tick();
    setPaused(false);
    await Promise.all([old, own]);
    assert.deepEqual(order, ['own', 'held']);
    setPaused(true);
  }
  // One no longer wanted stops waiting.
  let gone = false;
  const off = gate(() => gone);
  gone = true;
  halt();
  await off;
  setPaused(false);
}
// Stop All Processes: held work and work begun in the pause both end.
{
  const { setPaused, stepGate, stopSteps, setBusy } = await import('../app/js/halt.js');
  class Ended extends Error {}
  setBusy(() => false, Ended);
  const old = stepGate();
  setPaused(true);
  const own = stepGate(), held = old();
  await own();
  stopSteps();
  await assert.rejects(held, Ended);
  await assert.rejects(own(), Ended);
  setPaused(false);
  await assert.rejects(old(), Ended);
  await stepGate()();
}
// When it is offered (electron/pause-watch.js).
{
  const { watch } = (await import('../electron/pause-watch.js')).default;
  let now; const w = watch((x) => { now = x; }, 30), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  assert.equal(w.stop(), false);
  // A pause that takes hold in time: never.
  assert.equal(w.press(), true); w.heard('pausing'); w.heard('paused'); await wait(50);
  assert.deepEqual(now, { state: 'paused', offer: false, stopping: false });
  // Memory still short: yes, until it isn't.
  w.heard('paused', true); assert.equal(now.offer, true);
  w.heard('paused'); assert.equal(now.offer, false);
  w.heard('off'); assert.equal(now.state, 'off');
  // Something won't come to rest.
  w.press(); w.heard('pausing'); assert.equal(now.offer, false); await wait(50); assert.equal(now.offer, true);
  w.heard('paused'); assert.equal(now.offer, false);
  w.heard('off');
  // A page that says nothing: a second press isn't passed on, and stopping goes once.
  assert.equal(w.press(), true); assert.equal(w.press(), false); await wait(50);
  assert.equal(now.offer, true); assert.equal(w.stop(), true); assert.equal(w.stop(), false);
  assert.equal(now.stopping, true);
  w.heard('off'); assert.deepEqual(now, { state: 'off', offer: false, stopping: false });
}
console.log(`halt: all good (stopped after ${steps} steps and ${rounds} rounds)`);
