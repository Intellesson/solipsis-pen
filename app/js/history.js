// Taking one step back out of the middle of the history, and putting it in
// again: the user and an agent work on a document at once, and either's change
// can be undone without the other's (editor.js undo()). No DOM
// (test/history.mjs).
//
// Documents here are as in undo snapshots: plain data, each object its JSON.
// changeOf(a, b) is what turns a into b; carry(doc, change) does the same to a
// document that has gone on from a: what isn't part of the change stays. Where
// both touched the same thing, b's comes out, but for a move, which is added
// to whatever else was done.

export function idOf(json) {
  return json.startsWith('{"id":"') ? json.slice(7, json.indexOf('"', 7)) : JSON.parse(json).id;
}

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listed = (v) => Array.isArray(v) && v.every((k) => plain(k) && k.id !== undefined);

// A setting now, changed as a became b.
function value(now, a, b) {
  if (same(a, b)) return now;
  if (same(now, a)) return b;
  if (plain(now) && plain(b) && (plain(a) || a === undefined)) return keys(now, a || {}, b);
  if (listed(now) && listed(b) && listed(a)) return list(now, a, b);
  return b;
}
function keys(now, a, b, skip = null) {
  const out = { ...now };
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip?.has(k)) continue;
    const v = value(now[k], a[k], b[k]);
    if (v === undefined) delete out[k]; else out[k] = v;
  }
  return out;
}

// Puts bring (id -> item) in among now, each after what it follows in seq.
function insert(now, seq, bring, idOfItem) {
  if (!bring.size) return now;
  const have = new Set(now.map(idOfItem)), after = new Map();
  let last = null;
  for (const it of seq) {
    const id = idOfItem(it);
    if (have.has(id)) last = id;
    else if (bring.has(id)) after.set(last, [...(after.get(last) || []), bring.get(id)]);
  }
  return [...(after.get(null) || []), ...now.flatMap((it) => [it, ...(after.get(idOfItem(it)) || [])])];
}
function ordered(now, was, is, idOfItem) {
  const both = new Set(is.map(idOfItem)), a = was.map(idOfItem).filter((id) => both.has(id)), had = new Set(a);
  const b = is.map(idOfItem).filter((id) => had.has(id));
  if (a.every((id, i) => id === b[i])) return now;
  const by = new Map(now.map((it) => [idOfItem(it), it])), seq = b.filter((id) => by.has(id)), inSeq = new Set(seq);
  let i = 0;
  return now.map((it) => (inSeq.has(idOfItem(it)) ? by.get(seq[i++]) : it));
}
function list(now, a, b) {
  const id = (it) => it.id, was = new Map(a.map((it) => [it.id, it])), is = new Map(b.map((it) => [it.id, it]));
  const kept = now.filter((it) => !was.has(it.id) || is.has(it.id)).map((it) => (was.has(it.id) && is.has(it.id) ? keys(it, was.get(it.id), is.get(it.id)) : it));
  const have = new Set(now.map(id)), come = new Map(b.filter((it) => !was.has(it.id) && !have.has(it.id)).map((it) => [it.id, it]));
  return ordered(insert(kept, b, come, id), a, b, id);
}

// ---------- objects ----------

// What makes an object's shape goes together: type's outlines and its wording.
const SHAPE = ['nodes', 'subs', 'closed', 'text', 'image', 'mesh', 'widths', 'trace'];
const near = (a, b) => Math.abs(a - b) < 0.01;

// How far b is a moved, or null if it is more than moved.
function moved(a, b) {
  const n = a.nodes || [], m = b.nodes || [];
  if (!n.length || n.length !== m.length || a.mesh || b.mesh) return null;
  const x = m[0].x - n[0].x, y = m[0].y - n[0].y;
  if (!n.every((p, i) => { const q = m[i]; return near(q.x - p.x, x) && near(q.y - p.y, y) && near(q.ix - p.ix, x) && near(q.iy - p.iy, y) && near(q.ox - p.ox, x) && near(q.oy - p.oy, y); })) return null;
  for (const k of SHAPE) {
    if (k === 'nodes') continue;
    const p = a[k], q = b[k];
    if (p?.m && q?.m) { if (!near(q.m[4] - p.m[4], x) || !near(q.m[5] - p.m[5], y) || !same({ ...p, m: p.m.slice(0, 4), area: 0, path: 0 }, { ...q, m: q.m.slice(0, 4), area: 0, path: 0 })) return null; }
    else if (!same(p, q)) return null;
  }
  return { x, y };
}
const slid = (v, d) => (v?.m ? { ...v, m: [...v.m.slice(0, 4), v.m[4] + d.x, v.m[5] + d.y] } : v);
function move(o, d) {
  const out = { ...o, nodes: (o.nodes || []).map((n) => ({ ...n, x: n.x + d.x, y: n.y + d.y, ix: n.ix + d.x, iy: n.iy + d.y, ox: n.ox + d.x, oy: n.oy + d.y })) };
  for (const k of ['text', 'image']) if (o[k]) out[k] = slid(o[k], d);
  return out;
}
const shapeOf = (o) => Object.fromEntries(SHAPE.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

function object(json, ja, jb) {
  if (json === ja) return jb;
  if (json === jb) return json;
  const now = JSON.parse(json), a = JSON.parse(ja), b = JSON.parse(jb), skip = new Set(SHAPE);
  let shape = shapeOf(now);
  if (!same(shapeOf(a), shapeOf(b))) {
    let d;
    if (same(shape, shapeOf(a))) shape = shapeOf(b);
    else if ((d = moved(a, b))) {
      shape = shapeOf(move(now, d));
      // A gradient goes along with its object.
      for (const k of ['fill', 'stroke']) if (a[k]?.m && b[k]?.m && now[k]?.m && !same(now[k], a[k]) && moved({ ...a, text: undefined, image: a[k] }, { ...b, text: undefined, image: b[k] })) { now[k] = slid(now[k], d); skip.add(k); }
    } else if ((d = moved(a, now))) shape = shapeOf(move(b, d));
    else shape = shapeOf(b);
  }
  const out = keys(now, a, b, skip);
  for (const k of SHAPE) if (shape[k] === undefined) delete out[k]; else out[k] = shape[k];
  return JSON.stringify(out);
}

// ---------- documents ----------

const inks = (now, b) => (now || b ? { ...b, ...now } : undefined);   // a table of what colours mean: nothing is lost by keeping an entry

export function changeOf(a, b) {
  const index = (doc) => { const m = new Map(); for (const l of doc.layers) for (const j of l.objects) m.set(idOf(j), { j, l: l.id }); return m; };
  const A = index(a), B = index(b), objs = new Map();
  for (const [id, p] of A) { const q = B.get(id); if (!q || q.j !== p.j || q.l !== p.l) objs.set(id, [p, q]); }
  for (const [id, q] of B) if (!A.has(id)) objs.set(id, [undefined, q]);
  return { a, b, objs };
}

export function carry(doc, { a, b, objs }) {
  const layerA = new Map(a.layers.map((l) => [l.id, l])), layerB = new Map(b.layers.map((l) => [l.id, l]));
  const meta = ({ objects, ...l }) => l;
  const lists = new Map(), fromElsewhere = new Map();
  for (const l of doc.layers) {
    lists.set(l.id, l.objects.flatMap((j) => {
      const c = objs.get(idOf(j));
      if (!c) return [j];
      const [p, q] = c;
      if (!q) return [];                       // gone in b
      if (!p) return [q.j];                    // there already, come some other way
      const out = object(j, p.j, q.j);
      if (p.l !== q.l && l.id === p.l) { fromElsewhere.set(idOf(j), out); return []; }
      return [out];
    }));
  }
  // The layers themselves; one with something of someone else's on it stays.
  let layers = list(doc.layers.map(meta), a.layers.map(meta), b.layers.map(meta));
  const left = new Set(layers.map((l) => l.id));
  for (const l of doc.layers) if (!left.has(l.id) && lists.get(l.id).length) layers = [...layers, meta(l)];
  if (!layers.length) layers = doc.layers.map(meta);
  // What this change brings, by the layer it goes on.
  const have = new Set([...lists.values()].flat().map(idOf)), top = layers.at(-1).id, bring = new Map(layers.map((l) => [l.id, new Map()]));
  for (const [id, [p, q]] of objs) {
    if (!q || have.has(id) || (p && !fromElsewhere.has(id))) continue;
    (bring.get(q.l) || bring.get(top)).set(id, fromElsewhere.get(id) || q.j);
  }
  const out = layers.map((l) => {
    const is = layerB.get(l.id), was = layerA.get(l.id), come = bring.get(l.id), here = new Set((is?.objects || []).map(idOf));
    let objects = insert(lists.get(l.id) || [], is?.objects || [], come, idOf);
    // From a layer that isn't there any more.
    objects = [...objects, ...[...come].filter(([id]) => !here.has(id)).map(([, j]) => j)];
    if (is && was) objects = ordered(objects, was.objects, is.objects, idOf);
    return { ...l, objects: whole(objects) };
  });
  const rest = keys({ ...doc, layers: 0 }, { ...a, layers: 0 }, { ...b, layers: 0 }, new Set(['layers', 'inks']));
  const table = inks(doc.inks, b.inks);
  if (table) rest.inks = table; else delete rest.inks;
  rest.layers = out;
  if (rest.artboards && !rest.artboards.length) rest.artboards = doc.artboards;
  if (!rest.artboards?.some((k) => k.id === rest.activeArtboard)) rest.activeArtboard = rest.artboards?.[0]?.id;
  if ('activeLayer' in rest && !out.some((l) => l.id === rest.activeLayer)) rest.activeLayer = out.at(-1).id;
  return rest;
}

// A group's members sit next to each other.
function whole(objects) {
  const items = objects.map((j) => { const m = j.match(/"groups":(\[[^\]]*\])/); return { j, g: m ? JSON.parse(m[1]) : [] }; });
  const gather = (part, depth) => {
    const out = [], at = new Map();
    for (const it of part) {
      const g = it.g[depth];
      if (g === undefined) out.push([it]);
      else if (at.has(g)) at.get(g).push(it);
      else { const c = [it]; c.group = true; at.set(g, c); out.push(c); }
    }
    return out.flatMap((c) => (c.group ? gather(c, depth + 1) : c));
  };
  return gather(items, 0).map((it) => it.j);
}
