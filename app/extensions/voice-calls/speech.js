// Reading the agent's reply aloud, made into plain sentences first
// (words.js). The speech is made as sound in the main process
// (bridge.voice.speak, electron/speak.js: Windows' voices or Piper's), a
// sentence at a time, and played here, the first sentence as soon as it is made while the rest are
// still being made. Playing it in the page is what lets the microphone's echo
// cancellation take it out of what the call hears, so the user can talk over
// it (index.js); stopping is instant and drops what wasn't made yet. The
// voice and speed are the user's (localStorage); without the bridge, the
// page's own speechSynthesis reads it.

import { ID } from '/js/brand.js';
import { spoken, sentences, defaultVoice } from './words.js';

export { spoken, sentences, defaultVoice };

// ---------- the voice and speed, the user's ----------

export const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
const KEY = `${ID}.voice`;

function readChoice() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { voice: typeof c.voice === 'string' ? c.voice : null, speed: SPEEDS.includes(c.speed) ? c.speed : 1.25 };
  } catch { return { voice: null, speed: 1.25 }; }
}
let choice = readChoice();

export const getChoice = () => ({ ...choice });
export function setChoice(patch) {
  choice = { ...choice, ...patch };
  if (!SPEEDS.includes(choice.speed)) choice.speed = 1.25;
  try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch { /* full */ }
}

let listed = null;
export function voices(fresh = false) {
  const b = window.bridge?.voice;
  if (!b?.voices) return Promise.resolve([]);
  if (!listed || fresh) listed = b.voices().then((l) => (Array.isArray(l) ? l : [])).catch(() => []);
  return listed;
}

// Piper's voices are the ones offered; Windows' only stand in where there is
// no Piper voice (another machine, a broken install).
export async function currentVoice() {
  const list = await voices();
  const offered = list.some((v) => v.engine === 'piper') ? list.filter((v) => v.engine === 'piper') : list;
  return offered.find((v) => v.id === choice.voice) || defaultVoice(list);
}

// Gets the chosen voice ready (a call starts, or the choice changes).
export async function warm() {
  const v = await currentVoice();
  if (v) window.bridge?.voice?.warm?.({ voice: v.id, speed: choice.speed }).catch(() => {});
}

// ---------- speaking ----------

export const debug = { log: [] };
let current = null;   // { stopped, audio, finish } while speaking

export const isSpeaking = () => !!current;

// Speaks text; resolves when it has been said or was stopped. onPlay() is
// called as each piece starts to sound.
export function speak(text, { onPlay } = {}) {
  stopSpeaking();
  const parts = sentences(text);
  if (!parts.length) return Promise.resolve();
  const me = { stopped: false, audio: null, finish: null, t0: performance.now() };
  current = me;
  return new Promise((resolve) => {
    me.finish = resolve;
    run(me, parts, onPlay).catch((err) => console.error('Voice calls: speech failed:', err)).finally(() => {
      if (current === me) current = null;
      resolve();
    });
  });
}

async function run(me, parts, onPlay) {
  const b = window.bridge?.voice;
  const voice = b?.speak ? await currentVoice() : null;
  if (me.stopped) return;
  if (!voice) return systemSpeak(me, parts.join(' '));
  const speed = choice.speed;
  // All asked for at once: the main process makes them in order, so each is
  // ready by the time the one before it has played, and a stop drops the rest.
  const made = parts.map((text) => b.speak({ voice: voice.id, text, speed }));
  for (let i = 0; i < parts.length; i++) {
    const r = await made[i];
    if (me.stopped) return;
    if (!r?.wav) {
      if (r?.error) console.warn('Voice calls:', r.error);
      if (i === 0 && r?.error) return systemSpeak(me, parts.join(' '));
      continue;
    }
    debug.log.push({ piece: i, voice: voice.id, speed, chars: parts[i].length, madeAt: Math.round(performance.now() - me.t0) });
    await play(me, r.wav, r.rate || 1, onPlay, debug.log.at(-1));
  }
}

function play(me, wav, rate, onPlay, entry) {
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  const a = new Audio();
  a.preservesPitch = true;
  a.defaultPlaybackRate = rate;
  a.playbackRate = rate;
  a.src = url;
  me.audio = a;
  return new Promise((resolve) => {
    const done = () => { URL.revokeObjectURL(url); a.removeAttribute('src'); resolve(); };
    me.ended = done;
    a.onended = done;
    a.onerror = done;
    a.onplaying = () => {
      if (entry && entry.playAt === undefined) { entry.playAt = Math.round(performance.now() - me.t0); entry.seconds = +(a.duration / rate).toFixed(3); entry.rate = rate; }
      onPlay?.();
    };
    a.play().catch(done);
  });
}

export function stopSpeaking() {
  const me = current;
  current = null;
  if (me) {
    me.stopped = true;
    if (me.audio) { me.audio.pause(); me.ended?.(); }
    me.finish?.();
    window.bridge?.voice?.hush?.().catch(() => {});
  }
  if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
}

// ---------- without the bridge: the page's own voices ----------

async function systemSpeak(me, text) {
  if (!window.speechSynthesis) return;
  let list = speechSynthesis.getVoices();
  if (!list.length) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      speechSynthesis.addEventListener('voiceschanged', () => { clearTimeout(t); resolve(); }, { once: true });
    });
    list = speechSynthesis.getVoices();
  }
  if (me.stopped) return;
  const english = list.filter((v) => /^en\b/i.test(v.lang));
  const voice = list.find((v) => /hazel/i.test(v.name)) || english[0] || null;
  await new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = choice.speed;
    u.onend = resolve;
    u.onerror = resolve;
    me.keep = u;   // Chromium may drop an utterance nothing holds, and its end with it
    me.ended = resolve;
    speechSynthesis.speak(u);
  });
}
