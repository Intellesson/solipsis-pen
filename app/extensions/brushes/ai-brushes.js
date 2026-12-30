// Illustrator's brushes, from the native data the .ai reader gives
// (art.native: plugin objects, brush pattern artwork, brushed paths). Pure: no
// DOM, so test/brushes.mjs runs it in Node.
//
// A brush is a plugin object: the brush tool's name, the brush's name, then
// its settings as one string. Worked out from Illustrator's own brush
// libraries (Presets/<language>/Brushes):
//   Calligraphic  "1 size size roundness roundness angle angle k k k f": each
//                 setting as a range (lowest, highest) with its kind of
//                 variation after (0 fixed, 1 random, 2+ pressure and the
//                 like); we take the middle.
//   Scatter       "2 /art/ key / rel  size size k  spacing spacing k  scatter
//                 scatter k  rotation rotation k  f f": sizes, spacing and
//                 scatter as fractions, rotation in degrees; rel 1 turns the
//                 copies with the path.
//   Art           "2 / art/ / / / / 0 0/ key / _ stretch width _ colour flipAlong
//                 flipAcross _ width width _ guides start end overlap": stretch 0
//                 scales in proportion, guides 1 stretches only between the
//                 guides (start from the art's left, end from its right).
//   Pattern       "2 / side/ inner/ outer/ end/ start/ 0 0/ key / _ fit scale
//                 spacing colour flipAlong flipAcross _ scale scale …": fit 0
//                 stretches, 1 adds space, 2 approximates the path.
// key is the key colour ("0 g" grey, "5 r g b"), used only by Hue Shift;
// colour is 1 None, 2 Tints, 3 Tints and Shades, 4 Hue Shift (all but None
// become our Tints). The artwork is a brush pattern block (%AI8_BeginBrushPattern)
// whose first, unpainted path is the tile's box. The pattern tiles' order is
// read from the libraries' artwork: arrowheads come fourth, tails fifth, and
// border brushes with one corner tile (for frames: outer corners) put it third.
// Not brought in: bristle and image brushes, clipping inside brush artwork
// (the artwork shows unclipped), gradients (their first colour), the
// variation of calligraphic and art brush settings, the art brush's
// direction (the first number, 1 or 3: art with 3 already runs along x) and
// overlap.

const TOOLS = {
  'Adobe Calligraphic Brush Tool': 'calligraphic',
  'Adobe Scatter Brush Tool': 'scatter',
  'Adobe ArtOnPath Brush Tool': 'art',
  'Adobe PatternOnPath Brush Tool': 'pattern',
};
export const kindOfTool = (tool) => TOOLS[tool] || null;

const numbers = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).map(Number).map((v) => (Number.isFinite(v) ? v : 0));
const mid = (a, b) => (a + b) / 2;
const pct = (a, b) => [a * 100, b * 100].sort((p, q) => p - q);
const angle = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const colorize = (n) => (n >= 2 ? 'tints' : 'none');

// A brush definition's settings, and the names of the artwork it uses:
// { kind, settings, arts: { art } | { side, outer, inner, start, end } }, or
// null for a kind we can't draw.
export function parseDefinition(tool, data) {
  const kind = kindOfTool(tool);
  if (!kind) return null;
  if (kind === 'calligraphic') {
    const n = numbers(data);
    if (n.length < 7) return null;
    return { kind, settings: { size: Math.max(0, mid(n[1], n[2])), roundness: Math.min(100, Math.max(0, mid(n[3], n[4]))), angle: angle(mid(n[5], n[6])) }, arts: {} };
  }
  const parts = String(data).split('/');
  const n = numbers(parts[parts.length - 1]);
  if (kind === 'scatter') {
    if (parts.length < 4 || n.length < 13) return null;
    return {
      kind, arts: { art: parts[1] },
      settings: {
        relative: n[0] === 1 ? 'path' : 'page', size: pct(n[1], n[2]), spacing: pct(n[4], n[5]), scatter: pct(n[7], n[8]),
        rotation: [n[10], n[11]].sort((p, q) => p - q), colorize: 'none',
      },
    };
  }
  if (parts.length < 9 || n.length < 10) return null;
  const tiles = parts.slice(1, 6);
  if (kind === 'art') {
    const guides = n[11] === 1 && n.length >= 14;
    return {
      kind, arts: { art: tiles[0] },
      settings: {
        stretch: guides ? 'guides' : n[1] === 0 ? 'proportional' : 'stretch', ...(guides && { guides: [Math.max(0, n[12]), Math.max(0, n[13])] }),
        width: (n[2] || 1) * 100, colorize: colorize(n[4]), flipAlong: n[5] === 1, flipAcross: n[6] === 1,
      },
    };
  }
  const [side, inner, outer, end, start] = tiles;
  return {
    kind, arts: { side, outer, inner, start, end },
    settings: { fit: n[1] === 1 ? 'space' : 'stretch', scale: (n[2] || 1) * 100, colorize: colorize(n[4]), flipAlong: n[5] === 1, flipAcross: n[6] === 1 },
  };
}

// ---------- artwork ----------

const solid = (v) => (typeof v === 'string' ? v : v && Array.isArray(v.stops) && v.stops.length ? v.stops[0][1] : v && v.pattern !== undefined ? '#808080' : 'none');
const unpainted = (n) => n.kind === 'path' && n.fill === 'none' && n.stroke === 'none' && !n.clips;

// The paths of a tree from the reader (groups opened, clipping paths left out).
function pathsOf(items, out = []) {
  for (const n of items || []) {
    if (n.hidden) continue;
    if (n.kind === 'group') pathsOf(n.items, out);
    else if (n.kind === 'path' && !n.clips && n.subs?.length) out.push(n);
  }
  return out;
}

// The first leaf of the tree: a brush tile's box when it is unpainted.
function firstLeaf(items) {
  let n = items?.[0];
  while (n?.kind === 'group') n = n.items[0];
  return n;
}

function boxOf(paths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const s of p.subs) for (const q of s.nodes) {
    for (const [x, y] of [[q.x, q.y], [q.ix, q.iy], [q.ox, q.oy]]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return x1 > x0 ? { x0, y0, x1, y1 } : null;
}

// A brush's art ({ w, h, paths }, as brushes.js keeps it) from the reader's
// tree: x from the box's left, y from its middle.
export function artFromTree(tree) {
  if (!tree?.items) return null;
  const leaf = firstLeaf(tree.items);
  const paths = pathsOf(tree.items).filter((p) => !unpainted(p));
  if (!paths.length) return null;
  const box = leaf && unpainted(leaf) ? boxOf([leaf]) : boxOf(paths);
  if (!box) return null;
  const r = (v) => Math.round(v * 1000) / 1000;
  const cy = (box.y0 + box.y1) / 2, w = box.x1 - box.x0, h = box.y1 - box.y0;
  const at = (x, y) => [x - box.x0, y - cy];
  if (!(w > 0.001)) return null;
  return {
    w: r(w), h: r(Math.max(h, 0.001)),
    paths: paths.slice(0, 500).map((p) => ({
      subs: p.subs.map((s) => ({ closed: !!s.closed, pts: s.nodes.flatMap((q) => [...at(q.x, q.y), ...at(q.ix, q.iy), ...at(q.ox, q.oy)].map(r)) })),
      fill: solid(p.fill), stroke: solid(p.stroke), sw: p.stroke === 'none' ? 0 : r(p.lw || 0),
      ...(p.rule && p.subs.length > 1 && { rule: 'evenodd' }),
    })),
  };
}

// Art turned half round its middle. Illustrator's corner tiles face the
// other way from ours (brush-geometry.js turns a corner tile to the way the
// path comes in; theirs join the sides at their top and right edges).
export function halfTurn(art) {
  return { ...art, paths: art.paths.map((p) => ({ ...p, subs: p.subs.map((s) => ({ ...s, pts: s.pts.map((v, i) => (i % 2 ? -v : art.w - v)) })) })) };
}

// ---------- the whole file ----------

const idOf = (name, taken) => {
  const base = `ai-${String(name).toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'brush'}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  taken.add(id);
  return id;
};

// The brushes Illustrator's data defines, as our brushes (to be cleaned by
// cleanBrush), in the order of its Brushes panel. Also counts what was left out.
// native: art.native from the .ai reader.
export function brushesFromNative(native) {
  const out = [], skipped = [], taken = new Set();
  if (!native?.plugins) return { brushes: out, skipped };
  const order = native.plugins.find((p) => p.tool === 'Adobe Brush Manager Order');
  const defs = native.plugins.filter((p) => / Brush Tool$/.test(p.tool));
  if (order) {
    const rank = new Map();
    const bits = order.data.split('/').map((s) => s.trim());
    for (let i = 0; i + 1 < bits.length; i += 2) rank.set(`${bits[i]}\n${bits[i + 1]}`, i);
    defs.sort((a, b) => (rank.get(`${a.tool}\n${a.name.trim()}`) ?? 1e9) - (rank.get(`${b.tool}\n${b.name.trim()}`) ?? 1e9));
  }
  const artNamed = (name) => {
    if (!name || !name.trim()) return null;
    return artFromTree(native.brushPattern(name) || native.brushPattern(name.replace(/^ /, '')) || native.brushPattern(name.trim()));
  };
  for (const d of defs) {
    const def = parseDefinition(d.tool, d.data);
    if (!def) { skipped.push(d.name); continue; }
    const b = { id: idOf(d.name, taken), name: d.name.trim() || d.name, kind: def.kind, ai: `${d.tool}\n${d.name}`, ...def.settings };
    if (def.kind === 'scatter' || def.kind === 'art') {
      b.art = artNamed(def.arts.art);
      if (!b.art) { skipped.push(d.name); continue; }
      if (b.guides && b.guides[0] + b.guides[1] >= b.art.w) { b.stretch = 'stretch'; delete b.guides; }
    } else if (def.kind === 'pattern') {
      b.tiles = {};
      for (const k of ['side', 'outer', 'inner', 'start', 'end']) {
        const a = artNamed(def.arts[k]);
        if (a) b.tiles[k] = k === 'outer' || k === 'inner' ? halfTurn(a) : a;
      }
      if (!b.tiles.side) {
        const first = Object.values(b.tiles)[0];
        if (!first) { skipped.push(d.name); continue; }
        b.tiles.side = first;
      }
    }
    out.push(b);
  }
  return { brushes: out, skipped };
}

// The brush a brushed path's reference names: { tool, name } against the
// brushes made above (their `ai` key).
export const brushFor = (brushes, ref) => brushes.find((b) => b.ai === `${ref.tool}\n${ref.name}`)
  || brushes.find((b) => b.ai.split('\n')[0] === ref.tool && b.name === String(ref.name).trim()) || null;
