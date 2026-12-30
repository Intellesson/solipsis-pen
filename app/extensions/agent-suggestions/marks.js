// What a suggestion keeps, and telling whether what it is about has been edited
// since. Pure; test/agent-suggestions.mjs.
//
// A suggestion: { id, what, why, sure, board?, ids?, was?, state? }. board: the
// artboard it is about; ids: the objects; was: a fingerprint of those as they
// were; state: 'changed' or 'dismissed', as the user or an agent marked it.

export const SURE = ['sure', 'likely', 'maybe'];
const ID = /^[\w-]{1,64}$/;
export const MOST = 2000;   // objects one suggestion can be about
const str = (v, most) => (typeof v === 'string' ? v.trim().slice(0, most) : '');

export function clean(v) {
  const seen = new Set(), out = [];
  for (const s of Array.isArray(v) ? v.slice(0, 5000) : []) {
    const what = str(s?.what, 2000), id = str(s?.id, 64);
    if (!what || !ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const ids = (Array.isArray(s.ids) ? s.ids : []).filter((x) => typeof x === 'string' && ID.test(x)).slice(0, MOST), was = str(s.was, 40);
    out.push({
      id, what, why: str(s.why, 4000), sure: SURE.includes(s.sure) ? s.sure : 'likely',
      ...(typeof s.board === 'string' && ID.test(s.board) && { board: s.board }),
      ...(ids.length && { ids }), ...(ids.length && was && { was }),
      ...(['changed', 'dismissed'].includes(s.state) && { state: s.state }),
    });
  }
  return out.length ? out : undefined;
}

// To a hundredth of a point. The nudge keeps round numbers off the edge between
// two, where moving a page could tip them over.
const near = (n) => Math.round((n + 0.00137) * 100);
const SKIP = new Set(['id', 'name', 'locked', 'groups', 'page', 'pages']);
const ACROSS = new Set(['x', 'ix', 'ox']), DOWN = new Set(['y', 'iy', 'oy']);

// v with its keys in order and its places measured from (dx, dy), so moving a
// whole page isn't an edit. own: numbers in a space of the thing's own (type).
function plain(v, dx, dy, own, key = '') {
  if (typeof v === 'number') return near(!own && ACROSS.has(key) ? v - dx : !own && DOWN.has(key) ? v - dy : v);
  if (Array.isArray(v)) {
    if (key === 'm' && v.length === 6) return [...v.slice(0, 4).map((n) => Math.round(n * 1e4)), near(v[4] - dx), near(v[5] - dy)];
    return v.map((x) => plain(x, dx, dy, own));
  }
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const k of Object.keys(v).sort()) if (!SKIP.has(k) && v[k] !== undefined) out[k] = plain(v[k], dx, dy, own || k === 'text' || k === 'ext', k);
  return out;
}

function hash(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// objs: the objects, null for one that has gone. at: the corner of the board
// they are on. looks: group id -> its look. Type goes by its wording and
// settings, not the outlines made from them, which a font can change.
export function markOf(objs, at = { x: 0, y: 0 }, looks = new Map()) {
  return hash(objs.map((o) => {
    if (!o) return '-';
    const { nodes, ...rest } = o, worn = (o.groups || []).map((g) => looks.get(g)).filter(Boolean).map(({ opacity, blend, ext }) => ({ opacity, blend, ext }));
    return JSON.stringify([plain(o.text ? rest : o, at.x, at.y, false), plain(worn, 0, 0, true)]);
  }).join('\n'));
}
