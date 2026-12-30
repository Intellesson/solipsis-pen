// Moving layers, objects and groups up and down the Layers panel, as data. No DOM
// (test/layer-order.mjs). Lists run bottom first, as in the document; `above` is
// above in the panel, so later in the list.

// Moves layer beside another. Returns the new list, or null when nothing changes.
export function layerBeside(layers, layer, other, above) {
  if (layer === other) return null;
  const out = layers.filter((l) => l !== layer);
  out.splice(out.indexOf(other) + (above ? 1 : 0), 0, layer);
  return out.every((l, i) => l === layers[i]) ? null : out;
}

// Moves objs (an object, or all of a group, together in from.objects) to layer to.
// inner: how many of their groups they leave behind (the ones they are in, not a
// group that is moved itself). path: the groups they come into. next: the objects
// to go beside, or null for the top of the layer. Returns whether anything changed (dry: would).
export function moveObjects({ from, to, objs, inner, path, next = null, above = true, dry = false }) {
  const going = new Set(objs);
  if (next?.some((o) => going.has(o))) return false;
  const before = objs.map((o) => (o.groups || []).slice(0, inner).join()), list = to.objects.filter((o) => !going.has(o));
  const at = !next ? list.length : above ? list.indexOf(next.at(-1)) + 1 : list.indexOf(next[0]);
  list.splice(at, 0, ...objs);
  if (from === to && before[0] === path.join() && list.every((o, i) => o === to.objects[i])) return false;
  if (dry) return true;
  if (from !== to) from.objects = from.objects.filter((o) => !going.has(o));
  to.objects = list;
  for (const o of objs) {
    const groups = [...path, ...(o.groups || []).slice(inner)];
    if (groups.length) o.groups = groups; else delete o.groups;
  }
  return true;
}
