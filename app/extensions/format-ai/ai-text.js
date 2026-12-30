// The type in an Illustrator file. Every story lives in one encoded
// "text document", whose keys are numbers; the names in the comments here are
// the ones the Adobe text engine uses for them. Alongside the wording it
// records where every line was set, which is what places the type exactly.

import { ascii85 } from './ai-file.js';
import { multiply } from '/js/geometry.js';
import { fontByPostScript, fontsFor } from '/js/fonts.js';
import { gather } from '/js/runs.js';

// ---------- reading ----------

const isSpace = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 0;
const isBreak = (c) => isSpace(c) || c === 47 || c === 60 || c === 62 || c === 91 || c === 93 || c === 40 || c === 41;

// Parses the decoded text document. Dictionaries become objects keyed by
// number or name, without the slash.
export function parseTextDocument(encoded) {
  const b = ascii85(encoded);
  let p = 0;
  const skip = () => { while (p < b.length && isSpace(b[p])) p++; };
  const string = () => {
    const raw = [];
    p++;
    while (p < b.length && b[p] !== 41) {
      if (b[p] === 92) p++;
      raw.push(b[p++]);
    }
    p++;
    let s = '';
    if (raw[0] === 0xfe && raw[1] === 0xff) for (let i = 2; i + 1 < raw.length; i += 2) s += String.fromCharCode(raw[i] * 256 + raw[i + 1]);
    else for (const c of raw) s += String.fromCharCode(c);
    return s;
  };
  const word = () => {
    const from = p++;
    while (p < b.length && !isBreak(b[p])) p++;
    return String.fromCharCode(...b.subarray(from, p));
  };
  const value = () => {
    skip();
    const c = b[p];
    if (c === 60) { p += 2; return dict(); }
    if (c === 91) {
      const list = [];
      p++;
      for (;;) {
        skip();
        if (p >= b.length || b[p] === 93) { p++; return list; }
        list.push(value());
      }
    }
    if (c === 40) return string();
    const w = word();
    return w[0] === '/' ? w : w === 'true' ? true : w === 'false' ? false : Number(w);
  };
  const dict = () => {
    const out = {};
    for (;;) {
      skip();
      if (p >= b.length || b[p] === 62) { p += 2; return out; }
      const key = word().slice(1);
      out[key] = value();
    }
  };
  return dict();
}

// ---------- stories ----------

const list = (v) => (Array.isArray(v) ? v : []);
const at = (v, ...path) => path.reduce((o, k) => o?.[k], v);
const clamp = (v) => Math.min(1, Math.max(0, v));

export class TextDocument {
  // rgb turns ink values into '#rrggbb'.
  constructor(encoded, cmyk, rgb) {
    const d = parseTextDocument(encoded);
    const set = (n) => list(at(d, 0, n, 0)).map((r) => r?.[0]);
    Object.assign(this, {
      cmyk, rgb,
      // A variable font is named after one weight but may be set in another.
      fonts: set(1).map((f) => ({ name: at(f, 0, 0) || '', weight: (at(f, 0, 4, 0) || 0) / 65536 })),
      styles: set(5).map((s) => s?.[6] || {}),
      sheets: set(6).map((s) => s?.[5] || {}),
      frames: set(8),
      stories: list(at(d, 1, 1)),
      base: at(d, 1, 2) || {},
      baseParagraph: at(d, 1, 3) || {},
    });
  }

  paint(p) {
    const v = at(p, 0, 1);
    if (!Array.isArray(v)) return '#000000';
    if (v.length === 5) return this.cmyk(...v.slice(1).map(clamp));
    if (v.length === 4) return this.rgb(...v.slice(1).map(clamp));
    const g = clamp(v[1] ?? 0);
    return this.rgb(g, g, g);
  }

  // Runs of { length, value } where value is the full set of settings.
  runs(run, sheets, base, parentKey, ownKey) {
    return list(at(run, 0)).map((r) => {
      const s = at(r, 0, 0);
      const own = typeof s === 'number' ? sheets[s] : { ...sheets[s?.[parentKey]], ...s?.[ownKey] };
      return { length: r[1] || 0, value: { ...base, ...own } };
    });
  }

  // One text frame as pieces ready to place:
  // { content, font, size, leading, tracking, align, w, m, fill, stroke, strokeWidth }
  // m maps text space, from the start of the first baseline, onto
  // Illustrator's canvas (y down). Type stays whole where it can, with runs
  // [{ n, look }] if its style varies. Otherwise (tabs, stretched letters,
  // space between paragraphs) it comes as one piece per line and style.
  frame(storyIndex, frameIndex) {
    const story = this.stories[storyIndex];
    const raw = at(story, 0, 0);
    if (typeof raw !== 'string') return null;
    const strikes = list(at(story, 1, 2)).flatMap((s) => list(s[6]));
    const strike = strikes[frameIndex];
    const frame = this.frames[at(story, 1, 0, frameIndex, 0)];
    const matrix = at(frame, 2, 2) || [1, 0, 0, 1, 0, 0];
    const kind = at(frame, 2, 0) || 0;   // 0 point type, 1 area type, 2 on a path
    if (!strike) return null;

    // Every line in the frame, with its place in text space.
    const lines = [];
    const origin = (s) => at(s, 0, 0) || [0, 0];
    let box = null;
    // Where each character of a glyph run starts. Illustrator stores that per
    // glyph, or not at all if nothing was adjusted: then only the run's own
    // place and width are known.
    const stopsOf = (g, x) => {
      const stops = list(at(g, 21, 1)).slice(0, list(at(g, 21, 0)).length || undefined);   // one more than glyphs: the end
      const count = list(at(g, 6, 1)).reduce((sum, n) => sum + (n || 0), 0);
      if (stops.length >= count && stops.length) return stops.slice(0, count || undefined).map((v) => v + x);
      const width = at(g, 1, 2) || 0;
      return Array.from({ length: count }, (_, i) => x + (stops.length ? stops[Math.floor((i * stops.length) / count)] : (width * i) / count));
    };
    const walk = (s, x, y) => {
      const [dx, dy] = origin(s);
      if (s[99] === '/L') {
        const segments = list(s[6]).filter((k) => k[99] === '/S');
        lines.push({
          x: x + dx, y: y + dy,
          count: segments.reduce((sum, k) => sum + (at(k, 15, 0) || 0), 0),
          pieces: segments.map((k) => ({
            x: origin(k)[0], count: at(k, 15, 0) || 0,
            stops: list(k[6]).flatMap((g, i) => stopsOf(g, i ? origin(g)[0] : 0)),
          })),
        });
        return;
      }
      if (s[99] === '/R' && s[1]) box = { x: x + dx + s[1][0], w: s[1][2] - s[1][0] };
      for (const k of list(s[6])) walk(k, x + dx, y + dy);
    };
    walk(strike, 0, 0);
    if (!lines.length) return null;

    // Where this frame's share of the story starts, when it runs through several.
    let start = 0;
    const count = (s) => (s[99] === '/L' ? list(s[6]).reduce((sum, k) => sum + (at(k, 15, 0) || 0), 0) : list(s[6]).reduce((sum, k) => sum + count(k), 0));
    for (let i = 0; i < frameIndex; i++) start += count(strikes[i]);
    const length = lines.reduce((sum, l) => sum + l.count, 0);

    const looks = this.looks(story, raw.length);
    const inked = new Set();
    for (let i = start; i < start + length; i++) if (!/\s/.test(raw[i] ?? ' ')) inked.add(looks[i]);
    const clean = (s) => s.replace(/\r|\u0003/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\ufeff\u00ad]/g, '');
    // The characters from..to as { content, looks }, one look per character.
    const styled = (from, to) => {
      const out = { content: '', looks: [] };
      for (let i = from; i < to; i++) {
        const c = looks[i].caps ? clean(raw[i]).toUpperCase() : clean(raw[i]);
        out.content += c;
        for (let k = 0; k < c.length; k++) out.looks.push(looks[i]);
      }
      return out;
    };
    const cut = (s, length) => ({ content: s.content.slice(0, length), looks: s.looks.slice(0, length) });
    if (!inked.size) return null;

    const piece = (look, content, x, y, extra) => {
      const scaled = multiply(matrix, [look.sx, 0, 0, look.sy, x, y - look.shift]);
      return { content, ...look, m: scaled, w: 0, ...extra };
    };

    // The look most characters have stands for the whole.
    const used = new Map();
    for (let i = start; i < start + length; i++) if (inked.has(looks[i])) used.set(looks[i], (used.get(looks[i]) || 0) + 1);
    const main = [...used].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    const alike = [...inked].every((l) => ['sx', 'sy', 'align', 'opacity'].every((k) => l[k] === main[k]));
    const leading = this.leading(lines, looks, start, main);

    // Tabs line type up in columns, which only separate pieces can do.
    if (alike && leading !== null && kind !== 2 && !raw.slice(start, start + length).includes('\t')) {
      const whole = styled(start, start + length);
      const all = whole.content.endsWith('\n') ? cut(whole, whole.content.length - 1) : whole;
      const broken = { content: '', looks: [] };
      let i = start;
      for (const l of lines) {
        const s = styled(i, i += l.count), line = cut(s, s.content.trimEnd().length);
        if (l !== lines[0]) { broken.content += '\n'; broken.looks.push(line.looks[0] || main); }
        broken.content += line.content;
        broken.looks.push(...line.looks);
      }
      const runs = (s) => {
        const out = [];
        for (const look of s.looks) {
          // Spaces in some other style needn't be told apart.
          const l = inked.has(look) ? look : out[out.length - 1]?.look || main;
          if (out[out.length - 1]?.look === l) out[out.length - 1].n++;
          else out.push({ n: 1, look: l });
        }
        return out.length > 1 || (out[0] && out[0].look !== main) ? out : null;
      };
      const base = inked.size > 1 ? { ...main, shift: 0 } : main;
      return {
        kind,
        pieces: [piece(base, all.content, kind === 1 && box ? box.x : lines[0].x, lines[0].y, {
          leading, w: kind === 1 && box ? box.w / main.sx : 0, runs: runs(all),
          broken: broken.content, brokenRuns: runs(broken), first: [...new Set(looks.slice(start, start + lines[0].count))].filter((l) => inked.has(l)),
        })],
      };
    }

    const pieces = [];
    let i = start;
    for (const l of lines) {
      for (const s of l.pieces) {
        let from = 0;
        while (from < s.count) {
          const look = looks[i + from];
          let to = from + 1;
          const parts = look.align.startsWith('justify') ? /[\t ]/ : /\t/;
          while (to < s.count && looks[i + to] === look && !parts.test(raw[i + to - 1])) to++;
          const content = clean(raw.slice(i + from, i + to)).replace(/\n/g, '');
          const lead = content.length - content.trimStart().length;
          if (content.trim()) {
            const stops = s.stops, k = from + lead;
            const x = stops.length >= s.count ? stops[k] : (stops[stops.length - 1] || 0) * (k / s.count);
            pieces.push(piece({ ...look, align: 'left' }, content.trim(), l.x + s.x + (x || 0), l.y));
          }
          from = to;
        }
        i += s.count;
      }
    }
    return { kind, pieces };
  }

  // The one leading that puts every line where it is: 0 for automatic, or null
  // if no single value does.
  leading(lines, looks, start, main) {
    let at = start, auto = true, even = true;
    const gaps = [];
    lines.forEach((l, k) => {
      const tall = Math.max(...looks.slice(at, at + Math.max(1, l.count)).map((x) => x?.size || 0), 0) * main.sy;
      at += l.count;
      if (!k) return;
      gaps.push(l.y - lines[k - 1].y);
      const slack = 0.02 * main.size * main.sy;
      if (Math.abs(gaps[k - 1] - tall * 1.2) > slack) auto = false;
      if (Math.abs(gaps[k - 1] - gaps[0]) > slack) even = false;
    });
    if (!gaps.length) return main.leading;
    if (auto) return 0;
    return even && gaps[0] > 0 ? gaps[0] / main.sy : null;
  }

  // The look of every character in a story. Equal looks are the same object.
  looks(story, length) {
    const characters = this.runs(at(story, 0, 6), this.styles, this.base, 5, 6);
    const paragraphs = this.runs(at(story, 0, 5), this.sheets, this.baseParagraph, 6, 5);
    const out = new Array(length), seen = new Map();
    let c = 0, cLeft = characters[0]?.length ?? Infinity, p = 0, pLeft = paragraphs[0]?.length ?? Infinity, look = null;
    for (let i = 0; i < length; i++) {
      if (!look) {
        const fresh = this.look(characters[c]?.value || this.base, paragraphs[p]?.value || this.baseParagraph);
        const key = JSON.stringify(fresh);
        if (!seen.has(key)) seen.set(key, fresh);
        look = seen.get(key);
      }
      out[i] = look;
      if (!--cLeft) { c++; cLeft = characters[c]?.length ?? Infinity; look = null; }
      if (!--pLeft) { p++; pLeft = paragraphs[p]?.length ?? Infinity; look = null; }
    }
    return out;
  }

  look(s, p) {
    const raised = s[13] === 1 ? 1 / 3 : s[13] === 2 ? -1 / 3 : 0;   // super- or subscript
    const size = (s[1] || 12) * (raised ? 0.583 : 1);
    const auto = (p[7] || 1.2) * size;
    return {
      font: this.fonts[s[0]] || { name: 'ArialMT', weight: 0 },
      size,
      leading: s[4] === false && s[5] > 0 ? s[5] : Math.abs(auto - size * 1.2) < 0.01 ? 0 : auto,
      tracking: s[8] || 0,
      sx: s[6] || 1,
      sy: s[7] || 1,
      shift: (s[9] || 0) + raised * (s[1] || 12),
      align: ['left', 'right', 'center', 'justify', 'justify', 'justify', 'justify-all'][p[0] || 0] || 'left',
      caps: s[12] === 2,
      fill: s[56] === false ? 'none' : this.paint(s[53]),
      stroke: s[57] ? this.paint(s[54]) : 'none',
      strokeWidth: s[63] || 1,
      opacity: clamp(at(s, 55, 1) ?? 1),
    };
  }
}

// ---------- fonts ----------

const WEIGHTS = /[-_ ]?(Thin|ExtraLight|UltraLight|Light|Regular|Book|Medium|SemiBold|DemiBold|Bold|ExtraBold|UltraBold|Heavy|Black)?(Italic|Oblique|It)?$/i;
const WEIGHT_NAMES = ['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black'];
const known = new Map();

// { family, style, missing } for a PostScript font name. A missing font keeps
// its name, so the type picks it up once it is installed.
export async function fontNamed({ name, weight: axis }) {
  let plain = name.replace(/_[\d.]+[a-z]{4}.*$/i, '');   // variable fonts add their axes
  if (axis >= 100 && axis <= 900) {
    const named = WEIGHTS.exec(plain), weight = WEIGHT_NAMES[Math.round(axis / 100) - 1];
    if (named && (named[1] || 'Regular').toLowerCase() !== weight.toLowerCase()) plain = `${plain.slice(0, named.index)}-${weight}${named[2] || ''}`;
  }
  if (!known.has(plain)) {
    const found = await fontByPostScript(plain);
    const weight = WEIGHTS.exec(plain);
    const family = plain.slice(0, weight?.index || plain.length).replace(/([a-z])([A-Z])/g, '$1 $2');
    known.set(plain, found || { family, style: [weight?.[1], weight?.[2]].filter(Boolean).join(' ') || 'Regular', missing: true });
  }
  return known.get(plain);
}

// A piece as our obj.text. `place` maps Illustrator's canvas onto ours.
export async function liveText(piece, place, kind) {
  const { missing: lost, ...font } = await fontNamed(piece.font);
  let content = piece.caps ? piece.content.toUpperCase() : piece.content, missing = !!lost;
  // Runs keep only what differs from the piece (runs.js).
  const runsFrom = async (runs) => {
    const list = [];
    for (const { n, look } of runs || []) {
      const { missing: gone, ...own } = await fontNamed(look.font);
      if (gone) missing = true;
      const run = {
        ...own, size: look.size, tracking: look.tracking, shift: look.shift / look.sy,
        fill: look.fill, stroke: look.stroke, strokeWidth: look.strokeWidth * place[0],
      };
      list.push(...new Array(n).fill(run));
    }
    return gather(list, { ...font, size: piece.size, tracking: piece.tracking, shift: 0, fill: piece.fill, stroke: piece.stroke, strokeWidth: piece.strokeWidth * place[0] });
  };
  const runs = await runsFrom(piece.runs);
  const text = {
    content, ...font, size: piece.size, leading: piece.leading, tracking: piece.tracking,
    align: piece.align, w: piece.w, m: multiply(place, piece.m), glyphs: [], ...(runs && { runs }),
  };
  if (missing) {
    // Another font would wrap elsewhere, so hold on to the line breaks.
    if (kind === 1 && piece.broken) {
      text.content = content = piece.broken;
      const own = await runsFrom(piece.brokenRuns);
      if (own) text.runs = own;
      else delete text.runs;
      if (piece.align === 'center' || piece.align === 'right') text.m = multiply(text.m, [1, 0, 0, 1, piece.align === 'center' ? piece.w / 2 : piece.w, 0]);
      text.w = 0;
    }
  } else if (piece.w > 0) {
    // Area type hangs from its top; Illustrator gives the first baseline.
    let rise = 0;
    for (const look of piece.first) {
      const [own] = (await fontsFor({ ...await fontNamed(look.font), content })).fonts;
      rise = Math.max(rise, (own.ascender / own.unitsPerEm) * look.size);
    }
    text.m = multiply(text.m, [1, 0, 0, 1, 0, -rise]);
  }
  return { text };
}
