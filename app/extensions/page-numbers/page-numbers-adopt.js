// Taking over a book whose page numbers were placed by hand.
//
// Use Selection as Page Number reads one hand-made badge (a group of shapes
// and one piece of type holding a number) into a page number style: the
// type's lettering, the shapes as the badge's artwork (kept as they are, in
// the badge's own box, with the corner they were made for), and the place and
// offsets from where it sits on its page. If its number isn't the number its
// page has now, the numbering is made to start so that it is.
//
// Replace Hand-Placed Numbers then finds the badges on the pages that look
// like a style's (the same shapes, sizes and colours within a tolerance, one
// piece of type holding a short number, sitting where a number can sit),
// lists them before anything happens, and on OK removes them in one undo
// step and gives each page the choice its old number implies: none means
// hidden, one at the top means top. Anything off the pages, on a locked or
// hidden layer, or not clearly a match is left alone.

import { ed, changed, checkpoint, flash, selectedObjects } from '/js/editor.js';
import { numberStyle, pageNumberSetup, uid } from '/js/doc.js';
import { bounds, unionBounds, transformNow, translate } from '/js/geometry.js';
import { tell } from '/js/dialog.js';
import { PAGE_MARK, PAGES_MARK } from '/js/type.js';
import { pagesOf, numbering, placement, homeOf, boardTitle } from '/js/boards.js';
import { placeNumber, setOwn, sideOn } from './page-numbers.js';
import { NAME } from '/js/brand.js';

// A short number: digits, roman numerals or a letter or two, perhaps with a
// little prefix.
const NUMBERISH = /^[^\s\d]{0,6}\s?(\d{1,4}|[ivxlcdm]{1,8}|[a-z]{1,2})$/i;

// What a piece of type shows, page number markers set as their numbers.
const shown = (o) => o.text.content.replace(PAGE_MARK, o.text.page || '').replace(PAGES_MARK, o.text.pages || '').trim();

// The lettering of a piece of type as it shows: its first run's font and
// colour, its size as scaled by its matrix.
function letteringOf(o) {
  const t = o.text, first = t.runs?.[0] || {}, m = t.m;
  const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  const fill = first.fill || o.fill;
  return {
    family: first.family || t.family,
    style: first.style || t.style,
    size: Math.round((first.size || t.size) * scale * 1000) / 1000,
    tracking: first.tracking ?? t.tracking ?? 0,
    color: typeof fill === 'string' && fill !== 'none' ? fill : typeof fill === 'object' ? fill.stops[0][1] : '#000000',
  };
}

const partsOf = (objs) => ({
  texts: objs.filter((o) => o.text && o.visible),
  shapes: objs.filter((o) => !o.text && o.visible && !o.clip && !o.mask && o.nodes.length > 1),
});

// Where a box sits on a page: { v, side, dx, dy }.
function whereOn(box, page) {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const side = cx < page.x + page.width / 3 ? 'left' : cx > page.x + (page.width * 2) / 3 ? 'right' : 'center';
  const v = cy < page.y + page.height / 2 ? 'top' : 'bottom';
  return {
    v, side,
    dx: side === 'left' ? box.x - page.x : side === 'right' ? page.x + page.width - box.x - box.w : 0,
    dy: v === 'top' ? box.y - page.y : page.y + page.height - box.y - box.h,
  };
}

// The start number the section holding page must have for it to be number n
// (null when it already is, or can't be).
function startFor(doc, page, n) {
  const pages = pagesOf(doc), i = pages.indexOf(page);
  let from = 0;
  for (let k = i; k >= 0; k--) if (pages[k].section) { from = k; break; }
  const start = n - (i - from);
  return start >= 1 && start <= 99999 ? { board: pages[from], start } : null;
}

// Reads the selection as a hand-made page number: { style, start, page,
// note } or { error }. start: { board, start } when the numbering has to
// change for the badge's page to have the number it shows.
export function readSelection(doc = ed.doc) {
  const objs = selectedObjects();
  const { texts, shapes } = partsOf(objs);
  const ask = 'Select one hand-made page number: its shapes and the one piece of type holding the number.';
  if (!objs.length) return { error: ask };
  if (texts.length !== 1) return { error: texts.length ? `${ask} This has ${texts.length} pieces of type.` : ask };
  const t = texts[0], digits = shown(t);
  if (!NUMBERISH.test(digits)) return { error: `The type should hold just a number, not "${digits.slice(0, 20)}".` };
  const tb = bounds(t);
  const box = unionBounds(shapes.map((o) => bounds(o))) || tb;
  const page = box && homeOf(box, pagesOf(doc));
  if (!page) return { error: `Put the page number on a page first: ${NAME} reads its place from where it sits.` };
  const at = whereOn(box, page);
  const entry = numbering(doc).find((e) => e.page === page);
  const value = /^\d+$/.test(digits.replace(/^\D+/, '')) ? Number(digits.replace(/^\D+/, '')) : null;
  const start = value !== null && value !== entry.n ? startFor(doc, page, value) : null;
  const n = start ? value : entry.n;
  const h = at.side === 'center' ? 'center' : sideOn('outside', n) === at.side ? 'outside' : 'inside';
  const style = {
    ...letteringOf(t), v: at.v, h, dx: Math.round(at.dx * 100) / 100, dy: Math.round(at.dy * 100) / 100, nx: 0, ny: 0,
    badge: shapes.length ? 'art' : 'none',
  };
  if (shapes.length) {
    const fn = translate(-box.x, -box.y);
    style.art = {
      w: box.w, h: box.h,
      corner: `${at.v === 'top' ? 't' : 'b'}${at.side === 'right' ? 'r' : 'l'}`,
      cx: tb.x + tb.w / 2 - box.x, cy: tb.y + tb.h / 2 - box.y,
      objs: shapes.map((o) => {
        const { groups, clip, mask, ...c } = structuredClone(o);
        c.id = uid();
        transformNow(c, fn);
        return c;
      }),
    };
  }
  const where = `${at.v === 'top' ? 'top' : 'bottom'} ${h === 'center' ? 'centre' : h}`;
  return {
    style, start, page,
    note: `From ${boardTitle(doc, page)}: ${style.family} ${style.style} ${Math.round(style.size * 10) / 10} pt, ${shapes.length ? `${shapes.length} shape${shapes.length === 1 ? '' : 's'} as the badge` : 'no badge'}, ${where}.${start ? ` Numbering will start at ${start.start} so that this page is ${value}.` : ''}`,
  };
}

// Type > Use Selection as Page Number: the default style becomes the
// selected badge, and numbers are switched on. One undo step.
export function useSelection() {
  const doc = ed.doc, r = readSelection(doc);
  if (r.error) { flash(r.error); return false; }
  checkpoint();
  const setup = doc.pageNumbers || pageNumberSetup({});
  const first = setup.styles[0];
  const style = numberStyle({ ...first, ...r.style, id: first.id, name: first.name });
  doc.pageNumbers = { ...setup, on: true, styles: [style, ...setup.styles.slice(1)] };
  if (r.start) r.start.board.section = { start: r.start.start, style: r.start.board.section?.style || '1', prefix: r.start.board.section?.prefix || '' };
  changed();
  flash(`${r.note} The hand-placed numbers are still there: Type > Replace Hand-Placed Numbers takes them away.`);
  return true;
}

// ---------- finding hand-placed numbers ----------

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const solid = (p) => (typeof p === 'string' ? p : p?.stops ? 'gradient' : 'none');

// Whether two paints look alike: the same badge copied between an RGB and a
// CMYK document comes out a few levels apart.
const alike = (a, b) => a === b || (/^#[0-9a-f]{6}$/i.test(a) && /^#[0-9a-f]{6}$/i.test(b)
  && [1, 3, 5].every((i) => near(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), 32)));

// Whether a group's shapes and type look like style s's badge and lettering.
// anyColour: whatever its colours are (a chain's documents each have their own).
function looksLike(s, shapes, t, box, anyColour) {
  const l = letteringOf(t);
  if (l.family.toLowerCase() !== s.family.toLowerCase() || !near(l.size, s.size, s.size * 0.08)) return false;
  if (s.badge === 'none') return shapes.length === 0;
  if (s.badge === 'art') {
    const art = s.art.objs;
    if (shapes.length !== art.length) return false;
    const tol = Math.max(1.5, Math.max(s.art.w, s.art.h) * 0.03);
    if (!near(box.w, s.art.w, tol) || !near(box.h, s.art.h, tol)) return false;
    const key = (o) => { const b = bounds(o); return [b.w, b.h, solid(o.fill)]; };
    const mine = shapes.map(key).sort((a, b) => a[0] * a[1] - b[0] * b[1]), theirs = art.map(key).sort((a, b) => a[0] * a[1] - b[0] * b[1]);
    return mine.every((m, i) => near(m[0], theirs[i][0], tol) && near(m[1], theirs[i][1], tol) && (anyColour || alike(m[2], theirs[i][2])));
  }
  const bw = s.shape.w + 2 * s.shape.weight, bh = s.shape.h + 2 * s.shape.weight, tol = Math.max(1.5, Math.max(bw, bh) * 0.03);
  return shapes.length > 0 && near(box.w, bw, tol) && near(box.h, bh, tol) && (anyColour || shapes.some((o) => alike(solid(o.fill), s.shape.fill)));
}

// Every hand-placed number on the pages: { found: [{ page, entry, objs,
// text, v, h, style }], skipped } (skipped: matches on locked or hidden layers).
export function findHandPlaced(doc = ed.doc, { anyColour = false } = {}) {
  const found = [];
  let skipped = 0;
  const styles = doc.pageNumbers?.styles || [];
  if (!styles.length) return { found, skipped };
  for (const e of numbering(doc)) {
    for (const u of placement(doc).by.get(e.page.id) || []) {
      const { texts, shapes } = partsOf(u.objs);
      if (texts.length !== 1 || u.objs.length > 40 || !NUMBERISH.test(shown(texts[0]))) continue;
      const box = unionBounds(shapes.map((o) => bounds(o))) || bounds(texts[0]);
      if (!box) continue;
      let hit = null;
      for (const s of styles) {
        if (!looksLike(s, shapes, texts[0], box, anyColour)) continue;
        for (const v of ['bottom', 'top']) {
          for (const h of ['left', 'right', 'center']) {
            const p = placeNumber({ ...doc, pageNumbers: { ...doc.pageNumbers, on: true } }, e.page, e.n, e.label, { v, h, style: s.id });
            if (!p) continue;
            const tol = Math.max(p.box.w, p.box.h) * 0.35 + 4;
            if (near(box.x + box.w / 2, p.box.x + p.box.w / 2, tol) && near(box.y + box.h / 2, p.box.y + p.box.h / 2, tol)) { hit = { v, h, style: s }; break; }
          }
          if (hit) break;
        }
        if (hit) break;
      }
      if (!hit) continue;
      if (u.layer.locked || !u.layer.visible || u.objs.some((o) => o.locked)) { skipped++; continue; }
      found.push({ page: e.page, entry: e, objs: u.objs, text: shown(texts[0]), ...hit });
    }
  }
  return { found, skipped };
}

// Lists the pages: "18, 19, 21-24".
function pageList(entries) {
  const out = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.to.i === e.i - 1) last.to = e; else out.push({ from: e, to: e });
  }
  return out.map((r) => (r.from === r.to ? r.from.label : r.to.i === r.from.i + 1 ? `${r.from.label}, ${r.to.label}` : `${r.from.label}-${r.to.label}`)).join(', ');
}

// What Replace would do, page by page: { found, skipped, perPage, lines }.
export function replacePlan(doc = ed.doc, opts = {}) {
  const { found, skipped } = findHandPlaced(doc, opts);
  const entries = numbering(doc).map((e, i) => ({ ...e, i }));
  const perPage = new Map(entries.map((e) => [e.page.id, { entry: e, found: [] }]));
  for (const f of found) perPage.get(f.page.id).found.push(f);
  const lines = [], none = [], top = [], odd = [];
  for (const { entry, found: list } of perPage.values()) {
    if (!list.length) { none.push(entry); continue; }
    if (list.some((f) => f.v === 'top')) top.push(entry);
    if (list.length > 1) odd.push(`${boardTitle(doc, entry.page)} has ${list.length}, one over another: ${list.map((f) => f.text).join(' and ')}.`);
    else if (list[0].text !== entry.label) odd.push(`${boardTitle(doc, entry.page)}'s reads ${list[0].text}, but the page is number ${entry.label}.`);
  }
  const pages = found.length ? new Set(found.map((f) => f.page.id)).size : 0;
  lines.push(`${found.length} hand-placed number${found.length === 1 ? '' : 's'} on ${pages} page${pages === 1 ? '' : 's'}: ${pageList(entries.filter((e) => perPage.get(e.page.id).found.length))}.`);
  if (top.length) lines.push(`At the top, so the number goes at the top there: ${pageList(top)}.`);
  if (none.length) lines.push(`None on ${pageList(none)}, so the number is hidden there.`);
  lines.push(...odd);
  if (skipped) lines.push(`${skipped} on locked or hidden layers stay as they are.`);
  return { found, skipped, perPage, lines };
}

// ---------- a style's colours ----------

const areaOf = (o) => { const b = bounds(o); return b ? b.w * b.h : 0; };
const bySize = (objs) => objs.map((o) => [areaOf(o), o]).sort((a, b) => b[0] - a[0]).map(([, o]) => o);

// Style s in the colours most of its hand-placed numbers in a plan have, or
// s itself when there are none.
export function inFoundColours(s, found) {
  const votes = new Map();
  for (const f of found) {
    if (f.style.id !== s.id) continue;
    const { texts, shapes } = partsOf(f.objs);
    const c = { color: letteringOf(texts[0]).color, shapes: bySize(shapes).map((o) => [o.fill, o.stroke]) }, key = JSON.stringify(c);
    votes.set(key, { c, n: (votes.get(key)?.n || 0) + 1 });
  }
  const c = [...votes.values()].sort((a, b) => b.n - a.n)[0]?.c;
  if (!c) return s;
  const out = { ...s, color: c.color };
  if (s.badge === 'art') {
    const paint = new Map(bySize(s.art.objs).map((o, i) => [o, c.shapes[i]]));
    out.art = { ...s.art, objs: s.art.objs.map((o) => { const p = paint.get(o); return p ? { ...o, fill: p[0], stroke: p[1] } : o; }) };
  } else if (s.badge === 'shape' && c.shapes.length) {
    // An outline drawn by hand is a bigger shape under the badge.
    const plain = (p) => typeof p === 'string';
    const [big, small] = c.shapes, fill = (small || big)[0], line = small ? big[0] : big[1];
    out.shape = { ...s.shape, ...(plain(fill) && { fill }), ...(plain(line) && line !== 'none' && { line }) };
  }
  return out;
}
// Style s in the colours style from has, as far as they are built alike.
export function inColoursOf(s, from) {
  const out = { ...s, color: from.color, shape: { ...s.shape, fill: from.shape.fill, line: from.shape.line } };
  if (s.art && from.art && s.art.objs.length === from.art.objs.length) {
    out.art = { ...s.art, objs: s.art.objs.map((o, i) => ({ ...o, fill: from.art.objs[i].fill, stroke: from.art.objs[i].stroke })) };
  }
  return out;
}

// Takes the hand-placed numbers of a plan (replacePlan()) out of doc and
// gives each page the choice its old number implies: hidden where there was
// none, top or bottom, and a side only when it wasn't where the style puts
// the number it read (so a page whose number changes from odd to even
// changes sides with it). Returns how many objects went. No undo step.
export function swapHandPlaced(doc, plan) {
  const gone = new Set(plan.found.flatMap((f) => f.objs));
  for (const l of doc.layers) if (l.objects.some((o) => gone.has(o))) l.objects = l.objects.filter((o) => !gone.has(o));
  if (!doc.pageNumbers.on) doc.pageNumbers = { ...doc.pageNumbers, on: true };
  const now = new Map(numbering(doc).map((e) => [e.page.id, e]));
  for (const { entry, found } of plan.perPage.values()) {
    const pick = found.find((f) => f.text === entry.label) || found[0], { n } = now.get(entry.page.id);
    if (!pick) { setOwn(doc, entry.page, n, { hidden: true }); continue; }
    const read = /^\d+$/.test(pick.text) ? Number(pick.text) : entry.n;
    setOwn(doc, entry.page, n, { style: pick.style.id, v: pick.v, ...(pick.h !== sideOn(pick.style.h, read) && { h: pick.h }) });
  }
  return gone.size;
}

// A dialog listing lines; resolves true for OK.
function confirmList(title, lines, okText) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'pn-confirm';
    const form = document.createElement('form');
    form.method = 'dialog';
    const h = document.createElement('h2');
    h.textContent = title;
    const ul = document.createElement('ul');
    ul.replaceChildren(...lines.map((l) => Object.assign(document.createElement('li'), { textContent: l })));
    const row = document.createElement('div');
    row.className = 'buttons';
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dlg.close());
    const ok = Object.assign(document.createElement('button'), { className: 'default', value: 'ok', textContent: okText });
    row.append(cancel, ok);
    form.append(h, ul, row);
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(dlg.returnValue === 'ok'); });
    dlg.showModal();
    ok.focus();
  });
}

// Type > Replace Hand-Placed Numbers.
export async function replaceHandPlaced() {
  const doc = ed.doc;
  if (!doc.pageNumbers?.styles.length) { flash('Set up the page numbers first (Type > Page Numbers, or Use Selection as Page Number).'); return; }
  const plan = replacePlan(doc);
  if (!plan.found.length) {
    flash(`No hand-placed numbers on the pages look like ${doc.pageNumbers.styles.length > 1 ? 'any of the styles' : 'the page number style'}.${plan.skipped ? ` (${plan.skipped} on locked or hidden layers.)` : ''}`);
    return;
  }
  if (!(await confirmList('Replace Hand-Placed Numbers', [...plan.lines, `They will be removed, and ${NAME} will number these pages itself.`], 'Replace'))) return;
  if (ed.doc !== doc) return;
  checkpoint();
  const gone = swapHandPlaced(doc, plan);
  ed.selection.clear();
  changed();
  tell('Hand-placed numbers replaced', [`Removed ${gone} objects. ${plan.lines[0]}`, ...plan.lines.slice(1)]);
  flash(`Replaced ${plan.found.length} hand-placed number${plan.found.length === 1 ? '' : 's'}. Undo puts them back.`);
}

