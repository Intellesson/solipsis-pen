// Moving through the chain: a bar under the document tabs with every document
// of the chain in front (a click brings one, opening its file if need be), and
// on the canvas a button below the last page that goes on to the next document
// and one above the first page that goes back. Only the document in front
// shows, as with any tab: the next one takes its place, at the same zoom, its
// first page at the top (going back, its last page at the bottom).

import { ed, changed } from '/js/editor.js';
import { toScreen } from '/js/view.js';
import { pagesOf, onShownSide, goTo } from '/js/boards.js';
import { documentList } from '/js/tabs.js';
import * as chain from './chain.js';
import { act } from './panel.js';
import { shortNames } from './names.js';

const ROOM = 84;     // left above a document's first page (or below its last) for the button, screen px
const GAP = 34;      // from the page to the button (the page's name is in it, above)

const el = (tag, cls, props = {}) => Object.assign(document.createElement(tag), { className: cls, ...props });

const numbersOf = (m) => (m.first == null || m.last == null ? '' : m.first === m.last ? String(m.first) : `${m.first}–${m.last}`);

export function mountStrip() {
  const bar = el('nav', 'dchain-bar', { hidden: true });
  bar.setAttribute('aria-label', 'Document Chain');
  const back = el('button', 'dchain-step', { type: 'button', textContent: '‹', title: 'Previous Document' });
  const list = el('div', 'dchain-chips');
  const on = el('button', 'dchain-step', { type: 'button', textContent: '›', title: 'Next Document' });
  bar.append(back, list, on);
  document.getElementById('doc-tabs').after(bar);

  const stage = document.getElementById('stage');
  const up = el('button', 'dchain-go up', { type: 'button', hidden: true }), down = el('button', 'dchain-go down', { type: 'button', hidden: true });
  stage.append(up, down);

  back.addEventListener('click', () => step(-1));
  on.addEventListener('click', () => step(1));
  up.addEventListener('click', () => step(-1));
  down.addEventListener('click', () => step(1));
  list.addEventListener('click', (e) => {
    const chip = e.target.closest('.dchain-chip'), at = chain.chainInFront();
    if (chip && at) go(at.c, Number(chip.dataset.i));
  });
  list.addEventListener('wheel', (e) => { list.scrollLeft += e.deltaY || e.deltaX; e.preventDefault(); }, { passive: false });
  // A press on these is not one on the canvas beneath.
  for (const b of [up, down]) for (const kind of ['pointerdown', 'dblclick']) b.addEventListener(kind, (e) => e.stopPropagation());

  let shown = '';
  function render() {
    const at = chain.chainInFront(), n = at?.c.members.length || 0;
    const show = n > 1;
    if (bar.hidden === show) bar.hidden = !show;
    if (!show) { up.hidden = down.hidden = true; shown = ''; return; }
    const { c, i } = at, open = documentList();
    const names = shortNames(c.members.map((m) => chain.stem(m.path)));
    const rows = c.members.map((m, k) => { const t = chain.tabOf(m, open); return [names[k], numbersOf(m), k === i, !!t, !!t?.dirty, m.path]; });
    const key = JSON.stringify(rows);
    if (key !== shown) {
      shown = key;
      list.replaceChildren(...rows.map(([name, pages, front, has, dirty, path], k) => {
        const chip = el('button', `dchain-chip${front ? ' active' : ''}${has ? ' open' : ''}`, { type: 'button', title: path });
        chip.dataset.i = k;
        if (front) chip.setAttribute('aria-current', 'true');
        chip.append(el('span', 'dchain-chip-name', { textContent: `${name}${dirty ? ' *' : ''}` }), el('span', 'dchain-chip-pages', { textContent: pages }));
        return chip;
      }));
      list.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
      back.disabled = i === 0;
      on.disabled = i === n - 1;
      for (const [b, k, arrow] of [[up, i - 1, '↑'], [down, i + 1, '↓']]) {
        b.dataset.has = k >= 0 && k < n ? '1' : '';
        if (b.dataset.has) b.replaceChildren(el('span', 'dchain-arrow', { textContent: arrow }), el('span', '', { textContent: names[k] }), el('span', 'dchain-chip-pages', { textContent: numbersOf(c.members[k]) }));
      }
    }
    place();
  }

  // Puts the canvas buttons above and below the pages, wherever the view is.
  function place() {
    const pages = ed.doc ? pagesOf(ed.doc).filter(onShownSide) : [];
    const box = pages.length ? extent(pages) : null;
    const { clientWidth: w, clientHeight: h } = stage;
    // Over the first page and under the last (a spread's other side aside).
    for (const [b, page, y] of [[up, pages[0], box?.y], [down, pages.at(-1), box && box.y + box.h]]) {
      const p = box && b.dataset.has ? toScreen(page.x + page.width / 2, y) : null;
      const top = p && p.y + (b === up ? -GAP : GAP);
      const seen = !!p && top > -40 && top < h + 40;
      b.hidden = !seen;
      if (seen) {
        // Kept in the window sideways, when only part of a wide page shows.
        b.style.left = `${Math.min(w - 130, Math.max(130, p.x))}px`;
        b.style.top = `${top}px`;
      }
    }
  }

  const resized = new ResizeObserver(() => { if (!bar.hidden) place(); });
  resized.observe(stage);
  return { render, dispose() { resized.disconnect(); bar.remove(); up.remove(); down.remove(); } };
}

function extent(boards) {
  const x = Math.min(...boards.map((b) => b.x)), y = Math.min(...boards.map((b) => b.y));
  return { x, y, w: Math.max(...boards.map((b) => b.x + b.width)) - x, h: Math.max(...boards.map((b) => b.y + b.height)) - y };
}

// Brings member i to the front as it was last left.
export const go = (c, i) => act(async () => {
  if (chain.frontMember(c) === i) return;
  await chain.visit(c, i);
  await chain.trim(c);
});

// Brings member i with its page k (from 0) in view.
export const goPage = (c, i, k) => act(async () => {
  await chain.visit(c, i);
  const page = pagesOf(ed.doc)[k];
  if (page) goTo(page);
  await chain.trim(c);
});

// On to the next document of the chain (1) or back to the one before (-1).
export const step = (dir) => act(async () => {
  const at = chain.chainInFront(), i = at && at.i + dir;
  if (!at?.c.members[i]) return;
  const zoom = ed.view.zoom;
  await chain.visit(at.c, i);
  arrive(dir, zoom);
  await chain.trim(at.c);
});

// Shows the document just brought as the next stretch of the one left.
function arrive(dir, zoom) {
  const pages = pagesOf(ed.doc), page = dir > 0 ? pages[0] : pages.at(-1);
  if (!page) return;
  goTo(page);
  const canvas = document.getElementById('canvas'), { width, height } = canvas.getBoundingClientRect();
  const all = extent(pages);
  ed.view.zoom = zoom;
  ed.view.x = ed.view.y = 0;
  // Across, the whole document when it fits (both sides of a spread), else the page.
  const wide = all.w * zoom <= width ? all : { x: page.x, w: page.width };
  const p = toScreen(wide.x + wide.w / 2, dir > 0 ? page.y : page.y + page.height);
  ed.view.x = width / 2 - p.x;
  ed.view.y = (dir > 0 ? ROOM : height - ROOM) - p.y;
  changed('view');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  canvas.animate([{ transform: `translateY(${dir * 25}%)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'ease-out' });
}

export const canStep = (dir) => { const at = chain.chainInFront(); return !!at?.c.members[at.i + dir]; };
