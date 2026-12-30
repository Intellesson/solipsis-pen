// The whole page out of the document: every thing on it, matched across the
// sizes, with its place and CSS at each (css.js writes them), and the files an
// export is made of.

import { ed } from '/js/editor.js';
import { assets, groupLooks } from '/js/doc.js';
import { toSVG, exportReady } from '/js/markup.js';
import { assetSVG } from '/js/asset-export.js';
import { pngOf } from '/js/raster.js';
import { getFont } from '/js/fonts.js';
import { runsOf } from '/js/runs.js';
import { forget } from '/js/boards.js';
import { elementsOf, look, guess, webOf, keyOf, weightOf, gradientCss, colour } from './read.js';
import { nest, pinOf } from './fit.js';
import { unitsOn, screenOf } from './layout.js';
import { stylesheet, listing } from './css.js';

const slug = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const PLAIN = /^(type|text|path|compound path|rectangle|rounded rectangle|square|ellipse|circle|polygon|star|line|group|image|picture|shape|curve|mesh)( copy)?( ?\d+)?$/i;


// The document as css.js's page. Boards as wide as one before them are left out.
export async function readPage(doc = ed.doc) {
  forget();
  const boards = [], notes = [];
  for (const b of doc.artboards) {
    if (boards.some((k) => k.width === b.width)) notes.push(`${b.name}: left out, since another size is ${b.width} wide too.`);
    else boards.push(b);
  }
  const fonts = new Map(), used = new Map();
  const load = async (o) => {
    for (const r of runsOf(o.text)) {
      const t = { ...o.text, ...r }, key = `${t.family}|${t.style}`;
      if (!used.has(t.family)) used.set(t.family, new Set());
      used.get(t.family).add(`${weightOf(t.style)}${/italic|oblique/i.test(t.style) ? ' italic' : ''}`);
      if (!fonts.has(key)) fonts.set(key, await getFont(t.family, t.style));
    }
  };
  const things = new Map(), background = [], read = [];
  for (const b of boards) {
    const units = unitsOn(b, doc);
    let els = elementsOf(units, b), under = null;
    const base = els.find((el) => el.web?.as === 'page' && el.kind === 'box');
    if (base) {
      els = els.filter((el) => el !== base);
      const { fill, opacity = 1 } = base.objs[0];
      under = typeof fill === 'string' ? (fill === 'none' ? null : colour(fill, opacity)) : gradientCss(fill, { x: base.x + b.x, y: base.y + b.y, w: base.w, h: base.h }, opacity);
    }
    const solid = doc.ext?.['solid-background'];
    background.push(under || (solid && (solid.boards && b.id in solid.boards ? solid.boards[b.id] : solid.color)) || null);
    const open = (el) => { if (el.items) { el.children = nest(el.items.map(open)); el.leaf = true; for (const c of el.children) c.parent = el; } return el; };
    const roots = nest(els.map(open)), all = [];
    (function walk(list) { for (const el of list) { el.order = all.length + 1; all.push(el); walk(el.children); } })(roots);
    for (const el of all) for (const o of el.objs) if (o.text) await load(o);
    const count = new Map();
    for (const el of all) if (el.kind === 'text') count.set(Math.round(el.size), (count.get(Math.round(el.size)) || 0) + el.objs[0].text.content.length);
    read.push({ board: b, all, info: { width: b.width, height: b.height, screen: screenOf(b, doc), body: [...count].sort((x, y) => y[1] - x[1])[0]?.[0] || 16 } });
  }
  // One thing for what is linked, each with its element at every size.
  read.forEach(({ all, info }, i) => {
    for (const el of all) {
      const key = keyOf(el);
      if (!things.has(key)) things.set(key, { key, els: read.map(() => null) });
      things.get(key).els[i] ||= el;
      el.thing = things.get(key);
      el.info = info;
    }
  });
  const list = [...things.values()];
  for (const t of list) t.at = t.els.map((el) => { if (!el) return null; const a = look(el, fonts); return { ...a, order: el.order, el }; });
  for (const t of list) {
    const main = t.main = t.els.findLast(Boolean);
    // In what holds it at its widest, and is there wherever it is.
    t.parent = null;
    for (let p = main.parent; p; p = p.parent) if (p.thing !== t && p.kind !== 'text' && t.els.every((el, i) => !el || p.thing.els[i])) { t.parent = p.thing; break; }
    t.as = guess(main, main.info);
    t.fixed = !!main.web?.fixed;
    t.order = main.order;
  }
  const order = [], kids = (p) => list.filter((t) => t.parent === p).sort((a, b) => a.order - b.order);
  (function walk(p) { for (const t of kids(p)) { order.push(t); walk(t); } })(null);
  // What stands still while the page scrolls stands on the screen, not in anything.
  const big = [...new Set(order.filter((t) => t.as === 'heading').map((t) => Math.round(t.main.size)))].sort((a, b) => b - a);
  const names = new Set(['body']);
  for (const t of order) {
    const i = t.els.indexOf(t.main), a = t.at[i], home = t.fixed ? null : t.parent?.at[i];
    t.pin = pinOf({ ...t.main, x: a.x, w: a.w }, home ? { x: home.x + home.edge, w: home.w - 2 * home.edge } : { x: 0, w: boards[i].width });
    if (t.as === 'heading') t.level = Math.min(6, big.indexOf(Math.round(t.main.size)) + 1);
    if (t.main.kind === 'text') {
      t.words = t.main.objs[0].text.content;
      for (const k of t.at) if (k) k.words = k.el.objs[0].text.content;
    }
    const own = t.main.name && !PLAIN.test(t.main.name) && t.main.name !== t.words ? slug(t.main.name) : '';
    let name = own || (t.words ? `${t.as}-${slug(t.words.trim().split(/\s+/).slice(0, 3).join(' '))}` : t.as);
    if (!/^[a-z]/.test(name)) name = `${t.as}-${name}`.replace(/-+$/, '');
    for (let n = 2, was = name; names.has(name); n++) name = `${was}-${n}`;
    names.add(name);
    t.name = name;
    const spans = a.spans || [];
    t.spans = spans.map((s, n) => ({ name: `${name}-part-${n + 1}`, words: s.words, at: t.at.map((k) => k?.spans?.[n]?.css || null) }));
    t.children = order.filter((k) => k.parent === t);
  }
  const page = {
    name: ed.docName?.replace(/\.[^.]+$/, '') || 'Page', background, things: order,
    sizes: boards.map((b) => ({ name: b.name, width: b.width, screen: screenOf(b, doc), height: b.height, picture: `sizes/${slug(b.name) || 'size'}-${Math.round(b.width)}.png`, board: b })),
  };
  return { page, notes, fonts: [...used].map(([f, set]) => `${f}: ${[...set].sort().join(', ')}`) };
}

const decode = (url) => { const [head, data] = url.split(/,(.*)/s), type = /^data:image\/([\w+.-]+)/.exec(head)?.[1] || 'png'; return { ext: { jpeg: 'jpg', 'svg+xml': 'svg' }[type] || type, bytes: /;base64/.test(head) ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data)) }; };

// Artwork as a picture, with room for its shadows and glows: { box, svg }.
function drawn(objs) {
  const a = assetSVG(objs);
  if (!a) return null;
  const looks = new Set(objs.flatMap((o) => o.groups || [])), fx = [...objs.flatMap((o) => o.ext?.effects || []), ...[...looks].flatMap((g) => groupLooks.get(g)?.ext?.effects || [])].filter((e) => !e.hidden);
  const pad = Math.ceil(Math.max(0, ...fx.map((e) => Math.max(Math.abs(e.x || 0), Math.abs(e.y || 0)) + 1.5 * (e.blur || e.radius || 0))));
  if (!pad) return a;
  const box = { x: a.box.x - pad, y: a.box.y - pad, width: a.box.width + pad * 2, height: a.box.height + pad * 2 }, ids = new Set(objs.map((o) => o.id));
  const doc = { ...ed.doc, layers: ed.doc.layers.map((l) => ({ ...l, objects: l.objects.filter((o) => ids.has(o.id)) })) };
  return { box, svg: toSVG(doc, { board: box, size: `width="${box.width}" height="${box.height}"`, alone: true }) };
}

// The pictures: gives each thing its files (and the place of what is drawn),
// and the files themselves. draw: false only works out the places.
async function pictures(page, draw = true) {
  const files = [], byRef = new Map();
  for (const t of page.things) {
    if (t.at.every((a) => !a || (a.el.kind !== 'picture' && !a.drawn))) continue;
    const holds = t.children.length > 0, made = [];
    for (const [i, a] of t.at.entries()) {
      if (!a) continue;
      const { el } = a;
      if (el.photo) {
        const { ref } = el.objs[0].image;
        if (!byRef.has(ref)) {
          const { ext, bytes } = decode(assets.get(ref));
          byRef.set(ref, `images/${t.name}.${ext}`);
          if (draw) files.push({ name: byRef.get(ref), data: bytes });
        }
        a.image = byRef.get(ref);
      } else {
        const d = drawn(el.objs);
        if (!d) continue;
        const b = page.sizes[i].board, { box } = d;
        Object.assign(a, { x: box.x - b.x, y: box.y - b.y, w: box.width, h: box.height, edge: 0 });
        if (a.drawn) { delete a.css.border; delete a.css['border-radius']; delete a.css['box-shadow']; delete a.css.opacity; delete a.css.filter; }
        const like = t.els[i].objs.every((o) => webOf(o)?.k) && made.find((m) => Math.abs(m.box.width / m.box.height - box.width / box.height) < 0.03 * (box.width / box.height) + 2 / box.height);
        // The largest of those alike does for them all.
        if (like) { like.at.push(a); if (box.width > like.box.width) Object.assign(like, d); } else made.push({ ...d, at: [a], i });
      }
    }
    for (const [n, m] of made.entries()) {
      const photo = /<image\b/.test(m.svg), name = `images/${t.name}${made.length > 1 ? `-${Math.round(page.sizes[m.i].width)}` : ''}.${photo ? 'png' : 'svg'}`;
      for (const a of m.at) { a.image = name; a.own = n > 0; }
      if (draw) {
        const k = Math.min(2, 8192 / Math.max(m.box.width, m.box.height)), w = Math.round(m.box.width * k), h = Math.round(m.box.height * k);
        files.push({ name, data: photo ? await pngOf(m.svg.replace(/width="[^"]*" height="[^"]*"/, `width="${w}" height="${h}"`), w, h) : m.svg });
      }
    }
    for (const a of t.at) {
      if (!a?.image) continue;
      if (holds || a.drawn) a.css.background = `url("${a.image}") 0 0 / 100% 100% no-repeat`;
      else if (a.own) a.css.content = `url("${a.image}")`;
    }
    if (holds) t.pattern = 'its picture is the background of what it holds';
  }
  return files;
}

const coloursOf = (css) => { const n = new Map(); for (const c of css.match(/#[0-9a-f]{6}\b/g) || []) n.set(c, (n.get(c) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([c]) => c); };

// { css, list, page, files }: files are the images, drawn only when asked for.
export async function measured({ draw = false } = {}) {
  await exportReady(ed.doc);
  const { page, notes, fonts } = await readPage(), files = await pictures(page, draw);
  for (const t of page.things) for (const a of t.at) if (a && t.main.kind === 'picture' && a.el.objs.some((o) => o.text)) notes.push(`\`.${t.name}\` has type in it that is part of the picture: “${a.el.objs.filter((o) => o.text).map((o) => o.text.content).join(' ')}”.`);
  const css = stylesheet(page);
  return { css, list: listing(page, { fonts, colours: coloursOf(css), notes: [...new Set(notes)] }), page, files };
}

// Everything an export holds: [{ name, data }]. step(name) as each is made.
export async function exportFiles(step = () => {}) {
  await step('Pictures');
  const { css, list, page, files } = await measured({ draw: true });
  const out = [{ name: 'layout.css', data: css }, { name: 'layout.md', data: list }, ...files];
  for (const s of page.sizes) {
    await step(s.name);
    const { width: w, height: h } = s.board, k = Math.min(1, 16384 / Math.max(w, h));
    out.push({ name: s.picture, data: await pngOf(toSVG(ed.doc, { board: s.board, crop: true, size: `width="${Math.round(w * k)}" height="${Math.round(h * k)}"` }), Math.round(w * k), Math.round(h * k), true) });
  }
  return out;
}

// The CSS of what is selected alone.
export async function cssOf(ids) {
  await exportReady(ed.doc);
  const { page } = await readPage();
  await pictures(page, false);
  page.things = page.things.filter((t) => t.els.some((el) => el && (function has(e) { return e.objs.some((o) => ids.has(o.id)) || (e.items || []).some(has); })(el)));
  return stylesheet(page).replace(/^body \{[^}]*\}\n\n?/m, '').replace(/ {2}body \{[^}]*\}\n/g, '').replace(/\/\*[^*]*\*\/\n@media[^{]*\{\n\}\n*/g, '');
}
