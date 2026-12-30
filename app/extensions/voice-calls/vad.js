// Where the user starts and stops talking, from the loudness of short frames
// of sound (16 kHz, 20 ms each). No DOM, so test/voice.mjs runs it in Node.
//
// The room's noise floor is followed as it changes: it falls at once to a
// quieter frame and rises slowly, so a fan or traffic stops counting as
// speech after a few seconds. Speech starts when a few frames in a row are
// well above the floor (with the moment before it kept, so the first word
// isn't clipped) and ends after about a second below a lower line. An
// utterance with too little speech in it (a cough, a click, a door) is
// dropped; one that runs on is cut at the cap and handed on.

export const RATE = 16000;
export const FRAME = 320;   // 20 ms

const MS = (FRAME / RATE) * 1000;

export class Detector {
  // onUtterance(Float32Array): what was said, at 16 kHz.
  // dropDb: a frame this far under the speech heard so far counts as quiet,
  // whatever the room's floor (noise suppression and automatic gain leave a
  // floor far under the hum of a lived-in room, which was heard as talk).
  constructor({ onUtterance, silenceMs = 900, minSpeechMs = 300, maxMs = 60000, preMs = 300, startFrames = 3, dropDb = 18 } = {}) {
    this.onUtterance = onUtterance || (() => {});
    this.silenceFrames = Math.round(silenceMs / MS);
    this.minVoiced = Math.round(minSpeechMs / MS);
    this.maxFrames = Math.round(maxMs / MS);
    this.preFrames = Math.round(preMs / MS);
    this.startFrames = startFrames;
    this.dropDb = dropDb;
    this.floor = null;   // dB
    this.level = 0;      // 0..1, how far above the floor the last frame was
    this.reset();
  }

  // Forgets what is being heard (the app started speaking), keeping the floor.
  reset() {
    this.pre = [];        // the frames just before speech
    this.frames = null;   // the utterance being heard, or null
    this.run = 0;         // loud frames in a row, before speech starts
    this.voiced = 0;
    this.quiet = 0;
    this.speech = null;   // dB: how loud the speech is, following its peaks
  }

  get hearing() { return !!this.frames; }

  // What has been heard of the utterance so far.
  sofar() { const f = this.frames || [], out = new Float32Array(f.length * FRAME); f.forEach((k, i) => out.set(k, i * FRAME)); return out; }

  // Starts an utterance with frames already heard (the user talking over the
  // app, from BargeIn), as though they had just been pushed.
  begin(frames) {
    this.reset();
    this.frames = frames.slice();
    this.voiced = frames.length;
  }

  // Sends what has been heard now (the user pressed the button: done).
  finish() {
    if (this.frames) this.end();
  }

  push(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const db = 10 * Math.log10(sum / frame.length + 1e-12);
    if (this.floor === null) this.floor = Math.max(-90, db);
    else if (db < this.floor) this.floor = Math.max(-90, this.floor + (db - this.floor) * 0.3);
    else this.floor += (db - this.floor) * (this.frames ? 0.0005 : 0.004);
    const loud = db > Math.max(this.floor + 12, -55);
    // The speech's level: up at once to a louder frame, down slowly (about
    // 6 dB a second), so pauses between words don't lower it.
    if (this.frames) this.speech = this.speech === null ? db : Math.max(db, this.speech - 0.12);
    const still = db > Math.max(this.floor + 7, -60, this.speech === null ? -Infinity : this.speech - this.dropDb);
    this.level = Math.min(1, Math.max(0, (db - this.floor - 6) / 30));

    if (!this.frames) {
      this.pre.push(frame);
      if (this.pre.length > this.preFrames + this.startFrames) this.pre.shift();
      this.run = loud ? this.run + 1 : 0;
      if (this.run >= this.startFrames) {
        this.speech = db;
        this.frames = this.pre;
        this.pre = [];
        this.voiced = this.run;
        this.quiet = 0;
      }
      return;
    }
    this.frames.push(frame);
    if (still) { this.voiced++; this.quiet = 0; } else this.quiet++;
    if (this.quiet >= this.silenceFrames || this.frames.length >= this.maxFrames) this.end();
  }

  end() {
    const frames = this.frames, voiced = this.voiced;
    // Most of the trailing quiet goes; a little stays so the last word ends.
    const keep = frames.length - Math.max(0, this.quiet - Math.round(250 / MS));
    this.reset();
    if (voiced < this.minVoiced) return;
    const out = new Float32Array(keep * FRAME);
    for (let i = 0; i < keep; i++) out.set(frames[i], i * FRAME);
    this.onUtterance(out);
  }
}

// A WAV file of samples at 16 kHz, mono, 16-bit, as whisper reads it. Quiet
// speech is brought up (up to 8 times) so its loudest point is near half.
export function wavOf(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const gain = peak > 0 ? Math.min(8, Math.max(1, 0.5 / peak)) : 1;
  const bytes = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(bytes.buffer);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) bytes[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i] * gain)) * 32767), true);
  return bytes;
}

const dbOf = (frame) => {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return 10 * Math.log10(sum / frame.length + 1e-12);
};

// The user talking over the app while it speaks (barge-in). The microphone's
// echo cancellation takes most of the app's own voice out of what it hears,
// but not all; what is left (the residue) is followed as an upper envelope
// of the level heard while speaking (up quickly, down over about a second),
// and the user counts as talking only well above it: marginDb over the
// residue and 12 dB over the room's floor, for needMs out of the last
// windowMs (a short dip between syllables doesn't start the count again).
// The first learnMs of the app's sound only teaches the residue. Loud frames
// raise it only slowly, so the user's own voice doesn't hide itself.
// frames() is what was heard from preMs before the user started, so the
// first words go into the utterance.
export class BargeIn {
  constructor({ needMs = 280, windowMs = 340, marginDb = 10, learnMs = 300, preMs = 300 } = {}) {
    this.need = Math.round(needMs / MS);
    this.window = Math.max(this.need, Math.round(windowMs / MS));
    this.margin = marginDb;
    this.learnFrames = Math.round(learnMs / MS);
    this.keep = Math.round(preMs / MS) + this.window;
    this.residue = null;   // dB, kept from one turn to the next
    this.level = 0;
    this.start(null);
  }

  // The app starts speaking; floor is the room's (Detector's floor), if known.
  start(floor) {
    if (Number.isFinite(floor)) this.floor = floor;
    else if (!Number.isFinite(this.floor)) this.floor = -70;
    this.residue = Math.max(this.floor + 3, this.residue ?? -Infinity);
    this.learning = 0;
    this.learned = false;
    this.loud = [];
    this.pre = [];
    this.fired = false;
  }

  // Its sound has started playing: the next frames teach the residue. Once a turn.
  learn() {
    if (this.learned) return;
    this.learned = true;
    this.learning = this.learnFrames;
  }

  get threshold() { return Math.max(this.floor + 12, this.residue + this.margin, -55); }

  // True once, when the user is talking over it.
  push(frame) {
    const db = dbOf(frame);
    this.pre.push(frame);
    if (this.pre.length > this.keep) this.pre.shift();
    this.level = Math.min(1, Math.max(0, (db - this.threshold + 6) / 30));
    if (this.learning > 0) {
      this.learning--;
      this.residue += (db - this.residue) * (db > this.residue ? 0.5 : 0.05);
      this.residue = Math.max(this.floor + 3, this.residue);
      this.loud.length = 0;
      return false;
    }
    const loud = db > this.threshold;
    if (loud) this.residue += Math.max(0, db - this.residue) * 0.03;
    else this.residue += (db - this.residue) * (db > this.residue ? 0.3 : 0.02);
    this.residue = Math.max(this.floor + 3, this.residue);
    this.loud.push(loud);
    if (this.loud.length > this.window) this.loud.shift();
    if (this.fired || !loud) return false;
    let n = 0;
    for (const l of this.loud) n += l;
    if (n < this.need) return false;
    this.fired = true;
    return true;
  }

  // What was heard from a little before the user started.
  frames() { return this.pre.slice(); }
}
