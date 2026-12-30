// What artwork leans on in its document, taken along when its page moves to
// another (move.js): the definitions extensions keep in doc.ext and artwork
// names by id (DEFS: patterns, symbols, character and paragraph styles), the
// page number styles pages name, and every picture named by a "ref" (a
// picture object's, an image brush's, one in a symbol's art).
//
// In the destination a definition it already has the same as is used; any
// other comes in, under a new id if its own is taken, and the artwork is
// changed to name it. Colours the inks changed on the way (mergeInks) are
// changed in extension data and definitions too, so a pattern's fill still
// matches its pattern. No DOM; test/chain-carry.mjs runs it in Node.

const HEX = /^#[0-9a-f]{6}$/i;
const REF = /"ref":"([\w-]{1,64})"/g;

// Where each kind of definition is kept, and what names one. uses(obj, looks)
// lists [id, set(newId)]; looks are the groups' looks, replaced through
// setLook(group, look), never changed in place.
const typeRefs = (o, key) => {
  if (!o.text) return [];
  const out = [];
  if (key === 'ps') { if (o.text.ps) out.push([o.text.ps, (id) => { o.text.ps = id; }]); return out; }
  if (o.text.cs) out.push([o.text.cs, (id) => { o.text.cs = id; }]);
  for (const r of o.text.runs || []) if (r.cs) out.push([r.cs, (id) => { r.cs = id; }]);
  return out;
};
const DEFS = [
  // Symbols first: their art may use the others.
  { key: 'symbols', art: (d) => d.art, uses: () => [], groups: (look) => look?.ext?.symbol?.id, rename: (look, id) => ({ ...look, ext: { ...look.ext, symbol: { ...look.ext.symbol, id } } }) },
  { key: 'patterns', uses: (o) => (o.ext?.pattern?.id ? [[o.ext.pattern.id, (id) => { o.ext = { ...o.ext, pattern: { ...o.ext.pattern, id } }; }]] : []) },
  { key: 'char-styles', uses: (o) => typeRefs(o, 'cs') },
  { key: 'para-styles', uses: (o) => typeRefs(o, 'ps') },
];

const listOf = (doc, key) => (Array.isArray(doc.ext?.[key]) ? doc.ext[key] : []);
const same = (a, b) => JSON.stringify({ ...a, id: '' }) === JSON.stringify({ ...b, id: '' });

// The definitions objs (with looks, a Map of group looks) name in doc:
// { key: [definition] }, those named by a symbol's art among them.
export function defsOf(doc, objs, looks) {
  const out = {}, seen = {};
  const all = objs.slice();
  for (const d of DEFS) {
    const have = new Map(listOf(doc, d.key).map((x) => [x.id, x])), want = seen[d.key] = new Set();
    for (const o of all) for (const [id] of d.uses(o)) want.add(id);
    if (d.groups) for (const look of looks.values()) { const id = d.groups(look); if (id) want.add(id); }
    const list = [...want].filter((id) => have.has(id)).map((id) => structuredClone(have.get(id)));
    if (list.length) out[d.key] = list;
    if (d.art) for (const x of list) all.push(...d.art(x));
  }
  return out;
}

// The pictures objs, looks and defs name: a Set of refs.
export function refsOf(objs, looks, defs) {
  const out = new Set();
  const scan = (v) => { if (v) for (const m of JSON.stringify(v).matchAll(REF)) out.add(m[1]); };
  for (const o of objs) { if (o.image?.ref) out.add(o.image.ref); scan(o.ext); }
  for (const look of looks.values()) scan(look?.ext);
  scan(defs);
  return out;
}

const walkHex = (v, fn) => {
  if (typeof v === 'string') return HEX.test(v) ? fn(v) : v;
  if (Array.isArray(v)) return v.map((x) => walkHex(x, fn));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walkHex(x, fn)]));
  return v;
};

// Stand-ins for the colours in extension data, definitions and page number
// styles, one plain object each, to go through mergeInks() with the artwork.
export function colourStandIns(objs, looks, defs, styles) {
  const found = new Set();
  const see = (v) => { if (v) walkHex(v, (hex) => { found.add(hex.toLowerCase()); return hex; }); };
  for (const o of objs) see(o.ext);
  for (const look of looks.values()) see(look?.ext);
  see(defs);
  see(styles);
  return [...found].map((hex) => ({ was: hex, fill: hex, stroke: 'none' }));
}
// Once the inks are merged: changes what the stand-ins stood for. Gives defs
// and styles as they are now; objs' and looks' extension data is replaced.
export function recolourCarried(standIns, objs, looks, defs, styles) {
  const map = new Map(standIns.filter((s) => s.fill !== s.was).map((s) => [s.was, s.fill]));
  if (!map.size) return { defs, styles };
  const fn = (hex) => map.get(hex.toLowerCase()) || hex;
  for (const o of objs) if (o.ext) o.ext = walkHex(o.ext, fn);
  for (const [g, look] of looks) if (look?.ext) looks.set(g, { ...look, ext: walkHex(look.ext, fn) });
  return { defs: walkHex(defs, fn), styles: walkHex(styles, fn) };
}

// Puts defs into doc (its lists are replaced) and makes objs and looks name
// them. Groups whose look changed get a new id (newId()), as a look is never
// changed under its own. objs are changed in place, looks (a Map) added to.
export function bringDefs(doc, objs, looks, defs, newId) {
  const renamed = new Map();   // group -> its new id
  const all = objs.slice();
  for (const d of DEFS) if (d.art) for (const x of defs[d.key] || []) all.push(...d.art(x));
  // The definitions named by another's art first, so that art is final
  // before the one holding it is compared.
  for (const d of [...DEFS].reverse()) {
    const coming = defs[d.key];
    if (!coming?.length) continue;
    const list = listOf(doc, d.key), ids = new Map(), add = [];
    for (const x of coming) {
      const twin = list.find((y) => y.id === x.id && same(x, y)) || list.find((y) => same(x, y));
      if (twin) { ids.set(x.id, twin.id); continue; }
      const id = list.some((y) => y.id === x.id) ? newId() : x.id;
      ids.set(x.id, id);
      add.push({ ...x, id });
    }
    for (const o of all) for (const [id, set] of d.uses(o)) if (ids.has(id) && ids.get(id) !== id) set(ids.get(id));
    if (d.groups) {
      for (const [g, look] of [...looks]) {
        const id = d.groups(look);
        if (!ids.has(id) || ids.get(id) === id) continue;
        const ng = newId();
        renamed.set(g, ng);
        looks.set(ng, d.rename(look, ids.get(id)));
      }
    }
    if (add.length) doc.ext = { ...doc.ext, [d.key]: [...list, ...add] };
  }
  if (renamed.size) for (const o of objs) if (o.groups?.some((g) => renamed.has(g))) o.groups = o.groups.map((g) => renamed.get(g) || g);
}

// The page number styles boards name, from the document they come from.
export function numberStylesOf(doc, boards) {
  const want = new Set(boards.map((b) => b.number?.style).filter(Boolean));
  return (doc.pageNumbers?.styles || []).filter((s) => want.has(s.id)).map((s) => structuredClone(s));
}
// Brings them into doc: Map(old id -> its id there). A document with no page
// numbers of its own takes none (its pages then show none).
export function bringNumberStyles(doc, styles, newId) {
  const ids = new Map(), setup = doc.pageNumbers;
  if (!setup) return ids;
  const add = [];
  for (const s of styles) {
    const twin = setup.styles.find((x) => x.id === s.id && same(x, s)) || setup.styles.find((x) => same(x, s));
    const id = twin?.id || (setup.styles.some((x) => x.id === s.id) ? newId() : s.id);
    ids.set(s.id, id);
    if (!twin) add.push({ ...s, id });
  }
  if (add.length) doc.pageNumbers = { ...setup, styles: [...setup.styles, ...add] };
  return ids;
}

// ---------- backing sheets ----------

// Books are often drawn with one plain sheet behind a row of pages. It is on
// the page its middle is on, but backs the others too, so moved whole with that
// page it left them bare and lay over whatever was beside its new place.

// The box of o if it is such a sheet's kind (a plain filled rectangle), or null.
function plainRect(o) {
  if (o.text || o.image || o.mesh || o.subs || o.clip || o.mask || o.groups?.length || o.widths || !o.closed || o.nodes?.length !== 4) return null;
  if (typeof o.fill !== 'string' || o.fill === 'none' || (o.stroke && o.stroke !== 'none') || Object.keys(o.ext || {}).length) return null;
  const xs = o.nodes.map((n) => n.x), ys = o.nodes.map((n) => n.y);
  const x = Math.min(...xs), y = Math.min(...ys), r = Math.max(...xs), b = Math.max(...ys), near = (p, q) => Math.abs(p - q) < 0.01;
  const corner = (n) => (near(n.x, x) || near(n.x, r)) && (near(n.y, y) || near(n.y, b)) && near(n.ix, n.x) && near(n.iy, n.y) && near(n.ox, n.x) && near(n.oy, n.y);
  if (!o.nodes.every(corner) || new Set(o.nodes.map((n) => `${near(n.x, x)} ${near(n.y, y)}`)).size !== 4) return null;
  return { x, y, r, b };
}

// The boards o is the backing sheet of: all it covers, when that is two or more.
export function backedBy(o, boards) {
  const s = plainRect(o);
  if (!s) return [];
  const on = boards.filter((k) => {
    const w = Math.min(s.r, k.x + k.width) - Math.max(s.x, k.x), h = Math.min(s.b, k.y + k.height) - Math.max(s.y, k.y);
    return w > 0 && h > 0 && w * h > k.width * k.height * 0.9;
  });
  return on.length > 1 ? on : [];
}

// A copy of sheet o cut to one board, with up to 3 mm round it for the bleed.
export function sheetFor(o, board) {
  const s = plainRect(o), out = structuredClone(o), BLEED = 8.5;
  const x = Math.max(s.x, board.x - BLEED), y = Math.max(s.y, board.y - BLEED), r = Math.min(s.r, board.x + board.width + BLEED), b = Math.min(s.b, board.y + board.height + BLEED);
  for (const n of out.nodes) {
    n.x = n.ix = n.ox = Math.abs(n.x - s.x) < 0.01 ? x : r;
    n.y = n.iy = n.oy = Math.abs(n.y - s.y) < 0.01 ? y : b;
  }
  return out;
}

// ---------- threaded text ----------

const threadOf = (o) => o.ext?.thread?.id;
const rethread = (o, id) => { o.ext = { ...o.ext, thread: { ...o.ext.thread, id } }; };
// Artwork that leaves: the frames of its threads that stay become threads of
// their own, so they don't take back the wording that goes with it.
export function partThreads(stay, go, newId) {
  const ids = new Map(go.map(threadOf).filter(Boolean).map((id) => [id, null]));
  if (!ids.size) return;
  for (const o of stay) {
    const id = threadOf(o);
    if (!ids.has(id)) continue;
    if (!ids.get(id)) ids.set(id, newId());
    rethread(o, ids.get(id));
  }
}
// Artwork that arrives: threads of its own, whatever the document has.
export function freshThreads(objs, newId) {
  const ids = new Map();
  for (const o of objs) {
    const id = threadOf(o);
    if (!id) continue;
    if (!ids.has(id)) ids.set(id, newId());
    rethread(o, ids.get(id));
  }
}
