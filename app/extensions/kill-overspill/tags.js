// The tags where Kill Overspill cuts artwork off (Kill Overspill > Show Tags,
// the user's): one at the edge of the page it is kept off, or one for several
// that are close together. Clicking one says what is cut and lets it show.

import { ed, select, changed } from '/js/editor.js';
import { ID } from '/js/brand.js';
import { toScreen } from '/js/view.js';
import { popup } from '/js/popup.js';
import { boardTitle, onShownSide } from '/js/boards.js';
import { groupLooks } from '/js/doc.js';

const STORE = `${ID}.kill-overspill.tags`;
const NEAR = 26, SMALL = 120, ROWS = 12;   // px, px, artwork listed in a tag's menu
const ICON = '<svg viewBox="0 0 16 16"><path d="M3 2.5h6v11H3zM9 8h5M12 5.5 14.5 8 12 10.5"/></svg>';

const nameOf = (c) => (c.group ? groupLooks.get(c.group)?.name || 'Group' : c.objs[0].name || 'Object');

export function tags(api, { cuts, skipBoard, freeArt }) {
  api.css('tags.css');
  let on = localStorage.getItem(STORE) !== 'off';
  const box = document.createElement('div');
  box.className = 'overspill-tags';
  document.getElementById('stage').append(box);
  const pool = [];

  // Where each cut is on the screen, close ones together.
  function spots() {
    const out = [], { clientWidth: W, clientHeight: H } = box;
    for (const c of cuts()) for (const k of c.off) {
      if (k.width * ed.view.zoom < SMALL || !onShownSide({ x: k.x, y: k.y, w: k.width, h: k.height })) continue;
      const x0 = Math.max(c.b.x, k.x), x1 = Math.min(c.b.x + c.b.w, k.x + k.width), y0 = Math.max(c.b.y, k.y), y1 = Math.min(c.b.y + c.b.h, k.y + k.height);
      if (x1 - x0 < 1 || y1 - y0 < 1) continue;   // only a shadow or a stroke reaches it
      const home = c.homes[0], right = !home || home.x + home.width / 2 > k.x + k.width / 2;
      const p = toScreen(right ? x1 : x0, (y0 + y1) / 2);
      if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) continue;
      const by = out.find((s) => s.board === k && s.right === right && Math.hypot(s.x - p.x, s.y - p.y) < NEAR);
      if (by) by.list.push(c);
      else out.push({ x: p.x, y: p.y, board: k, right, list: [c] });
    }
    return out;
  }

  function render() {
    const list = on ? spots() : [];
    while (pool.length < list.length) {
      const b = Object.assign(document.createElement('button'), { type: 'button' });
      b.innerHTML = `${ICON}<span></span>`;
      box.append(b);
      pool.push(b);
    }
    pool.forEach((b, i) => {
      const s = list[i];
      b.hidden = !s;
      if (!s) return;
      b.spot = s;
      b.title = `Kill Overspill: ${s.list.slice(0, 3).map(nameOf).join(', ')}${s.list.length > 3 ? '…' : ''}`;
      b.lastChild.textContent = s.list.length > 1 ? s.list.length : '';
      b.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(${s.right ? '-100%' : '0'}, -50%)`;
    });
  }

  const pick = (c) => select(c.objs.map((o) => o.id));
  box.addEventListener('pointerdown', (e) => e.stopPropagation());
  box.addEventListener('click', (e) => {
    const s = e.target.closest('button')?.spot;
    if (!s) return;
    const one = (c) => [['Select', () => pick(c)], ['Don\'t Use on This Artwork', () => freeArt(c.objs)]];
    const art = s.list.length === 1 ? one(s.list[0]) : [
      ...s.list.slice(0, ROWS).map((c) => [nameOf(c), null, one(c)]),
      [`Don't Use on These ${s.list.length}`, () => freeArt([...new Set(s.list.flatMap((c) => c.objs))])],
    ];
    popup(e.clientX, e.clientY, [...art, null, [`Don't Use on ${boardTitle(ed.doc, s.board)}`, () => skipBoard(s.board.id)], null, ['Hide Tags', toggle]]);
  });

  function toggle() {
    on = !on;
    localStorage.setItem(STORE, on ? 'on' : 'off');
    changed('selection');
  }
  api.render.overlay('tags', () => { render(); return ''; });
  api.onDispose(() => box.remove());
  return { toggle, on: () => on };
}
