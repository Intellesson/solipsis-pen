// Illustrator's Actions panel (Window > Actions, Alt+F9).
//
// Action sets hold actions; an action is a list of steps. A step is a menu
// command ({ kind: 'command', id, label, on, pause, answers }) or a stop
// ({ kind: 'stop', message, on }). answers are what the command's dialogs
// (ask() in dialog.js) were given while recording, in order; played back they
// go in without the dialog showing, unless the step's dialog toggle (pause) is
// on, when the dialog shows with them filled in.
//
// Recording hears commands through onRun() in commands.js and dialogs through
// onAsk() in dialog.js; playing hands the answers to replay() before running
// the command. Only commands are recorded: drags with tools are not (Illustrator
// records those as transforms too).
//
// Actions are the user's, not the document's: localStorage `<id>.actions`.
// Each played action is one undo step (historyMark/squashHistory).

import { flash, historyMark, squashHistory } from '/js/editor.js';
import { run, onRun, isTyping } from '/js/commands.js';
import { ask, onAsk, replay, choose, confirm, notify } from '/js/dialog.js';
import { commands as commandRegistry } from '/js/registry.js';
import { menuTree } from '/js/menus.js';
import { documentList, switchTo } from '/js/tabs.js';
import { busy } from '/js/loading.js';
import { paused, stepGate, wake } from '/js/halt.js';
import { ID } from '/js/brand.js';
import { esc, part, icon16 } from '/js/fields.js';

const ICON = '<path d="M5 4.5h14v15H5z"/><path d="M8 8.5h3M8 12h3M8 15.5h3"/><path d="M13.5 8v8l5-4z"/>';
const KEY = `${ID}.actions`;
const COMMAND = /^[\w.:-]{1,120}$/;
const FKEY = /^(Ctrl\+)?(Shift\+)?F([2-9]|1[0-2])$/;
// Commands that are not recorded: the panel's own, panel toggles, undo.
const SKIP = /^(actions\.|window\.|edit\.(undo|redo)$)/;
const newId = () => Math.random().toString(36).slice(2, 10);
const clean = (s, n = 80) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n).trim();

// ---------- the data ----------

// A dialog's answers: plain values only.
function cleanAnswers(v) {
  if (!Array.isArray(v)) return undefined;
  const out = v.slice(0, 20).filter((a) => a && typeof a === 'object' && !Array.isArray(a)).map((a) => {
    const o = {};
    for (const [k, x] of Object.entries(a).slice(0, 60)) {
      if (!/^[\w-]{1,40}$/.test(k)) continue;
      if (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) o[k] = x;
      else if (typeof x === 'string') o[k] = x.slice(0, 500);
    }
    return o;
  });
  return out.length ? out : undefined;
}
function cleanStep(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.kind === 'stop') return { kind: 'stop', id: newId(), message: clean(s.message, 500), on: s.on !== false };
  if (typeof s.cmd !== 'string' || !COMMAND.test(s.cmd)) return null;
  const answers = cleanAnswers(s.answers);
  return { kind: 'command', id: newId(), cmd: s.cmd, label: clean(s.label, 200) || s.cmd, on: s.on !== false, pause: !!s.pause, ...(answers && { answers }) };
}
function cleanAction(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    id: newId(), name: clean(a.name) || 'Action', open: !!a.open, key: FKEY.test(a.key) ? a.key : '',
    steps: (Array.isArray(a.steps) ? a.steps : []).slice(0, 1000).map(cleanStep).filter(Boolean),
  };
}
function cleanSet(s) {
  if (!s || typeof s !== 'object') return null;
  return { id: newId(), name: clean(s.name) || 'Set', open: s.open !== false, actions: (Array.isArray(s.actions) ? s.actions : []).slice(0, 500).map(cleanAction).filter(Boolean) };
}

let data = { sets: [] };
try { data.sets = (JSON.parse(localStorage.getItem(KEY) || '{}').sets || []).slice(0, 200).map(cleanSet).filter(Boolean); } catch { /* none */ }
if (!data.sets.length) data.sets = [{ id: newId(), name: 'Default Actions', open: true, actions: [] }];
// Keys a taken function key may not take twice: one action per key.
{
  const seen = new Set();
  for (const s of data.sets) for (const a of s.actions) { if (seen.has(a.key)) a.key = ''; else if (a.key) seen.add(a.key); }
}

const strip = ({ id, open, ...rest }) => rest;
const plain = (s) => ({ name: s.name, open: s.open, actions: s.actions.map((a) => ({ ...strip(a), open: a.open, steps: a.steps.map(strip) })) });
function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ sets: data.sets.map(plain) })); } catch { /* kept for the session */ }
  render();
}

let sel = { set: data.sets[0].id, act: null, step: null };
const setOf = (id = sel.set) => data.sets.find((s) => s.id === id) || null;
const actOf = (id = sel.act) => { for (const s of data.sets) { const a = s.actions.find((x) => x.id === id); if (a) return a; } return null; };
const setHolding = (act) => data.sets.find((s) => s.actions.includes(act)) || null;
const stepAt = (act, id = sel.step) => (act ? act.steps.findIndex((x) => x.id === id) : -1);
const allActions = () => data.sets.flatMap((s) => s.actions);

// ---------- commands' names ----------

// Every command by id: { label: its place in the menus ('Object > Transform >
// Move…'), else its registered label, key: its shortcut }.
function commandNames() {
  const out = new Map();
  const name = (l) => String(l || '').replace(/&&/g, '\u0001').replace(/&/g, '').replace(/\u0001/g, '&');
  const walk = (items, path) => {
    for (const it of items || []) {
      if (!it || it.type === 'separator' || it.special) continue;
      const l = name(it.label);
      if (it.submenu) walk(it.submenu, [...path, l]);
      else if (it.id && !out.has(it.id) && commandRegistry.has(it.id)) out.set(it.id, { label: [...path, l].join(' > '), key: it.accelerator || '' });
    }
  };
  try { walk(menuTree(), []); } catch (err) { console.error('Actions: the menus could not be read:', err); }
  for (const [id, c] of commandRegistry.entries()) if (!out.has(id) && c?.label) out.set(id, { label: name(c.label), key: '' });
  return out;
}
const labelOf = (id) => commandNames().get(id)?.label || id;

// A shortcut written the one way: Ctrl, Alt, Shift, then the key.
function normal(acc) {
  const parts = String(acc).split('+').map((p) => (/^(CmdOrCtrl|CommandOrControl|Command|Cmd|Control|Ctrl)$/i.test(p) ? 'Ctrl' : p));
  const key = parts.pop();
  return [...['Ctrl', 'Alt', 'Shift'].filter((m) => parts.some((p) => p.toLowerCase() === m.toLowerCase())), key].join('+');
}
// Who has a shortcut already: a menu item's name, or an action's.
function takenBy(key, except) {
  if (!key) return null;
  for (const [, c] of commandNames()) if (c.key && normal(c.key) === key) return c.label;
  return allActions().find((a) => a !== except && a.key === key)?.name || null;
}

// ---------- recording ----------

let rec = null;        // the action being recorded into, by id
let current = null;    // the step whose dialog answers are coming in
let playing = false, stopAsked = false;

function insertStep(act, step) {
  const at = sel.act === act.id ? stepAt(act) : -1;
  act.steps.splice(at < 0 ? act.steps.length : at + 1, 0, step);
  act.open = true;
  sel = { set: setHolding(act)?.id, act: act.id, step: step.id };
}

function heardRun(id, out) {
  if (!rec || playing || SKIP.test(id)) return;
  const act = actOf(rec);
  if (!act) { rec = null; render(); return; }
  const step = { kind: 'command', id: newId(), cmd: id, label: labelOf(id), on: true, pause: false };
  insertStep(act, step);
  current = step;
  if (out && typeof out.then === 'function') out.then(() => { if (current === step) current = null; }, () => {});
  save();
}

function heardAsk(title, values) {
  if (!rec || playing || !current) return;
  const act = actOf(rec), step = current;
  if (!values) {
    // A command whose dialog was cancelled did nothing: it isn't kept.
    if (!step.answers && act) act.steps.splice(act.steps.indexOf(step), 1);
    current = null;
  } else step.answers = cleanAnswers([...(step.answers || []), values]);
  save();
}

function record() {
  if (playing) return;
  const act = actOf();
  if (!act) { newAction(); return; }
  rec = act.id;
  current = null;
  render();
}
function stop() {
  if (rec) { rec = null; current = null; }
  if (playing) { stopAsked = true; wake(); }
  render();
}

// ---------- playing ----------

const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Until no dialog is up and nothing is loading.
async function idle() {
  await frame();
  while (document.querySelector('dialog[open]') || busy()) await wait(80);
  await frame();
}

// Plays act's steps from index from in the document in front, as one undo step.
async function playSteps(act, from = 0) {
  const mark = historyMark(), held = stepGate(), front = () => documentList().find((d) => d.active)?.id;
  let doc = front();
  try {
    for (const step of act.steps.slice(from)) {
      if (stopAsked) break;
      if (!step.on) continue;
      await idle();
      const waited = paused();
      await held(() => stopAsked).catch(() => { stopAsked = true; });
      if (stopAsked) break;
      if (waited) {
        // Paused: another document may have been brought to the front meanwhile.
        await idle();
        if (stopAsked || !(await switchTo({ id: doc }))) { stopAsked = true; break; }
      }
      if (step.kind === 'stop') {
        if (await choose(step.message || 'Stop', { buttons: ['Stop', 'Continue'], defaultId: 1, cancelId: 0 }) !== 1) { stopAsked = true; break; }
        continue;
      }
      if (!commandRegistry.has(step.cmd)) { flash(`${step.label} isn't available here: skipped.`); continue; }
      replay((step.answers || []).map((values) => ({ values, show: step.pause })));
      try {
        await run(step.cmd);
      } catch (err) {
        console.error(`Actions: ${step.cmd} failed:`, err);
        notify(`${step.label} failed.`, String(err?.message || err));
        stopAsked = true;
        break;
      } finally {
        await idle();
        doc = front();
        replay(null);
      }
    }
  } finally {
    squashHistory(mark);
  }
}

async function play(act = actOf(), from = null) {
  if (!act || playing || rec) return;
  if (from === null) from = sel.act === act.id ? Math.max(0, stepAt(act)) : 0;
  playing = true; stopAsked = false; render();
  try { await playSteps(act, from); } finally { playing = false; stopAsked = false; render(); }
}

// Plays the selected action on every open document, each one undo step.
async function batch() {
  const act = actOf();
  if (!act || playing || rec) { flash('Pick an action to play first.'); return; }
  const docs = documentList();
  if (!(await confirm(`Play “${act.name}” on each of the ${docs.length} open document${docs.length === 1 ? '' : 's'}?`, { ok: 'Play' }))) return;
  const back = docs.find((d) => d.active)?.id;
  playing = true; stopAsked = false; render();
  try {
    for (const d of docs) {
      if (stopAsked) break;
      await idle();
      if (!(await switchTo({ id: d.id }))) continue;
      await idle();
      await playSteps(act, 0);
    }
  } finally {
    playing = false; stopAsked = false;
    await idle();
    if (back !== undefined) await switchTo({ id: back });
    render();
  }
}

// ---------- editing ----------

const KEYS = [['', 'None'], ...Array.from({ length: 11 }, (_, i) => [`F${i + 2}`, `F${i + 2}`])];
const keyFields = (act) => {
  const m = /^(Ctrl\+)?(Shift\+)?(F\d+)$/.exec(act?.key || '') || [];
  return [
    { key: 'fkey', label: 'Function Key', options: KEYS, value: m[3] || '' },
    { key: 'shift', label: 'Shift', check: true, value: !!m[2] },
    { key: 'ctrl', label: 'Ctrl', check: true, value: !!m[1] },
  ];
};
// The key the answers ask for, unless it is taken (then none, and says so).
function keyFrom(v, act) {
  if (!v.fkey) return '';
  const key = `${v.ctrl ? 'Ctrl+' : ''}${v.shift ? 'Shift+' : ''}${v.fkey}`;
  const who = takenBy(key, act);
  if (who) { flash(`${key} is taken by ${who}.`); return ''; }
  return key;
}

async function newAction() {
  if (playing) return;
  const n = allActions().length + 1;
  const v = await ask('New Action', [
    { key: 'name', label: 'Name', text: true, value: `Action ${n}` },
    { key: 'set', label: 'Set', options: data.sets.map((s) => [s.id, s.name]), value: setOf()?.id || data.sets[0].id },
    ...keyFields(null),
  ], ['Record']);
  if (!v) return;
  const set = setOf(v.set) || data.sets[0];
  const act = { id: newId(), name: clean(v.name) || `Action ${n}`, open: true, key: '', steps: [] };
  act.key = keyFrom(v, act);
  set.actions.push(act);
  set.open = true;
  sel = { set: set.id, act: act.id, step: null };
  rec = act.id;
  current = null;
  save();
}

async function newSet() {
  const v = await ask('New Set', [{ key: 'name', label: 'Name', text: true, value: `Set ${data.sets.length + 1}` }]);
  if (!v) return;
  const set = { id: newId(), name: clean(v.name) || `Set ${data.sets.length + 1}`, open: true, actions: [] };
  data.sets.push(set);
  sel = { set: set.id, act: null, step: null };
  save();
}

async function options() {
  const act = actOf(), set = setOf();
  if (act && !sel.step) {
    const v = await ask('Action Options', [{ key: 'name', label: 'Name', text: true, value: act.name }, ...keyFields(act)]);
    if (!v) return;
    act.name = clean(v.name) || act.name;
    act.key = keyFrom(v, act);
    save();
  } else if (act) {
    const step = act.steps[stepAt(act)];
    const msg = step?.kind === 'stop' ? await editStop(step) : null;
    if (msg !== null) { step.message = msg; save(); }
  } else if (set) {
    const v = await ask('Set Options', [{ key: 'name', label: 'Name', text: true, value: set.name }]);
    if (v) { set.name = clean(v.name) || set.name; save(); }
  }
}

async function editStop(step) {
  const v = await ask('Record Stop', [{ key: 'message', label: 'Message', text: true, value: step?.message || '' }]);
  if (!v) return null;
  return clean(v.message, 500);
}

async function insertStop() {
  const act = actOf();
  if (!act) { flash('Pick an action to insert a stop into.'); return; }
  const message = await editStop(null);
  if (message === null) return;
  insertStep(act, { kind: 'stop', id: newId(), message, on: true });
  save();
}

async function insertMenuItem() {
  const act = actOf();
  if (!act) { flash('Pick an action to insert a menu item into.'); return; }
  const list = [...commandNames()].filter(([id]) => !SKIP.test(id)).sort((a, b) => a[1].label.localeCompare(b[1].label));
  const v = await ask('Insert Menu Item', [{ key: 'cmd', label: 'Menu Item', options: list.map(([id, c]) => [id, c.label]), value: list[0]?.[0] }]);
  if (!v || !commandRegistry.has(v.cmd)) return;
  insertStep(act, { kind: 'command', id: newId(), cmd: v.cmd, label: labelOf(v.cmd), on: true, pause: false });
  save();
}

async function remove() {
  const set = setOf(), act = actOf(), at = stepAt(act);
  if (act && at >= 0) {
    act.steps.splice(at, 1);
    sel.step = act.steps[Math.min(at, act.steps.length - 1)]?.id || null;
  } else if (act) {
    if (act.steps.length && !(await confirm(`Delete the action “${act.name}”?`, { ok: 'Delete' }))) return;
    const s = setHolding(act);
    s.actions.splice(s.actions.indexOf(act), 1);
    if (rec === act.id) rec = null;
    sel = { set: s.id, act: null, step: null };
  } else if (set) {
    if (set.actions.length && !(await confirm(`Delete the set “${set.name}” and its ${set.actions.length} action${set.actions.length === 1 ? '' : 's'}?`, { ok: 'Delete' }))) return;
    data.sets.splice(data.sets.indexOf(set), 1);
    if (rec && !actOf(rec)) rec = null;
    if (!data.sets.length) data.sets.push({ id: newId(), name: 'Default Actions', open: true, actions: [] });
    sel = { set: data.sets[0].id, act: null, step: null };
  } else return;
  save();
}

const copyOf = (x) => structuredClone(x);
function freshIds(x) {
  x.id = newId();
  for (const a of x.actions || []) freshIds(a);
  for (const s of x.steps || []) s.id = newId();
  return x;
}
function duplicate() {
  const set = setOf(), act = actOf(), at = stepAt(act);
  if (act && at >= 0) {
    const s = freshIds(copyOf(act.steps[at]));
    act.steps.splice(at + 1, 0, s);
    sel.step = s.id;
  } else if (act) {
    const a = freshIds(copyOf(act));
    a.name = `${act.name} copy`;
    a.key = '';
    const s = setHolding(act);
    s.actions.splice(s.actions.indexOf(act) + 1, 0, a);
    sel = { set: s.id, act: a.id, step: null };
  } else if (set) {
    const s = freshIds(copyOf(set));
    s.name = `${set.name} copy`;
    for (const a of s.actions) a.key = '';
    data.sets.splice(data.sets.indexOf(set) + 1, 0, s);
    sel = { set: s.id, act: null, step: null };
  } else return;
  save();
}

// ---------- files ----------

async function saveSet() {
  const set = setOf();
  if (!set) { flash('Pick a set to save.'); return; }
  const text = JSON.stringify({ format: `${ID}-actions`, version: 1, sets: [plain(set)] }, null, 1);
  try {
    const dir = await window.bridge.exportToFolder([{ name: `${set.name.replace(/[^\w ()-]+/g, '_') || 'Actions'}.json`, data: text }]);
    if (dir) flash(`Saved ${set.name}.`);
  } catch (err) { notify('The actions could not be saved.', err.message); }
}

async function loadSets() {
  let file;
  try { file = await window.bridge.openFile('actions'); } catch (err) { notify(err.message); return; }
  if (!file) return;
  let sets = [];
  try {
    const raw = JSON.parse(new TextDecoder().decode(file.bytes));
    sets = (Array.isArray(raw?.sets) ? raw.sets : [raw?.set]).slice(0, 200).map(cleanSet).filter(Boolean);
  } catch { /* not ours */ }
  if (!sets.length) { notify('That file holds no actions.'); return; }
  for (const s of sets) for (const a of s.actions) if (a.key && takenBy(a.key, a)) a.key = '';
  data.sets.push(...sets);
  sel = { set: sets[0].id, act: null, step: null };
  save();
}

// ---------- the panel ----------

const mounts = [];
const B = (inner) => icon16(inner);
const STOP = B('<rect x="4.5" y="4.5" width="7" height="7" fill="currentColor" stroke="none"/>');
const REC = B('<circle cx="8" cy="8" r="4" fill="currentColor" stroke="none"/>');
const PLAY = B('<path d="M5 3.5v9l7-4.5z" fill="currentColor" stroke="none"/>');
const SET = B('<path d="M2.5 4.5h4l1 1.5h6v6.5h-11z"/>');
const NEW = B('<path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M8 7v4M6 9h4"/>');
const TRASH = B('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>');
const TICK = B('<path d="M3.5 8.5l3 3 6-7"/>');
const DLG = B('<rect x="3" y="4" width="10" height="8"/><path d="M3 6h10"/>');

// What a step's answers were, short.
const said = (answers) => (answers || []).map((a) => Object.entries(a).filter(([k, v]) => !(k === 'button' && v === 'OK')).map(([k, v]) => `${k}: ${v}`).join(', ')).join(' · ');

function rowsHtml() {
  let h = '';
  const row = (cls, ids, inner, title = '') => `<div class="act-row ${cls}" ${ids}${title ? ` title="${esc(title)}"` : ''}>${inner}</div>`;
  for (const s of data.sets) {
    const isSel = sel.set === s.id && !sel.act;
    h += row(`lvl0${isSel ? ' sel' : ''}`, `data-set="${s.id}"`, `<span class="act-col"></span><span class="act-col"></span><span class="act-tw${s.open ? ' open' : ''}"></span><span class="act-ic">${SET}</span><span class="act-name">${esc(s.name)}</span>`);
    if (!s.open) continue;
    for (const a of s.actions) {
      const aSel = sel.act === a.id && !sel.step;
      h += row(`lvl1${aSel ? ' sel' : ''}${rec === a.id ? ' rec' : ''}`, `data-set="${s.id}" data-act="${a.id}"`, `<span class="act-col"></span><span class="act-col"></span><span class="act-tw${a.open ? ' open' : ''}"></span><span class="act-name">${esc(a.name)}</span>${a.key ? `<span class="act-key">${esc(a.key)}</span>` : ''}`);
      if (!a.open) continue;
      for (const st of a.steps) {
        const stSel = sel.step === st.id;
        const label = st.kind === 'stop' ? `Stop${st.message ? `: ${st.message}` : ''}` : st.label;
        const detail = st.kind === 'command' ? said(st.answers) : '';
        const dlg = st.kind === 'stop' || st.answers ? `<button class="act-col act-dlg${st.kind === 'stop' || st.pause ? ' on' : ''}" title="Toggle Dialog On/Off"${st.kind === 'stop' ? ' disabled' : ''}>${DLG}</button>` : '<span class="act-col"></span>';
        h += row(`lvl2${stSel ? ' sel' : ''}${st.on ? '' : ' off'}`, `data-set="${s.id}" data-act="${a.id}" data-step="${st.id}"`,
          `<button class="act-col act-on${st.on ? ' on' : ''}" title="Toggle Item On/Off">${TICK}</button>${dlg}<span class="act-name">${esc(label)}${detail ? `<span class="act-detail">${esc(detail)}</span>` : ''}</span>`, detail ? `${label}\n${detail}` : label);
      }
    }
  }
  return h;
}

function mount(root) {
  root.classList.add('actions-panel');
  root.innerHTML = `<div class="act-list" data-k="list"></div>
    <div class="act-foot">
      <button class="ic" data-k="stop" title="Stop Playing/Recording">${STOP}</button>
      <button class="ic act-recbtn" data-k="rec" title="Begin Recording">${REC}</button>
      <button class="ic" data-k="play" title="Play Current Selection">${PLAY}</button>
      <span class="grow"></span>
      <button class="ic" data-k="set" title="Create New Set">${SET}</button>
      <button class="ic" data-k="new" title="Create New Action">${NEW}</button>
      <button class="ic" data-k="del" title="Delete Selection">${TRASH}</button>
    </div>`;
  const m = { root, html: '' };
  mounts.push(m);
  const list = part(root, 'list');
  list.addEventListener('click', (e) => {
    const r = e.target.closest('.act-row');
    if (!r) return;
    const s = setOf(r.dataset.set), a = r.dataset.act ? actOf(r.dataset.act) : null;
    const st = a && r.dataset.step ? a.steps.find((x) => x.id === r.dataset.step) : null;
    if (e.target.closest('.act-on') && st) { st.on = !st.on; save(); return; }
    if (e.target.closest('.act-dlg') && st?.answers) { st.pause = !st.pause; save(); return; }
    if (e.target.closest('.act-tw')) { const x = a || s; x.open = !x.open; save(); return; }
    sel = { set: s?.id || null, act: a?.id || null, step: st?.id || null };
    render();
  });
  list.addEventListener('dblclick', (e) => {
    const r = e.target.closest('.act-row');
    if (!r || e.target.closest('button')) return;
    if (r.dataset.step) {
      const a = actOf(r.dataset.act), st = a?.steps.find((x) => x.id === r.dataset.step);
      if (st?.kind === 'stop') editStop(st).then((msg) => { if (msg !== null) { st.message = msg; save(); } });
      return;
    }
    options();
  });
  part(root, 'stop').addEventListener('click', stop);
  part(root, 'rec').addEventListener('click', record);
  part(root, 'play').addEventListener('click', () => play());
  part(root, 'set').addEventListener('click', newSet);
  part(root, 'new').addEventListener('click', newAction);
  part(root, 'del').addEventListener('click', remove);
  draw(m);
}

function draw(m) {
  const html = rowsHtml();
  if (html !== m.html) { part(m.root, 'list').innerHTML = html; m.html = html; }
  const act = actOf();
  part(m.root, 'rec').classList.toggle('on', !!rec);
  part(m.root, 'rec').disabled = playing;
  part(m.root, 'play').disabled = !act || playing || !!rec;
  part(m.root, 'play').classList.toggle('on', playing);
  part(m.root, 'stop').disabled = !rec && !playing;
  part(m.root, 'del').disabled = playing;
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const menu = () => {
  const act = actOf(), idleNow = !playing && !rec;
  return [
    ['New Action…', idleNow ? newAction : null],
    ['New Set…', newSet],
    ['Duplicate', idleNow && (act || setOf()) ? duplicate : null],
    ['Delete', idleNow && (act || setOf()) ? remove : null],
    ['Play', act && idleNow ? () => play() : null],
    null,
    ['Start Recording', act && idleNow ? record : null],
    ['Insert Menu Item…', act && !playing ? insertMenuItem : null],
    ['Insert Stop…', act && !playing ? insertStop : null],
    null,
    [act && !sel.step ? 'Action Options…' : 'Set Options…', idleNow && (act || setOf()) ? options : null],
    ['Batch…', act && idleNow ? batch : null],
    null,
    ['Load Actions…', idleNow ? loadSets : null],
    ['Save Actions…', setOf() ? saveSet : null],
  ];
};

// Function keys play their actions, unless a field has the keys or a dialog is up.
function onKey(e) {
  if (e.altKey || e.metaKey || !/^F([2-9]|1[0-2])$/.test(e.key) || e.repeat) return;
  if (isTyping() || document.querySelector('dialog[open]') || playing || rec) return;
  const key = `${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`;
  const act = allActions().find((a) => a.key === key);
  if (!act) return;
  e.preventDefault();
  e.stopPropagation();
  play(act, 0);
}

export function activate(api) {
  api.css('actions.css');
  api.panels.add({ id: 'actions', name: 'Actions', label: 'Ac&tions', icon: ICON, key: 'Alt+F9', group: 'align', mount, render, menu });
  api.commands.add('actions.play', () => play(), { label: 'Play Action' });
  api.commands.add('actions.record', () => record(), { label: 'Start Recording' });
  api.commands.add('actions.stop', () => stop(), { label: 'Stop Playing/Recording' });
  api.commands.add('actions.new-action', () => newAction(), { label: 'New Action…', dialog: true });
  api.commands.add('actions.batch', () => batch(), { label: 'Batch…', dialog: true });
  api.onDispose(onRun(heardRun));
  api.onDispose(onAsk(heardAsk));
  window.addEventListener('keydown', onKey, true);
  api.onDispose(() => { window.removeEventListener('keydown', onKey, true); mounts.length = 0; rec = null; });
}

// For trying it from DevTools and agents' scripts.
export const actionsState = () => ({ data, sel, rec, playing });
export { play, record, stop };
