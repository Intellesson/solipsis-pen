// The page's memory. Reading a big file leaves gigabytes of leftovers behind
// that the engine clears only when it feels short; meanwhile the page looks
// full, and one large thing made then can stop it for good. sweep() clears
// them (main.js turns the engine's gc on with js-flags), and swept() does so
// whenever GROWTH more has piled up since: long jobs call it at their turns
// (loading.js measure()). used() and limit() are bytes; used() counts
// leftovers too, so sweep before judging by it.

const GROWTH = 384 * 1048576;
const memory = () => globalThis.performance?.memory;
export const used = () => memory()?.usedJSHeapSize || 0;
export const limit = () => memory()?.jsHeapSizeLimit || Infinity;

let floor = 0, sweeping = null;
export function sweep() {
  if (typeof globalThis.gc !== 'function') return Promise.resolve();
  sweeping ||= Promise.resolve(globalThis.gc({ type: 'major', execution: 'async' })).catch(() => {}).then(() => { sweeping = null; floor = used(); });
  return sweeping;
}
export async function swept() {
  const now = used();
  if (now < floor) floor = now;
  if (now - floor > GROWTH) await sweep();
  if (pressed && performance.now() - looked > LOOK) {
    looked = performance.now();
    if (await tight()) await pressed();
  }
}

// Leftovers of ordinary work (books looked through, saved, an agent's pictures)
// are cleared in a quiet moment too, or they pile up to gigabytes over an
// evening: when PILE more has gathered and nobody has touched the mouse or
// the keyboard for a while. busy() says when not to (a file being read clears
// up after itself).
const PILE = 256 * 1048576, QUIET = 4000, ROUND = 10000;
export function sweepWhenQuiet(busy) {
  let touched = 0;
  for (const ev of ['pointermove', 'pointerdown', 'wheel', 'keydown']) window.addEventListener(ev, () => { touched = performance.now(); }, { capture: true, passive: true });
  return setInterval(() => {
    const now = used();
    if (now < floor) floor = now;
    if (now - floor > PILE && performance.now() - touched > QUIET && !busy()) sweep();
  }, ROUND);
}

// Running short: what is really in use is past SHARE of the engine's limit,
// or the computer itself is nearly out of memory with a good part of it ours.
const SHARE = 0.55, LOOK = 1500, FREE = 700 * 1048576, OURS = 1200 * 1048576;
let looked = 0, pressed = null;
export async function tight() {
  if (used() > limit() * SHARE) {
    await sweep();
    if (used() > limit() * SHARE) return true;
  }
  const m = await room();
  return !!m && m.free < FREE && m.ours > OURS;
}
// The computer's free memory and what this page has, in bytes, or null.
export const room = async () => (await globalThis.window?.bridge?.memory?.().catch(() => null)) || null;
// fn (async) is called while a long job runs and memory is short, null for no one.
export function whenTight(fn) { pressed = fn; }
