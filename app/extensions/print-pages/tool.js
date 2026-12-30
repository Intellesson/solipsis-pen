// What Print Pages gives the agents: the pages tool (the Pages panel's work,
// named by board) and its part of get_document, the pages as they print.

import { ed, changed, checkpoint, flushChanges } from '/js/editor.js';
import { pdfSetup, NUMBER_STYLES } from '/js/doc.js';
import { pagesOf, parentsOf, overflowOf, numbering, boardTitle, isLeft, onLeft, goTo, STYLE_NAMES } from '/js/boards.js';
import { currentSide, showSide, addPage, duplicatePage, deletePage, movePage, applyParent } from './layout.js';

// get_document's lines on the boards of a document in Print Pages. h: the helpers it is
// given (boards.js, describe).
export function describe(doc, h) {
  const { short, star, count: n, round: r, boardRef, names } = h;
  const p = doc.pdf, m = p.margin, lines = [];
  lines.push(`Print Pages: ${p.facing ? 'facing pages (odd first page right-hand, even left-hand)' : 'single pages'}, bleed ${r(p.bleed)}, margins top ${r(m.top)} bottom ${r(m.bottom)} ${p.facing ? 'inside' : 'left'} ${r(m.inside)} ${p.facing ? 'outside' : 'right'} ${r(m.outside)}. The canvas shows the ${currentSide()} side.`);
  lines.push('Pages in reading order (* is the active board), with the number each prints:');
  for (const { page, label, n: k, style } of numbering(doc)) {
    const parent = page.uses && doc.artboards.find((b) => b.id === page.uses);
    const bits = [`${star(page)} ${short(page.id, 'b')} page ${label}`];
    if (p.facing) bits.push(isLeft(doc, page) ? 'left-hand' : 'right-hand');
    bits.push(`${r(page.width)}×${r(page.height)}`);
    bits.push(parent ? `parent ${boardRef(parent, names)}` : 'no parent');
    if (page.section) bits.push(`numbering restarts here at ${k} (${STYLE_NAMES[style] || style}${page.section.prefix ? `, prefix "${page.section.prefix}"` : ''})`);
    bits.push(n(page));
    lines.push(`  ${bits.join(', ')}`);
  }
  const parents = parentsOf(doc);
  if (parents.length) {
    lines.push('Parent pages (their artwork shows, unselectable, on every page that uses them; {page} in their type shows each page\'s own number):');
    for (const b of parents) {
      const users = numbering(doc).filter((x) => x.page.uses === b.id).map((x) => x.label);
      lines.push(`  ${star(b)} ${short(b.id, 'b')} ${boardTitle(doc, b, names)}, ${r(b.width)}×${r(b.height)}, ${b.mirror ? 'mirrored on left-hand pages' : 'not mirrored'}, used by ${users.length ? `pages ${users.join(', ')}` : 'no pages'}, ${n(b)}`);
    }
  } else lines.push('No parent pages yet (pages tool, op add_parent).');
  const spare = overflowOf(doc);
  if (spare) lines.push('Overflow (spare artwork, never printed):', `  ${star(spare)} ${short(spare.id, 'b')}, ${r(spare.width)}×${r(spare.height)}, ${n(spare)}`);
  return lines;
}

// The ops that only change what is shown.
const PAGE_VIEWS = new Set(['go_to', 'show']);

// The same work the Pages panel does (layout.js), named by board.
function runPages(a, names) {
  const { board: findBoard, short } = names;
  const doc = ed.doc;
  if (!doc.pdf) throw new Error('This document is not in Print Pages. run_command pdf.convert converts it (the user fills in a dialog, and a saved document becomes an untitled copy).');
  const need = (k) => { if (a[k] === undefined || a[k] === '') throw new Error(`${a.op} needs ${k}.`); return a[k]; };
  const page = (s) => { const b = findBoard(s); if (b.parent || b.overflow) throw new Error(`${s} is not a page.`); return b; };
  const parent = (s) => { const b = findBoard(s); if (!b.parent) throw new Error(`${s} is not a parent page.`); return b; };
  const live = (b) => ed.doc.artboards.find((x) => x.id === b.id);
  const before = new Set(doc.artboards.map((b) => b.id));
  const made = () => ed.doc.artboards.filter((b) => !before.has(b.id));
  // The pages named in a.pages, or a.which of them.
  const chosen = () => {
    const all = pagesOf();
    if (a.pages?.length) return a.pages.map(page);
    switch (a.which || 'all') {
      case 'all': return all;
      case 'odd': case 'right': return all.filter((_, k) => !onLeft(doc, k));
      case 'even': case 'left': return all.filter((_, k) => onLeft(doc, k));
      default: throw new Error('which must be all, odd, even, right or left.');
    }
  };
  let said = '';
  switch (a.op) {
    case 'go_to': goTo(findBoard(need('board'))); break;
    case 'show': {
      const side = need('side');
      if (side === 'parents') {
        if (!parentsOf().length) throw new Error('There are no parent pages.');
        goTo(parentsOf()[0]);
      } else showSide(side);
      break;
    }
    case 'add_pages': {
      let after = a.after ? page(a.after) : pagesOf().at(-1);
      const count = Math.max(1, Math.min(200, Math.round(a.count ?? 1)));
      for (let i = 0; i < count; i++) after = addPage({ parent: false, after: live(after) });
      if (a.parent !== undefined) applyParent(made().map((b) => b.id), a.parent ? parent(a.parent).id : '');
      said = `Added ${made().map((b) => short(b.id, 'b')).join(', ')}.`;
      break;
    }
    case 'add_parent': {
      const b = addPage({ parent: true });
      if (a.pages?.length || a.which) applyParent(chosen().map((p) => p.id), b.id);
      said = `Added parent ${short(b.id, 'b')}.`;
      break;
    }
    case 'duplicate': {
      const b = findBoard(need('board'));
      if (b.overflow) throw new Error('There is only one overflow board.');
      duplicatePage(live(b));
      said = `Added ${made().map((x) => short(x.id, 'b')).join(', ')}.`;
      break;
    }
    case 'delete': {
      const b = findBoard(need('board'));
      if (b.overflow) throw new Error('The overflow board stays.');
      if (!b.parent && pagesOf().length < 2) throw new Error('A document keeps at least one page.');
      deletePage(live(b));
      said = 'Deleted; any artwork it had is now on the overflow board.';
      break;
    }
    case 'move': {
      const b = page(need('board'));
      movePage(b.id, a.before && a.before !== 'end' ? page(a.before).id : null);
      break;
    }
    case 'apply_parent': {
      if (a.parent === undefined) throw new Error('apply_parent needs parent ("" for none).');
      const to = a.parent ? parent(a.parent).id : '';
      applyParent(chosen().map((p) => p.id), to);
      break;
    }
    case 'mirror': {
      const b = parent(need('board'));
      checkpoint();
      live(b).mirror = a.on !== false;
      changed();
      break;
    }
    case 'numbering': {
      const b = page(need('board'));
      const style = a.style ?? b.section?.style ?? '1';
      checkpoint();
      if (a.restart === false) delete live(b).section;
      // Replaced, never changed in place (doc.js).
      else live(b).section = { start: Math.max(1, Math.round(a.start ?? b.section?.start ?? 1)), style, prefix: String(a.prefix ?? b.section?.prefix ?? '') };
      changed();
      break;
    }
    case 'setup': {
      const p = ed.doc.pdf;
      checkpoint();
      ed.doc.pdf = pdfSetup({
        ...p,
        ...(a.facing !== undefined && { facing: !!a.facing }),
        ...(a.bleed !== undefined && { bleed: a.bleed }),
        ...(a.gap !== undefined && { gap: a.gap }),
        ...(a.spread !== undefined && { spread: a.spread }),
        margin: { ...p.margin, ...(a.margin || {}) },
      });
      changed();
      break;
    }
    default: throw new Error(`Unknown op ${a.op}.`);
  }
  flushChanges();
  return [said, names.boards()].filter(Boolean).join('\n');
}

// The tool itself. names: api.agent.names.
export const pagesTool = (names) => (
  {
    kind: (a) => (PAGE_VIEWS.has(a?.op) ? 'view' : 'edit'),
    name: 'pages',
    description: `The pages of a document in Print Pages, as the Pages panel does them. Ops:
go_to {board}: show a page, parent or the overflow and make it the active board.
show {side: pages | parents | overflow}.
add_pages {after?, count?, parent?}: new pages after a page (default at the end); parent is the parent they use ("" for none; default that of the page before).
add_parent {pages? | which?}: a new parent page, optionally applied to pages.
duplicate {board}: a copy of a page or parent with its artwork, after it.
delete {board}: a page or parent; its artwork moves to the overflow.
move {board, before?}: moves a page before another ("end" or nothing: last), its artwork with it.
apply_parent {parent, pages? | which?}: the parent those pages use ("" for none). which is all, odd/right or even/left; default all.
mirror {board, on?}: whether a parent swaps left and right on left-hand pages (default on).
numbering {board, start?, style?, prefix?, restart?}: numbering starts afresh at this page (styles ${NUMBER_STYLES.join(' ')}); restart false carries on from the page before.
setup {facing?, bleed?, gap? (between rows of pages), spread? (between the two pages of a spread, at least both bleeds), margin?: {top, bottom, inside, outside}}.
Answers with the pages as they now are.`,
    input_schema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['go_to', 'show', 'add_pages', 'add_parent', 'duplicate', 'delete', 'move', 'apply_parent', 'mirror', 'numbering', 'setup'] },
        board: names.boardInput('to act on'),
        side: { type: 'string', enum: ['pages', 'parents', 'overflow'] },
        after: { type: 'string', description: 'add_pages: the page they follow.' },
        before: { type: 'string', description: 'move: the page it goes before, or "end".' },
        count: { type: 'number' },
        parent: { type: 'string', description: 'A parent page (b7 or "A-Parent"), or "" for none.' },
        pages: { type: 'array', items: { type: 'string' }, description: 'Pages (b3 or printed numbers).' },
        which: { type: 'string', enum: ['all', 'odd', 'even', 'right', 'left'] },
        on: { type: 'boolean' },
        start: { type: 'number' }, style: { type: 'string', enum: NUMBER_STYLES }, prefix: { type: 'string' }, restart: { type: 'boolean' },
        facing: { type: 'boolean' }, bleed: { type: 'number' }, gap: { type: 'number' }, spread: { type: 'number' },
        margin: { type: 'object', properties: { top: { type: 'number' }, bottom: { type: 'number' }, inside: { type: 'number' }, outside: { type: 'number' } } },
      },
      required: ['op'],
    },
    run: (a) => runPages(a, names),
    // A board given by its printed page number reads better as "page 3".
    label: (a) => `Pages: ${String(a.op ?? '').replace(/_/g, ' ')}${a.board ? ` ${/^(\d+|[ivxlcdm]+)$/i.test(String(a.board)) ? `page ${a.board}` : a.board}` : ''}`,
  }
);
