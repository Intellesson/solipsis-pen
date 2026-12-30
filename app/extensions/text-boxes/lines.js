// Which separate lines of type were one paragraph. Files that passed through
// a PDF have every line as a piece of point type of its own. A line here is
// { content, size, left, right (its ink's ends), y (its baseline) }, in one
// space, y downwards. No DOM: test/text-boxes.mjs.

const wordsIn = (s) => s.trim().split(/\s+/).filter(Boolean).length;

// Whether b reads on from a, rather than being the next thing in a list.
export const readsOn = (a, b) => wordsIn(a) >= 2 && (/\s$/.test(a) || /[,\-\u2010\u2013\u2014]$/.test(a) || /^\p{Ll}/u.test(b.trim()));

const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0;
const alike = (a, b) => Math.abs(a.size - b.size) <= 0.02 * Math.max(a.size, b.size);

// The lines of the paragraph `one` is in, top to bottom, out of all: evenly
// spaced lines under each other in one size, each reading on from the last.
export function paragraphOf(one, all) {
  const out = [one];
  let gap = null;
  const grow = (dir) => {
    for (;;) {
      const end = dir > 0 ? out[out.length - 1] : out[0];
      const near = all.filter((l) => !out.includes(l) && alike(l, end) && overlap(l, end) && (l.y - end.y) * dir > 0.5 * end.size && (l.y - end.y) * dir < 2.2 * end.size)
        .sort((a, b) => (a.y - b.y) * dir);
      const next = near[0];
      // Two pieces on one row: not a line of its own.
      if (!next || (near[1] && Math.abs(near[1].y - next.y) < 0.3 * end.size)) return;
      const g = Math.abs(next.y - end.y);
      if (gap !== null && Math.abs(g - gap) > 0.04 * gap) return;
      if (!(dir > 0 ? readsOn(end.content, next.content) : readsOn(next.content, end.content))) return;
      gap ??= g;
      if (dir > 0) out.push(next); else out.unshift(next);
    }
  };
  grow(1);
  grow(-1);
  return out;
}

// How lines are aligned: { align, at (the edge or middle they share), kept (the
// lines that share it) }. A line typed into since has run out of place, so the
// most lines win, then the closest.
export function alignmentOf(lines) {
  const by = { left: (l) => l.left, center: (l) => (l.left + l.right) / 2, right: (l) => l.right };
  const reach = 0.6 * lines[0].size;
  let best = null;
  for (const [align, of] of Object.entries(by)) {
    for (const mid of lines) {
      const kept = lines.filter((l) => Math.abs(of(l) - of(mid)) <= reach), v = kept.map(of);
      const off = Math.max(...v) - Math.min(...v);
      // Left unless another is clearly better.
      if (best && (kept.length < best.kept.length || (kept.length === best.kept.length && off >= best.off - 0.02 * lines[0].size))) continue;
      best = { align, off, kept, at: align === 'left' ? v[0] : (Math.max(...v) + Math.min(...v)) / 2 };
    }
  }
  return best;
}

// The baseline distance shared by lines, or 0 when it is automatic leading.
export function leadingOf(lines, auto = 1.2) {
  const gap = (lines[lines.length - 1].y - lines[0].y) / (lines.length - 1), size = lines[0].size;
  return Math.abs(gap - size * auto) < 0.015 * size ? 0 : gap;
}
