// Voice in the Agent Backdoor's prompt box, two buttons as in Claude's apps.
// The microphone is dictation: press to start, press again to stop, and what
// is said is written into the prompt box as it is spoken (live.js), to be read
// over and sent (Esc drops it); nothing else is heard. The phone starts a call: the app listens, and when the user has
// stopped talking for about a second (vad.js) what they said is turned into
// text on this computer (bridge.voice, electron/voice.js: whisper.cpp) and
// sent as a prompt, like typed text (it waits its turn while the agent
// works). When the agent has answered, the reply is read aloud (speech.js),
// and the app listens again.
//
// While it speaks it still listens, for the user talking over it (BargeIn in
// vad.js: well above what is left of its own voice after echo cancellation,
// for about 280 ms): it stops at once, and what the user is saying, from
// just before they started, becomes the next prompt. Esc anywhere stops the
// speaking too; pressing the phone ends the call, whatever it is doing.
// While a call is on, the microphone's place holds Mute, which stops it
// hearing anything until pressed again (replies are still read aloud).
// Right-clicking the phone (or its corner triangle) opens the menu of voices
// and speeds (menu.js). A call that was
// on comes back on after the page reloads.
//
// The first call needs the speech model (148 MB); the button offers to
// download it.
//
// For trying calls without speaking, from DevTools:
//   const v = await import('/ext/voice-calls/index.js');
//   await v.debug.start({ muted: true }); await v.debug.feed(wavBytes);
//   v.debug.state(), v.debug.log

import { addBoxButton, onChat, askAgent, flash } from '/js/claude.js';
import { agentOff, onOff } from '/js/library-state.js';
import { keep } from '/js/reload.js';
import { mark, onReview } from '/js/review.js';
import { choose, notify } from '/js/dialog.js';
import { Detector, BargeIn, wavOf } from './vad.js';
import { openMic } from './recorder.js';
import { Dictation } from './live.js';
import { spoken, speak, stopSpeaking, isSpeaking, warm, debug as speechDebug } from './speech.js';
import { voiceMenu } from './menu.js';

const MIC = '<svg viewBox="0 0 16 16"><rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25"/><path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2"/></svg>';
const PHONE = '<svg viewBox="0 0 16 16"><path d="M5.2 2.2 3.4 2.5c-.6.1-1 .7-.9 1.3.7 4.9 4.5 8.7 9.4 9.4.6.1 1.2-.3 1.3-.9l.3-1.8c.1-.5-.2-1-.7-1.2l-2.1-.8c-.4-.2-.9 0-1.2.3l-.7.9c-1.6-.8-2.9-2.1-3.7-3.7l.9-.7c.3-.3.5-.8.3-1.2l-.8-2.1c-.2-.5-.7-.8-1.2-.7z"/></svg>';
const MUTED = '<svg viewBox="0 0 16 16"><rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25"/><path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2M2.5 2.5l11 11"/></svg>';
const MAX_DICTATION = 600;   // seconds
const LABELS = { muted: 'Muted', listening: 'Listening', hearing: 'Listening', transcribing: 'Transcribing', speaking: 'Speaking', working: 'Working' };

let api = null;
let gone = false;
let button = null, label = null;
let dictateButton = null;
let muteButton = null;  // shown while a call is on
let dictation = null;   // { mic, words (live.js), count, transcribing, shown } while dictating
let call = null;        // { mic, detector, barge, transcribing, held, quietUntil, interrupted }
let menu = null;
let starting = false;
let downloading = null; // { done, total } while the model downloads
let ownPrompt = false;  // a prompt the call itself is sending
let shownLevel = -1;
const voice = () => window.bridge?.voice || null;

function stateOf() {
  if (!call) return '';
  if (isSpeaking()) return 'speaking';
  if (call.detector.hearing) return 'hearing';
  if (call.transcribing) return 'transcribing';
  if (call.muted) return 'muted';
  if (call.working) return 'working';
  return 'listening';
}

function show() {
  if (!button) return;
  const state = stateOf();
  button.classList.toggle('on', !!call);
  button.classList.toggle('downloading', !!downloading && !call);
  button.dataset.state = state;
  const pct = downloading ? Math.floor((downloading.done / downloading.total) * 100) : 0;
  if (downloading && !call) button.style.setProperty('--progress', String(pct / 100));
  label.textContent = downloading && !call ? `${pct}%` : '';
  button.title = call ? `End Voice Call (${LABELS[state]})` : downloading ? `Downloading the Speech Model (${pct}%)` : 'Voice Call';
  button.setAttribute('aria-pressed', String(!!call));
  if (!call) setLevel(0);
  showInPrompt(call ? LABELS[state] : dictation ? (dictation.transcribing ? 'Transcribing' : 'Listening') : '');
  if (muteButton) {
    muteButton.hidden = !call;
    muteButton.classList.toggle('on', !!call?.muted);
    muteButton.innerHTML = call?.muted ? MUTED : MIC;
    muteButton.title = call?.muted ? 'Unmute' : 'Mute';
    muteButton.setAttribute('aria-pressed', String(!!call?.muted));
  }
  if (dictateButton) {
    dictateButton.hidden = !!call;
    dictateButton.classList.toggle('on', !!dictation);
    dictateButton.dataset.state = dictation?.transcribing ? 'transcribing' : dictation ? 'hearing' : '';
    dictateButton.title = dictation ? (dictation.transcribing ? 'Transcribing' : 'Stop Dictation') : 'Dictate';
    dictateButton.setAttribute('aria-pressed', String(!!dictation));
    if (!dictation) dictateButton.style.setProperty('--level', '0');
  }
}

// While a call is on, the empty prompt box says what the call is doing; the
// agent's own words come back when it ends.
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

function setLevel(v) {
  const l = Math.round(v * 20) / 20;
  if (l === shownLevel || !button) return;
  shownLevel = l;
  button.style.setProperty('--level', String(l));
}

// ---------- hearing ----------

function onFrame(c, frame) {
  if (call !== c) return;
  // Muted: nothing is heard at all, not even someone talking over a reply.
  if (c.muted) {
    if (c.detector.hearing) { c.detector.reset(); show(); }
    setLevel(0);
    return;
  }
  // While the agent works, nothing is heard: the room's talk would otherwise
  // queue up as prompts. It listens again once the reply has been said.
  if (c.working && !isSpeaking()) {
    if (c.detector.hearing) { c.detector.reset(); show(); }
    setLevel(0);
    return;
  }
  // While it speaks, and a moment after (the room's echo of the last word),
  // only someone talking over it counts.
  if (isSpeaking() || performance.now() < c.quietUntil) {
    if (c.detector.hearing) { c.detector.reset(); show(); }
    if (c.barge.push(frame)) interrupt(c);
    else setLevel(c.barge.level * 0.5);
    return;
  }
  const was = c.detector.hearing;
  c.detector.push(frame);
  sofar(c);
  setLevel(c.detector.hearing ? c.detector.level : c.detector.level * 0.5);
  if (was !== c.detector.hearing) {
    show();
    if (!c.detector.hearing && c.held) say(c, c.held);
  }
}

// The words of someone still speaking, over the prompt box: read again about
// once a second.
let liveLine = null;
function showLive(text) {
  if (!liveLine) return;
  liveLine.textContent = text;
  liveLine.hidden = !text;
  liveLine.scrollTop = liveLine.scrollHeight;
}
async function sofar(c) {
  if (!c.detector.hearing || c.reading) return;
  const n = c.detector.frames.length;
  if (n < 60 || n - (c.tried || 0) < 35 && n > (c.tried || 0)) return;
  c.reading = true;
  c.tried = n;
  const turn = c.turn;
  try {
    // The last stretch is enough once someone goes on for long.
    const s = c.detector.sofar(), r = await voice().live?.(wavOf(s.length > 25 * 16000 ? s.slice(-25 * 16000) : s));
    if (call === c && c.turn === turn && r?.text) showLive((s.length > 25 * 16000 ? '… ' : '') + r.text);
  } catch { /* the whole of it is read when they stop */ } finally { c.reading = false; }
}

export const debug = { log: [] };

// The user talks over the app: it stops speaking, and what they are saying
// carries on as an utterance from just before they started.
function interrupt(c) {
  c.interrupted = true;
  c.held = null;
  c.quietUntil = 0;
  const was = isSpeaking();
  stopSpeaking();
  c.detector.begin(c.barge.frames());
  debug.log.push({ at: Date.now(), bargeIn: true, speaking: was, residue: +c.barge.residue.toFixed(1), threshold: +c.barge.threshold.toFixed(1) });
  show();
}

async function heard(c, samples) {
  c.transcribing++;
  c.turn = (c.turn || 0) + 1;
  c.tried = 0;
  show();
  try {
    const r = await voice().transcribe(wavOf(samples));
    debug.log.push({ at: Date.now(), seconds: samples.length / 16000, ...r });
    if (call !== c) return;
    if (r?.text) {
      ownPrompt = true;
      try { askAgent(r.text); } finally { ownPrompt = false; }
    } else if (r?.error) {
      flash(r.error);
      if (r.missing) endCall();
    }
  } catch (err) {
    console.error('Voice calls: the recording could not be transcribed:', err);
  } finally {
    c.transcribing--;
    if (!c.detector.hearing) showLive('');
    if (call === c) show();
  }
}

// ---------- speaking ----------

async function say(c, words) {
  c.held = null;
  c.interrupted = false;
  c.detector.reset();
  c.barge.start(c.detector.floor);
  const done = speak(words, { onPlay: () => c.barge.learn() });
  show();
  await done;
  if (call !== c) return;
  // The room's echo of the last word dies away before listening as usual.
  if (!c.interrupted) c.quietUntil = performance.now() + 300;
  show();
}

// Stops the speaking; the call goes on listening.
function hush() {
  stopSpeaking();
  if (call) call.held = null;
  show();
}

function onReply({ text, error, stopped }) {
  const c = call;
  if (c) c.working = false;
  if (c) show();
  if (!c || stopped) return;
  const words = spoken(text) || (error ? spoken(error, 40) : '');
  if (!words) return;
  // Not over the user while they are talking: once they stop.
  if (c.detector.hearing) c.held = words;
  else say(c, words);
}

function onPrompt() {
  if (dictation) leave(dictation);
  if (call) { call.working = true; show(); }
  if (ownPrompt) return;
  stopSpeaking();
  if (call) call.held = null;
  show();
}

// Esc anywhere in the window stops the speaking (the menu first, if open);
// when nothing is being said, Esc is left to whatever else wants it.
function onKey(e) {
  if (e.key !== 'Escape') return;
  if (menu?.isOpen()) { e.preventDefault(); e.stopImmediatePropagation(); menu.close(); return; }
  if (dictation && !dictation.transcribing) { e.preventDefault(); e.stopImmediatePropagation(); stopDictation(false); return; }
  if (!isSpeaking()) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  hush();
}

function onClick(e) {
  if (e.target.closest('.voice-more')) { menu.toggle(); return; }
  menu.close();
  // Always a way out: a click ends the call, whatever it is doing (a noisy
  // room can keep it hearing for ever). Esc stops only the speaking.
  if (call) endCall();
  else startCall();
}

function onContext(e) {
  e.preventDefault();
  menu.toggle();
}

// ---------- starting and ending ----------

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
// missing (quiet: say nothing, offer nothing).
async function speechReady(quiet) {
  const v = voice();
  if (!v) { if (!quiet) notify("This copy of the app can't turn speech into text."); return false; }
  const st = await v.status();
  if (!st.whisper) { if (!quiet) notify('Speech recognition is missing from this copy of the app.'); return false; }
  if (st.downloading && !quiet) {
    const pick = await choose('Stop downloading the speech model?', { buttons: ['Stop Download', 'Keep Downloading'], defaultId: 1, cancelId: 1 });
    if (pick === 0) v.cancelDownload();
    return false;
  }
  return !!st.model || (!quiet && getModel(st));
}

async function startCall({ quiet = false, muted = false } = {}) {
  if (call || starting || gone || agentOff()) return;
  if (dictation) stopDictation(false);
  starting = true;
  try {
    if (!(await speechReady(quiet))) return;
    voice().ready?.();   // the speech model, for the words as they are said
    warm();   // the voices take a moment to list and load the first time
    const c = { mic: null, detector: null, barge: new BargeIn(), transcribing: 0, held: null, quietUntil: 0, interrupted: false };
    c.detector = new Detector({ onUtterance: (samples) => heard(c, samples) });
    c.mic = await openMic((frame) => onFrame(c, frame), api.url('capture-worklet.js'), { muted });
    if (gone || call || agentOff()) { c.mic.close(); return; }
    call = c;
  } catch (err) {
    console.error('Voice calls: the microphone could not be opened:', err);
    if (!quiet) notify("The microphone couldn't be opened.", micAdvice(err));
  } finally {
    starting = false;
    show();
  }
}

function endCall() {
  const c = call;
  call = null;
  if (c) c.mic.close();
  showLive('');
  stopSpeaking();
  show();
}

// ---------- dictation ----------

async function startDictation({ muted = false } = {}) {
  if (dictation || starting || gone || agentOff()) return;
  if (call) endCall();
  starting = true;
  try {
    if (!(await speechReady(false))) return;
    voice().ready?.();
    const d = { mic: null, count: 0, transcribing: false, shown: null };
    d.words = new Dictation({
      read: (s, before) => voice().transcribe(wavOf(s), before),
      live: async (s, before) => voice().live?.(wavOf(s), before) ?? null,
      onText: (text) => { if (dictation === d && !d.transcribing) write(d, text); },
    });
    d.mic = await openMic((frame) => onDictated(d, frame), api.url('capture-worklet.js'), { muted });
    if (gone || dictation || call || agentOff()) { d.mic.close(); return; }
    d.start = input?.value ?? '';
    dictation = d;
    input?.focus();
  } catch (err) {
    console.error('Voice calls: the microphone could not be opened:', err);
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
  dictateButton?.style.setProperty('--level', String(Math.round(Math.min(1, Math.max(0, (db + 55) / 35)) * 20) / 20));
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
    console.error('Voice calls: the dictation could not be transcribed:', err);
  } finally {
    if (dictation === d) dictation = null;
    show();
  }
}

// Mutes or unmutes the call: muted, nothing is heard, and replies are still
// read aloud.
function toggleMute() {
  if (!call) return;
  call.muted = !call.muted;
  call.detector.reset();
  show();
}

function onDictateClick() {
  menu?.close();
  if (dictation) stopDictation(true);
  else startDictation();
}

Object.assign(debug, {
  start: (opts) => startCall(opts),
  end: endCall,
  mute: (on) => call?.mic.mute(on),
  dictate: (opts) => startDictation(opts),
  feedDictation: (bytes) => (dictation ? dictation.mic.feed(bytes) : Promise.reject(new Error('Not dictating.'))),
  stopDictation,
  toggleMute,
  feed: (bytes) => (call ? call.mic.feed(bytes) : Promise.reject(new Error('No call is on.'))),
  state: () => ({ on: !!call, state: stateOf(), speaking: isSpeaking(), transcribing: call?.transcribing || 0, floor: call?.detector.floor ?? null, level: call?.detector.level ?? 0, residue: call?.barge.residue ?? null, threshold: call?.barge.threshold ?? null }),
  // Reads text aloud as a reply would be (during a call, with talking over it).
  say: (text) => (call ? say(call, spoken(text)) : speak(spoken(text))),
  hush,
  speech: speechDebug,
  menu: () => menu,
});

// ---------- the extension ----------

export function activate(a) {
  api = a;
  gone = false;
  api.css('voice.css');
  button = document.createElement('button');
  button.type = 'button';
  button.className = 'voice-call';
  button.innerHTML = PHONE;
  label = document.createElement('span');
  label.className = 'voice-state';
  const more = document.createElement('span');
  more.className = 'voice-more';
  more.title = 'Voice and Speed';
  button.append(label, more);
  button.addEventListener('click', onClick);
  button.addEventListener('contextmenu', onContext);
  dictateButton = document.createElement('button');
  dictateButton.type = 'button';
  dictateButton.className = 'voice-call voice-dictate';
  dictateButton.innerHTML = MIC;
  dictateButton.addEventListener('click', onDictateClick);
  const removeDictate = addBoxButton(dictateButton, api.id);
  muteButton = document.createElement('button');
  muteButton.type = 'button';
  muteButton.className = 'voice-call voice-mute';
  muteButton.hidden = true;
  muteButton.addEventListener('click', toggleMute);
  const removeMute = addBoxButton(muteButton, api.id);
  const remove = addBoxButton(button, api.id);
  menu = voiceMenu(button, { preview: (text) => (call ? say(call, text) : speak(text)) });
  liveLine = Object.assign(document.createElement('div'), { className: 'voice-live', hidden: true });
  document.getElementById('claude-queued')?.after(liveLine);
  input?.addEventListener('input', onTyped);
  mark(button, api.id);
  mark(dictateButton, api.id);
  const offReview = onReview(() => { mark(button, api.id); mark(dictateButton, api.id); });
  // The panel turned off in the Tools Library: nothing listens or speaks.
  const offOff = onOff(() => { if (agentOff()) { endCall(); stopDictation(false); hush(); } });
  const offReply = onChat('reply', onReply);
  const offPrompt = onChat('prompt', onPrompt);
  const offDownload = voice()?.onDownload((p) => { downloading = p?.finished || p?.failed ? null : p; show(); });
  voice()?.status().then((st) => { if (st?.downloading) { downloading = st.downloading; show(); } }).catch(() => {});
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pagehide', stopSpeaking);
  // A call that was on when the page reloaded (an agent trying its change)
  // carries on in the next page.
  keep('voice-calls', {
    save: () => ({ on: !!call && !gone }),
    restore: (s) => { if (s?.on) startCall({ quiet: true }); },
  });
  show();
  api.onDispose(() => {
    gone = true;
    endCall();
    stopDictation(false);
    liveLine?.remove();
    liveLine = null;
    input?.removeEventListener('input', onTyped);
    menu.dispose();
    menu = null;
    remove();
    removeDictate();
    removeMute();
    dictateButton = null;
    muteButton = null;
    offReview();
    offOff();
    offReply();
    offPrompt();
    offDownload?.();
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pagehide', stopSpeaking);
    button = null;
  });
}
