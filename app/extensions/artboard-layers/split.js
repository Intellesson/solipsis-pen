// The layers as each artboard has them. No DOM (test/artboard-layers.mjs).
//
// A layer is the document's, as ever: what is on an artboard is worked out from
// where the artwork is. So a layer with artwork on three artboards is a part of
// each, and nothing in a document changes for being listed this way. homes
// ({ layer id: board id }) are the layers made for one artboard, which keep to it.

export const OFF = 'off';   // the section of what is on no artboard

// Object id -> the id of the board it is on.
export const boardsBy = (place) => new Map([...place.by].flatMap(([id, units]) => units.flatMap((u) => u.objs.map((o) => [o.id, id]))));

// place: boards.js placement(). boards: those that show, in order. here: the
// board being worked on, which lists the empty layers that are nobody's.
// Returns [{ id, parts: [{ layer, objects, whole }] }], parts bottom first.
export function sectionsOf(doc, boards, place, homes, here, at = boardsBy(place)) {
  const out = new Map(boards.map((b) => [b.id, { id: b.id, parts: [] }])), off = { id: OFF, parts: [] };
  for (const layer of doc.layers) {
    if (!layer.objects.length) {
      out.get(homes[layer.id] ?? here)?.parts.push({ layer, objects: [], whole: true });
      continue;
    }
    const per = new Map();
    for (const o of layer.objects) {
      const id = at.get(o.id) ?? OFF;
      if (!per.has(id)) per.set(id, []);
      per.get(id).push(o);
    }
    for (const [id, objects] of per) (id === OFF ? off : out.get(id))?.parts.push({ layer, objects, whole: per.size === 1 });
  }
  return [...out.values(), ...(off.parts.length ? [off] : [])];
}

// The units on another artboard than their layer's own: [{ unit, board }].
export function astray(place, homes) {
  const out = [];
  for (const [board, units] of place.by) for (const unit of units) if (homes[unit.layer.id] && homes[unit.layer.id] !== board) out.push({ unit, board });
  return out;
}

const free = (l) => l.visible && !l.locked;
// The layer artwork new to a board goes on: the one last used there, else the top
// one made for it, else the top one with artwork there. null: it needs one.
export function layerOn(doc, board, homes, parts, last) {
  const mine = doc.layers.filter((l) => free(l) && homes[l.id] === board);
  const used = parts.map((p) => p.layer).filter((l) => free(l) && (!homes[l.id] || homes[l.id] === board));
  return [...mine, ...used].find((l) => l.id === last) || mine.at(-1) || used.at(-1) || null;
}

// "Layer 3" on a board that has two.
export function nameFor(parts) {
  const taken = new Set(parts.map((p) => p.layer.name));
  let n = parts.length + 1;
  while (taken.has(`Layer ${n}`)) n++;
  return `Layer ${n}`;
}

export function cleanHomes(v, doc) {
  const layers = new Set(doc?.layers?.map((l) => l.id)), boards = new Set(doc?.artboards?.map((b) => b.id));
  const kept = Object.entries(v?.homes && typeof v.homes === 'object' ? v.homes : {}).filter(([l, b]) => layers.has(l) && boards.has(b));
  return kept.length ? { homes: Object.fromEntries(kept) } : undefined;
}
