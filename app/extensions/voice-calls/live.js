// Dictation read while it is still going. No DOM (test/voice.mjs).
//
// What has been said since the last settled words is read again about once a
// second, so words show as they are spoken and firm up as more is heard. At a
// pause, once there is enough of it, that stretch is read for good and left
// alone, so a long dictation costs no more than a short one. A dictation of up
// to WHOLE seconds is read once more in one go when it ends, which gets the
// full stops right.

import { RATE, FRAME } from './vad.js';

const PER = RATE / FRAME;   // frames a second
const SETTLE = 8 * PER, LONGEST = 24 * PER, PAUSE = 0.6 * PER, AGAIN = 0.7 * PER;
export const WHOLE = 28;

const dbOf = (f) => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return 10 * Math.log10(s / f.length + 1e-12); };
export function joined(frames) {
  const n = frames[0]?.length || 0, out = new Float32Array(frames.length * n);
  frames.forEach((f, i) => out.set(f, i * n));
  return out;
}
const words = (a, b) => (a && b ? `${a} ${b}` : a || b);

export class Dictation {
  // read(samples, before) -> { text } or { error }: read for good, before
  // being the words up to there. live(samples, before) the same, quickly, or
  // null if it can't be done now. onText(words so far).
  constructor({ read, live, onText = () => {} }) {
    Object.assign(this, { read, live, onText });
    this.all = [];        // every frame, while there are few enough to read again
    this.dbs = [];
    this.frames = [];     // since the last settled words
    this.said = '';       // settled
    this.now = '';        // as last read
    this.floor = null;
    this.tried = 0;       // how many frames the last reading had
    this.busy = null;
    this.over = false;
  }

  get text() { return words(this.said, this.now); }

  push(frame) {
    if (this.over) return;
    const db = dbOf(frame);
    this.floor = this.floor === null ? db : db < this.floor ? this.floor + (db - this.floor) * 0.3 : this.floor + (db - this.floor) * 0.0005;
    this.frames.push(frame);
    this.dbs.push(db);
    if (this.all) { this.all.push(frame); if (this.all.length > WHOLE * PER) this.all = null; }
    this.next();
  }

  spoken(dbs = this.dbs) { let n = 0; for (const d of dbs) if (d > Math.max(-58, this.floor + 9) && ++n >= 8) return true; return false; }

  next() {
    if (this.busy || this.over) return;
    const n = this.frames.length, line = Math.max(-58, this.floor + 9);
    if (n >= SETTLE && this.dbs.slice(-PAUSE).every((d) => d <= line)) { this.settle(n); return; }
    if (n >= LONGEST) {
      // No pause: at the quietest moment of the last few seconds.
      let at = n - 1;
      for (let i = n - 4 * PER; i < n; i++) if (this.dbs[i] < this.dbs[at]) at = i;
      this.settle(at + 1);
      return;
    }
    if (n < PER || n - this.tried < AGAIN || !this.spoken()) return;
    this.tried = n;
    this.busy = (async () => {
      const mark = this.mark, r = await this.live(joined(this.frames), this.said).catch(() => null);
      if (mark === this.mark && !this.over && r?.text) { this.now = r.text; this.shown = n; this.onText(this.text); }
    })().finally(() => { this.busy = null; });
  }

  settle(n) {
    const frames = this.frames.splice(0, n), dbs = this.dbs.splice(0, n);
    this.tried = 0;
    this.shown = 0;
    if (!this.now && !this.spoken(dbs)) return;
    this.busy = (async () => {
      const mark = this.mark, r = await this.read(joined(frames), this.said).catch(() => null);
      if (mark !== this.mark) return;
      this.said = words(this.said, r?.text || this.now);
      this.now = '';
      if (!this.over) this.onText(this.text);
    })().finally(() => { this.busy = null; });
  }

  // Resolves { text } or { error } with everything said.
  async finish() {
    this.over = true;
    await this.busy;
    if (this.all) return this.spoken(this.all.map(dbOf)) ? this.read(joined(this.all), '') : { text: '' };
    if (!this.now && !this.spoken()) return { text: this.said };
    const r = await this.read(joined(this.frames), this.said);
    return r?.error && !this.said ? r : { text: words(this.said, r?.text || this.now) };
  }
  drop() { this.over = true; this.mark = {}; }
}
