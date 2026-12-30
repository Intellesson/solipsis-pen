// Document Chain: several documents, kept in separate files, chained in a set
// order so they read as one continuous document, as an InDesign book. A chain
// is a file of its own (CHAIN_EXT, from brand.json) listing them; File >
// Open, Open Recent and dropping one open it (its first document). Extensions
// > Document Chain has New Chain…, Open Chain…, Edit Chain… (the documents
// and their order), Save All in Chain (every document, each to its own file; File >
// Save asks Save or Save All in Chain too), Update Numbering (each document's pages
// carry on from the one before), Page Numbers… (the same automatic page
// numbers in every document: numbers.js), Move Pages… (pages between the documents;
// also in the Pages or Artboards panel's menu and the canvas's right-click
// menu) and Export Chain PDF… (one PDF of them all). The Agent Backdoor gets
// tools that read, search and format every document of the chain at once
// (agent.js). Each file opens in a tab of its own, only as needed (chain.js); a
// bar under the tabs lists them all, and buttons above and below the pages go to
// the one before and the next (strip.js).

import { newChain, openChain, editChain, saveChain, chainedSave, updateNumbering, openFile } from './panel.js';
import { exportChainPdf } from './export.js';
import { movePagesDialog } from './move.js';
import { chainNumbers, offerChain } from './numbers.js';
import { chainTool, findTool, readTool, eachTool } from './agent.js';
import { mountStrip, step, canStep, goPage } from './strip.js';
import { sync, current, chainInFront, setPlainSave, plainSave, unsaved, eachMember, frontMember, bring, visit, trim, stem, tabOf, keyOf, locate, onChainChange } from './chain.js';
import { renderTabs } from '/js/tabs.js';
import { stepGate } from '/js/halt.js';
import { commands as commandRegistry } from '/js/registry.js';
import { CHAIN_EXT } from '/js/brand.js';
import { extensionsStarted, extensionStatus } from '/js/extensions.js';
import { linkHooks } from '/js/page-links.js';

const MENU = 'E&xtensions/&Document Chain';
const LINK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6.5 4.5H5a3.5 3.5 0 0 0 0 7h1.5M9.5 4.5H11a3.5 3.5 0 0 1 0 7H9.5M5.5 8h5"/></svg>';

export function activate(api) {
  api.css('chain.css');

  const has = () => !!current()?.members.length;
  const inChain = () => { try { return !!chainInFront(); } catch { return false; } };
  api.commands.add('chain.new', newChain, { label: 'New Chain…', menu: MENU, dialog: true });
  api.commands.add('chain.open', openChain, { label: 'Open Chain…', menu: MENU, dialog: true });
  api.menus.add({ path: 'File', label: 'Open C&hain…', command: 'chain.open', after: 'file.open' });
  api.commands.add('chain.edit', editChain, { label: 'Edit Chain…', menu: MENU, dialog: true, enabled: has });
  api.commands.add('chain.save', saveChain, { label: 'Save All in Chain', menu: MENU, dialog: true, enabled: has });
  api.menus.add({ path: 'File', label: 'Save All &in Chain', command: 'chain.save', after: 'file.save-as', enabled: has });
  api.commands.add('chain.number', updateNumbering, { label: 'Update Numbering', menu: MENU, separator: true, dialog: true, enabled: has });
  api.commands.add('chain.page-numbers', chainNumbers, { label: 'Page Numbers…', menu: MENU, dialog: true, enabled: () => inChain() && commandRegistry.has('type.page-numbers') });
  api.commands.add('chain.move-pages', movePagesDialog, { label: 'Move Pages…', menu: MENU, dialog: true, enabled: inChain, offer: inChain, panel: 'pages' });
  api.commands.add('chain.next', () => step(1), { label: 'Next Document', menu: MENU, separator: true, enabled: () => canStep(1) });
  api.commands.add('chain.previous', () => step(-1), { label: 'Previous Document', menu: MENU, enabled: () => canStep(-1) });
  api.commands.add('chain.export-pdf', exportChainPdf, { label: 'Export Chain PDF…', menu: MENU, separator: true, dialog: true, enabled: () => has() && commandRegistry.has('file.export-pdf') });

  // A chain file opens from File > Open, Open Recent, a dropped file or the
  // file the app started with: its first document comes to the front.
  api.formats.add({
    id: 'document-chain', name: 'Document Chain', exts: [CHAIN_EXT], place: false,
    open: { priority: 0, sniff: (head, ext) => ext === CHAIN_EXT, read: async () => null, instead: (path) => openFile(path) },
  });

  // The chain's documents show it on their tabs: a link, their place in it and
  // the chain's name in place of their own (which the bar below has).
  api.tabs.mark('chain', (list) => {
    const c = current(), out = new Map(), n = c?.members.length;
    c?.members.forEach((m, i) => {
      const t = tabOf(m, list);
      if (t && !out.has(t.id)) out.set(t.id, { icon: LINK, text: `${i + 1}/${n}`, title: `${c.name}: ${i + 1} of ${n}`, name: c.name });
    });
    return out;
  });
  // The bar under the tabs and the canvas's buttons to the documents either side.
  const strip = mountStrip();
  api.onDispose(() => strip.dispose());
  api.onDispose(onChainChange(() => { renderTabs(); strip.render(); }));

  // Check Spelling and Outline Spellcheck can go through the whole chain.
  const spelling = [];
  const checked = () => {
    const at = chainInFront(), n = at?.c.members.length, step = stepGate();
    return at && n > 1 ? {
      label: `Whole Chain (${n} documents)`, count: n,
      at: () => frontMember(at.c), name: (i) => stem(at.c.members[i].path),
      bring: async (i) => { await step(); await bring(at.c, i); await trim(at.c); },
    } : null;
  };
  extensionsStarted.then(async () => {
    for (const [command, ext] of [['edit.check-spelling', 'spelling'], ['edit.outline-spellcheck', 'outline-spellcheck']]) {
      if (!commandRegistry.has(command)) continue;
      const { spellHooks } = await import(`/ext/${ext}/index.js`);
      if (!spellHooks) continue;
      spellHooks.scope = checked;
      spelling.push(spellHooks);
    }
  }).catch((err) => console.error(err));
  api.onDispose(() => { for (const h of spelling) if (h.scope === checked) h.scope = null; });

  // Links in the Agent Backdoor's chat: a page number there is the chain's.
  const memberOf = (doc) => (current()?.members || []).findIndex((m) => keyOf(m.path) === keyOf(doc) || (!/[\\/]/.test(doc) && stem(m.path).toLowerCase() === stem(doc).toLowerCase()));
  const links = {
    has: (doc) => memberOf(doc) >= 0,
    open: async (doc) => { const c = current(), i = memberOf(doc); if (i < 0) return false; await visit(c, i); await trim(c); return true; },
    page: async (spec) => {
      const c = current(), [a, b] = spec.split(':').map(Number);
      const at = b ? { member: a - 1, index: b - 1 } : await locate(c, a);
      await goPage(c, at.member, at.index);
    },
  };
  linkHooks.chain = links;
  api.onDispose(() => { if (linkHooks.chain === links) linkHooks.chain = null; });

  // Page List drops a document's pages from its button in the chain's bar.
  const listed = {
    of: (el) => {
      const at = chainInFront(), i = Number(el.dataset.i), m = at?.c.members[i];
      return m ? { key: `chain:${keyOf(m.path)}`, path: m.path, tab: tabOf(m)?.id ?? null, first: m.first, count: m.pages, go: (k) => goPage(at.c, i, k) } : null;
    },
    covers: (id) => { const at = chainInFront(); return at?.c.members.length > 1 && at.c.members.some((m) => tabOf(m)?.id === id); },
  };
  let listing = null;
  extensionsStarted.then(async () => {
    if (!extensionStatus().some((x) => x.id === 'page-list' && x.status === 'active')) return;
    const { listHooks } = await import('/ext/page-list/index.js');
    if (listHooks) { listHooks.chain = listed; listing = listHooks; }
  }).catch((err) => console.error(err));
  api.onDispose(() => { if (listing?.chain === listed) listing.chain = null; });

  // Shrink Originals (each document saved to its own file), Kill Overspill
  // and Solid Background can do the whole chain.
  const scoped = [];
  const wholeChain = () => {
    const at = chainInFront(), n = at?.c.members.length;
    return at && n > 1 ? {
      name: at.c.name, count: n, unsaved: unsaved(at.c).length > 0,
      each: (fn) => eachMember(at.c, at.c.members.map((_m, i) => i), (i) => fn(stem(at.c.members[i].path))),
      save: () => plainSave(),
    } : null;
  };
  extensionsStarted.then(async () => {
    for (const [command, ext] of [['shrink.find', 'shrink-originals'], ['view.kill-overspill', 'kill-overspill'], ['object.solid-background', 'solid-background']]) {
      if (!commandRegistry.has(command)) continue;
      const { chainHooks } = await import(`/ext/${ext}/index.js`);
      if (!chainHooks) continue;   // a copy of it from before it had one
      chainHooks.scope = wholeChain;
      scoped.push(chainHooks);
    }
  }).catch((err) => console.error(err));
  api.onDispose(() => { for (const h of scoped) if (h.scope === wholeChain) h.scope = null; });

  // File > Save (Ctrl+S) asks Save or Save All in Chain on a chained document. The
  // app's own Save stays underneath and comes back when this goes.
  const appSave = commandRegistry.get('file.save');
  if (appSave?.run) {
    setPlainSave(() => appSave.run());
    api.commands.add('file.save', chainedSave, { label: 'Save' });
    api.onDispose(() => setPlainSave(null));
  }

  // Type > Page Numbers… offers the whole chain, while that extension is on.
  let gone = false, unoffer = null;
  offerChain().then((off) => { if (gone) off(); else unoffer = off; }, () => {});
  api.onDispose(() => { gone = true; unoffer?.(); });

  const names = api.agent.names;
  api.agent.tool(chainTool(names));
  api.agent.tool(findTool(names));
  api.agent.tool(readTool(names));
  api.agent.tool(eachTool(names));

  // Keeps the numbers of the member in front, and a member saved under a
  // new path, up to date.
  api.onChange((kinds) => { if (kinds?.has?.('doc') || kinds?.has?.('view')) sync(); strip.render(); });
}
