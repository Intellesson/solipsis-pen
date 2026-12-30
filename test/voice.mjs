// Voice calls: where speech starts and stops (vad.js), talking over the app
// (BargeIn), the WAV the page sends and the main process's check of it, what
// comes back from whisper, what is read aloud and in what pieces, and the
// speech engines (electron/speak.js): the voices found, requests checked,
// and the process that answers a line per request. node test/voice.mjs
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Detector, BargeIn, wavOf, RATE, FRAME } from '../app/extensions/voice-calls/vad.js';
import { Downsampler } from '../app/extensions/voice-calls/downsample.js';
import { spoken, sentences, defaultVoice } from '../app/extensions/voice-calls/words.js';

const require = createRequire(import.meta.url);
const { checkWav, cleanText, looped } = require('../electron/voice.js');
const speech = require('../electron/speak.js');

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
function hear(samples, opts) {
  const got = [];
  const d = new Detector({ onUtterance: (u) => got.push(u.length / RATE), ...opts });
  for (let i = 0; i + FRAME <= samples.length; i += FRAME) d.push(samples.subarray(i, i + FRAME));
  return got;
}

// One sentence, with a short pause inside it, is one utterance.
let got = hear(signal([[1, 'quiet'], [1.2, 'speech'], [0.4, 'quiet'], [1.0, 'speech'], [2, 'quiet']]));
ok(got.length === 1, `one utterance from a sentence with a pause (got ${got.length})`);
ok(got[0] > 2.4 && got[0] < 3.4, `its length takes in both halves and a little either side (got ${got[0]?.toFixed(2)} s)`);
// Two sentences with more than a second between them are two.
got = hear(signal([[0.5, 'quiet'], [1, 'speech'], [1.6, 'quiet'], [1, 'speech'], [1.5, 'quiet']]));
ok(got.length === 2, `two utterances across a long pause (got ${got.length})`);
// A click or cough is dropped; silence gives nothing.
ok(hear(signal([[1, 'quiet'], [0.1, 'click'], [2, 'quiet']])).length === 0, 'a click is not speech');
ok(hear(signal([[3, 'quiet']])).length === 0, 'silence is not speech');
// Louder steady noise (a fan) stops counting once the floor has caught up.
got = hear(signal([[1, 'quiet'], [8, 'quiet']], 0.02).map((s, i) => (i < RATE ? s / 10 : s)));
ok(got.length <= 1, `steady noise doesn't keep making utterances (got ${got.length})`);
got = hear(signal([[6, 'quiet'], [1.2, 'speech'], [2, 'quiet']], 0.02));
ok(got.length === 1, `speech over steady noise is heard (got ${got.length})`);
// A near-silent start (noise suppression), then the room's murmur under the
// speech and after it: the end is heard within about a second of the last
// word, not at the cap (the user waited for it).
{
  const hush = signal([[2, 'quiet']], 0.0005);
  const talk = signal([[3, 'speech'], [3, 'quiet']], 0.012);
  const all = new Float32Array(hush.length + talk.length);
  all.set(hush); all.set(talk, hush.length);
  const ends = [];
  const d = new Detector({ onUtterance: () => ends.push(at) });
  let at = 0;
  for (let i = 0; i + FRAME <= all.length; i += FRAME) { at = (i + FRAME) / RATE; d.push(all.subarray(i, i + FRAME)); }
  ok(ends.length === 1 && ends[0] - 5 < 1.3, `the end is heard soon after the last word over a murmur (at ${ends.map((t) => (t - 5).toFixed(2))} s after)`);
}
// Pressing the button sends what has been heard at once.
{
  const got2 = [];
  const d = new Detector({ onUtterance: (u) => got2.push(u.length / RATE) });
  const sp = signal([[0.5, 'quiet'], [1.5, 'speech']]);
  for (let i = 0; i + FRAME <= sp.length; i += FRAME) d.push(sp.subarray(i, i + FRAME));
  d.finish();
  ok(got2.length === 1 && !d.hearing, `finish() sends it (got ${got2.length})`);
}
// Talking on past the cap is cut there and carries on.
got = hear(signal([[0.5, 'quiet'], [5, 'speech'], [1.5, 'quiet']]), { maxMs: 2000 });
ok(got.length >= 2 && Math.abs(got[0] - 2) < 0.05, `cut at the cap (got ${got.map((g) => g.toFixed(2))})`);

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

// What is read aloud.
const md = '## Done\n\nI drew a **red** circle on `b1` and named it [Sun](https://example.com).\n\n```js\nconsole.log(1)\n```\n- grouped it\n- used run_script';
const say = spoken(md);
ok(!/[#*`[\]()]|https?:/.test(say), `no Markdown is read out: ${say}`);
ok(/Done\. I drew a red circle on b1 and named it Sun\. code\. grouped it\. used run script\./.test(say), `reads as sentences: ${say}`);
ok(spoken('word '.repeat(600)).split(' ').length <= 251, 'a long reply is cut');
ok(spoken('See https://example.com/x for more.') === 'See a link for more.', 'a bare address is "a link"');

// Detector.begin: an utterance started from frames already heard carries on
// and ends as usual.
{
  const got = [];
  const d = new Detector({ onUtterance: (u) => got.push(u.length / RATE) });
  const quiet = signal([[1, 'quiet']]);
  for (let i = 0; i + FRAME <= quiet.length; i += FRAME) d.push(quiet.subarray(i, i + FRAME));
  const start = signal([[0.6, 'speech']]);
  const frames = [];
  for (let i = 0; i + FRAME <= start.length; i += FRAME) frames.push(start.slice(i, i + FRAME));
  d.begin(frames);
  ok(d.hearing, 'begin starts an utterance');
  const more = signal([[0.8, 'speech'], [1.5, 'quiet']]);
  for (let i = 0; i + FRAME <= more.length; i += FRAME) d.push(more.subarray(i, i + FRAME));
  ok(got.length === 1 && got[0] > 1.5 && got[0] < 2.0, `it takes in the frames given and what followed (got ${got.map((g) => g.toFixed(2))})`);
}

// Talking over the app. Its own voice comes back through the microphone as
// an echo (what echo cancellation leaves), here 26 dB under the user's.
{
  const echo = (secs) => signal([[secs, 'speech']]).map((s) => s * 0.05);
  const run = (b, samples, from = 0) => {
    for (let i = 0; i + FRAME <= samples.length; i += FRAME) if (b.push(samples.subarray(i, i + FRAME))) return from + i / RATE;
    return null;
  };
  let b = new BargeIn();
  b.start(-54);
  b.learn();
  ok(run(b, echo(10)) === null, 'its own voice, after echo cancellation, is not the user');
  // The user starts at 2 s, over the echo.
  const echoed = echo(3.5);
  const over = signal([[2, 'quiet'], [1.5, 'speech']]).map((s, i) => s + (echoed[i] || 0));
  b = new BargeIn();
  b.start(-54);
  b.learn();
  const at = run(b, over);
  ok(at !== null && at - 2 >= 0.25 && at - 2 <= 0.36, `the user talking over it is heard in about 280 ms (after ${at === null ? 'never' : ((at - 2) * 1000).toFixed(0)} ms)`);
  const frames = b.frames();
  ok(frames.length * FRAME / RATE >= 0.55, `what they said is kept from before they started (${(frames.length * FRAME / RATE).toFixed(2)} s)`);
  // A loud echo is learnt while it starts playing, and isn't taken for the user.
  b = new BargeIn();
  b.start(-54);
  const loudEcho = signal([[0.4, 'quiet'], [8, 'speech']]).map((s, i) => (i < 0.4 * RATE ? s : s * 0.3));
  let fired = null;
  for (let i = 0; i + FRAME <= loudEcho.length; i += FRAME) {
    if (i === Math.round(0.4 * RATE / FRAME) * FRAME) b.learn();
    if (b.push(loudEcho.subarray(i, i + FRAME))) { fired = i / RATE; break; }
  }
  ok(fired === null, `a loud echo learnt as it starts is not the user (fired at ${fired})`);
  // A cough over it is too short.
  b = new BargeIn();
  b.start(-54);
  b.learn();
  const echoed2 = echo(2.15);
  const cough = signal([[1, 'quiet'], [0.15, 'speech'], [1, 'quiet']]).map((s, i) => s + (echoed2[i] || 0));
  ok(run(b, cough) === null, 'a cough over it is not the user talking');
  // It says so once.
  b = new BargeIn();
  b.start(-54);
  b.learn();
  let times = 0;
  const long = signal([[0.5, 'quiet'], [2, 'speech']]);
  for (let i = 0; i + FRAME <= long.length; i += FRAME) times += b.push(long.subarray(i, i + FRAME));
  ok(times === 1, `the user is heard once per turn (${times})`);
}

// The pieces speech is made in: the first sentence alone, so it starts soon.
{
  const p = sentences('Done. I drew a circle. Then I grouped it with the square. And named it Sun!');
  ok(p[0] === 'Done.' && p.length === 2 && p[1].endsWith('Sun!'), `first alone, then joined: ${JSON.stringify(p)}`);
  const long = sentences(`${'word, '.repeat(120)}end.`);
  ok(long.every((x) => x.length <= 300) && long.join(' ').replace(/\s+/g, ' ') === `${'word, '.repeat(120)}end.`.trim(), `a long sentence is cut and nothing is lost (${long.map((x) => x.length)})`);
  ok(sentences('Version 1.5 works. Yes?')[0].startsWith('Version 1.'), 'numbers break no worse than sentences');
  ok(sentences('...').length === 0 && sentences('').length === 0, 'nothing to say is no pieces');
  ok(sentences('"Quoted." Then more.')[0] === '"Quoted."', 'a closing quote stays with its sentence');
}

// The default voice: Jenny, else Piper, else Hazel, else English.
{
  const v = (id, name, engine, lang) => ({ id, name, engine, lang });
  const hazel = v('sapi:Microsoft Hazel Desktop', 'Hazel', 'sapi', 'en-GB'), zira = v('sapi:Z', 'Zira', 'sapi', 'en-US'), hui = v('sapi:H', 'Huihui', 'sapi', 'zh-CN');
  const jenny = v('piper:en_GB-jenny_dioco-medium', 'Jenny Dioco', 'piper', 'en-GB'), amy = v('piper:en_US-amy-low', 'Amy', 'piper', 'en-US');
  ok(defaultVoice([hui, zira, hazel, amy, jenny]) === jenny, 'Jenny first');
  ok(defaultVoice([hui, zira, hazel, amy]) === amy, 'then a Piper voice');
  ok(defaultVoice([hui, zira, hazel]) === hazel, 'then Hazel');
  ok(defaultVoice([hui, zira]) === zira, 'then English');
  ok(defaultVoice([]) === null, 'none');
}

// The speech engines' voices, from folders.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-test-'));
  try {
    const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
    fs.mkdirSync(a); fs.mkdirSync(b);
    const info = (dataset, quality, code) => JSON.stringify({ dataset, audio: { quality, sample_rate: 22050 }, language: { code }, inference: { length_scale: 1.1 } });
    fs.writeFileSync(path.join(a, 'en_GB-jenny_dioco-medium.onnx'), 'x');
    fs.writeFileSync(path.join(a, 'en_GB-jenny_dioco-medium.onnx.json'), info('jenny_dioco', 'medium', 'en_GB'));
    fs.writeFileSync(path.join(a, 'en_US-amy-low.onnx'), 'x');            // no .json: not a voice
    fs.writeFileSync(path.join(b, 'en_US-lessac-high.onnx'), 'x');
    fs.writeFileSync(path.join(b, 'en_US-lessac-high.onnx.json'), info('lessac', 'high', 'en_US'));
    fs.writeFileSync(path.join(b, 'en_US-lessac-low.onnx'), 'x');
    fs.writeFileSync(path.join(b, 'en_US-lessac-low.onnx.json'), info('lessac', 'low', 'en_US'));
    fs.writeFileSync(path.join(b, 'en_GB-jenny_dioco-medium.onnx'), 'x');  // the same name again: the first folder's
    fs.writeFileSync(path.join(b, 'en_GB-jenny_dioco-medium.onnx.json'), '{ broken');
    fs.writeFileSync(path.join(b, 'bad name!.onnx'), 'x');
    fs.writeFileSync(path.join(b, 'bad name!.onnx.json'), '{}');
    const list = speech.piperVoicesIn([a, b, path.join(tmp, 'missing')]);
    ok(list.map((x) => x.name).join('|') === 'Jenny Dioco|Lessac (High)|Lessac (Low)', `voices found: ${list.map((x) => x.name)}`);
    ok(list[0].id === 'piper:en_GB-jenny_dioco-medium' && list[0].lang === 'en-GB' && list[0].file === path.join(a, 'en_GB-jenny_dioco-medium.onnx') && list[0].scale === 1.1, 'a voice has its id, language, file and length scale');
    ok(speech.piperVoicesIn([path.join(tmp, 'missing')]).length === 0, 'no folder, no voices');
    ok(speech.wavIn(a, `${a}\\1797857366304538400.wav`) === path.join(a, '1797857366304538400.wav'), 'the WAV piper names is found in our folder');
    ok(speech.wavIn(a, 'C:\\Users\\SOMEON~1\\Temp\\x\\12.wav') === path.join(a, '12.wav'), 'by its name alone, whatever form the folder was printed in');
    ok(speech.wavIn(a, '[piper] [info] Initialized piper') === null && speech.wavIn(a, '..\\..\\evil.exe') === null, 'other output is not a WAV');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  ok(speech.sapiShortName('Microsoft Hazel Desktop') === 'Hazel' && speech.sapiShortName('Microsoft Zira Desktop - English (United States)') === 'Zira' && speech.sapiShortName('Vocalizer Kate') === 'Vocalizer Kate', 'Windows voices by their short names');
  ok(speech.playRate('sapi', 2) === 2 && speech.playRate('piper', 1) === 1 && speech.playRate('piper', 2) > 1.2 && speech.playRate('piper', 2) < 1.35, 'Windows voices play at the speed; Piper is mostly made faster');
}

// Requests from the page.
{
  const good = { voice: 'sapi:Microsoft Hazel Desktop', text: 'Hello there.', speed: 1.25 };
  ok(speech.checkRequest(good) === null, 'a good request passes');
  ok(speech.checkRequest({ ...good, speed: undefined }) === null, 'speed may be left out');
  for (const [bad, what] of [[null, 'nothing'], [{ ...good, voice: 'C:\\x.onnx' }, 'a path for a voice'], [{ ...good, voice: 7 }, 'a number for a voice'],
    [{ ...good, text: '' }, 'no text'], [{ ...good, text: '...' }, 'no words'], [{ ...good, text: 'a'.repeat(1001) }, 'too much text'],
    [{ ...good, speed: 9 }, 'too fast'], [{ ...good, speed: '2' }, 'a string for a speed']]) ok(speech.checkRequest(bad) !== null, `refused: ${what}`);
  ok(speech.oneLine('One\nTwo\r\n\tThree\u2028Four') === 'One Two Three Four', 'text goes to an engine as one line');
  const w = speech.wavOf(new Uint8Array(400), 22050);
  const dv = new DataView(w.buffer);
  ok(w.length === 444 && dv.getUint32(24, true) === 22050 && dv.getUint16(34, true) === 16 && dv.getUint32(40, true) === 400, 'PCM is wrapped as a WAV');
}

// The process that answers a line per request: in order, other output
// ignored, what is still waiting dropped by hush, everything refused once it stops.
{
  const script = "let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);setTimeout(()=>{console.log('noise');console.log('ok:'+l)},30)}})";
  const p = new speech.LineProcess(process.execPath, ['-e', script], { accept: (l) => l.startsWith('ok:') });
  const got = await Promise.all(['one', 'two', 'three'].map((t) => p.request(t)));
  ok(got.join(',') === 'ok:one,ok:two,ok:three', `answers in order: ${got}`);
  const asked = ['a', 'b', 'c'].map((t) => p.request(t).then((r) => r, (e) => (e instanceof speech.Cancelled ? 'cancelled' : `error ${e.message}`)));
  p.hush();
  const after = await Promise.all(asked);
  ok(after.join(',') === 'ok:a,cancelled,cancelled', `hush drops what wasn't sent: ${after}`);
  p.kill();
  const late = await p.request('x').then(() => 'answered', () => 'refused');
  await new Promise((r) => setTimeout(r, 100));
  ok(late === 'refused' || p.dead, 'a stopped process answers nothing');
}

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
