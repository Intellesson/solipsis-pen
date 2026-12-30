// The Image Trace panel (Window > Image Trace, in the dock) and
// Image Trace's place in Properties, laid out as Illustrator's are.
//
// The controls show draft settings: those of the selected tracing, or, with a
// plain picture selected, the ones last used (what Trace and Object > Image
// Trace > Make apply). With Preview on, a change is applied to the selected
// tracings a moment after the last one (each application one undo step);
// with it off, the Trace button applies them. Choosing a preset applies it at
// once, and makes a selected picture a tracing. Changing anything but the view
// makes the preset [Custom].

import { checkpoint, changed, selectedObjects } from './editor.js';
import { PRESETS, presetSettings, cleanTrace, LIMITS } from './trace-core.js';
import { makeTracing, expandTracing, resultOf, stateOf } from './trace.js';
import { showPanel, isOpen, onPanel } from './dock.js';

const $ = (id) => document.getElementById(id);
const SLIDERS = ['colors', 'grays', 'threshold', 'paths', 'corners', 'noise'];
const PAUSE = 400;   // ms after the last change before Preview traces

let draft = presetSettings('default');
let draftOf = null;      // the settings object the draft was read from
let edited = false;      // the draft has changes not yet applied
let preview = true;
let timer = 0;
let picked = '';         // the selected pictures, to notice a new selection

// The settings Trace and Make use.
export const traceSettings = () => cleanTrace(draft);

const pictures = () => selectedObjects().filter((o) => o.image);
const fmt = (n) => n.toLocaleString('en-US');

// Applies the draft to the selected pictures: plain ones become tracings,
// tracings take the new settings. Nothing happens to those already so.
function apply(objs = pictures()) {
  clearTimeout(timer);
  timer = 0;
  edited = false;
  const t = cleanTrace(draft), json = JSON.stringify(t);
  const need = objs.filter((o) => !o.trace || JSON.stringify(o.trace) !== json);
  if (need.length) makeTracing(t, need);
  draftOf = null;
}

// After a control changes. now: apply straight away (presets, Trace).
function edit(changes, { custom = true, now = false } = {}) {
  draft = cleanTrace({ ...draft, ...changes, ...(custom && { preset: 'custom' }) });
  const tracings = pictures().filter((o) => o.trace);
  if (now) apply();
  else if (preview && tracings.length) {
    edited = true;
    clearTimeout(timer);
    timer = setTimeout(() => apply(tracings), PAUSE);
  } else edited = true;
  renderTrace();
}

function presetOptions(withCustom, placeholder) {
  return (placeholder ? `<option value="">${placeholder}</option>` : '')
    + PRESETS.map(([id, name]) => `<option value="${id}">${name}</option>`).join('')
    + (withCustom ? '<option value="custom" disabled>[Custom]</option>' : '');
}

const set = (el, v) => { if (document.activeElement !== el) el.value = v; };

export function renderTrace() {
  const objs = pictures(), tracing = objs.find((o) => o.trace);
  // Edits not yet applied belong to the selection they were made for.
  const now = objs.map((o) => o.id).join();
  if (now !== picked && !timer) edited = false;
  picked = now;
  // The draft follows the selected tracing, unless it has changes of its own.
  if (tracing && tracing.trace !== draftOf && !edited) {
    draft = { ...tracing.trace };
    draftOf = tracing.trace;
  }
  if (!tracing) draftOf = null;
  renderProperties(objs, tracing);
  if (!isOpen('trace')) return;
  const off = !objs.length;
  for (const el of $('trace-panel').querySelectorAll('select, input, button.ic, #tr-trace')) if (el.id !== 'tr-preview') el.disabled = off;
  set($('tr-preset'), draft.preset);
  set($('tr-view'), draft.view);
  set($('tr-mode'), draft.mode);
  for (const k of SLIDERS) {
    set($(`tr-${k}`), draft[k]);
    set($(`tr-${k}-range`), draft[k]);
  }
  $('tr-colors-row').hidden = draft.mode !== 'color';
  $('tr-grays-row').hidden = draft.mode !== 'gray';
  $('tr-threshold-row').hidden = draft.mode !== 'bw';
  for (const b of $('trace-panel').querySelectorAll('[data-method]')) b.classList.toggle('active', b.dataset.method === draft.method);
  $('tr-snap').checked = draft.snap;
  $('tr-white').checked = draft.ignoreWhite;
  $('tr-preview').checked = preview;
  $('tr-expand').disabled = !tracing;
  // The counts and what is going on.
  const state = tracing && stateOf(tracing), r = tracing && resultOf(tracing);
  const counts = r?.counts[tracing.trace.method];
  $('tr-n-paths').textContent = counts ? fmt(counts.paths) : '–';
  $('tr-n-colors').textContent = counts ? fmt(counts.colors) : '–';
  $('tr-n-anchors').textContent = counts ? fmt(counts.anchors) : '–';
  $('tr-busy').hidden = state !== 'tracing';
  $('tr-status').textContent = state === 'tracing' || timer ? 'Tracing…' : edited && tracing ? 'Not traced yet' : '';
  let note = '';
  if (!objs.length) note = 'Select a picture to trace it.';
  else if (!tracing) note = 'Choose a preset, or press Trace, to trace the selected picture.';
  else if (state && state !== 'ready' && state !== 'tracing') note = `Could not trace the picture: ${state}`;
  $('tr-note').textContent = note;
  $('tr-note').hidden = !note;
}

// Properties: a preset menu that traces a picture, or a tracing's preset
// (its Expand is among the Quick Actions).
function renderProperties(objs, tracing) {
  $('trace-group').hidden = !objs.length;
  if (!objs.length) return;
  $('tp-make-row').hidden = !!tracing;
  $('tp-traced-row').hidden = !tracing;
  if (tracing) set($('tp-preset'), tracing.trace.preset);
  $('tp-make').value = '';
}

function bindSlider(k) {
  const [lo, hi] = LIMITS[k], range = $(`tr-${k}-range`), field = $(`tr-${k}`);
  for (const el of [range, field]) Object.assign(el, { min: lo, max: hi, step: 1 });
  range.addEventListener('input', () => { field.value = range.value; edit({ [k]: Number(range.value) }); });
  field.addEventListener('change', () => edit({ [k]: Number(field.value) }));
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); });
}

function bind() {
  $('tr-preset').innerHTML = presetOptions(true);
  $('tp-preset').innerHTML = presetOptions(true);
  $('tp-make').innerHTML = presetOptions(false, 'Image Trace…');
  $('tr-preset').addEventListener('change', (e) => edit(presetSettings(e.target.value, draft.view), { custom: false, now: true }));
  $('tr-view').addEventListener('change', (e) => {
    // The view is how a tracing shows, not how it is traced: it applies at once.
    draft = { ...draft, view: e.target.value };
    const tracings = pictures().filter((o) => o.trace && o.trace.view !== draft.view);
    if (tracings.length) {
      checkpoint();
      for (const o of tracings) o.trace = { ...o.trace, view: draft.view };
      if (!edited) draftOf = null;
      changed();
    }
    renderTrace();
  });
  $('tr-mode').addEventListener('change', (e) => edit({ mode: e.target.value }));
  for (const k of SLIDERS) bindSlider(k);
  for (const b of $('trace-panel').querySelectorAll('[data-method]')) b.addEventListener('click', () => edit({ method: b.dataset.method }));
  $('tr-snap').addEventListener('change', (e) => edit({ snap: e.target.checked }));
  $('tr-white').addEventListener('change', (e) => edit({ ignoreWhite: e.target.checked }));
  $('tr-preview').addEventListener('change', (e) => {
    preview = e.target.checked;
    if (preview && edited && pictures().some((o) => o.trace)) apply(pictures().filter((o) => o.trace));
    renderTrace();
  });
  $('tr-advanced').addEventListener('click', () => {
    $('tr-adv').hidden = !$('tr-adv').hidden;
    $('tr-advanced').classList.toggle('open', !$('tr-adv').hidden);
  });
  $('tr-trace').addEventListener('click', () => apply());
  $('tr-expand').addEventListener('click', () => expandTracing());
  $('tp-make').addEventListener('change', (e) => {
    if (!e.target.value) return;
    draft = presetSettings(e.target.value, draft.view);
    apply();
    e.target.value = '';
  });
  $('tp-preset').addEventListener('change', (e) => edit(presetSettings(e.target.value, draft.view), { custom: false, now: true }));
  $('tp-open').addEventListener('click', () => showPanel('trace'));
  onPanel((name, on) => { if (name === 'trace' && on) renderTrace(); });
}

bind();
