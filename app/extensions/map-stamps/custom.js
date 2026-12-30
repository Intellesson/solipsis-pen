// The document's own stamps, made by the user or an agent, beside the ready-drawn
// ones: doc.ext['map-stamps'] is a list of { id, name, size, category, ground?, fixed?, art, looks }, art being
// plain objects round 0, 0 whose longer side is size squares, and looks the looks
// of the groups in it (groupLooks lives outside the document). Replaced, never
// changed in place. They are the document's alone until they are exported to a
// file and imported into another.

import { ed, checkpoint, changed, selectedObjects, boundsOf, flash } from '/js/editor.js';
import { cloneObjects, uid, assets, addAsset, groupLooks, parseDocument, FORMAT, VERSION } from '/js/doc.js';
import { bounds, unionBounds, transformNow, translate, applyMatrix } from '/js/geometry.js';
import { artMarkup } from '/js/markup.js';
import { readFormat } from '/js/formats.js';
import { notify } from '/js/dialog.js';
import { ID } from '/js/brand.js';
import { CELL } from '/ext/role-play/grid.js';
import { CATEGORIES, isTile } from './tiles.js';

export const DATA = 'map-stamps';
const RIGHT = /^[\w-]{1,64}$/, FILE = `${ID}-map-stamps`, LEAST = 0.1, MOST = 60;
const nameOf = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) || 'Stamp';

// What a category brings with it (tiles.js).
export const sorted = (category, { ground, fixed } = {}) => ({
  category: CATEGORIES.some(([k]) => k === category) ? category : 'object', tile: isTile(category),
  ...((isTile(category) || category === 'edge') && typeof ground === 'string' && /^[\w -]{1,60}$/.test(ground) && { ground: ground.toLowerCase() }), ...(isTile(category) && fixed === true && { fixed: true }),
});
// Files are untrusted: art goes through the document's own cleaner.
function cleanArt(art, looks, pictures) {
  const objects = (Array.isArray(art) ? art : []).slice(0, 20000).filter((o) => o && typeof o === 'object');
  if (!objects.length) return null;
  const doc = parseDocument(JSON.stringify({ format: FORMAT, version: VERSION, artboards: [{ width: 1, height: 1 }], layers: [{ objects }], looks: looks && typeof looks === 'object' ? looks : {}, ...(pictures && { assets: pictures }) }));
  const out = doc.layers[0].objects.filter((o) => o.nodes.length || o.text || o.image);
  if (!out.length) return null;
  const kept = {};
  for (const o of out) for (const g of o.groups || []) if (groupLooks.has(g)) kept[g] = groupLooks.get(g);
  return { art: out, looks: kept };
}
export function cleanStamps(v, pictures = null) {
  if (!Array.isArray(v)) return undefined;
  const out = [], ids = new Set();
  for (const s of v.slice(0, 1000)) {
    if (!s || typeof s.id !== 'string' || !RIGHT.test(s.id) || ids.has(s.id)) continue;
    const c = cleanArt(s.art, s.looks, pictures);
    if (!c) continue;
    ids.add(s.id);
    out.push({ id: s.id, name: nameOf(s.name), size: s.size >= LEAST && s.size <= MOST ? s.size : 1, ...sorted(s.category, s), ...c });
  }
  return out.length ? out : undefined;
}

export const customs = () => ed.doc.ext?.[DATA] || [];
export const customOf = (id) => customs().find((s) => s.id === id) || null;
function setList(list) {
  const ext = { ...ed.doc.ext, [DATA]: list };
  if (!list.length) delete ext[DATA];
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}
function freeName(name, list = customs()) {
  const names = new Set(list.map((s) => s.name));
  if (!names.has(name)) return name;
  let n = 2;
  while (names.has(`${name} ${n}`)) n++;
  return `${name} ${n}`;
}

// A stamp from objects (their own copies), size squares along its longer side, or as large as they are.
function stampFrom(objs, name, size) {
  const b = unionBounds(objs.map(bounds).filter(Boolean)), side = b && Math.max(b.w, b.h);
  if (!side) return null;
  const across = Math.min(MOST, Math.max(LEAST, size || side / CELL)), k = (across * CELL) / side;
  for (const o of objs) { transformNow(o, translate(-b.x - b.w / 2, -b.y - b.h / 2)); if (k !== 1) scaled(o, k); }
  const c = cleanArt(objs, Object.fromEntries(objs.flatMap((o) => o.groups || []).filter((g) => groupLooks.has(g)).map((g) => [g, groupLooks.get(g)])));
  return c && { id: `c${uid().slice(0, 12)}`, name: freeName(nameOf(name)), size: +across.toFixed(3), ...sorted('object'), ...c };
}
function scaled(o, k, m = [k, 0, 0, k, 0, 0]) {
  transformNow(o, applyMatrix(m));
  if (o.strokeWidth) o.strokeWidth *= k;
  if (Array.isArray(o.dash)) o.dash = o.dash.map((v) => v * k);
}
export function keepLooks(s) { for (const [g, look] of Object.entries(s.looks || {})) if (!groupLooks.has(g)) groupLooks.set(g, look); }

// Its objects, in a group of their own, the middle at x, y.
export function customObjects(s, x, y, { size = 1, turn = 0, paint = (v) => v } = {}) {
  keepLooks(s);
  const g = uid(), a = (turn * Math.PI) / 180, c = Math.cos(a) * size, n = Math.sin(a) * size;
  groupLooks.set(g, { name: s.name });
  return cloneObjects(s.art).map((o) => {
    scaled(o, size, [c, n, -n, c, x, y]);
    o.fill = paint(o.fill); o.stroke = paint(o.stroke);
    o.groups = [g, ...(o.groups || [])];
    return o;
  });
}

// ---------- making and keeping them ----------

export function add(s) { checkpoint(); setList([...customs(), s]); changed(); return s; }
export function fromSelection() {
  const objs = selectedObjects();
  if (!objs.length || !boundsOf(objs)) { flash('Select the artwork to make a stamp from.'); return null; }
  const g = objs[0].groups?.[0], whole = g && objs.every((o) => o.groups?.[0] === g);
  const s = stampFrom(cloneObjects(objs), (whole && groupLooks.get(g)?.name) || objs[0].name || 'Stamp');
  return s && add(s);
}
export async function fromSvg(svg, name, size) {
  const art = await readFormat('svg', new TextEncoder().encode(String(svg)));
  const objs = art.layers.filter((l) => l.visible !== false).flatMap((l) => l.objects);
  if (objs.some((o) => o.text)) throw new Error('A stamp can\'t hold <text>: draw the letters as paths, or put type on the map with map_labels or create_text.');
  const s = objs.length && stampFrom(objs, name, size);
  if (!s) throw new Error('There is no artwork in that SVG.');
  return s;
}
export const fromObjects = (objs, name, size) => stampFrom(cloneObjects(objs), name, size);
export function change(id, patch) {
  if (!customOf(id)) return;
  checkpoint();
  setList(customs().map((s) => (s.id === id ? { ...s, ...patch } : s)));
  changed();
}
export function remove(id) {
  if (!customOf(id)) return;
  checkpoint();
  setList(customs().filter((s) => s.id !== id));
  changed();
}
export { nameOf };

// ---------- files ----------

export function asFile(list) {
  const pictures = {};
  for (const m of JSON.stringify(list).matchAll(/"ref":"([\w-]{1,64})"/g)) if (assets.has(m[1])) pictures[m[1]] = assets.get(m[1]);
  return JSON.stringify({ format: FILE, version: 1, stamps: list, assets: pictures });
}
// The stamps a file holds, with ids that are free here; null if it isn't one.
export function fromFile(text) {
  let raw = null;
  try { raw = JSON.parse(text); } catch { return null; }
  if (raw?.format !== FILE || !Array.isArray(raw.stamps)) return null;
  // Its pictures under names of their own, so none takes the place of one here.
  const given = {}, renamed = new Map();
  for (const [ref, url] of Object.entries(raw.assets && typeof raw.assets === 'object' ? raw.assets : {})) if (RIGHT.test(ref) && typeof url === 'string') { const to = addAsset(url); renamed.set(ref, to); given[to] = url; }
  const stamps = JSON.parse(JSON.stringify(raw.stamps), (k, v) => (k === 'ref' && renamed.has(v) ? renamed.get(v) : v));
  return (cleanStamps(stamps, given) || []).map((s) => ({ ...s, id: `c${uid().slice(0, 12)}` }));
}
export function bringIn(list) {
  const all = [...customs()], fresh = [];
  // The same stamp again (imported twice) isn't added twice.
  const print = (s) => JSON.stringify([s.name, s.size, s.art.map(({ id, groups, image, ...o }) => o)]), here = new Set(all.map(print));
  for (const s of list) { if (here.has(print(s))) continue; const one = { ...s, name: freeName(s.name, all) }; all.push(one); fresh.push(one); }
  if (fresh.length) { checkpoint(); setList(all); changed(); }
  return fresh;
}
export async function exportStamps(list, name) {
  if (!list.length) return;
  try {
    const dir = await window.bridge.exportToFolder([{ name: `${name.replace(/[^\w ()-]+/g, '_').trim() || 'Map Stamps'}.json`, data: asFile(list) }]);
    if (dir) flash(list.length === 1 ? `Exported ${list[0].name}` : `Exported ${list.length} stamps`);
  } catch (err) { notify('The stamps could not be exported.', err.message); }
}
export async function importStamps() {
  let file;
  try { file = await window.bridge.openFile('stamps'); } catch (err) { notify(err.message); return null; }
  if (!file) return null;
  const list = fromFile(new TextDecoder().decode(file.bytes));
  if (!list?.length) { notify('That file holds no map stamps.'); return null; }
  const fresh = bringIn(list);
  flash(fresh.length ? `Imported ${fresh.length} ${fresh.length === 1 ? 'stamp' : 'stamps'}` : 'Those stamps are here already');
  return fresh;
}

// ---------- the picture on its button ----------

const thumbs = new WeakMap();   // art -> markup
export function thumbOf(s) {
  if (thumbs.has(s.art)) return thumbs.get(s.art);
  let html = '';
  try {
    keepLooks(s);
    const half = (s.size * CELL) / 2 * 1.06;
    // Ids of their own, so gradients don't meet the canvas's of the same name.
    html = `<svg viewBox="${-half} ${-half} ${half * 2} ${half * 2}">${artMarkup(s.art.map((o) => ({ ...o, id: `ms-${uid()}` })))}</svg>`;
  } catch (err) { console.error('A map stamp\'s picture failed:', err); }
  thumbs.set(s.art, html);
  return html;
}
