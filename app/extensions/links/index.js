// Illustrator's Links panel (Window > Links): every picture in the document,
// top of the stacking first, with its name, its size in pixels, its effective
// resolution at its current scale (pixels across / points across x 72) and
// that it is embedded (every picture is: assets hold them as data URLs, even
// those an .ai linked to, which were read in when it opened).
//
// Go To Link selects the picture and centres the view on it. Relink… reads a
// chosen file the way Place does (formats.js readers, purpose 'place': a
// picture, or the picture a PSD or other file gives) and puts its first
// picture in the old one's frame: same placement and turn, fitted inside
// keeping its proportions, one undo step.
//
// Pixel sizes come from decoding each picture once (by asset ref), only while
// the panel is open.

import { ed, changed, checkpoint, select, flash } from '/js/editor.js';
import { assets, addAsset, eachObject } from '/js/doc.js';
import { bounds, applyMatrix, multiply, mapNodes, rectNodes } from '/js/geometry.js';
import { toScreen } from '/js/view.js';
import { readersFor, readWith, baseName } from '/js/formats.js';
import { isOpen } from '/js/dock.js';
import { notify } from '/js/dialog.js';
import { esc, part, icon16 } from '/js/fields.js';

const ICON = '<path d="M10.5 13.5l3-3"/><path d="M9 11l-2.5 2.5a2.5 2.5 0 0 0 3.5 3.5L12.5 14.5M15 13l2.5-2.5a2.5 2.5 0 0 0-3.5-3.5L11.5 9.5"/>';
let root = null, picked = null, html = '';

// ---------- the pictures ----------

const pictures = () => [...eachObject(ed.doc)].filter(([o]) => o.image && assets.has(o.image.ref)).map(([o, layer]) => ({ o, layer })).reverse();

// A data URL as a Blob (the page may not fetch data: URLs).
function blobOf(url) {
  const [head, data] = url.split(',');
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: head.slice(5).split(';')[0] });
}

// Each picture's blob URL and pixel size, by ref, made once.
const decoded = new Map();   // ref -> { url, w, h } | 'busy'
function sizeOf(ref) {
  const hit = decoded.get(ref);
  if (hit && hit !== 'busy') return hit;
  if (!hit) {
    decoded.set(ref, 'busy');
    (async () => {
      try {
        const blob = blobOf(assets.get(ref));
        const url = URL.createObjectURL(blob), img = new Image();
        img.src = url;
        await img.decode();
        decoded.set(ref, { url, w: img.naturalWidth, h: img.naturalHeight });
      } catch { decoded.set(ref, { url: '', w: 0, h: 0 }); }
      render();
    })();
  }
  return null;
}

// The frame's size in points: the lengths of the matrix's two axes.
const frameOf = (m) => ({ w: Math.hypot(m[0], m[1]), h: Math.hypot(m[2], m[3]) });
const ppiOf = (o, px) => { const f = frameOf(o.image.m); return f.w > 0 ? Math.round((px.w * 72) / f.w) : 0; };

// ---------- commands ----------

const target = () => pictures().find(({ o }) => o.id === picked)?.o || pictures().find(({ o }) => ed.selection.has(o.id))?.o || null;

function goTo(o = target()) {
  if (!o) { flash('Pick a picture in the Links panel.'); return; }
  picked = o.id;
  select([o.id]);
  const b = bounds(o), r = document.getElementById('canvas').getBoundingClientRect();
  if (b) {
    ed.view.x = ed.view.y = 0;
    const s = toScreen(b.x + b.w / 2, b.y + b.h / 2);
    ed.view.x = r.width / 2 - s.x;
    ed.view.y = r.height / 2 - s.y;
  }
  changed('selection');
}

async function relink(o = target()) {
  if (!o) { flash('Pick a picture in the Links panel.'); return; }
  const id = o.id;
  let url = null;
  try {
    const r = await window.bridge.openFile('place');
    if (!r) return;
    const readers = readersFor(r.path, r.bytes, 'place');
    if (readers === 'doc') throw new Error('Pick a picture, not a document.');
    const art = await readWith(readers, r.path, r.bytes, { purpose: 'place', readLinked: window.bridge.readLinked, report: async () => {} });
    const pic = art?.layers.flatMap((l) => l.objects).find((x) => x.image);
    if (!pic || !assets.has(pic.image.ref)) throw new Error('There is no picture in it.');
    url = { ref: pic.image.ref, name: baseName(r.path) };
  } catch (err) {
    notify(`Could not relink the picture:\n${err.message}`);
    return;
  }
  const now = [...eachObject(ed.doc)].find(([x]) => x.id === id)?.[0];
  if (!now) return;
  // The new picture's pixel size: its unit square is stretched over it.
  const img = new Image();
  img.src = assets.get(url.ref);
  try { await img.decode(); } catch { notify('Could not relink the picture:\nIt could not be read.'); return; }
  const a = img.naturalWidth / Math.max(1, img.naturalHeight), f = frameOf(now.image.m);
  let sx = 1, sy = 1;
  if (f.w / Math.max(1e-9, f.h) > a) sx = (f.h * a) / f.w; else sy = f.w / a / Math.max(1e-9, f.h);
  const m = multiply(now.image.m, [sx, 0, 0, sy, (1 - sx) / 2, (1 - sy) / 2]);
  checkpoint();
  now.image = { ref: addAsset(assets.get(url.ref)), m };
  now.nodes = mapNodes(rectNodes(0, 0, 1, 1), applyMatrix(m));
  now.name = url.name;
  delete now.trace;   // a tracing of the old picture no longer fits
  picked = id;
  changed();
}

// ---------- the panel ----------

const GOTO = icon16('<circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/>');
const RELINK = icon16('<path d="M9 7L7 9"/><path d="M6 8L4.5 9.5a1.8 1.8 0 0 0 2.5 2.5L8.5 10.5M10 8l1.5-1.5a1.8 1.8 0 0 0-2.5-2.5L7.5 5.5"/>');

function mount(el) {
  root = el;
  html = '';
  el.classList.add('links-panel');
  el.innerHTML = `<div class="lk-list" data-k="list"></div><div class="lk-detail" data-k="detail"></div>
    <div class="lk-foot"><span class="grow"></span><button class="ic" data-k="relink" title="Relink…">${RELINK}</button><button class="ic" data-k="goto" title="Go To Link">${GOTO}</button></div>`;
  const list = part(el, 'list');
  list.addEventListener('click', (e) => { const id = e.target.closest('[data-id]')?.dataset.id; if (id) { picked = id; render(); } });
  list.addEventListener('dblclick', (e) => { const id = e.target.closest('[data-id]')?.dataset.id; const o = id && pictures().find((p) => p.o.id === id)?.o; if (o) goTo(o); });
  part(el, 'goto').addEventListener('click', () => goTo());
  part(el, 'relink').addEventListener('click', () => relink());
  render();
}

function render() {
  if (!root?.isConnected || !isOpen('links')) return;
  const list = pictures(), on = target()?.id;
  const rows = list.map(({ o }) => {
    const px = sizeOf(o.image.ref);
    const info = px ? `${px.w} × ${px.h} px · ${ppiOf(o, px)} ppi` : '…';
    return `<div class="lk-row${o.id === on ? ' active' : ''}" data-id="${esc(o.id)}" title="${esc(o.name || 'Picture')}">
      ${px?.url ? `<img src="${px.url}" alt="">` : '<span></span>'}<span class="lk-name">${esc(o.name || 'Picture')}</span><span class="lk-info">${info}</span></div>`;
  }).join('');
  const next = rows || '<div class="lk-empty">No pictures</div>';
  if (next !== html) { part(root, 'list').innerHTML = next; html = next; }
  const o = list.find((p) => p.o.id === on)?.o, px = o && sizeOf(o.image.ref), f = o && frameOf(o.image.m);
  part(root, 'detail').textContent = o
    ? `${o.name || 'Picture'}: ${px ? `${px.w} × ${px.h} px, ` : ''}${Math.round(f.w * 100) / 100} × ${Math.round(f.h * 100) / 100} pt${px ? `, ${ppiOf(o, px)} ppi` : ''}, Embedded`
    : `${list.length} picture${list.length === 1 ? '' : 's'}`;
}

const menu = () => [
  ['Go To Link', target() ? () => goTo() : null],
  ['Relink…', target() ? () => relink() : null],
];

export function activate(api) {
  api.css('links.css');
  api.panels.add({ id: 'links', name: 'Links', label: '&Links', icon: ICON, group: 'layers', mount, render, menu });
  api.commands.add('links.relink', () => relink(), { label: 'Relink…', dialog: true });
  api.onChange((kinds) => { if (kinds.has('selection')) render(); });
  api.onDispose(() => { for (const v of decoded.values()) if (v?.url) URL.revokeObjectURL(v.url); decoded.clear(); root = null; });
}
