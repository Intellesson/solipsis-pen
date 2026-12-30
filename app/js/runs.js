// Styled ranges inside live type. obj.text and the object's own fill
// and stroke describe most of the text; text.runs, when it is there, lists
// what differs, run by run: { n, c, ...overrides }. n counts characters (the
// runs cover the whole wording), c the contours those characters came out as.

// rot, hs, vs and kx are the Touch Type tool's: a letter's turn in degrees, its
// stretch each way and how far it is pushed along the line.
const FONT_KEYS = ['family', 'style', 'size', 'tracking', 'shift', 'rot', 'hs', 'vs', 'kx'];
export const PAINT_KEYS = ['fill', 'stroke', 'strokeWidth'];
// cs names the character style the letters use (type-styles); '' is none.
// ot lists the OpenType features they ask for (ot-features.js; the opentype
// extension), '' none.
const STYLE_KEYS = ['cs', 'ot'];
const KEYS = [...FONT_KEYS, ...PAINT_KEYS, ...STYLE_KEYS];

const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
export const runStyle = (patch) => pick(patch, KEYS);
const baseOf = (obj) => ({ shift: 0, rot: 0, hs: 1, vs: 1, kx: 0, ...pick(obj.text, [...FONT_KEYS, ...STYLE_KEYS]), ...pick(obj, PAINT_KEYS) });

export const runsOf = (text) => text.runs || [{ n: text.content.length }];

// One entry per character: what sets it apart from the rest of the object.
const spread = (text) => runsOf(text).flatMap(({ n, c, ...own }) => new Array(n).fill(own));

// The shortest runs for a list of overrides per character, or undefined.
export function gather(list, base = {}) {
  const runs = [];
  let last = null, key = '';
  for (const own of list) {
    if (own !== last) {
      const kept = Object.fromEntries(KEYS.filter((k) => own[k] !== undefined && own[k] !== base[k]).map((k) => [k, own[k]]));
      const next = JSON.stringify(kept);
      if (next !== key || !runs.length) runs.push({ n: 0, ...kept });
      key = next;
      last = own;
    }
    runs[runs.length - 1].n++;
  }
  return runs.length > 1 || key.length > 2 ? runs : undefined;
}

function withRuns(text, runs) {
  const out = { ...text, runs };
  if (!runs) delete out.runs;
  return out;
}

// Everything about the character at index i.
export function styleAt(obj, i) {
  let at = 0;
  for (const { n, c, ...own } of runsOf(obj.text)) {
    at += n;
    if (i < at) return { ...baseOf(obj), ...own };
  }
  return baseOf(obj);
}

// Changes characters from..to. The outlines have to be remade afterwards.
// `own` keeps the change on those letters even when they are the whole text.
export function styleRange(obj, from, to, patch, own = false) {
  if (!own && from <= 0 && to >= obj.text.content.length) { styleAll(obj, patch); return; }
  const list = spread(obj.text), fresh = new Map();
  for (let i = from; i < to; i++) {
    if (!fresh.has(list[i])) fresh.set(list[i], { ...list[i], ...runStyle(patch) });
    list[i] = fresh.get(list[i]);
  }
  obj.text = withRuns(obj.text, gather(list, baseOf(obj)));
}

// Changes all of obj, and with it whatever its runs had of their own.
export function styleAll(obj, patch) {
  Object.assign(obj, pick(patch, PAINT_KEYS));
  const text = { ...obj.text, ...pick(patch, [...FONT_KEYS.slice(0, 4), ...STYLE_KEYS]) };
  const gone = Object.keys(patch);
  if (text.runs) text.runs = text.runs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !gone.includes(k))));
  obj.text = text;
}

// Every character's whole style, one entry per character (shared within a
// run), for moving letters between objects (threaded text).
export function charStyles(obj) {
  const base = baseOf(obj);
  return runsOf(obj.text).flatMap(({ n, c, ...own }) => new Array(n).fill({ ...base, ...own }));
}

// Gives obj the wording content with list (as charStyles gives) for its
// letters. The outlines have to be remade afterwards.
export function setChars(obj, content, list) {
  obj.text = withRuns({ ...obj.text, content }, gather(list, baseOf(obj)));
}

// Replaces the wording after typing, with the caret now at `caret`. What was
// typed looks like the first character it replaced, or the one before it;
// `own` adds settings chosen since.
export function respell(obj, content, caret, own = null) {
  const old = obj.text.content, list = spread(obj.text);
  let tail = content.length - caret;
  if (tail > old.length || old.slice(old.length - tail) !== content.slice(caret)) {
    tail = 0;
    while (tail < Math.min(old.length, content.length) && old[old.length - 1 - tail] === content[content.length - 1 - tail]) tail++;
  }
  const most = Math.min(old.length, content.length) - tail;
  let head = 0;
  while (head < most && old[head] === content[head]) head++;
  const like = list[head + tail < old.length ? head : Math.max(0, head - 1)] || {};
  const typed = own ? { ...like, ...runStyle(own) } : like;
  list.splice(head, old.length - tail - head, ...new Array(content.length - tail - head).fill(typed));
  obj.text = withRuns({ ...obj.text, content }, gather(list, baseOf(obj)));
}

// Text whose characters differ in paint, as [{ from, c, paint }]: which
// contours each paint covers. Null when one paint does for all of it.
export function paintRuns(obj) {
  const runs = obj.text?.runs;
  if (!runs?.some((r) => PAINT_KEYS.some((k) => k in r))) return null;
  let from = 0;
  return runs.map((r) => {
    const out = { from, c: r.c || 0, paint: pick(r, PAINT_KEYS) };
    from += out.c;
    return out;
  });
}
