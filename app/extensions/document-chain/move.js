// Move Pages…, as InDesign's, across the documents of a chain: pages of the
// document in front go to another member (or elsewhere in the same one),
// before or after one of its pages, or at its start or end. Each page goes
// with its artwork (whatever placement() says is on it), the pictures and
// group looks that artwork uses, what it names in its document (patterns,
// symbols, type styles, page number styles: carry.js), its inks (mergeInks)
// and, in Print Pages, the parent page it uses when the destination has none
// like it. Delete Pages After Moving (on by default) takes them out of the
// source; off, they are copied. Each document changed is one undo step and is
// left unsaved. A document all of whose pages move leaves the chain instead,
// its file as it was. Then the numbering carries on through the chain.

import { ed, changed, checkpoint, flushChanges, select, flash } from '/js/editor.js';
import { ask } from '/js/dialog.js';
import { assets, groupLooks, cloneObjects, newLayer, activeBoard, uid } from '/js/doc.js';
import { translate, transformNow } from '/js/geometry.js';
import { pagesOf, parentsOf, numbering, placement, forget, pagesInRange, units } from '/js/boards.js';
import { mergeInks } from '/js/ink.js';
import { run } from '/js/commands.js';
import * as chain from './chain.js';
import { defsOf, refsOf, colourStandIns, recolourCarried, bringDefs, numberStylesOf, bringNumberStyles, partThreads, freshThreads, backedBy, sheetFor } from './carry.js';
import { act, numberFrom } from './panel.js';

// Everything that moves with some pages of the document in front, taken as
// plain data: { pages: [{ board, units: [{ layer, objs, at }] }], parents:
// Map(id -> { board, units }), pictures: Map, looks: Map, inks, defs, styles }.
// at is a unit's place in the stacking order. Each page takes its own piece of
// a backing sheet it shares with others (carry.js).
function gather(doc, pages) {
  forget();
  const place = placement(doc), order = new Map(doc.layers.flatMap((l) => l.objects).map((o, i) => [o, i])), sheets = sheetsOf(doc);
  const take = (b) => [
    ...(place.by.get(b.id) || []).filter((u) => !sheets.has(u.objs[0])).map((u) => ({ layer: u.layer.name, objs: structuredClone(u.objs), at: order.get(u.objs[0]) })),
    ...[...sheets].filter(([, s]) => s.on.includes(b)).map(([o, s]) => ({ layer: s.layer.name, objs: [sheetFor(o, b)], at: order.get(o) })),
  ];
  const out = { pages: pages.map((b) => ({ board: structuredClone(b), units: take(b) })), parents: new Map(), pictures: new Map(), looks: new Map(), inks: doc.inks ? { ...doc.inks } : null };
  if (doc.pdf) {
    for (const p of out.pages) {
      const parent = p.board.uses && parentsOf(doc).find((b) => b.id === p.board.uses);
      if (parent && !out.parents.has(parent.id)) out.parents.set(parent.id, { board: structuredClone(parent), units: take(parent) });
    }
  }
  const all = [...out.pages, ...out.parents.values()].flatMap((p) => p.units.flatMap((u) => u.objs));
  for (const o of all) for (const g of o.groups || []) if (groupLooks.has(g)) out.looks.set(g, groupLooks.get(g));
  out.defs = defsOf(doc, all, out.looks);
  out.styles = numberStylesOf(doc, [...out.pages, ...out.parents.values()].map((p) => p.board));
  for (const ref of refsOf(all, out.looks, out.defs)) if (assets.has(ref)) out.pictures.set(ref, assets.get(ref));
  return out;
}

// The backing sheets in doc: object -> { layer, on: the pages it backs }.
function sheetsOf(doc) {
  const pages = pagesOf(doc), out = new Map();
  for (const layer of doc.layers) for (const o of layer.objects) {
    const on = backedBy(o, pages);
    if (on.length) out.set(o, { layer, on });
  }
  return out;
}

// Takes the pages (and their artwork) out of the document in front. A backing
// sheet stays while a page it backs does.
function remove(doc, pages) {
  forget();
  const place = placement(doc), gone = new Set(), sheets = sheetsOf(doc);
  for (const b of pages) for (const u of place.by.get(b.id) || []) for (const o of u.objs) gone.add(o.id);
  for (const [o, s] of sheets) if (s.on.every((b) => pages.includes(b))) gone.add(o.id); else gone.delete(o.id);
  const all = doc.layers.flatMap((l) => l.objects);
  partThreads(all.filter((o) => !gone.has(o.id)), all.filter((o) => gone.has(o.id)), uid);
  for (const l of doc.layers) if (l.objects.some((o) => gone.has(o.id))) l.objects = l.objects.filter((o) => !gone.has(o.id));
  const ids = new Set(pages.map((b) => b.id));
  const left = pagesOf(doc).filter((b) => !ids.has(b.id));
  doc.artboards = doc.artboards.filter((b) => !ids.has(b.id));
  if (ids.has(doc.activeArtboard)) doc.activeArtboard = left[0]?.id || doc.artboards[0].id;
  forget();
}

// Puts what gather() took into the document in front, its pages coming
// before the page `before` (a board id), or after the last page when null.
// Resolves the new pages' ids.
function insert(doc, got, before) {
  const objsOf = (p) => p.units.flatMap((u) => u.objs);
  const every = [...got.pages, ...got.parents.values()].flatMap(objsOf);
  // Inks, for the artwork and for the colours in what comes with it.
  const standIns = colourStandIns(every, got.looks, got.defs, got.styles);
  doc.inks = mergeInks([...every, ...standIns], got.inks || {}, doc);
  if (!doc.inks) delete doc.inks;
  const { defs, styles } = recolourCarried(standIns, every, got.looks, got.defs, got.styles);
  bringDefs(doc, every, got.looks, defs, uid);
  const styleIds = bringNumberStyles(doc, styles, uid);
  freshThreads(every, uid);
  // Pictures and looks before the copies, which find them under their own ids.
  for (const [ref, url] of got.pictures) if (!assets.has(ref)) assets.set(ref, url);
  for (const [g, look] of got.looks) if (!groupLooks.has(g)) groupLooks.set(g, look);

  // Each new board starts somewhere empty with its artwork. In Print Pages
  // that is far below the rest, and the pages are then laid out (tidy()),
  // carrying it along. Artboards stay: in rows under everything there is,
  // loose artwork included, no wider than the artboards there or five of them.
  const old = doc.artboards.filter((b) => !b.overflow), GAP = 100;
  const left = Math.min(...old.map((b) => b.x)), wide = Math.max(...old.map((b) => b.x + b.width)) - left;
  const under = doc.pdf ? 0 : Math.max(...old.map((b) => b.y + b.height), ...units(doc).map((u) => (u.b ? u.b.y + u.b.h : -Infinity)));
  let x = left, y = doc.pdf ? 1e6 : under + GAP, rowH = 0;
  // The artwork goes in once every board has its place, stacked as it was
  // across all of them: page by page, what reaches onto a neighbour covered it.
  const coming = [];
  const put = (p, extra = {}) => {
    const b = { ...structuredClone(p.board), id: uid(), ...extra };
    if (doc.pdf) { b.x = 0; b.y = y; y += b.height + 2000; } else {
      if (x > left && x + b.width > left + Math.max(wide, 5 * (b.width + GAP))) { x = left; y += rowH + GAP; rowH = 0; }
      b.x = x; b.y = y;
      x += b.width + GAP;
      rowH = Math.max(rowH, b.height);
    }
    if (b.number?.style) {
      b.number = { ...b.number, style: styleIds.get(b.number.style) };
      if (!b.number.style) delete b.number.style;
      if (!Object.keys(b.number).length) delete b.number;
    }
    const fn = translate(b.x - p.board.x, b.y - p.board.y);
    for (const u of p.units) {
      const copies = cloneObjects(u.objs);
      for (const o of copies) transformNow(o, fn);
      coming.push({ layer: u.layer, at: u.at, copies });
    }
    return b;
  };

  // Parents the destination has none like (same name and size) come too.
  const parentFor = new Map();
  if (doc.pdf) {
    for (const [id, p] of got.parents) {
      const like = parentsOf(doc).find((b) => b.name === p.board.name && Math.abs(b.width - p.board.width) < 0.5 && Math.abs(b.height - p.board.height) < 0.5);
      if (like) { parentFor.set(id, like.id); continue; }
      const nb = put(p, { parent: true });
      delete nb.uses;
      doc.artboards.push(nb);
      parentFor.set(id, nb.id);
    }
  }
  const fresh = got.pages.map((p) => {
    const nb = put(p);
    delete nb.section;
    delete nb.parent;
    delete nb.overflow;
    if (nb.uses && parentFor.has(nb.uses)) nb.uses = parentFor.get(nb.uses); else delete nb.uses;
    return nb;
  });
  for (const { layer: name, copies } of coming.sort((a, b) => a.at - b.at)) {
    let layer = doc.layers.find((l) => l.name === name);
    if (!layer) doc.layers.push(layer = newLayer(name));
    layer.objects.push(...copies);
  }
  const pages = pagesOf(doc), at = before ? doc.artboards.indexOf(pages.find((b) => b.id === before)) : (pages.length ? doc.artboards.indexOf(pages.at(-1)) + 1 : 0);
  doc.artboards.splice(at < 0 ? doc.artboards.length : at, 0, ...fresh);
  doc.activeArtboard = fresh[0].id;
  forget();
  return fresh.map((b) => b.id);
}

// The pages a range names in a document: 'all', their printed numbers or
// places (pagesInRange), else the numbers their artboards are named with
// ("127-132" for Page 127 to Page 132). Null when it names none.
export function pagesNamed(doc, spec) {
  const text = String(spec || '').trim(), pages = pagesOf(doc);
  if (!text) return null;
  if (/^all$/i.test(text)) return pages;
  const found = pagesInRange(doc, text);
  if (found) return found;
  const at = (s) => {
    const hits = pages.filter((b) => b.name.toLowerCase() === s.toLowerCase() || (/^\d+$/.test(s) && /(\d+)\s*$/.exec(b.name)?.[1] === s));
    return hits.length === 1 ? pages.indexOf(hits[0]) : -1;
  };
  const picked = new Set();
  for (const part of text.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const whole = at(part), ends = part.split(/\s*[-\u2013]\s*/).map(at);
    if (whole >= 0) picked.add(whole);
    else if (ends.length === 2 && ends[0] >= 0 && ends[1] >= 0) for (let k = Math.min(...ends); k <= Math.max(...ends); k++) picked.add(k);
    else return null;
  }
  return pages.filter((_, k) => picked.has(k));
}

// The page a destination names: its id.
function pageNamed(doc, text) {
  const [b] = pagesNamed(doc, text) || [];
  if (!b) throw new Error(`There is no page ${text} there.`);
  return b.id;
}

// Moves (or copies) pages from member src, in front, to member dst.
// where: 'start', 'end', 'before' or 'after' (page: a page of dst). When all
// of src's pages move, src leaves the chain and its document is left alone.
// Resolves { ids, moved, left: src's name if it left the chain, src, dst: the
// members' numbers now (src null if it left) }.
export async function movePages(c, src, spec, dst, where, page, del = true) {
  await chain.bring(c, src);
  const doc = ed.doc, pages = pagesNamed(doc, spec);
  if (!pages?.length) throw new Error(`"${spec}" names no pages. Use page numbers, such as 2 or 2-4.`);
  const same = dst === src;
  const whole = del && !same && pages.length >= pagesOf(doc).length;
  if (whole) del = false;
  // Where they go, worked out before anything changes (in the same document
  // the page named may be one that moves).
  let anchor = null;   // board id the pages go before, or null for the end
  const resolve = (d) => {
    const list = pagesOf(d);
    if (where === 'start') return list[0]?.id ?? null;
    if (where === 'end') return null;
    const id = pageNamed(d, page);
    if (same && del && pages.some((b) => b.id === id)) throw new Error('The pages can\'t go before or after one of themselves.');
    if (where === 'before') return id;
    const k = list.findIndex((b) => b.id === id);
    // After it: before the next page that stays.
    for (let j = k + 1; j < list.length; j++) if (!(same && del && pages.some((b) => b.id === list[j].id))) return list[j].id;
    return null;
  };
  if (same) anchor = resolve(doc);
  const got = gather(doc, pages);

  // The source first, while it is in front (so the artwork taken is exactly
  // what goes); put back if the destination can't take them.
  if (del) {
    checkpoint();
    remove(ed.doc, pages);
    if (same) {
      const ids = insert(ed.doc, got, anchor);
      select([]);
      changed();
      flushChanges();
      return { ids, moved: pages.length, left: null, src, dst };
    }
    select([]);
    changed();
    flushChanges();
  }
  try {
    await chain.bring(c, dst);
    if (!same) anchor = resolve(ed.doc);
  } catch (err) {
    if (del) {
      await chain.bring(c, src).catch(() => {});
      run('edit.undo');
    }
    throw err;
  }
  checkpoint();
  const ids = insert(ed.doc, got, anchor);
  select([]);
  changed();
  flushChanges();
  if (!whole) return { ids, moved: pages.length, left: null, src, dst };
  const left = chain.stem(c.members[src].path);
  await chain.leave(c, src);
  return { ids, moved: pages.length, left, src: null, dst: dst > src ? dst - 1 : dst };
}

// Where the numbering carries on from after a move, and the members whose
// undo step it is part of (a copy leaves its source with none).
export function numberMoved(r, copied = false) {
  const both = [r.src, r.dst].filter((k) => k != null);
  return [Math.min(...both), copied ? [r.dst] : both];
}

// The dialog, for the document in front.
export const movePagesDialog = () => act(async () => {
  const at = chain.chainInFront();
  if (!at) throw new Error('Move Pages works on a document in the chain in use: bring one to the front first.');
  const { c, i } = at, doc = ed.doc;
  const nums = numbering(doc), here = activeBoard(doc), own = nums.find((p) => p.page.id === here?.id);
  const v = await ask('Move Pages', [
    { key: 'which', label: 'Move:', value: 'some', options: [['some', 'Pages'], ['all', 'All Pages']] },
    { key: 'pages', label: 'Pages:', text: true, value: own?.label || nums[0]?.label || '1' },
    { key: 'where', label: 'Destination:', value: 'end', options: [['end', 'At End of Document'], ['start', 'At Start of Document'], ['after', 'After Page'], ['before', 'Before Page']] },
    { key: 'page', label: 'Page:', text: true, value: '1' },
    { key: 'to', label: 'Move to:', value: String(i + 1 < c.members.length ? i + 1 : i), options: c.members.map((m, k) => [String(k), `${k + 1}. ${chain.stem(m.path)}${k === i ? ' (this document)' : ''}`]) },
    { key: 'del', label: 'Delete Pages After Moving', check: true, value: true },
  ], ['OK']);
  if (!v) return;
  const dst = Number(v.to);
  const r = await movePages(c, i, v.which === 'all' ? 'all' : v.pages, dst, v.where, v.page, v.del);
  await numberFrom(c, ...numberMoved(r, !v.del));
  // The destination in front, showing the first page that came.
  await chain.bring(c, r.dst).catch(() => {});
  if (r.ids[0] && ed.doc.artboards.some((b) => b.id === r.ids[0])) { ed.doc.activeArtboard = r.ids[0]; changed('view'); run('view.fit'); }
  if (r.left) flash(`${r.left} left the chain: all its pages are here now. Its file is as it was.`);
});
