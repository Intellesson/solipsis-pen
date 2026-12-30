// The fonts installed on this computer, read through Chromium's Local
// Font Access API and parsed by opentype.js (app/vendor).

import { parse } from '../vendor/opentype.min.mjs';

let families = null;        // Map of family -> [{ style, data }]
const loaded = new Map();   // 'family|style' -> parsed font, or null if unusable

const STYLE_ORDER = ['Regular', 'Normal', 'Roman', 'Book', 'Medium'];

async function load() {
  if (families) return families;
  const map = new Map();
  for (const f of await queryLocalFonts()) {
    if (!map.has(f.family)) map.set(f.family, []);
    const list = map.get(f.family);
    if (!list.some((s) => s.style === f.style)) list.push({ style: f.style, data: f });
  }
  families = map;
  return map;
}

export const fontFamilies = async () => [...(await load()).keys()].sort((a, b) => a.localeCompare(b));
// The first of these families that is installed, or the last.
export async function firstFont(names) {
  const have = new Set((await load()).keys());
  return names.find((n) => have.has(n)) || names.at(-1);
}
export const fontStyles = async (family) => ((await load()).get(family) || []).map((s) => s.style);

// The plain style of a family, to fall back on when a style isn't there.
const plain = (list) => STYLE_ORDER.map((n) => list.find((s) => s.style === n)).find(Boolean) || list[0];

// A .ttc file holds several fonts. Picks the one with the right PostScript
// name and rebuilds it as a file of its own, which is what the parser reads.
function fromCollection(buffer, psName) {
  const v = new DataView(buffer);
  const count = v.getUint32(8);
  let pick = v.getUint32(12);
  for (let i = 0; i < count; i++) {
    const at = v.getUint32(12 + i * 4);
    if (postScriptName(v, at) === psName) { pick = at; break; }
  }
  const tables = v.getUint16(pick + 4);
  const headerSize = 12 + tables * 16;
  const entries = [];
  let size = headerSize;
  for (let i = 0; i < tables; i++) {
    const at = pick + 12 + i * 16;
    const length = v.getUint32(at + 12);
    entries.push({ at, offset: v.getUint32(at + 8), length, to: size });
    size += (length + 3) & ~3;
  }
  const out = new Uint8Array(size), w = new DataView(out.buffer), src = new Uint8Array(buffer);
  out.set(src.subarray(pick, pick + headerSize));
  entries.forEach((e, i) => {
    w.setUint32(12 + i * 16 + 8, e.to);
    out.set(src.subarray(e.offset, e.offset + e.length), e.to);
  });
  return out.buffer;
}

function postScriptName(v, font) {
  const tables = v.getUint16(font + 4);
  for (let i = 0; i < tables; i++) {
    const at = font + 12 + i * 16;
    if (v.getUint32(at) !== 0x6e616d65) continue;   // 'name'
    const table = v.getUint32(at + 8);
    const records = v.getUint16(table + 2), strings = table + v.getUint16(table + 4);
    for (let k = 0; k < records; k++) {
      const r = table + 6 + k * 12;
      if (v.getUint16(r + 6) !== 6) continue;
      const wide = v.getUint16(r) !== 1;
      const length = v.getUint16(r + 8), start = strings + v.getUint16(r + 10);
      let name = '';
      for (let b = wide ? 1 : 0; b < length; b += wide ? 2 : 1) name += String.fromCharCode(v.getUint8(start + b));
      return name;
    }
  }
  return null;
}

// The parsed font, or null if it isn't installed or can't be read.
export async function getFont(family, style) {
  const key = `${family}|${style}`;
  if (loaded.has(key)) return loaded.get(key);
  let font = null;
  const list = (await load()).get(family);
  if (list) {
    const entry = list.find((s) => s.style === style) || plain(list);
    try {
      const buffer = await (await entry.data.blob()).arrayBuffer();
      const collection = new DataView(buffer).getUint32(0) === 0x74746366;   // 'ttcf'
      font = parse(collection ? fromCollection(buffer, entry.data.postscriptName) : buffer);
      // A variable font is one file for all its styles; set it to this one.
      const at = font.tables.fvar?.instances.findIndex((s) => s.name?.en === entry.style) ?? -1;
      if (at >= 0) font.variation.set(at);
    } catch (err) {
      console.warn(`Could not read ${family} ${style}:`, err);
    }
  }
  loaded.set(key, font);
  return font;
}

// For characters a font doesn't have, in order of preference.
const FALLBACKS = ['Arial', 'Segoe UI', 'Microsoft YaHei', 'Yu Gothic', 'Malgun Gothic', 'Segoe UI Symbol', 'Segoe UI Emoji'];

// The fonts needed to set `text`: its own first, then fallbacks for whatever
// that one lacks. missing is true when the text's own font isn't available.
export async function fontsFor(text) {
  const own = await getFont(text.family, text.style);
  const fonts = own ? [own] : [];
  const lacks = () => [...text.content].some((c) => c > ' ' && !fonts.some((f) => f.charToGlyphIndex(c) > 0));
  for (const name of FALLBACKS) {
    if (fonts.length && !lacks()) break;
    const f = await getFont(name, 'Regular');
    if (f) fonts.push(f);
  }
  return { fonts, missing: !own };
}

// ---------- matching names from other files ----------

// The PostScript name of an installed family and style, or null.
export async function postScriptNameOf(family, style) {
  const list = (await load()).get(family);
  const entry = list && (list.find((s) => s.style === style) || plain(list));
  return entry?.data.postscriptName || null;
}

// { family, style } of the installed font with this PostScript name, or null.
export async function fontByPostScript(name) {
  for (const [family, list] of await load()) {
    const s = list.find((x) => x.data.postscriptName === name);
    if (s) return { family, style: s.style };
  }
  // Variable fonts go by slightly different names in different programs.
  const squash = (s) => s.toLowerCase().replace(/[^a-z]/g, ''), want = squash(name.replace(/(Roman|Italic)(?=-|$)/, '').replace(/-?Regular$/, ''));
  const italic = /Ital|Obli/i.test(name);
  for (const [family, list] of await load()) {
    if (!want.startsWith(squash(family))) continue;
    const style = want.slice(squash(family).length) || 'regular';
    const s = list.find((x) => squash(x.style.replace(/ ?(Italic|Oblique)/, '')) === style.replace(/italic|oblique/, '') && /Ital|Obli/i.test(x.style) === italic);
    if (s) return { family, style: s.style };
  }
  return null;
}

// The installed font closest to a CSS font-family list, weight and style.
// Illustrator writes PostScript names into font-family, so those count too.
export async function matchFont(cssFamily, weight = '400', slant = 'normal') {
  const names = cssFamily.split(',').map((n) => n.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const all = await load();
  for (const name of names) {
    const exact = await fontByPostScript(name);
    if (exact) return exact;
    const family = [...all.keys()].find((f) => f.toLowerCase() === name.toLowerCase());
    if (!family) continue;
    const list = all.get(family);
    const bold = Number(weight) >= 600, italic = slant !== 'normal';
    const fits = list.find((s) => /bold|heavy|black/i.test(s.style) === bold && /italic|oblique/i.test(s.style) === italic
      && (bold || italic || STYLE_ORDER.includes(s.style)));
    return { family, style: (fits || plain(list)).style };
  }
  return { family: names[0] || 'Arial', style: 'Regular' };
}
