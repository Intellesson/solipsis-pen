// Document Chain for agents: the chain read and worked on as one continuous
// document. chain lists and runs the chain (members, chain page numbers,
// opening, going to a page, saving); chain_find searches
// every member at once; chain_read lists chain pages as get_document would;
// chain_each runs any other Agent Backdoor tool in each member, on the objects
// chain_find found or on chain pages. Objects keep the short names (o12) the
// other tools use, which are unique across every open document.

import { ed, changed, boundsOf } from '/js/editor.js';
import { eachObject, findObject } from '/js/doc.js';
import { pagesOf, labels, homeOf, PAGE_MARK, PAGES_MARK } from '/js/boards.js';
import { switchTo, documentList } from '/js/tabs.js';
import { runTool, kindOf, toolDefinitions } from '/js/claude-tools.js';
import * as chain from './chain.js';
import { checkHalt, gate, stepGate } from '/js/halt.js';
import { movePages, numberMoved } from './move.js';
import { numberChain } from './numbers.js';

const ANSWER_LIMIT = 19000;
const r1 = (v) => Math.round(v * 10) / 10;

function needChain(name) {
  if (name !== undefined && name !== '') {
    const list = chain.chains(), want = String(name).trim().toLowerCase();
    const c = /^\d+$/.test(want) ? list[Number(want) - 1] : list.find((x) => x.name.toLowerCase() === want);
    if (!c) throw new Error(`There is no chain "${name}". Chains: ${list.map((x, i) => `${i + 1}. ${x.name}`).join(', ') || 'none'}.`);
    return c;
  }
  const c = chain.current();
  if (!c) throw new Error('There is no document chain yet. Make one with chain action "make" (or Extensions > Document Chain > New Chain…).');
  if (!c.members.length) throw new Error(`The chain "${c.name}" has no documents in it yet: chain action "add" with their paths.`);
  return c;
}
const allOpen = (c) => !!c && c.members.every((m) => chain.tabOf(m));

// ---------- members and pages, as an agent writes them ----------

// "1,3-5" or names -> member indexes, in chain order.
function membersOf(c, spec) {
  if (spec == null || spec === '' || (Array.isArray(spec) && !spec.length)) return c.members.map((_, i) => i);
  const parts = (Array.isArray(spec) ? spec : String(spec).split(',')).map((s) => String(s).trim()).filter(Boolean);
  const out = new Set();
  for (const p of parts) {
    const span = /^(\d+)\s*-\s*(\d+)$/.exec(p);
    if (span) for (let i = Number(span[1]); i <= Number(span[2]); i++) out.add(chain.findMember(c, String(i)));
    else out.add(chain.findMember(c, p));
  }
  return [...out].sort((a, b) => a - b);
}

// "1-20, 25, 3:4, 3:1-5, all" -> [{ member, index }] (index from 0 in its
// member's pages). Plain numbers are chain pages; m:p is page p of member m.
async function pagesIn(c, spec) {
  const out = [], seen = new Set();
  const add = (member, index) => { const k = `${member}:${index}`; if (!seen.has(k)) { seen.add(k); out.push({ member, index }); } };
  for (const raw of String(spec).split(',').map((s) => s.trim()).filter(Boolean)) {
    if (/^all$/i.test(raw)) {
      await chain.learnPages(c);
      c.members.forEach((m, i) => { for (let k = 0; k < m.pages; k++) add(i, k); });
      continue;
    }
    const local = /^([^:]+):\s*(\d+)(?:\s*-\s*(\d+))?$/.exec(raw);
    if (local) {
      const i = chain.findMember(c, local[1]);
      if (c.members[i].pages == null) await chain.bring(c, i);
      const from = Number(local[2]), to = Number(local[3] || local[2]);
      for (let p = from; p <= to; p++) {
        if (p < 1 || p > c.members[i].pages) throw new Error(`${chain.stem(c.members[i].path)} has ${c.members[i].pages} pages; there is no page ${p}.`);
        add(i, p - 1);
      }
      continue;
    }
    const span = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(raw);
    if (!span) throw new Error(`"${raw}" isn't a page: give chain pages (12, 12-20) or a member's own (3:4, 3:1-5), or all.`);
    const from = Number(span[1]), to = Number(span[2] || span[1]);
    if (to - from > 5000) throw new Error('That is too many pages at once.');
    for (let n = from; n <= to; n++) { const at = await chain.locate(c, n); add(at.member, at.index); }
  }
  return out.sort((a, b) => a.member - b.member || a.index - b.index);
}

// Runs fn, then brings back the document that was in front before it, and
// closes what the chain's opening allows.
let front = null;
async function withFront(c, fn) {
  if (front != null) return fn();
  front = chain.frontTab()?.id ?? null;
  const keep = front;
  try {
    return await fn();
  } finally {
    front = null;
    if (keep != null && documentList().some((d) => d.id === keep)) await switchTo({ id: keep });
    changed();
    await chain.trim(c);
  }
}

// Runs fn(i) with each member i in front in turn, opening it if need be. In
// 'needed', members are closed again as it goes (the least recently used,
// without unsaved changes), so no more than keep are open at a time.
async function inEach(c, which, fn) {
  const step = stepGate();
  for (const i of which) {
    await step();
    await chain.bring(c, i);
    await fn(i);
    await chain.trim(c, front);
  }
}

const memberTitle = (c, i) => {
  const r = chain.ranges(c)[i], m = c.members[i];
  const span = r.from == null ? 'chain pages not known yet' : r.to == null ? `chain pages from ${r.from}` : m.pages ? `chain pages ${r.from}-${r.to}` : 'no pages';
  return `${i + 1}. ${chain.stem(m.path)} (${span})`;
};

// ---------- what objects are ----------

const plain = (s) => String(s ?? '').replaceAll(PAGE_MARK, '{page}').replaceAll(PAGES_MARK, '{pages}');
const kindOfObject = (o) => (o.text ? 'type' : o.image ? 'image' : o.compound ? 'compound path' : 'path');
const paint = (v) => (typeof v === 'string' ? v : v ? 'gradient' : 'none');
const typeValues = (o, k) => [o.text?.[k], ...(o.text?.runs || []).map((r) => r?.[k])].filter((v) => v != null);

function toMatch(text) {
  if (text == null || text === '') return null;
  const rx = /^\/(.+)\/([gimsuy]*)$/s.exec(String(text));
  if (rx) return new RegExp(rx[1], rx[2].replace('g', '') || 'i');
  return new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

// A test for objects from chain_find's filters.
function matcher(f = {}) {
  const words = toMatch(f.text), name = f.name ? String(f.name).toLowerCase() : null;
  const kind = f.kind ? String(f.kind).toLowerCase().replace(/^text$/, 'type') : null;
  const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  return (o) => {
    if (kind && kindOfObject(o) !== kind) return false;
    if (words && !(o.text && words.test(plain(o.text.content)))) return false;
    if (f.family && !typeValues(o, 'family').some((v) => eq(v, f.family))) return false;
    if (f.style && !typeValues(o, 'style').some((v) => eq(v, f.style))) return false;
    if (f.size != null && !typeValues(o, 'size').some((v) => Math.abs(v - f.size) < 0.05)) return false;
    if (f.fill && !(eq(paint(o.fill), f.fill) || typeValues(o, 'fill').some((v) => eq(paint(v), f.fill)))) return false;
    if (f.stroke && !eq(paint(o.stroke), f.stroke)) return false;
    if (name && !String(o.name || '').toLowerCase().includes(name)) return false;
    return true;
  };
}
const hasFilter = (f) => f && ['text', 'family', 'style', 'size', 'fill', 'stroke', 'name', 'kind'].some((k) => f[k] != null && f[k] !== '');

// Object id -> the page (board) it is on, for the document in front.
function pageHomes(doc = ed.doc) {
  const pages = pagesOf(doc), out = new Map();
  for (const [o] of eachObject(doc)) {
    const b = boundsOf([o]);
    out.set(o.id, b ? homeOf(b, pages) : null);
  }
  return out;
}

function describe(o, board, names) {
  const b = boundsOf([o]);
  const at = b && board ? ` at ${r1(b.x - board.x)},${r1(b.y - board.y)} ${r1(b.w)}×${r1(b.h)}` : '';
  const n = names.short(o.id, 'o'), label = o.name ? ` "${o.name}"` : '';
  const flags = `${o.visible === false ? ' hidden' : ''}${o.locked ? ' locked' : ''}`;
  if (o.text) {
    const t = o.text, words = plain(t.content).replace(/\n/g, '⏎');
    const runs = t.runs?.length ? `, ${t.runs.length} styled runs` : '';
    return `${n}${label} type "${words.length > 200 ? `${words.slice(0, 200)}…` : words}" ${t.family} ${t.style} ${r1(t.size)}px ${t.align || 'left'}, fill ${paint(o.fill)}${runs}${at}${flags}`;
  }
  return `${n}${label} ${kindOfObject(o)}, fill ${paint(o.fill)}, stroke ${paint(o.stroke)}${o.stroke && o.stroke !== 'none' ? ` ${r1(o.strokeWidth)}` : ''}${at}${flags}`;
}

const cut = (lines, limit = ANSWER_LIMIT) => {
  let used = 0;
  const out = [];
  for (const l of lines) {
    if (used + l.length > limit) { out.push(`… cut here (${lines.length - out.length} more lines): narrow the pages or the search.`); break; }
    out.push(l);
    used += l.length + 1;
  }
  return out.join('\n');
};

// ---------- the tools ----------

const describeChain = (c) => {
  const ranges = chain.ranges(c), list = documentList(), front = chain.pageInFront(c), end = chain.total(c);
  const lines = [`Chain "${c.name}": ${c.members.length} documents, ${end != null ? `${end} chain pages` : 'page count not known until every member has been opened once'}. ${c.file ? `File: ${c.file}.` : 'No file of its own yet (Save All in Chain gives it one).'} Opening: as needed, at most ${c.keep} kept open (members with unsaved changes always stay open).${front != null ? ` In front: chain page ${front}.` : ''}`];
  c.members.forEach((m, i) => {
    const t = chain.tabOf(m, list), r = ranges[i];
    const span = r.from == null ? 'pages not known' : r.to == null ? `from chain page ${r.from}, its page count not known` : m.pages ? `chain pages ${r.from}-${r.to} (its own 1-${m.pages})` : 'no pages';
    const st = t ? `open${t.active ? ', the one you work on' : ''}${t.dirty ? ', unsaved changes' : ''}` : 'not open';
    lines.push(`  ${i + 1}. ${chain.stem(m.path)}: ${span}; ${st}. ${m.path}`);
  });
  return lines.join('\n');
};

export function chainTool(names) {
  return {
    name: 'chain',
    description: 'Document Chain: several documents (separate files) read and worked on as one continuous document, in a set order. Chain page 1 is the first page of the first member and each member carries on from the one before; a member\'s own page is written m:p (3:4 is page 4 of member 3). Each member opens in a tab of its own; chain_find, chain_read and chain_each work across them all.\nactions: list (default: the chains, and the members of the one in use with their chain pages and whether each is open); use {chain}; make {name, paths?} (paths in order; none: the open documents); add {paths}; remove {member}; move {member, to}; opening {keep} (a member opens when it is gone to, and the least recently used ones without unsaved changes close, keeping keep open; members never all open at once); open {member} (brings that member to the front); close (closes the members with no unsaved changes); go_to {page} (a chain page, or m:p; brings that member to the front); save (saves the chain\'s file and every member with unsaved changes, each to its own file; one that came from an .ai file and was never saved goes beside it as our own document, never over a file that is there); update_numbering (each member\'s first page carries on from the previous member\'s last, as an InDesign book; members changed are left unsaved); page_numbers {replace?, own_colours?} (every member gets the automatic page numbers of the document in front, set up there first, numbered on through the chain; replace takes away hand-placed numbers that look like its styles, whatever their colours; the numbers in each member keep their own colours unless own_colours is false); move_pages {member, pages, to, where, page?, copy?} (InDesign\'s Move Pages: pages of member, e.g. "2-4" by their printed numbers or the numbers their artboards are named with, or "all", go to member to, where "start", "end", "before" or "after" page; copy keeps them in the source too; the numbering then carries on; a member all of whose pages move leaves the chain, its file untouched). Members are named by number from 1 or by file name.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'use', 'make', 'add', 'remove', 'move', 'opening', 'open', 'close', 'go_to', 'save', 'update_numbering', 'page_numbers', 'move_pages'] },
        chain: { type: 'string', description: 'use: the chain\'s name or number.' },
        name: { type: 'string', description: 'make: the new chain\'s name.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'make, add: full paths of the files, in order.' },
        member: { type: 'string', description: 'A member: its number from 1 or its file name.' },
        to: { type: 'string', description: 'move: its new place, from 1. move_pages: the member the pages go to (number or name).' },
        pages: { type: 'string', description: 'move_pages: the pages, e.g. "2" or "2-4".' },
        where: { type: 'string', enum: ['start', 'end', 'before', 'after'], description: 'move_pages: where in the destination (default end).' },
        replace: { type: 'boolean', description: 'page_numbers: take the hand-placed numbers away.' },
        own_colours: { type: 'boolean', description: 'page_numbers: each member\'s numbers keep their own colours (default true).' },
        copy: { type: 'boolean', description: 'move_pages: copy rather than move.' },
        keep: { type: 'number' },
        page: { type: 'string', description: 'go_to: a chain page ("57") or a member\'s own page ("3:5"). move_pages: the destination\'s page for before/after.' },
      },
    },
    kind: (a) => {
      const act = a?.action || 'list';
      if (act === 'list') return 'read';
      if (['use', 'make', 'add', 'remove', 'move', 'opening'].includes(act)) return 'view';
      if (act === 'update_numbering' || act === 'page_numbers' || act === 'move_pages') return 'edit';
      return 'outward';
    },
    label: (a) => {
      const act = a?.action || 'list';
      return {
        list: 'List the document chain', use: `Use the chain ${a.chain}`, make: `Make the chain "${a.name || 'Chain'}"`, add: 'Add documents to the chain',
        remove: `Take ${a.member} out of the chain`, move: `Move ${a.member} in the chain`, opening: 'Set how the chain opens', open: `Open ${a.member || 1} of the chain`,
        close: 'Close the chain', go_to: `Go to chain page ${a.page}`, save: 'Save every document in the chain',
        update_numbering: 'Update the chain\'s numbering', page_numbers: `${a.replace ? 'Replace the hand-placed' : 'Set the'} page numbers across the chain`, move_pages: `${a.copy ? 'Copy' : 'Move'} pages ${a.pages} of ${a.member} to ${a.to}`,
      }[act] || 'Document Chain';
    },
    async run(a = {}) {
      const act = a.action || 'list';
      if (act === 'list') {
        const list = chain.chains();
        if (!list.length) return 'There are no document chains yet. Make one with action "make".';
        const cur = chain.current();
        return [`Chains: ${list.map((c, i) => `${c === cur ? '*' : ''}${i + 1}. ${c.name}`).join(', ')} (* in use).`, describeChain(cur)].join('\n');
      }
      if (act === 'use') { const c = needChain(a.chain ?? ''); chain.use(c); chain.sync(c); return describeChain(c); }
      if (act === 'make') {
        let paths = (a.paths || []).map(String);
        if (!paths.length) paths = await openPaths();
        const c = chain.makeChain(a.name || 'Chain', []);
        // In the order given, not by name.
        c.members.push(...[...new Set(paths)].map((p) => ({ path: p, pages: null, first: null, last: null })));
        chain.save();
        chain.sync(c);
        return `Made the chain and put it in use. Paths are not checked until a member is opened.\n${describeChain(c)}`;
      }
      const c = chain.current();
      if (!c) throw new Error('There is no document chain yet. Make one with action "make".');
      switch (act) {
        case 'add': {
          if (!a.paths?.length) throw new Error('add needs paths.');
          const have = new Set(c.members.map((m) => m.path.toLowerCase()));
          let n = 0;
          for (const p of a.paths.map(String)) if (!have.has(p.toLowerCase())) { c.members.push({ path: p, pages: null, first: null, last: null }); have.add(p.toLowerCase()); n++; }
          await chain.keepChain(c);
          chain.sync(c);
          return `Added ${n}, at the end, in the order given.\n${describeChain(c)}`;
        }
        case 'remove': chain.removeMember(c, chain.findMember(c, a.member)); await chain.keepChain(c); return describeChain(c);
        case 'move': chain.moveMember(c, chain.findMember(c, a.member), Math.round(Number(a.to)) - 1); await chain.keepChain(c); return describeChain(c);
        case 'opening': chain.setOpening(c, a.keep); await chain.keepChain(c); await chain.trim(c); return describeChain(c);
        case 'update_numbering': {
          needChain();
          const r = await chain.updateNumbering(c, { all: true });
          return `${r.changed.length ? `Numbering carried on in ${r.changed.join(', ')} (left unsaved).` : 'The numbering was right.'}${r.failed.length ? ` Not numbered: ${r.failed.join('; ')}.` : ''}\n${describeChain(c)}`;
        }
        case 'page_numbers': {
          needChain();
          const lines = await numberChain(c, { replace: !!a.replace, keepColours: a.own_colours !== false, asked: true });
          return `Every member has the page numbers of the document in front; those changed are left unsaved.\n${lines.join('\n')}`;
        }
        case 'move_pages': {
          needChain();
          const src = chain.findMember(c, a.member ?? String(chain.frontMember(c) + 1)), dst = chain.findMember(c, a.to);
          const r = await movePages(c, src, a.pages, dst, a.where || 'end', a.page, !a.copy);
          const [from, join] = numberMoved(r, !!a.copy);
          const n = await chain.updateNumbering(c, { from, join });
          return `${a.copy ? 'Copied' : 'Moved'} ${r.moved} page${r.moved === 1 ? '' : 's'}; ${chain.stem(c.members[r.dst].path)} is in front. ${r.left ? `All of ${r.left}'s pages moved, so it left the chain; its file is as it was. ` : ''}What changed is left unsaved.${n.changed.length ? ` Numbering carried on in ${n.changed.join(', ')}.` : ''}${n.failed.length ? ` Not numbered: ${n.failed.join('; ')}.` : ''}\n${describeChain(c)}`;
        }
        case 'open': {
          needChain();
          await chain.bring(c, a.member ? chain.findMember(c, a.member) : 0);
          return describeChain(c);
        }
        case 'close': {
          const left = await chain.closeAll(c);
          return `${left.length ? `These have unsaved changes, so they stay open: ${left.join(', ')}.` : 'Closed every member.'}\n${describeChain(c)}`;
        }
        case 'go_to': {
          needChain();
          const [at] = await pagesIn(c, a.page ?? '');
          if (!at) throw new Error('go_to needs a page.');
          await chain.bring(c, at.member);
          await chain.showPage(at.index);
          await chain.trim(c);
          const r = chain.ranges(c)[at.member];
          return `Showing ${chain.stem(c.members[at.member].path)}, its page ${at.index + 1}${r.from != null ? ` (chain page ${r.from + at.index})` : ''}. It is the document you work on now: get_document and the other tools work on it.`;
        }
        case 'save': {
          needChain();
          const r = await chain.saveAll(c, { beside: true });
          if (c.file && (!c.unwritten || !chain.unsaved(c).length)) await chain.saveChainFile(c);
          return `Saved ${r.saved.length}${r.saved.length ? ` (${r.saved.join(', ')})` : ''}.${r.failed.length ? ` Not saved: ${r.failed.join('; ')}.` : ''}\n${describeChain(c)}`;
        }
        default: throw new Error(`Unknown action ${act}.`);
      }
    },
  };
}

// The paths of the open documents, for a chain made from them. One that came
// from another kind of file (an Illustrator file opens untitled) is found on
// the recent list by its name.
export async function openPaths() {
  const recent = await window.bridge.recentFiles().catch(() => []);
  const out = [];
  for (const d of documentList()) {
    if (d.path) { out.push(d.path); continue; }
    const hit = recent.find((f) => !f.missing && chain.stem(f.path).toLowerCase() === d.name.toLowerCase());
    if (hit) out.push(hit.path);
  }
  return out;
}

const FILTERS = {
  text: { type: 'string', description: 'Words in type (any case), or a /regular expression/flags.' },
  family: { type: 'string', description: 'Font family, e.g. Quicksand (styled runs count).' },
  style: { type: 'string', description: 'Font style, e.g. Bold.' },
  size: { type: 'number', description: 'Type size in px.' },
  fill: { type: 'string', description: '#rrggbb (a styled run\'s fill counts too).' },
  stroke: { type: 'string', description: '#rrggbb.' },
  kind: { type: 'string', enum: ['type', 'path', 'compound path', 'image'] },
  name: { type: 'string', description: 'Part of the object\'s name.' },
};
const PAGES = { type: 'string', description: 'Chain pages: "12", "12-20", "3:4" (member 3, its page 4), "3:1-5", "all"; commas between.' };
const MEMBERS = { type: 'string', description: 'Members by number or name, e.g. "1,3-5" or "Chapter 2". Default all.' };

// Search the members, in chain order. Returns { lines, byMember: Map(i -> [obj ids]) }.
async function search(c, f, { pages, members, limit = 400, names }) {
  const test = matcher(f);
  const wantPages = pages ? await pagesIn(c, pages) : null;
  const which = wantPages ? [...new Set(wantPages.map((p) => p.member))] : membersOf(c, members);
  const lines = [], byMember = new Map();
  let count = 0;
  await inEach(c, which, (i) => {
    const doc = ed.doc, all = pagesOf(doc), homes = pageHomes(doc), from = chain.ranges(c)[i].from;
    const allowed = wantPages ? new Set(wantPages.filter((p) => p.member === i).map((p) => all[p.index]?.id)) : null;
    const lab = labels(doc), found = [];
    for (const [o] of eachObject(doc)) {
      const home = homes.get(o.id);
      if (allowed && !(home && allowed.has(home.id))) continue;
      if (!test(o)) continue;
      found.push([o, home]);
    }
    byMember.set(i, found.map(([o]) => o.id));
    if (!found.length) return;
    lines.push(`## ${memberTitle(c, i)}: ${found.length} found`);
    for (const [o, home] of found) {
      if (count++ >= limit) continue;
      const k = home ? all.indexOf(home) : -1;
      const where = k >= 0 ? `chain p.${from != null ? from + k : '?'} (its p.${lab.get(home.id) ?? k + 1})` : 'off the pages';
      lines.push(`- ${where}: ${describe(o, home, names)}`);
    }
  });
  if (count > limit) lines.push(`… and ${count - limit} more not listed (limit ${limit}).`);
  return { lines, byMember, count };
}

export function findTool(names) {
  return {
    name: 'chain_find',
    description: 'Searches every document in the chain at once, in chain order, as one continuous document: objects matching all the filters given (type by its words, font, size, fill; any object by kind, paint or name), optionally only on some chain pages or members. Lists each with its chain page, its own page, short name (usable by chain_each\'s ids, and by the other tools once its member is in front), wording, font and position on its page. Opens members that aren\'t open. With no filters it lists everything, so narrow with pages.',
    input_schema: { type: 'object', properties: { ...FILTERS, pages: PAGES, members: MEMBERS, limit: { type: 'number', description: 'Most objects to list (default 400).' } } },
    kind: () => (allOpen(chain.current()) ? 'read' : 'outward'),
    label: (a) => `Search the chain${a.text ? ` for "${a.text}"` : ''}`,
    async run(a = {}) {
      const c = needChain();
      return withFront(c, async () => {
        const { lines, count } = await search(c, a, { pages: a.pages, members: a.members, limit: Math.max(1, Math.min(2000, a.limit ?? 400)), names });
        return cut([`${count} found across "${c.name}".`, ...lines]);
      });
    },
  };
}

export function readTool(names) {
  return {
    name: 'chain_read',
    description: 'Reads chain pages as one continuous document: for each page, its chain number, member and own number, then its type in full (short name, wording, font, size, fill, position on the page) and how many other objects it has (detail "all" lists them too). Opens members that aren\'t open. Use it in place of get_document for reading across the chain.',
    input_schema: {
      type: 'object',
      properties: { pages: PAGES, detail: { type: 'string', enum: ['type', 'all'], description: 'type (default): the type on each page in full, other objects counted; all: every object.' } },
      required: ['pages'],
    },
    kind: () => (allOpen(chain.current()) ? 'read' : 'outward'),
    label: (a) => `Read chain pages ${a.pages}`,
    async run({ pages, detail = 'type' } = {}) {
      const c = needChain();
      return withFront(c, () => readPages(c, pages, detail, names));
    },
  };
}

async function readPages(c, pages, detail, names) {
  const want = await pagesIn(c, pages);
  const lines = [];
  await inEach(c, [...new Set(want.map((p) => p.member))], (i) => {
    const doc = ed.doc, all = pagesOf(doc), homes = pageHomes(doc), lab = labels(doc), from = chain.ranges(c)[i].from;
    const on = new Map(all.map((b) => [b.id, []]));
    for (const [o] of eachObject(doc)) { const h = homes.get(o.id); if (h && on.has(h.id)) on.get(h.id).push(o); }
    for (const p of want.filter((x) => x.member === i)) {
      const b = all[p.index], objs = on.get(b.id) || [];
      const type = objs.filter((o) => o.text), rest = objs.length - type.length;
      lines.push(`## Chain page ${from != null ? from + p.index : '?'}: ${chain.stem(c.members[i].path)}, its page ${lab.get(b.id) ?? p.index + 1} (${names.short(b.id, 'b')}, ${r1(b.width)}×${r1(b.height)})`);
      for (const o of detail === 'all' ? objs : type) lines.push(`- ${describe(o, b, names)}`);
      if (detail !== 'all') lines.push(`  (${type.length} type, ${rest} other objects)`);
    }
  });
  return cut(lines);
}

export function eachTool(names) {
  const schemaOf = (tool) => toolDefinitions().find((t) => t.name === tool)?.input_schema;
  return {
    name: 'chain_each',
    description: 'Runs another Agent Backdoor tool in each document of the chain, in chain order, bringing each to the front in turn (opening it if need be): the way to apply formatting to the whole chain at once. tool and input are as that tool takes them. Say where with one of: match (chain_find\'s filters: every matching object, given to the tool as ids, or one call per object for a tool taking id, such as set_text); ids (short names from chain_find, each sent to the member it is in); pages (chain pages, one call per page with board set to it, for tools taking board, such as create_text, insert_svg, look, get_document); or members (one call per member, as the input says). With match or ids, give members too when you know which documents they are in: otherwise every document in the chain is opened in turn, which is slow. Each member keeps its own undo. Answers each member\'s result under its name; afterwards the document that was in front is in front again.',
    input_schema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'The tool to run, e.g. set_style, set_text, transform, run_command, pages, run_script.' },
        input: { type: 'object', description: 'Its input, as that tool takes it (leave out ids, id and board when match, ids or pages give them).' },
        match: { type: 'object', description: 'chain_find\'s filters: text, family, style, size, fill, stroke, kind, name.', properties: FILTERS },
        ids: { type: 'array', items: { type: 'string' }, description: 'Short names (o12, g3) from chain_find.' },
        pages: PAGES,
        members: MEMBERS,
      },
      required: ['tool'],
    },
    kind: (a) => {
      const inner = kindOf(String(a?.tool || ''), a?.input || {});
      if (inner === 'script' || inner === 'code' || inner === 'outward') return inner;
      return allOpen(chain.current()) ? inner : 'outward';
    },
    label: (a) => `${a.tool} across the chain`,
    async run(args = {}) {
      if (/^chain/.test(String(args.tool))) throw new Error('chain_each runs the other tools, not the chain\'s own.');
      const schema = schemaOf(args.tool);
      if (!schema) throw new Error(`There is no tool ${args.tool}.`);
      const c = needChain();
      return withFront(c, () => runEach(c, schema.properties || {}, args, names));
    },
  };
}

async function runEach(c, props, { tool, input = {}, match, ids, pages, members }, names) {
      const takes = props.ids ? 'ids' : props.id ? 'id' : null;
      const parts = [];   // [header, content]
      const runOne = async (header, inp) => {
        checkHalt();
        await gate();
        const r = await runTool(tool, inp);
        parts.push([header, r.content, r.isError]);
      };

      if (pages) {
        if (!props.board) throw new Error(`${tool} takes no board, so pages can't say where it runs. Use match, ids or members.`);
        const want = await pagesIn(c, pages);
        await inEach(c, [...new Set(want.map((p) => p.member))], async (i) => {
          const all = pagesOf(ed.doc), from = chain.ranges(c)[i].from;
          for (const p of want.filter((x) => x.member === i)) {
            await runOne(`Chain page ${from != null ? from + p.index : '?'} (${chain.stem(c.members[i].path)} p.${p.index + 1})`, { ...input, board: names.short(all[p.index].id, 'b') });
          }
        });
      } else if (hasFilter(match) || ids?.length) {
        if (!takes) throw new Error(`${tool} takes no objects (no ids or id), so match and ids can't say what it works on. Use pages or members.`);
        const test = hasFilter(match) ? matcher(match) : null;
        const which = membersOf(c, members);
        await inEach(c, which, async (i) => {
          const doc = ed.doc, mine = [];
          if (test) for (const [o] of eachObject(doc)) if (test(o)) mine.push(names.short(o.id, 'o'));
          for (const s of ids || []) {
            const id = names.long(s);
            if (findObject(doc, id) || [...eachObject(doc)].some(([o]) => o.groups?.includes(id))) mine.push(s);
          }
          if (!mine.length) return;
          const head = `${memberTitle(c, i)}: ${mine.length} object${mine.length === 1 ? '' : 's'}`;
          if (takes === 'ids') await runOne(head, { ...input, ids: [...new Set(mine)] });
          else for (const s of new Set(mine)) await runOne(`${head}, ${s}`, { ...input, id: s });
        });
        if (!parts.length) return 'Nothing in the chain matched, so nothing ran.';
      } else {
        await inEach(c, membersOf(c, members), async (i) => { await runOne(memberTitle(c, i), { ...input }); });
      }

      const failed = parts.filter((p) => p[2]).length;
      const summary = `${tool} ran ${parts.length} time${parts.length === 1 ? '' : 's'} across "${c.name}"${failed ? `, ${failed} with errors` : ''}.`;
      // Pictures (look) come back as content blocks: keep them.
      if (parts.some((p) => Array.isArray(p[1]))) {
        const blocks = [{ type: 'text', text: summary }];
        for (const [h, content] of parts) {
          blocks.push({ type: 'text', text: `## ${h}` });
          if (Array.isArray(content)) blocks.push(...content); else blocks.push({ type: 'text', text: String(content) });
        }
        return blocks;
      }
      const per = Math.max(300, Math.floor(ANSWER_LIMIT / Math.max(1, parts.length)));
      return cut([summary, ...parts.map(([h, content, err]) => {
        const s = String(content);
        return `## ${h}${err ? ' (error)' : ''}\n${s.length > per ? `${s.slice(0, per)}…` : s}`;
      })]);
}
