// The audio worklet that hears the microphone during a voice call: it makes
// the sound 16 kHz mono in 20 ms frames and posts each to the page
// (recorder.js). It writes nothing to its output, which only keeps it running.

import { Downsampler } from './downsample.js';

class VoiceCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { rate = 16000, frame = 320 } = options?.processorOptions || {};
    // sampleRate is the context's, a global of the worklet scope.
    this.down = new Downsampler(sampleRate, rate, frame, (f) => this.port.postMessage(f, [f.buffer]));
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length) this.down.push(input);
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
