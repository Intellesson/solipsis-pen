// Page numbers across the whole chain. Type > Page Numbers… edits the
// document in front; on a chained document its Apply to can be the whole
// chain (numberHooks.scope), and Extensions > Document Chain > Page Numbers…
// opens it that way. Every document then gets the same styles, its numbers
// carrying on from the one before, and, when asked, its hand-placed numbers
// that look like a style's are taken away (as Type > Replace Hand-Placed
// Numbers does, whatever their colours): a page that had none stays without.
// Each document's numbers keep their own colours (keepColours), those of its
// hand-placed ones or of its numbers before. A document's pages keep what was
// chosen for them. Each document changed is one undo step and is
// left unsaved. The page-numbers extension is only loaded when it is on.

import { ed, changed, checkpoint, flushChanges, flash } from '/js/editor.js';
import { choose, notify } from '/js/dialog.js';
import { pagesOf, numbering } from '/js/boards.js';
import { mergeInks } from '/js/ink.js';
import { documentList, switchTo } from '/js/tabs.js';
import { finishType } from '/js/tools/type.js';
import * as loading from '/js/loading.js';
import { stepGate } from '/js/halt.js';
import * as chain from './chain.js';
import { colourStandIns, recolourCarried } from './carry.js';
import { act } from './panel.js';

const EXT = '/ext/page-numbers';
let wanted = false;   // our own menu item opened the dialog

// Puts the whole chain in the dialog's Apply to. Returns what takes it out.
export async function offerChain() {
  const { numberHooks } = await import(`${EXT}/page-numbers.js`);
  const scope = () => {
    const at = chain.chainInFront();
    if (!at || at.c.members.length < 2) return null;
    return { label: `Whole Chain (${at.c.members.length} documents)`, picked: wanted, run: (o) => act(() => numberChain(at.c, o)) };
  };
  numberHooks.scope = scope;
  return () => { if (numberHooks.scope === scope) numberHooks.scope = null; };
}

export const chainNumbers = () => act(async () => {
  if (!chain.chainInFront()) throw new Error('Bring a document of the chain to the front first.');
  finishType();
  const { pageNumbersDialog } = await import(`${EXT}/page-numbers-dialog.js`);
  wanted = true;
  try { await pageNumbersDialog(); } finally { wanted = false; }
});

// The number the first page had when the hand-placed numbers were made: what
// most of them agree on, or null.
export function startOf(pages, found) {
  const votes = new Map();
  for (const f of found) {
    if (!/^\d+$/.test(f.text)) continue;
    const start = Number(f.text) - pages.indexOf(f.page);
    if (start >= 1) votes.set(start, (votes.get(start) || 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

// Gives every member the page numbers of the document in front.
// replace: take the hand-placed ones away (else it asks, when there are any).
// Resolves a line for each member, or null if cancelled.
export async function numberChain(c, { replace = false, keepColours = true, asked = false } = {}) {
  const { replacePlan, swapHandPlaced, inFoundColours, inColoursOf } = await import(`${EXT}/page-numbers-adopt.js`);
  const from = ed.doc, setup = from.pageNumbers && structuredClone(from.pageNumbers), inks = { ...from.inks };
  if (!setup) throw new Error('Set up the page numbers first: Type > Page Numbers….');
  if (!asked && setup.on) {
    const plan = replacePlan(from, { anyColour: true });
    if (replace || plan.found.length) {
      const buttons = replace ? ['Replace', 'Cancel'] : ['Replace', 'Keep Both', 'Cancel'];
      const pick = await choose(`Replace the hand-placed page numbers in all ${c.members.length} documents?`, { detail: plan.lines.join('\n'), buttons, defaultId: 0, cancelId: buttons.length - 1 });
      if (pick === buttons.length - 1) return null;
      replace = pick === 0;
    }
  }
  const before = chain.frontTab()?.id, lines = [], failed = [];
  const step = stepGate();
  let next = null, pages = 0;
  try {
    for (let i = 0; i < c.members.length; i++) {
      await step();
      const m = c.members[i], name = chain.stem(m.path);
      try {
        await chain.bring(c, i);
      } catch (err) {
        if (err instanceof loading.Cancelled) throw err;
        failed.push(`${name}: ${err.message}`);
        next = null;
        continue;
      }
      const doc = ed.doc;
      // The document in front has the dialog's own undo step already.
      let stepped = doc !== from;
      if (stepped) checkpoint();
      const had = doc.pageNumbers?.styles || [];
      if (doc !== from) takeStyles(doc, setup, inks);
      const plan = replace && setup.on ? replacePlan(doc, { anyColour: true }) : { found: [], skipped: 0, perPage: new Map() };
      if (keepColours && doc !== from) {
        doc.pageNumbers = { ...doc.pageNumbers, styles: doc.pageNumbers.styles.map((s) => {
          const own = had.find((x) => x.id === s.id);
          return inFoundColours(own ? inColoursOf(s, own) : s, plan.found);
        }) };
      }
      const list = pagesOf(doc), start = i === 0 && !list[0].section ? startOf(list, plan.found) : null;
      if (!stepped && (start || plan.found.length)) { checkpoint(); stepped = true; }
      if (start) list[0].section = { start, style: '1', prefix: '' };
      if (i > 0) chain.carryOn(next, stepped);
      if (plan.found.length) swapHandPlaced(doc, plan);
      ed.selection.clear();
      changed();
      flushChanges();
      chain.measure(m);
      next = m.last + 1;
      pages += m.pages;
      lines.push(lineFor(name, doc, plan));
      await chain.trim(c, before);
    }
  } finally {
    if (before != null && documentList().some((d) => d.id === before) && chain.frontTab()?.id !== before) await switchTo({ id: before });
    changed();
    chain.sync(c);
    await chain.trim(c);
    chain.save();
  }
  if (!asked) {
    if (replace || failed.length) notify(`${setup.on ? `Page numbers on ${pages} pages` : 'Page numbers are off'} in ${lines.length} documents.${failed.length ? ` ${failed.length} could not be numbered.` : ''} Save All in Chain saves them.`, [...lines, ...failed].join('\n'));
    else flash(`${setup.on ? `Page numbers on ${pages} pages` : 'Page numbers are off'} in ${lines.length} documents: Save All in Chain saves them.`);
  }
  return [...lines, ...failed];
}

// The styles (and whether numbers are on) as the document in front had them.
// Pages naming a style that isn't one of them any more have the default.
function takeStyles(doc, setup, inks) {
  const stand = colourStandIns([], new Map(), null, setup.styles);
  doc.inks = mergeInks(stand, inks, doc);
  if (!doc.inks) delete doc.inks;
  const { styles } = recolourCarried(stand, [], new Map(), null, structuredClone(setup.styles));
  doc.pageNumbers = { ...setup, styles };
  const known = new Set(styles.map((s) => s.id));
  for (const p of pagesOf(doc)) {
    if (!p.number?.style || known.has(p.number.style)) continue;
    const { style, ...rest } = p.number;
    if (Object.keys(rest).length) p.number = rest; else delete p.number;
  }
}

// "Chapter 5: 106-127, 1 changed (133 is 127), none on 112".
function lineFor(name, doc, plan) {
  const nums = numbering(doc), label = new Map(nums.map((e) => [e.page.id, e.label]));
  const moved = plan.found.filter((f) => f.text !== label.get(f.page.id));
  const none = plan.found.length ? nums.filter((e) => !plan.found.some((f) => f.page.id === e.page.id)).map((e) => e.label) : [];
  return [
    `${name}: ${nums.length > 1 ? `${nums[0].label}-${nums.at(-1).label}` : nums[0]?.label ?? 'no pages'}`,
    moved.length && `${moved.length} changed (${moved.slice(0, 3).map((f) => `${f.text} is ${label.get(f.page.id)}`).join(', ')}${moved.length > 3 ? '…' : ''})`,
    none.length && `none on ${none.slice(0, 12).join(', ')}${none.length > 12 ? '…' : ''}`,
    plan.skipped && `${plan.skipped} on locked or hidden layers left`,
  ].filter(Boolean).join(', ');
}
