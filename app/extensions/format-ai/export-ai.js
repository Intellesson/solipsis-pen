// Writes Illustrator's native data, for File > Save As > Adobe
// Illustrator. It is the mirror of import-ai.js: the same PostScript-like
// operators, in the plainest dialect Illustrator has written itself (its
// "Illustrator 9" saves, with the artboard list of later versions), so what
// we write, our own reader and Illustrator's read alike.
//
// What goes in as itself: artboards, layers (name, visibility, lock, order),
// groups (name, opacity, blending), compound paths, clipping groups, opacity
// masks, paths with their exact CMYK numbers (doc.inks) or RGB, strokes
// (weight, cap, join, miter limit, dashes), opacity and blend modes, linear
// and radial gradients, embedded pictures, object names, and live type as
// Illustrator's legacy type (point, area and path type; font, size, colour,
// alignment, leading, tracking, runs of differing letters).
// What goes in as its expanded look, the outlines we draw: variable width
// strokes, arrowheads, strokes aligned inside or outside, dashes fitted to
// corners (all as filled shapes, from paths.js), blends (their steps),
// vertical type, type with Touch Type changes, gradient paint or letters the
// legacy type can't spell (as outlines), and gradient meshes (as a picture cut
// to the path), Image Trace tracings (as their paths), repeats (their copies)
// and envelopes (the distorted contents), and objects an extension draws
// (brushed strokes: the plain paths its render.object art gives). A page layout goes out as its pages as artboards, each with
// its parent's artwork and page numbers placed on it (Page Layout's flatten, boards.js).
//
// The data is written as a stream of pieces (see Out), so a document full of
// pictures never becomes one giant string. Pictures go in as raw pixels, as
// Illustrator stores them; the PDF around the data packs them.

import { assets, groupTree, groupLooks, eachObject, layerColor } from '/js/doc.js';
import { subpaths, isSmooth, multiply, bounds, unionBounds, flatten, mapNodes, applyMatrix } from '/js/geometry.js';
import { hexToInk } from '/js/ink.js';
import { hasProfile } from '/js/width.js';
import { fancyStroke } from '/js/strokes.js';
import { blendOf, blendSteps, blendable } from '/js/blend.js';
import { repeatOf, partsOf, copies, movedTree } from '/js/repeat.js';
import { envelopeOf, partsOf as envelopeParts, distorted } from '/js/envelope.js';
import { strokeShape } from '/js/paths.js';
import { meshMarkup } from '/js/mesh.js';
import { extensionArt } from '/js/markup.js';
import { resultOf, expandedPaths } from '/js/trace.js';
import { getFont, postScriptNameOf } from '/js/fonts.js';
import { layoutOf, AUTO_LEADING, PAGE_MARK, PAGES_MARK } from '/js/type.js';
import { paintRuns } from '/js/runs.js';
import { NAME } from '/js/brand.js';

// What the data says it is. 'modern' claims Illustrator 2020's format number,
// whose artboard list Illustrator and we both read; 'ai9' claims Illustrator
// 9, the last version whose own type was the legacy type written here (one
// artboard only). Illustrator 2026 reads both natively, but opens 'ai9' as
// "name [Converted].ai" with the artboard renamed, so 'modern' it is.
// container is the PDF wrapping's layout, Illustrator 9's
// in both (the data in plain streams the PDF itself deflates), as CorelDRAW
// also writes it.
export const DIALECTS = {
  modern: { creator: 'Adobe Illustrator(R) 24.0', version: '24.0.0', format: '14.0', artSize: '14400 14400', boards: true, container: 9, roundtrip: 24 },
  ai9: { creator: 'Adobe Illustrator(R) 9.0', version: '9.0.0', format: '5.0', artSize: null, boards: false, container: 9, roundtrip: 9 },
};
export const DIALECT = 'modern';

const EOL = '\r\n';
const BLOCK = 1 << 20;   // bytes of data handed on at a time
const BLEND_CODES = [
  'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'color-dodge', 'color-burn', 'darken',
  'lighten', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];
const FLIP = [1, 0, 0, -1, 0, 0];

// Numbers as Illustrator writes them: no exponents, no needless digits.
export function num(v) {
  const r = Math.round((Number(v) || 0) * 1e4) / 1e4;
  return Object.is(r, -0) ? '0' : String(r);
}

// A PostScript string of bytes: brackets and backslashes escaped, anything
// outside printable ASCII as an octal escape.
export function psBytes(bytes) {
  let s = '(';
  for (const b of bytes) {
    if (b === 40 || b === 41 || b === 92) s += `\\${String.fromCharCode(b)}`;
    else if (b < 32 || b > 126) s += `\\${b.toString(8).padStart(3, '0')}`;
    else s += String.fromCharCode(b);
  }
  return `${s})`;
}
const utf8 = new TextEncoder();
// Names are written as UTF-8, which is what import-ai.js tries first.
export const psText = (s) => psBytes(utf8.encode(String(s)));

// Windows-1252, the encoding legacy type is set in (the TE vector below). null
// for a character it doesn't have.
const CP1252 = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89,
  0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};
export function cp1252(s) {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c === 10) out.push(13);
    else if (c === 9 || (c >= 32 && c < 127) || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else if (CP1252[c]) out.push(CP1252[c]);
    else return null;
  }
  return Uint8Array.from(out);
}

// The re-encoding legacy type uses: Illustrator's own, as its Illustrator 9 files carry it.
const TE = `[
39/quotesingle 96/grave 128/Euro 130/quotesinglbase/florin/quotedblbase/ellipsis
/dagger/daggerdbl/circumflex/perthousand/Scaron/guilsinglleft/OE 145/quoteleft
/quoteright/quotedblleft/quotedblright/bullet/endash/emdash/tilde/trademark
/scaron/guilsinglright/oe/dotlessi 159/Ydieresis /space 164/currency 166/brokenbar
168/dieresis/copyright/ordfeminine 172/logicalnot/hyphen/registered/macron/ring
/plusminus/twosuperior/threesuperior/acute/mu 183/periodcentered/cedilla
/onesuperior/ordmasculine 188/onequarter/onehalf/threequarters 192/Agrave
/Aacute/Acircumflex/Atilde/Adieresis/Aring/AE/Ccedilla/Egrave/Eacute
/Ecircumflex/Edieresis/Igrave/Iacute/Icircumflex/Idieresis/Eth/Ntilde
/Ograve/Oacute/Ocircumflex/Otilde/Odieresis/multiply/Oslash/Ugrave
/Uacute/Ucircumflex/Udieresis/Yacute/Thorn/germandbls/agrave/aacute
/acircumflex/atilde/adieresis/aring/ae/ccedilla/egrave/eacute/ecircumflex
/edieresis/igrave/iacute/icircumflex/idieresis/eth/ntilde/ograve/oacute
/ocircumflex/otilde/odieresis/divide/oslash/ugrave/uacute/ucircumflex
/udieresis/yacute/thorn/ydieresis
TE`;

// ---------- the stream ----------

// Collects lines and bytes, and hands them on in blocks of about BLOCK bytes
// to sink(bytes), which is awaited. prefix goes before every line (the %_ of
// data inside an art dictionary); pixels are never prefixed.
class Out {
  constructor(sink) {
    this.sink = sink;
    this.parts = [];
    this.text = '';
    this.size = 0;
    this.prefix = '';
    this.total = 0;
  }

  line(s) {
    this.text += `${this.prefix}${s}${EOL}`;
    if (this.text.length > 65536) this.settle();
  }

  settle() {
    if (!this.text) return;
    const b = utf8.encode(this.text);
    this.text = '';
    this.parts.push(b);
    this.size += b.length;
  }

  bytes(b) {
    this.settle();
    // Big pictures go on in block-sized pieces, so no block is ever huge.
    for (let at = 0; at < b.length; at += BLOCK) {
      const piece = b.subarray(at, at + BLOCK);
      this.parts.push(piece);
      this.size += piece.length;
      if (this.size >= BLOCK) this.flushNow();
    }
  }

  // Hands on what has gathered once it is a block's worth (or all, at the end).
  async flush(all = false) {
    this.settle();
    if (this.size >= BLOCK || (all && this.size)) await this.flushNow();
    if (this.pending) await this.pending;
  }

  flushNow() {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) { out.set(p, at); at += p.length; }
    this.parts = [];
    this.size = 0;
    this.total += out.length;
    const before = this.pending;
    this.pending = (async () => { await before; await this.sink(out); })();
  }
}

// ---------- paint ----------

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const inkOf = (doc, hex) => doc.inks?.[hex.slice(1).toLowerCase()] || null;

// The fill or stroke colour operator for a solid colour: k/K for a colour
// with ink numbers, else Xa/XA (screen values with inks to print them by).
function colourOp(doc, hex, stroke) {
  const ink = inkOf(doc, hex);
  if (ink) return `${ink.map(num).join(' ')} ${stroke ? 'K' : 'k'}`;
  return `${hexToInk(hex).map(num).join(' ')} ${channels(hex).map(num).join(' ')} ${stroke ? 'XA' : 'Xa'}`;
}

const isGradient = (p) => p && typeof p === 'object';

// ---------- the writer ----------

class Writer {
  constructor(doc, out, opts) {
    this.doc = doc;
    this.out = out;
    this.opts = opts;
    this.dialect = DIALECTS[opts.dialect || DIALECT];
    const [first] = doc.artboards;
    this.ox = first.x;
    this.oy = first.y;
    // Canvas (y down) to Illustrator's drawing space (y up, the first
    // artboard's top left at the origin), as a matrix.
    this.F = [1, 0, 0, -1, -this.ox, this.oy];
    this.gradients = new Map();   // key -> name
    this.ids = new Map();         // XML id -> times used
    this.fonts = new Map();       // 'family|style' -> { ps, ascent, descent }
    this.done = 0;
    this.count = 0;
  }

  P(x, y) { return `${num(x - this.ox)} ${num(this.oy - y)}`; }
  line(s) { this.out.line(s); }

  // ---- what's in the document, worked out first ----

  async survey() {
    for (const [o] of eachObject(this.doc)) {
      this.count++;
      for (const p of [o.fill, o.stroke]) if (isGradient(p)) this.gradientName(p);
      if (o.text && this.liveType(o)) {
        for (const r of this.runFonts(o)) await this.font(r.family, r.style);
      }
    }
  }

  gradientName(g) {
    const key = `${g.kind}|${JSON.stringify(g.stops)}`;
    if (!this.gradients.has(key)) this.gradients.set(key, { name: `${NAME} Gradient ${this.gradients.size + 1}`, g });
    return this.gradients.get(key).name;
  }

  async font(family, style) {
    const key = `${family}|${style}`;
    if (this.fonts.has(key)) return this.fonts.get(key);
    let ps = null, ascent = 0.8, descent = -0.2;
    try {
      ps = await postScriptNameOf(family, style);
      const f = await getFont(family, style);
      if (f) { ascent = f.ascender / f.unitsPerEm; descent = f.descender / f.unitsPerEm; }
    } catch { /* not installed: the names stand */ }
    ps ||= `${family}-${style}`.replace(/[^\x21-\x7e]|[()<>[\]{}/%]/g, '');
    const info = { ps, ascent, descent };
    this.fonts.set(key, info);
    return info;
  }

  runFonts(o) {
    const t = o.text;
    return [{ family: t.family, style: t.style }, ...(t.runs || []).filter((r) => r.family || r.style).map((r) => ({ family: r.family || t.family, style: r.style || t.style }))];
  }

  // ---- the parts of the file ----

  header() {
    const d = this.dialect, doc = this.doc, [first] = doc.artboards;
    const box = this.artBox();
    const fonts = [...new Set([...this.fonts.values()].map((f) => f.ps))];
    // A CMYK document only if every colour has ink numbers: Illustrator turns
    // the colours of a document into its one mode, so a CMYK document keeps
    // them exactly and an RGB one converts them (and the other way round).
    const inked = (p) => (isGradient(p) ? (p.stops || []).every((s) => inked(s[1])) : typeof p !== 'string' || p === 'none' || !!inkOf(doc, p));
    const allInk = [...eachObject(doc)].every(([o]) => [o.fill, o.stroke, ...(o.text?.runs || []).flatMap((r) => [r.fill, r.stroke])].every(inked));
    const now = new Date(), h = now.getHours();
    const L = [
      '%!PS-Adobe-3.0 ',
      `%%Creator: ${d.creator}`,
      `%%AI8_CreatorVersion: ${d.version}`,
      '%%For: () ()',
      `%%Title: ${psText(this.opts.title || 'Untitled.ai')}`,
      `%%CreationDate: ${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()} ${h % 12 || 12}:${String(now.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
      '%%Canvassize: 16383',
      `%%BoundingBox: ${Math.floor(box[0])} ${Math.floor(box[1])} ${Math.ceil(box[2])} ${Math.ceil(box[3])}`,
      `%%HiResBoundingBox: ${box.map(num).join(' ')}`,
      '%%DocumentProcessColors: Cyan Magenta Yellow Black',
    ];
    if (fonts.length) L.push(`%%DocumentFonts: ${fonts[0]}`, ...fonts.slice(1).map((f) => `%%+ ${f}`), `%%DocumentNeededFonts: ${fonts[0]}`, ...fonts.slice(1).map((f) => `%%+ ${f}`));
    const W = first.width, H = first.height;
    L.push(
      `%AI5_FileFormat ${d.format}`,
      '%AI3_ColorUsage: Color',
      '%AI7_ImageSettings: 0',
      '%%RGBProcessColor: 0 0 0 ([Registration])',
      ...(d.boards ? [`%AI3_Cropmarks: 0 ${num(-H)} ${num(W)} 0`] : []),
      `%AI3_TemplateBox: ${num(W / 2 + 0.5)} ${num(-H / 2 - 0.5)} ${num(W / 2 + 0.5)} ${num(-H / 2 - 0.5)}`,
      `%AI3_TileBox: 0 ${num(-H)} ${num(W)} 0`,
      '%AI3_DocumentPreview: None',
      `%AI5_ArtSize: ${d.artSize || `${num(W)} ${num(H)}`}`,
      '%AI5_RulerUnits: 6',
      ...(d.boards ? ['%AI24_LargeCanvasScale: 1'] : []),
      `%AI9_ColorModel: ${allInk ? 2 : 1}`,
      '%AI5_ArtFlags: 0 0 0 1 0 0 1 0 0',
      '%AI5_TargetResolution: 800',
      `%AI5_NumLayers: ${doc.layers.length}`,
      `%AI9_OpenToView: ${num(-40)} ${num(40)} 1 1200 800 18 0 0 46 87 0 0 0 1 1 0 1 1 0 0`,
      // No %AI5_OpenViewLayers: its digits (one per layer) override every
      // layer's own visibility and lock, and a missing digit hides and locks one.
      '%%PageOrigin:0 0',
      '%AI7_GridSettings: 72 8 72 8 1 0 0.8 0.8 0.8 0.9 0.9 0.9',
      '%AI9_Flatten: 1',
      '%AI12_CMSettings: 00.MS',
      '%%EndComments',
    );
    return L;
  }

  // The artwork's bounds in drawing space: [llx, lly, urx, ury].
  artBox() {
    const boxes = [...eachObject(this.doc)].filter(([o]) => o.visible && o.nodes.length).map(([o]) => bounds(o)).filter(Boolean);
    const b = unionBounds(boxes) || { x: this.ox, y: this.oy, w: 1, h: 1 };
    return [b.x - this.ox, this.oy - b.y - b.h, b.x + b.w - this.ox, this.oy - b.y];
  }

  setup() {
    this.line('%%BeginProlog');
    for (const r of ['Adobe_level2_AI5 1.2 0', 'Adobe_typography_AI5 1.0 1', 'AGM_Gradient 1.0 0', 'Adobe_ColorImage_AI6 1.3 0', 'Adobe_Illustrator_AI5 1.3 0', 'Adobe_pattern_AI5 1.0 0', 'Adobe_cshow 2.0 8', 'Adobe_shading_AI8 1.0 0']) {
      this.line(`%%IncludeResource: procset ${r}`);
    }
    this.line('%%EndProlog');
    this.line('%%BeginSetup');
    if (this.fonts.size) {
      for (const l of TE.split('\n')) this.line(l);
      this.line('%AI55J_Tsume: None');
      for (const { ps } of new Map([...this.fonts.values()].map((f) => [f.ps, f])).values()) {
        this.line(`%AI3_BeginEncoding: _${ps} ${ps}`);
        this.line(`[/_${ps}/${ps} 0 0 1 TZ`);
        this.line('%AI3_EndEncoding AdobeType');
      }
    }
    if (this.gradients.size) {
      this.line('%AI5_Begin_NonPrinting');
      this.line('Np');
      for (const { name, g } of this.gradients.values()) this.gradientDef(name, g);
      this.line('%AI5_End_NonPrinting--');
    }
    if (this.dialect.boards) this.documentData();
    this.line('%%EndSetup');
  }

  stopColour(hex) {
    const ink = inkOf(this.doc, hex);
    if (ink) return `${ink.map(num).join(' ')} 1`;
    return `${hexToInk(hex).map(num).join(' ')} ${channels(hex).map(num).join(' ')} 2`;
  }

  gradientDef(name, g) {
    this.line(`%AI5_BeginGradient: ${psText(name)}`);
    this.line(`${psText(name)} ${g.kind === 'radial' ? 1 : 0} ${g.stops.length} Bd`);
    // The sampled ramp is only for PostScript printing; one colour does.
    this.line('[');
    for (const v of [...hexToInk(g.stops[0][1]), ...channels(g.stops[0][1])]) this.line(num(v));
    this.line('4 %_Br');
    this.line('[');
    // Illustrator lists a linear gradient's stops last first and a radial
    // one's first first; a stop out of that order is pushed to the one before.
    const stops = g.kind === 'radial' ? g.stops : g.stops.slice().reverse();
    for (const [at, hex, alpha] of stops) {
      const stop = `${this.stopColour(hex)} ${num(alpha)} 6 50 ${num(at * 100)}`;
      this.line(`${stop} %_BS`);
      this.line(`%_${stop} Bs`);
    }
    this.line('BD');
    this.line('%AI5_EndGradient');
  }

  // The artboards, in the document data where Illustrator keeps them.
  documentData() {
    const doc = this.doc;
    const L = ['/Document :', '/Dictionary :', '/Array :'];
    for (const b of doc.artboards) {
      L.push(
        '/Dictionary :',
        `${this.P(b.x, b.y)} /RealPointRelToROrigin`, ' (PositionPoint1) ,',
        '0 /Int (DisplayMark) ,',
        `${this.P(b.x, b.y)} /RealPoint`, ' (RulerOrigin) ,',
        `${psText(b.id)} /String (ArtboardUUID) ,`,
        `${this.P(b.x + b.width, b.y + b.height)} /RealPointRelToROrigin`, ' (PositionPoint2) ,',
        `${b.id === doc.activeArtboard ? 1 : 0} /Bool (IsArtboardSelected) ,`,
        '0 /Bool (IsArtboardLocked) ,',
        '0 /Bool (IsArtboardDefaultName) ,',
        `${psText(b.name)} /UnicodeString (Name) ,`,
        '1 /Real (PAR) ,',
        '; ,',
      );
    }
    L.push('; (ArtboardArray) ,', `${doc.artboards.findIndex((b) => b.id === doc.activeArtboard) + 1 || 1} /Int (CropAreaActive) ,`, '; /Recorded ,', ';');
    this.line('%AI9_BeginDocumentData');
    for (const l of L) this.line(`%_${l}`);
    this.line('%AI9_EndDocumentData');
  }

  async layers() {
    for (const [i, layer] of this.doc.layers.entries()) {
      const c = layerColor(this.doc, layer).match(/[0-9a-f]{2}/gi).map((v) => parseInt(v, 16));
      this.line('%AI5_BeginLayer');
      this.line(`${layer.visible ? 1 : 0} 1 ${layer.locked ? 0 : 1} 1 0 0 1 ${i % 27} ${c.join(' ')} 0 50 0 Lb`);
      this.line(`${psText(layer.name)} Ln`);
      this.line('0 A');
      this.line('0 Xw');
      await this.items(groupTree(layer.objects));
      this.line('LB');
      this.line('%AI5_EndLayer--');
    }
  }

  async tick() {
    this.done++;
    await this.out.flush();
    await this.opts.progress?.(this.done, this.count);
  }

  async items(list) {
    for (const it of list) {
      if (it.group) await this.group(it);
      else await this.object(it);
    }
  }

  // An art dictionary after the thing it describes: its name, and a group's
  // opacity mask.
  // Inside an opacity mask, whose lines are all marked already, it is marked
  // once, as Illustrator writes it.
  dictionary(name, mask) {
    if (!name && !mask) return;
    const p = this.out.prefix ? '' : '%_';
    this.line(`${p}/ArtDictionary :`);
    if (name) this.line(`${p}/XMLUID : (${this.uid(name)}) ; (AI10_ArtUID) ,`);
    if (mask) mask();
    this.line(`${p};`);
    this.line(p);
  }

  // An object's name as Illustrator keeps it: as its XML id (artUID), where a
  // space is _, anything but a letter or digit is _xHH_ (or _xHHHH_), and a
  // repeat gets _1_, _2_ ... after it, which Illustrator leaves off the name.
  uid(name) {
    let id = '';
    for (const ch of String(name)) {
      const c = ch.codePointAt(0);
      if (ch === ' ') id += '_';
      else if (/[A-Za-z]/.test(ch) || (/[0-9]/.test(ch) && id)) id += ch;
      else id += `_x${c.toString(16).toUpperCase().padStart(c < 256 ? 2 : 4, '0')}_`;
    }
    id ||= 'Unnamed';
    const n = this.ids.get(id) || 0;
    this.ids.set(id, n + 1);
    return n ? `${id}_${n}_` : id;
  }

  // The opacity and blending of what was just closed.
  look(opacity, blend, how) {
    this.line(`${Math.max(0, BLEND_CODES.indexOf(blend || 'normal'))} ${num(opacity ?? 1)} 0 ${how} 0 Xy`);
    this.line('0 0 Xd');
    this.line('6 () XW');
  }

  // An envelope (envelope.js) goes out as its distorted contents without its
  // guide, and type inside it as outlines, since live type would go back to
  // its unbent settings.
  async group(it) {
    const env = envelopeOf(it.group), shape = env && envelopeParts(it.items, env);
    if (!shape) return this.groupBody(it);
    this.bent = (this.bent || 0) + 1;
    try {
      await this.groupBody({ group: it.group, items: distorted(it.group, env, shape.guide, shape.source) });
    } finally {
      this.bent--;
    }
  }

  async groupBody(it) {
    const look = groupLooks.get(it.group) || {};
    const clip = it.items.find((o) => !o.group && o.clip && o.nodes.length);
    const masks = it.items.filter((o) => !o.group && o.mask && o.nodes.length);
    const spec = blendOf(it.group);
    const repeat = !spec && repeatOf(it.group), parts = repeat && partsOf(it.items, repeat);
    this.line(clip ? 'q' : 'u');
    if (parts) {
      // A repeat goes out as its source and its copies, without the guide.
      const out = async (items, named) => {
        for (const child of items) {
          if (child.group) await this.group(child);
          else if (child !== clip && !child.clip && !child.mask) await this.object(named ? child : { ...child, name: undefined }, named);
        }
      };
      await out(parts.source, true);
      for (const fn of copies(repeat, parts.guide, parts.source)) await out(movedTree(parts.source, fn), false);
    } else if (spec) {
      // A blend goes out as its steps.
      const keys = it.items.filter(blendable);
      for (const child of it.items) {
        if (child.group) await this.group(child);
        else if (child !== clip && !child.mask) await this.object(child);
        const k = keys.indexOf(child);
        if (k >= 0 && k < keys.length - 1) for (const step of blendSteps(child, keys[k + 1], spec)) await this.object({ ...step, name: undefined }, false);
      }
    } else {
      for (const child of it.items) {
        if (child.group) await this.group(child);
        else if (child !== clip && !child.mask) await this.object(child);
      }
    }
    // Illustrator keeps a clipping path at the top of its group, and only
    // takes it as one when the path is closed with h before the W.
    if (clip) {
      this.state(clip, { fill: 'none', stroke: 'none' });
      this.pathOps(clip);
      if (clip.closed) this.line('h');
      this.line('W');
      this.line(clip.closed ? 'n' : 'N');
      await this.tick();
    }
    this.line(clip ? 'Q' : 'U');
    for (let i = 0; i < masks.length; i++) await this.tick();
    this.dictionary(look.name, masks.length ? () => this.mask(masks, look) : null);
    if ((look.opacity ?? 1) < 1 || (look.blend && look.blend !== 'normal')) this.look(look.opacity, look.blend, 2);
  }

  // An opacity mask, written inside the group's art dictionary.
  mask(masks, look) {
    this.line('%_/Mask :');
    this.line('%_1 /Bool (Linked) ,');
    this.line('%_X=');
    this.out.prefix = '%_';
    this.line('u');
    // Only paths: a picture can't be written in an art dictionary's text here.
    for (const m of masks) if (!m.image) this.plainPath({ ...m, mask: false, groups: undefined });
    this.line('U');
    this.out.prefix = '';
    this.line('%_X+');
    this.line('%_ (Art) ,');
    this.line('%_0 /Bool (Disabled) ,');
    this.line(`%_${look.spill ? 0 : 1} /Bool (Clipping) ,`);
    this.line(`%_${look.invert ? 1 : 0} /Bool (Inverted) ,`);
    this.line('%_; (AI9_Mask) ,');
  }

  // The settings every object starts with: lock, visibility, overprint,
  // colours, transparency, stroke and fill rule.
  state(o, paint = o) {
    this.line(`${o.locked ? 1 : 0} A`);
    this.line(`${o.visible === false ? 1 : 0} Xw`);
    this.line('0 O');
    if (typeof paint.fill === 'string' && paint.fill !== 'none') this.line(colourOp(this.doc, paint.fill, false));
    this.line('0 R');
    if (typeof paint.stroke === 'string' && paint.stroke !== 'none') this.line(colourOp(this.doc, paint.stroke, true));
    this.line(`${Math.max(0, BLEND_CODES.indexOf(o.blend || 'normal'))} ${num(o.opacity ?? 1)} 0 0 0 Xy`);
    const dash = (o.dash || []).some((v) => v > 0) ? o.dash.map(num).join(' ') : '';
    this.line(`${['butt', 'round', 'square'].indexOf(o.cap || 'butt')} J ${['miter', 'round', 'bevel'].indexOf(o.join || 'miter')} j ${num(o.strokeWidth ?? 1)} w ${num(o.miter ?? 10)} M [${dash}]0 d`);
    this.line(`${o.rule === 'evenodd' ? 1 : 0} XR`);
  }

  // The path construction operators of one subpath. A closed one comes back
  // to its start, as Illustrator writes it.
  subOps(nodes, closed) {
    if (!nodes.length) return;
    const P = (x, y) => this.P(x, y);
    this.line(`${P(nodes[0].x, nodes[0].y)} m`);
    const n = closed ? nodes.length + 1 : nodes.length;
    for (let i = 1; i < n; i++) {
      const a = nodes[i - 1], b = nodes[i % nodes.length];
      const smooth = isSmooth(b);
      const straight = a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
      if (straight) this.line(`${P(b.x, b.y)} ${smooth ? 'l' : 'L'}`);
      else this.line(`${P(a.ox, a.oy)} ${P(b.ix, b.iy)} ${P(b.x, b.y)} ${smooth ? 'c' : 'C'}`);
    }
  }

  pathOps(o) {
    for (const s of subpaths(o)) this.subOps(s.nodes, s.closed);
  }

  // Paints a path whose state is set. fill/stroke: whether to.
  paintOp(closed, fill, stroke) {
    if (fill && stroke) return closed ? 'b' : 'B';
    if (fill) return closed ? 'f' : 'F';
    if (stroke) return closed ? 's' : 'S';
    return closed ? 'n' : 'N';
  }

  // A path with plain fill and stroke (gradients included).
  plainPath(o, named = true) {
    const subs = subpaths(o).filter((s) => s.nodes.length);
    if (!subs.length) return;
    const fillG = isGradient(o.fill) ? o.fill : null, strokeG = isGradient(o.stroke) ? o.stroke : null;
    const stroked = o.stroke !== 'none' && o.strokeWidth > 0;
    if (fillG && strokeG && stroked) {
      // One gradient to a path: a fill then a stroke, grouped.
      this.line('u');
      this.plainPath({ ...o, stroke: 'none', name: undefined }, false);
      this.plainPath({ ...o, fill: 'none', name: undefined, opacity: 1, blend: undefined }, false);
      this.line('U');
      if (named) this.dictionary(this.ownName(o));
      return;
    }
    this.state(o);
    const fill = o.fill !== 'none', compound = subs.length > 1;
    if (compound) this.line('*u');
    subs.forEach((s, i) => {
      this.subOps(s.nodes, s.closed);
      const last = i === subs.length - 1, g = fillG && fill ? fillG : strokeG && stroked ? strokeG : null;
      if (g && last) this.gradientUse(g, g === strokeG && !(fillG && fill));
      this.line(this.paintOp(s.closed, fill, stroked));
      if (g && last) this.line('0 BB');
    });
    if (compound) this.line('*U');
    if (named) this.dictionary(this.ownName(o));
  }

  // A gradient on the path just drawn (fill, or stroke).
  gradientUse(g, onStroke) {
    const m = multiply(this.F, g.m), angle = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    this.line(onStroke ? '1 Bb' : 'Bb');
    this.line(`1 ${psText(this.gradientName(g))} 0 0 ${num(angle)} 1 1 0 0 1 0 0 1 Bg`);
    this.line(`${m.map(num).join(' ')} Xm`);
  }

  // The name an object goes out with, or null when the reader would give it
  // that name anyway.
  ownName(o) {
    if (!o.name) return null;
    if (o.name === (o.subs?.length > 1 ? 'Compound Path' : 'Path') || o.name === 'Clipping Path') return null;
    if (o.image && o.name === 'Image') return null;
    return o.name;
  }

  async object(o, named = true) {
    if (o.clip || o.mask) {
      // On its own it shapes nothing, so it shows nothing either.
      this.plainPath({ ...o, clip: false, mask: false, fill: 'none', stroke: 'none' });
    } else if (o.ext && await this.extensionArt(o)) {
      // (written by extensionArt)
    } else if (o.image && o.trace && resultOf(o, true)) this.tracing(o);
    else if (o.image) await this.picture(o);
    else if (o.text) await this.type(o);
    else if (o.mesh) await this.mesh(o);
    else if (hasProfile(o) || fancyStroke(o)) this.expandedStroke(o);
    else this.plainPath(o, named);
    await this.tick();
  }

  // A stroke SVG can't draw by itself, as a filled shape over the fill.
  expandedStroke(o) {
    const area = strokeShape(o);
    this.line('u');
    if (o.fill !== 'none') this.plainPath({ ...o, stroke: 'none', name: undefined, opacity: 1, blend: undefined }, false);
    if (area) {
      const nodes = area.flatMap((s) => s.nodes);
      const subs = area.length > 1 ? area.map((s) => ({ n: s.nodes.length, closed: s.closed })) : undefined;
      this.plainPath({ ...o, nodes, subs, closed: area.every((s) => s.closed), fill: o.stroke, stroke: 'none', rule: undefined, name: undefined, opacity: 1, blend: undefined }, false);
    }
    this.line('U');
    this.dictionary(o.name && o.name !== 'Path' ? o.name : null);
    this.look(o.opacity, o.blend, 2);
  }

  // An object an extension draws (a brushed stroke), as the plain paths its
  // extension makes of it, in a group named after the object. A part marked
  // clip clips the parts before it (a pattern's tiles inside the outline),
  // as a clipping group of its own. A picture part goes out as a picture (an
  // image brush's stroke), and parts keep their own opacity when the art says
  // so (art.partOpacity: a bristle brush's bristles). False when no extension
  // says, so it goes out as it is.
  async extensionArt(o) {
    const art = extensionArt(o);
    if (!art) return false;
    const drawn = (p) => p.nodes?.length && !p.text && !p.image;
    const k = art.findIndex((p) => p.clip && drawn(p));
    this.line('u');
    if (k >= 0) {
      const clip = art[k];
      this.line('q');
      for (const p of art.slice(0, k)) if (drawn(p) && !p.clip) this.plainPath({ ...p, opacity: 1, blend: undefined }, false);
      this.state(clip, { fill: 'none', stroke: 'none' });
      this.pathOps(clip);
      if (clip.closed) this.line('h');
      this.line('W');
      this.line(clip.closed ? 'n' : 'N');
      this.line('Q');
    }
    for (const p of art.slice(k + 1)) {
      if (p.clip) continue;
      if (p.image && p.nodes?.length) await this.picture({ ...p, opacity: 1, blend: undefined });
      else if (drawn(p)) this.plainPath({ ...p, opacity: art.partOpacity ? p.opacity ?? 1 : 1, blend: undefined }, false);
    }
    this.line('U');
    this.dictionary(o.name && o.name !== 'Path' ? o.name : null);
    this.look(o.opacity, o.blend, 2);
    return true;
  }

  // An Image Trace tracing (trace.js), expanded: a group named after the
  // object, with one compound path per colour.
  tracing(o) {
    this.line('u');
    for (const p of expandedPaths(o)) this.plainPath(p, false);
    this.line('U');
    this.dictionary(o.name || 'Image Tracing');
    this.look(o.opacity, o.blend, 2);
  }

  // ---- pictures ----

  // An embedded picture: its pixels, rows from the top, then its alpha.
  async raster(url, m, alphaWanted = true) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, w, h).data;
    const color = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
    let clear = false;
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      color[i * 3] = d[p];
      color[i * 3 + 1] = d[p + 1];
      color[i * 3 + 2] = d[p + 2];
      alpha[i] = d[p + 3];
      if (d[p + 3] < 255) clear = true;
    }
    const withAlpha = clear && alphaWanted;
    // Unit square (y down) to Illustrator's pixel space (y up from the top row).
    const am = multiply(this.F, multiply(m, [1 / w, 0, 0, -1 / h, 0, 0]));
    const mat = `[ ${am.map(num).join(' ')} ]`;
    this.line('%AI5_File:');
    this.line('%AI5_BeginRaster');
    this.line('() 1 XG');
    this.line('/DeviceRGB XN');
    this.line(`${mat} ${w} ${h} 0 Xh`);
    this.line(`${mat} 0 0 ${w} ${h} ${w} ${h} 8 3 ${withAlpha ? '1 17' : '0 1'} 1 0 4 4 0 0`);
    this.line(`%%BeginData: ${color.length + 4}`);
    this.line('XI');
    this.out.bytes(color);
    if (withAlpha) this.out.bytes(alpha);
    this.out.text += `${EOL}`;
    this.line('%%EndData');
    this.line('XH');
    this.line('%AI5_EndRaster');
    this.line('N');
    await this.out.flush();
  }

  async picture(o) {
    const url = assets.get(o.image.ref);
    if (!url) { this.plainPath({ ...o, image: null }); return; }
    this.state(o, { fill: 'none', stroke: 'none' });
    await this.raster(url, o.image.m);
    this.dictionary(this.ownName(o));
  }

  // A gradient mesh: its plain fill, its picture cut to the path, its stroke.
  async mesh(o) {
    const markup = meshMarkup(o, '');
    const href = /<image href="([^"]+)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/.exec(markup);
    this.line('u');
    if (typeof o.fill === 'string' && o.fill !== 'none') this.plainPath({ ...o, mesh: null, stroke: 'none', name: undefined, opacity: 1, blend: undefined }, false);
    if (href) {
      const [, url, x, y, w, h] = href;
      this.line('q');
      this.state({ ...o, opacity: 1, blend: undefined }, { fill: 'none', stroke: 'none' });
      await this.raster(url.replace(/&amp;/g, '&'), [Number(w), 0, 0, Number(h), Number(x), Number(y)]);
      this.state({ ...o, opacity: 1, blend: undefined }, { fill: 'none', stroke: 'none' });
      this.pathOps(o);
      this.line('h');
      this.line('W');
      this.line('n');
      this.line('Q');
    }
    if (o.stroke !== 'none' && o.strokeWidth > 0) this.plainPath({ ...o, mesh: null, fill: 'none', name: undefined, opacity: 1, blend: undefined }, false);
    this.line('U');
    this.dictionary(o.name || 'Mesh');
    this.look(o.opacity, o.blend, 2);
  }

  // ---- type ----

  // The wording with page number markers spelled out as they read now.
  wording(t, s) {
    return s.replaceAll(PAGE_MARK, t.page ?? '#').replaceAll(PAGES_MARK, t.pages ?? '#');
  }

  // Whether o's type can go out as live legacy type.
  liveType(o) {
    const t = o.text;
    if (!t || t.vertical || !t.m) return false;
    if (isGradient(o.fill) || isGradient(o.stroke)) return false;
    if (t.area && (t.area.length !== 1 || !t.area[0].closed)) return false;
    for (const r of t.runs || []) {
      if (['rot', 'hs', 'vs', 'kx'].some((k) => r[k] !== undefined && r[k] !== (k === 'hs' || k === 'vs' ? 1 : 0))) return false;
      if (isGradient(r.fill) || isGradient(r.stroke)) return false;
    }
    return cp1252(this.wording(t, t.content)) !== null;
  }

  async type(o) {
    if (this.bent || !this.liveType(o)) { this.outlines(o); return; }
    const t = o.text, M = multiply(this.F, multiply(t.m, FLIP));
    const mat = M.map(num).join(' ');
    const kind = t.path ? 2 : t.area || t.w > 0 ? 1 : 0;
    // The type's own space onto the canvas, which subOps turns into drawing space.
    const map = (nodes) => mapNodes(nodes, applyMatrix(t.m));
    let start = 0;
    if (kind === 2) start = pathStart(t.path);
    this.line(`${o.locked ? 1 : 0} A`);
    this.line(`${o.visible === false ? 1 : 0} Xw`);
    this.line(`${Math.max(0, BLEND_CODES.indexOf(o.blend || 'normal'))} ${num(o.opacity ?? 1)} 0 0 0 Xy`);
    this.line(`${kind} To`);
    this.line(`${mat} ${num(start)} Tp`);
    if (kind === 2) {
      this.subOps(map(t.path.nodes), t.path.closed);
      this.line(t.path.closed ? 'n' : 'N');
    } else if (kind === 1) {
      const shape = t.area ? t.area[0] : { nodes: rectText(0, 0, t.w, this.typeHeight(o)), closed: true };
      this.subOps(map(shape.nodes), true);
      this.line('n');
    }
    this.line('TP');
    const base = { family: t.family, style: t.style, size: t.size, tracking: t.tracking, shift: 0, fill: o.fill, stroke: o.stroke, strokeWidth: o.strokeWidth };
    const runs = t.runs?.length ? t.runs : [{ n: t.content.length }];
    let at = 0, last = null;
    const align = { left: 0, center: 1, right: 2, justify: 3, 'justify-all': 4 }[t.align] ?? 0;
    for (const r of runs) {
      const s = { ...base, ...Object.fromEntries(Object.entries(r).filter(([k]) => k in base)) };
      const piece = this.wording(t, t.content.slice(at, at + r.n));
      at += r.n;
      if (!piece) continue;
      await this.runSettings(s, last, t, align);
      last = s;
      // Line breaks are paragraph marks, which take no ink.
      piece.split('\n').forEach((part, i) => {
        if (i) this.line('(\\r) TX');
        if (part) this.line(`${psBytes(cp1252(part))} Tx`);
      });
    }
    this.line('(\\r) TX');
    this.line('TO');
    this.dictionary(this.typeName(o));
  }

  typeName(o) {
    const auto = this.wording(o.text, o.text.content).trim().split('\n')[0].slice(0, 40) || 'Type';
    return o.name && o.name !== auto ? o.name : null;
  }

  async runSettings(s, last, t, align) {
    const changed = (k) => !last || last[k] !== s[k];
    if (!last || ['fill', 'stroke', 'strokeWidth'].some(changed)) {
      const fill = s.fill !== 'none', stroke = s.stroke !== 'none' && s.strokeWidth > 0;
      this.line(`${fill && stroke ? 2 : fill ? 0 : stroke ? 1 : 3} Tr`);
      this.line('0 O');
      if (fill) this.line(colourOp(this.doc, s.fill, false));
      this.line('0 R');
      if (stroke) this.line(colourOp(this.doc, s.stroke, true));
      this.line(`0 J 0 j ${num(s.strokeWidth ?? 1)} w 4 M []0 d`);
    }
    if (!last || ['family', 'style', 'size'].some(changed)) {
      const f = await this.font(s.family, s.style);
      this.line(`/_${f.ps} ${num(s.size)} ${num(f.ascent * s.size)} ${num(f.descent * s.size)} Tf`);
    }
    if (!last) {
      this.line('100 100 Tz');
      this.line(`${align} Ta`);
      this.line(`${num(t.leading > 0 ? t.leading : t.size * AUTO_LEADING)} 0 Tl`);
      this.line('0 Tc');
    }
    if (changed('shift')) this.line(`${num(s.shift || 0)} Ts`);
    if (changed('tracking')) this.line(`${num(s.tracking || 0)} Tt`);
  }

  // How tall a box of area type is, in its own space.
  typeHeight(o) {
    if (o.text.h > 0) return o.text.h;
    const lines = layoutOf(o)?.lines;
    // Half a line to spare, so Illustrator's own setting of it doesn't push the
    // last line out of the frame.
    const t0 = o.text, spare = (t0.leading || t0.size * AUTO_LEADING) / 2;
    if (lines?.length) return Math.max(...lines.map((l) => l.y + (l.descent || 0))) + spare;
    const t = o.text;
    return (t.content.split('\n').length) * (t.leading || t.size * AUTO_LEADING) + t.size;
  }

  // Type as the outlines it is drawn with, each paint of it a compound path.
  outlines(o) {
    const subs = subpaths(o).filter((s) => s.nodes.length > 1);
    const runs = paintRuns(o) || [{ from: 0, c: subs.length, paint: {} }];
    this.line('u');
    for (const r of runs) {
      const mine = subs.slice(r.from, r.from + r.c);
      if (!mine.length) continue;
      const nodes = mine.flatMap((s) => s.nodes);
      this.plainPath({
        ...o, text: null, nodes, subs: mine.length > 1 ? mine.map((s) => ({ n: s.nodes.length, closed: s.closed })) : undefined,
        closed: true, rule: undefined, opacity: 1, blend: undefined, ...r.paint, name: undefined,
      }, false);
    }
    this.line('U');
    this.dictionary(o.name || 'Type');
    this.look(o.opacity, o.blend, 2);
  }

  async write() {
    await this.survey();
    this.headerLines = this.header();
    for (const l of this.headerLines) this.line(l);
    this.setup();
    await this.layers();
    this.line('%%PageTrailer');
    this.line('gsave annotatepage grestore showpage');
    this.line('%%Trailer');
    this.line('%%EOF');
    await this.out.flush(true);
  }
}

const rectText = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => ({ x: px, y: py, ix: px, iy: py, ox: px, oy: py }));

// Where type on a path starts, as Illustrator gives it: the segment it starts
// in, plus how far along that segment.
export function pathStart(path) {
  const want = Math.max(0, path.start || 0);
  if (!want) return 0;
  const lengths = segmentLengths(path.nodes, path.closed);
  let at = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (at + lengths[i] >= want) return i + (lengths[i] ? (want - at) / lengths[i] : 0);
    at += lengths[i];
  }
  return lengths.length;
}

// The length of each segment of a path, measured along it.
export function segmentLengths(nodes, closed) {
  const out = [];
  const n = closed ? nodes.length : nodes.length - 1;
  for (let i = 0; i < n; i++) {
    const pts = flatten({ nodes: [nodes[i], nodes[(i + 1) % nodes.length]], closed: false }, 32);
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    out.push(len);
  }
  return out;
}

// The native data of doc, handed to sink(bytes) a block at a time; sink is
// awaited. Resolves { header, bytes } where header is the comments at the top
// (what a PDF-wrapped file also keeps on their own) and bytes the total size.
// opts: { title, dialect, progress(done, total) }.
export async function writeNative(doc, sink, opts = {}) {
  const out = new Out(sink);
  const w = new Writer(doc, out, opts);
  await w.write();
  return { header: `${w.headerLines.join(EOL)}${EOL}`, box: w.artBox(), bytes: out.total, dialect: w.dialect };
}
