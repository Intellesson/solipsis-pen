// The sizes, over the canvas: a chip for each, the one worked on lit, + to add
// one, and the width and height of the one worked on, any numbers.

import { ed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { popup } from '/js/popup.js';
import { run } from '/js/commands.js';
import { isWeb, show, addSize, setWidth, setSize, screenOf, presets } from './layout.js';

export function mountBar() {
  const bar = document.createElement('nav');
  bar.className = 'wl-bar';
  bar.hidden = true;
  bar.setAttribute('aria-label', 'Sizes');
  const strip = document.getElementById('doc-tabs');
  strip.after(bar);
  // Other extensions put their buttons in the bar, after the sizes.
  const chips = document.createElement('span');
  chips.className = 'wl-chips';
  bar.append(chips);
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.add) {
      const r = b.getBoundingClientRect(), have = new Set(ed.doc.artboards.map((k) => k.width));
      popup(r.left, r.bottom + 2, [
        ['Custom…', () => run('web.add-size')], null,
        ...presets().map((s) => [`${s[0]}   ${s[1]} × ${s[2]}`, have.has(s[1]) ? null : () => addSize(s)]), null,
        ['Edit This List…', () => run('web.sizes')],
      ]);
    }
    else { const board = ed.doc.artboards.find((k) => k.id === b.dataset.id); if (board) show(board); }
  });
  const size = document.createElement('span');
  size.className = 'wl-size';
  size.innerHTML = '<input type="number" min="100" max="16000" title="Width" aria-label="Width"> × <input type="number" min="100" max="16000" title="Height" aria-label="Height">';
  bar.append(size);
  const [w, h] = size.querySelectorAll('input');
  w.addEventListener('change', () => { if (Number(w.value) >= 100) setWidth(activeBoard(ed.doc), Number(w.value)); });
  h.addEventListener('change', () => { if (Number(h.value) >= 100) setSize(activeBoard(ed.doc), { screen: Number(h.value) }); });
  for (const el of [w, h]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  let shown = '';
  return {
    render() {
      const on = !!ed.doc && isWeb();
      if (bar.hidden === on) bar.hidden = !on;
      if (!on) { shown = ''; return; }
      const now = activeBoard(ed.doc);
      for (const [el, v] of [[w, Math.round(now.width)], [h, Math.round(screenOf(now))]]) if (document.activeElement !== el && el.value !== String(v)) el.value = v;
      const rows = ed.doc.artboards.map((b) => [b.id, b.name, Math.round(b.width), b.id === ed.doc.activeArtboard]), key = JSON.stringify(rows);
      if (key === shown) return;
      shown = key;
      chips.replaceChildren(...rows.map(([id, name, w, active]) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: `wl-chip${active ? ' active' : ''}` });
        b.dataset.id = id;
        if (active) b.setAttribute('aria-current', 'true');
        b.append(name, Object.assign(document.createElement('span'), { textContent: w }));
        return b;
      }), Object.assign(document.createElement('button'), { type: 'button', className: 'wl-chip wl-add', textContent: '+', title: 'Add Size' }));
      chips.lastChild.dataset.add = '1';
    },
    remove() { bar.remove(); },
  };
}
