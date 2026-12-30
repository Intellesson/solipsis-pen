// CMYK colours. Colours are '#rrggbb' everywhere in the document; the
// ink numbers behind them live in one document-level table, doc.inks
// ({ rrggbb: [c, m, y, k] }, values 0..1), meaning "in this document, this
// screen colour stands for these inks". A colour with no entry is RGB, and
// prints as hexToInk() of it. The table is replaced, never changed in place
// (undo snapshots share it), and serialize() keeps only the entries in use.
//
// Two different inks never share a hex: the second is moved one level in a
// channel until it is free (invisible on screen, and the PDF keeps them apart).
// Nothing here imports the rest of the app, so doc.js can use it.

const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
const channel = (v) => Math.round(clamp(v) * 255).toString(16).padStart(2, '0');
const rgb = (r, g, b) => `#${channel(r)}${channel(g)}${channel(b)}`;
const keyOf = (hex) => (typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1).toLowerCase() : null);

// Ink to screen colour: pdf.js's fit to the usual coated-paper profile.
export function inkToHex(c, m, y, k) {
  [c, m, y, k] = [c, m, y, k].map(clamp);
  return rgb(
    (255 + c * (-4.387332384609988 * c + 54.48615194189176 * m + 18.82290502165302 * y + 212.25662451639585 * k - 285.2331026137004)
      + m * (1.7149763477362134 * m - 5.6096736904047315 * y - 17.873870861415444 * k - 5.497006427196366)
      + y * (-2.5217340131683033 * y - 21.248923337353073 * k + 17.5119270841813) + k * (-21.86122147463605 * k - 189.48180835922747)) / 255,
    (255 + c * (8.841041422036149 * c + 60.118027045597366 * m + 6.871425592049007 * y + 31.159100130055922 * k - 79.2970844816548)
      + m * (-15.310361306967817 * m + 17.575251261109482 * y + 131.35250912493976 * k - 190.9453302588951)
      + y * (4.444339102852739 * y + 9.8632861493405 * k - 24.86741582555878) + k * (-20.737325471181034 * k - 187.80453709719578)) / 255,
    (255 + c * (0.8842522430003296 * c + 8.078677503112928 * m + 30.89978309703729 * y - 0.23883238689178934 * k - 14.183576799673286)
      + m * (10.49593273432072 * m + 63.02378494754052 * y + 50.606957656360734 * k - 112.23884253719248)
      + y * (0.03296041114873217 * y + 115.60384449646641 * k - 193.58209356861505) + k * (-22.33816807309886 * k - 180.12613974708367)) / 255,
  );
}

// The inks of a colour that has none of its own (the main process uses the same rule).
export function hexToInk(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return [0, 0, 0, 1];
  return roundInk([(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k]);
}

export const roundInk = (ink) => [0, 1, 2, 3].map((i) => Math.round(clamp(ink[i]) * 10000) / 10000);
const sameInk = (a, b) => !!a && !!b && a.every((v, i) => v === b[i]);

export const hasInk = (hex, doc) => !!doc?.inks?.[keyOf(hex)];
export const inkOf = (hex, doc) => doc?.inks?.[keyOf(hex)]?.slice() || hexToInk(hex);

// Every colour a document's artwork uses, as table keys. Meshes are painted as
// pictures, so they print in RGB whatever their colours say.
export function colorsIn(doc, into = new Set()) {
  const add = (p) => {
    if (typeof p === 'string') { const k = keyOf(p); if (k) into.add(k); } else if (p?.stops) for (const s of p.stops) add(s[1]);
  };
  for (const l of doc.layers) {
    for (const o of l.objects) {
      add(o.fill);
      add(o.stroke);
      for (const r of o.text?.runs || []) { add(r.fill); add(r.stroke); }
    }
  }
  // Automatic page numbers print too (doc.pageNumbers is document data, kept
  // with or without the extension that draws them).
  for (const s of doc.pageNumbers?.styles || []) {
    add(s.color);
    add(s.shape?.fill);
    add(s.shape?.line);
    for (const o of s.art?.objs || []) { add(o.fill); add(o.stroke); }
  }
  // Extensions' document data may hold colours too (a pattern's tile art,
  // effects' shadow colours): any colour written there keeps its ink.
  const walk = (v, depth) => {
    if (depth > 12 || v == null) return;
    if (typeof v === 'string') { if (/^#[0-9a-f]{6}$/i.test(v)) add(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') for (const k in v) walk(v[k], depth + 1);
  };
  walk(doc.ext, 0);
  for (const l of doc.layers) for (const o of l.objects) if (o.ext) walk(o.ext, 0);
  return into;
}

// Puts ink into table (which it changes), at hex if given, else at the ink's
// own screen colour; nudged until it is a hex with no other ink and, by
// taken(key), no other use. Returns the hex.
export function claimInk(ink, table, hex = null, taken = () => false) {
  ink = roundInk(ink);
  const start = keyOf(hex) || inkToHex(...ink).slice(1);
  const rgbOf = [0, 2, 4].map((i) => parseInt(start.slice(i, i + 2), 16));
  const free = (key) => (table[key] ? sameInk(table[key], ink) : !taken(key));
  for (let d = 0; d < 256; d++) {
    for (const ch of d ? [2, 1, 0] : [0]) {
      for (const sign of d ? [1, -1] : [0]) {
        const v = rgbOf.slice();
        v[ch] += sign * d;
        if (v[ch] < 0 || v[ch] > 255) continue;
        const key = v.map((n) => n.toString(16).padStart(2, '0')).join('');
        if (free(key)) {
          table[key] = ink;
          return `#${key}`;
        }
      }
    }
  }
  return `#${start}`;
}

// A table holding only what doc uses (and the colours in keep).
export function pruneInks(doc, keep = []) {
  const table = doc.inks;
  if (!table) return undefined;
  const used = colorsIn(doc);
  for (const c of keep) { const k = keyOf(c); if (k) used.add(k); }
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(table)) if (used.has(k)) { out[k] = v; n++; }
  return n === Object.keys(table).length ? table : out;
}

// The hex to use for ink in doc, and the table to store as doc.inks (the
// same one when nothing changed). A hex another colour of the document uses is
// not taken over.
export function registerInk(ink, doc) {
  ink = roundInk(ink);
  const want = inkToHex(...ink).slice(1);
  if (sameInk(doc.inks?.[want], ink)) return { hex: `#${want}`, inks: doc.inks };
  const table = { ...doc.inks };
  let used = null;
  const hex = claimInk(ink, table, null, (key) => (used ||= colorsIn(doc)).has(key));
  const inks = Object.keys(table).length > 400 ? pruneInks({ ...doc, inks: table }, [hex]) : table;
  return { hex, inks };
}

// A hex that is free of any ink entry: what editing in RGB gives.
export function plainHex(hex, doc) {
  const key = keyOf(hex);
  if (!key || !doc?.inks?.[key]) return hex;
  const table = doc.inks;
  const v = [0, 2, 4].map((i) => parseInt(key.slice(i, i + 2), 16));
  for (let d = 1; d < 256; d++) {
    for (const ch of [2, 1, 0]) {
      for (const sign of [1, -1]) {
        const w = v.slice();
        w[ch] += sign * d;
        if (w[ch] < 0 || w[ch] > 255) continue;
        const k = w.map((n) => n.toString(16).padStart(2, '0')).join('');
        if (!table[k]) return `#${k}`;
      }
    }
  }
  return hex;
}

// Merges inks (hex key -> numbers, from another document or a file) into
// doc's table for the objects objs, which are new to doc and are recoloured
// where their hex means something else here. Returns the table to store.
export function mergeInks(objs, inks, doc) {
  inks ||= {};
  if (!doc.inks && !Object.keys(inks).length) return doc.inks;
  const table = { ...doc.inks }, map = new Map();
  let used = null;
  const taken = (key) => (used ||= colorsIn(doc)).has(key);
  const theirs = colorsIn({ layers: [{ objects: objs }] });
  for (const key of theirs) {
    const ink = inks[key];
    if (!ink) {
      // Plain RGB that this document has as an ink: keep it RGB.
      if (table[key]) map.set(key, plainHex(`#${key}`, { inks: table }).slice(1));
      continue;
    }
    const hex = claimInk(ink, table, `#${key}`, taken).slice(1);
    if (hex !== key) map.set(key, hex);
  }
  if (map.size) for (const o of objs) recolor(o, (hex) => { const k = map.get(keyOf(hex)); return k ? `#${k}` : hex; });
  return table;
}

// Changes every colour of o through fn(hex).
export function recolor(o, fn) {
  const paint = (p) => (typeof p === 'string' ? (keyOf(p) ? fn(p) : p) : p?.stops ? { ...p, stops: p.stops.map((s) => [s[0], fn(s[1]), s[2]]) } : p);
  o.fill = paint(o.fill);
  o.stroke = paint(o.stroke);
  if (o.text?.runs) o.text.runs = o.text.runs.map((r) => ({ ...r, ...(r.fill && { fill: paint(r.fill) }), ...(r.stroke && { stroke: paint(r.stroke) }) }));
}

// The inks of the colours objs use, for carrying them elsewhere.
export function inksFor(objs, doc) {
  const out = {};
  if (!doc.inks) return out;
  for (const key of colorsIn({ layers: [{ objects: objs }] })) if (doc.inks[key]) out[key] = doc.inks[key];
  return out;
}

// A colour no artwork uses, for crop marks that print in all four inks. It
// looks black, but isn't black itself, which Chromium uses on its own.
export function spareHex(doc) {
  const used = colorsIn(doc);
  for (const k of Object.keys(doc.inks || {})) used.add(k);
  for (let i = 0x010101; i < 0xffffff; i++) {
    const key = i.toString(16).padStart(6, '0');
    if (!used.has(key)) return `#${key}`;
  }
  return '#000000';
}
