// Watching the mouse, as cheaply as can be: while it moves over the canvas,
// the time between frames and how long each move waited. Frames are only
// asked for while it moves. When a few seconds of it have been slow, a closer
// look is taken over the next ones: what the page's code was doing (the
// browser's own sampling profiler, on through a header of main.js serve()) and
// how each long frame was spent.

import { middle, isSlow, byPlace, inCode } from './diagnose.js';

const LOOK = 2000, STILL = 250, KEEP = 40;

// heard.slow(measured) when it has been slow, heard.speed(ms, slow) now and then.
export function watch(target, heard) {
  let frames = [], waits = [], last = 0, moved = 0, id = 0, told = 0;
  let look = null;   // the closer look: { frames, long, profiler }
  let seen = null, sink = null;   // sink: where long frames are noted
  try {
    seen = new PerformanceObserver((l) => { if (sink) sink.push(...l.getEntries()); });
    seen.observe({ type: 'long-animation-frame' });
  } catch { seen = null; }

  const begin = () => {
    look = { frames: [], long: [], time: 0, profiler: null };
    sink = look.long;
    try { look.profiler = new Profiler({ sampleInterval: 10, maxBufferSize: 2000 }); } catch { /* the header isn't there: an older main process */ }
  };
  const finish = async () => {
    const l = look;
    look = null;
    const trace = await l.profiler?.stop().catch(() => null);
    // The last long frames are told of a moment late.
    await new Promise((r) => setTimeout(r, 100));
    if (sink === l.long) sink = null;
    if (!isSlow(l.frames, waits)) return;
    const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
    const total = sum(l.frames, (x) => x);
    heard.slow({
      frame: Math.round(middle(l.frames)), wait: Math.round(middle(waits)), total,
      // Long frames don't list every script, and the profiler misses what the
      // browser does for one: whichever saw more.
      code: Math.min(total, Math.max(sum(l.long, (e) => sum(e.scripts, (s) => s.duration)), inCode(trace) * total)),
      draw: Math.min(total, sum(l.long, (e) => (e.styleAndLayoutStart ? Math.max(0, e.startTime + e.duration - e.styleAndLayoutStart) : 0))),
      places: byPlace(trace), sampled: !!trace,
    });
  };

  const frame = (now) => {
    id = 0;
    const ms = now - last;
    last = now;
    if (performance.now() - moved > STILL + ms) {
      // The mouse has come to rest; a look not long enough goes on when it moves again.
      return;
    }
    id = requestAnimationFrame(frame);
    // Past 2 s something held the page altogether (a file being opened); not the mouse's speed.
    if (ms > 2000) return;
    frames.push(ms);
    if (frames.length > KEEP) frames.shift();
    if (look) {
      look.frames.push(ms);
      if ((look.time += ms) > LOOK) finish();
    }
    if (now - told > 500 && frames.length > 2) {
      told = now;
      const slow = isSlow(frames, waits);
      heard.speed(middle(frames), slow);
      if (slow && !look && heard.ready()) begin();
    }
  };
  const move = (e) => {
    moved = performance.now();
    waits.push(moved - e.timeStamp);
    if (waits.length > KEEP) waits.shift();
    if (!id) { frames = []; waits = waits.slice(-1); last = moved; id = requestAnimationFrame(frame); }
  };
  target.addEventListener('pointermove', move, { capture: true, passive: true });
  return () => {
    target.removeEventListener('pointermove', move, { capture: true });
    cancelAnimationFrame(id);
    seen?.disconnect();
    look?.profiler?.stop().catch(() => {});
    look = null;
  };
}
