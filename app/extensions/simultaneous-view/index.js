// Simultaneous View, for the Web Layout medium: every size in view at once,
// instead of the one worked on. Only what is shown: an edit goes to every size
// either way (web-layout/follow.js). Whether it is on is the user's.

import { ed, changed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { ID } from '/js/brand.js';
import { fitAll } from '/js/view.js';
import { isWeb, show as showSize, view } from '../web-layout/layout.js';

const KEY = `${ID}.simultaneous-view`;

export function activate(api) {
  let on = localStorage.getItem(KEY) === '1', count = 0;
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'wl-chip sv-button', title: 'Simultaneous View' });
  button.innerHTML = '<svg viewBox="0 0 16 16"><path d="M1.5 4.5h2.5v7H1.5zM6 3.5h3.5v9H6zM11.5 2.5h3v11h-3z"/></svg>';
  document.querySelector('.wl-bar').append(button);
  const show = () => { button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on)); };
  function toggle() {
    on = !on;
    localStorage.setItem(KEY, on ? '1' : '0');
    view.all = on;
    changed('style');
    if (isWeb()) { if (on) fitAll(); else showSize(activeBoard(ed.doc)); }
    show();
  }
  button.addEventListener('click', () => toggle());
  api.css('view.css');
  api.commands.add('web.simultaneous', toggle, { label: '&Simultaneous View', menu: 'E&xtensions/&Web Layout', separator: true, checked: () => on, enabled: () => isWeb() });
  // A size came or went: all of them in view again.
  api.onChange(() => {
    const n = isWeb() ? ed.doc.artboards.length : 0;
    if (on && n && count && n !== count) fitAll();
    count = n;
  });
  view.all = on;
  show();
  api.onDispose(() => { view.all = false; button.remove(); });
}
