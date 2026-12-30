// The Artboards panel (in the dock, F12): a row per artboard, as
// Illustrator's. A document in a mode with a panel of its own (a page layout's
// Pages panel, boards.js) shows that in its place; one in no mode offers the
// modes it could be turned into.

import { ed, changed, checkpoint } from './editor.js';
import { addBoard, duplicateBoard, deleteBoard } from './artboards.js';
import { isOpen, onPanel } from './dock.js';
import { modeOf, allModes, goTo } from './boards.js';
import { panelCommands } from './registry.js';
import { popup } from './popup.js';
import { run } from './commands.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// An artboard document's Artboards panel: a row per artboard, the active one
// picked. Click to go to it, double-click the name to rename it.
let lastBoards = '';
function renderArtboardList() {
  const doc = ed.doc, key = JSON.stringify([doc.artboards.map((b) => [b.id, b.name]), doc.activeArtboard]);
  $('ab-info').textContent = `${doc.artboards.length} artboard${doc.artboards.length === 1 ? '' : 's'}`;
  $('ab-list-delete').disabled = doc.artboards.length < 2;
  if (key === lastBoards || $('ab-list').querySelector('input')) return;
  lastBoards = key;
  $('ab-list').innerHTML = doc.artboards.map((b, i) => `<li class="row${b.id === doc.activeArtboard ? ' selected' : ''}" data-board="${b.id}"><span class="ab-no">${i + 1}</span><span class="name">${esc(b.name)}</span></li>`).join('');
}

function bindArtboardList() {
  const list = $('ab-list');
  list.addEventListener('click', (e) => {
    const board = ed.doc.artboards.find((b) => b.id === e.target.closest('[data-board]')?.dataset.board);
    if (board) goTo(board);
  });
  list.addEventListener('dblclick', (e) => {
    const span = e.target.closest('.name'), board = ed.doc.artboards.find((b) => b.id === e.target.closest('[data-board]')?.dataset.board);
    if (!span || !board) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = board.name;
    input.className = 'rename';
    span.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      input.remove();
      lastBoards = '';
      if (commit && name && name !== board.name) {
        checkpoint();
        board.name = name;
        changed();
      } else changed('selection');
    };
    input.addEventListener('keydown', (k) => { if (k.key === 'Enter') finish(true); else if (k.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  });
  // Right-click: the commands extensions put in this panel's menu (commands.add's panel).
  list.addEventListener('contextmenu', (e) => {
    const items = panelCommands('pages').map(([label, id, on]) => [label, on ? () => run(id) : null]);
    if (!items.length) return;
    e.preventDefault();
    const board = ed.doc.artboards.find((b) => b.id === e.target.closest('[data-board]')?.dataset.board);
    if (board && board.id !== ed.doc.activeArtboard) goTo(board);
    popup(e.clientX, e.clientY, items);
  });
  $('ab-list-new').addEventListener('click', () => addBoard());
  $('ab-list-copy').addEventListener('click', duplicateBoard);
  $('ab-list-delete').addEventListener('click', deleteBoard);
}

// The modes an artboard document can be turned into, under the list.
let lastOffers = '';
function renderOffers() {
  const offers = allModes().filter((m) => m.offer), key = offers.map((m) => m.id).join();
  $('mode-offers').hidden = !offers.length;
  if (key === lastOffers) return;
  lastOffers = key;
  $('mode-offers').replaceChildren(...offers.map((m) => {
    const box = document.createElement('div');
    box.className = 'panel-note';
    box.innerHTML = `<p>${esc(m.offer.text)}</p><button class="small">${esc(m.offer.label)}</button>`;
    box.querySelector('button').addEventListener('click', () => m.offer.start());
    return box;
  }));
}

// The mode whose panel is mounted, and its body.
let mounted = null;
function renderPanel(now) {
  const mode = modeOf(), own = mode?.panel || null;
  $('ab-list').hidden = $('ab-bar').hidden = !!own;
  $('mode-panel').hidden = !own;
  if (own) {
    $('mode-offers').hidden = true;
    if (mounted !== mode) {
      mounted = mode;
      $('mode-panel').replaceChildren();
      own.mount($('mode-panel'));
    }
    own.render?.(now);
    return;
  }
  if (mounted) { mounted = null; $('mode-panel').replaceChildren(); }
  renderOffers();
  renderArtboardList();
}

export function renderArtboards(kinds) {
  if (isOpen('pages')) renderPanel(!kinds);
}

onPanel((name, on) => { if (name === 'pages' && on) { lastBoards = ''; renderPanel(true); } });
bindArtboardList();
