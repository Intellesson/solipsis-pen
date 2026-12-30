// Extensions > Outline Spellcheck…: checks the spelling of type that has been
// turned into outlines. A small window that stays open over the canvas lists
// every word the system's spell checker doesn't know, with a picture of it as it
// is drawn and what it was read as; clicking one goes to it, and all of them are
// underlined on the canvas (never exported). Nothing is changed: outlines have
// no letters to put right. How the shapes are read is in reader.js; it works
// offline.
//
// The words added or ignored are Check Spelling's (the spelling extension).
// Unclear words, whose letters couldn't be told one by one or were read two
// ways, are kept apart. Check: Whole Chain goes through every document of the
// chain in front (spellHooks.scope, which the document-chain extension fills in).

import { ed, changed, select } from '/js/editor.js';
import { findObject } from '/js/doc.js';
import { numbering, boardTitle } from '/js/boards.js';
import { toScreen } from '/js/view.js';
import { documentList } from '/js/tabs.js';
import { ID } from '/js/brand.js';
import { Cancelled } from '/js/loading.js';
import { working } from '/js/working.js';
import { userWords } from '/ext/spelling/index.js';
import { checkOutlines, drawLetters } from './reader.js';

const NAME = 'Outline Spellcheck';
const STORE = `${ID}.outline-spellcheck`;

export const spellHooks = { scope: null };
const scope = () => spellHooks.scope?.() || null;

const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } })();
let language = typeof saved.language === 'string' && /^[\w-]{2,20}$/.test(saved.language) ? saved.language : 'en-GB';
let unclear = !!saved.unclear;
const store = () => { try { localStorage.setItem(STORE, JSON.stringify({ language, unclear })); } catch { /* full */ } };

let box = null, busy = false, whole = false, checked = null;
let items = [];              // { word, clear, page, name, home, marks, x, y, w, h, picture }
let picked = null, gone = new Set();

// Which document an item is in: its place in the chain, or its tab.
const homeNow = () => (checked?.chain ? scope()?.at() ?? -1 : documentList().find((d) => d.active)?.id);

// ---------- checking ----------

const bcp = (t) => t.split('-')[0].toLowerCase();
// The text reader for a language: its own, else one for the same language.
async function readerFor(tag) {
  const have = await window.bridge?.readText?.languages() || [];
  return have.find((t) => t.toLowerCase() === tag.toLowerCase()) || have.find((t) => bcp(t) === bcp(tag)) || null;
}

const markOf = (o) => `${o.nodes.length}:${[o.nodes[0], o.nodes.at(-1)].map((n) => `${n.x.toFixed(2)},${n.y.toFixed(2)}`).join()}`;

function itemsOf(found, home, name) {
  const labels = new Map(numbering(ed.doc).map((e) => [e.page.id, e.label]));
  const at = (b) => (b ? (labels.has(b.id) ? `Page ${labels.get(b.id)}` : boardTitle(ed.doc, b)) : 'Off the Pages');
  return found.map((f) => ({
    word: f.word, clear: f.clear, page: at(f.board), name, home, x: f.x, y: f.y, w: f.w, h: f.h, letters: f.letters,
    marks: new Map([...new Set(f.letters.flatMap((l) => l.pieces.map((p) => p.id)))].map((id) => [id, markOf(findObject(ed.doc, id).obj)])),
  }));
}

// Checks the document in front, or the whole chain. Resolves what was found.
async function check(chain) {
  const reader = await readerFor(language);
  if (!reader) throw new Error(window.bridge?.readText ? 'There is no text reader for this language on this computer.' : 'Restart the app first: it can\'t read outlines until then.');
  const s = chain ? scope() : null, out = [];
  const options = { language, reader, known: (w) => userWords.has(w) };
  let read = 0, unread = 0;
  const failed = [];
  const one = (name) => working('Checking', name, () => checkOutlines(ed.doc, options), { text: 'Finding the lettering', cancel: true });
  const take = (r, home, name) => { read += r.read; unread += r.unread; out.push(...itemsOf(r.found, home, name)); };
  if (!s) take(await one('Outlines'), documentList().find((d) => d.active)?.id, '');
  else {
    const first = s.at();
    try {
      for (let i = 0; i < s.count; i++) {
        say(`Checking ${s.name(i)}…`);
        try { await s.bring(i); } catch (err) {
          if (err instanceof Cancelled) throw err;
          failed.push(s.name(i));
          continue;
        }
        take(await one(s.name(i)), i, s.name(i));
      }
    } finally { if (scope()?.at() !== first) await s.bring(first); }
  }
  return { items: out, read, unread, failed, chain: !!s };
}

async function start() {
  if (busy) return;
  busy = true;
  say('Checking…');
  update();
  try {
    const r = await check(whole);
    checked = r;
    items = r.items;
    gone = new Set();
    picked = null;
    list();
    pick(shown()[0] || null, false);
  } catch (err) {
    if (err instanceof Cancelled) say('Stopped.');
    else { console.error(err); say(err.message); }
  } finally {
    busy = false;
    update();
    changed('overlay');
  }
}

// ---------- what was found ----------

// Whether an item's shapes are still as they were read. A document opened again
// may have given all its objects new ids; then nothing can be said.
function look() {
  gone = new Set();
  const home = homeNow(), mine = items.filter((i) => i.home === home);
  const objs = new Map(mine.flatMap((i) => [...i.marks.keys()]).map((id) => [id, findObject(ed.doc, id)?.obj]));
  if (![...objs.values()].some(Boolean) && checked?.chain) return;
  for (const i of mine) for (const [id, mark] of i.marks) { const o = objs.get(id); if (!o || !o.nodes.length || markOf(o) !== mark) { gone.add(i); break; } }
}
const live = (i) => !i.passed && !gone.has(i) && !userWords.has(i.word);
const shown = () => items.filter((i) => live(i) && (i.clear || unclear));

function summary() {
  if (!checked) return 'Ready to Check';
  const n = items.filter((i) => live(i) && i.clear).length;
  if (!checked.read && !items.length) return checked.unread ? 'No words could be read.' : 'No outlined type found.';
  return [`${checked.read} words read.`, n ? `${n} not found.` : 'None misspelled.', checked.unread && `${checked.unread} unreadable.`, checked.failed.length && `Not checked: ${checked.failed.join(', ')}.`].filter(Boolean).join(' ');
}

function picture(i) {
  const c = document.createElement('canvas'), k = Math.min(44 / i.h, 220 / i.w), pad = 6;
  c.width = Math.ceil(i.w * k + pad * 2);
  c.height = Math.ceil(i.h * k + pad * 2);
  c.style.width = `${c.width / 2}px`;
  const g = c.getContext('2d');
  g.setTransform(k, 0, 0, k, pad - i.x * k, pad - i.y * k);
  g.fillStyle = '#111';
  drawLetters(g, i.letters);
  return c;
}

function list() {
  if (!box) return;
  const at = $('list').scrollTop;
  $('list').replaceChildren(...shown().map((i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `osc-row${i === picked ? ' picked' : ''}`;
    row.append(i.picture ||= picture(i), Object.assign(document.createElement('b'), { textContent: i.clear ? i.word : `${i.word} ?` }), Object.assign(document.createElement('span'), { textContent: [i.name, i.page].filter(Boolean).join(', ') }));
    row.addEventListener('click', () => pick(i, true));
    return row;
  }));
  $('list').scrollTop = at;
  $('list').hidden = !shown().length;
}

async function pick(i, go) {
  picked = i;
  if ($('sugg')) $('sugg').textContent = '';
  if (i && go) {
    if (i.home !== homeNow()) {
      if (!checked?.chain || !scope() || busy) return;
      busy = true;
      update();
      try { await scope().bring(i.home); } catch (err) { if (!(err instanceof Cancelled)) say(err.message); return; } finally { busy = false; update(); }
    }
    look();
    // Selected, its outlines would hide it.
    select([]);
    reveal(i);
  }
  list();
  update();
  box?.querySelector('.osc-row.picked')?.scrollIntoView({ block: 'nearest' });
  changed('overlay');
  if (!i) return;
  const sugg = await window.bridge?.spell?.suggest(i.word, language) || [];
  if (picked === i && box) $('sugg').textContent = sugg.slice(0, 5).join(', ');
}

// Brings the word to the middle, big enough to read.
function reveal(i) {
  const r = document.getElementById('canvas')?.getBoundingClientRect();
  if (!r) return;
  const a = toScreen(i.x, i.y), b = toScreen(i.x + i.w, i.y + i.h), size = Math.hypot(b.x - a.x, b.y - a.y);
  if (size < 90 || size > r.width * 0.7) ed.view.zoom = Math.min(64, Math.max(0.02, (ed.view.zoom * 200) / Math.max(size, 0.01)));
  const c = toScreen(i.x + i.w / 2, i.y + i.h / 2);
  ed.view.x += r.width * 0.4 - c.x;
  ed.view.y += r.height / 2 - c.y;
  changed('view');
}

// Takes the picked word off the list and goes on to the one after it.
function done(fn) {
  if (!picked || busy) return;
  const was = shown(), at = was.indexOf(picked);
  fn(picked);
  const after = shown();
  pick(was.slice(at + 1).find((i) => after.includes(i)) || after[0] || null, true);
  say(summary());
}

// ---------- the canvas ----------

const corners = (i, pad = 0) => [[i.x - pad, i.y - pad], [i.x + i.w + pad, i.y - pad], [i.x + i.w + pad, i.y + i.h + pad], [i.x - pad, i.y + i.h + pad]];

function overlay() {
  if (!box || !items.length) return '';
  const home = homeNow();
  let doc = '', d = '';
  for (const i of shown()) {
    if (i.home !== home) continue;
    if (i === picked) doc = `<path class="osc-picked" vector-effect="non-scaling-stroke" d="M${corners(i, i.h * 0.12).map((p) => p.join(' ')).join('L')}Z"/>`;
    const c = corners(i, i.h * 0.08), a = toScreen(...c[3]), b = toScreen(...c[2]);
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), n = Math.min(400, Math.max(2, Math.round(len / 2.5)));
    if (len < 2) continue;
    const nx = (-dy / len) * 1.4, ny = (dx / len) * 1.4;
    for (let k = 0; k <= n; k++) d += `${k ? 'L' : 'M'}${(a.x + (dx * k) / n + (k % 2 ? 0 : nx * 2)).toFixed(1)} ${(a.y + (dy * k) / n + (k % 2 ? 0 : ny * 2)).toFixed(1)}`;
  }
  return doc || d ? { doc, screen: d ? `<path class="osc-squiggle" d="${d}"/>` : '' } : '';
}

// ---------- the window ----------

const $ = (k) => box?.querySelector(`[data-k="${k}"]`);
function say(text) { if (box) $('status').textContent = text; }

function update() {
  if (!box) return;
  if (!busy && checked) say(summary());
  const s = scope(), dim = items.filter((i) => live(i) && !i.clear).length;
  $('scope').closest('label').hidden = !s;
  if (s) $('scope').options[1].textContent = s.label;
  else if (!busy) whole = false;
  $('scope').value = whole ? 'chain' : 'doc';
  for (const k of ['scope', 'language', 'start']) $(k).disabled = busy;
  for (const k of ['ignore', 'ignore-all', 'add']) $(k).disabled = busy || !picked;
  $('unclear').checked = unclear;
  $('unclear').closest('label').hidden = !dim;
  $('dim').textContent = `Show Unclear (${dim})`;
  $('sugg').hidden = !picked;
}

function forget() { items = []; checked = null; picked = null; gone = new Set(); }

function close() {
  box?.remove();
  box = null;
  forget();
  changed('overlay');
}

function open() {
  if (box) { $('start').focus(); return; }
  box = document.createElement('div');
  box.className = 'outline-spellcheck';
  box.innerHTML = `<h2 data-k="title">${NAME}</h2>
    <label>Language<select data-k="language"></select></label>
    <label hidden>Check<select data-k="scope"><option value="doc">This Document</option><option value="chain"></option></select></label>
    <p class="osc-status" data-k="status" aria-live="polite">Ready to Check</p>
    <div class="osc-list" data-k="list" hidden></div>
    <label class="osc-check" hidden><input type="checkbox" data-k="unclear"><span data-k="dim"></span></label>
    <p class="osc-sugg" data-k="sugg" hidden></p>
    <div class="buttons">
      <button type="button" data-k="start" class="default">Check</button>
      <button type="button" data-k="ignore">Ignore</button>
      <button type="button" data-k="ignore-all">Ignore All</button>
      <button type="button" data-k="add">Add</button>
      <button type="button" data-k="done">Done</button>
    </div>`;
  document.body.append(box);
  languages();
  const again = () => { forget(); list(); say('Ready to Check'); update(); changed('overlay'); };
  $('language').addEventListener('change', () => { language = $('language').value; store(); again(); });
  $('scope').addEventListener('change', () => { whole = $('scope').value === 'chain'; again(); });
  $('unclear').addEventListener('change', () => { unclear = $('unclear').checked; store(); if (picked && !shown().includes(picked)) picked = null; list(); update(); changed('overlay'); });
  $('start').addEventListener('click', start);
  $('ignore').addEventListener('click', () => done((i) => { i.passed = true; }));
  $('ignore-all').addEventListener('click', () => done((i) => userWords.ignore(i.word)));
  $('add').addEventListener('click', () => done((i) => userWords.add(i.word, language)));
  $('done').addEventListener('click', close);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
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

// The languages that can be both read and checked, English first.
const SHORT = { 'en-GB': 'English (UK)', 'en-US': 'English (US)' }, OTHER = { 'en-029': 'English (Caribbean)' };
async function languages() {
  const [spell, read] = await Promise.all([window.bridge?.spell?.languages?.(), window.bridge?.readText?.languages()].map((p) => Promise.resolve(p).catch(() => null)));
  if (!box) return;
  const can = new Set((read || []).map(bcp));
  const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard', fallback: 'code' });
  const nameOf = (t) => { try { return SHORT[t] || OTHER[t] || names.of(t); } catch { return t; } };
  const tags = [...new Set(spell || [])].filter((t) => !/-x-/.test(t) && can.has(bcp(t))).map((t) => [t, nameOf(t)]);
  tags.sort((a, b) => !SHORT[a[0]] - !SHORT[b[0]] || !/^en/.test(a[0]) - !/^en/.test(b[0]) || a[1].localeCompare(b[1]));
  if (tags.length && !tags.some(([t]) => t === language)) language = tags[0][0];
  $('language').replaceChildren(...tags.map(([t, name]) => new Option(name, t, false, t === language)));
  $('language').closest('label').hidden = !tags.length;
}

export function activate(api) {
  api.css('outline-spellcheck.css');
  api.commands.add('edit.outline-spellcheck', open, { label: 'Outline Spellchec&k…', menu: 'E&xtensions' });
  api.menus.add({ path: 'Edit/Spe&lling', command: 'edit.outline-spellcheck', label: '&Outline Spellcheck…' });
  api.render.overlay('outline-spellcheck', overlay);
  api.onChange((kinds) => {
    if (!box || busy || !(kinds.has('doc') || kinds.size === 0)) return;
    look();
    if (picked && gone.has(picked)) picked = null;
    list();
    update();
  });
  api.onDispose(close);
  api.agent.tool({
    name: 'outline_spellcheck',
    description: 'Checks the spelling of type that has been turned into outlines, in the document in front: the shapes are read by the system\'s text reader, offline, and the words it reads checked. Lists each word the spell checker doesn\'t know with its page and objects. Words marked unclear may be misread. language is "en-GB" (the default) or "en-US". Changes nothing.',
    input_schema: { type: 'object', properties: { language: { type: 'string' } } },
    kind: 'read',
    label: () => 'Check the spelling of outlined type',
    async run({ language: tag = 'en-GB' } = {}) {
      const reader = await readerFor(String(tag));
      if (!reader) throw new Error('There is no text reader for this language on this computer.');
      const r = await checkOutlines(ed.doc, { language: String(tag), reader, known: (w) => userWords.has(w) });
      const lines = itemsOf(r.found, null, '').map((i) => `${i.word}${i.clear ? '' : ' (unclear)'}: ${i.page}, ${[...i.marks.keys()].slice(0, 20).map((id) => api.agent.names.short(id, 'o')).join(' ')}`);
      return `${r.read} words read, ${lines.length} not known${r.unread ? `, ${r.unread} stretches unreadable` : ''}.${lines.length ? `\n${lines.join('\n')}` : ''}`;
    },
  });
}
