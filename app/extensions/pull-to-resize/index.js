// Pull to Resize, for the Web Layout medium: the page at any width, as a
// browser's developer tools show it. The handle at the page's right edge is
// pulled; the layout is that of the widest size no wider than the page (as
// min-width breakpoints go), refitted to it. It is drawn over the canvas from
// copies, so nothing in the document changes; + keeps the width as a size.

import { ed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { bounds, unionBounds } from '/js/geometry.js';
import { toScreen, toDoc, zoomTo } from '/js/view.js';
import { toSVG, withImages } from '/js/markup.js';
import { screenUrl } from '/js/render.js';
import { prepareText } from '/js/type.js';
import { isWeb, unitsOn, isPage, tree, fitted, apply, screenOf, show, addSize, nameFor, heightFor, backdrop } from '../web-layout/layout.js';

const MIN = 200, MAX = 8000;
const sorted = () => [...ed.doc.artboards].sort((a, b) => a.width - b.width);
// The size whose layout a page this wide has.
export const layoutFor = (w, boards = sorted()) => boards.findLast((b) => b.width <= w + 0.5) || boards[0];

const copyOf = (o) => ({ ...o, nodes: o.nodes.map((n) => ({ ...n })), ...(o.subs && { subs: structuredClone(o.subs) }) });

// The page w wide, as markup: { from, width, height, box, inner }.
export function pageAt(w) {
  const from = layoutFor(w), at = { ...from, width: w };
  const list = unitsOn(from).map((u) => ({ layer: u.layer, objs: u.objs.map(copyOf), b: u.b }));
  if (Math.abs(w - from.width) > 0.01) apply(fitted(tree(list, from), from.width, w, [screenOf(from), screenOf(from)]), at);
  for (const u of list) u.b = unionBounds(u.objs.map(bounds).filter(Boolean));
  at.height = heightFor(list, at, screenOf(from));
  backdrop(list, at);
  const of = new Map(list.flatMap((u) => u.objs.map((o) => [o.id, o])));
  const layers = ed.doc.layers.map((l) => ({ ...l, objects: l.objects.filter((o) => of.has(o.id)).map((o) => of.get(o.id)) }));
  const svg = withImages((ref) => screenUrl(ref) || '', () => toSVG({ ...ed.doc, artboards: [at], activeArtboard: at.id, layers }, { board: at }));
  const [, box, inner] = /<svg[^>]*viewBox="([^"]*)">([\s\S]*)<\/svg>\s*$/.exec(svg);
  // Its ids kept apart from the canvas's own.
  return { from, width: w, height: at.height, box, inner: inner.replace(/\bid="/g, 'id="pr-').replace(/url\((['"]?)#/g, 'url($1#pr-').replace(/href="#/g, 'href="#pr-') };
}

export function activate(api) {
  api.css('pull.css');
  const stage = document.getElementById('stage');
  const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
  const view = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  view.setAttribute('class', 'pr-view');
  view.innerHTML = '<rect fill="#fff"/><svg></svg><g></g>';
  const [paper, art, marks] = view.children;
  const handle = make('div', 'pr-handle'), info = make('div', 'pr-info');
  handle.title = 'Pull to Resize';
  info.innerHTML = '<span></span><button type="button" data-add title="Add This Size">+</button><button type="button" data-close title="Close">×</button>';
  const said = info.firstChild;
  stage.append(view, handle, info);

  let width = null, page = null, drag = null, frame = 0, x0 = 0;   // width: shown now, or null when closed; x0: the page's left edge
  const on = () => width !== null;

  function draw() {
    try { page = pageAt(width); } catch (err) { console.error('Pull to Resize:', err); close(); return; }
    place();
  }
  // Everything where the view has it now.
  function place() {
    const web = ed.doc && isWeb() && !ed.view.angle;
    if (on() && !web) { close(); return; }
    const b = web && activeBoard(ed.doc);
    view.toggleAttribute('hidden', !on());
    info.hidden = !on();
    stage.classList.toggle('pr-on', on());
    const w = on() ? width : b?.width, h = on() ? page.height : b?.height, r = view.parentNode.getBoundingClientRect();
    handle.hidden = !web || ed.tool === 'artboard' || (!drag && w * ed.view.zoom < 30);
    if (!web) return;
    const p = toScreen(on() ? x0 : b.x, 0), q = toScreen((on() ? x0 : b.x) + w, h);
    // All of the edge there is to see can be pulled; the grip is near its top,
    // clear of the panels that open over the canvas's lower right.
    const top = Math.round(Math.max(0, p.y)), high = Math.round(Math.min(r.height, q.y)) - top;
    handle.hidden ||= high < 8;
    handle.style.transform = `translate(${Math.round(q.x)}px, ${top}px)`;
    handle.style.height = `${Math.max(0, high)}px`;
    if (!on()) return;
    const z = ed.view.zoom;
    let html = '';
    for (const k of sorted()) {
      const x = Math.round(p.x + k.width * z) + 0.5;
      html += `<line class="pr-at" x1="${x}" y1="${p.y - 22}" x2="${x}" y2="${q.y}"/><text x="${x - 4}" y="${p.y - 12}" text-anchor="end">${Math.round(k.width)}</text>`;
    }
    for (const el of [paper, art]) for (const [k, v] of [['x', p.x], ['y', p.y], ['width', w * z], ['height', h * z]]) el.setAttribute(k, v);
    art.setAttribute('viewBox', page.box);
    if (page.inner !== null) { art.innerHTML = page.inner; page.inner = null; }
    marks.innerHTML = html;
    said.textContent = `${width} × ${Math.round(page.height)}   ${page.from.name}`;
    info.querySelector('[data-add]').hidden = ed.doc.artboards.some((k) => Math.round(k.width) === width);
    const iw = info.offsetWidth;
    info.style.transform = `translate(${Math.round(Math.max(4, Math.min(r.width - iw - 4, (p.x + q.x) / 2 - iw / 2)))}px, ${Math.round(Math.max(4, p.y - 54))}px)`;
  }
  function open(w) {
    x0 = activeBoard(ed.doc).x;
    set(w);
  }
  function set(w) {
    // It stops at a breakpoint it comes near.
    const near = sorted().find((b) => Math.abs(b.width - w) * ed.view.zoom < 4);
    const next = Math.round(Math.max(MIN, Math.min(MAX, near ? near.width : w)));
    if (next === width) return;
    width = next;
    draw();
  }
  // Back to the size whose layout was showing.
  function close(to = page?.from) {
    if (!on()) return;
    width = page = null;
    cancelAnimationFrame(frame);
    drag = null;
    if (isWeb() && to && ed.doc.artboards.includes(to) && to.id !== ed.doc.activeArtboard) show(to);
    place();
  }

  handle.addEventListener('pointerdown', async (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    const r = stage.getBoundingClientRect(), b = activeBoard(ed.doc);
    if (!on()) { x0 = b.x; for (const k of ed.doc.artboards) prepareText(unitsOn(k).flatMap((u) => u.objs)); }
    const edge = toScreen(x0 + (on() ? width : b.width), 0).x;
    drag = { off: e.clientX - r.left - edge, x: e.clientX - r.left, left: r.left, wide: r.width };
    const step = () => {
      if (!drag) return;
      frame = requestAnimationFrame(step);
      // At the window's edge the page gets smaller, so it can go on.
      if (drag.moved && drag.x > drag.wide - 24 && width < MAX && ed.view.zoom > 0.06) { const p = toScreen(x0, 0); zoomTo(ed.view.zoom * 0.985, p.x, Math.max(0, p.y)); }
      if (drag.moved) set(toDoc(Math.min(drag.x, drag.wide - 16) - drag.off, 0).x - x0);
    };
    frame = requestAnimationFrame(step);
  });
  handle.addEventListener('pointermove', (e) => { if (drag) { drag.x = e.clientX - drag.left; drag.moved = true; } });
  const up = () => { drag = null; cancelAnimationFrame(frame); place(); };
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
  info.addEventListener('pointerdown', (e) => e.stopPropagation());
  info.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
    else if (e.target.closest('[data-add]')) keep();
  });
  async function keep() {
    const w = width, { from } = page;
    close(null);
    ed.doc.activeArtboard = from.id;
    await addSize([nameFor(w), w, Math.round(screenOf(from))]);
  }
  // A press on the canvas goes back to working on the page.
  const press = (e) => { if (on() && e.button === 0 && ed.tool !== 'hand' && ed.ui.temp !== 'hand' && ed.tool !== 'zoom' && !handle.contains(e.target) && !info.contains(e.target)) { e.stopPropagation(); e.preventDefault(); close(); } };
  stage.addEventListener('pointerdown', press, true);
  const key = (e) => { if (e.key === 'Escape' && on() && !document.querySelector('dialog[open]')) { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', key, true);

  let doc = null;
  api.onChange((kinds) => {
    const other = doc && (ed.docName !== doc.name || ed.filePath !== doc.path);
    doc = { name: ed.docName, path: ed.filePath };
    if (!on()) return;
    // Another document, or another size chosen: that is what is wanted now.
    if (other || !isWeb()) { width = page = null; drag = null; place(); } else if (!drag && kinds?.has?.('doc')) draw();
  });
  const chips = document.querySelector('.wl-chips'), chosen = (e) => { if (on() && e.target.closest('[data-id]')) { width = page = null; } };
  chips.addEventListener('click', chosen, true);
  api.render.overlay('pull', () => { place(); return ''; });
  // The overlay above isn't asked in another medium, so what is on the page is
  // put away here: left showing, the view covers the whole canvas.
  api.medium.follow(() => place());
  api.commands.add('web.pull', () => { if (on()) close(); else { open(activeBoard(ed.doc).width); } }, { label: 'P&ull to Resize', menu: 'E&xtensions/&Web Layout', checked: on, enabled: () => isWeb() });
  api.onDispose(() => {
    width = null;
    stage.removeEventListener('pointerdown', press, true);
    window.removeEventListener('keydown', key, true);
    chips?.removeEventListener('click', chosen, true);
    stage.classList.remove('pr-on');
    view.remove(); handle.remove(); info.remove();
  });
}
