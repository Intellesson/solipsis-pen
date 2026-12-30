// Draws the document into the canvas SVG, and the editing overlay
// (selection box, anchors, handles, marquee, pen preview) on top of it.

import { ed, selectedObjects, selectionBounds, inIsolation, insideClip, keyObjects } from './editor.js';
import { withoutShades } from './shades.js';
import { findObject, isEditable, groupTree, groupLooks, isLive } from './doc.js';
import { pathData, bounds } from './geometry.js';
import { objectMarkup, clipOf, clipDef, masksOf, maskDef, groupAttrs, groupWrap, withImages, treeMarkup, artClipsOf, onlyDef, clippedMarkup } from './markup.js';
import { repeatOf, partsOf, flatten, copies, copiesMarkup } from './repeat.js';
import {
  envelopeOf, partsOf as envelopeParts, distorted, splitEnvelopes, outlineD, hiddenByEnvelope,
} from './envelope.js';
import { toScreen } from './view.js';
import { cornerAt } from './tools/curvature.js';
import { shownHandles } from './tools/pathedit.js';
import { baselineD } from './type.js';
import { widthOverlay } from './tools/width.js';
import { inkOverlay } from './overlay-ink.js';
import { freeWidget } from './tools/free.js';
import { hasProfile } from './width.js';
import { fancyStroke } from './strokes.js';
import { blendOf, blendSteps, blendable } from './blend.js';
import { assets } from './doc.js';
import { modeOf, boardsShown, labels, boardTitle } from './boards.js';
import { tilingOf } from './print.js';
import { overlays, canvasLayers } from './registry.js';

// An extension's drawing that throws is reported once, not every frame.
const reported = new Set();
function failed(what, err) {
  if (reported.has(what)) return;
  reported.add(what);
  console.error(`${what} failed to draw:`, err);
}

const $ = (id) => document.getElementById(id);
const crisp = (v) => Math.round(v) + 0.5;
const escapeText = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const ANCHOR = 5;   // anchor square size, screen px
const HANDLE = 6;   // bounding-box handle size, screen px
const MAX_ANCHORS = 4000;   // past this many, only outlines are drawn

// Bounding-box handles of doc-space bounds b, in screen coordinates.
export function bboxHandles(b) {
  const at = (k, fx, fy) => ({ k, ...toScreen(b.x + b.w * fx, b.y + b.h * fy) });
  return [
    at('nw', 0, 0), at('n', 0.5, 0), at('ne', 1, 0), at('e', 1, 0.5),
    at('se', 1, 1), at('s', 0.5, 1), at('sw', 0, 1), at('w', 0, 0.5),
  ];
}

// A box in document space drawn on the screen: a crisp rectangle, or its four
// corners when the view is turned (Rotate View). pad is in screen px.
function screenBox(cls, x, y, w, h, pad = 0) {
  if (ed.view.angle) {
    const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => { const s = toScreen(px, py); return `${s.x},${s.y}`; });
    return `<polygon class="${cls}" points="${pts.join(' ')}"/>`;
  }
  const p0 = toScreen(x, y), p1 = toScreen(x + w, y + h);
  return `<rect class="${cls}" x="${crisp(p0.x) - pad}" y="${crisp(p0.y) - pad}" width="${Math.round(p1.x - p0.x) + pad * 2}" height="${Math.round(p1.y - p0.y) + pad * 2}"/>`;
}

// Pictures on the canvas are blob: URLs, made once per picture. With the data
// URLs themselves, every copy of a picture put megabytes of text through the
// parser (and through the markup comparisons below) on every render. Exports
// keep the data URLs (markup.js).
const screenUrls = new Map();   // ref -> { url, blob }
// Lets go of the screen copies of pictures for which keep(ref) is false (a
// tab that let its document go, tabs.js).
export function forgetScreenUrls(keep) {
  for (const [ref, hit] of screenUrls) {
    if (keep(ref)) continue;
    URL.revokeObjectURL(hit.blob);
    screenUrls.delete(ref);
  }
}
export function screenUrl(ref) {
  const url = assets.get(ref), hit = screenUrls.get(ref);
  if (!url || hit?.url === url) return hit?.blob ?? url;
  const m = /^data:([^;,]+);base64,/.exec(url);
  if (!m) return url;
  const bytes = fromBase64(url.slice(m[0].length));
  if (hit) URL.revokeObjectURL(hit.blob);
  const blob = URL.createObjectURL(new Blob([bytes], { type: m[1] }));
  screenUrls.set(ref, { url, blob });
  return blob;
}

const fromBase64 = Uint8Array.fromBase64 || ((s) => {
  const bin = atob(s), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
});

let shownBoards = '', shownView = '', shownSide = null, shownParents = '', shownParentImages = '';

// A document mode may have the canvas show only a band of the document (a page
// layout shows its pages or its overflow, never both): the rest is clipped
// away, which also keeps it from being clicked.
// clip() gives a band { x, width }, or { rects: [[x, y, w, h], …] } to show
// only those boxes (Hide Page Overflow: nothing past the pages' edges).
function renderSide() {
  const band = modeOf()?.clip?.() || null;
  const side = !band ? '' : band.rects ? JSON.stringify(band.rects) : `${band.x} ${band.width}`;
  if (side !== shownSide) {
    const clip = $('side-clip');
    if (band?.rects) {
      clip.innerHTML = band.rects.map(([x, y, w, h]) => `<rect x="${+x}" y="${+y}" width="${+w}" height="${+h}"/>`).join('');
      $('viewport').setAttribute('clip-path', 'url(#side-clip)');
    } else if (band) {
      clip.innerHTML = `<rect id="side-rect" x="${+band.x}" y="-10000000" width="${+band.width}" height="20000000"/>`;
      $('viewport').setAttribute('clip-path', 'url(#side-clip)');
    } else $('viewport').removeAttribute('clip-path');
    shownSide = side;
  }
}

// What the document's mode draws under the artwork: a page layout's parent
// pages, on the pages that use them.
function renderParents() {
  const { images, html } = modeOf()?.canvasUnder?.() || { images: [], html: '' };
  const key = images.map(([id, ref]) => id + ref).join();
  if (key !== shownParentImages) {
    $('parent-images').innerHTML = images.map(([id, ref]) => `<image id="${id}" href="${screenUrl(ref) || ''}" width="1" height="1" preserveAspectRatio="none"/>`).join('');
    shownParentImages = key;
  }
  if (html !== shownParents) $('parent-art').innerHTML = shownParents = html;
}

// The canvas layers extensions draw over the artwork (api.render.layer): a
// <g id="<layer id>" data-layer> each, in #canvas-layers, holding one <g> per
// item, rewritten only when its markup changes. Only the Selection tool can
// pick them (the items' data-pick elements), and it hands them its gestures
// (tools/select.js). A layer that is live() is drawn every frame (while
// something on it is being dragged).
let layerViews = new Map();   // id -> { el, items: Map(key -> { el, html }), pickable, live }
function drawLayer(st, layer, id) {
  let list = [];
  try { list = layer.items?.() || []; } catch (err) { failed(`The ${id} canvas layer`, err); }
  const next = new Map();
  for (const { key, html } of list) {
    let e = st.items.get(key);
    if (!e) e = { el: document.createElementNS(SVG_NS, 'g'), html: null };
    if (e.html !== html) { e.el.innerHTML = html; e.html = html; }
    next.set(key, e);
  }
  fill(st.el, [...next.values()].map((e) => e.el));
  st.items = next;
}
function drawLayers(redraw) {
  const host = $('canvas-layers'), entries = canvasLayers.entries(), ids = new Set(entries.map(([id]) => id));
  for (const [id, st] of layerViews) if (!ids.has(id)) { st.el.remove(); layerViews.delete(id); }
  const selecting = ed.tool === 'select' && !ed.ui.temp && !ed.outline;
  for (const [id, layer] of entries) {
    let st = layerViews.get(id), fresh = false;
    if (!st) {
      const el = document.createElementNS(SVG_NS, 'g');
      el.id = id;
      el.dataset.layer = id;
      el.setAttribute('pointer-events', 'none');
      layerViews.set(id, st = { el, items: new Map(), pickable: false, live: false });
      fresh = true;
    }
    if (st.el.parentNode !== host) host.append(st.el);
    let pickable = selecting, live = false;
    try {
      pickable = selecting && !!layer.gesture && (layer.pickable?.() ?? true);
      live = !!layer.live?.();
    } catch (err) { failed(`The ${id} canvas layer`, err); }
    if (pickable !== st.pickable) st.el.setAttribute('pointer-events', (st.pickable = pickable) ? 'auto' : 'none');
    if (redraw === true || fresh || live || st.live) withImages(screenUrl, () => drawLayer(st, layer, id));
    st.live = live;
  }
}

// kinds says what changed; the artwork itself is redrawn only when it might have.
export function renderCanvas(kinds) {
  const v = ed.view;
  const view = `translate(${v.x} ${v.y}) scale(${v.zoom})${v.angle ? ` rotate(${(v.angle * 180) / Math.PI})` : ''}`;
  if (view !== shownView) for (const id of ['viewport', 'overlay-view']) $(id).setAttribute('transform', view);
  shownView = view;
  const boards = ed.doc.artboards.map((b) => `<rect class="artboard${b.parent ? ' parent' : b.overflow ? ' spare' : ''}" x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"/>`).join('');
  if (boards !== shownBoards) $('artboards').innerHTML = shownBoards = boards;
  renderSide();
  const redraw = !kinds || kinds.has('doc') || kinds.has('style');
  if (redraw && !held) {
    selectedPaths = new Map();
    withImages(screenUrl, () => {
      renderParents();
      renderContent();
    });
    dressNew();
  }
  if (!held) drawLayers(redraw);
  if (redraw || kinds.has('selection')) renderOutlines();
  renderOverlay();
  inkOverlay(elements.size > BIG);
  showCursor(ed.ui.space ? 'grab' : ed.ui.cursor);
  $('status-zoom').textContent = `${Math.round(v.zoom * 1000) / 10}%`;
}

// The pointer's shape. Artwork takes it from what it is in, so changing it on
// anything around the artwork has every element of the drawing restyled (0.4 s
// at each change of tool in a book). So #viewport's own never changes
// (styles.css): the piece under the pointer wears the cursor at once, and the
// other pieces that can be clicked are given the tool's own a few at a time.
const under = { el: null, worn: null };
let restCursor = null, restTool = null, cursorNow = '';
const wear = (el, cursor) => { if (el.worn !== cursor) el.style.cursor = el.worn = cursor; };
function wearCursor() {
  const art = under.el && under.el !== $('canvas') && $('viewport').contains(under.el) && !under.el.firstElementChild ? under.el : null;
  if (under.worn && under.worn !== art) wear(under.worn, under.worn.dataset.id ? restCursor : '');
  under.worn = art;
  if (art) wear(art, cursorNow);
}
const DRESS = 300;   // pieces a frame
let pieces = null, dressed = 0, dressing = 0, soon = 0;
function dress() {
  dressing = 0;
  pieces ||= $('content').querySelectorAll('[data-id]');
  for (let n = 0; dressed < pieces.length && n < DRESS; dressed++) {
    const el = pieces[dressed];
    if (el.worn === restCursor || el === under.worn) continue;
    wear(el, restCursor);
    n++;
  }
  if (dressed < pieces.length) dressing = requestAnimationFrame(dress);
  else pieces = null;
}
function dressAll() {
  pieces = null;
  dressed = 0;
  dressing ||= requestAnimationFrame(dress);
}
// Pieces drawn since: once the drawing rests, so a drag isn't held up.
function dressNew() {
  clearTimeout(soon);
  soon = setTimeout(dressAll, 120);
}
function showCursor(cursor = '') {
  if (restTool !== ed.tool) {
    restTool = ed.tool;
    if (restCursor !== ed.ui.cursor) {
      restCursor = ed.ui.cursor;
      for (const el of $('viewport').children) if (el.id !== 'content' && el.id !== 'parents') el.style.cursor = restCursor;
      dressAll();
    }
  }
  if (cursorNow !== cursor) $('canvas').style.cursor = cursorNow = cursor;
  wearCursor();
}
$('canvas').addEventListener('pointermove', (e) => { if (e.target !== under.el) { under.el = e.target; wearCursor(); } }, true);

// ---------- artwork ----------

// A drawing of more pieces than this has its overlay drawn on a canvas
// element (overlay-ink.js).
const BIG = 3000;

// Path data is kept per object while its node list stays the same one. The
// tools may edit a selected path's nodes in place, so those are redone
// whenever the artwork is.
const dCache = new WeakMap();
let selectedPaths = new Map();
function pathOf(obj) {
  if (ed.selection.has(obj.id)) {
    dCache.delete(obj);
    if (!selectedPaths.has(obj)) selectedPaths.set(obj, pathData(obj));
    return selectedPaths.get(obj);
  }
  const hit = dCache.get(obj);
  if (hit?.nodes === obj.nodes && hit.subs === obj.subs && hit.closed === obj.closed) return hit.d;
  const d = pathData(obj);
  dCache.set(obj, { nodes: obj.nodes, subs: obj.subs, closed: obj.closed, d });
  return d;
}

// One <g> per object and per group, reused between renders while its markup
// is unchanged, so editing one shape in a big drawing stays quick.
const SVG_NS = 'http://www.w3.org/2000/svg';
let elements = new Map();   // key -> { el, html }
let held = false;           // while drawArtwork() is drawing in slices
let deadline = Infinity;    // when drawArtwork()'s current slice should end
let visited = 0;            // objects drawArtwork() has been through
const SLICE = 40;           // ms of drawing between breaths

const OUTLINE = 'fill="none" stroke="#000" stroke-width="1" vector-effect="non-scaling-stroke" pointer-events="none"';

// area: where it may show (markup.js artClipsOf()), and be clicked.
function objectHtml(obj, pickable, area = null, d = pathOf(obj)) {
  // A painted stroke can be clicked anywhere on it. The invisible hit path
  // adds the fill, plus a stroke 8 screen px wide for thin and unpainted outlines.
  const stroked = !ed.outline && !obj.image && obj.stroke !== 'none' && obj.strokeWidth > 0;
  // A variable width stroke is a filled outline, so it is hit where painted.
  const own = pickable && stroked ? ` data-id="${obj.id}" pointer-events="${hasProfile(obj) || fancyStroke(obj) ? 'visiblePainted' : 'stroke'}"` : ' pointer-events="none"';
  let html = '';
  if (ed.outline) html = `<path d="${d}" ${OUTLINE}/>`;
  else if (!obj.clip) html = area ? clippedMarkup(obj, d, own, null, area, `only-${obj.id}`) : objectMarkup(obj, d, own);
  if (pickable) {
    const filled = !ed.outline && !obj.clip && (obj.image || obj.fill !== 'none');
    const inside = filled || (obj.text && !ed.outline);
    const hit = `<path data-id="${obj.id}" d="${d}"${obj.rule ? ` fill-rule="${obj.rule}"` : ''} fill="${inside ? 'transparent' : 'none'}" stroke="transparent" stroke-width="8"${obj.nodes.length === 1 ? ' stroke-linecap="round"' : ''} vector-effect="non-scaling-stroke"/>`;
    html += area ? `<g clip-path="url(#only-${obj.id})">${hit}</g>` : hit;
  }
  return html;
}

// A plain path's markup is compared without its path data, which is long and
// known by being the same string: HOLE stands for it.
const HOLE = '\u0001';
const plainPath = (o) => !o.ext && !o.text && !o.image && !o.mesh && !o.widths && !hasProfile(o) && !fancyStroke(o);

// Puts children into parent in order, moving and removing only what differs.
function fill(parent, children) {
  let at = parent.firstChild;
  for (const c of children) {
    if (c === at) at = at.nextSibling;
    else parent.insertBefore(c, at);
  }
  while (at) { const n = at.nextSibling; at.remove(); at = n; }
}

// Makes draw(items, locked, into), a generator that returns the elements of
// items (records them in next). Given into, the element items go in, each is
// put there as soon as it is made, and it yields once the slice's time is up.
const NONE = Object.freeze({});
function pass(next) {
  const clips = ed.outline ? null : artClipsOf(ed.doc);
  // A blend's steps go just in front of the key they start from. Clicking
  // one picks the blend.
  const withSteps = (it, kids, locked) => {
    const spec = !ed.outline && blendOf(it.group);
    if (!spec) return kids;
    const keys = it.items.filter(blendable), out = [];
    for (const el of kids) {
      out.push(el);
      const k = keys.findIndex((o) => next.get(o.id)?.el === el);
      if (k < 0 || k === keys.length - 1) continue;
      const pick = !locked && !keys[k].locked && inIsolation(keys[k]) ? ` data-id="${keys[k].id}"` : ' pointer-events="none"';
      const html = blendSteps(keys[k], keys[k + 1], spec).map((o) => objectMarkup(o, pathData(o), pick)).join('');
      out.push(element(`s:${it.group}:${keys[k].id}`, html));
    }
    return out;
  };
  // A repeat's copies go after its source, inside its group. Clicking one
  // picks the repeat, as clicking its source does.
  const withCopies = (it, kids, locked, spec, parts) => {
    if (!parts) return kids;
    const flat = flatten(parts.source), first = flat[0];
    const pick = first && !locked && !first.locked && inIsolation(first) ? ` data-id="${first.id}"` : ' pointer-events="none"';
    const body = ed.outline
      ? flat.filter((o) => o.visible && o.nodes.length).map((o) => `<path d="${pathOf(o)}" ${OUTLINE}/>`).join('')
      : treeMarkup(parts.source);
    return [...kids, element(`r:${it.group}`, copiesMarkup(body, copies(spec, parts.guide, parts.source), pick))];
  };
  const element = (key, html, wears = NONE, d = null) => {
    let e = elements.get(key);
    if (!e) e = { el: document.createElementNS(SVG_NS, 'g'), html: null, d: null, wears: NONE, dim: false };
    if (html !== null && (e.html !== html || e.d !== d)) { e.el.innerHTML = d === null ? html : html.replaceAll(HOLE, d); e.html = html; e.d = d; }
    // Every attribute worn before or now (a wrapper's filter too); no
    // allocation, since this runs for every object on every render.
    for (const k in e.wears) if (!wears[k] && e.wears[k]) e.el.removeAttribute(k);
    for (const k in wears) if (e.wears[k] !== wears[k]) { if (wears[k]) e.el.setAttribute(k, wears[k]); else e.el.removeAttribute(k); }
    e.wears = wears;
    next.set(key, e);
    return e.el;
  };
  const put = (out, into, el) => {
    out.push(el);
    if (into) into.append(el);
  };
  const draw = function* (items, locked, into = null) {
    const out = [];
    for (const it of items) {
      if (it.group) {
        // An envelope draws its contents distorted (keeping their ids, so a
        // click on them picks it), never its guide.
        const env = envelopeOf(it.group), shape = env && envelopeParts(it.items, env);
        const items = shape ? distorted(it.group, env, shape.guide, shape.source) : it.items;
        const clip = clipOf(items), masks = ed.outline ? [] : masksOf(items);
        const id = `clip-${it.group}`, maskId = `mask-${it.group}`;
        const wears = ed.outline ? {} : groupAttrs(it.group, masks.length && maskId);
        const area = clips?.get(it.group), only = area ? `only-${it.group}` : '';
        if ((clip || only) && !ed.outline) wears['clip-path'] = `url(#${clip ? id : only})`;
        // What an extension wraps the group in (render.wrap): a filter, say.
        const wrap = !ed.outline && groupWrap(it.group, items);
        if (wrap) for (const [k, v] of Object.entries(wrap.attrs)) if (/^[a-z][a-z-]*$/.test(k) && v != null && v !== '') wears[k] = String(v);
        const g = element(`g:${it.group}`, null, wears);
        if (wrap?.defs) put(out, into, element(`w:${it.group}`, wrap.defs));
        if (only) put(out, into, element(`o:${it.group}`, onlyDef(area, only)));
        if (clip) put(out, into, element(`c:${it.group}`, clipDef(clip, id, pathOf(clip), only)));
        if (masks.length) {
          put(out, into, element(`m:${it.group}`, maskDef(masks.map((o) => objectMarkup(o, pathOf(o))).join(''), maskId, groupLooks.get(it.group))));
        }
        put(out, into, g);
        // A blend's steps go in once its keys are all there. A repeat draws
        // its source (not its guide), then the copies.
        const blend = !ed.outline && blendOf(it.group);
        const repeat = !blend && !shape && repeatOf(it.group), parts = repeat && partsOf(it.items, repeat);
        const kids = yield* draw(parts ? parts.source : items, locked, into && !blend ? g : null);
        fill(g, withCopies(it, withSteps(it, kids, locked), locked, repeat, parts));
      } else {
        visited++;
        if (it.visible && it.nodes.length && (ed.outline || !it.mask)) {
          const active = inIsolation(it);
          const pick = active && !locked && !it.locked, area = clips?.get(it.id), plain = plainPath(it);
          const el = element(it.id, objectHtml(it, pick, area, plain ? HOLE : undefined), NONE, plain ? pathOf(it) : null);
          const e = next.get(it.id);
          if (e.dim === active) el.style.opacity = active ? '' : '0.35';
          e.dim = !active;
          put(out, into, el);
        }
        if (into && performance.now() > deadline) yield;
      }
    }
    return out;
  };
  return draw;
}

const shownLayers = () => ed.doc.layers.filter((l) => l.visible);

function renderContent() {
  const next = new Map(), draw = pass(next);
  // Without into, draw never yields: it is run straight through.
  const all = (gen) => { for (;;) { const r = gen.next(); if (r.done) return r.value; } };
  fill($('content'), shownLayers().flatMap((l) => all(draw(groupTree(l.objects), l.locked))));
  elements = next;
}

// Forgets the drawn artwork, so the next render makes it all anew.
export function dropArtwork() {
  $('content').replaceChildren();
  elements = new Map();
  selectedPaths = new Map();
}

// A document put aside in its tab (tabs.js) takes its drawn artwork along,
// so showing it again costs a render, as an edit does, not a whole drawing.
export function keepArtwork() {
  const kept = { nodes: [...$('content').childNodes], elements };
  $('content').replaceChildren();
  elements = new Map();
  selectedPaths = new Map();
  return kept;
}
// Puts back what keepArtwork() took (or, given nothing, starts afresh).
export function bringArtwork(kept) {
  if (!kept?.elements) return dropArtwork();
  $('content').replaceChildren(...kept.nodes);
  elements = kept.elements;
  selectedPaths = new Map();
}

// The first drawing of a document, which would lock the window for seconds
// if done in one go. The artwork goes in, bottom to top, in slices of about
// SLICE ms; after each, progress(done, total) (counted in objects) is awaited
// and is where the page gets to draw and answer. Renders meanwhile leave the
// artwork alone. A last ordinary render then finds it all made (and puts
// right anything that changed meanwhile, such as type set late), so what is
// left is exactly what renderContent() makes.
export async function drawArtwork(progress) {
  held = true;
  try {
    dropArtwork();
    withImages(screenUrl, renderParents);
    const layers = shownLayers(), total = layers.reduce((n, l) => n + l.objects.length, 0);
    const content = $('content'), draw = pass(elements);
    visited = 0;
    for (const l of layers) {
      const gen = draw(groupTree(l.objects), l.locked, content);
      for (;;) {
        deadline = performance.now() + SLICE;
        if (withImages(screenUrl, () => gen.next()).done) break;
        await progress(visited, total);
      }
    }
  } finally {
    held = false;
    deadline = Infinity;
  }
  withImages(screenUrl, () => {
    renderParents();
    renderContent();
  });
  drawLayers(true);
  dressNew();
  await progress(visited, visited);
}

// ---------- overlay ----------

function anchorRect(n, selected) {
  const p = toScreen(n.x, n.y), h = ANCHOR / 2;
  return `<rect class="ov-anchor${selected ? ' sel' : ''}" x="${crisp(p.x - h)}" y="${crisp(p.y - h)}" width="${ANCHOR - 1}" height="${ANCHOR - 1}"/>`;
}

// The Curvature tool shows smooth points as circles.
function anchorCircle(n, selected) {
  const p = toScreen(n.x, n.y);
  return `<circle class="ov-anchor${selected ? ' sel' : ''}" cx="${p.x}" cy="${p.y}" r="${ANCHOR / 2}"/>`;
}

function handleMarkup(n, which) {
  const [hx, hy] = which === 'in' ? [n.ix, n.iy] : [n.ox, n.oy];
  if (hx === n.x && hy === n.y) return '';
  const a = toScreen(n.x, n.y), h = toScreen(hx, hy);
  return `<line class="ov-ctrl-line" x1="${a.x}" y1="${a.y}" x2="${h.x}" y2="${h.y}"/><circle class="ov-ctrl" cx="${h.x}" cy="${h.y}" r="3"/>`;
}

const controlHandles = (n) => handleMarkup(n, 'in') + handleMarkup(n, 'out');

// Tools that show anchors (hollow, filled when selected) and editable handles.
const ANCHOR_VIEW = new Set(['direct', 'add', 'delete', 'anchor']);

// The outlines of objs as one path: an envelope shows its edge (and a mesh's
// lines) in place of its contents, unless they are being edited.
function outlinesOf(objs, pathFn) {
  const { plain, envelopes } = splitEnvelopes(objs, ed.doc);
  return plain.map(pathFn).join('') + envelopes.map(({ spec, guide }) => outlineD(spec, guide)).join('');
}

// Type shows its baselines rather than the outlines of its letters.
const shownAs = (pathFn) => (o) => (o.text && baselineD(o)) || pathFn(o);

// The outlines of everything selected, as one path.
let shownOutlines = '';
function renderOutlines() {
  const d = outlinesOf(withoutShades(selectedObjects()), shownAs(pathOf));
  if (d !== shownOutlines) $('overlay-sel').setAttribute('d', shownOutlines = d);
}

function renderOverlay() {
  let doc = '';   // drawn in document space, with non-scaling strokes
  let scr = '';   // drawn in screen space
  const objs = selectedObjects();
  const few = objs.reduce((n, o) => n + (isLive(o) ? 0 : o.nodes.length), 0) <= MAX_ANCHORS;
  // An envelope's contents show their points only while being edited.
  const editable = few ? objs.filter((o) => !isLive(o) && !hiddenByEnvelope(o)) : [];

  let hover = ed.ui.hoverId && !ed.selection.has(ed.ui.hoverId) ? findObject(ed.doc, ed.ui.hoverId) : null;
  if (hover && isEditable(hover.obj, hover.layer)) doc += `<path class="ov-hover" d="${outlinesOf([hover.obj], shownAs(pathData))}"/>`;
  if (hover && hiddenByEnvelope(hover.obj)) hover = null;
  const key = keyObjects();
  if (key) doc += `<path class="ov-key" d="${outlinesOf(withoutShades(key), shownAs(pathOf))}"/>`;

  // Ctrl stands in Direct Selection for the pen tools.
  const tool = ed.ui.temp || ed.tool;
  if (ANCHOR_VIEW.has(tool) || (tool === 'pen' && !ed.ui.penId)) {
    const shown = hover && !isLive(hover.obj) && hover.obj.nodes.length <= MAX_ANCHORS ? [...editable, hover.obj] : editable;
    for (const o of shown) {
      const set = ed.anchors.get(o.id);
      for (const h of shownHandles(o, tool)) scr += handleMarkup(o.nodes[h.idx], h.which);
      o.nodes.forEach((n, i) => { scr += anchorRect(n, set?.has(i)); });
    }
  } else if (tool === 'curvature') {
    const shown = hover && !isLive(hover.obj) && hover.obj.nodes.length <= MAX_ANCHORS ? [...editable, hover.obj] : editable;
    for (const o of shown) {
      const set = ed.anchors.get(o.id);
      o.nodes.forEach((n, i) => { scr += cornerAt(o, i) ? anchorRect(n, set?.has(i)) : anchorCircle(n, set?.has(i)); });
    }
  } else if (tool === 'pen') {
    const pen = findObject(ed.doc, ed.ui.penId)?.obj;
    if (pen) {
      for (const i of ed.ui.penHandles) if (pen.nodes[i]) scr += controlHandles(pen.nodes[i]);
      pen.nodes.forEach((n, i) => { scr += anchorRect(n, i === pen.nodes.length - 1); });
      const p = ed.ui.preview, last = pen.nodes[pen.nodes.length - 1];
      if (p && last) doc += `<path class="ov-preview" d="M${last.x} ${last.y}C${last.ox} ${last.oy} ${p.x} ${p.y} ${p.x} ${p.y}"/>`;
    }
  } else if (tool === 'width') {
    scr += widthOverlay();
  } else if (!ed.ui.caret && tool !== 'touch-type') {
    for (const o of editable) for (const n of o.nodes) scr += anchorRect(n, true);
    const b = tool === 'select' || tool === 'free' ? selectionBounds() : null;
    if (b) {
      scr += screenBox('ov-box', b.x, b.y, b.w, b.h);
      const h = HANDLE / 2;
      for (const k of bboxHandles(b)) {
        scr += `<rect class="ov-handle" x="${crisp(k.x - h)}" y="${crisp(k.y - h)}" width="${HANDLE}" height="${HANDLE}"/>`;
      }
    }
  }

  if (ed.ui.previewD) doc += `<path class="ov-preview" d="${ed.ui.previewD}"/>`;
  if (ed.ui.builder) doc += `<path class="ov-builder${ed.ui.builder.erase ? ' erase' : ''}" d="${ed.ui.builder.d}"/>`;
  // The perspective grid: each plane in its own colour, the working one brighter.
  if (ed.ui.persp) for (const [k, d] of Object.entries(ed.ui.persp.lines)) doc += `<path class="ov-persp ${k}${k === ed.ui.persp.plane ? ' on' : ''}" d="${d}"/>`;
  if (ed.ui.touch) {
    doc += `<path class="ov-touch" d="${ed.ui.touch.d}"/>`;
    for (const g of ed.ui.touch.grips) scr += g.round ? anchorCircle(g, g.sel) : anchorRect(g, g.sel);
  }
  if (ed.ui.ring) doc += `<circle class="ov-ring" cx="${ed.ui.ring.x}" cy="${ed.ui.ring.y}" r="${ed.ui.ring.r}"/>`;
  if (ed.ui.blob) doc += `<path class="ov-blob" stroke="${ed.ui.blob.color}" stroke-width="${ed.ui.blob.size}" d="M${ed.ui.blob.pts.join('L')}"/>`;
  if (ed.ui.eraser) doc += `<path class="ov-eraser" stroke-width="${ed.ui.eraser.size}" d="M${ed.ui.eraser.pts.join('L')}"/>`;
  // Draw Inside: dashed corners round the shape being drawn into.
  const into = ed.drawMode === 'inside' && insideClip();
  if (into) {
    const b = bounds(into), p0 = toScreen(b.x, b.y), p1 = toScreen(b.x + b.w, b.y + b.h), k = 10;
    const [x0, y0, x1, y1] = [p0.x - 4, p0.y - 4, p1.x + 4, p1.y + 4];
    scr += `<path class="ov-inside" d="M${x0} ${y0 + k}V${y0}H${x0 + k}M${x1 - k} ${y0}H${x1}V${y0 + k}M${x1} ${y1 - k}V${y1}H${x1 - k}M${x0 + k} ${y1}H${x0}V${y1 - k}"/>`;
  }
  for (const g of ed.ui.guides) doc += `<line class="ov-guide" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}"/>`;
  if (ed.ui.pivot) {
    const p = toScreen(ed.ui.pivot.x, ed.ui.pivot.y);
    scr += `<path class="ov-pivot" d="M${p.x - 8} ${p.y}h16M${p.x} ${p.y - 8}v16"/><circle class="ov-pivot" cx="${p.x}" cy="${p.y}" r="4"/>`;
  }
  if (ed.ui.gradient) {
    const { from, to } = ed.ui.gradient, a = toScreen(from.x, from.y), b = toScreen(to.x, to.y);
    scr += `<line class="ov-ctrl-line" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/><circle class="ov-anchor" cx="${a.x}" cy="${a.y}" r="4"/><rect class="ov-anchor" x="${b.x - 4}" y="${b.y - 4}" width="8" height="8"/>`;
  }
  // Extensions' overlays (registry.js): markup in screen space, or { doc, screen }.
  for (const [id, fn] of overlays.entries()) {
    try {
      const o = fn();
      if (typeof o === 'string') scr += o;
      else if (o) { doc += String(o.doc || ''); scr += String(o.screen || ''); }
    } catch (err) {
      failed(`The overlay ${id}`, err);
    }
  }
  const c = ed.ui.caret;
  if (c) {
    for (const d of c.boxes) doc += `<path class="ov-textsel" d="${d}"/>`;
    for (const d of c.lines) doc += `<path class="ov-baseline" d="${d}"/>`;
    if (c.at) doc += `<path class="ov-caret" d="${c.at}"/>`;
  }

  // The mode's guides (a page layout's bleed outside each page, its margins
  // inside), under everything else.
  const mode = modeOf(), shown = boardsShown();
  if (mode?.guides && ed.guides !== false) {
    // A kind of guide can be hidden on its own (View > Bleed Guides…):
    // ed.ui.hiddenGuides holds the classes hidden.
    for (const [cls, x, y, w, h] of mode.guides(shown)) {
      if (ed.ui.hiddenGuides?.has(cls.split(' ')[0])) continue;
      scr = `${screenBox(cls, x, y, w, h)}${scr}`;
    }
  }

  // Artboard names, and a frame round the active one, when they matter.
  const editing = ed.tool === 'artboard';
  if (editing || shown.length > 1 || mode) {
    const names = mode ? labels() : null;
    shown.forEach((b) => {
      const p0 = toScreen(b.x, b.y), p1 = toScreen(b.x + b.width, b.y + b.height), active = b.id === ed.doc.activeArtboard;
      const uses = mode?.note?.(ed.doc, b, names) || '';
      if (active) scr = `${screenBox(`ov-board${editing ? ' editing' : ''}`, b.x, b.y, b.width, b.height, 1)}${scr}`;
      // A note after a line break goes under the name.
      const said = (boardTitle(ed.doc, b, names) + uses).split('\n');
      if (b.width * ed.view.zoom > 40) said.forEach((line, i) => { scr += `<text class="ov-name${active ? ' active' : ''}" x="${p0.x}" y="${p0.y - 6 - 14 * (said.length - 1 - i)}">${escapeText(line)}</text>`; });
      if (active && editing) {
        for (const k of bboxHandles({ x: b.x, y: b.y, w: b.width, h: b.height })) {
          scr += `<rect class="ov-handle" x="${crisp(k.x - 3)}" y="${crisp(k.y - 3)}" width="${HANDLE}" height="${HANDLE}"/>`;
        }
      }
    });
  }

  // Slices, numbered; the one picked with the Slice Selection tool has handles.
  (ed.doc.slices || []).forEach((s, i) => {
    const on = s.id === ed.ui.slice && (ed.tool === 'slice' || ed.tool === 'slice-select');
    const p = toScreen(s.x, s.y);
    scr += screenBox(`ov-slice${on ? ' sel' : ''}`, s.x, s.y, s.w, s.h);
    scr += `<text class="ov-slice-name" x="${p.x + 3}" y="${p.y + 11}">${i + 1}</text>`;
    if (on && ed.tool === 'slice-select') for (const k of bboxHandles(s)) scr += `<rect class="ov-handle" x="${crisp(k.x - 3)}" y="${crisp(k.y - 3)}" width="${HANDLE}" height="${HANDLE}"/>`;
  });

  // Print tiling: where the sheets of a print fall (print.js), numbered at their foot.
  const tiles = ed.ui.printTiling ? tilingOf() : null;
  if (tiles) {
    for (const t of tiles.boxes) {
      scr += screenBox('ov-tile', t.x, t.y, t.w, t.h);
      // Where the printer can print on the sheet, when the printer has said and it is less.
      if (t.inner) scr += screenBox('ov-tile-area', t.inner.x, t.inner.y, t.inner.w, t.inner.h);
      if (tiles.boxes.length > 1 && t.w * ed.view.zoom > 30) { const p = toScreen(t.x, t.y + t.h); scr += `<text class="ov-tile-name" x="${p.x + 4}" y="${p.y - 4}">${t.n}</text>`; }
    }
  }

  // What a canvas layer marks: an item picked with the Selection tool, and
  // where a drag puts it.
  for (const [id, layer] of canvasLayers.entries()) {
    let marks = [];
    try { marks = layer.marks?.() || []; } catch (err) { failed(`The ${id} canvas layer`, err); }
    for (const b of marks) scr += screenBox(String(b.cls || 'ov-box'), b.x, b.y, b.w, b.h);
  }

  const m = ed.ui.marquee;
  if (m) {
    scr += screenBox('ov-marquee', m.x, m.y, m.w, m.h);
  }

  freeWidget();
  $('overlay-doc').innerHTML = doc;
  $('overlay').innerHTML = scr;
}
