// What the Speed Diagnostic makes of its measurements. No DOM
// (test/speed.mjs). Times are milliseconds.

const at = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
export const middle = (list, p = 0.5) => at([...list].sort((a, b) => a - b), p);

// Whether the mouse is slow: frames, the time from one to the next while it
// moved, and waits, how long each move waited for the page. A drawing program
// is smooth at 17 (60 a second); half that speed counts as slow.
export const SLOW = 32, WAIT = 120, FEW = 12, LONG = 1200;
export const isSlow = (frames, waits) => (frames.length >= FEW || (frames.length > 2 && frames.reduce((n, x) => n + x, 0) >= LONG))
  && (middle(frames) >= SLOW || (waits.length > 2 && middle(waits) >= WAIT));

// Where one sampled moment of the page's work was: stack is
// [{ name, url }], the innermost first. The innermost file of an extension
// answers for it; else the innermost of the app's own that says something.
const VAGUE = /\/(geometry|doc|editor|app|view|registry|runs|ink|brand|fields|common|pathedit)\.js$/;
export function placeOf(stack) {
  const path = (f) => { try { return new URL(f.url).pathname; } catch { return ''; } };
  let vague = null;
  for (const f of stack) {
    const p = path(f), ext = /^\/ext\/([a-z][a-z0-9-]*)\//.exec(p);
    if (ext) return { kind: 'extension', id: ext[1], where: `${p.split('/').pop()} ${f.name}`.trim() };
    if (!/\.m?js$/.test(p)) continue;
    const file = p.split('/').pop(), where = `${file} ${f.name}`.trim();
    if (VAGUE.test(p)) { vague ||= { kind: 'app', id: file, where }; continue; }
    if (/^\/js\/tools\//.test(p)) return { kind: 'tool', id: file, where };
    return { kind: 'app', id: file, where };
  }
  return vague;
}

// The share of sampled moments that were in the page's code.
export const inCode = (trace) => (trace?.samples?.length ? trace.samples.filter((s) => s.stackId != null).length / trace.samples.length : 0);

// Sampled moments counted by place: [{ kind, id, where, share }], the share of
// all moments (idle ones too), the largest first.
export function byPlace(trace) {
  const all = trace?.samples?.length || 0, found = new Map();
  if (!all) return [];
  const { frames, stacks, resources } = trace;
  for (const s of trace.samples) {
    const stack = [];
    for (let i = s.stackId; i != null; i = stacks[i].parentId) { const f = frames[stacks[i].frameId]; stack.push({ name: f.name || '', url: resources[f.resourceId] || '' }); }
    const p = stack.length && placeOf(stack);
    if (!p) continue;
    const key = `${p.kind}:${p.id}`, was = found.get(key) || { kind: p.kind, id: p.id, n: 0, spots: new Map() };
    was.n++;
    was.spots.set(p.where, (was.spots.get(p.where) || 0) + 1);
    found.set(key, was);
  }
  return [...found.values()].map(({ kind, id, n, spots }) => ({ kind, id, share: n / all, where: [...spots].sort((a, b) => b[1] - a[1])[0][0] })).sort((a, b) => b.share - a.share);
}

// m: {
//   total, code, draw   ms of the frames, of the page's own code in them and of
//                       styling and drawing after it
//   places              byPlace()
//   objects, selected, points, effects, pictures   counts in the document in front
//   heap, limit, free   bytes: this page's memory, its limit, the computer's free
//   others              share of the whole processor other programs use
//   busy                [{ id, name }] work going on in the background
// }
// Gives [{ id, share, ...what it is about }], the likeliest first. share is of
// the time, or null for what only makes the rest worse.
export function causes(m) {
  const out = [], total = Math.max(1, m.total), code = Math.min(1, m.code / total), draw = Math.min(1, m.draw / total);
  const rest = Math.max(0, 1 - code - draw), GB = 1024 ** 3;
  // What is neither: the page has done its part and the picture still isn't on
  // the screen. Other programs are holding it up if they have most of the
  // processor; else it is the drawing itself, which goes on outside the page.
  const crowded = m.others >= 0.5 && rest >= 0.3, drawn = draw + (crowded ? 0 : rest);
  const many = m.selected >= 300;
  const known = m.places.reduce((n, p) => n + p.share, 0);
  if (code >= 0.15) {
    for (const p of m.places.slice(0, 4)) {
      const share = known ? (code * p.share) / known : 0;
      if (share < 0.1) continue;
      out.push({ id: p.kind, of: p.id, where: p.where, share });
    }
    if (!known) out.push({ id: 'code', share: code });
  }
  // Drawing the outlines of a big selection is the page's code and drawing both.
  if (many) {
    const own = out.filter((c) => c.id === 'app' && /^(render|overlay-ink|markup)\.js$/.test(c.of));
    const share = own.reduce((n, c) => n + c.share, 0) + (drawn >= 0.2 ? drawn : 0);
    for (const c of own) out.splice(out.indexOf(c), 1);
    if (share >= 0.1) out.push({ id: 'selection', count: m.selected, share });
  } else if (drawn >= 0.2) out.push({ id: 'drawing', count: m.objects, effects: m.effects, pictures: m.pictures, share: drawn });
  if (crowded) out.push({ id: 'others', used: m.others, share: rest });
  for (const b of m.busy || []) out.push({ id: 'busy', of: b.id, name: b.name, share: null });
  if (m.limit && m.heap / m.limit > 0.6) out.push({ id: 'heap', used: m.heap, limit: m.limit, share: null });
  if (m.free && m.free < 0.8 * GB) out.push({ id: 'memory', free: m.free, share: null });
  // Memory running out slows everything: named first when it is that low. The
  // engine's clearing out then falls on whatever code is running, most of all
  // what hears each move first, so that isn't blamed for it.
  const weight = (c) => (c.id === 'heap') || (c.id === 'memory' && c.free < 0.3 * GB) ? 2 : c.share ?? 0.12;
  return out.sort((a, b) => weight(b) - weight(a));
}
