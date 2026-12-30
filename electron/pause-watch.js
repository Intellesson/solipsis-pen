// What the buttons at the end of the menu line say (main.js): Pause
// Processes, and Stop All Processes beside it only while a pause hasn't
// helped: AFTER ms on something still hasn't come to rest, or the page has
// said nothing at all (it may be frozen), or the window stopped answering, or
// memory is still short with everything at rest. No Electron, test/halt.mjs.

const AFTER = 10000;

// show({ state, offer, stopping }) at every change.
function watch(show, after = AFTER) {
  let state = 'off', heardOf = true, late = false, short = false, frozen = false, stopping = false, timer = null;
  const offer = () => state !== 'off' && (late || short || frozen || stopping);
  const draw = () => show({ state, offer: offer(), stopping });
  const clear = () => { clearTimeout(timer); timer = null; late = false; };
  const begin = () => { timer ||= setTimeout(() => { late = true; draw(); }, after); };
  return {
    // The first button: whether the page is to be told. A press the page
    // hasn't answered yet isn't followed by another, which would undo it.
    press() {
      if (!heardOf) return false;
      if (state === 'off') { state = 'pausing'; heardOf = false; begin(); draw(); }
      return true;
    },
    stop() { if (stopping || !offer()) return false; stopping = true; draw(); return true; },
    // The page's word: 'off', 'pausing' or 'paused', and whether memory is short.
    heard(s, isShort = false) {
      heardOf = true;
      state = s;
      if (s === 'pausing') begin(); else clear();
      if (s === 'off') stopping = false;
      short = s === 'paused' && isShort;
      draw();
    },
    answers(yes) { frozen = !yes; draw(); },
  };
}

module.exports = { watch, AFTER };
