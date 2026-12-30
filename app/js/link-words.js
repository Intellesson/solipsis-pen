// The places named in an agent's writing: "page 95", "pages 4-6 and 9",
// "p. 12", "page 3:4" (a chain's third document, its page 4), and objects by
// short name (o12, g3, b1). Pure: page-links.js makes them links.

const NUMBER = '\\d{1,4}(?::\\d{1,4})?';
const PAGES = new RegExp(`\\b(?:pages?|pp?\\.?)\\s*(${NUMBER}(?:\\s*(?:,\\s*(?:and\\s+)?|and\\s+|or\\s+|to\\s+|&\\s*|[-–—]\\s*)(?:(?:pages?|pp?\\.)\\s*)?${NUMBER}(?![\\w%]|\\.\\d))*)(?![\\w%]|\\.\\d)`, 'gi');
const PART = new RegExp(`(?:(?:pages?|pp?\\.)\\s*)?(${NUMBER})`, 'gi');
const NAMES = /\b[obg]\d{1,6}\b/g;

// [{ from, to, go }] in order, go being 'page:95' or 'o12'. named(name) says
// whether a short name is one that is known.
export function placesIn(text, named = () => true) {
  const out = [];
  for (const m of text.matchAll(PAGES)) {
    const at = m.index + m[0].length - m[1].length, parts = [...m[1].matchAll(PART)];
    parts.forEach((p, i) => out.push({ from: i ? at + p.index : m.index, to: at + p.index + p[0].length, go: `page:${p[1]}` }));
  }
  for (const m of text.matchAll(NAMES)) if (named(m[0])) out.push({ from: m.index, to: m.index + m[0].length, go: m[0] });
  return out.sort((a, b) => a.from - b.from).filter((p, i, list) => !i || p.from >= list[i - 1].to);
}

// What a link an agent writes itself, [words](page:95) or [words](o12), may
// lead to; null for anything else.
export const placeOf = (target) => (/^page:\d{1,4}(:\d{1,4})?$/.test(target) || /^[obg]\d{1,6}$/.test(target) ? target : null);
