// The Isolate button at the top right of each size on the canvas: while it is
// on, what is done to that size changes no other, nor the other way round.

import { ed } from '/js/editor.js';
import { toScreen } from '/js/view.js';
import { isWeb, isolate, isolated, boardsShown } from './layout.js';

const ICON = '<svg viewBox="0 0 16 16"><rect x="5" y="5" width="6" height="6" rx="1"/><path d="M1.5 4.5v-3h3M11.5 1.5h3v3M14.5 11.5v3h-3M4.5 14.5h-3v-3"/></svg>';

export function isolateButtons() {
  const box = document.createElement('div');
  box.className = 'wl-isolate';
  document.getElementById('stage').append(box);
  box.addEventListener('pointerdown', (e) => e.stopPropagation());
  box.addEventListener('click', (e) => {
    const b = ed.doc.artboards.find((k) => k.id === e.target.closest('button')?.dataset.id);
    if (b) isolate(b);
  });
  const buttons = new Map();
  return {
    // With each drawing of the canvas, so it keeps to its size.
    render() {
      const boards = ed.doc && isWeb() && ed.doc.artboards.length > 1 ? boardsShown() : [];
      for (const [id, b] of buttons) if (!boards.some((k) => k.id === id)) { b.remove(); buttons.delete(id); }
      for (const k of boards) {
        let b = buttons.get(k.id);
        if (!b) {
          b = Object.assign(document.createElement('button'), { type: 'button', title: 'Isolate' });
          b.dataset.id = k.id;
          b.innerHTML = `${ICON}<span>Isolate</span>`;
          box.append(b);
          buttons.set(k.id, b);
        }
        const p = toScreen(k.x + k.width, k.y), wide = k.width * ed.view.zoom, on = isolated(k);
        b.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-100%, -100%)`;
        b.classList.toggle('small', wide < 190);
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
        b.hidden = wide < 70;
      }
    },
    remove() { box.remove(); },
  };
}
