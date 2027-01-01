// Renderer entry point: routes pointer, wheel and keyboard input to
// the tools and commands, and re-renders on every change.

import { notify, answerMain } from './dialog.js';
import { ed, onChange, changed, setDocument, importSession, behindScreen } from './editor.js';
import { idUnder } from './hit.js';
import { reloadKeepingWork, restoreParts, pageStarted } from './reload.js';
import { newDocument, activeBoard } from './doc.js';
import { boardAt, activateBoard } from './artboards.js';
import { toDoc, zoomTo, panBy, fitArtboard } from './view.js';
import { renderCanvas } from './render.js';
import {
  bindPanels, renderPanels, toggleWell, swapColors, defaultColors, noneColor, solidColor, gradientColor,
} from './panels.js';
import { followSelection } from './appearance.js';
import { tools, setTool, CTRL_DIRECT } from './tools/index.js';
import { resumeType } from './tools/type.js';
import { toolForShortcut, chooseTool } from './toolbar.js';
import { onPageText, pageTextKey } from './page-text.js';
import { cycleDrawMode, cycleScreenMode, togglePanels } from './modes.js';
import { run, nudge, isTyping, undoesItself, placeBytes, openBytes, closingWindow, noneOpen, onPaste } from './commands.js';
import { renderTabs, whenHome, anyDirty, untitledName, openLater, bringBack } from './tabs.js';
import { boardsChanged, dragEnded, mediumChanged } from './boards.js';
import { renderArtboards } from './artboards-panel.js';
import { renderTrace } from './trace-panel.js';
import * as loading from './loading.js';
import { sweepWhenQuiet } from './memory.js';
import { fillBrand, EXTS, NAME } from './brand.js';
import { openerFor } from './formats.js';
import { renderExtensionPanels } from './dock.js';
import { refreshMenu, menuFollowsDocument } from './menus.js';
import { loadExtensions, extensionStatus, apiMembers } from './extensions.js';
import { refreshReview } from './review.js';
import { pauseReady } from './pause.js';
import './extensions-library.js';
import './tools-library.js';

fillBrand();

const svg = document.getElementById('canvas');
const status = document.getElementById('status-pos');

let lastDirty = null;
// The document's mode puts its boards in order (a page layout its pages), and
// page numbers are brought up to date, before anything is drawn.
onChange(boardsChanged, { always: true });
onChange((kinds) => {
  mediumChanged();
  if (kinds.has('selection')) followSelection();
  renderCanvas(kinds);
  if (!(kinds.size === 1 && (kinds.has('view') || kinds.has('overlay')))) {
    renderPanels();
    renderArtboards(kinds);
    renderTrace();
    renderExtensionPanels();
    renderTabs();
    if (menuFollowsDocument()) refreshMenu();
  }
  // The window's close asks while any open document has unsaved changes.
  const dirty = anyDirty();
  if (dirty !== lastDirty) {
    lastDirty = dirty;
    window.bridge?.setDirty(dirty);
  }
});

// ---------- pointer ----------

function point(e) {
  const r = svg.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const { x, y } = toDoc(sx, sy);
  // pick: an item on a canvas layer (render.js), { layer, key }.
  const picked = e.target.closest?.('[data-pick]'), layer = picked?.closest('[data-layer]')?.dataset.layer;
  const pick = picked && layer ? { layer, key: picked.dataset.pick } : null;
  return { sx, sy, x, y, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, id: idUnder(e), pick };
}

let pressed = null;   // the tool handling the current press

// While Ctrl is held, as in Illustrator: Selection and Direct Selection
// swap, and the pen tools hand over to Direct Selection.
const ctrlTool = (tool) => (tool === 'select' ? 'direct' : tool === 'direct' ? 'select' : CTRL_DIRECT.has(tool) ? 'direct' : null);
function syncTemp(ctrl) {
  const temp = ctrl ? ctrlTool(ed.tool) : null;
  if (temp === ed.ui.temp) return;
  ed.ui.temp = temp;
  ed.ui.cursor = tools[temp || ed.tool].cursor;
  changed('overlay');
}
const activeTool = () => tools[ed.ui.temp || ed.tool];

svg.addEventListener('pointerdown', (e) => {
  if (pressed) return;
  const hand = e.button === 1 || (e.button === 0 && ed.ui.space);
  if (e.button !== 0 && !hand) return;
  e.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  svg.setPointerCapture(e.pointerId);
  syncTemp(e.ctrlKey || e.metaKey);
  // A Ctrl-press ends any path in progress, as switching tools would.
  if (ed.ui.temp && !hand) tools[ed.tool].deactivate?.();
  pressed = hand ? tools.hand : activeTool();
  ed.ui.dragging = !hand;
  const p = point(e), board = hand ? null : boardAt(p.x, p.y);
  if (board) activateBoard(board.id);
  pressed.down(p);
});

svg.addEventListener('pointermove', (e) => {
  const p = point(e);
  const board = activeBoard(ed.doc);
  status.textContent = `X ${Math.round((p.x - board.x) * 10) / 10}  Y ${Math.round((p.y - board.y) * 10) / 10}`;
  if (pressed) pressed.move(p);
  else if (!ed.ui.space) {
    syncTemp(p.ctrl);
    activeTool().hover?.(p);
  }
});

function release(e) {
  if (!pressed) return;
  const t = pressed;
  pressed = null;
  t.up(point(e));
  ed.ui.dragging = false;
  dragEnded();
}
svg.addEventListener('pointerup', release);
svg.addEventListener('pointercancel', release);

// Wheel scrolls; Ctrl/Alt+wheel (and trackpad pinch) zooms at the pointer.
svg.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.altKey) {
    const r = svg.getBoundingClientRect();
    zoomTo(ed.view.zoom * Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top);
  } else if (e.shiftKey) {
    panBy(-(e.deltaX || e.deltaY), 0);
  } else {
    panBy(-e.deltaX, -e.deltaY);
  }
}, { passive: false });

svg.addEventListener('contextmenu', (e) => e.preventDefault());

// Files dropped on the window are placed where they land. Our own documents
// open in a tab of their own instead, as does any file dropped on the tabs
// (tabs.js), as in Illustrator. Anywhere else, a drop must not make the window
// navigate to the file.
window.addEventListener('dragover', (e) => e.preventDefault());
// Nothing is taken while another file is loading.
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (loading.busy()) return;
  const r = svg.getBoundingClientRect();
  const inside = e.target instanceof Node && svg.contains(e.target);
  const onTabs = e.target instanceof Element && !!e.target.closest('#doc-tabs, [data-drop-opens]');
  const at = inside ? toDoc(e.clientX - r.left, e.clientY - r.top) : undefined;
  let opened = false;
  for (const f of [...e.dataTransfer.files]) {
    // A file that opens something else (a Document Chain file) opens too.
    const opener = !!openerFor(f.name);
    const opens = onTabs || opener || EXTS.includes(f.name.split('.').pop().toLowerCase());
    // Past the first that opens, files on disk wait in tabs that load when
    // brought to the front (tabs.js), so many dropped at once don't all load.
    if (opens && opened && !opener) {
      const p = await window.bridge?.laterDropped?.(f).catch(() => null);
      if (p) { openLater(p); continue; }
    }
    if (opens) opened = true;
    loading.begin(opens ? 'Opening' : 'Placing', f.name);
    let bytes;
    try {
      // Opened through the main process, where it can be: then it is the file
      // itself, saved back to and on the recent list.
      const own = opens ? await window.bridge?.openDropped?.(f).catch(() => null) : null;
      if (own) { await openBytes(own.path, own.bytes); continue; }
      bytes = new Uint8Array(await f.arrayBuffer());
    } catch (err) {
      loading.end();
      notify(`Could not read ${f.name}:\n${err.message}`);
      continue;
    }
    if (opens) await openBytes(f.name, bytes);
    else if (!(await placeBytes(f.name, bytes, at))) break;
  }
});

// ---------- keyboard ----------

// Tool shortcuts, as the toolbar lists them: 'V', 'Shift+C', '+'.
function toolKey(e) {
  const letter = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : null;
  if (letter) return toolForShortcut(e.shiftKey ? `Shift+${letter}` : letter);
  if (e.code === 'Backquote' && e.shiftKey) return 'curvature';
  if (e.key === '\\') return 'line';
  if (e.key === '+' || e.key === '=') return 'add';
  if (e.key === '-') return 'delete';
  return null;
}
const EDIT_KEYS = { a: 'edit.select-all', c: 'edit.copy', x: 'edit.cut', v: 'edit.paste' };

window.addEventListener('keydown', (e) => {
  // Enter or Esc in a panel field goes back to the type being edited.
  if (ed.ui.typing && e.target.closest?.('#panels, #flyouts, .popover') && (e.key === 'Enter' || e.key === 'Escape')) setTimeout(() => resumeType({}));
  // Undo while type is edited is the document's, which knows each letter's
  // colour and font; the hidden field's own only knows the wording.
  if (e.target.id === 'type-input' && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    run(e.shiftKey ? 'edit.redo' : 'edit.undo');
    return;
  }
  // Ctrl+C for text highlighted on the page (page-text.js), before type being edited takes the keys back.
  if (pageTextKey(e)) {
    if (e.key.toLowerCase() === 'c') { e.preventDefault(); onPageText('edit.copy'); }
    return;
  }
  // While a file loads only the Agent Backdoor has keys (loading.js); none are the canvas's.
  if (isTyping(e.target) && !undoesItself(e.target) && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z' && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    run(e.shiftKey ? 'edit.redo' : 'edit.undo');
    return;
  }
  if ((loading.busy() && !loading.quiet()) || isTyping(e.target) || document.querySelector('dialog[open]') || resumeType(e)) {
    // Left alone, Chromium would highlight the words on the page.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a' && !isTyping(e.target)) e.preventDefault();
    return;
  }
  if (e.key === 'Control') syncTemp(true);
  if (tools[ed.tool].key?.(e)) { e.preventDefault(); return; }
  if (e.code === 'Space') {
    e.preventDefault();
    if (!ed.ui.space) { ed.ui.space = true; changed('overlay'); }
    return;
  }
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    // The open documents (tabs.js): Ctrl+Tab, and Illustrator's Ctrl+F6; Shift goes backwards.
    if (!e.altKey && (e.key === 'Tab' || e.key === 'F6')) {
      e.preventDefault();
      run(e.shiftKey ? 'window.previous-document' : 'window.next-document');
      return;
    }
    // Chromium consumes these as page editing commands before the menu
    // accelerators see them, so they are dispatched here. The rest go to the menu.
    if (!e.shiftKey && !e.altKey && EDIT_KEYS[key]) {
      e.preventDefault();
      run(EDIT_KEYS[key]);
    }
    // Undo and Redo too: once anything has been typed in a field, Chromium
    // takes Ctrl+Z as undoing that typing, wherever the focus is now, and the
    // menu never hears it.
    if (!e.altKey && key === 'z') {
      e.preventDefault();
      run(e.shiftKey ? 'edit.redo' : 'edit.undo');
    }
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); run('edit.delete'); return; }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[e.key]) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    nudge(arrows[e.key][0] * step, arrows[e.key][1] * step);
    return;
  }
  if (e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); run(e.key === 'PageUp' ? 'view.prev-board' : 'view.next-board'); return; }
  if (e.altKey) return;
  if (key === 'x') { if (e.shiftKey) swapColors(); else toggleWell(); return; }
  if (key === 'd') { if (e.shiftKey) cycleDrawMode(); else defaultColors(); return; }
  if (key === 'f' && !e.shiftKey) { cycleScreenMode(); return; }
  if (e.key === 'Tab') { e.preventDefault(); togglePanels(); return; }
  const id = toolKey(e);
  // Taking up the Type tool can give the type its keys back: this one isn't for it.
  if (id) { e.preventDefault(); chooseTool(id); return; }
  if (e.key === '/') { noneColor(); return; }
  if (e.key === ',') { solidColor(); return; }
  if (e.key === '.') { gradientColor(); return; }
});

window.addEventListener('keyup', (e) => {
  if (e.key === 'Control') syncTemp(false);
  if (e.code === 'Space' && ed.ui.space) {
    ed.ui.space = false;
    changed('overlay');
  }
});
window.addEventListener('blur', () => {
  syncTemp(false);
  if (ed.ui.space) { ed.ui.space = false; changed('overlay'); }
});

// ---------- startup ----------

window.bridge?.onMenu((id) => { if (behindScreen()) whenHome().then(() => run(id)); else run(id); });
// The main process's questions, closing with unsaved changes among them, in our own modal.
// Closing asks about every open document with unsaved changes (commands.js).
answerMain(closingWindow);
window.addEventListener('paste', onPaste);
window.bridge?.onReloadRequest?.(reloadKeepingWork);
bindPanels();
setDocument(newDocument(), null, untitledName());
renderTabs();
new ResizeObserver(() => changed('view')).observe(svg);
fitArtboard();
loading.begin('Starting', NAME, { cancel: false });
loading.step('Loading the extensions');
// Extensions first, so a file opened at start keeps their data (doc.js). Then
// either the work carried across a reload (reload.js) or the file the app was
// started with. The page reports ready before that file opens, since a big
// one may take a while.
let nothingOpened = false;
(async () => {
  try {
    await loadExtensions();
  } catch (err) {
    console.error('Extensions could not be loaded:', err);
  }
  await refreshReview();
  const carried = await window.bridge?.takeStash?.().catch(() => null);
  if (carried) {
    // Each on its own: a part that can't come back mustn't stop the page starting.
    try { importSession(carried); } catch (err) { console.error('The work from before the reload could not be brought back:', err); }
    restoreParts(carried.parts);
  }
  pageStarted();
  pauseReady();
  // The main process tells agents which extensions failed (reload_app).
  window.bridge?.ready?.({ failed: extensionStatus().filter((x) => x.status === 'failed').map((x) => ({ id: x.id, error: x.error })), apiKeys: apiMembers() });
  if (carried) { await bringBack(); return; }
  // The file the app was started with, and any sent to this window since (a
  // file double-clicked while it runs), each in a tab of its own.
  let any = false;
  for (;;) {
    const f = await window.bridge?.startFile();
    if (!f) break;
    await openBytes(f.path, f.bytes);
    for (const p of f.more || []) openLater(p);
    any = true;
  }
  nothingOpened = !any;
})().catch((err) => {
  pageStarted();
  loading.end();
  notify(`Could not open the file:\n${err.message}`);
}).finally(() => { loading.end(); if (nothingOpened) noneOpen(); });

sweepWhenQuiet(loading.busy);

// A file opened while the app runs (double-clicked, "Open with") comes to this
// window (electron/main.js), once whatever is loading has finished.
let taking = false, again = false;
async function takeFiles() {
  if (taking) { again = true; return; }
  taking = true;
  try {
    do {
      again = false;
      while (loading.busy()) await new Promise((r) => setTimeout(r, 300));
      const f = await window.bridge?.startFile();
      if (!f) continue;
      again = true;
      loading.expect('Opening');
      try {
        await openBytes(f.path, f.bytes);
        for (const p of f.more || []) openLater(p);
      } finally {
        loading.end();
      }
    } while (again);
  } catch (err) {
    loading.end();
    notify(`Could not open the file:\n${err.message}`);
  } finally {
    taking = false;
  }
}
window.bridge?.onFilesWaiting?.(takeFiles);
