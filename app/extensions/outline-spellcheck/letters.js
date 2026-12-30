// Finding lettering among a document's shapes, for reading type that has been
// turned into outlines. No DOM, so test/outline-spellcheck.mjs runs it in Node.
//
// piecesOf() cuts each path into its separate shapes (a counter stays with the
// letter around it, whether the path is one letter or a whole paragraph).
// linesOf() chains shapes of like size that stand on one line, or share a
// height, close together; adds the small ones that belong to them (dots,
// accents, commas); and keeps a chain only if it stands on a line as lettering
// does, which drawings hardly ever do. A line's letters are cut into words by
// the gaps between them, and where the reader saw a space.
//
// assign() gives each letter what the reader said, when the reader's word has
// as many characters as there are shapes under it. Outlined type repeats: every
// "a" of a font is the same shape. So vote() compares the letters' shapes and
// lets the many put right a letter misread once, or read one that was missed.

import { subpaths, bounds } from '../../js/geometry.js';

const MIN = 1, MAX = 600;     // a letter's height, in points
const POINTS = 400;           // more than this many in one shape is a drawing

const within = (a, b) => a.x >= b.x - 0.01 && a.y >= b.y - 0.01 && a.x + a.w <= b.x + b.w + 0.01 && a.y + a.h <= b.y + b.h + 0.01;
const cx = (b) => b.x + b.w / 2;
const bottom = (b) => b.y + b.h;
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1] : 0; };

export function union(list) {
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) - x, h: Math.max(...list.map(bottom)) - y };
}

// Whether point p is inside the outline through nodes (its corners are enough
// to tell a counter from a neighbour).
function holds(nodes, p) {
  let inside = false;
  for (let i = 0, j = nodes.length - 1; i < nodes.length; j = i++) {
    const a = nodes[i], b = nodes[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// The separate shapes of a path: [{ id, group, rule, subs, x, y, w, h }].
export function piecesOf(obj) {
  const subs = subpaths(obj).filter((s) => s.nodes.length > 1).map((s) => ({ nodes: s.nodes, closed: s.closed, b: bounds({ nodes: s.nodes, closed: s.closed }) }));
  const group = obj.groups?.at(-1) || null, out = [];
  // Biggest first, so what a shape is inside has been seen already.
  for (const s of subs.sort((a, b) => b.b.w * b.b.h - a.b.w * a.b.h)) {
    const home = out.find((p) => within(s.b, p) && holds(p.subs[0].nodes, s.nodes[0]));
    if (home) home.subs.push(s);
    else out.push({ id: obj.id, group, rule: obj.rule, subs: [s], ...s.b });
  }
  return out;
}

const letterSized = (p) => p.h >= MIN && p.h <= MAX && p.w <= p.h * 4 && p.subs.reduce((n, s) => n + s.nodes.length, 0) <= POINTS;

// Whether two shapes could be letters side by side.
function beside(a, b) {
  const big = Math.max(a.h, b.h), small = Math.min(a.h, b.h);
  if (big > small * 2.6) return false;
  const gap = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
  if (gap > big * 1.2 || gap < -0.5 * Math.min(a.w, b.w)) return false;
  const near = big * 0.14;
  if (Math.abs(bottom(a) - bottom(b)) <= near || Math.abs(a.y - b.y) <= near) return true;
  const over = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  // An italic f beside a u shares neither: one lies all along the other.
  return (!!a.group && a.group === b.group && over >= small * 0.55) || (gap <= big * 0.3 && over >= small * 0.9);
}

// The lines of lettering among pieces, top to bottom: [{ letters, h, ...box }].
// letters: [{ pieces, ...box }] left to right.
export function linesOf(pieces) {
  const all = pieces.filter((p) => p.h <= MAX && p.w <= MAX * 4).sort((a, b) => a.y - b.y);
  // The same letter drawn twice (a fill and a stroke, a double) counts once.
  const kept = [];
  for (let i = 0; i < all.length; i++) {
    const p = all[i], t = Math.max(p.h, p.w) * 0.08 + 0.4;
    let twice = false;
    for (let k = kept.length - 1; k >= 0 && !twice; k--) {
      const q = kept[k];
      if (p.y - q.y > t) break;
      twice = Math.abs(p.x - q.x) <= t && Math.abs(p.w - q.w) <= t && Math.abs(p.h - q.h) <= t;
    }
    if (!twice) kept.push(p);
  }
  const main = kept.filter(letterSized);
  const up = main.map((_, i) => i);
  const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let i = 0; i < main.length; i++) {
    for (let k = i + 1; k < main.length && main[k].y <= bottom(main[i]); k++) if (beside(main[i], main[k])) up[root(k)] = root(i);
  }
  const chains = new Map();
  main.forEach((p, i) => { const r = root(i); chains.has(r) ? chains.get(r).push(p) : chains.set(r, [p]); });
  const rows = [...chains.values()].filter((c) => c.length > 1 && standing(c)).map((c) => ({ parts: c, h: median(c.map((p) => p.h)), box: union(c) }));
  // Dots, accents, commas and hyphens: what small shapes lie in or just over a row.
  const used = new Set(rows.flatMap((r) => r.parts));
  rows.sort((a, b) => a.box.y - b.box.y);
  for (const p of kept) {
    if (used.has(p) || p.w > p.h * 8) continue;
    const row = rows.find((r) => p.h <= r.h * 0.75 && p.w <= r.h * 1.2 && p.y >= r.box.y - r.h * 0.45 && bottom(p) <= bottom(r.box) + r.h * 0.4
      && p.x >= r.box.x - r.h * 0.8 && p.x + p.w <= r.box.x + r.box.w + r.h * 0.8);
    if (row) { row.parts.push(p); used.add(p); }
  }
  return rows.map((r) => lineFrom(r.parts, r.h));
}

// Whether a chain's shapes stand on a line (or hang from one) as letters do.
function standing(c) {
  const h = median(c.map((p) => p.h)), base = median(c.map(bottom)), top = median(c.map((p) => p.y));
  const on = (v, at) => c.filter((p) => Math.abs(v(p) - at) <= h * 0.16).length;
  return Math.max(on(bottom, base), on((p) => p.y, top)) >= c.length * 0.5;
}

function lineFrom(parts, h) {
  const letters = [];
  for (const p of [...parts].sort((a, b) => a.x - b.x || b.h - a.h)) {
    // Over or under one another: a dot and its stem, an accent and its letter.
    const l = letters.slice(-2).reverse().find((q) => {
      const over = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
      return over >= Math.min(p.w, q.w) * 0.6 && (p.y >= bottom(q) - h * 0.1 || q.y >= bottom(p) - h * 0.1);
    });
    if (l) { l.pieces.push(p); Object.assign(l, union(l.pieces)); } else letters.push({ pieces: [p], x: p.x, y: p.y, w: p.w, h: p.h });
  }
  letters.sort((a, b) => a.x - b.x);
  return { letters, h, ...union(letters) };
}

// The gap between two letters next to each other, as their stems have it: a j's
// tail and an f's hook lean over it.
const gapOf = (l, m, h) => m.x - (l.x + l.w) + (/^j$/i.test(m.read || '') ? h * 0.25 : 0) + (l.read === 'f' ? h * 0.1 : 0);

// Where some letters of a line may be two words after all: the widest gap among
// them that is wider than usual there, as the number of letters before it, or 0.
export function seam({ letters: all, h }, letters) {
  const usual = Math.max(0, median(all.slice(1).map((l, i) => gapOf(all[i], l, h))));
  let at = 0, most = usual + h * 0.1;
  letters.slice(1).forEach((l, i) => { const g = gapOf(letters[i], l, h); if (g > most) { most = g; at = i + 1; } });
  return at;
}

// Where a line's words are: [[from, to)] into its letters. A wide gap is a
// space, and so is any other the reader took for one (letter.first: a j or an f
// may lean right over a space), unless the letters are set apart, when it must
// be wider than the rest.
export function wordsOf({ letters, h }) {
  const gaps = letters.slice(1).map((l, i) => gapOf(letters[i], l, h));
  const usual = Math.max(0, median(gaps)), words = [];
  let from = 0;
  gaps.forEach((g, i) => { if (g > usual + h * 0.2 || (letters[i + 1].first && (usual < h * 0.3 || g > usual + h * 0.08))) { words.push([from, i + 1]); from = i + 1; } });
  words.push([from, letters.length]);
  return words;
}

// ---------- what the reader said ----------

// Puts the reader's words ([{ text, x, w }], in the line's own space) on the
// line's letters: letter.read, one character each, where the numbers agree.
// Where they don't, the letters share the text: letter.shared = { text, n }.
export function assign(line, said) {
  for (const w of said) {
    const under = line.letters.filter((l) => cx(l) >= w.x - line.h * 0.05 && cx(l) <= w.x + w.w + line.h * 0.05);
    const chars = [...w.text];
    if (!under.length) continue;
    under.forEach((l, i) => { l.first = i === 0; });
    if (chars.length === under.length) under.forEach((l, i) => { l.read = chars[i]; delete l.shared; });
    else { const shared = { text: w.text, n: under.length }; under.forEach((l) => { delete l.read; l.shared = shared; }); }
  }
}

// A letter's shape at a standard size: how many points, and where.
function shapeOf(l) {
  const pts = [], s = 1 / Math.max(l.w, l.h, 1e-6);
  const subs = l.pieces.flatMap((p) => p.subs).sort((a, b) => a.b.y - b.b.y || a.b.x - b.b.x);
  for (const sub of subs) for (const n of sub.nodes) pts.push((n.x - l.x) * s, (n.y - l.y) * s);
  return { key: `${subs.map((x) => x.nodes.length).join()}:${Math.round((l.w / l.h) * 4)}`, pts };
}
const alike = (a, b) => { for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 0.03) return false; return true; };

// Letters of one shape are one letter: gives every letter of a shape what most
// of them were read as. A letter only put right in its case keeps its own.
export function vote(lines) {
  const kinds = new Map();
  for (const line of lines) {
    for (const l of line.letters) {
      const { key, pts } = shapeOf(l);
      const list = kinds.get(key) || kinds.set(key, []).get(key);
      let kind = list.find((k) => alike(k.pts, pts));
      if (!kind) list.push(kind = { pts, all: [], votes: new Map() });
      kind.all.push(l);
      if (l.read) kind.votes.set(l.read, (kind.votes.get(l.read) || 0) + 1);
    }
  }
  for (const list of kinds.values()) {
    for (const k of list) {
      const total = [...k.votes.values()].reduce((a, b) => a + b, 0);
      const [best, n] = [...k.votes].sort((a, b) => b[1] - a[1])[0] || [];
      if (!best || n < 3 || n < total * 0.7) continue;
      for (const l of k.all) {
        if (l.read && l.read.toLowerCase() === best.toLowerCase()) l.sure = true;
        else { l.read = best; l.sure = true; delete l.shared; }
      }
    }
  }
}

// The line's words as read: [{ letters, text, clear, ...box }]. clear: every
// letter was read by itself; text is null when some of it wasn't read at all.
export function readWords(line) {
  return wordsOf(line).map(([from, to]) => {
    const letters = line.letters.slice(from, to);
    let text = '', clear = true;
    for (let i = 0; i < letters.length;) {
      const l = letters[i];
      if (l.read) { text += l.read; i++; continue; }
      clear = false;
      if (!l.shared) { text = null; break; }
      text += l.shared.text;
      while (i < letters.length && letters[i].shared === l.shared) i++;
    }
    return { letters, text, clear, ...union(letters) };
  });
}

// What else a word could be: characters that look the same in many fonts.
// If one of these is a word, what is on the page looks right.
const SAME = { I: 'l', l: 'I', 1: 'l', '|': 'l', 0: 'o', O: 'o' };
export function lookalikes(word) {
  const out = new Set();
  const chars = [...word], spots = chars.map((c, i) => (SAME[c] ? i : -1)).filter((i) => i >= 0).slice(0, 4);
  for (let bits = 1; bits < 1 << spots.length; bits++) out.add(chars.map((c, i) => { const s = spots.indexOf(i); return s >= 0 && bits & (1 << s) ? SAME[c] : c; }).join(''));
  out.delete(word);
  return [...out];
}
