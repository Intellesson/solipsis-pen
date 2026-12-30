// Artboard Layers (the user, 2026-12-28: "layering on your artboard as opposed to
// layering on the entire document"; on by default). While it is on, the Layers
// panel lists each artboard with its own layers (split.js), through the panel's
// layerSplit.by. A layer made with New Layer is its artboard's own
// (doc.ext['artboard-layers'].homes): artwork of it that lands on another
// artboard goes on a layer there, in the same undo step. Layers that were in a
// document already are left as they are, however many artboards they are on.
//
// The artboard being worked on is the one last picked, or the one the selection
// is on. It is the window's, as whether this is on is the user's.

import { ed, checkpoint, changed } from '/js/editor.js';
import { newLayer, freshColor, keepLayerColors } from '/js/doc.js';
import { boardsShown, boardTitle, placement, labels, goTo, modeOf } from '/js/boards.js';
import { activateBoard } from '/js/artboards.js';
import { confirm } from '/js/dialog.js';
import { finishPath } from '/js/tools/pen.js';
import { drawingId } from '/js/tools/curvature.js';
import { layerSplit, renderLayers } from '/js/layers-panel.js';
import { ID } from '/js/brand.js';
import { OFF, boardsBy, sectionsOf, astray, layerOn, nameFor, cleanHomes } from './split.js';

const KEY = 'artboard-layers', STORE = `${ID}.${KEY}`;

export function activate(api) {
  let on = localStorage.getItem(STORE) !== 'off', due = false, held = null, known = null;   // known: { place, at }, the board each object is on
  const seen = new Map();   // a document, by its first artboard -> { here, active, picked, last }: last is the layer last used on each board

  const homes = (doc = ed.doc) => doc.ext?.[KEY]?.homes || {};
  const setHome = (layer, board) => { ed.doc.ext = { ...ed.doc.ext, [KEY]: { homes: { ...homes(), [layer.id]: board } } }; };
  const applies = () => on && ed.doc.artboards.length > 1;

  const stateOf = () => {
    const key = ed.doc.artboards[0].id;
    if (!seen.has(key)) seen.set(key, { here: null, active: null, picked: '', on: null, last: new Map() });
    return seen.get(key);
  };
  const whereabouts = () => { const place = placement(); if (known?.place !== place) known = { place, at: boardsBy(place) }; return known.at; };
  // The artboard being worked on, by id.
  function here() {
    const s = stateOf(), shown = boardsShown(), ids = new Set(shown.map((b) => b.id));
    if (s.active !== ed.doc.activeArtboard) { s.active = ed.doc.activeArtboard; s.here = s.active; }
    const picked = [...ed.selection].join();
    // Another selection, or the same one moved to another artboard.
    const at = whereabouts(), on = new Set([...ed.selection].map((id) => at.get(id))), board = on.size === 1 ? [...on][0] : undefined;
    if (board && (s.picked !== picked || s.on !== board)) s.here = board;
    s.picked = picked;
    s.on = board;
    if (!ids.has(s.here)) s.here = ids.has(s.active) ? s.active : shown[0]?.id;
    return s.here;
  }
  // Kept as they were while something is dragged.
  function sections() {
    if (ed.ui.dragging && held?.doc === ed.doc) return held;
    const at = here(), place = placement(), own = ed.doc.ext?.[KEY], shown = boardsShown(), ids = shown.map((b) => b.id).join();
    const loose = ed.doc.layers.some((l) => !l.objects.length && !homes()[l.id]);   // listed where the work is
    if (held?.doc === ed.doc && (held.at === at || !loose) && held.place === place && held.own === own && held.ids === ids) { held.at = at; return held; }
    held = { doc: ed.doc, at, place, own, ids, list: sectionsOf(ed.doc, shown, place, homes(), at, whereabouts()) };
    return held;
  }
  const partsOf = (id) => sections().list.find((s) => s.id === id)?.parts || [];
  const activePart = () => partsOf(here()).find((p) => p.layer.id === ed.doc.activeLayer);

  function add(board, name) {
    keepLayerColors(ed.doc);
    const layer = { ...newLayer(name || nameFor(partsOf(board))), color: freshColor(ed.doc) }, at = ed.doc.layers.findIndex((l) => l.id === ed.doc.activeLayer);
    ed.doc.layers.splice(at + 1, 0, layer);
    setHome(layer, board);
    return layer;
  }

  layerSplit.by = () => {
    if (!applies()) return null;
    const names = labels(ed.doc), { list, at } = sections();
    return {
      sections: list.map((s) => {
        const board = ed.doc.artboards.find((b) => b.id === s.id);
        return { ...s, active: s.id === at, title: board ? boardTitle(ed.doc, board, names) : `Off the ${modeOf()?.boardWord || 'Artboard'}s` };
      }),
      pick(id) {
        if (id === OFF) return;
        activateBoard(id);
        stateOf().here = id;
        stateOf().active = id;
      },
      show(id) { const b = ed.doc.artboards.find((k) => k.id === id); if (b) goTo(b); },
      add() {
        checkpoint();
        const layer = add(here());
        ed.doc.activeLayer = layer.id;
        changed();
      },
      // True when there was a part of a layer to take off this artboard alone; a
      // layer that is all here is deleted as ever.
      async remove() {
        const part = activePart(), board = ed.doc.artboards.find((b) => b.id === here());
        if (!part || part.whole) return false;
        if (!(await confirm(`Delete "${part.layer.name}" and everything on it from ${boardTitle(ed.doc, board)}?`, { ok: 'Delete' }))) return true;
        if (ed.tool === 'pen') finishPath();
        const gone = new Set(part.objects.map((o) => o.id));
        checkpoint();
        part.layer.objects = part.layer.objects.filter((o) => !gone.has(o.id));
        for (const id of gone) { ed.selection.delete(id); ed.anchors.delete(id); }
        ed.doc.activeLayer = (layerOn(ed.doc, board.id, homes(), partsOf(board.id).filter((p) => p !== part), null) || part.layer).id;
        changed();
        return true;
      },
      // Here alone: a layer that is on other artboards too stays as it is there,
      // and what it has here becomes a layer of this artboard's own. Returns the
      // layer to work on. Within a step the caller has begun.
      own(layer, id) {
        const part = partsOf(id).find((p) => p.layer.id === layer.id);
        if (!part || part.whole || id === OFF) return layer;
        const moved = new Set(part.objects.map((o) => o.id)), was = ed.doc.activeLayer;
        ed.doc.activeLayer = layer.id;
        const own = add(id, layer.name);
        Object.assign(own, { visible: layer.visible, locked: layer.locked, color: layer.color, objects: part.objects });
        layer.objects = layer.objects.filter((o) => !moved.has(o.id));
        ed.doc.activeLayer = was === layer.id ? own.id : was;
        changed();
        return own;
      },
    };
  };

  // Artwork of an artboard's own layer that is on another one now goes to a layer there.
  function settle() {
    const list = astray(placement(), homes());
    if (!list.length) return false;
    const s = stateOf(), dest = new Map(), was = ed.doc.activeLayer, going = new Map();
    for (const { unit, board } of list) {
      if (!dest.has(board)) {
        const parts = sectionsOf(ed.doc, ed.doc.artboards, placement(), homes(), null).find((x) => x.id === board).parts;
        dest.set(board, layerOn(ed.doc, board, homes(), parts, s.last.get(board)) || add(board, nameFor(parts.filter((p) => !homes()[p.layer.id] || homes()[p.layer.id] === board))));
      }
      if (!going.has(unit.layer)) going.set(unit.layer, new Set());
      for (const o of unit.objs) going.get(unit.layer).add(o);
    }
    for (const [layer, objs] of going) layer.objects = layer.objects.filter((o) => !objs.has(o));
    for (const { unit, board } of list) dest.get(board).objects.push(...unit.objs);
    // The board that is drawn on is the one worked on now.
    const at = dest.get(here());
    if (at && [...going.keys()].some((l) => l.id === was)) ed.doc.activeLayer = at.id;
    return true;
  }
  const busy = () => ed.ui.dragging || ed.ui.penId || drawingId();
  api.onChange((kinds) => {
    if (!applies() || !(kinds.has('doc') || kinds.has('selection') || kinds.has('tool'))) return;
    if (kinds.has('doc')) due = !ed.undone;
    let moved = false;
    if (due && !busy()) { due = false; moved = settle(); }
    if (moved) { changed('doc'); return; }
    if (ed.ui.dragging) return;
    // Going to another artboard goes to a layer of it. Not when a layer was chosen.
    const s = stateOf(), before = s.at, layer = s.layer, at = here();
    if (before && before !== at && layer === ed.doc.activeLayer) {
      const parts = partsOf(at);
      if (!parts.some((p) => p.layer.id === ed.doc.activeLayer)) {
        const to = layerOn(ed.doc, at, homes(), parts, s.last.get(at));
        if (to) { ed.doc.activeLayer = to.id; changed('selection'); }
      }
    }
    s.at = at;
    s.layer = ed.doc.activeLayer;
    if (partsOf(at).some((p) => p.layer.id === s.layer)) s.last.set(at, s.layer);
  }, { always: true });

  api.doc.extend(KEY, cleanHomes);
  api.commands.add('view.artboard-layers', () => {
    on = !on;
    localStorage.setItem(STORE, on ? 'on' : 'off');
    held = null;
    changed('selection');
  }, { label: 'Artboard &Layers', menu: 'Extensions', panel: 'layers', checked: () => on });

  renderLayers(true);
  api.onDispose(() => { layerSplit.by = null; renderLayers(true); });
}
