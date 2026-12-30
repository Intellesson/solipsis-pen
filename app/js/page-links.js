// Links in the Agent Backdoor's chat to what an agent is writing about: a
// page, or an object, which a click brings into view and selects.
//
// A link holds where it leads by itself (data-go: 'page:95' or 'id:<object,
// group or board id>'; data-doc: the document in front then, by path or name),
// so it still works after a reload and in a past conversation. In a document
// of a chain a page number is the chain's. All of it is only ever looked up among the open
// documents and the chain's members: a link can't open any other file.

import { ed, boundsOf, select, flash } from './editor.js';
import { findObject, eachObject } from './doc.js';
import { pagesOf, labels, homeOf, goTo } from './boards.js';
import { documentList, switchTo, whenHome } from './tabs.js';
import { placesIn, placeOf } from './link-words.js';
import * as loading from './loading.js';

// Filled in by document-chain: { has(doc): whether doc is one of the chain's,
// page(spec): shows a chain page, open(doc): brings doc to the front }.
export const linkHooks = { chain: null };

// Filled in by claude-tools.js: { id(name), doc(name) }.
export const nameHooks = { of: null };

const front = () => ed.filePath || ed.docName;

export function linkTo(go) {
  const a = document.createElement('a');
  a.className = 'claude-link';
  a.setAttribute('role', 'link');
  a.tabIndex = 0;
  if (go.startsWith('page:')) {
    a.dataset.go = go;
    a.dataset.doc = front();
  } else {
    const at = nameHooks.of?.(go);
    if (!at) return null;
    a.dataset.go = `id:${at.id}`;
    a.dataset.doc = at.doc;
  }
  return a;
}

// Makes links of the places named in el, those the agent marked ([words](o12),
// which markdown() leaves as <a data-to>) and those it only mentions.
export function linkPlaces(el) {
  for (const mark of el.querySelectorAll('a[data-to]')) {
    const to = placeOf(mark.dataset.to), a = to && linkTo(to);
    if (a) { a.append(...mark.childNodes); mark.replaceWith(a); } else mark.replaceWith(...mark.childNodes);
  }
  el.normalize();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest('a, pre, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const n of nodes) {
    const text = n.data, found = placesIn(text, (s) => !!nameHooks.of?.(s));
    if (!found.length) continue;
    const parts = [];
    let at = 0;
    for (const p of found) {
      const a = linkTo(p.go);
      if (!a) continue;
      a.textContent = text.slice(p.from, p.to);
      parts.push(text.slice(at, p.from), a);
      at = p.to;
    }
    parts.push(text.slice(at));
    n.replaceWith(...parts.filter((x) => x !== ''));
  }
}

const same = (a, b) => String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase();

// Brings the document a link is about to the front. False if it isn't open
// and isn't the chain's.
async function bring(doc) {
  if (!doc || same(front(), doc)) return true;
  const t = documentList().find((d) => same(d.path || d.name, doc)) || null;
  if (t) return !!(await switchTo({ id: t.id }));
  return !!(await linkHooks.chain?.open(doc));
}

// Whether following a would change which document is in front.
export const leaves = (a) => !same(front(), a.dataset.doc) || (a.dataset.go?.startsWith('page:') && !!linkHooks.chain?.has(a.dataset.doc));

export async function follow(a) {
  await whenHome();
  if ((loading.busy() && !loading.quiet()) || document.querySelector('dialog[open]')) return;
  const { go = '', doc = '' } = a.dataset;
  try {
    if (go.startsWith('page:')) {
      const spec = go.slice(5);
      if (linkHooks.chain?.has(doc)) return void await linkHooks.chain.page(spec);
      if (!(await bring(doc))) return flash(`${doc.split(/[\\/]/).pop()} isn't open`);
      const pages = pagesOf(ed.doc), names = labels(ed.doc), n = spec.split(':').pop();
      const page = pages.find((p) => names.get(p.id) === n) || pages[Number(n) - 1];
      if (page) goTo(page); else flash(`There is no page ${n}`);
      return;
    }
    if (!go.startsWith('id:')) return;
    if (!(await bring(doc))) return flash(`${doc.split(/[\\/]/).pop()} isn't open`);
    show(go.slice(3));
  } catch (err) {
    flash(String(err?.message || err));
  }
}

// Shows an object, a group or a board, on its page and selected.
function show(id) {
  const board = ed.doc.artboards.find((b) => b.id === id);
  if (board) return goTo(board);
  const one = findObject(ed.doc, id)?.obj;
  const objs = one ? [one] : [...eachObject(ed.doc)].map(([o]) => o).filter((o) => o.groups?.includes(id));
  if (!objs.length) return flash('That has gone from the document');
  const home = homeOf(boundsOf(objs), ed.doc.artboards);
  if (home) goTo(home);
  select(objs.map((o) => o.id));
}
