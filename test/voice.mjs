// Dictation: the WAV the page sends and the main process's check of it, what
// comes back from whisper, and the words while someone is still speaking.
// node test/voice.mjs
import { createRequire } from 'module';
import { wavOf, RATE, FRAME } from '../app/extensions/voice-calls/vad.js';
import { Downsampler } from '../app/extensions/voice-calls/downsample.js';

const require = createRequire(import.meta.url);
const { checkWav, cleanText, looped } = require('../electron/voice.js');

let fails = 0;
const ok = (cond, what) => { if (!cond) { fails++; console.error(`FAIL ${what}`); } };

// A made-up recording: quiet noise, with "speech" (a warbling tone at a
// speaking level) where asked. parts: [[seconds, 'quiet' | 'speech' | 'click']].
function signal(parts, noise = 0.002) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  const out = [];
  for (const [secs, kind] of parts) {
    const n = Math.round(secs * RATE);
    for (let i = 0; i < n; i++) {
      let s = rnd() * 2 * noise;
      if (kind === 'speech') s += 0.2 * Math.sin((2 * Math.PI * (180 + 40 * Math.sin(i / 900)) * i) / RATE) * (0.6 + 0.4 * Math.sin(i / 1300));
      if (kind === 'click' && i < 400) s += 0.5 * (rnd() > 0 ? 1 : -1);
      out.push(s);
    }
  }
  return Float32Array.from(out);
}
// The WAV the page makes is the one the main process takes.
const wav = wavOf(signal([[1, 'speech']]));
ok(checkWav(wav) === null, `wavOf passes checkWav (${checkWav(wav)})`);
ok(checkWav(wav.slice(0, 100)) !== null, 'a cut-off WAV is refused');
const wrong = wav.slice(); new DataView(wrong.buffer).setUint32(24, 44100, true);
ok(checkWav(wrong) !== null, 'another sample rate is refused');
ok(checkWav(new Uint8Array(44 + RATE * 2 * 80)) !== null, 'too long, or not a WAV, is refused');
ok(checkWav('RIFF') !== null, 'a string is refused');

// What whisper made up from nothing comes back as nothing.
for (const junk of ['[BLANK_AUDIO]', ' (music)', '[Music] ♪', '*coughs*', ' you', ' Thanks for watching!', '...', '']) ok(cleanText(junk) === '', `"${junk}" is nothing`);
ok(cleanText(' Draw a red circle.\n Then group it. ') === 'Draw a red circle. Then group it.', 'lines are joined');
ok(cleanText('[BLANK_AUDIO] Make it blue (laughs) please') === 'Make it blue please', 'noises inside are taken out');

// Down to 16 kHz in frames.
const frames = [];
const down = new Downsampler(48000, RATE, FRAME, (f) => frames.push(f));
down.push([new Float32Array(48000).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000))]);
ok(Math.abs(frames.length * FRAME - RATE) <= FRAME, `a second at 48 kHz is a second at 16 kHz (${frames.length} frames)`);
const all = Float32Array.from(frames.flatMap((f) => [...f]));
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
ok(Math.abs(rms(all.subarray(800)) - Math.SQRT1_2) < 0.05, 'a 440 Hz tone keeps its level');
const hi = [];
new Downsampler(48000, RATE, FRAME, (f) => hi.push(...f)).push([new Float32Array(48000).map((_, i) => Math.sin((2 * Math.PI * 15000 * i) / 48000))]);
ok(rms(Float32Array.from(hi).subarray(800)) < 0.1, 'a 15 kHz tone does not fold back down');

// Dictation read while it goes on (live.js), with a reader that says how much it was given.
{
  const { Dictation } = await import('../app/extensions/voice-calls/live.js');
  const loud = () => Float32Array.from({ length: 320 }, (_, i) => Math.sin(i / 3) * 0.2), still = () => new Float32Array(320).fill(0.0001);
  const tick = () => new Promise((r) => setImmediate(r));
  const make = () => {
    const log = [], shown = [];
    const secs = (s) => Math.round(s.length / 1600) / 10;
    const d = new Dictation({
      read: async (s, before) => { log.push(['read', secs(s), before]); return { text: `R${log.length}` }; },
      live: async (s) => { log.push(['live', secs(s)]); return { text: `L${log.length}` }; },
      onText: (t) => shown.push(t),
    });
    return { d, log, shown, go: async (n, f) => { for (let i = 0; i < n; i++) { d.push(f()); await tick(); } } };
  };
  let t = make();
  await t.go(20, still); await t.go(150, loud);
  ok(t.log.length >= 3 && t.log.every((l) => l[0] === 'live') && t.shown.length >= 3, `words come while it goes on: ${JSON.stringify(t.log)}`);
  ok((await t.d.finish()).text.startsWith('R') && t.log.at(-1)[1] === 3.4, 'a short one is read again whole');
  t = make();
  await t.go(20, still); await t.go(500, loud); await t.go(40, still); await t.go(1200, loud);
  const reads = t.log.filter((l) => l[0] === 'read');
  ok(reads.length >= 1 && reads[0][1] < 12, `settled at the pause: ${JSON.stringify(reads)}`);
  ok(t.log.every((l) => l[1] <= 25), 'never more than 25 s at a time');
  await t.d.finish();
  ok(t.log.at(-1)[2].startsWith('R'), 'the rest is read with the words before it');
  t = make();
  await t.go(300, still);
  ok((await t.d.finish()).text === '' && !t.log.length, 'silence is not read');
  ok(looped('can you can you can you can you can you can you') && !looped('No, no, no, that is not what I said.'), 'a stuck reading is told');
}

if (fails) { console.error(`voice: ${fails} failed`); process.exit(1); }
console.log('voice: all good');
