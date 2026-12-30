// Solid Background (Extensions > Solid Background…): a colour behind the
// artwork that every export has. An artboard looks white on the canvas but is
// nothing at all, so what is exported is see-through; this is there.
//
// It is the document's (solid.js says how it is kept), drawn on the canvas
// right over the artboards, where nothing can click it, and under everything
// in the exports, as an export layer with `under`. Formats that take objects
// (.ai, EPS, EMF, DXF) get plain rectangles in a locked bottom layer. It can go
// to every document of a chain at once: chainHooks.scope, which the
// document-chain extension fills in.

import { ed, checkpoint, changed, flushChanges, flash } from '/js/editor.js';
import { newLayer, uid } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { ask, notify } from '/js/dialog.js';
import * as loading from '/js/loading.js';
import { modeOf, boardTitle } from '/js/boards.js';
import { cleanSolid, withColor, colorOf, hexOf, paintsOn, boxesOf } from './solid.js';

const KEY = 'solid-background', NAME = 'Solid Background';
const stateOf = (doc = ed.doc) => doc.ext?.[KEY];
const num = (n) => +n.toFixed(4);
const rect = (r) => `<rect x="${num(r.x)}" y="${num(r.y)}" width="${num(r.width)}" height="${num(r.height)}" fill="${r.color}"/>`;

function put(v) {
  const { [KEY]: _was, ...ext } = ed.doc.ext || {};
  ed.doc.ext = v ? { ...ext, [KEY]: v } : ext;
  changed('doc');
}
function set(v) {
  if (JSON.stringify(v) === JSON.stringify(stateOf())) return;
  checkpoint();
  put(v);
}

// scope() is null or { count, each(fn(name)) -> { failed } }: the chain the
// document in front is in.
export const chainHooks = { scope: null };
const chain = () => chainHooks.scope?.() || null;

// Every document of the chain in turn, each its own undo step, left unsaved.
async function setInChain(c, color) {
  let seen = 0;
  const said = () => `${NAME} ${color ? `is ${color}` : 'is off'} in ${seen} of ${c.count} documents. Save All in Chain saves them.`;
  try {
    const { failed = [] } = (await c.each(() => { set(withColor(stateOf(), color)); seen++; flushChanges(); })) || {};
    if (failed.length) notify(said(), `These could not be opened:\n${failed.join('\n')}`);
    else flash(said());
  } catch (err) {
    if (err instanceof loading.Cancelled) { flash(said()); return; }
    console.error(err);
    notify(said(), err.message);
  }
}

async function dialog() {
  const doc = ed.doc, was = stateOf(), word = modeOf()?.boardWord || 'Artboard';
  const boards = doc.artboards.filter((b) => !b.overflow), here = boards.find((b) => b.id === doc.activeArtboard) || boards[0];
  const all = chain();
  const own = was && Object.hasOwn(was.boards, here.id);
  const target = (v) => (v.on === 'this' ? here.id : null);
  const v = await ask(NAME, [
    { key: 'color', label: 'Color', color: true, value: colorOf(was, here) || was?.color || '#ffffff' },
    ...(boards.length > 1 || all ? [{ key: 'on', label: 'Apply to', value: own ? 'this' : 'all', options: [['all', `All ${word}s`], ['this', `${boardTitle(doc, here)} only`], ...(all ? [['chain', `All in Chain (${all.count} documents)`]] : [])] }] : []),
  ], was || all ? ['OK', 'Remove'] : ['OK'], '', (now) => { if (ed.doc === doc) put(withColor(was, hexOf(now.color), target(now))); });
  if (ed.doc !== doc) return;
  if (stateOf() !== was) put(was);   // the preview, before the undo step
  if (!v) return;
  const color = v.button === 'Remove' ? null : hexOf(v.color);
  if (v.on === 'chain') await setInChain(all, color);
  else set(withColor(was, color, target(v)));
}

// ---------- on the canvas ----------

let layer = null, shown = '';
function draw() {
  const boards = document.getElementById('artboards');
  if (!layer) {
    layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    layer.id = KEY;
    layer.setAttribute('pointer-events', 'none');
  }
  // Right over the artboards, so the grid and the artwork stay over it.
  if (boards.nextSibling !== layer) boards.after(layer);
  const v = stateOf(), html = v ? boxesOf(v, ed.doc.artboards).map(rect).join('') : '';
  if (html !== shown) layer.innerHTML = shown = html;
}

// ---------- in what is exported ----------

const markup = (doc, board) => paintsOn(stateOf(doc), doc.artboards, board).map((r) => `    ${rect(r)}\n`).join('');

function asArt(art, doc) {
  const v = stateOf(doc);
  const objects = v ? boxesOf(v, doc.artboards, doc.pdf ? doc.pdf.bleed : doc.print?.bleed).map((r) => ({
    id: uid(), name: NAME, closed: true, nodes: rectNodes(r.x, r.y, r.width, r.height), fill: r.color, stroke: 'none', strokeWidth: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], opacity: 1, visible: true, locked: false,
  })) : [];
  return objects.length ? { ...art, layers: [{ ...newLayer(NAME), locked: true, objects }, ...art.layers] } : art;
}

export function activate(api) {
  api.doc.extend(KEY, cleanSolid);
  api.commands.add('object.solid-background', dialog, { label: '&Solid Background…', menu: 'E&xtensions', dialog: true, checked: () => !!stateOf() });
  api.render.exportLayer({ id: 'solid', name: NAME, under: true, draw: markup, art: asArt });
  api.onChange(draw);
  draw();
  api.onDispose(() => { layer?.remove(); layer = null; shown = ''; });

  api.agent.tool({
    name: 'solid_background',
    description: 'The document\'s solid background: a colour behind the artwork that every export has (without one an artboard only looks white, and exports are see-through). color "#rrggbb" sets it, "none" takes it away; board (b2, or a page number) does so for that board alone, otherwise for all. With no color, says what it is.',
    input_schema: { type: 'object', properties: { color: { type: 'string' }, board: { type: 'string' } } },
    kind: 'edit',
    label: (a) => (a?.color ? `Solid background: ${a.color}` : 'Read the solid background'),
    run({ color, board } = {}) {
      const b = board ? api.agent.names.board(board) : null;
      if (color) {
        const hex = hexOf(color);
        if (!hex && color !== 'none') throw new Error('color is "#rrggbb" or "none".');
        set(withColor(stateOf(), hex, b?.id));
        flash(hex ? `${NAME}: ${hex}` : `${NAME} removed.`);
      }
      const v = stateOf();
      if (!v) return 'No solid background: exports are see-through where there is no artwork.';
      const differ = Object.entries(v.boards).map(([id, c]) => `${api.agent.names.short(id, 'b')}: ${c || 'none'}`);
      return `Solid background: ${v.color || 'none'} on every board${differ.length ? `, except ${differ.join(', ')}` : ''}.`;
    },
  });
}
