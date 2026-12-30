// The small pictures in the Layers panel: each row's own artwork, on a grey that
// shows both black and white. A picture is drawn when its row comes into sight
// and kept; after a change only the rows in sight are looked at again, once
// things have been still for a moment, and drawn again if they came out
// different. Pictures in artwork are drawn from small copies, and past MANY
// objects as blocks, so a book's layers cost no more than a drawing's.

import { ed, onChange } from './editor.js';
import { assets } from './doc.js';
import { bounds, unionBounds } from './geometry.js';
import { toSVG, withImages } from './markup.js';
import { svgImage, blobUrl } from './raster.js';

const SIZE = 44, MANY = 250, QUIET = 350, KEEP = 1500;
const kept = new Map();    // row key -> { canvas, was, at }: what it was drawn from, and the turn it was last looked at
const small = new Map();   // picture -> { url, copy }: a copy at most 64 px
let rows = new Map();      // row key -> its objects, as last listed
let list = null, watch = null, timer = 0, busy = false, turn = 1;
const seen = new Set();    // the slots in sight
let stale = false;         // the artwork has changed since the pictures were last looked at
onChange((kinds) => { if (kinds.has('doc')) stale = true; });

async function smallCopy(ref) {
  const url = assets.get(ref), hit = small.get(ref);
  if (!url || hit?.url === url) return;
  small.set(ref, { url, copy: '' });
  const m = /^data:([^;,]+);base64,/.exec(url);
  if (!m) { small.get(ref).copy = url; return; }
  try {
    const text = atob(url.slice(m[0].length)), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([bytes], { type: m[1] }), { resizeWidth: 64, resizeHeight: 64, resizeQuality: 'medium' });
    const c = new OffscreenCanvas(64, 64);
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    small.get(ref).copy = await blobUrl(await c.convertToBlob());
  } catch { /* a picture that can't be read stays empty */ }
}

const cut = (b, c) => {
  const x = Math.max(b.x, c.x), y = Math.max(b.y, c.y), w = Math.min(b.x + b.w, c.x + c.w) - x, h = Math.min(b.y + b.h, c.y + c.h) - y;
  return w < 0 || h < 0 ? null : { x, y, w, h };
};
// What the artwork takes up, with its strokes, inside its clipping paths.
function boxOf(objs) {
  const clips = new Map();
  if (objs.length > 1) for (const o of objs) if (o.clip && o.groups?.length) { const b = bounds(o); if (b) clips.set(o.groups.at(-1), b); }
  const boxes = [];
  for (const o of objs) {
    if (objs.length > 1 && (o.clip || o.mask)) continue;
    let b = bounds(o);
    if (!b) continue;
    const s = o.stroke && o.stroke !== 'none' ? (o.strokeWidth || 0) / 2 : 0;
    b = { x: b.x - s, y: b.y - s, w: b.w + 2 * s, h: b.h + 2 * s };
    for (const g of o.groups || []) if (b && clips.has(g)) b = cut(b, clips.get(g));
    if (b) boxes.push(b);
  }
  return unionBounds(boxes);
}

const flat = (paint) => (paint?.stops ? paint.stops[Math.floor(paint.stops.length / 2)]?.[1] : paint);

// { was, svg } or { was, blocks }, for objs; null when there is nothing to see.
function plan(objs) {
  const some = objs.length > MANY ? objs.filter((o, i) => o.clip || i % Math.ceil(objs.length / 1500) === 0) : objs;
  const b = some.length ? boxOf(some) : null;
  if (!b) return null;
  const side = Math.max(b.w, b.h, 0.5) * 1.12, box = { x: b.x + b.w / 2 - side / 2, y: b.y + b.h / 2 - side / 2, width: side, height: side };
  if (objs.length > MANY) {
    const blocks = [];
    for (const o of some) {
      const k = o.clip || o.mask ? null : bounds(o), paint = o.image ? '#8a93a0' : flat(o.fill) !== 'none' ? flat(o.fill) : flat(o.stroke);
      if (k && paint && paint !== 'none') blocks.push([k.x, k.y, k.w, k.h, paint]);
    }
    return { was: JSON.stringify([box, blocks]), box, blocks };
  }
  // Hidden artwork is shown, a clipping path as its outline, and a line too thin to see a little thicker.
  const thin = side / 26, one = objs.length === 1;
  const shown = objs.map((o) => {
    if (one && (o.clip || o.mask)) return { ...o, clip: undefined, mask: undefined, groups: undefined, visible: true, opacity: 1, fill: 'none', stroke: '#555555', strokeWidth: thin };
    const line = o.fill === 'none' && o.stroke !== 'none' && !o.text && !o.image && o.strokeWidth < thin && !o.ext;
    return o.visible && !line && !one ? o : { ...o, visible: true, ...(line && { strokeWidth: thin }), ...(one && { groups: undefined }) };
  });
  const doc = { ...ed.doc, layers: [{ id: 'thumb', name: 'thumb', visible: true, locked: false, objects: shown }] };
  const svg = withImages((ref) => small.get(ref)?.copy || '', () => toSVG(doc, { board: box, size: `width="${SIZE}" height="${SIZE}"`, alone: true }));
  return { was: svg, svg };
}

async function draw(key, objs) {
  if (objs.length <= MANY) for (const ref of new Set(objs.filter((o) => o.image).map((o) => o.image.ref))) await smallCopy(ref);
  const p = plan(objs), old = kept.get(key);
  if (old && old.was === (p?.was ?? '')) { old.at = turn; return; }
  const canvas = old?.canvas || Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const c = canvas.getContext('2d');
  const img = p?.svg ? await svgImage(p.svg) : null;
  c.clearRect(0, 0, SIZE, SIZE);
  if (img) c.drawImage(img, 0, 0, SIZE, SIZE);
  else if (p) {
    const k = SIZE / p.box.width;
    for (const [x, y, w, h, paint] of p.blocks) { c.fillStyle = paint; c.fillRect((x - p.box.x) * k, (y - p.box.y) * k, Math.max(1, w * k), Math.max(1, h * k)); }
  }
  kept.delete(key);
  kept.set(key, { canvas, was: p?.was ?? '', at: turn });
  if (kept.size > KEEP) for (const k of kept.keys()) { if (kept.size <= KEEP) break; if (!rows.has(k)) kept.delete(k); }
  for (const slot of seen) if (slot.dataset.thumb === key && slot.firstChild !== canvas) slot.replaceChildren(canvas);
}

async function work() {
  if (busy) return;
  busy = true;
  if (stale) { turn++; stale = false; }
  try {
    for (const slot of [...seen].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1)) {
      if (ed.ui.dragging) { later(); break; }
      const objs = slot.isConnected && rows.get(slot.dataset.thumb);
      if (!objs || kept.get(slot.dataset.thumb)?.at === turn) continue;
      if (stale) { later(); break; }
      try { await draw(slot.dataset.thumb, objs); } catch (err) { console.error('A layer\'s picture:', err); kept.set(slot.dataset.thumb, { canvas: document.createElement('canvas'), was: null, at: turn }); }
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally { busy = false; }
}
function later(ms = QUIET) {
  clearTimeout(timer);
  timer = setTimeout(work, ms);
}

// The rows are drawn: fills what is known, and draws the rest as it is seen.
// now: Map(row key -> its objects), the key being the slot's data-thumb.
export function showThumbs(el, now) {
  rows = now;
  if (list !== el) {
    list = el;
    watch?.disconnect();
    watch = new IntersectionObserver((entries) => {
      let some = false;
      for (const e of entries) { if (e.isIntersecting) { seen.add(e.target); some = true; } else seen.delete(e.target); }
      if (some) later(20);
    }, { root: el, rootMargin: '60px' });
  }
  watch.disconnect();
  seen.clear();
  for (const slot of el.querySelectorAll('[data-thumb]')) {
    const hit = kept.get(slot.dataset.thumb);
    if (hit) slot.append(hit.canvas);
    watch.observe(slot);
  }
}
// The same rows, but the artwork may have changed.
export function freshThumbs(now) { rows = now; if (stale) later(); }
