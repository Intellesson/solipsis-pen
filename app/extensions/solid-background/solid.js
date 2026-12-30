// The pure part of Solid Background: what the document keeps, and the boxes
// it paints. No DOM (test/solid-background.mjs).
//
// doc.ext['solid-background'] is { color, boards }: color is every board's
// ('#rrggbb', or null for none), boards ({ <board id>: '#rrggbb' or null })
// those that differ. It is replaced, never changed in place.

const HEX = /^#[0-9a-f]{6}$/;
export const hexOf = (v) => (typeof v === 'string' && HEX.test(v.toLowerCase()) ? v.toLowerCase() : null);

export function cleanSolid(v, doc) {
  if (!v || typeof v !== 'object') return undefined;
  const color = hexOf(v.color), boards = {};
  const known = Array.isArray(doc?.artboards) ? new Set(doc.artboards.map((b) => b.id)) : null;
  if (v.boards && typeof v.boards === 'object') for (const [id, c] of Object.entries(v.boards).slice(0, 5000)) {
    const own = hexOf(c);
    if ((!known || known.has(id)) && own !== color && (own || c === null)) boards[id] = own;
  }
  return color || Object.values(boards).some(Boolean) ? { color, boards } : undefined;
}

// v with a colour (null: none) for one board, or for all of them.
export function withColor(v, color, board = null) {
  if (!board) return cleanSolid({ color, boards: {} });
  return cleanSolid({ color: v?.color || null, boards: { ...v?.boards, [board]: color } });
}

export const colorOf = (v, b) => (!v || b.overflow ? null : Object.hasOwn(v.boards, b.id) ? v.boards[b.id] : v.color);

const cut = (r, w) => {
  const x = Math.max(r.x, w.x), y = Math.max(r.y, w.y), right = Math.min(r.x + r.width, w.x + w.width), bottom = Math.min(r.y + r.height, w.y + w.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
};
const grown = (b, by) => ({ x: b.x - by, y: b.y - by, width: b.width + by * 2, height: b.height + by * 2 });
const same = (a, b) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) < 1e-6);

const ROOM = 100;   // past the edge, for the bleed; the sheet cuts it off

// What is painted on one sheet, in order: [{ x, y, width, height, color }].
// area is the sheet's window onto the document; sheet lists its boards (or id
// is its one board), and those run on into the bleed. A window that is no
// board (a slice) gets whatever boards it lies over. All the bleeds first, so
// one page's never lies over the page facing it.
export function paintsOn(v, boards, area) {
  const ids = area.sheet || (area.id ? [area.id] : null);
  const on = boards.map((b) => ({ b, color: colorOf(v, b) })).filter((p) => p.color && (!ids || ids.includes(p.b.id)));
  const wide = [], trim = [];
  for (const { b, color } of on) {
    const page = cut(b, area), all = ids && cut(grown(b, ROOM), area);
    if (all && !(page && same(all, page))) wide.push({ ...all, color });
    if (page) trim.push({ ...page, color });
  }
  return [...wide, ...trim];
}

// Each board's whole box with its bleed, but never past halfway to the board
// beside it: for formats that take objects, where every board is in one drawing.
export function boxesOf(v, boards, bleed = 0) {
  const gap = (a, b) => Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), a.y - (b.y + b.height), b.y - (a.y + a.height));
  return boards.map((b) => ({ b, color: colorOf(v, b) })).filter((p) => p.color).map(({ b, color }) => {
    const room = boards.reduce((m, o) => (o === b ? m : Math.min(m, Math.max(0, gap(b, o) / 2))), Math.max(0, bleed));
    return { ...grown(b, room), color, id: b.id };
  });
}
