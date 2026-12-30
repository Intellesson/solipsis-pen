// Kill Overspill (Extensions > Kill Overspill > On): while it is on, artwork shows
// only on the artboard it belongs to, never on one beside it (overspill.js
// works out what belongs where). On the canvas, in Print and in the exports
// that go through markup.js. The artwork itself isn't touched. On or off is
// the document's (doc.ext['kill-overspill']), saved with it, one undo step;
// so are the artboards it isn't used on (skip, their ids) and the artwork it
// isn't used on (obj.ext['kill-overspill'].off). tags.js shows what is cut.
// Kill Overspill > In Chain turns it on or off in every document of a chain:
// chainHooks.scope, which the document-chain extension fills in.

import { ed, checkpoint, changed, flushChanges, flash, boundsOf, selectedObjects } from '/js/editor.js';
import { choose, notify } from '/js/dialog.js';
import * as loading from '/js/loading.js';
import { groupTree, groupLooks, activeBoard } from '/js/doc.js';
import { reach } from '/js/width.js';
import { blendOf } from '/js/blend.js';
import { repeatOf } from '/js/repeat.js';
import { envelopeOf } from '/js/envelope.js';
import { overspill } from './overspill.js';
import { tags } from './tags.js';

const KEY = 'kill-overspill', MENU = 'Extensions/Kill Overspill';
const EFFECTS = 300;   // how far a glow or shadow may paint past its object

const isOn = (doc = ed.doc) => !!doc?.ext?.[KEY]?.on;

// scope() is null or { count, each(fn(name)) -> { failed } }: the chain the
// document in front is in.
export const chainHooks = { scope: null };
const chain = () => chainHooks.scope?.() || null;

function turn(on) {
  if (isOn() === on) return false;
  put({ ...ed.doc.ext?.[KEY], on });
  return true;
}
// One undo step. Nothing is kept where there is nothing to say.
function put({ on, skip = [] }) {
  checkpoint();
  const { [KEY]: _was, ...ext } = ed.doc.ext || {};
  ed.doc.ext = on || skip.length ? { ...ext, [KEY]: { ...(on && { on: true }), ...(skip.length && { skip }) } } : ext;
  changed('doc');
}
const toggle = () => { turn(!isOn()); };

// An artboard it isn't used on: what runs onto it from others shows.
const skipped = (doc = ed.doc) => doc?.ext?.[KEY]?.skip || [];
function skipBoard(id) {
  const now = skipped();
  put({ on: isOn(), skip: now.includes(id) ? now.filter((k) => k !== id) : [...now, id] });
}
// Artwork it isn't used on.
const isFree = (o) => !!o.ext?.[KEY]?.off;
const free = (objs) => objs.every(isFree);
function freeArt(objs) {
  if (!objs.length) return;
  checkpoint();
  const off = !free(objs);
  for (const o of objs) {
    const { [KEY]: _was, ...ext } = o.ext || {};
    if (off) o.ext = { ...ext, [KEY]: { off: true } };
    else if (Object.keys(ext).length) o.ext = ext;
    else delete o.ext;
  }
  changed('doc');
}

// Every document of the chain in turn, each its own undo step, left unsaved.
async function wholeChain() {
  const c = chain();
  if (!c) { flash('Bring a document of a chain to the front first.'); return; }
  const pick = await choose(`Kill Overspill in all ${c.count} documents?`, { buttons: ['Turn On', 'Turn Off', 'Cancel'], defaultId: 0, cancelId: 2 });
  if (pick === 2) return;
  const on = pick === 0;
  let done = 0, seen = 0;
  const said = () => `Kill Overspill is ${on ? 'on' : 'off'} in ${seen} of ${c.count} documents.${done ? ' Save All in Chain saves them.' : ''}`;
  try {
    const { failed = [] } = (await c.each(() => { if (turn(on)) done++; seen++; flushChanges(); })) || {};
    if (failed.length) notify(said(), `These could not be opened:\n${failed.join('\n')}`);
    else flash(said());
  } catch (err) {
    if (err instanceof loading.Cancelled) { flash(said()); return; }
    console.error(err);
    notify(said(), err.message);
  }
}

// Boxes are kept while the outlines stay the same ones; the tools may move
// selected ones in place.
let boxes = new Map();   // group or object id -> { list, b }
function box(objs, group) {
  const key = group || objs[0].id, hit = boxes.get(key);
  if (hit && hit.list.length === objs.length && objs.every((o, i) => o.nodes === hit.list[i] && !ed.selection.has(o.id))) return hit.b;
  const b = boundsOf(objs);
  if (boxes.size > 50000) boxes = new Map();
  boxes.set(key, { list: objs.map((o) => o.nodes), b });
  return b;
}

const whole = (g) => !!(blendOf(g) || repeatOf(g) || envelopeOf(g));
const far = (objs, groups) => objs.reduce((m, o) => Math.max(m, reach(o) * 4 + (o.ext?.effects ? EFFECTS : 0)), groups.some((g) => groupLooks.get(g)?.ext?.effects) ? EFFECTS : 0);

// What the canvas last cut, for the tags.
let cuts = [];

function clips(doc, board) {
  const seen = !board && doc === ed.doc ? (cuts = []) : null;
  if (!isOn(doc) || doc.artboards.length < 2) return null;
  const known = new Set(doc.artboards.map((b) => b.id));
  const sheet = board && (board.sheet || [board.id]).filter((id) => known.has(id));
  const trees = doc.layers.filter((l) => l.visible).map((l) => groupTree(l.objects));
  return overspill(trees, doc.artboards, { sheet: sheet?.length ? sheet : null, area: board, box, whole, reach: far, open: skipped(doc), free, note: seen && ((c) => seen.push(c)) });
}

export function activate(api) {
  api.doc.extend(KEY, (v, doc) => {
    if (v?.off === true) return { off: true };
    const skip = Array.isArray(v?.skip) ? [...new Set(v.skip)].filter((id) => doc?.artboards?.some((k) => k.id === id)) : [];
    return v?.on === true || skip.length ? { ...(v.on === true && { on: true }), ...(skip.length && { skip }) } : undefined;
  });
  api.commands.add('view.kill-overspill', toggle, { label: '&On', menu: MENU, checked: () => isOn() });
  const shown = tags(api, { cuts: () => (isOn() && !ed.outline ? cuts : []), skipBoard, freeArt });
  api.commands.add('view.kill-overspill-tags', shown.toggle, { label: 'Show &Tags', menu: MENU, checked: shown.on });
  api.commands.add('view.kill-overspill-skip', () => skipBoard(activeBoard(ed.doc).id), { label: '&Don\'t Use on This Page', menu: MENU, separator: true, enabled: () => isOn(), checked: () => skipped().includes(activeBoard(ed.doc)?.id) });
  api.commands.add('view.kill-overspill-free', () => freeArt(selectedObjects()), { label: 'Don\'t Use on &Selection', menu: MENU, enabled: () => isOn() && ed.selection.size > 0, checked: () => ed.selection.size > 0 && free(selectedObjects()) });
  api.commands.add('view.kill-overspill-chain', wholeChain, { label: 'In &Chain…', menu: MENU, separator: true, dialog: true, enabled: () => !!chain() });
  api.render.clip(KEY, { clips, lost: (doc) => (clips(doc, null)?.size ? ['Kill Overspill'] : []) });
}
