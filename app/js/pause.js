// Pause Processes, at the end of the menu line. Paused,
// nothing carries on by itself (halt.js gate()): agents' calls wait, in the
// main process too, so they outlive a reload; a file being opened is put down
// and opened again on Resume, since one read halfway would mix its pictures
// with another tab's; checks going through pages or documents stop at the next.
// The app itself is free meanwhile: saving, the extensions, anything. What
// can't stop halfway (a save, an export, a script) finishes first: Pausing….
//
// The main process owns the item (electron/main.js), so it can be pressed over
// the loading shield and over a question; one put up by the work itself (ask()'s
// waits) is taken away and asked again if need be.
// It outlives a reload, since turning an extension on or off is one.

import { setPaused, paused, onPause, gate, stuck, atWork, onWork, setBusy, ownDone, stopSteps, stopCount } from './halt.js';
import { tight } from './memory.js';
import { flash } from './editor.js';
import * as loading from './loading.js';
import { keep } from './reload.js';

setBusy(loading.busy, loading.Cancelled);

let still = false, timer = 0, short = false, look = 0;
const others = new Set();   // () => whether something else is still going
export const alsoGoing = (fn) => others.add(fn);

// fn(wanted) once everything has come to rest: clears leftovers (tabs.js).
let rest = null;
export const onRest = (fn) => { rest = fn; };

const going = () => loading.busy() || (atWork() && !stuck()) || [...others].some((fn) => fn());

const say = () => window.bridge?.backdoor?.pause?.(paused(), still, short);
// At rest, whether memory is short all the same: then Stop All Processes is
// offered (electron/pause-watch.js).
function lookSoon(ms = 4000) {
  clearTimeout(look);
  look = setTimeout(async () => {
    if (!paused() || !still) return;
    const now = !loading.busy() && await tight();
    if (!paused() || !still) return;
    if (now !== short) { short = now; say(); }
    lookSoon(10000);
  }, ms);
}

function draw() {
  clearInterval(timer);
  if (paused() && !still) {
    still = !going();
    if (!still) timer = setInterval(() => { if (!going()) draw(); }, 150);
    else {
      Promise.resolve(rest?.(() => paused())).catch((err) => console.error('Could not clear the leftovers:', err));
      lookSoon();
    }
  }
  say();
}

function set(on) {
  still = short = false;
  clearTimeout(look);
  setPaused(on);
  if (on) {
    loading.putDown();
    for (const d of document.querySelectorAll('dialog[data-waits]')) d.close();
  }
}
onPause(draw);
onWork(() => { if (paused()) draw(); });
// The menu item's id (commands.js run()). Not a command: an agent that paused
// the app could never go on.
export const PAUSE = 'pause-processes', STOP_ALL = 'stop-all-processes';

// Stop All Processes, beside it when pausing hasn't helped: everything going
// or waiting to go on ends for good, and the pause with it. Only what would
// leave a file half written (a save) finishes first.
const enders = new Set();
export const onStopAll = (fn) => enders.add(fn);   // claude.js: agents and scripts
export function stopEverything() {
  stopSteps();
  loading.stop();
  for (const fn of enders) { try { fn(); } catch (err) { console.error(err); } }
  set(false);
  flash('Everything is stopped.');
}
export const togglePause = () => set(!paused());
export const pauseState = () => (!paused() ? 'off' : still ? 'paused' : 'pausing');

// Files put down, each until it is opened again: { path, mine }, mine when the
// user was opening it, not an agent (whose call ends with a reload).
const down = new Set();
let reopen = null;
export const onReopen = (fn) => { reopen = fn; };   // tabs.js: opens a path

// Waits for Resume before the file at path is opened again. Resolves false if
// everything was stopped instead; throws Halted if an agent was opening it
// and is stopped.
export async function untilResumed(path) {
  const file = { path, mine: !atWork() }, born = stopCount();
  down.add(file);
  try {
    await gate(() => born !== stopCount());
    await ownDone();
    while (loading.busy()) await new Promise((r) => setTimeout(r, 100));
    return born === stopCount();
  } finally { down.delete(file); }
}
export const filesDown = () => [...down].map((f) => f.path).filter(Boolean);

keep('pause', {
  save: () => (paused() ? { files: [...down].filter((f) => f.mine && f.path).map((f) => f.path) } : null),
  restore: (s) => {
    if (!s) return;
    set(true);
    for (const path of Array.isArray(s.files) ? s.files : []) if (typeof path === 'string') untilResumed(path).then((on) => on && reopen?.(path)).catch(() => {});
  },
});

// Called once the page has started: the main process may still be holding
// calls for the page before, which this one hasn't taken over.
export function pauseReady() { draw(); }
