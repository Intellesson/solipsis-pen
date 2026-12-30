// Turns the RGB PDF Chromium prints into a CMYK one for press.
//
// Chromium only writes RGB: flat colours are `r g b rg` / `RG` operators,
// gradients are shading patterns (ShadingType 2 and 3 with Type 2 functions,
// stitched by Type 3 ones for more stops; repeat/reflect spreads come out as
// ShadingType 1 with a Type 4 PostScript function), and stop opacity, masks
// and group opacity are luminosity soft masks and transparency groups.
//
// Every colour the app knows exactly comes in a table (`inks`: 'rrggbb' ->
// [c, m, y, k]); a colour printed with that RGB is written with those exact
// numbers. Anything else goes through the same formula the renderer uses.
// Gradients become DeviceCMYK, so colours between stops are interpolated in
// CMYK, as Illustrator does. Pictures stay RGB (a decided limit).
//
// Soft masks are turned grey, not CMYK: a mask only says how much shows, and
// a DeviceGray group measures that exactly (white shows, black hides), where
// CMYK black's luminosity depends on the viewer's conversion and would let a
// little through. It also leaves no DeviceRGB vector colour in the file.
//
// Nothing is changed in place: each converted object is a new copy, so an
// object shared by artwork and a mask can become both CMYK and grey. Objects
// nothing points to any more are dropped before saving. Anything this can't
// read is left exactly as it was.

const zlib = require('zlib');
const { PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict, PDFRef, PDFRawStream, PDFStream } = require('pdf-lib');

const N = (s) => PDFName.of(s);
const HEX = /^[0-9a-f]{6}$/;

// The renderer's fallback, kept identical: greys come out as black ink only.
function rgbToCmyk(r, g, b) {
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return [0, 0, 0, 1];
  return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
}

// Short, exponent-free numbers for content streams and functions.
const fmt = (v) => String(Math.round(v * 1e6) / 1e6);
const clamp01 = (v) => (v > 1 ? 1 : v < 0 ? 0 : v || 0);

// Builds the colour converters for one table.
function converters({ inks, registration } = {}) {
  const table = new Map();
  if (inks && typeof inks === 'object') {
    for (const key of Object.keys(inks)) {
      const v = inks[key];
      if (HEX.test(key) && Array.isArray(v) && v.length === 4 && v.every((x) => Number.isFinite(x))) table.set(key, v.map(clamp01));
    }
  }
  const reg = typeof registration === 'string' && HEX.test(registration) ? registration : null;
  const byte = (v) => Math.round(clamp01(v) * 255);
  const cmyk = (r, g, b) => {
    const R = byte(r), G = byte(g), B = byte(b);
    const key = ((R << 16) | (G << 8) | B).toString(16).padStart(6, '0');
    if (key === reg) return [1, 1, 1, 1];
    return table.get(key) || rgbToCmyk(R / 255, G / 255, B / 255);
  };
  // How viewers weigh RGB when a mask measures luminosity.
  const lum = (r, g, b) => clamp01(0.3 * r + 0.59 * g + 0.11 * b);
  // Converts one colour from 'rgb' or 'gray' for the mode ('cmyk' or 'gray').
  return (from, mode, c) => {
    if (from === 'gray') return mode === 'gray' ? [clamp01(c[0])] : cmyk(c[0], c[0], c[0]);
    return mode === 'gray' ? [lum(c[0], c[1], c[2])] : cmyk(c[0], c[1], c[2]);
  };
}

// ---- content streams ------------------------------------------------------

const isWhite = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;

// Rewrites the colour operators of one content stream (a latin1 string) and
// leaves every other byte alone. space(name) says what a colour space name
// is ('rgb', 'gray' or null). Returns the new text, or null if the stream
// couldn't be read (it is then kept as it was).
function rewriteContent(src, mode, conv, space) {
  const n = src.length, out = [];
  let i = 0, last = 0, depth = 0, ops = [], changed = false;
  // Colour space kinds for fill and stroke; saved and restored with q/Q.
  let fill = 'gray', stroke = 'gray';
  const stack = [];
  const code = (j) => src.charCodeAt(j);
  const replace = (opEnd, text) => {
    out.push(src.slice(last, ops[0].s), text);
    last = opEnd;
    changed = true;
  };
  const nums = (count) => ops.length === count && ops.every((o) => o.num !== undefined) ? ops.map((o) => o.num) : null;
  const colour = (from, vals) => conv(from, mode, vals).map(fmt).join(' ');
  const target = mode === 'gray' ? 'gray' : 'cmyk';
  while (i < n) {
    const c = code(i);
    if (isWhite(c)) { i++; continue; }
    if (c === 37) { // % comment
      while (i < n && code(i) !== 10 && code(i) !== 13) i++;
      continue;
    }
    const s = i;
    if (c === 40) { // (string), nested parentheses and escapes
      let nest = 0;
      for (; i < n; i++) {
        const d = code(i);
        if (d === 92) i++;
        else if (d === 40) nest++;
        else if (d === 41 && --nest === 0) break;
      }
      if (i >= n) return null;
      i++;
      ops.push({ s });
      continue;
    }
    if (c === 60) {
      if (code(i + 1) === 60) { depth++; i += 2; ops.push({ s }); continue; }
      const e = src.indexOf('>', i);
      if (e < 0) return null;
      i = e + 1;
      ops.push({ s });
      continue;
    }
    if (c === 62) {
      if (code(i + 1) !== 62) return null;
      depth--; i += 2; ops.push({ s });
      continue;
    }
    if (c === 91 || c === 123) { depth++; i++; ops.push({ s }); continue; }
    if (c === 93 || c === 125) { depth--; i++; ops.push({ s }); continue; }
    if (c === 41) return null;
    if (c === 47) { // /Name
      i++;
      while (i < n && !isWhite(code(i)) && !isDelim(code(i))) i++;
      ops.push({ s, name: depth ? undefined : src.slice(s + 1, i) });
      continue;
    }
    while (i < n && !isWhite(code(i)) && !isDelim(code(i))) i++;
    const word = src.slice(s, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      ops.push({ s, num: depth ? undefined : Number(word) });
      continue;
    }
    if (word === 'true' || word === 'false' || word === 'null') { ops.push({ s }); continue; }
    if (depth) { ops.push({ s }); continue; } // stray keyword inside an array: keep going
    if (word === 'BI') { // inline image: skip its data untouched
      const id = /[\s\0]ID[\s\0]/g;
      id.lastIndex = i;
      const m = id.exec(src);
      if (!m) return null;
      const head = src.slice(i, m.index);
      const len = /\/(?:L|Length)\s+(\d+)/.exec(head);
      let j = m.index + 4;
      if (len) j += Number(len[1]);
      const ei = /[\s\0]EI(?=[\s\0]|$)/g;
      ei.lastIndex = Math.max(m.index + 3, j - 1);
      const e = ei.exec(src);
      if (!e) return null;
      i = e.index + 3;
      ops = [];
      continue;
    }
    // An operator.
    const op = word;
    let v;
    if (op === 'q') stack.push([fill, stroke]);
    else if (op === 'Q') [fill, stroke] = stack.pop() || [fill, stroke];
    else if ((op === 'rg' || op === 'RG') && (v = nums(3))) {
      if (op === 'rg') fill = target; else stroke = target;
      replace(i, `${colour('rgb', v)} ${mode === 'gray' ? (op === 'rg' ? 'g' : 'G') : (op === 'rg' ? 'k' : 'K')}`);
    } else if ((op === 'g' || op === 'G') && (v = nums(1))) {
      if (op === 'g') fill = target; else stroke = target;
      if (mode !== 'gray') replace(i, `${colour('gray', v)} ${op === 'g' ? 'k' : 'K'}`);
    } else if (op === 'k' || op === 'K') {
      if (op === 'k') fill = 'cmyk'; else stroke = 'cmyk';
    } else if ((op === 'cs' || op === 'CS') && ops.length === 1 && ops[0].name !== undefined) {
      const kind = space(ops[0].name);
      if (op === 'cs') fill = kind || 'other'; else stroke = kind || 'other';
      if (kind === 'rgb' || (kind === 'gray' && mode !== 'gray')) {
        replace(i, `/${mode === 'gray' ? 'DeviceGray' : 'DeviceCMYK'} ${op}`);
        // The sc operands that follow are still written in the old space.
        if (op === 'cs') fill = kind + '>'; else stroke = kind + '>';
      }
    } else if (op === 'sc' || op === 'scn' || op === 'SC' || op === 'SCN') {
      const kind = op === 'sc' || op === 'scn' ? fill : stroke;
      if (kind === 'rgb>' && (v = nums(3))) replace(i, `${colour('rgb', v)} ${op}`);
      else if (kind === 'gray>' && (v = nums(1))) replace(i, `${colour('gray', v)} ${op}`);
    }
    ops = [];
  }
  if (depth !== 0) return null;
  if (!changed) return src;
  out.push(src.slice(last));
  return out.join('');
}

// ---- the document ---------------------------------------------------------

// Converts a loaded pdf-lib document in place. table is { inks, registration }.
function cmykDocument(pdf, table) {
  const ctx = pdf.context, conv = converters(table), memo = new Map();
  const look = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const nameOf = (v) => (look(v) instanceof PDFName ? look(v).asString().slice(1) : null);
  const numbers = (v) => {
    const a = look(v);
    if (!(a instanceof PDFArray)) return null;
    const r = a.asArray().map((x) => look(x));
    return r.every((x) => x instanceof PDFNumber) ? r.map((x) => x.asNumber()) : null;
  };
  const numArray = (vals) => ctx.obj(vals.map((x) => Number(fmt(x))));
  const unit = (count) => ctx.obj(Array.from({ length: count * 2 }, (_, j) => j % 2));

  // Runs fn on an object, memoised per ref and mode. fn returns the object
  // itself when nothing changed, or a new one that gets a ref of its own.
  // Errors leave the object as it was, unless strict (then the caller fails).
  function via(v, kind, mode, fn, strict = false) {
    if (!(v instanceof PDFRef)) {
      if (strict) return fn(v);
      try { return fn(v); } catch { return v; }
    }
    const key = `${kind}|${mode}|${v.tag}`;
    if (memo.has(key)) return memo.get(key);
    memo.set(key, v); // guards against loops
    const obj = ctx.lookup(v);
    let nv;
    try { nv = obj === undefined ? obj : fn(obj); } catch (e) {
      if (strict) { memo.delete(key); throw e; }
      nv = obj;
    }
    const r = nv === obj ? v : ctx.register(nv);
    memo.set(key, r);
    return r;
  }
  // A copy of dict with the given entries changed, or dict itself if none did.
  function withEntries(dict, changes) {
    const keys = Object.keys(changes).filter((k) => changes[k] !== dict.get(N(k)));
    if (!keys.length) return dict;
    const copy = dict.clone(ctx);
    for (const k of keys) {
      if (changes[k] === undefined) copy.delete(N(k)); else copy.set(N(k), changes[k]);
    }
    return copy;
  }
  // Each entry of a (sub)dictionary run through fn.
  function mapDict(v, kind, mode, fn) {
    return via(v, kind, mode, (d) => {
      if (!(d instanceof PDFDict)) return d;
      const changes = {};
      for (const [k, x] of d.entries()) changes[k.asString().slice(1)] = fn(x);
      return withEntries(d, changes);
    });
  }

  // What a colour space is: 'rgb', 'gray' or null (anything else).
  function spaceKind(v) {
    const name = nameOf(v);
    if (name) return name === 'DeviceRGB' || name === 'RGB' ? 'rgb' : name === 'DeviceGray' || name === 'G' ? 'gray' : null;
    const a = look(v);
    if (!(a instanceof PDFArray) || !a.size()) return null;
    const family = nameOf(a.get(0));
    if (family === 'CalRGB') return 'rgb';
    if (family === 'CalGray') return 'gray';
    if (family === 'ICCBased') {
      const s = look(a.get(1));
      const n = s instanceof PDFStream ? look(s.dict.get(N('N'))) : null;
      return n instanceof PDFNumber ? (n.asNumber() === 3 ? 'rgb' : n.asNumber() === 1 ? 'gray' : null) : null;
    }
    return null;
  }
  const deviceSpace = (mode) => N(mode === 'gray' ? 'DeviceGray' : 'DeviceCMYK');

  // Stream bytes, if unfiltered or plain Flate; else null.
  function streamBytes(s) {
    if (!(s instanceof PDFRawStream)) return null;
    const f = look(s.dict.get(N('Filter')));
    const filters = f === undefined ? [] : f instanceof PDFArray ? f.asArray().map(nameOf) : [nameOf(f)];
    if (s.dict.get(N('DecodeParms')) || filters.length > 1) return null;
    if (!filters.length) return Buffer.from(s.contents);
    if (filters[0] !== 'FlateDecode') return null;
    return zlib.inflateSync(Buffer.from(s.contents));
  }
  // A copy of stream s holding new bytes (Flate-compressed) and dict changes.
  function newStream(s, bytes, changes = {}) {
    const data = zlib.deflateSync(bytes);
    const dict = withEntries(s.dict, { ...changes, Filter: N('FlateDecode'), DecodeParms: undefined, DL: undefined });
    const d = dict === s.dict ? dict.clone(ctx) : dict;
    d.set(N('Length'), PDFNumber.of(data.length));
    return PDFRawStream.of(d, data);
  }

  // ---- functions (strict: a shading only changes if its function did)
  function fnConvert(v, from, mode) {
    if (from === 'gray' && mode === 'gray') return v;
    return via(v, 'fn-' + from, mode, (f) => {
      const dict = f instanceof PDFStream ? f.dict : f;
      if (!(dict instanceof PDFDict)) throw new Error('not a function');
      const type = look(dict.get(N('FunctionType')));
      const t = type instanceof PDFNumber ? type.asNumber() : -1;
      const nIn = from === 'rgb' ? 3 : 1, nOut = mode === 'gray' ? 1 : 4;
      const range = dict.get(N('Range')) ? unit(nOut) : undefined;
      if (t === 2) {
        const c0 = dict.get(N('C0')) ? numbers(dict.get(N('C0'))) : [0];
        const c1 = dict.get(N('C1')) ? numbers(dict.get(N('C1'))) : [1];
        if (!c0 || !c1 || c0.length !== nIn || c1.length !== nIn) throw new Error('bad C0/C1');
        return withEntries(dict, { C0: numArray(conv(from, mode, c0)), C1: numArray(conv(from, mode, c1)), Range: range });
      }
      if (t === 3) {
        const fns = look(dict.get(N('Functions')));
        if (!(fns instanceof PDFArray)) throw new Error('bad Functions');
        return withEntries(dict, { Functions: ctx.obj(fns.asArray().map((x) => fnConvert(x, from, mode))), Range: range });
      }
      if (t === 0) return sampled(f, from, mode, nIn, nOut);
      if (t === 4) return postscript(f, from, mode, nOut);
      throw new Error('unknown function type');
    }, true);
  }
  // Type 0: convert every sample.
  function sampled(s, from, mode, nIn, nOut) {
    const bytes = streamBytes(s);
    if (!bytes) throw new Error('unreadable samples');
    const d = s.dict, size = numbers(d.get(N('Size'))), bps = look(d.get(N('BitsPerSample')))?.asNumber?.();
    const rng = numbers(d.get(N('Range'))), dec = d.get(N('Decode')) ? numbers(d.get(N('Decode'))) : rng;
    if (!size || !rng || !dec || rng.length !== nIn * 2 || dec.length !== nIn * 2 || ![1, 2, 4, 8, 12, 16, 24, 32].includes(bps)) throw new Error('bad sampled function');
    const count = size.reduce((a, b) => a * b, 1);
    if (!(count > 0) || count * nIn * bps > bytes.length * 8 || count > 1 << 24) throw new Error('bad sample count');
    const max = 2 ** bps - 1, outBps = bps <= 8 ? 8 : 16, outMax = 2 ** outBps - 1;
    const out = Buffer.alloc(count * nOut * (outBps / 8));
    let bit = 0, o = 0;
    const read = () => {
      let v = 0;
      for (let b = 0; b < bps; b++, bit++) v = v * 2 + ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
      return v;
    };
    for (let j = 0; j < count; j++) {
      const c = [];
      for (let ch = 0; ch < nIn; ch++) {
        const x = dec[ch * 2] + (read() * (dec[ch * 2 + 1] - dec[ch * 2])) / max;
        c.push(Math.min(Math.max(x, rng[ch * 2]), rng[ch * 2 + 1]));
      }
      for (const x of conv(from, mode, c)) {
        const q = Math.round(clamp01(x) * outMax);
        if (outBps === 8) out[o++] = q; else { out.writeUInt16BE(q, o); o += 2; }
      }
    }
    return newStream(s, out, { BitsPerSample: PDFNumber.of(outBps), Range: unit(nOut), Decode: unit(nOut) });
  }
  // Type 4: append the conversion to the program. The stop colours are
  // buried in the code, so these come out by the formula, not the table.
  function postscript(s, from, mode, nOut) {
    const bytes = streamBytes(s);
    if (!bytes) throw new Error('unreadable program');
    const text = bytes.toString('latin1'), a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('bad program');
    const tail = from === 'gray'
      ? '1 exch sub 0 0 0 4 -1 roll'
      : mode === 'gray'
        ? '.11 mul exch .59 mul add exch .3 mul add'
        // r g b -> m = max; k = 1 - m; c = (m - r) / m ...; black if m <= 0
        : '3 copy 2 copy lt {exch} if pop 2 copy lt {exch} if pop dup 0 le {pop pop pop pop 0 0 0 1} {4 1 roll 3 index 3 index sub 4 index div 4 index 3 index sub 5 index div 5 index 3 index sub 6 index div 1 7 index sub 8 4 roll pop pop pop pop} ifelse';
    return newStream(s, Buffer.from(`{${text.slice(a + 1, b)}\n${tail}\n}`, 'latin1'), { Range: unit(nOut) });
  }

  // ---- shadings, patterns, forms
  function shading(v, mode) {
    return via(v, 'shading', mode, (sh) => {
      const dict = sh instanceof PDFStream ? sh.dict : sh;
      if (!(dict instanceof PDFDict)) return sh;
      const from = spaceKind(dict.get(N('ColorSpace')));
      if (!from || (from === 'gray' && mode === 'gray') || !dict.get(N('Function'))) return sh; // mesh colours in the data: left as they are
      const changes = { ColorSpace: deviceSpace(mode), Function: fnConvert(dict.get(N('Function')), from, mode) };
      const bg = dict.get(N('Background')) && numbers(dict.get(N('Background')));
      if (bg) changes.Background = numArray(conv(from, mode, bg));
      if (sh instanceof PDFStream) {
        const nd = withEntries(dict, changes);
        return nd === dict ? sh : PDFRawStream.of(nd, sh.contents);
      }
      return withEntries(dict, changes);
    });
  }
  function group(v, mode) {
    return via(v, 'group', mode, (g) => {
      if (!(g instanceof PDFDict) || nameOf(g.get(N('S'))) !== 'Transparency' || !spaceKind(g.get(N('CS')))) return g;
      return withEntries(g, { CS: deviceSpace(mode) });
    });
  }
  // A content-carrying stream (form, tiling pattern, glyph): its operators,
  // resources and transparency group.
  function contentStream(s, mode, inherited) {
    if (!(s instanceof PDFRawStream)) return s;
    const own = s.dict.get(N('Resources'));
    const res = own || inherited;
    const changes = {};
    if (own) changes.Resources = resources(own, mode);
    if (s.dict.get(N('Group'))) changes.Group = group(s.dict.get(N('Group')), mode);
    let text = null, src = null;
    try {
      const bytes = streamBytes(s);
      if (bytes) text = rewriteContent(src = bytes.toString('latin1'), mode, conv, spaceResolver(res));
    } catch { text = null; }
    if (text === null || text === src) {
      const nd = withEntries(s.dict, changes);
      return nd === s.dict ? s : PDFRawStream.of(nd, s.contents);
    }
    return newStream(s, Buffer.from(text, 'latin1'), changes);
  }
  function spaceResolver(res) {
    const spaces = look(look(res)?.get?.(N('ColorSpace')));
    return (name) => {
      if (name === 'DeviceRGB') return 'rgb';
      if (name === 'DeviceGray') return 'gray';
      if (name === 'DeviceCMYK' || name === 'Pattern') return null;
      return spaces instanceof PDFDict && spaces.get(N(name)) ? spaceKind(spaces.get(N(name))) : null;
    };
  }
  function xobject(v, mode) {
    return via(v, 'xobject', mode, (x) => (x instanceof PDFStream && nameOf(x.dict.get(N('Subtype'))) === 'Form' ? contentStream(x, mode) : x));
  }
  function pattern(v, mode) {
    return via(v, 'pattern', mode, (p) => {
      const dict = p instanceof PDFStream ? p.dict : p;
      const type = look(dict?.get?.(N('PatternType')))?.asNumber?.();
      if (type === 1 && p instanceof PDFStream) return look(dict.get(N('PaintType')))?.asNumber?.() === 2 ? p : contentStream(p, mode);
      if (type === 2 && dict instanceof PDFDict) {
        const changes = { Shading: shading(dict.get(N('Shading')), mode) };
        if (dict.get(N('ExtGState'))) changes.ExtGState = extGState(dict.get(N('ExtGState')), mode);
        return withEntries(dict, changes);
      }
      return p;
    });
  }
  // Soft masks are drawn in grey (see the top of the file).
  function extGState(v, mode) {
    return via(v, 'gs', mode, (gs) => {
      if (!(gs instanceof PDFDict)) return gs;
      const sm = look(gs.get(N('SMask')));
      if (!(sm instanceof PDFDict) || !sm.get(N('G'))) return gs;
      const changes = { G: xobject(sm.get(N('G')), 'gray') };
      const bc = sm.get(N('BC')) && numbers(sm.get(N('BC')));
      if (bc && bc.length === 3) changes.BC = numArray(conv('rgb', 'gray', bc));
      const nsm = withEntries(sm, changes);
      return nsm === sm ? gs : withEntries(gs, { SMask: gs.get(N('SMask')) instanceof PDFRef ? ctx.register(nsm) : nsm });
    });
  }
  function font(v, mode) {
    return via(v, 'font', mode, (f) => {
      if (!(f instanceof PDFDict) || nameOf(f.get(N('Subtype'))) !== 'Type3') return f;
      const res = f.get(N('Resources'));
      const changes = { CharProcs: mapDict(f.get(N('CharProcs')), 'charprocs', mode, (g) => via(g, 'glyph', mode, (s) => contentStream(s, mode, res))) };
      if (res) changes.Resources = resources(res, mode);
      return withEntries(f, changes);
    });
  }
  function resources(v, mode) {
    return via(v, 'res', mode, (r) => {
      if (!(r instanceof PDFDict)) return r;
      const changes = {}, sub = (key, fn) => { if (r.get(N(key))) changes[key] = mapDict(r.get(N(key)), key, mode, (x) => fn(x, mode)); };
      sub('XObject', xobject);
      sub('Pattern', pattern);
      sub('Shading', shading);
      sub('ExtGState', extGState);
      sub('Font', font);
      return withEntries(r, changes);
    });
  }

  for (const page of pdf.getPages()) {
    const node = page.node;
    try {
      const res = node.Resources();
      if (res) node.set(N('Resources'), resources(node.get(N('Resources')) || res, 'cmyk'));
      if (node.get(N('Group'))) node.set(N('Group'), group(node.get(N('Group')), 'cmyk'));
      // Several content streams are joined into one: an operator may sit in
      // a different stream from its operands.
      const contents = look(node.get(N('Contents')));
      const parts = contents instanceof PDFArray ? contents.asArray().map(look) : [contents];
      if (!parts.length || !parts.every((s) => s instanceof PDFRawStream)) continue;
      const bytes = parts.map(streamBytes);
      if (bytes.some((b) => !b)) continue;
      const joined = parts.length === 1 ? parts[0] : PDFRawStream.of(ctx.obj({}), Buffer.concat(bytes.flatMap((b) => [b, Buffer.from('\n')])));
      const done = contentStream(joined, 'cmyk', res);
      if (done !== parts[0]) node.set(N('Contents'), ctx.register(done));
    } catch { /* this page stays as it was */ }
  }
  try { dropUnused(ctx); } catch { /* the originals stay; harmless */ }
}

// Deletes objects nothing points to any more (the RGB originals).
function dropUnused(ctx) {
  const seen = new Set(), todo = [];
  const visit = (v) => {
    if (v instanceof PDFRef) {
      if (seen.has(v.tag)) return;
      seen.add(v.tag);
      todo.push(ctx.lookup(v));
    } else todo.push(v);
  };
  const t = ctx.trailerInfo;
  [t.Root, t.Info, t.Encrypt, t.ID].forEach((v) => v && visit(v));
  while (todo.length) {
    const v = todo.pop();
    if (v instanceof PDFStream) visit(v.dict);
    else if (v instanceof PDFDict) for (const [, x] of v.entries()) visit(x);
    else if (v instanceof PDFArray) for (const x of v.asArray()) visit(x);
  }
  if (!t.Root) return;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) ctx.delete(ref);
}

// bytes: a PDF. Resolves the CMYK PDF's bytes; returns the input unchanged
// if pdf-lib can't read it.
async function toCmyk(bytes, { inks, registration } = {}) {
  let pdf;
  try { pdf = await PDFDocument.load(bytes, { updateMetadata: false }); } catch { return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); }
  cmykDocument(pdf, { inks, registration });
  return pdf.save({ useObjectStreams: false });
}

module.exports = { toCmyk, cmykDocument, rgbToCmyk };
