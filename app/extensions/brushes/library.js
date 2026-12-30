// Brush libraries, as Illustrator's: Open Brush Library > Other Library… picks
// one of our documents or an .ai and opens a small floating panel listing its
// brushes. Clicking one copies it into the document's brushes (and puts it on
// the selected paths, as a click in the Brushes panel does); Add to Brushes
// copies those picked (Ctrl or Shift to pick more), or all of them.
// An .ai's brushes come from the read hook in index.js (ai-brushes.js), which
// readFormat() runs too.

import { flash } from '/js/editor.js';
import { parseDocument } from '/js/doc.js';
import { EXTS } from '/js/brand.js';
import { unpacked } from '/js/packed.js';
import { notify } from '/js/dialog.js';
import { readFormat, formatOf, extOf, baseName } from '/js/formats.js';
import * as loading from '/js/loading.js';
import { KIND_NAMES, brushList, cleanBrush, saveBrushes, applyBrush, brushedSelection, newBrushId } from './brushes.js';
import { thumb, setCurrent, render as renderPanels } from './panel.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const open = new Set();   // the library panels showing

// A document's brushes: its own list, then any on its paths that aren't in it.
function brushesOfDoc(doc) {
  const out = [...(doc.ext?.brushes || [])];
  for (const l of doc.layers || []) for (const o of l.objects || []) {
    const b = o.ext?.brush;
    if (b && !out.some((x) => x.id === b.id)) out.push(b);
  }
  return out;
}

// The brushes in a file's bytes: ours (or an .ai we wrote), else Illustrator's.
export async function readLibrary(name, bytes) {
  bytes = await unpacked(bytes);
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart();
  if (EXTS.includes(extOf(name)) || head.startsWith('{')) return brushesOfDoc(parseDocument(new TextDecoder().decode(bytes)));
  if (!formatOf('ai')?.open) throw new Error('Reading .ai files is not available: the extension that opens them is off.');
  const own = await formatOf('ai').open.own?.(bytes);
  if (own != null) return brushesOfDoc(parseDocument(own));
  const art = await readFormat('ai', bytes, name);
  return art.ext?.brushes || [];
}

export async function openLibrary() {
  let file;
  try { file = await window.bridge.openFile('brushes'); } catch (err) { notify(err.message); return; }
  if (!file) return;
  loading.begin('Opening', file.path.split(/[\\/]/).pop());
  let brushes = null, failed = null;
  try {
    loading.step('Reading the brushes');
    await loading.frame();
    brushes = await readLibrary(file.path, file.bytes);
  } catch (err) { failed = err; }
  loading.end();
  if (failed) { notify(`Could not open ${file.path} as a brush library:\n${failed.message}`); return; }
  if (!brushes.length) { flash(`${baseName(file.path)} holds no brushes this app can draw.`); return; }
  showLibrary(baseName(file.path), brushes);
}

// Copies library brushes into the document's brushes, one undo step. A brush
// whose id the document already uses for something else gets a new id; one
// already there unchanged is left. Resolves the copies, as in the document.
export function addToDocument(list) {
  const have = brushList();
  const out = [], adding = [];
  for (const b of list) {
    const same = have.find((x) => x.id === b.id);
    if (same && JSON.stringify(same) === JSON.stringify(b)) { out.push(same); continue; }
    const copy = cleanBrush(same ? { ...structuredClone(b), id: newBrushId() } : structuredClone(b));
    if (copy) { adding.push(copy); out.push(copy); }
  }
  if (adding.length) saveBrushes(adding);
  return out;
}

export function showLibrary(title, brushes) {
  const el = document.createElement('div');
  el.className = 'brush-library';
  el.style.left = `${Math.max(20, window.innerWidth - 640 - open.size * 24)}px`;
  el.style.top = `${120 + open.size * 24}px`;
  el.innerHTML = `<div class="bl-head"><span class="bl-title">${esc(title)}</span><button class="bl-close" title="Close">×</button></div>
    <div class="bl-list">${brushes.map((b, i) => `<div class="br-row" data-i="${i}" title="${esc(`${b.name} (${KIND_NAMES[b.kind]})`)}">${thumb(b)}<span class="br-name">${esc(b.name)}</span></div>`).join('')}</div>
    <div class="bl-foot"><span class="bl-count">${brushes.length} brush${brushes.length === 1 ? '' : 'es'}</span><button class="bl-add">Add to Brushes</button></div>`;
  document.body.append(el);
  open.add(el);
  const rows = [...el.querySelectorAll('.br-row')];
  const picked = new Set();
  let last = null;
  const show = () => rows.forEach((r, i) => r.classList.toggle('on', picked.has(i)));
  el.querySelector('.bl-list').addEventListener('click', (e) => {
    const row = e.target.closest('.br-row');
    if (!row) return;
    const i = +row.dataset.i;
    if (e.shiftKey && last !== null) { for (let k = Math.min(last, i); k <= Math.max(last, i); k++) picked.add(k); show(); return; }
    if (e.ctrlKey || e.metaKey) { if (picked.has(i)) picked.delete(i); else picked.add(i); last = i; show(); return; }
    picked.clear(); picked.add(i); last = i; show();
    const [b] = addToDocument([brushes[i]]);
    if (!b) return;
    setCurrent(b.id);
    if (brushedSelection().length) applyBrush(b);
    renderPanels();
    flash(`${b.name} is in the Brushes panel.`);
  });
  el.querySelector('.bl-add').addEventListener('click', () => {
    const list = picked.size ? [...picked].sort((a, b) => a - b).map((i) => brushes[i]) : brushes;
    const added = addToDocument(list);
    renderPanels();
    flash(`${added.length} brush${added.length === 1 ? '' : 'es'} in the Brushes panel.`);
  });
  const close = () => { el.remove(); open.delete(el); };
  el.querySelector('.bl-close').addEventListener('click', close);
  // Dragged by its title bar.
  el.querySelector('.bl-head').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (m) => {
      el.style.left = `${Math.min(window.innerWidth - 60, Math.max(0, m.clientX - dx))}px`;
      el.style.top = `${Math.min(window.innerHeight - 30, Math.max(0, m.clientY - dy))}px`;
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  return el;
}

// A library copies into whichever document is in front.
export function closeLibraries() { for (const el of open) el.remove(); open.clear(); }
