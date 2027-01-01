// Dictation in the Agent Backdoor's prompt box: press the microphone to start,
// press again to stop, and what is said is written into the box as it is
// spoken (live.js), to be read over and sent (Esc drops it). Speech is turned
// into text on this computer (bridge.voice, electron/voice.js: whisper.cpp).
// Nothing is ever read aloud: calls, and the voice they had, are gone (the
// user, 2026-12-31). The folder keeps the name it had with them.
//
// The first dictation needs the speech model (148 MB); the button offers to
// download it.
//
// For trying it without speaking, from DevTools:
//   const v = await import('/ext/voice-calls/index.js');
//   await v.debug.dictate({ muted: true }); await v.debug.feedDictation(wavBytes);
//   v.debug.stopDictation(true), v.debug.log

import { addBoxButton, onChat, flash } from '/js/claude.js';
import { agentOff, onOff } from '/js/library-state.js';
import { mark, onReview } from '/js/review.js';
import { choose, notify } from '/js/dialog.js';
import { wavOf } from './vad.js';
import { openMic } from './recorder.js';
import { Dictation } from './live.js';

const MIC = '<svg viewBox="0 0 16 16"><rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25"/><path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2"/></svg>';
const MAX_DICTATION = 600;   // seconds

let api = null;
let gone = false;
let button = null, label = null;
let dictation = null;   // { mic, words (live.js), count, transcribing, shown } while dictating
let starting = false;
let downloading = null; // { done, total } while the model downloads
const voice = () => window.bridge?.voice || null;

function show() {
  if (!button) return;
  const pct = downloading ? Math.floor((downloading.done / downloading.total) * 100) : 0;
  const state = dictation?.transcribing ? 'Transcribing' : dictation ? 'Listening' : '';
  button.classList.toggle('on', !!dictation);
  button.classList.toggle('downloading', !!downloading && !dictation);
  button.dataset.state = dictation?.transcribing ? 'transcribing' : dictation ? 'hearing' : '';
  if (downloading) button.style.setProperty('--progress', String(pct / 100));
  if (!dictation) button.style.setProperty('--level', '0');
  label.textContent = downloading && !dictation ? `${pct}%` : '';
  button.title = dictation ? (dictation.transcribing ? state : 'Stop Dictation') : downloading ? `Downloading the Speech Model (${pct}%)` : 'Dictate';
  button.setAttribute('aria-pressed', String(!!dictation));
  showInPrompt(state);
}

// While dictating, the empty prompt box says so; its own words come back after.
const input = document.getElementById('claude-input');
let ownWords = null, theirs = '';
function showInPrompt(words) {
  if (!input) return;
  if (!words) {
    if (ownWords !== null && input.placeholder === ownWords) input.placeholder = theirs;
    ownWords = null;
    return;
  }
  if (input.placeholder !== ownWords) theirs = input.placeholder;
  ownWords = `${words}…`;
  input.placeholder = ownWords;
}

export const debug = { log: [] };

// A prompt was sent: what is said after it isn't written into the next one.
function onPrompt() { if (dictation) leave(dictation); }

// Esc anywhere in the window drops the dictation.
function onKey(e) {
  if (e.key !== 'Escape' || !dictation || dictation.transcribing) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  stopDictation(false);
}

// ---------- the speech model ----------

async function getModel(st) {
  if (!st.downloading) {
    const mb = Math.round(st.size / 1e6);
    const pick = await choose(`Download the speech model (${mb} MB)?`, { detail: 'From Hugging Face. Speech is turned into text on this computer.', buttons: ['Download', 'Cancel'], defaultId: 0, cancelId: 1 });
    if (pick !== 0 || gone) return false;
  }
  const r = await voice().download();
  if (r?.ok) return true;
  if (r?.error) notify(r.error);
  return false;
}

function micAdvice(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'NotReadableError' || name === 'SecurityError') return 'In Windows Settings, under Privacy > Microphone, let desktop apps use the microphone.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  return String(err?.message || err || '');
}

// Whether speech can be turned into text, offering the model first if it is
// missing.
async function speechReady() {
  const v = voice();
  if (!v) { notify("This copy of the app can't turn speech into text."); return false; }
  const st = await v.status();
  if (!st.whisper) { notify('Speech recognition is missing from this copy of the app.'); return false; }
  if (st.downloading) {
    const pick = await choose('Stop downloading the speech model?', { buttons: ['Stop Download', 'Keep Downloading'], defaultId: 1, cancelId: 1 });
    if (pick === 0) v.cancelDownload();
    return false;
  }
  return !!st.model || getModel(st);
}

// ---------- dictation ----------

async function startDictation({ muted = false } = {}) {
  if (dictation || starting || gone || agentOff()) return;
  starting = true;
  try {
    if (!(await speechReady())) return;
    voice().ready?.();
    const d = { mic: null, count: 0, transcribing: false, shown: null };
    d.words = new Dictation({
      read: (s, before) => voice().transcribe(wavOf(s), before),
      live: async (s, before) => voice().live?.(wavOf(s), before) ?? null,
      onText: (text) => { if (dictation === d && !d.transcribing) write(d, text); },
    });
    d.mic = await openMic((frame) => onDictated(d, frame), api.url('capture-worklet.js'), { muted });
    if (gone || dictation || agentOff()) { d.mic.close(); return; }
    d.start = input?.value ?? '';
    dictation = d;
    input?.focus();
  } catch (err) {
    console.error('Dictation: the microphone could not be opened:', err);
    notify("The microphone couldn't be opened.", micAdvice(err));
  } finally {
    starting = false;
    show();
  }
}

function onDictated(d, frame) {
  if (dictation !== d || d.transcribing) return;
  d.words.push(frame);
  d.count++;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  const db = 10 * Math.log10(sum / frame.length + 1e-12);
  button?.style.setProperty('--level', String(Math.round(Math.min(1, Math.max(0, (db + 55) / 35)) * 20) / 20));
  if (d.count * frame.length >= MAX_DICTATION * 16000) stopDictation(true);
}

// Puts what was said so far in the prompt box, at the caret as it was when the
// dictation began.
function write(d, text) {
  if (!input) return;
  if (byHand(d)) { leave(d); return; }
  if (d.shown === null) {
    const at = input.selectionStart ?? input.value.length;
    d.before = input.value.slice(0, at);
    d.after = input.value.slice(input.selectionEnd ?? at);
  }
  const words = text && (d.before && !/\s$/.test(d.before) ? ' ' : '') + text + (d.after && !/^\s/.test(d.after) ? ' ' : '');
  d.shown = d.before + words + d.after;
  d.own = true;
  input.value = d.shown;
  input.selectionStart = input.selectionEnd = d.before.length + words.length;
  input.dispatchEvent(new Event('input'));
  d.own = false;
  input.scrollTop = input.scrollHeight;
}
// Changed or sent by hand since the dictation last wrote: the words are the
// user's now. It ends there, and nothing more of what was heard goes in, or
// words they had deleted came back beside the ones they typed instead.
const byHand = (d) => !!input && input.value !== (d.shown ?? d.start);
function leave(d) {
  d.left = true;
  d.words.drop();
  d.mic.close();
  if (dictation === d) dictation = null;
  show();
}
function onTyped() { if (dictation && !dictation.own && byHand(dictation)) leave(dictation); }

// Stops listening; use: keep what was said in the prompt box.
async function stopDictation(use) {
  const d = dictation;
  if (!d || d.transcribing) return;
  d.mic.close();
  if (!use || d.count < 15) {
    d.words.drop();
    if (d.shown !== null && !byHand(d)) write(d, '');
    dictation = null;
    show();
    return;
  }
  d.transcribing = true;
  show();
  try {
    const r = await d.words.finish();
    debug.log.push({ at: Date.now(), dictation: true, seconds: d.count / 50, ...r });
    if (d.left || dictation !== d) return;
    if (r?.text) { write(d, r.text); if (!d.left) input?.focus(); } else if (r?.error) flash(r.error);
  } catch (err) {
    console.error('Dictation: the dictation could not be transcribed:', err);
  } finally {
    if (dictation === d) dictation = null;
    show();
  }
}

function onClick() {
  if (dictation) stopDictation(true);
  else startDictation();
}

Object.assign(debug, {
  dictate: (opts) => startDictation(opts),
  feedDictation: (bytes) => (dictation ? dictation.mic.feed(bytes) : Promise.reject(new Error('Not dictating.'))),
  stopDictation,
});

// ---------- the extension ----------

export function activate(a) {
  api = a;
  gone = false;
  api.css('voice.css');
  button = document.createElement('button');
  button.type = 'button';
  button.className = 'voice-dictate';
  button.innerHTML = MIC;
  label = document.createElement('span');
  label.className = 'voice-state';
  button.append(label);
  button.addEventListener('click', onClick);
  const remove = addBoxButton(button, api.id);
  input?.addEventListener('input', onTyped);
  mark(button, api.id);
  const offReview = onReview(() => mark(button, api.id));
  // The panel turned off in the Tools Library: nothing listens.
  const offOff = onOff(() => { if (agentOff()) stopDictation(false); });
  const offPrompt = onChat('prompt', onPrompt);
  const offDownload = voice()?.onDownload((p) => { downloading = p?.finished || p?.failed ? null : p; show(); });
  voice()?.status().then((st) => { if (st?.downloading) { downloading = st.downloading; show(); } }).catch(() => {});
  window.addEventListener('keydown', onKey, true);
  show();
  api.onDispose(() => {
    gone = true;
    stopDictation(false);
    input?.removeEventListener('input', onTyped);
    remove();
    offReview();
    offOff();
    offPrompt();
    offDownload?.();
    window.removeEventListener('keydown', onKey, true);
    button = null;
  });
}
