// The loading bar. While a file is opened or placed (or a PDF is
// made), a box over the canvas names the file, says what is happening and
// shows how far it has got; the taskbar button shows the same. Nothing
// underneath can be edited meanwhile, and no second file can be opened. The
// Agent Backdoor stays usable: it sits above the shield and keeps its keys.
//
// The box only appears once the work has taken 200 ms, so quick opens don't
// flash it. Each part of the work fills its own stretch of the bar as it is
// measured; a part that can't be measured shows a sweep over the rest of the
// bar instead. The bar never runs back.
//
// Long work must call measure() often: it is what lets the page repaint (it
// gives the event loop a turn every 50 ms or so) and where Cancel takes effect.

import { swept } from './memory.js';
import { pageTextKey } from './page-text.js';

const SHOW_AFTER = 200;
const BREATHE = 50;
// When index.html's own box shows, after the page started loading (styles.css).
const STANDING = 400;

const shield = document.getElementById('loading');
const box = shield.querySelector('.loading-box');
const title = shield.querySelector('.loading-title');
const fill = shield.querySelector('.loading-fill');
const rest = shield.querySelector('.loading-rest');
const line = shield.querySelector('.loading-step');
const cancelButton = shield.querySelector('.loading-cancel');

// Thrown out of measure() once Cancel is pressed.
export class Cancelled extends Error {
  constructor() { super('Cancelled'); }
}

// null when idle, else { verb, title, value, sweep, text, cancel, cancelled, shown, timer, sent }
let job = null, away = false;
let lastBreath = 0;
// What the last job showed, for the tests: [{ t, text, value, sweep, shown }].
export const history = [];

export const busy = () => !!job;
// Busy only behind the screen (an agent opening a document of its own).
export const quiet = () => !!job?.quiet;
export const what = () => job?.title || '';

// fn() each time the work ends, whatever came of it. Returns what stops it.
const idle = new Set();
export const onIdle = (fn) => { idle.add(fn); return () => idle.delete(fn); };

// A dialog is about to ask for a file that the main process then reads. The
// page is busy from now on; the box appears once the reading starts (see
// the 'file:reading' note below).
// text: what it says it is doing then.
export function expect(verb, { cancel = true, text = '' } = {}) {
  if (job) return;
  start(verb, null, cancel, text);
}

// Starts showing that `name` is being worked on: begin('Opening', 'drawing.ai').
// Keeps the clock running if a job was already under way.
// text: what it says it is doing until a step says otherwise.
// quiet: for an agent working behind the screen: no box, and the user carries on.
export function begin(verb, name, { cancel = true, text = '', quiet: hush = false } = {}) {
  if (!job) start(verb, name, cancel, text, hush);
  else {
    // Something else than what was under way (starting, then the start file).
    if (job.title && job.verb !== verb) {
      clearTimeout(job.timer);
      job.title = job.text = '';
      job.cancel = cancel;
    } else job.cancel = job.cancel && cancel;
    job.verb = verb;
    if (job.first === 'Starting') job.first = verb;
    named(name);
  }
}

function start(verb, name, cancel, text = '', hush = false) {
  away = false;
  job = { verb, first: verb, title: '', value: 0, sweep: true, text, cancel, cancelled: false, shown: false, timer: 0, sent: -1, quiet: hush };
  history.length = 0;
  if (hush) { named(name); return; }
  shield.hidden = false;
  document.body.classList.add('is-loading');
  // The box index.html shows until the page's code runs carries on as this one.
  job.standing = shield.classList.contains('starting') && performance.now() > STANDING;
  shield.classList.remove('shown', 'starting');
  if (name) named(name);
}

function named(name) {
  if (!name || job.title) return;
  job.title = `${job.verb} ${name}`;
  title.textContent = job.title;
  if (!job.text) job.text = 'Reading the file';
  job.began = performance.now();
  if (job.quiet) return;
  if (job.standing) appear();
  else if (!job.shown) job.timer = setTimeout(appear, SHOW_AFTER);
  else paint();
  note();
}

function appear() {
  if (!job || job.shown) return;
  clearTimeout(job.timer);
  job.shown = true;
  place();
  paint();
  shield.classList.add('shown');
  note();
}

// Puts the box up at once and waits until it has been drawn, for work about to
// hold the page: the timer above would never get its turn.
export async function show() {
  if (!job?.title || job.quiet) return;
  appear();
  await frame();
}

// The box sits in the middle of the canvas, wherever the panels leave it.
function place() {
  const r = document.getElementById('stage').getBoundingClientRect();
  box.style.left = `${r.left + r.width / 2}px`;
  box.style.top = `${r.top + r.height / 2}px`;
}
window.addEventListener('resize', () => { if (job?.shown) place(); });

function paint() {
  fill.style.transform = `scaleX(${job.value})`;
  rest.style.left = `${job.value * 100}%`;
  rest.classList.toggle('sweep', job.sweep);
  if (line.textContent !== job.text) line.textContent = job.text;
  cancelButton.hidden = !job.cancel;
  // The taskbar button: only a number from 0 to 1, or 'none'.
  if (Math.abs(job.value - job.sent) >= 0.01) {
    job.sent = job.value;
    window.bridge?.setProgress(job.value);
  }
}

function note() {
  history.push({ t: Math.round(performance.now() - (job.began ?? performance.now())), text: job.text, value: job.value, sweep: job.sweep, shown: job.shown });
}

// A part of the work that can't be measured: says what it is and sweeps.
export function step(text) {
  if (!job) return;
  job.text = text;
  job.sweep = true;
  if (job.shown) paint();
  note();
}

// done of total of a part of the work that fills from..to of the bar (0..1).
// Lets the page repaint now and then, and throws Cancelled once Cancel is
// pressed.
export async function measure(text, from, to, done, total) {
  if (!job) return;
  if (job.cancelled) throw new Cancelled();
  const k = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const value = Math.max(job.value, from + (to - from) * k);
  if (text !== job.text || value - job.value >= 0.002 || job.sweep) {
    job.text = text;
    job.value = value;
    job.sweep = false;
    if (job.shown) paint();
    note();
  }
  await breathe();
  await swept();
  if (job?.cancelled) throw new Cancelled();
}

// Gives the event loop a turn if it hasn't had one for a while, so the bar
// repaints and Cancel can be pressed.
export async function breathe() {
  const now = performance.now();
  if (now - lastBreath < BREATHE) return;
  await new Promise((resolve) => { wake.push(resolve); channel.port2.postMessage(0); });
  lastBreath = performance.now();
}
const channel = new MessageChannel(), wake = [];
channel.port1.onmessage = () => wake.shift()?.();

// Resolves once the next frame has been drawn (or soon, if the window is
// hidden and draws nothing), so what was just changed shows.
export function frame() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 250);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(timer); resolve(); }));
  });
}

// Throws Cancelled if Cancel has been pressed.
export function check() {
  if (job?.cancelled) throw new Cancelled();
}

// From here on the work can't be undone halfway (the document is being
// replaced), so Cancel goes.
export function noCancel() {
  if (!job) return;
  check();
  job.cancel = false;
  if (job.shown) cancelButton.hidden = true;
}

// Also for a stop that takes the file being opened with it (halt.js).
export function cancel() {
  if (!job?.cancel || job.cancelled) return;
  job.cancelled = true;
  job.text = 'Cancelling…';
  job.cancel = false;
  if (job.shown) paint();
  note();
}

// Pausing (pause.js) puts down the file being opened: it is cancelled, and
// wasPutDown() tells whoever was opening it to open it again on Resume. Any
// other work isn't stopped, nor is a file already going into its tab.
export function putDown() {
  if (job?.first !== 'Opening' || !job.cancel || job.cancelled) return;
  cancel();
  away = true;
  job.text = 'Pausing…';
  if (job.shown) paint();
}
// Stop All Processes: cancelled if it can be, and not opened again.
export function stop() {
  away = false;
  cancel();
}
// Whether the last job ended that way. Asked once.
export function wasPutDown() { const was = away; away = false; return was; }

// Done, failed or cancelled: the box goes.
export function end() {
  if (!job) return;
  clearTimeout(job.timer);
  if (job.sent >= 0) window.bridge?.setProgress('none');
  job = null;
  shield.hidden = true;
  shield.classList.remove('shown');
  document.body.classList.remove('is-loading');
  for (const fn of [...idle]) { try { fn(); } catch (err) { console.error(err); } }
}

cancelButton.addEventListener('click', cancel);

// Whether a key pressed in the Agent Backdoor is the panel's own: anything in
// a field, and what works its buttons elsewhere. The rest would be the app's.
const PANEL_KEYS = new Set(['Enter', ' ', 'Tab', 'Shift', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const panels = (e) => !!e.target.closest?.('#claude')
  && (e.target.matches('input, textarea, select, [contenteditable]') || PANEL_KEYS.has(e.key) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c'));

// While busy, keys do nothing but Esc, which cancels, except in the Agent
// Backdoor. The shield takes the pointer and the wheel.
window.addEventListener('keydown', (e) => {
  // A question asked meanwhile (Emergency Downsize) has its own keys.
  if (!job || job.quiet || document.querySelector('dialog[open]') || panels(e) || pageTextKey(e)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === 'Escape') cancel();
}, true);
shield.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
shield.addEventListener('contextmenu', (e) => e.preventDefault());

// The main process says when it starts reading a file the page asked for.
window.bridge?.onReading((name) => {
  if (job && !job.title) named(name);
});
