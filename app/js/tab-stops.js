// Tab stops in type (text.tabs), as Illustrator's Tabs panel makes them:
// [{ x, kind, leader, on }] sorted by x, where x is measured from the left of
// the type (point type's origin, an area's left edge), kind is 'left',
// 'center', 'right' or 'decimal', leader is what fills the gap (repeated) and
// on the character a decimal stop lines up on. Past the last stop the default
// stops are every half inch, as in Illustrator. No DOM: doc.js cleans with it,
// type.js lays out with it, and test/tabs.mjs runs it in Node.

export const TAB_KINDS = ['left', 'center', 'right', 'decimal'];
export const DEFAULT_STEP = 36;

export function cleanTabs(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const t of raw.slice(0, 100)) {
    const x = Number(t?.x);
    if (!Number.isFinite(x) || x < 0 || x > 20000) continue;
    const stop = { x: Math.round(x * 1000) / 1000, kind: TAB_KINDS.includes(t.kind) ? t.kind : 'left' };
    const leader = typeof t.leader === 'string' ? t.leader.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 8) : '';
    if (leader) stop.leader = leader;
    if (stop.kind === 'decimal') stop.on = typeof t.on === 'string' && t.on && !/[\u0000-\u001f]/.test(t.on[0]) ? [...t.on][0] : '.';
    if (!out.some((s) => Math.abs(s.x - stop.x) < 0.001)) out.push(stop);
  }
  out.sort((a, b) => a.x - b.x);
  return out.length ? out : null;
}

// The stop a tab at x jumps to: the first set stop past x, else the next
// default stop past both x and the last set stop.
export function stopAfter(tabs, x) {
  const next = (tabs || []).find((s) => s.x > x + 0.001);
  if (next) return next;
  const from = Math.max(x, tabs?.length ? tabs[tabs.length - 1].x : 0);
  return { x: (Math.floor(from / DEFAULT_STEP + 0.001) + 1) * DEFAULT_STEP, kind: 'left' };
}

// How wide a tab at x is. seg(stop) gives the text after it up to the next
// tab or the line's end: { width, before } (before: the width ahead of the
// stop's `on` character, or null when there is none). The tab is never less
// than nothing: text already past the stop just carries on.
export function tabWidth(tabs, x, seg) {
  const stop = stopAfter(tabs, x);
  const s = stop.kind === 'left' ? null : seg(stop);
  const at = stop.kind === 'center' ? stop.x - s.width / 2
    : stop.kind === 'right' ? stop.x - s.width
      : stop.kind === 'decimal' ? stop.x - (s.before ?? s.width)
        : stop.x;
  return { width: Math.max(0, at - x), stop };
}
