// Sound at the sound card's rate (usually 48 kHz) made 16 kHz mono, in frames
// of a fixed length: low-passed first (two biquads, so what is above 7 kHz
// doesn't fold back down), then read off at the new rate. Used inside the
// audio worklet (capture-worklet.js) and, where there is none, on the page.

function lowpass(rate, cutoff) {
  const w = (2 * Math.PI * cutoff) / rate, alpha = Math.sin(w) / (2 * Math.SQRT1_2), cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = ((1 - cos) / 2) / a0, b1 = (1 - cos) / a0, b2 = b0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

export class Downsampler {
  // emit(Float32Array of frame samples)
  constructor(inRate, outRate, frame, emit) {
    this.step = inRate / outRate;
    this.filters = inRate > outRate * 1.1 ? [lowpass(inRate, outRate * 0.44), lowpass(inRate, outRate * 0.44)] : [];
    this.t = 0;          // where the next output sample falls, in input samples after the previous one
    this.prev = 0;
    this.out = new Float32Array(frame);
    this.n = 0;
    this.emit = emit;
  }

  // channels: the input's channels, each a Float32Array of the same length.
  push(channels) {
    const count = channels.length;
    if (!count) return;
    const len = channels[0].length;
    for (let i = 0; i < len; i++) {
      let s = 0;
      for (let c = 0; c < count; c++) s += channels[c][i];
      s /= count;
      for (const f of this.filters) s = f(s);
      while (this.t <= 1) {
        this.out[this.n++] = this.prev + (s - this.prev) * this.t;
        if (this.n === this.out.length) { this.emit(this.out.slice()); this.n = 0; }
        this.t += this.step;
      }
      this.t -= 1;
      this.prev = s;
    }
  }
}
