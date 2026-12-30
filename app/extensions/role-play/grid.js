// The pure part of Role Play: the grid. No DOM (test/role-play.mjs).
//
// A square is 72 pt, an inch, so a map prints at the size miniatures are made
// for; what a virtual tabletop wants per square is a matter of the export's
// scale. How many squares a map has is its artboard's size, never stored.
//
//   square       cols x rows
//   hex-rows     hexes with a point at the top, every other row half a hex in
//   hex-columns  hexes with a flat top, every other column half a hex down
// A hex is a square's 72 pt between its two flat sides.

export const CELL = 72, MOST = 200;
export const KINDS = [['square', 'Squares'], ['hex-rows', 'Hexes in Rows'], ['hex-columns', 'Hexes in Columns']];
export const DEFAULT_GRID = { kind: 'square', color: '#000000', opacity: 0.35, width: 1.5, show: true, snap: true, print: true };
const SIDE = CELL / Math.sqrt(3), STEP = SIDE * 1.5;

const num = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
export function cleanGrid(g) {
  const d = DEFAULT_GRID;
  return {
    kind: KINDS.some(([k]) => k === g?.kind) ? g.kind : d.kind,
    color: /^#[0-9a-f]{6}$/i.test(g?.color) ? g.color.toLowerCase() : d.color,
    opacity: num(g?.opacity, d.opacity, 0, 1), width: num(g?.width, d.width, 0.25, 12),
    show: g?.show !== false, snap: g?.snap !== false, print: g?.print !== false,
  };
}

// doc.ext['role-play']: { grid, layers: { <role>: <layer id> }, gm: [layer ids],
// was: { <board id>: { w, h, W, H } } } (what each artboard measured before it
// was a map, and what it was made then).
export function cleanMaps(v, doc) {
  if (!v || typeof v !== 'object') return undefined;
  const ids = Array.isArray(doc?.layers) ? new Set(doc.layers.map((l) => l.id)) : null;
  const known = (id) => typeof id === 'string' && id.length < 100 && (!ids || ids.has(id));
  const layers = {}, was = {};
  for (const [k, id] of Object.entries(v.layers || {}).slice(0, 20)) if (/^[a-z]{1,20}$/.test(k) && known(id)) layers[k] = id;
  for (const [id, s] of Object.entries(v.was || {}).slice(0, 500)) if (['w', 'h', 'W', 'H'].every((k) => s?.[k] > 0 && s[k] < 20000)) was[id] = { w: s.w, h: s.h, W: s.W, H: s.H };
  return { grid: cleanGrid(v.grid), layers, gm: (Array.isArray(v.gm) ? v.gm : []).filter(known).slice(0, 200), was };
}

export function sizeOf(kind, cols, rows) {
  if (kind === 'hex-rows') return { width: (cols + (rows > 1 ? 0.5 : 0)) * CELL, height: rows * STEP + SIDE / 2 };
  if (kind === 'hex-columns') return { width: cols * STEP + SIDE / 2, height: (rows + (cols > 1 ? 0.5 : 0)) * CELL };
  return { width: cols * CELL, height: rows * CELL };
}
const whole = (v) => Math.min(MOST, Math.max(1, Math.round(v)));
// The whole squares nearest to a box's size.
export function squaresOf(kind, { width, height }) {
  if (kind === 'hex-rows') { const rows = whole((height - SIDE / 2) / STEP); return { cols: whole(width / CELL - (rows > 1 ? 0.5 : 0)), rows }; }
  if (kind === 'hex-columns') { const cols = whole((width - SIDE / 2) / STEP); return { cols, rows: whole(height / CELL - (cols > 1 ? 0.5 : 0)) }; }
  return { cols: whole(width / CELL), rows: whole(height / CELL) };
}

export function centreOf(kind, box, c, r) {
  if (kind === 'hex-rows') return { x: box.x + (c + 0.5 + (r & 1 ? 0.5 : 0)) * CELL, y: box.y + SIDE + r * STEP };
  if (kind === 'hex-columns') return { x: box.x + SIDE + c * STEP, y: box.y + (r + 0.5 + (c & 1 ? 0.5 : 0)) * CELL };
  return { x: box.x + (c + 0.5) * CELL, y: box.y + (r + 0.5) * CELL };
}
// A square's (or hex's) corners.
export function cornersOf(kind, box, c, r) {
  const { x, y } = centreOf(kind, box, c, r), h = CELL / 2;
  if (kind === 'square') return [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]];
  const turn = kind === 'hex-rows' ? 30 : 0;
  return [0, 1, 2, 3, 4, 5].map((i) => { const a = ((i * 60 + turn) * Math.PI) / 180; return [x + SIDE * Math.cos(a), y + SIDE * Math.sin(a)]; });
}
// Round squares or hexes that touch: loops of corners, each edge with one of them on one side only.
// Two that meet at a corner only stay apart, or joined, one loop goes round both.
export function loopsOf(kind, box, cells, joined = false) {
  const next = new Map(), at = ([x, y]) => `${x},${y}`, edges = new Map();
  for (const [c, r] of new Map(cells.map((q) => [`${q}`, q])).values()) {
    const p = cornersOf(kind, box, c, r).map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
    p.forEach((a, i) => { const b = p[(i + 1) % p.length], back = `${at(b)} ${at(a)}`; if (!edges.delete(back)) edges.set(`${at(a)} ${at(b)}`, [a, b]); });
  }
  for (const [a, b] of edges.values()) { if (!next.has(at(a))) next.set(at(a), []); next.get(at(a)).push(b); }
  const loops = [];
  for (const [k, outs] of next) while (outs.length) {
    const start = k.split(',').map(Number), pts = [start];
    let from = start, now = outs.shift();
    for (;;) {
      // Where two meet at a corner only, turning right keeps them apart and turning left joins them.
      const list = next.get(at(now)), dx = now[0] - from[0], dy = now[1] - from[1], i = list.findIndex(([x, y]) => (dx * (y - now[1]) - dy * (x - now[0])) * (joined ? -1 : 1) > 1);
      if (at(now) === k && (!joined || i < 0)) break;
      const [to] = list.splice(Math.max(0, i), 1);
      if (Math.abs(dx * (to[1] - now[1]) - dy * (to[0] - now[0])) > 1) pts.push(now);
      from = now; now = to;
    }
    loops.push(pts);
  }
  return loops;
}
// The square a place is in, null outside the map.
export function cellAt(kind, box, x, y) {
  const { cols, rows } = squaresOf(kind, box);
  let c = Math.floor((x - box.x) / CELL), r = Math.floor((y - box.y) / CELL);
  if (kind !== 'square') {
    let best = Infinity;
    const c0 = Math.floor((x - box.x) / (kind === 'hex-rows' ? CELL : STEP)), r0 = Math.floor((y - box.y) / (kind === 'hex-rows' ? STEP : CELL));
    for (let i = c0 - 1; i <= c0 + 1; i++) for (let j = r0 - 1; j <= r0 + 1; j++) {
      const p = centreOf(kind, box, i, j), d = Math.hypot(p.x - x, p.y - y);
      if (d < best) { best = d; c = i; r = j; }
    }
    if (best > SIDE * 1.001) return null;
  }
  return c >= 0 && r >= 0 && c < cols && r < rows ? { c, r } : null;
}

const n = (v) => +v.toFixed(3);
export function gridPath(kind, box) {
  const { cols, rows } = squaresOf(kind, box);
  let d = '';
  if (kind === 'square') {
    for (let i = 0; i <= cols; i++) d += `M${n(box.x + i * CELL)} ${n(box.y)}V${n(box.y + rows * CELL)}`;
    for (let i = 0; i <= rows; i++) d += `M${n(box.x)} ${n(box.y + i * CELL)}H${n(box.x + cols * CELL)}`;
    return d;
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) d += `M${cornersOf(kind, box, c, r).map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`;
  return d;
}

// What moving and drawing snap to: the squares' edges, or the hexes' middles.
export function snapLines(kind, box) {
  const { cols, rows } = squaresOf(kind, box), x = new Set(), y = new Set();
  if (kind === 'square') {
    for (let i = 0; i <= cols; i++) x.add(box.x + i * CELL);
    for (let i = 0; i <= rows; i++) y.add(box.y + i * CELL);
  } else {
    for (let i = 0; i < Math.max(cols, 2); i++) for (const j of [0, 1]) x.add(centreOf(kind, box, i, j).x);
    for (let j = 0; j < Math.max(rows, 2); j++) for (const i of [0, 1]) y.add(centreOf(kind, box, i, j).y);
  }
  return { x: [...x], y: [...y] };
}
// A place put on the grid: a square's middle or corner, whichever a thing so
// many squares across wants (odd: the middle), or the nearest half square.
export function snapTo(kind, box, x, y, size = 1) {
  if (kind !== 'square') { const c = cellAt(kind, box, x, y); return c ? centreOf(kind, box, c.c, c.r) : { x, y }; }
  const at = (v, o) => (Math.round(size) % 2 || size < 1 ? o + (Math.floor((v - o) / CELL) + 0.5) * CELL : o + Math.round((v - o) / CELL) * CELL);
  return { x: at(x, box.x), y: at(y, box.y) };
}
// A wall's corner: the nearest corner of a square, or of half a square; of a hex, its corners.
export function cornerNear(kind, box, x, y, half = false) {
  if (kind !== 'square') {
    const c = cellAt(kind, box, x, y);
    if (!c) return { x, y };
    const [a, b] = cornersOf(kind, box, c.c, c.r).sort((p, q) => Math.hypot(p[0] - x, p[1] - y) - Math.hypot(q[0] - x, q[1] - y))[0];
    return { x: a, y: b };
  }
  const s = half ? CELL / 2 : CELL;
  return { x: box.x + Math.round((x - box.x) / s) * s, y: box.y + Math.round((y - box.y) / s) * s };
}
