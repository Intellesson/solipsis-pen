// Agent Suggestions: what an agent would change in the document, as a list
// (Window > Agent Suggestions). An agent puts them in with the suggest_changes
// tool. Each links to its page or objects; nothing is drawn on the artwork.
//
// They are the document's (doc.ext['agent-suggestions'], replaced, never
// mutated; marks.js says what one keeps). One whose objects differ from their
// fingerprint counts as changed. That is worked out, never stored, so undoing
// the edit opens it again.

import { ed, changed, checkpoint, select, flash, boundsOf } from '/js/editor.js';
import { findObject, eachObject, groupLooks, uid } from '/js/doc.js';
import { homeOf, goTo, boardTitle, labels, pagesOf } from '/js/boards.js';
import { isOpen } from '/js/dock.js';
import { esc, part } from '/js/fields.js';
import { askAgent } from '/js/claude.js';
import { agentOff, onOff } from '/js/library-state.js';
import { clean, markOf, SURE, MOST } from './marks.js';

const KEY = 'agent-suggestions';
const ICON = '<path d="M4 5h16v11h-8l-4.500 4v-4H4z"/><path d="M8 10.500l1.800 1.800 3-3.300M15.500 10.500H17"/>';
const NAMES = { sure: 'Sure', likely: 'Likely', maybe: 'Maybe' };

const itemsOf = (doc = ed.doc) => (Array.isArray(doc.ext?.[KEY]) ? doc.ext[KEY] : []);
function write(list) {
  checkpoint();
  const { [KEY]: _, ...rest } = ed.doc.ext || {};
  if (list.length) ed.doc.ext = { ...rest, [KEY]: list };
  else if (Object.keys(rest).length) ed.doc.ext = rest;
  else delete ed.doc.ext;
  changed('doc');
}

// ---------- what each is about ----------

const objectsOf = (s) => (s.ids || []).map((id) => findObject(ed.doc, id)?.obj || null);
const boardOf = (objs) => (objs.length ? homeOf(boundsOf(objs), ed.doc.artboards) : null);
function markNow(objs) {
  const board = boardOf(objs.filter(Boolean));
  return markOf(objs, board || undefined, groupLooks);
}
// Edited or deleted since it was suggested.
const edited = (s) => { if (!s.ids || !s.was) return false; const objs = objectsOf(s); return !objs.some(Boolean) || markNow(objs) !== s.was; };

const short = (t, most = 40) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > most ? `${s.slice(0, most - 1)}…` : s; };
function whereOf(s, names) {
  const objs = objectsOf(s).filter(Boolean), board = objs.length ? boardOf(objs) : ed.doc.artboards.find((b) => b.id === s.board);
  const page = board && (pagesOf(ed.doc).includes(board) ? `Page ${names.get(board.id)}` : boardTitle(ed.doc, board, names));
  const thing = objs.length === 1 ? (objs[0].text ? `“${short(objs[0].text.content || '')}”` : short(objs[0].name || 'Object')) : objs.length ? `${objs.length} objects` : '';
  return { text: [page, thing].filter(Boolean).join(' · '), go: !!(objs.length || board), order: board ? ed.doc.artboards.indexOf(board) : Infinity };
}

function follow(s) {
  const objs = objectsOf(s).filter(Boolean), board = objs.length ? boardOf(objs) : ed.doc.artboards.find((b) => b.id === s.board);
  if (!objs.length && !board) { flash('That has gone from the document'); return; }
  if (board) goTo(board);
  if (objs.length) select(objs.map((o) => o.id));
}

export function activate(api) {
  let root = null, html = '', last = null, soon = 0;
  const look = api.settings([{ key: 'auto', label: 'Mark edited as changed', kind: 'check', value: true, title: 'A suggestion counts as changed once its objects are edited or deleted' }], () => render());

  api.css('agent-suggestions.css');
  api.doc.extend(KEY, clean);

  const stateOf = (s) => s.state || (look.values.auto && edited(s) ? 'edited' : 'open');
  const set = (id, fn) => write(itemsOf().map((s) => (s.id === id ? fn(s) : s)));
  const mark = (id, state) => set(id, (s) => ({ ...s, state }));
  // Open again: from here on it is measured from how things are now.
  const reopen = (id) => set(id, ({ state, was, ...s }) => { const objs = objectsOf(s); return { ...s, ...(objs.some(Boolean) && { was: markNow(objs) }) }; });

  function fix(id) {
    const s = itemsOf().find((x) => x.id === id);
    if (!s) return;
    const names = api.agent.names, objs = objectsOf(s).filter(Boolean), called = objs.slice(0, 40).map((o) => names.short(o.id, 'o'));
    const board = objs.length ? boardOf(objs) : ed.doc.artboards.find((b) => b.id === s.board);
    askAgent([
      `Carry out this suggestion in "${ed.docName}":`, '', s.what, ...(s.why ? [`Why: ${s.why}`] : []), '',
      `Where: ${[whereOf(s, labels(ed.doc)).text, board && names.short(board.id, 'b'), called.length && `${called.join(', ')}${objs.length > called.length ? ` and ${objs.length - called.length} more` : ''}`].filter(Boolean).join(', ') || 'the whole document'}`, '',
      `Change only what it needs. When it is done and you have looked at it, call suggest_changes with changed: ["${s.id}"].`,
    ].join('\n'));
  }

  // ---------- the panel ----------

  const act = (k, label, title = '') => `<button class="small" data-act="${k}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;
  function row(s, state, at) {
    const acts = state === 'open' ? [...(agentOff() ? [] : [act('fix', 'Agent Fix', 'Send it to the Agent Backdoor to carry out')]), act('changed', 'Changed', 'Mark as Changed'), act('dismissed', 'Dismiss', 'Agents won\'t suggest it again')]
      : state === 'edited' ? [act('changed', 'Confirm', 'Its objects have been edited or deleted since'), act('reopen', 'Reopen')] : [act('reopen', 'Reopen')];
    return `<div class="as-row" data-id="${esc(s.id)}">
      <div class="as-top">${at.go ? `<a class="as-link" role="link" tabindex="0" title="Go to it">${esc(at.text)}</a>` : `<span class="as-gone">${s.ids || s.board ? 'Deleted' : 'Whole document'}</span>`}<span class="as-sure">${state === 'edited' ? 'Edited' : NAMES[s.sure]}</span></div>
      <div class="as-what">${esc(s.what)}</div>${s.why ? `<div class="as-why">${esc(s.why)}</div>` : ''}
      <div class="as-acts">${acts.join('')}</div></div>`;
  }
  function render() {
    if (!root?.isConnected || !isOpen(KEY)) return;
    const names = labels(ed.doc), all = itemsOf().map((s) => ({ s, state: stateOf(s), at: whereOf(s, names) })).sort((a, b) => (a.at.order === b.at.order ? 0 : a.at.order - b.at.order));
    const section = (title, states, shut) => {
      const list = all.filter((x) => states.includes(x.state));
      return list.length ? `<details data-sec="${title}"${shut ? '' : ' open'}><summary>${title} <span class="as-n">${list.length}</span></summary>${list.map((x) => row(x.s, x.state, x.at)).join('')}</details>` : '';
    };
    const next = all.length ? section('Open', ['open']) + section('Changed', ['edited', 'changed']) + section('Dismissed', ['dismissed'], true) : '<div class="as-empty">No suggestions</div>';
    part(root, 'clear').disabled = !all.length;
    if (next === html) return;
    const list = part(root, 'list'), top = list.scrollTop, was = new Map([...list.querySelectorAll('details')].map((d) => [d.dataset.sec, d.open]));
    list.innerHTML = html = next;
    for (const d of list.querySelectorAll('details')) if (was.has(d.dataset.sec)) d.open = was.get(d.dataset.sec);
    list.scrollTop = top;
  }
  function mount(el) {
    root = el; html = '';
    el.classList.add('as-panel');
    el.innerHTML = '<div class="as-list" data-k="list"></div><div class="as-foot" data-k="foot"></div>';
    look.mount(part(el, 'foot'));
    part(el, 'foot').insertAdjacentHTML('beforeend', '<button class="small" data-k="clear" title="Remove every suggestion from this document">Clear</button>');
    const list = part(el, 'list'), at = (e) => itemsOf().find((s) => s.id === e.target.closest('[data-id]')?.dataset.id);
    list.addEventListener('click', (e) => {
      const s = at(e), b = e.target.closest('[data-act]');
      if (!s) return;
      if (e.target.closest('.as-link')) { follow(s); return; }
      if (!b) return;
      if (b.dataset.act === 'fix') { b.disabled = true; setTimeout(() => { b.disabled = false; }, 2000); fix(s.id); }
      else if (b.dataset.act === 'reopen') reopen(s.id);
      else mark(s.id, b.dataset.act);
    });
    list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('.as-link')) { e.preventDefault(); follow(at(e)); } });
    part(el, 'clear').addEventListener('click', () => write([]));
    render();
  }
  api.panels.add({ id: KEY, name: 'Agent Suggestions', label: 'A&gent Suggestions', icon: ICON, group: 'layers', fill: true, mount, render });
  // Looked at again a moment after the last change, and only while it is open.
  api.onChange((kinds) => {
    if (!isOpen(KEY) || !(kinds.has('doc') || kinds.has('style') || last !== ed.doc)) return;
    const other = last !== ed.doc;
    last = ed.doc;
    clearTimeout(soon);
    if (other) render(); else soon = setTimeout(render, 250);
  });
  const offOff = onOff(() => render());
  api.onDispose(() => { clearTimeout(soon); offOff?.(); root = null; });

  // ---------- what an agent has ----------

  // What it is about: a page's number, or short names of objects, groups and boards.
  function placed(at) {
    const names = api.agent.names, ids = [];
    let board = null;
    for (const raw of (Array.isArray(at) ? at : [at]).filter((x) => x !== undefined && x !== null && x !== '')) {
      const key = String(raw).trim().replace(/^page:/, ''), id = names.long(key), one = findObject(ed.doc, id)?.obj;
      if (one) { ids.push(id); continue; }
      const inside = /^g\d+$/.test(key) || id !== key ? [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(id)).map(([o]) => o.id) : [];
      if (inside.length) { ids.push(...inside); continue; }
      if (/^[og]\d+$/.test(key)) throw new Error(`there is no ${key} in this document`);
      board = names.board(key).id;
    }
    const own = [...new Set(ids)].slice(0, MOST);
    return own.length ? { ids: own, was: markNow(own.map((id) => findObject(ed.doc, id).obj)) } : board ? { board } : {};
  }
  const same = (a, b) => a.what === b.what && a.board === b.board && (a.ids || []).join() === (b.ids || []).join();
  const many = (n) => `${n} suggestion${n === 1 ? '' : 's'}`;

  api.agent.tool({
    name: 'suggest_changes', kind: 'edit',
    description: 'Puts your suggestions in the Agent Suggestions panel as a list, each linked to its page or objects. The artwork is not changed. When the user asks you to check or review their document, report in the chat as usual, then offer to list your suggestions with this, and call it when they say yes; call it straight away if they asked for suggestions. Give each: what (the change, in a sentence that stands by itself, without short names such as o12), why (a sentence), at (what it is about: a page\'s number, or the short names of its objects or groups, only those the change would be made to; left out for the whole document) and sure (sure: a plain mistake; likely; maybe: could well be meant). They are added to those there. One about objects counts as changed once they are edited; changed marks others by id when you have carried them out, remove takes some away, or ["all"]. Don\'t carry a suggestion out unless the user asks.',
    input_schema: { type: 'object', properties: {
      suggestions: { type: 'array', items: { type: 'object', properties: { what: { type: 'string' }, why: { type: 'string' }, at: { anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'array', items: { type: 'string' } }] }, sure: { type: 'string', enum: SURE } }, required: ['what'] } },
      changed: { type: 'array', items: { type: 'string' } },
      remove: { type: 'array', items: { type: 'string' } },
    } },
    run({ suggestions = [], changed: done = [], remove = [] }) {
      const had = itemsOf(), known = new Set(had.map((s) => s.id)), missed = [...done, ...remove].filter((id) => id !== 'all' && !known.has(id)).map((id) => `  ${id}: there is no such suggestion`), before = [];
      let list = remove.includes('all') ? [] : had.filter((s) => !remove.includes(s.id)), added = 0;
      const gone = had.length - list.length, marked = list.filter((s) => done.includes(s.id)).length;
      list = list.map((s) => (done.includes(s.id) ? { ...s, state: 'changed' } : s));
      for (const x of suggestions) {
        let s;
        try { s = clean([{ id: uid(), what: x?.what, why: x?.why, sure: x?.sure, ...placed(x?.at) }])?.[0]; } catch (err) { missed.push(`  ${short(String(x?.what), 80)}: ${err.message}`); continue; }
        if (!s) { missed.push('  one without any words in what'); continue; }
        const twin = list.find((o) => same(o, s));
        if (twin?.state === 'dismissed') { before.push(`  ${short(s.what, 80)}`); continue; }
        list = [...list.filter((o) => o !== twin), s];
        added++;
      }
      if (added || gone || marked) write(list);
      else if (missed.length) throw new Error(`Nothing was done.\n${missed.join('\n')}`);
      return [`${many(added)} listed${marked ? `, ${marked} marked as changed` : ''}${gone ? `, ${gone} removed` : ''}. They are in Window > Agent Suggestions.`,
        ...(missed.length ? [`Not done, ${missed.length}:`, ...missed] : []), ...(before.length ? ['Left out, since the user dismissed them before:', ...before] : [])].join('\n');
    },
  });
  api.agent.tool({
    name: 'read_suggestions', kind: 'read',
    description: 'The suggestions in the Agent Suggestions panel for this document, with their ids: open, changed and dismissed. Dismissed ones are not to be suggested again.',
    input_schema: { type: 'object', properties: {} },
    run() {
      const names = labels(ed.doc), all = itemsOf();
      const line = (s) => { const ids = objectsOf(s).filter(Boolean).slice(0, 20).map((o) => api.agent.names.short(o.id, 'o')); return `  ${s.id} [${s.state || (edited(s) ? 'edited since' : 'open')}, ${s.sure}] ${whereOf(s, names).text || (s.ids || s.board ? 'deleted' : 'whole document')}${ids.length ? ` (${ids.join(', ')})` : ''}: ${s.what}${s.why ? ` Why: ${s.why}` : ''}`; };
      return all.length ? [many(all.length), ...all.map(line)].join('\n') : 'No suggestions in this document.';
    },
  });
}
