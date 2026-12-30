// Illustrator's Edit > Spelling: Check Spelling… (Ctrl+I), a small window that
// stays open over the canvas and goes through the document's type in stacking
// order, one unknown word at a time (Ignore, Ignore All, Change, Change All,
// Add), and Auto Spell Check, red squiggles under unknown words on the canvas.
//
// The words are checked by the system's spell checker on Windows, Electron's
// elsewhere, through bridge.spell (preload.js), in the language chosen in the
// window (UK English to begin with; the user's, not the document's). Each word
// is asked about once a session and language; Ignore All lasts the session; Add puts the word
// in the spell checker's own dictionary and in ours (localStorage), since the
// checker may go on calling it unknown until it reloads its list.
//
// The word is marked as Find and Replace marks a match (an overlay of its
// letters' boxes), and changed through respell(), so new letters keep the
// style of the first one they replace. The squiggles are an overlay in screen
// space: never exported.
//
// Check: Whole Chain, offered while the document is one of a chain, goes on
// through every document of it: spellHooks.scope, which the document-chain
// extension fills in. A document is left once nothing in it is unknown, and
// Change All reaches those still to come as they are reached.

import { ed, checkpoint, changed, select } from '/js/editor.js';
import { eachObject, findObject } from '/js/doc.js';
import { applyMatrix } from '/js/geometry.js';
import { layoutOf, relayoutNow } from '/js/type.js';
import { respell } from '/js/runs.js';
import { toScreen } from '/js/view.js';
import { ID } from '/js/brand.js';
import { Cancelled } from '/js/loading.js';
import { wordsIn, placesOf } from './words.js';

// scope() is null or { label, count, at(), bring(i), name(i) }: documents that
// can be checked in one go, which one is in front, bringing one there.
export const spellHooks = { scope: null };

const spell = () => window.bridge?.spell || null;
const STORE = `${ID}.spelling`;

// ---------- what is known ----------

const unknown = new Map();   // word -> true when the checker doesn't know it
const asking = new Set();
const ignored = new Set();   // Ignore All, for the session
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } })();
const added = new Set(Array.isArray(saved.words) ? saved.words.filter((w) => typeof w === 'string') : []);
let auto = !!saved.auto;
let language = typeof saved.language === 'string' && /^[\w-]{2,20}$/.test(saved.language) ? saved.language : 'en-GB';
const store = () => { try { localStorage.setItem(STORE, JSON.stringify({ auto, language, words: [...added] })); } catch { /* full */ } };

// The words the user added or ignores, for other extensions that check
// spelling (outline-spellcheck).
export const userWords = {
  has: (w) => ignored.has(w) || added.has(w),
  ignore(w) { ignored.add(w); changed('overlay'); },
  add(w, inWhich = language) { added.add(w); store(); spell()?.add(w, inWhich); changed('overlay'); },
};

const isBad = (w) => unknown.get(w) === true && !ignored.has(w) && !added.has(w);

// Asks about the words not asked about yet. Resolves once they are known.
async function learn(words) {
  const s = spell(), fresh = [...new Set(words)].filter((w) => !unknown.has(w) && !asking.has(w));
  if (!s || !fresh.length) return false;
  fresh.forEach((w) => asking.add(w));
  const inWhich = language;
  try {
    const bad = new Set(await s.check(fresh, inWhich));
    if (inWhich === language) for (const w of fresh) unknown.set(w, bad.has(w));
  } finally { fresh.forEach((w) => asking.delete(w)); }
  return true;
}

// The words of a text, cached by its wording.
const wordCache = new Map();
function wordsOf(content) {
  let list = wordCache.get(content);
  if (!list) {
    if (wordCache.size > 2000) wordCache.clear();
    wordCache.set(content, list = wordsIn(content));
  }
  return list;
}

// The unknown words of a type object, once every word is known.
async function badIn(o) {
  const list = wordsOf(o.text.content);
  await learn(list.map((w) => w.word));
  return list.filter((w) => isBad(w.word) && !passed.has(placeOf(o.id, w)));
}
const placeOf = (id, w) => `${id}:${w.from}:${w.word}`;

// ---------- Check Spelling ----------

let box = null;
let hit = null;   // { id, from, to, word }
let busy = false;
const passed = new Set();   // Ignore: the places passed over in this check
let whole = false;          // Check: Whole Chain
let finished = new Set();   // the chain's documents with nothing left to ask
let swaps = new Map();      // Change All in a chain: word -> what to put
let count = 0;              // how many places changed in this check

function candidates() {
  const out = [];
  for (const [o, layer] of eachObject(ed.doc)) {
    if (!o.text?.content || !o.visible || !layer.visible || o.locked || layer.locked) continue;
    out.push(o);
  }
  return out;
}

// The next unknown word after (id, at), going round once.
async function nextBad(after) {
  const list = candidates();
  let start = after ? list.findIndex((o) => o.id === after.id) : 0;
  if (start < 0) start = 0;
  for (let k = 0; k <= list.length && list.length; k++) {
    const o = list[(start + k) % list.length];
    const found = await badIn(o);
    const pick = k === 0 && after?.id === o.id ? found.find((m) => m.from >= after.at)
      : k === list.length ? found.find((m) => !after || m.from < after.at) : found[0];
    if (pick) return { id: o.id, ...pick };
  }
  return null;
}

const scope = () => (whole && spellHooks.scope?.()) || null;

// The next one, going on through the chain's documents once the one in front
// has none left.
async function nextAnywhere(after) {
  const s = scope();
  for (;;) {
    const m = await nextBad(after);
    if (m || !s) return m;
    finished.add(s.at());
    const next = Array.from({ length: s.count }, (_, k) => (s.at() + 1 + k) % s.count).find((i) => !finished.has(i));
    if (next === undefined) return null;
    say(`Checking ${s.name(next)}…`);
    try { await s.bring(next); } catch (err) {
      if (err instanceof Cancelled) throw err;
      finished.add(next);
      missed.push(s.name(next));
      continue;
    }
    after = null;
    swapHere();
  }
}
let missed = [];

// What Change All said in an earlier document, in this one: one undo step.
function swapHere() {
  const work = [];
  for (const [word, rep] of swaps) for (const o of candidates()) if (placesOf(o.text.content, word).length) work.push([o, word, rep]);
  if (!work.length) return;
  checkpoint();
  for (const [o, word, rep] of work) {
    const places = placesOf(o.text.content, word);
    replaceIn(o, places, rep);
    count += places.length;
  }
  changed();
}

function restart() {
  passed.clear();
  finished = new Set();
  swaps = new Map();
  missed = [];
  count = 0;
  hit = null;
}

// Brings the word into view if it isn't, clear of the window.
function reveal(o, m) {
  const cells = layoutOf(o)?.cells, r = document.getElementById('canvas')?.getBoundingClientRect();
  const pts = [];
  for (let i = m.from; i < m.to; i++) for (const [x, y] of cells?.get(i)?.pts || []) pts.push(applyMatrix(o.text.m)(x, y));
  if (!pts.length || !r) return;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const at = toScreen(cx, cy), w = box?.getBoundingClientRect();
  const under = w && at.x + r.left > w.left - 40 && at.x + r.left < w.right + 40 && at.y + r.top > w.top - 30 && at.y + r.top < w.bottom + 30;
  if (!under && at.x > 60 && at.y > 60 && at.x < r.width - 60 && at.y < r.height - 60) return;
  ed.view.x += r.width * 0.4 - at.x;
  ed.view.y += r.height / 2 - at.y;
  changed('view');
}

// The object the word shown is still in, as found.
function current() {
  if (!hit) return null;
  const o = findObject(ed.doc, hit.id)?.obj;
  return o?.text?.content.slice(hit.from, hit.to) === hit.word ? o : null;
}

async function show(m) {
  hit = m;
  if (m) {
    select([m.id]);
    reveal(findObject(ed.doc, m.id).obj, m);
  }
  changed('overlay');
  if (!box) return;
  $('word').value = m?.word || '';
  $('to').value = '';
  const sugg = $('sugg');
  sugg.replaceChildren();
  say(m ? `Word Not Found:${scope() ? ` ${scope().name(scope().at())}` : ''}` : done());
  update();
  if (!m) { restart(); return; }
  const list = await spell()?.suggest(m.word, language) || [];
  if (hit !== m || !box) return;
  for (const w of list) sugg.append(Object.assign(document.createElement('option'), { value: w, textContent: w }));
  if (list.length) { sugg.selectedIndex = 0; $('to').value = list[0]; }
  update();
}

const done = () => ['Spell check complete.', count && `${count} changed.`, missed.length && `Not checked: ${missed.join(', ')}.`].filter(Boolean).join(' ');

// Runs a step at a time: each one waits for the checker.
const step = (fn) => async () => {
  if (busy) return;
  busy = true;
  update();
  try { await fn(); } catch (err) {
    if (!(err instanceof Cancelled)) throw err;
    hit = null;
    say('Stopped.');
  } finally { busy = false; update(); }
};

const start = step(async () => {
  if (!spell()) { say('No spell checker is available.'); return; }
  say('Checking…');
  await show(await nextAnywhere(hit ? { id: hit.id, at: hit.to } : null));
});

const ignore = step(async () => {
  if (!hit) return;
  passed.add(placeOf(hit.id, hit));
  await show(await nextAnywhere({ id: hit.id, at: hit.to }));
});

const ignoreAll = step(async () => {
  if (!hit) return;
  ignored.add(hit.word);
  changed('overlay');
  await show(await nextAnywhere({ id: hit.id, at: hit.from }));
});

const add = step(async () => {
  if (!hit) return;
  added.add(hit.word);
  store();
  spell()?.add(hit.word, language);
  changed('overlay');
  await show(await nextAnywhere({ id: hit.id, at: hit.from }));
});

function replaceIn(o, places, rep) {
  let content = o.text.content;
  for (const m of [...places].sort((a, b) => b.from - a.from)) {
    content = content.slice(0, m.from) + rep + content.slice(m.to);
    respell(o, content, m.from + rep.length);
  }
  relayoutNow(o, true);
}

const change = step(async () => {
  const o = current(), rep = $('to').value;
  if (!o || !rep) return;
  checkpoint();
  replaceIn(o, [hit], rep);
  count++;
  changed();
  await show(await nextAnywhere({ id: o.id, at: hit.from + rep.length }));
});

const changeAll = step(async () => {
  const o = current(), rep = $('to').value;
  if (!o || !rep) return;
  const { word } = hit;
  const work = candidates().map((c) => [c, placesOf(c.text.content, word)]).filter(([, p]) => p.length);
  checkpoint();
  for (const [c, p] of work) { replaceIn(c, p, rep); count += p.length; }
  if (scope()) swaps.set(word, rep);
  changed();
  await show(await nextAnywhere({ id: o.id, at: hit.from + rep.length }));
});

// ---------- the canvas ----------

// The letters of from..to as one path, in the document's space.
function lettersPath(o, from, to) {
  const l = layoutOf(o);
  if (!l?.cells) return '';
  const map = applyMatrix(o.text.m);
  let d = '';
  for (let i = from; i < to; i++) {
    const cell = l.cells.get(i);
    if (cell) d += `M${cell.pts.map(([x, y]) => map(x, y).join(' ')).join('L')}Z`;
  }
  return d;
}

// A squiggle under each letter of from..to, in screen space.
function squiggle(o, l, map, from, to) {
  let d = '';
  for (let i = from; i < to; i++) {
    const cell = l.cells.get(i);
    if (!cell) continue;
    const a = toScreen(...map(...cell.pts[3])), b = toScreen(...map(...cell.pts[2]));
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const n = Math.max(2, Math.round(len / 2.5)), nx = (-dy / len) * 1.3, ny = (dx / len) * 1.3;
    d += `M${(a.x + nx).toFixed(1)} ${(a.y + ny).toFixed(1)}`;
    for (let k = 1; k <= n; k++) {
      const s = k % 2 ? -1 : 1;
      d += `L${(a.x + (dx * k) / n + nx * (1 + s)).toFixed(1)} ${(a.y + (dy * k) / n + ny * (1 + s)).toFixed(1)}`;
    }
  }
  return d;
}

let asked = false;
function overlay() {
  let doc = '', screen = '';
  if (box && hit) {
    const o = current(), d = o && lettersPath(o, hit.from, hit.to);
    if (d) doc = `<path class="ov-textsel" d="${d}"/>`;
  }
  if (auto && spell()) {
    let d = '';
    const wanted = [];
    for (const [o, layer] of eachObject(ed.doc)) {
      if (!o.text?.content || !o.visible || !layer.visible) continue;
      const list = wordsOf(o.text.content), l = layoutOf(o);
      if (!l?.cells) continue;
      const map = applyMatrix(o.text.m);
      for (const w of list) {
        if (!unknown.has(w.word)) wanted.push(w.word);
        else if (isBad(w.word)) d += squiggle(o, l, map, w.from, w.to);
      }
    }
    if (d) screen = `<path class="spell-squiggle" d="${d}"/>`;
    // What isn't known yet is asked about, then drawn.
    if (wanted.length && !asked) {
      asked = true;
      learn(wanted).then((any) => { asked = false; if (any) changed('overlay'); }, () => { asked = false; });
    }
  }
  return doc || screen ? { doc, screen } : '';
}

function toggleAuto() {
  auto = !auto;
  store();
  changed('overlay');
}

// ---------- the window ----------

const $ = (k) => box.querySelector(`[data-k="${k}"]`);
function say(text) { if (box) $('status').textContent = text; }
function update() {
  if (!box) return;
  const can = !!current() && !busy;
  $('start').textContent = hit ? 'Find Next' : 'Start';
  $('start').disabled = busy;
  for (const k of ['ignore', 'ignore-all', 'add']) $(k).disabled = !can;
  for (const k of ['change', 'change-all']) $(k).disabled = !can || !$('to').value;
  const s = spellHooks.scope?.() || null;
  $('scope').closest('label').hidden = !s;
  if (s) $('scope').options[1].textContent = s.label;
  else if (!busy) whole = false;
  $('scope').value = whole ? 'chain' : 'doc';
  $('scope').disabled = $('language').disabled = busy;
}

function close() {
  box?.remove();
  box = null;
  restart();
  changed('overlay');
}

function open() {
  if (box) { $('start').focus(); return; }
  box = document.createElement('div');
  box.className = 'spelling';
  box.innerHTML = `<h2 data-k="title">Check Spelling</h2>
    <label>Language<select data-k="language"></select></label>
    <label hidden>Check<select data-k="scope"><option value="doc">This Document</option><option value="chain"></option></select></label>
    <p class="spelling-status" data-k="status">Ready to Check</p>
    <input type="text" data-k="word" readonly aria-label="Word not found">
    <label>Change To<input type="text" data-k="to" maxlength="100" spellcheck="false"></label>
    <select size="6" data-k="sugg" aria-label="Suggestions"></select>
    <div class="buttons">
      <button type="button" data-k="start" class="default">Start</button>
      <button type="button" data-k="ignore">Ignore</button>
      <button type="button" data-k="ignore-all">Ignore All</button>
      <button type="button" data-k="change">Change</button>
      <button type="button" data-k="change-all">Change All</button>
      <button type="button" data-k="add">Add</button>
      <button type="button" data-k="done">Done</button>
    </div>`;
  document.body.append(box);
  listLanguages();
  $('language').addEventListener('change', () => {
    language = $('language').value;
    store();
    unknown.clear();
    restart();
    show(null).then(() => say('Ready to Check'));
  });
  $('scope').addEventListener('change', () => {
    whole = $('scope').value === 'chain';
    restart();
    show(null).then(() => say('Ready to Check'));
  });
  $('sugg').addEventListener('change', () => { $('to').value = $('sugg').value; update(); });
  $('sugg').addEventListener('dblclick', () => change());
  $('to').addEventListener('input', update);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && e.target.dataset.k === 'to') { e.preventDefault(); change(); }
  });
  $('start').addEventListener('click', start);
  $('ignore').addEventListener('click', ignore);
  $('ignore-all').addEventListener('click', ignoreAll);
  $('change').addEventListener('click', change);
  $('change-all').addEventListener('click', changeAll);
  $('add').addEventListener('click', add);
  $('done').addEventListener('click', close);
  $('title').addEventListener('pointerdown', (e) => {
    const r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      box.style.left = `${Math.max(0, Math.min(innerWidth - 40, ev.clientX - dx))}px`;
      box.style.top = `${Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy))}px`;
      box.style.right = 'auto';
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
  update();
  $('start').focus();
}

// The languages there is a checker for, English first. The row goes when the
// system doesn't say.
const SHORT = { 'en-GB': 'English (UK)', 'en-US': 'English (US)', 'en-029': 'English (Caribbean)' };
async function listLanguages() {
  const tags = await spell()?.languages?.().catch(() => null);
  if (!box) return;
  const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard', fallback: 'code' });
  const nameOf = (t) => { try { return SHORT[t] || names.of(t); } catch { return t; } };
  const list = [...new Set(tags || [])].filter((t) => !/-x-/.test(t)).map((t) => [t, nameOf(t)]);
  list.sort((a, b) => !/^en/.test(a[0]) - !/^en/.test(b[0]) || a[1].localeCompare(b[1]));
  if (!list.some(([t]) => t === language)) language = list[0]?.[0] || language;
  $('language').replaceChildren(...list.map(([t, name]) => new Option(name, t, false, t === language)));
  $('language').closest('label').hidden = !list.length;
}

export function activate(api) {
  api.css('spelling.css');
  api.commands.add('edit.check-spelling', open, { label: '&Check Spelling…', menu: 'Edit/Spe&lling', at: 'edit.find-replace', accelerator: 'CmdOrCtrl+I' });
  api.commands.add('edit.auto-spell', toggleAuto, { label: '&Auto Spell Check', menu: 'Edit/Spe&lling', checked: () => auto });
  const EXTENSIONS = 'E&xtensions/&Spelling';
  api.menus.add({ path: EXTENSIONS, command: 'edit.check-spelling', label: '&Check Spelling…' });
  api.menus.add({ path: EXTENSIONS, command: 'edit.auto-spell', label: '&Auto Spell Check', checked: () => auto });
  api.render.overlay('spelling', overlay);
  api.onChange((kinds) => { if (box && !kinds.has('overlay') && !kinds.has('view')) update(); });
  api.onDispose(close);
}
