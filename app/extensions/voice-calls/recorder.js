// The microphone during a voice call: getUserMedia (sound only; the main
// process allows nothing else), through an audio worklet that makes it 16 kHz
// mono in 20 ms frames (capture-worklet.js), or a ScriptProcessor on the page
// where there is no worklet. Each frame goes to onFrame.
//
// feed(bytes) plays a sound file into the same place, mixed with the
// microphone, and mute(true) silences the microphone: for trying calls
// without speaking (from DevTools, through debug in index.js); muted starts
// it so, before any sound is heard.

import { Downsampler } from './downsample.js';
import { RATE, FRAME } from './vad.js';

export async function openMic(onFrame, workletUrl, { muted = false } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    const mic = ctx.createMediaStreamSource(stream);
    const micGain = ctx.createGain();
    micGain.gain.value = muted ? 0 : 1;
    const into = ctx.createGain();   // where the microphone and anything fed in meet
    mic.connect(micGain).connect(into);
    let node;
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      node = new AudioWorkletNode(ctx, 'voice-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit', processorOptions: { rate: RATE, frame: FRAME } });
      node.port.onmessage = (e) => onFrame(e.data);
    } catch (err) {
      console.warn('Voice calls: no audio worklet, listening on the page instead:', err);
      const down = new Downsampler(ctx.sampleRate, RATE, FRAME, onFrame);
      node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => down.push([e.inputBuffer.getChannelData(0)]);
    }
    into.connect(node);
    node.connect(ctx.destination);   // silent; it only keeps the node running
    const fed = new Set();
    return {
      close() {
        for (const s of fed) { try { s.stop(); } catch { /* ended */ } }
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      },
      mute(on) { micGain.gain.value = on ? 0 : 1; },
      // Resolves when the sound has played.
      async feed(bytes) {
        const buffer = await ctx.decodeAudioData(bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(into);
        fed.add(src);
        await new Promise((resolve) => { src.onended = resolve; src.start(); });
        fed.delete(src);
      },
    };
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
    throw err;
  }
}
