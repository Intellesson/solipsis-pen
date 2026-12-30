// Illustrator's Edit > Find and Replace…: a small window that stays open
// over the canvas while you work. Find goes through the type in the document
// in stacking order (back to front, then round again), selecting the type of
// each match and marking its letters on the canvas. Replace keeps each run's
// style (respell() in runs.js gives new letters the style of the first one
// they replace); Replace All is one undo step.
//
// The match is shown by an overlay of its letters' boxes, not as a Type tool
// selection: that lives in the Type tool's hidden field while it edits.

import { ed, checkpoint, changed, select } from '/js/editor.js';
import { eachObject, findObject } from '/js/doc.js';
import { applyMatrix } from '/js/geometry.js';
import { layoutOf, relayoutNow } from '/js/type.js';
import { respell } from '/js/runs.js';

let box = null;          // the window
let hit = null;          // the match shown: { id, from, to }
const opts = { find: '', rep: '', mcase: false, word: false, locked: false, hidden: false };

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function pattern() {
  if (!opts.find) return null;
  const body = esc(opts.find);
  return new RegExp(opts.word ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, `gu${opts.mcase ? '' : 'i'}`);
}

// The type objects searched, in stacking order.
function candidates() {
  const out = [];
  for (const [o, layer] of eachObject(ed.doc)) {
    if (!o.text?.content) continue;
    if (!opts.hidden && (!o.visible || !layer.visible)) continue;
    if (!opts.locked && (o.locked || layer.locked)) continue;
    out.push(o);
  }
  return out;
}

const matchesIn = (o, re) => [...o.text.content.matchAll(re)].map((m) => ({ id: o.id, from: m.index, to: m.index + m[0].length }));

// The next match after (id, at), going round once.
function nextMatch(after) {
  const re = pattern();
  if (!re) return null;
  const list = candidates();
  let start = after ? list.findIndex((o) => o.id === after.id) : -1;
  if (start < 0) start = 0;
  for (let k = 0; k <= list.length; k++) {
    const o = list[(start + k) % list.length];
    if (!o) break;
    const found = matchesIn(o, re);
    const pick = k === 0 && after?.id === o.id ? found.find((m) => m.from >= after.at) : k === list.length ? found.find((m) => !after || m.from < after.at) : found[0];
    if (pick) return pick;
  }
  return null;
}

function show(m) {
  hit = m;
  if (m) select([m.id]);
  changed('overlay');
  say(m ? '' : opts.find ? 'Not found.' : '');
  update();
}

// Whether the match shown is still there as found.
function current() {
  if (!hit) return null;
  const o = findObject(ed.doc, hit.id)?.obj, re = pattern();
  if (!o?.text || !re) return null;
  return matchesIn(o, re).some((m) => m.from === hit.from && m.to === hit.to) ? o : null;
}

function find() {
  show(nextMatch(hit ? { id: hit.id, at: hit.from + 1 } : null));
}

function replaceIn(o, matches) {
  let content = o.text.content;
  for (const m of [...matches].sort((a, b) => b.from - a.from)) {
    content = content.slice(0, m.from) + opts.rep + content.slice(m.to);
    respell(o, content, m.from + opts.rep.length);
  }
  relayoutNow(o, true);
}

function replace(andFind) {
  const o = current();
  if (!o) { find(); return; }
  checkpoint();
  const at = hit.from + opts.rep.length;
  replaceIn(o, [hit]);
  changed();
  if (andFind) show(nextMatch({ id: o.id, at }));
  else show({ id: o.id, from: hit.from, to: at });
}

function replaceAll() {
  const re = pattern();
  if (!re) return;
  const work = candidates().map((o) => [o, matchesIn(o, re)]).filter(([, m]) => m.length);
  if (!work.length) { show(null); return; }
  checkpoint();
  let n = 0;
  for (const [o, m] of work) { replaceIn(o, m); n += m.length; }
  hit = null;
  select(work.map(([o]) => o.id));
  changed();
  say(`${n} replaced.`);
  update();
}

// The match's letters, for the canvas.
function overlay() {
  if (!box || !hit) return '';
  const o = findObject(ed.doc, hit.id)?.obj, l = o?.text && layoutOf(o);
  if (!l?.cells) return '';
  const map = applyMatrix(o.text.m);
  let d = '';
  for (let i = hit.from; i < hit.to; i++) {
    const cell = l.cells.get(i);
    if (cell) d += `M${cell.pts.map(([x, y]) => map(x, y).join(' ')).join('L')}Z`;
  }
  return d ? { doc: `<path class="ov-textsel" d="${d}"/>` } : '';
}

// ---------- the window ----------

const $ = (k) => box.querySelector(`[data-k="${k}"]`);
function say(text) { if (box) $('note').textContent = text; }
function update() {
  if (!box) return;
  $('find-btn').textContent = hit ? 'Find Next' : 'Find';
  const can = !!current();
  $('replace').disabled = !can;
  $('replace-find').disabled = !can;
  $('replace-all').disabled = !opts.find;
}

function close() {
  box?.remove();
  box = null;
  hit = null;
  changed('overlay');
}

function open() {
  if (box) { $('find').focus(); $('find').select(); return; }
  box = document.createElement('div');
  box.className = 'find-replace';
  box.innerHTML = `<h2 data-k="title">Find and Replace</h2>
    <label>Find<input type="text" data-k="find" maxlength="500"></label>
    <label>Replace With<input type="text" data-k="rep" maxlength="500"></label>
    <div class="find-replace-checks">
      <label><input type="checkbox" data-k="mcase">Match Case</label>
      <label><input type="checkbox" data-k="word">Find Whole Word</label>
      <label><input type="checkbox" data-k="locked">Check Locked Objects</label>
      <label><input type="checkbox" data-k="hidden">Check Hidden Objects</label>
    </div>
    <p class="note" data-k="note"></p>
    <div class="buttons">
      <button type="button" data-k="find-btn" class="default">Find</button>
      <button type="button" data-k="replace">Replace</button>
      <button type="button" data-k="replace-find">Replace &amp; Find</button>
      <button type="button" data-k="replace-all">Replace All</button>
      <button type="button" data-k="done">Done</button>
    </div>`;
  document.body.append(box);
  $('find').value = opts.find;
  $('rep').value = opts.rep;
  for (const k of ['mcase', 'word', 'locked', 'hidden']) $(k).checked = opts[k];
  box.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!(k in opts)) return;
    opts[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (k !== 'rep') { hit = null; changed('overlay'); say(''); }
    update();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); find(); }
  });
  $('find-btn').addEventListener('click', find);
  $('replace').addEventListener('click', () => replace(false));
  $('replace-find').addEventListener('click', () => replace(true));
  $('replace-all').addEventListener('click', replaceAll);
  $('done').addEventListener('click', close);
  // Dragged by its title.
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
  $('find').focus();
}

export function activate(api) {
  api.css('find-replace.css');
  api.commands.add('edit.find-replace', open, { label: 'F&ind and Replace…', menu: '&Edit', after: 'edit.deselect', separator: true });
  api.render.overlay('find-match', overlay);
  // Undo or edits elsewhere may take the match away.
  api.onChange((kinds) => { if (box && !kinds.has('overlay') && !kinds.has('view')) update(); });
  api.onDispose(close);
}
