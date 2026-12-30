// Artboards: the pages of a document. One of them is active: new
// coordinates, alignment, fitting and export refer to it. Clicking on or
// inside an artboard makes it the active one.

import { ed, changed, checkpoint, boundsOf } from './editor.js';
import { newBoard, activeBoard, cloneObjects } from './doc.js';
import { translate, transformNow } from './geometry.js';
import { boardsShown, modeOf } from './boards.js';
import { placeFor, planeFull, within } from './plane.js';

const GAP = 20;

export const boardAt = (x, y) => boardsShown().findLast((b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) || null;

export function activateBoard(id) {
  if (ed.doc.activeArtboard === id) return;
  ed.doc.activeArtboard = id;
  changed('selection');
}

// Every object belonging to an artboard: whole outermost groups whose middle
// is on it.
export function artOn(board) {
  const out = [];
  for (const layer of ed.doc.layers) {
    const units = new Map();
    for (const o of layer.objects) {
      const key = o.groups?.[0] || o.id;
      if (!units.has(key)) units.set(key, []);
      units.get(key).push(o);
    }
    for (const objs of units.values()) {
      const b = boundsOf(objs);
      if (!b) continue;
      const x = b.x + b.w / 2, y = b.y + b.h / 2;
      if (x >= board.x && x <= board.x + board.width && y >= board.y && y <= board.y + board.height) out.push({ layer, objs });
    }
  }
  return out;
}

const freeName = () => {
  const used = new Set(ed.doc.artboards.map((b) => b.name));
  let n = ed.doc.artboards.length + 1;
  while (used.has(`Artboard ${n}`)) n++;
  return `Artboard ${n}`;
};

export function addBoard(box) {
  // A document mode may make boards its own way (a page layout: a new page,
  // in its place in the run).
  if (modeOf()?.addBoard && !box) return modeOf().addBoard();
  const like = activeBoard(ed.doc);
  const at = box ? (within(box) ? box : null) : placeFor(ed.doc.artboards, like, GAP);
  if (!at) { planeFull(() => addBoard(box)); return null; }
  checkpoint();
  const b = newBoard(at.width, at.height, freeName(), at.x, at.y);
  ed.doc.artboards.push(b);
  ed.doc.activeArtboard = b.id;
  changed();
  return b;
}

// Copies an artboard with its artwork. Call checkpoint() first.
export function copyBoard(board) {
  const b = { ...board, id: crypto.randomUUID(), name: `${board.name} copy` };
  for (const { layer, objs } of artOn(board)) layer.objects.push(...cloneObjects(objs));
  ed.doc.artboards.push(b);
  ed.doc.activeArtboard = b.id;
  return b;
}

export function duplicateBoard() {
  if (modeOf()?.duplicateBoard) { modeOf().duplicateBoard(); return; }
  const from = activeBoard(ed.doc), to = placeFor(ed.doc.artboards, from, GAP);
  if (!to) { planeFull(duplicateBoard); return; }
  checkpoint();
  const before = new Set(ed.doc.layers.flatMap((l) => l.objects));
  const b = copyBoard(from);
  const fn = translate(to.x - from.x, to.y - from.y);
  for (const l of ed.doc.layers) for (const o of l.objects) if (!before.has(o)) transformNow(o, fn);
  Object.assign(b, to);
  changed();
}

// Removes the active artboard. Its artwork stays, as in Illustrator.
export function deleteBoard() {
  if (modeOf()?.deleteBoard) { modeOf().deleteBoard(); return; }
  const { artboards } = ed.doc;
  if (artboards.length < 2) return;
  checkpoint();
  const i = artboards.findIndex((b) => b.id === ed.doc.activeArtboard);
  artboards.splice(i, 1);
  ed.doc.activeArtboard = artboards[Math.min(i, artboards.length - 1)].id;
  changed();
}

// Makes the next (dir 1) or previous (-1) artboard active.
export function stepBoard(dir) {
  const artboards = boardsShown();
  const i = artboards.findIndex((b) => b.id === ed.doc.activeArtboard);
  activateBoard(artboards[Math.min(artboards.length - 1, Math.max(0, i + dir))].id);
}
