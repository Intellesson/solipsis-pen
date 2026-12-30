// Design Style (Window > Design Style, with the map panels): the look the user
// wants for a document's maps, in their own words, kept as
// doc.ext['map-style'] = { text }, replaced, never mutated. style.js is pure.
// Agents get it through api.agent.note(), which also holds back their first
// change until they have read it. Nothing already on the map changes.

import { ed, changed, checkpoint } from '/js/editor.js';
import { KEY, MOST, COMMON, clean, has, toggle, noteFor } from './style.js';

const styleOf = (doc = ed.doc) => doc?.ext?.[KEY]?.text || '';

export function activate(api) {
  let root = null;
  api.css('style.css');
  api.doc.extend(KEY, clean);
  api.agent.note('style', (brief) => (api.medium.is() ? noteFor(styleOf(), brief) : ''));

  function put(text) {
    const v = clean({ text });
    if ((v?.text || '') === styleOf()) { render(); return; }
    checkpoint();
    const { [KEY]: _, ...rest } = ed.doc.ext || {};
    ed.doc.ext = v ? { ...rest, [KEY]: v } : rest;
    changed('doc');
    render();
  }
  function render() {
    if (!root?.isConnected) return;
    const field = root.querySelector('textarea'), text = styleOf();
    if (document.activeElement !== field) field.value = text;
    for (const b of root.querySelectorAll('[data-word]')) { const on = has(text, b.dataset.word); b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); }
  }
  function mount(el) {
    root = el;
    el.innerHTML = `<textarea class="ms-text" rows="4" maxlength="${MOST}" aria-label="Design style" placeholder="Cartoony, thick outlines, warm colors" title="The Agent Backdoor keeps to this in what it makes for the maps in this document"></textarea>
      <div class="mp-row ms-words">${COMMON.map((w) => `<button type="button" class="small" data-word="${w}">${w}</button>`).join('')}</div>`;
    const field = el.querySelector('textarea');
    field.addEventListener('change', () => put(field.value));
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); field.blur(); } });
    el.querySelector('.ms-words').addEventListener('click', (e) => { const b = e.target.closest('[data-word]'); if (b) put(toggle(styleOf(), b.dataset.word)); });
    render();
  }
  api.panels.add({ id: KEY, name: 'Design Style', label: '&Design Style', icon: '<path d="M12 3.500C6.500 3.500 3 7 3 11.500S6.500 20 11 20c1.500 0 2-1 1.500-2-1-2 0-3.500 2-3.500h3c2 0 3.500-1.500 3.500-3.500 0-4.500-4-7.500-9-7.500z"/><path d="M7.500 10.500v.010M10.500 7.500v.010M15 7.500v.010M17.500 10.500v.010" stroke-width="2.500"/>', group: 'map-terrain', mount, render });
  api.onChange((kinds) => { if (kinds.has('doc')) render(); });
}
