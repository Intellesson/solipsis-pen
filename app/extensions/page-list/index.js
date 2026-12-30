// The pages of a document, dropped down from its tab: holding the pointer over
// the tab for a second lists them, and a click goes straight to one. In a
// Document Chain the chain's bar has a button for every document, so there it
// drops from those (document-chain fills in listHooks).
//
// A document that isn't loaded shows the pages it had when it was last in
// front, or what its file says without being opened (electron/peek.js), or the
// numbers its chain remembers; one whose pages aren't known keeps its tooltip
// and has no list.

import { ed } from '/js/editor.js';
import { pagesOf, labels, goTo } from '/js/boards.js';
import { documentList, documentOf, switchTo } from '/js/tabs.js';
import * as loading from '/js/loading.js';

// chain: { of(el): the chain's document el is the button of, as { key, path,
// tab, first, count, go(k) }, or null; covers(tab): whether the bar shows the
// tab's document }.
export const listHooks = { chain: null };

const HOLD = 1000;     // over a tab before its list drops
const NEXT = 180;      // over another tab while one is showing
const LEAVE = 350;     // off both before it goes
const PLAIN = /^(?:artboard|page)\s*\d*(?:\s+copy(?:\s+\d+)?)?$/i;   // names that say nothing

const known = new Map();   // tab id -> its pages when last seen

function rowsOf(doc) {
  const names = labels(doc);
  return pagesOf(doc).map((b) => ({ label: names.get(b.id) ?? '', name: doc.pdf || PLAIN.test(b.name || '') ? '' : b.name || '', on: b.id === doc.activeArtboard }));
}
// What the files of documents not loaded say: path -> { boards } or { count }.
const files = new Map();
async function learn(at) {
  const path = at.path || '';
  if ((at.tab != null && (documentOf(at.tab) || known.has(at.tab))) || files.has(path) || !/[\\/]/.test(path)) return;
  files.set(path, null);
  const said = await window.bridge?.peekPages?.(path)?.catch(() => null);
  if (said) files.set(path, said); else files.delete(path);
}
function rowsFor(at) {
  const doc = at.tab != null && documentOf(at.tab);
  if (doc) { const rows = rowsOf(doc); known.set(at.tab, rows); return rows; }
  if (known.has(at.tab)) return known.get(at.tab).map((r) => ({ ...r, on: false }));
  const said = files.get(at.path);
  if (said?.boards) return rowsOf({ artboards: said.boards, pdf: said.boards.some((b) => b.parent || b.overflow) });
  if (said?.count && said.count !== at.count) return Array.from({ length: said.count }, (_, k) => ({ label: String((at.first ?? 1) + k), name: '' }));
  return at.count ? Array.from({ length: at.count }, (_, k) => ({ label: String((at.first ?? 1) + k), name: '' })) : [];
}

// What the pointer is over: a tab, or a chain's button. { key, el, path, tab, go(k) }.
function under(target) {
  const el = target?.closest?.('.doc-tab, .dchain-chip');
  if (!el || target.closest('.doc-tab-close')) return null;
  if (el.matches('.dchain-chip')) {
    const at = listHooks.chain?.of(el);
    return at ? { ...at, el } : null;
  }
  const id = Number(el.dataset.tab), d = documentList().find((t) => t.id === id);
  if (!d || listHooks.chain?.covers(id)) return null;
  return {
    key: `tab:${id}`, el, tab: id, path: d.path || d.name,
    go: async (k) => { if (await switchTo({ id })) { const page = pagesOf(ed.doc)[k]; if (page) goTo(page); } },
  };
}

export function activate(api) {
  api.css('page-list.css');
  let over = null, timer = 0, list = null, shown = null;

  const close = () => { list?.remove(); list = shown = null; };
  const wait = (ms, fn) => { clearTimeout(timer); timer = setTimeout(fn, ms); };

  function open(key) {
    // The tabs may have been drawn again since.
    const at = under(over?.el.isConnected ? over.el : document.elementFromPoint(over?.x, over?.y));
    if (!at || at.key !== key || (loading.busy() && !loading.quiet()) || document.querySelector('dialog[open]')) return;
    const rows = rowsFor(at);
    if (rows.length < 2) { close(); return; }
    close();
    shown = key;
    list = document.createElement('div');
    list.className = 'page-list';
    const head = document.createElement('div');
    head.className = 'page-list-path';
    head.textContent = at.path;
    const box = document.createElement('div');
    box.className = `page-list-rows${rows.some((r) => r.name) ? '' : ' grid'}`;
    box.append(...rows.map((r, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `page-list-row${r.on ? ' current' : ''}`;
      b.dataset.k = k;
      b.append(r.label);
      if (r.name) b.append(Object.assign(document.createElement('span'), { textContent: r.name }));
      return b;
    }));
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.page-list-row');
      if (!b) return;
      close();
      Promise.resolve(at.go(Number(b.dataset.k))).catch((err) => console.error(err));
    });
    list.append(head, box);
    document.body.append(list);
    const r = at.el.getBoundingClientRect(), own = list.getBoundingClientRect();
    list.style.left = `${Math.max(4, Math.min(r.left, innerWidth - own.width - 4))}px`;
    list.style.top = `${r.bottom}px`;
    box.querySelector('.current')?.scrollIntoView({ block: 'center' });
  }

  const onOver = (e) => {
    if (list?.contains(e.target)) { clearTimeout(timer); return; }
    const at = e.buttons ? null : under(e.target);
    if (at?.key === over?.key && at) {
      // Drawn again under the pointer: its tooltip is back.
      if (at.el !== over.el) { over = { ...at, x: e.clientX, y: e.clientY }; quiet(at); }
      if (shown === at.key) clearTimeout(timer);
      return;
    }
    over = at && { ...at, x: e.clientX, y: e.clientY };
    if (at) {
      quiet(at);
      if (shown !== at.key) wait(list ? NEXT : HOLD, () => open(at.key));
      else clearTimeout(timer);
    } else if (list) wait(LEAVE, close);
    else clearTimeout(timer);
  };
  // The path is at the head of the list, so the tooltip doesn't come up over it.
  function quiet(at) {
    if (rowsFor(at).length > 1) { at.el.removeAttribute('title'); return; }
    learn(at).then(() => { if (over?.key === at.key && rowsFor(at).length > 1) over.el.removeAttribute('title'); });
  }
  // A press is for the tab itself; the list waits for the pointer to come back.
  const onDown = (e) => { if (!list?.contains(e.target)) { clearTimeout(timer); close(); } };
  const onKey = (e) => {
    clearTimeout(timer);
    if (!list) return;
    close();
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); }
  };
  const gone = () => { clearTimeout(timer); over = null; close(); };

  document.addEventListener('pointerover', onOver);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  document.documentElement.addEventListener('pointerleave', gone);
  window.addEventListener('blur', gone);
  api.onDispose(() => {
    gone();
    document.removeEventListener('pointerover', onOver);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    document.documentElement.removeEventListener('pointerleave', gone);
    window.removeEventListener('blur', gone);
  });

  // The pages of the document in front, for when it isn't loaded any more.
  let note = 0;
  api.onChange(() => {
    clearTimeout(note);
    note = setTimeout(() => {
      const list2 = documentList(), d = list2.find((t) => t.active);
      if (d && ed.doc) known.set(d.id, rowsOf(ed.doc));
      for (const id of known.keys()) if (!list2.some((t) => t.id === id)) known.delete(id);
    }, 800);
  });
  api.onDispose(() => clearTimeout(note));
}
