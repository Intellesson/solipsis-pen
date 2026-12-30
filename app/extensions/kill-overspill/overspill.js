// Which artwork runs onto an artboard that isn't its own, and the area it may
// show in instead. No DOM (test/overspill.mjs).
//
// A piece is what is kept to its artboard as one: a loose object, or a group.
// A plain group that reaches the middle of another artboard spans pages (an
// imported file often has one group for everything), so its members are taken
// one by one instead. A piece's homes are the artboards its middle is on, else
// the one it overlaps most, and any other it fills, as a background shared by
// two pages does, or runs across from beside it, past its middle, as a banner
// over facing pages does; not when it fades out, since what reaches the other
// page is then the end of a fade. A group clipped to several pages is one scene
// over them all, so nothing in it is cut between those.

const FILLS = 0.95;
const ACROSS = 0.5;   // of a page's width, for what comes from the page beside it
const FAR = 1e6;

const meets = (b, k, m = 0) => b.x - m < k.x + k.width && b.x + b.w + m > k.x && b.y - m < k.y + k.height && b.y + b.h + m > k.y;
const holds = (k, x, y) => x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height;
const shared = (b, k) => Math.max(0, Math.min(b.x + b.w, k.x + k.width) - Math.max(b.x, k.x)) * Math.max(0, Math.min(b.y + b.h, k.y + k.height) - Math.max(b.y, k.y));

const besideOf = (a, k) => Math.min(a.y + a.height, k.y + k.height) - Math.max(a.y, k.y) > Math.min(a.height, k.height) / 2;
const runsAcross = (b, k) => shared(b, k) > 0 && Math.min(b.x + b.w, k.x + k.width) - Math.max(b.x, k.x) >= ACROSS * k.width;

export const fades = (objs) => objs.some((o) => o.mask || [o.fill, o.stroke].some((p) => p?.stops?.some((s) => s[2] < 1)));

export function homesOf(b, boards, fading = false) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let homes = boards.filter((k) => holds(k, cx, cy));
  if (!homes.length) {
    const best = boards.reduce((a, k) => { const s = shared(b, k); return s > (a?.s || 0) ? { k, s } : a; }, null);
    if (best) homes = [best.k];
  }
  if (!fading && homes.length) homes = [...homes, ...boards.filter((k) => !homes.includes(k) && (shared(b, k) >= FILLS * k.width * k.height || (besideOf(homes[0], k) && runsAcross(b, k))))];
  return homes;
}

// Rectangle r without rectangle k, as rectangles.
function without(r, k) {
  if (!shared({ x: r.x, y: r.y, w: r.width, h: r.height }, k)) return [r];
  const out = [], x1 = r.x + r.width, y1 = r.y + r.height, kx = k.x + k.width, ky = k.y + k.height;
  const top = Math.max(r.y, k.y), foot = Math.min(y1, ky);
  if (k.y > r.y) out.push({ x: r.x, y: r.y, width: r.width, height: k.y - r.y });
  if (ky < y1) out.push({ x: r.x, y: ky, width: r.width, height: y1 - ky });
  if (k.x > r.x) out.push({ x: r.x, y: top, width: k.x - r.x, height: foot - top });
  if (kx < x1) out.push({ x: kx, y: top, width: x1 - kx, height: foot - top });
  return out;
}

const rect = (r) => `M${r.x} ${r.y}h${r.width}v${r.height}h${-r.width}z`;

// Everywhere but the boards in off (even-odd), those in homes always kept
// where they overlap. null when there is nothing to leave out.
export function areaWithout(off, homes) {
  const holes = [];
  for (const k of off) {
    let parts = [{ x: k.x, y: k.y, width: k.width, height: k.height }];
    for (const other of [...homes, ...holes]) parts = parts.flatMap((r) => without(r, other));
    holes.push(...parts);
  }
  return holes.length ? `M${-FAR} ${-FAR}H${FAR}V${FAR}H${-FAR}z${holes.map(rect).join('')}` : null;
}

const cutTo = (b, c) => {
  const x = Math.max(b.x, c.x), y = Math.max(b.y, c.y), w = Math.min(b.x + b.w, c.x + c.w) - x, h = Math.min(b.y + b.h, c.y + c.h) - y;
  return w < 0 || h < 0 ? null : { x, y, w, h };
};

const asBoard = (b) => ({ x: b.x, y: b.y, width: b.w, height: b.h });
const leaves = (it) => (it.group ? it.items.flatMap(leaves) : [it]);

// Map(object or group id -> the area it may show in, or null for not at all).
// trees: the layers as groupTree nests them. sheet: the ids of the artboards an
// export is of, with area, its box with the bleed; without, the whole canvas.
// box(objs, group), whole(group): whether a group can't be taken member by
// member (a blend); reach(objs, groups): how far past its box it paints.
// open: the ids of the artboards anything may show on; free(objs): whether a
// piece may show anywhere; note({ objs, group, b, homes, off }): told of each
// piece that is cut, and of the artboards it is kept off.
export function overspill(trees, boards, { sheet = null, area = null, box, whole = () => false, reach = () => 0, open = [], free = () => false, note = null }) {
  const out = new Map();
  // within: the box of the clipping paths round it, so what they hide doesn't count.
  // scene: the artboards the clipping path round it is over, when several.
  const visit = (it, groups, within, scene) => {
    if (!it.group && (it.clip || it.mask || !it.visible)) return;
    const objs = leaves(it), own = box(objs, it.group), b = own && within ? cutTo(own, within) : own;
    if (!b) return;
    const inside = it.group ? [...groups, it.group] : groups, m = reach(objs, inside);
    // Only an export's own sheet matters to it.
    if (area && !meets(b, area, m)) return;
    const touched = boards.filter((k) => meets(b, k, m));
    if (!touched.length || (!sheet && touched.length < 2 && meets(b, touched[0]))) return;
    if (free(objs)) return;
    let homes = homesOf(b, boards, fades(objs));
    if (it.group && !whole(it.group) && boards.some((k) => !homes.slice(0, 1).includes(k) && holds(asBoard(b), k.x + k.width / 2, k.y + k.height / 2))) {
      const clip = it.items.find((o) => !o.group && o.clip && o.visible), c = clip && box([clip]);
      const kept = c && within ? cutTo(c, within) || c : c || within;
      const over = c ? homesOf(kept, boards) : [], next = over.length > 1 ? over : scene;
      for (const child of it.items) visit(child, inside, kept, next);
      return;
    }
    homes = [...homes, ...touched.filter((k) => (open.includes(k.id) || scene.includes(k)) && !homes.includes(k))];
    if (sheet && homes.length && !homes.some((k) => sheet.includes(k.id))) { out.set(it.group || it.id, null); return; }
    const off = touched.filter((k) => !homes.includes(k) && (!sheet || sheet.includes(k.id)));
    const d = off.length ? areaWithout(off, homes) : null;
    if (d) { out.set(it.group || it.id, d); note?.({ objs, group: it.group || null, b, homes, off }); }
  };
  for (const tree of trees) for (const it of tree) visit(it, [], null, []);
  return out;
}
