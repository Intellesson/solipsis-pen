// When the Burn Ward comes up and goes: after some minutes without the mouse or
// the keyboard. The same file in every app of the suite.
// o: { key (localStorage), bridge() -> { show, hide } or nothing, busy() (true
// while the screen is being watched: something plays, records or goes out) }.
import { cleanSettings } from './minutes.js';

const HEARD = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focus'];
export function idle({ key, bridge, busy = () => false }) {
  let last = Date.now(), timer = 0, up = false, place = '';
  // Read afresh: another window may have changed it.
  const settings = () => { try { return cleanSettings(JSON.parse(localStorage.getItem(key))); } catch { return cleanSettings(null); } };
  const store = (change) => { localStorage.setItem(key, JSON.stringify({ ...settings(), ...change })); wait(); };

  // One timer that looks when it could be time, instead of one set again at each move.
  function wait() {
    clearTimeout(timer);
    const { on, minutes } = settings();
    if (!on || up || !bridge()) return;
    if (busy()) last = Math.max(last, Date.now() - minutes * 60000 + 15000);
    const left = last + minutes * 60000 - Date.now();
    if (left <= 0) { start(); return; }
    timer = setTimeout(wait, Math.min(left, 2 ** 30) + 20);
  }
  async function start() {
    if (up || !bridge()) return;
    up = true;
    clearTimeout(timer);
    // Resolves when it has gone again, or at once if it couldn't be shown (minimised).
    await bridge().show().catch(() => false);
    up = false;
    last = Date.now();
    wait();
  }
  function active(e) {
    // A move that goes nowhere: the browser sends one when things change under a still mouse.
    if (e.type === 'pointermove') {
      const at = `${e.screenX},${e.screenY}`;
      if (at === place) return;
      place = at;
    }
    last = Date.now();
    if (!up) return;
    // What takes it away does nothing else.
    if (e.type === 'keydown') { e.preventDefault(); e.stopImmediatePropagation(); }
    bridge().hide();
  }
  for (const ev of HEARD) window.addEventListener(ev, active, { capture: true, passive: ev !== 'keydown' });
  // Settings changed in another window of ours.
  const changed = (e) => { if (e.key === key) wait(); };
  window.addEventListener('storage', changed);
  wait();
  return {
    settings, store,
    // A moment later, so letting go of the mouse or the key doesn't end it at once.
    now: () => setTimeout(start, 400),
    up: () => up, idle: (ms) => { last = Date.now() - ms; wait(); },   // for trying it
    dispose() {
      clearTimeout(timer);
      for (const ev of HEARD) window.removeEventListener(ev, active, { capture: true });
      window.removeEventListener('storage', changed);
      if (up) bridge().hide();
    },
  };
}
