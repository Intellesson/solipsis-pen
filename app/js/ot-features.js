// OpenType features asked for by type (the run key ot, a space-separated list
// of tags in OT_TAGS order; the OpenType panel sets it). opentype.js applies
// only a fixed few features itself, so the GSUB lookups are applied here:
// single (1), multiple (2), alternate (3, the first alternate), ligature (4),
// contextual (5) and chaining contextual (6) substitutions, in lookup order,
// for the font's Latin script (else its default one). Lookup flags (skipping
// marks) aren't followed. No DOM, so test/opentype.mjs runs it in Node.

export const OT_TAGS = ['liga', 'calt', 'dlig', 'swsh', 'salt', 'titl', 'ordn', 'frac', 'tnum', 'pnum', 'lnum', 'onum', 'sups', 'subs', 'numr', 'dnom'];

// A feature list as kept: known tags only, once each, in OT_TAGS order.
export function cleanFeatures(v) {
  if (typeof v !== 'string') return undefined;
  const set = new Set(v.split(/\s+/));
  return OT_TAGS.filter((t) => set.has(t)).join(' ');
}

const gsubOf = (font) => font?.tables?.gsub;

// The feature records of the font's Latin script, else its default, else all.
const records = new WeakMap();
function featureRecords(font) {
  if (records.has(font)) return records.get(font);
  const g = gsubOf(font);
  let out = [];
  if (g?.features?.length) {
    const script = (g.scripts || []).find((s) => s.tag === 'latn') || (g.scripts || []).find((s) => s.tag === 'DFLT') || g.scripts?.[0];
    const indexes = script?.script?.defaultLangSys?.featureIndexes;
    out = indexes ? indexes.map((i) => g.features[i]).filter(Boolean) : g.features;
  }
  records.set(font, out);
  return out;
}

// The tags the font has, of those in OT_TAGS.
export function featuresOf(font) {
  const have = new Set(featureRecords(font).map((f) => f.tag));
  return OT_TAGS.filter((t) => have.has(t));
}

// ---------- coverage and classes ----------

const covers = new WeakMap();
function coverageIndex(cov, g) {
  if (!cov) return -1;
  let map = covers.get(cov);
  if (!map) {
    map = new Map();
    if (cov.format === 1) cov.glyphs.forEach((x, i) => map.set(x, i));
    else for (const r of cov.ranges || []) for (let x = r.start; x <= r.end; x++) map.set(x, r.index + x - r.start);
    covers.set(cov, map);
  }
  return map.has(g) ? map.get(g) : -1;
}

function classOf(def, g) {
  if (!def) return 0;
  if (def.format === 1) {
    const i = g - def.startGlyph;
    return i >= 0 && i < def.classes.length ? def.classes[i] : 0;
  }
  for (const r of def.ranges || []) if (g >= r.start && g <= r.end) return r.classId;
  return 0;
}

// ---------- applying ----------

// seq: [{ g, from, n }]: a glyph, the first character it stands for and how
// many (0 for the later glyphs of a multiple substitution).

function applyLookups(g, seq, list, i, depth) {
  for (const r of [...list].sort((a, b) => a.sequenceIndex - b.sequenceIndex)) {
    const at = i + r.sequenceIndex;
    if (at < seq.length) applyAt(g, g.lookups[r.lookupListIndex], seq, at, depth + 1);
  }
}

const matches = (seq, at, list, test) => list.every((want, k) => at + k < seq.length && at + k >= 0 && test(want, seq[at + k].g));
const matchesBack = (seq, at, list, test) => list.every((want, k) => at - 1 - k >= 0 && test(want, seq[at - 1 - k].g));

// Tries the lookup at position i; returns how many glyphs it took (0: none).
function applyAt(g, lookup, seq, i, depth = 0) {
  if (!lookup || depth > 8) return 0;
  for (const raw of lookup.subtables || lookup.subTables || []) {
    const st = raw.extension || raw, type = raw.extension ? raw.lookupType : lookup.lookupType;
    const here = seq[i].g;
    if (type === 1) {
      const k = coverageIndex(st.coverage, here);
      if (k < 0) continue;
      seq[i] = { ...seq[i], g: st.substFormat === 1 ? (here + st.deltaGlyphId) & 0xffff : st.substitute[k] };
      return 1;
    }
    if (type === 2) {
      const k = coverageIndex(st.coverage, here), out = k >= 0 && st.sequences?.[k];
      if (!out?.length) continue;
      seq.splice(i, 1, { ...seq[i], g: out[0] }, ...out.slice(1).map((x) => ({ g: x, from: seq[i].from, n: 0 })));
      return out.length;
    }
    if (type === 3) {
      const k = coverageIndex(st.coverage, here), alts = k >= 0 && st.alternateSets?.[k];
      if (!alts?.length) continue;
      seq[i] = { ...seq[i], g: alts[0] };
      return 1;
    }
    if (type === 4) {
      const k = coverageIndex(st.coverage, here);
      if (k < 0) continue;
      for (const lig of st.ligatureSets[k] || []) {
        if (!matches(seq, i + 1, lig.components, (w, x) => w === x)) continue;
        const parts = seq.slice(i, i + 1 + lig.components.length);
        seq.splice(i, parts.length, { g: lig.ligGlyph, from: parts[0].from, n: parts.reduce((s, p) => s + p.n, 0) });
        return 1;
      }
      continue;
    }
    if (type === 5 || type === 6) {
      const chain = type === 6;
      if (st.substFormat === 3) {
        const input = chain ? st.inputCoverage : st.coverages;
        const inCov = (c, x) => coverageIndex(c, x) >= 0;
        if (!matches(seq, i, input, inCov)) continue;
        if (chain && !(matchesBack(seq, i, st.backtrackCoverage, inCov) && matches(seq, i + input.length, st.lookaheadCoverage, inCov))) continue;
        applyLookups(g, seq, st.lookupRecords, i, depth);
        return Math.max(1, input.length);
      }
      const k = coverageIndex(st.coverage, here);
      if (k < 0) continue;
      if (st.substFormat === 1) {
        for (const rule of (chain ? st.chainRuleSets : st.ruleSets)?.[k] || []) {
          const same = (w, x) => w === x;
          if (!matches(seq, i + 1, rule.input, same)) continue;
          if (chain && !(matchesBack(seq, i, rule.backtrack, same) && matches(seq, i + 1 + rule.input.length, rule.lookahead, same))) continue;
          applyLookups(g, seq, rule.lookupRecords, i, depth);
          return rule.input.length + 1;
        }
        continue;
      }
      if (st.substFormat === 2) {
        const inDef = chain ? st.inputClassDef : st.classDef;
        for (const rule of (chain ? st.chainClassSet : st.classSets)?.[classOf(inDef, here)] || []) {
          const input = chain ? rule.input : rule.classes;
          if (!matches(seq, i + 1, input, (w, x) => w === classOf(inDef, x))) continue;
          if (chain && !(matchesBack(seq, i, rule.backtrack, (w, x) => w === classOf(st.backtrackClassDef, x))
            && matches(seq, i + 1 + input.length, rule.lookahead, (w, x) => w === classOf(st.lookaheadClassDef, x)))) continue;
          applyLookups(g, seq, rule.lookupRecords, i, depth);
          return input.length + 1;
        }
      }
    }
  }
  return 0;
}

// The glyphs for `indexes` (one per character) with features `tags` (a list
// as cleanFeatures gives) applied: [{ g, from, n }].
export function substitute(font, indexes, tags) {
  let seq = indexes.map((g, i) => ({ g, from: i, n: 1 }));
  const g = gsubOf(font), want = new Set(String(tags || '').split(' ').filter(Boolean));
  if (!g || !want.size) return seq;
  const lookups = [...new Set(featureRecords(font).filter((f) => want.has(f.tag)).flatMap((f) => f.feature.lookupListIndexes))].sort((a, b) => a - b);
  for (const li of lookups) {
    const lookup = g.lookups[li];
    for (let i = 0; i < seq.length;) {
      let took = 0;
      try { took = applyAt(g, lookup, seq, i); } catch { took = 0; }
      i += took || 1;
    }
  }
  return seq;
}
