// Live type. A text object keeps its wording and font in obj.text and
// its outlines in obj.nodes, so everything else can treat it as a path.
// Text has its own coordinate space, which text.m maps onto the canvas. For
// point type the origin is the start of the first baseline; for area type
// (text.w > 0, the width to wrap at) it is the top left corner of the block.
// text.h, if set, is how tall that box is: lines past its foot aren't shown.
// Without it the box is as tall as its lines.
// text.path ({ nodes, closed }) sets the type along a path and text.area
// ([{ nodes }]) fills a shape with it, both in the text's own space.
// text.vertical stacks the letters downwards in columns that run right to
// left: the origin is then the top of the first column, w a column's height.
// indentLeft, indentRight, indentFirst, spaceBefore and spaceAfter space the
// paragraphs of lines across (not type on a path or vertical type), and so do
// tab stops (text.tabs, tab-stops.js): a tab jumps to the next one.
// A page number marker (PAGE_MARK) is one character of the wording that is set
// as text.page, the number of the page it is on; PAGES_MARK likewise as
// text.pages, how many pages there are. boards.js keeps both up to date.

import { ed, changed, checkpoint, selectedObjects, flash, onTypeBounds } from './editor.js';
import { findObject } from './doc.js';
import { node, setSubpaths, mapNodes, applyMatrix, invert, isStraight, flatten, bounds, unionBounds, showPoint } from './geometry.js';
import { fontsFor, fontStyles } from './fonts.js';
import { runsOf, runStyle, styleAll, styleRange, PAINT_KEYS } from './runs.js';
import { substitute } from './ot-features.js';
import { tabWidth } from './tab-stops.js';
import { freeSpans } from './obstacles.js';
import { textObstacles } from './registry.js';

export const AUTO_LEADING = 1.2;
export const PAGE_MARK = '\uFFFC', PAGES_MARK = '\uFFFB';

// Settings for new text, kept up to date with the last ones chosen.
export const typeStyle = { family: 'Arial', style: 'Regular', size: 12, leading: 0, tracking: 0, align: 'left' };

// Glyph outline commands as subpaths. Quadratic curves become cubic ones.
function glyphSubpaths(commands) {
  const subs = [];
  let nodes = null;
  const last = () => nodes[nodes.length - 1];
  const curve = (x1, y1, x2, y2, x, y) => {
    const p = last();
    p.ox = x1;
    p.oy = y1;
    nodes.push({ x, y, ix: x2, iy: y2, ox: x, oy: y });
  };
  for (const c of commands) {
    if (c.type === 'M') {
      nodes = [node(c.x, c.y)];
      subs.push({ nodes, closed: true });
    } else if (c.type === 'L') nodes.push(node(c.x, c.y));
    else if (c.type === 'C') curve(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Q') {
      const p = last();
      curve(p.x + (c.x1 - p.x) * (2 / 3), p.y + (c.y1 - p.y) * (2 / 3), c.x + (c.x1 - c.x) * (2 / 3), c.y + (c.y1 - c.y) * (2 / 3), c.x, c.y);
    }
  }
  for (const s of subs) {
    // The point that repeats the start only closes the outline.
    const a = s.nodes[0], z = s.nodes[s.nodes.length - 1];
    if (s.nodes.length > 1 && Math.hypot(a.x - z.x, a.y - z.y) < 1e-6) {
      if (!isStraight(s.nodes[s.nodes.length - 2], z)) { a.ix = z.ix; a.iy = z.iy; }
      s.nodes.pop();
    }
  }
  return subs.filter((s) => s.nodes.length > 1);
}

// A character's entry with its glyph and how far it moves the pen.
function measured(c, glyph) {
  const { font, look } = c;
  const shaped = glyph && font.variation ? font.variation.getTransform(glyph) : glyph;
  const wide = glyph && !c.blank ? ((shaped.advanceWidth || 0) / font.unitsPerEm) * look.size * look.hs : 0;
  return { ...c, glyph, wide, advance: glyph && !c.blank ? wide + look.space + look.kx : 0 };
}

// A run's character entries with OpenType features applied. A ligature's
// glyph goes on its first character and the others are blank (still there
// for the caret, drawing nothing); the later glyphs of one character are
// `more`, as a page number's later digits are.
function withFeatures(list, tags) {
  const out = [];
  for (let i = 0; i < list.length;) {
    const font = list[i].font;
    let j = i;
    while (j < list.length && list[j].glyph && list[j].font === font) j++;
    if (j === i) { out.push(list[i++]); continue; }
    const seg = list.slice(i, j);
    for (const { g, from, n } of substitute(font, seg.map((c) => c.glyph.index), tags)) {
      const glyph = font.glyphs.get(g) || seg[from].glyph;
      if (!n) { out.push(measured({ ...seg[from], len: 0, more: true }, glyph)); continue; }
      out.push(measured({ ...seg[from], blank: false }, glyph));
      for (let k = from + 1; k < from + n; k++) out.push(measured({ ...seg[k], blank: true }, glyph));
    }
    i = j;
  }
  return out;
}

// Sets text in its own space. Returns the outlines, how many contours each
// glyph has, and the lines: { start, end, y, xs, ascent, descent, map } where
// xs[i] is how far along the line the caret before character start + i is,
// and map(along, off) gives the point that far along and off below the
// baseline. sets holds the fonts for each 'family|style' in the text.
// Three things change how the lines run: text.path (type on a path),
// text.area (type that fills a shape) and text.vertical (letters stacked
// downwards, lines running right to left).
// obstacles (obstacles.js) push lines of area type and boxed type aside.
function layout(text, sets, obstacles = []) {
  // Boxed type with something in its way is set as type in a shape: a box
  // as tall as it needs.
  if (obstacles.length && !text.area && !text.path && !text.vertical && text.w > 0) {
    text = { ...text, area: [{ nodes: [node(0, 0), node(text.w, 0), node(text.w, text.h || 1e5), node(0, text.h || 1e5)], closed: true }] };
  }
  // Measure every character, kerned against the next. Each run has a look:
  // { size, shift, space (tracking), fonts, ascent, descent, contours }.
  const chars = [];   // { c, at, len, look, glyph, font, advance, wide }
  let at = 0;
  const looks = runsOf(text).map((run) => {
    const t = { ...text, ...run }, { size } = t, fonts = sets.get(fontKey(t)), [main] = fonts;
    const look = {
      size, shift: t.shift || 0, space: (t.tracking / 1000) * size, contours: 0,
      ascent: (main.ascender / main.unitsPerEm) * size, descent: (-main.descender / main.unitsPerEm) * size,
      // Touch Type: turned, stretched and nudged letters.
      rot: t.rot || 0, hs: t.hs || 1, vs: t.vs || 1, kx: t.kx || 0,
    };
    const first = chars.length;
    for (const c of text.content.slice(at, at + run.n)) {
      // A marker is set as the number it stands for. The caret treats the
      // whole number as the one character it is.
      const shown = c === PAGE_MARK ? text.page || '#' : c === PAGES_MARK ? text.pages || '#' : c;
      let lead = true;
      for (const s of shown) {
        const font = fonts.find((f) => f.charToGlyphIndex(s) > 0) || main;
        // A tab is set as a space until the line it is on says how wide it is.
        const glyph = s === '\n' ? null : font.charToGlyph(s === '\t' ? ' ' : s);
        chars.push(measured({ c: s, at, len: lead ? c.length : 0, more: !lead, look, font, ...(s === '\t' && { tab: true }) }, glyph));
        lead = false;
      }
      at += c.length;
    }
    // OpenType features (ot-features.js), on each stretch set in one font.
    if (t.ot && !text.vertical) chars.splice(first, chars.length - first, ...withFeatures(chars.slice(first), t.ot));
    return look;
  });
  if (!text.vertical) {
    for (let i = 0; i + 1 < chars.length; i++) {
      // A ligature kerns once, from its first character.
      if (chars[i].blank) continue;
      let j = i + 1;
      while (chars[j]?.blank) j++;
      const a = chars[i], b = chars[j] || {}, { size } = a.look;
      if (a.glyph && b.glyph && a.font === b.font && size === b.look.size) a.advance += (a.font.getKerningValue(a.glyph, b.glyph) / a.font.unitsPerEm) * size;
    }
  }

  const subs = [], glyphs = [], lines = [];
  // The box round each letter that was set, by where it is in the wording:
  // { len, pts (top left, top right, bottom right, bottom left), angle }.
  const cells = new Map();
  // The outline of one character with its own origin at (0, 0), which place
  // then puts on the page. Turned and stretched letters are worked here.
  const draw = (c, ox, oy, place) => {
    const { look } = c;
    let outline = c.blank ? [] : glyphSubpaths(c.glyph.getPath(0, 0, look.size, {}, c.font).commands);
    const cos = Math.cos(look.rot * Math.PI / 180), sin = Math.sin(look.rot * Math.PI / 180);
    const mid = c.wide / 2, lift = -look.size * 0.3 * look.vs;
    const shape = (x, y) => {
      x *= look.hs; y *= look.vs;
      if (look.rot) [x, y] = [mid + (x - mid) * cos - (y - lift) * sin, lift + (x - mid) * sin + (y - lift) * cos];
      return place(x + ox, y + oy - look.shift);
    };
    outline = outline.map((s) => ({ ...s, nodes: mapNodes(s.nodes, shape) }));
    const right = c.wide / look.hs, [bx, by] = place(ox, oy), [ux, uy] = place(ox + 1, oy);
    if (!c.more) cells.set(c.at, {
      len: c.len, angle: Math.atan2(uy - by, ux - bx),
      pts: [[0, -look.ascent], [right, -look.ascent], [right, look.descent], [0, look.descent]].map(([x, y]) => shape(x, y)),
    });
    else if (cells.has(c.at)) {
      // The later digits of a page number widen the box of the first.
      const cell = cells.get(c.at);
      cell.pts[1] = shape(right, -look.ascent);
      cell.pts[2] = shape(right, look.descent);
    }
    look.contours += outline.length;
    subs.push(...outline);
    if (outline.length) glyphs.push(outline.length);
  };
  // stop: the first character that wasn't set (type in a shape that is full).
  let stop = text.content.length;
  const done = () => ({ subs, glyphs, lines, cells, stop, contours: looks.map((l) => l.contours) });
  const lastLook = looks[looks.length - 1];
  const leadOf = (look) => text.leading || look.size * AUTO_LEADING;

  // ---- type on a path: one line that follows it
  if (text.path) {
    // The type starts where the path was clicked. A closed path goes all the
    // way round from there; an open one stops at its end.
    const track = trackOf(text.path), round = !!text.path.closed, whole = track.length || 1;
    const begin = Math.max(0, Math.min(track.length, text.path.start || 0));
    const steps = chars.map((c) => (text.vertical ? (c.glyph ? c.look.size + c.look.space : 0) : c.advance));
    const total = steps.reduce((a, b) => a + b, 0), room = round ? track.length : track.length - begin;
    const lead = begin + (text.align === 'center' ? (room - total) / 2 : text.align === 'right' ? room - total : 0);
    const wrap = (s) => (round ? ((s % whole) + whole) % whole : Math.max(0, Math.min(track.length, s)));
    const line = { start: 0, end: text.content.length, y: 0, xs: [], ascent: lastLook.ascent, descent: lastLook.descent };
    let x = 0;
    chars.forEach((c, i) => {
      for (let k = 0; k < c.len; k++) line.xs.push(x);
      const mid = x + lead + (text.vertical ? c.look.size / 2 : c.look.kx + c.wide / 2);
      if (c.glyph && (round ? x + steps[i] <= track.length + 0.01 : mid >= -0.01 && mid <= track.length + 0.01)) {
        const p = track.at(wrap(mid)), a = text.vertical ? p.angle - Math.PI / 2 : p.angle, cos = Math.cos(a), sin = Math.sin(a);
        // Vertical letters sit with the middle of their em on the path.
        const ox = -c.wide / 2, oy = text.vertical ? c.look.size * (c.look.ascent / (c.look.ascent + c.look.descent)) - c.look.size / 2 : 0;
        draw(c, ox, oy, (gx, gy) => [p.x + gx * cos - gy * sin, p.y + gx * sin + gy * cos]);
      }
      x += steps[i];
    });
    line.xs.push(x);
    if (text.vertical) line.ascent = line.descent = lastLook.size / 2;
    line.curved = true;
    line.map = (along, off) => {
      const p = track.at(wrap(along + lead));
      return [p.x - Math.sin(p.angle) * off, p.y + Math.cos(p.angle) * off];
    };
    line.along = (px, py) => (round ? wrap(track.nearest(px, py) - lead) : track.nearest(px, py) - lead);
    lines.push(line);
    return done();
  }

  // ---- vertical type: columns of upright letters, right to left
  if (text.vertical) {
    const spans = text.area ? spansOf(text.area, true) : null;
    const columns = [];
    let i = 0, colX = null;
    for (;;) {
      const look = chars[i]?.look || lastLook;
      // Point type hangs from the middle of its first column; a box or shape
      // fills from its right edge.
      if (colX === null) colX = spans ? spans.far - look.size / 2 : text.w ? -look.size / 2 : 0;
      else colX -= leadOf(look);
      let span = spans ? null : { from: 0, room: text.w || Infinity };
      for (let tries = 0; spans && tries < 400 && colX + look.size / 2 > spans.near; tries++) {
        span = spans.at(colX - look.size / 2, colX + look.size / 2);
        if (span && span.room >= look.size) break;
        span = null;
        colX -= look.size * 0.25;
      }
      if (!span) break;
      const col = { chars: [], x: colX, from: span.from, start: chars[i]?.at ?? text.content.length };
      let used = 0, ended = false;
      while (i < chars.length) {
        const c = chars[i];
        if (c.c === '\n') { i++; ended = true; col.end = c.at; break; }
        const step = c.look.size + c.look.space;
        if (col.chars.length && used + c.look.size > span.room + 0.01) break;
        col.chars.push(c);
        used += step;
        i++;
      }
      col.end ??= i < chars.length ? chars[i].at : text.content.length;
      // Centred and bottom-aligned columns, as lines across are.
      const room = Number.isFinite(span.room) ? span.room : 0, total = used - (col.chars[col.chars.length - 1]?.look.space || 0);
      col.from += text.align === 'center' ? (room - total) / 2 : text.align === 'right' ? room - total : 0;
      columns.push(col);
      if (i >= chars.length && !ended) break;
    }
    if (i < chars.length) stop = chars[i].at;
    for (const col of columns) {
      const size = col.chars.length ? Math.max(...col.chars.map((c) => c.look.size)) : lastLook.size;
      const line = { start: col.start, end: col.end, y: col.x, xs: [], ascent: size / 2, descent: size / 2 };
      let t = col.from;
      for (const c of col.chars) {
        for (let k = 0; k < c.len; k++) line.xs.push(t);
        const base = t + c.look.size * (c.look.ascent / (c.look.ascent + c.look.descent));
        draw(c, col.x - c.wide / 2 + c.look.kx, base, (gx, gy) => [gx, gy]);
        t += c.look.size + c.look.space;
      }
      line.xs.push(t);
      line.map = (along, off) => [col.x + off, along];
      line.along = (px, py) => py;
      lines.push(line);
    }
    const l = done();
    l.lineAt = (px) => lines.reduce((best, n) => (Math.abs(n.y - px) < Math.abs(best.y - px) ? n : best), lines[0]);
    return l;
  }

  // ---- lines across. Break at returns, and at spaces when there is a width
  // to fill: text.w for a box, or what the shape in text.area leaves each line.
  const { align, w } = text;
  const rows = [];
  // Paragraphs' indents (the first line's on top of the left one) and the
  // space between them.
  const indent = (para) => (text.indentLeft || 0) + (para ? text.indentFirst || 0 : 0);
  const gap = (text.spaceBefore || 0) + (text.spaceAfter || 0);
  let tabOrigin = 0;   // where tab stops are measured from: the left of the type
  if (text.area) {
    const spans = spansOf(text.area, false);
    tabOrigin = spans.left;
    let i = 0, y = null, para = true;
    for (;;) {
      const look = chars[i]?.look || lastLook;
      y = y === null ? spans.near + look.ascent : y + leadOf(look) + (para ? gap : 0);
      // Slide down to where the shape has room for a letter. Something in
      // the way may leave a line more than one stretch: they fill left to right.
      let segs = null;
      for (let tries = 0; tries < 400 && y - look.ascent < spans.far; tries++) {
        segs = spans.all(y - look.ascent, y + look.descent, obstacles).filter((sp) => sp.room >= look.size);
        if (segs.length) break;
        segs = null;
        y += look.size * 0.25;
      }
      // Type that doesn't fit the shape isn't shown, as in Illustrator.
      if (!segs) break;
      const widest = segs.reduce((a, b) => (b.room > a.room ? b : a));
      let ended = false;
      for (const [k, span] of segs.entries()) {
        const ind = k ? 0 : indent(para);
        const room = Math.max(0, span.room - ind - (k === segs.length - 1 ? text.indentRight || 0 : 0));
        const row = { chars: [], look, y, x0: span.from + ind, w: room, last: false, para: para && !k };
        let width = 0, space = -1, split = false;
        while (i < chars.length) {
          const c = chars[i];
          if (c.c === '\n') { i++; ended = true; row.end = c.at; break; }
          if (row.chars.length && width + c.advance - c.look.space > room + 0.01 && c.c !== ' ') {
            if (space >= 0) {
              i -= row.chars.length - (space + 1);
              row.chars.length = space + 1;
            } else split = true;
            break;
          }
          if (c.c === ' ') space = row.chars.length;
          row.chars.push(c);
          width += c.advance;
          i++;
        }
        // A word too long for a stretch beside the widest waits for the next.
        if (split && span !== widest) { i -= row.chars.length; continue; }
        row.last = ended || i >= chars.length;
        row.end ??= i < chars.length ? chars[i].at : text.content.length;
        rows.push(row);
        if (ended || i >= chars.length) break;
      }
      para = ended;
      if (i >= chars.length && !ended) break;
    }
    if (i < chars.length) stop = chars[i].at;
    if (!rows.length) rows.push({ chars: [], look: lastLook, y: spans.near + lastLook.ascent, x0: 0, w: 0, last: true, end: text.content.length });
  } else {
    let row = [], width = 0, space = -1, para = true;
    // look: what an empty line takes its height from.
    const close = (end, last, look) => { rows.push({ chars: row, end, last, look, para }); row = []; width = 0; space = -1; para = !!last; };
    for (const ch of chars) {
      if (ch.c === '\n') { close(ch.at, true, ch.look); continue; }
      if (w && row.length && width + ch.advance - ch.look.space > w - indent(para) - (text.indentRight || 0) + 0.01 && ch.c !== ' ') {
        const rest = space >= 0 ? row.splice(space + 1) : [];
        const next = rest.length ? rest[0].at : ch.at;
        close(next);
        row = rest;
        width = rest.reduce((sum, r) => sum + r.advance, 0);
      }
      if (ch.c === ' ') space = row.length;
      row.push(ch);
      width += ch.advance;
    }
    close(text.content.length, true, lastLook);
  }

  // A tab's leader, repeated across its gap on a grid from the left of the
  // type, so leaders on different lines line up.
  const leaderIn = (c, x0, y) => {
    const seq = [...c.leader].map((s) => measured({ ...c, c: s, more: true, tab: false, blank: false }, c.font.charToGlyph(s)));
    const unit = seq.reduce((a, g) => a + g.wide, 0);
    if (unit < 0.01) return;
    for (let p = tabOrigin + Math.ceil((x0 - tabOrigin) / unit - 0.001) * unit; p + unit <= x0 + c.advance + 0.01; p += unit) {
      let q = p;
      for (const g of seq) { draw(g, q, y, (gx, gy) => [gx, gy]); q += g.wide; }
    }
  };
  let start = 0, y = 0;
  const tall = w && !text.area && text.h > 0 ? text.h : Infinity;   // a box's own height
  for (const [k, { chars: list, end, last, look, para, ...own }] of rows.entries()) {
    // A line is as tall as the largest type in it.
    const used = list.length ? [...new Set(list.map((c) => c.look))] : [look];
    const most = (key) => Math.max(...used.map((u) => u[key]));
    const ascent = most('ascent'), descent = most('descent');
    // The room this line has: a shape gives each line its own.
    const ind = own.x0 === undefined ? indent(para) : 0;
    const room = own.w ?? (w ? Math.max(0, w - ind - (text.indentRight || 0)) : 0), left = own.x0 ?? ind;
    // Tabs jump to their stops (tab-stops.js), as if the line were set from the left.
    if (list.some((c) => c.tab)) {
      let px = left - tabOrigin;
      list.forEach((c, j) => {
        if (c.tab) {
          const seg = (stop) => {
            let width = 0, before = null;
            for (let n = j + 1; n < list.length && !list[n].tab; n++) {
              if (before === null && stop.on && list[n].c === stop.on) before = width;
              width += list[n].advance;
            }
            return { width, before };
          };
          const { width, stop } = tabWidth(text.tabs, px, seg);
          c.advance = width;
          c.leader = stop.leader;
        }
        px += c.advance;
      });
    }
    if (own.y !== undefined) y = own.y;
    else if (k) y += (text.leading || most('size') * AUTO_LEADING) + (para ? gap : 0);
    else if (w) y = ascent;
    // Past the foot of the box: this line and the rest don't fit.
    if (y + descent > tall + 0.01) {
      stop = list.length ? list[0].at : start;
      if (!k) lines.push({ start: 0, end: 0, y, xs: [left], ascent, descent, map: (along, off) => [along, ascent + off] });
      break;
    }
    const trailing = list.length && list[list.length - 1].c === ' ' && room ? list[list.length - 1].advance : 0;
    const total = list.reduce((sum, c) => sum + c.advance, 0) - trailing - (list.length ? list[list.length - 1].look.space : 0);
    let x = left + (align === 'center' ? (room - total) / 2 : align === 'right' ? room - total : 0);
    // Justified lines widen their spaces; a paragraph's last line only when asked.
    const gaps = list.filter((c, i) => c.c === ' ' && i < list.length - 1).length;
    const extra = room && gaps && total < room && (align === 'justify-all' || (align === 'justify' && !last)) ? (room - total) / gaps : 0;
    const from = list.length ? list[0].at : start;
    const lineY = y;
    const line = { start: from, end, y, xs: [], ascent, descent, map: (along, off) => [along, lineY + off] };
    for (const [at, c] of list.entries()) {
      for (let i = 0; i < c.len; i++) line.xs.push(x);
      draw(c, x + c.look.kx, y, (gx, gy) => [gx, gy]);
      if (c.leader && c.advance > 0) leaderIn(c, x, y);
      x += c.advance + (c.c === ' ' && at < list.length - 1 ? extra : 0);
    }
    line.xs.push(x);
    lines.push(line);
    start = end + 1;
  }
  const l = done();
  // Lines that share a row: the one nearest across.
  if (obstacles.length) {
    l.lineAt = (px, py) => {
      const row = (lines.find((n) => py <= n.y + n.descent) || lines[lines.length - 1]).y;
      const off = (n) => Math.max(0, n.xs[0] - px, px - n.xs[n.xs.length - 1]);
      return lines.filter((n) => n.y === row).reduce((a, b) => (off(b) < off(a) ? b : a));
    };
  }
  return l;
}

// How far along a path (in the text's own space) the point nearest x, y is.
export const alongPath = (path, x, y) => trackOf(path).nearest(x, y);

// A path as a track to set type along: its length, the point and direction
// at(distance), and the distance nearest(x, y).
function trackOf(path) {
  const pts = flatten({ nodes: path.nodes, closed: !!path.closed }, 24);
  if (path.closed && pts.length) pts.push(pts[0]);
  const run = [0];
  for (let i = 1; i < pts.length; i++) run.push(run[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const length = run[run.length - 1] || 0;
  return {
    length,
    at(s) {
      if (pts.length < 2) return { x: pts[0]?.x || 0, y: pts[0]?.y || 0, angle: 0 };
      let lo = 1, hi = pts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (run[mid] < s) lo = mid + 1; else hi = mid;
      }
      const a = pts[lo - 1], b = pts[lo], seg = run[lo] - run[lo - 1] || 1, t = Math.max(0, Math.min(1, (s - run[lo - 1]) / seg));
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: Math.atan2(b.y - a.y, b.x - a.x) };
    },
    nearest(x, y) {
      let best = 0, least = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
        const d = Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
        if (d < least) { least = d; best = run[i - 1] + (run[i] - run[i - 1]) * t; }
      }
      return best;
    },
  };
}

// The room a shape (a list of { nodes }) leaves for a line of type. For lines
// across, at(top, bottom) gives { from, room }: the widest stretch that lies
// inside the shape all the way from top to bottom. `upright` swaps the axes,
// for the columns of vertical type. near and far are the shape's first and
// last edge in the direction the lines stack.
function spansOf(area, upright) {
  const polys = area.map((s) => flatten({ nodes: s.nodes, closed: true }, 12).map((p) => (upright ? [p.y, p.x] : [p.x, p.y])));
  let near = Infinity, far = -Infinity, left = Infinity;
  for (const poly of polys) for (const [u, v] of poly) { near = Math.min(near, v); far = Math.max(far, v); left = Math.min(left, u); }
  // The stretches of one scan line that are inside the shape.
  const inside = (v) => {
    const hits = [];
    for (const poly of polys) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [ax, ay] = poly[i], [bx, by] = poly[j];
        if ((ay > v) !== (by > v)) hits.push(ax + ((v - ay) / (by - ay)) * (bx - ax));
      }
    }
    hits.sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
    return out;
  };
  const both = (A, B) => A.flatMap(([a0, a1]) => B.map(([b0, b1]) => [Math.max(a0, b0), Math.min(a1, b1)])).filter(([a, b]) => b > a);
  return {
    near, far, left,
    at(top, bottom) {
      const kept = [top, (top + bottom) / 2, bottom].map(inside).reduce(both);
      if (!kept.length) return null;
      const [from, to] = kept.reduce((best, s) => (s[1] - s[0] > best[1] - best[0] ? s : best));
      return { from, room: to - from };
    },
    // Every stretch left once the obstacles are out of it, left to right;
    // with none, the widest, as at().
    all(top, bottom, obstacles) {
      if (!obstacles?.length) { const one = this.at(top, bottom); return one ? [one] : []; }
      const kept = freeSpans([top, (top + bottom) / 2, bottom].map(inside).reduce(both), obstacles, top, bottom);
      return kept.sort((a, b) => a[0] - b[0]).map(([from, to]) => ({ from, room: to - from }));
    },
  };
}

const layouts = new WeakMap();   // obj.text -> its layout, for the caret

// Remakes a text object's outlines. Its fonts have to be loaded already.
const fontCache = new Map();
const fontKey = (t) => `${t.family}|${t.style}`;

// The fonts already loaded for a text, by 'family|style', or null if some aren't.
function cachedFonts(text) {
  const keys = new Set(runsOf(text).map((r) => fontKey({ ...text, ...r })));
  return [...keys].every((k) => fontCache.has(k)) ? fontCache : null;
}

// Loads the fonts of every run. Returns the names of those not installed.
async function loadFonts(text) {
  const wanted = new Map();
  let at = 0;
  for (const r of runsOf(text)) {
    const t = { ...text, ...r }, key = fontKey(t);
    const w = wanted.get(key) || { family: t.family, style: t.style, content: '' };
    // Page number markers are set as digits, which any font has.
    w.content += text.content.slice(at, at += r.n).replace(/[\uFFFC\uFFFB]/g, '0');
    wanted.set(key, w);
  }
  const missing = [];
  for (const [key, t] of wanted) {
    const r = await fontsFor(t);
    if (r.missing) missing.push(t.family);
    else if (!(await fontStyles(t.family)).includes(t.style)) missing.push(`${t.family} ${t.style}`);
    if (r.fonts.length) fontCache.set(key, [...new Set([...r.fonts, ...(fontCache.get(key) || [])])]);
  }
  return missing;
}

// What extensions say is in the way of obj's lines (registry textObstacles).
function obstaclesOf(obj) {
  const t = obj.text, out = [];
  if (t.path || t.vertical || !(t.area || t.w > 0)) return out;
  for (const fn of textObstacles.values()) {
    try { out.push(...(fn(obj) || [])); } catch { /* an extension's mistake */ }
  }
  return out;
}

function setWith(obj, fonts) {
  const l = layout(obj.text, fonts, obstaclesOf(obj));
  const toCanvas = applyMatrix(obj.text.m);
  setSubpaths(obj, l.subs.map((s) => ({ nodes: mapNodes(s.nodes, toCanvas), closed: true })));
  obj.closed = true;
  obj.text = { ...obj.text, glyphs: l.glyphs };
  if (obj.text.runs) obj.text.runs = obj.text.runs.map((r, i) => ({ ...r, c: l.contours[i] }));
  layouts.set(obj.text, l);
}

// Loads what obj's text needs, then remakes its outlines. Returns false when
// its own font isn't installed; unless substitute is set it is then left as is.
export async function relayout(obj, substitute = false) {
  const missing = await loadFonts(obj.text);
  if (missing.length && !substitute) return false;
  // Undo may have replaced the object while the font was loading.
  const live = findObject(ed.doc, obj.id)?.obj || obj;
  const fonts = live.text && cachedFonts(live.text);
  if (!fonts) return false;
  setWith(live, fonts);
  changed();
  return true;
}

// The same without waiting, for use in the middle of a drag.
export function relayoutNow(obj, substitute = false) {
  const fonts = cachedFonts(obj.text);
  if (fonts) setWith(obj, fonts);
  else relayout(obj, substitute);
}

// Sets obj, which need not be in the document (a parent page's type as one
// page shows it). False if its fonts aren't loaded yet.
export function setTypeNow(obj) {
  const fonts = cachedFonts(obj.text);
  if (fonts) setWith(obj, fonts);
  return !!fonts;
}

// Where type in a shape stops: lays text out as if its wording began at
// character `from`, and gives the index of the first character that didn't
// fit (the wording's length when all of it did), or null while its fonts
// aren't loaded. Threaded text flows a story through frames with it. obj, if
// given, is the frame: what is in its way counts.
export function fitFrom(text, from = 0, obj = null) {
  let t = text;
  if (from > 0) {
    const runs = [];
    let at = 0;
    for (const r of runsOf(text)) {
      const s = Math.max(at, from), e = at + r.n;
      if (e > s) runs.push({ ...r, n: e - s });
      at = e;
    }
    t = { ...text, content: text.content.slice(from), runs: text.runs ? runs : undefined };
  }
  const fonts = cachedFonts(t);
  return fonts ? from + layout(t, fonts, obj ? obstaclesOf({ ...obj, text }) : []).stop : null;
}

export function layoutOf(obj) {
  const fonts = cachedFonts(obj.text);
  if (!layouts.has(obj.text) && fonts) layouts.set(obj.text, layout(obj.text, fonts, obstaclesOf(obj)));
  return layouts.get(obj.text) || null;
}

// ---------- text boxes ----------

// Type in a box or a shape, rather than from a point or along a path.
export const isFrame = (o) => !!(o?.text && !o.text.path && (o.text.area || o.text.w > 0));

// A box's height (a vertical one's width): its own, or that of its lines.
export function frameHeight(o) {
  const t = o.text;
  if (t.h > 0 && !t.vertical) return t.h;
  const l = layoutOf(o), n = l?.lines[l.lines.length - 1];
  return Math.max(t.size, !n ? 0 : t.vertical ? n.ascent - n.y : n.y + n.descent);
}

// The box or shape type is in, on the canvas: [{ nodes, closed }].
export function frameShapes(o) {
  const t = o.text, map = applyMatrix(t.m);
  if (t.area) return t.area.map((s) => ({ nodes: mapNodes(s.nodes, map), closed: true }));
  const h = frameHeight(o), [x0, x1, y1] = t.vertical ? [-h, 0, t.w] : [0, t.w, h];
  return [{ nodes: mapNodes([node(x0, 0), node(x1, 0), node(x1, y1), node(x0, y1)], map), closed: true }];
}

// The lines type stands on, as path data: what shows that it is selected.
// Null while its font isn't loaded.
const baselines = new WeakMap();   // a layout -> { m, d }
export function baselineD(o) {
  const l = layoutOf(o);
  if (!l || o.text.path) return null;
  const { m } = o.text, hit = baselines.get(l);
  if (hit?.m === m) return hit.d;
  const map = applyMatrix(m), at = (n, along) => map(...n.map(along, 0)).map((v) => Math.round(v * 1000) / 1000).join(' ');
  const d = l.lines.filter((n) => n.xs.length > 1).map((n) => `M${at(n, n.xs[0])}L${at(n, n.xs[n.xs.length - 1])}`).join('');
  baselines.set(l, { m, d });
  return d;
}

// Selected type is handled by its box, not by the ink of its letters.
onTypeBounds((o) => (isFrame(o) ? unionBounds(frameShapes(o).map(bounds)) : null));

// Resizes the box by fn, from the settings it had (from, frameHeight() then):
// its lines are set again and the letters keep their size. tall: its height
// changes too. False for type that can't be, a turned box say.
export function resizeFrame(o, from, height, fn, tall) {
  const t = from;
  if (!t || t.path || !(t.area || t.w > 0)) return false;
  let next;
  if (t.area) {
    const inv = invert(t.m);
    if (!inv) return false;
    const out = applyMatrix(t.m), back = applyMatrix(inv);
    const area = t.area.map((s) => ({ ...s, nodes: mapNodes(s.nodes, (x, y) => back(...fn(...out(x, y)))) }));
    const b = unionBounds(area.map(bounds));
    if (!b || b.w < 1 || b.h < 1) return true;
    next = { ...t, area };
  } else {
    if (t.m[1] || t.m[2] || t.m[0] <= 0 || t.m[3] <= 0) return false;
    const [wide, high] = t.vertical ? [height, t.w] : [t.w, height];
    const left = t.m[4] - (t.vertical ? wide * t.m[0] : 0);
    const [x0, y0] = fn(left, t.m[5]), [x1, y1] = fn(left + wide * t.m[0], t.m[5] + high * t.m[3]);
    const w = Math.max(t.size, Math.abs(x1 - x0) / t.m[0]), h = Math.max(1, Math.abs(y1 - y0) / t.m[3]);
    const at = [...t.m.slice(0, 4), t.vertical ? Math.max(x0, x1) : Math.min(x0, x1), Math.min(y0, y1)];
    next = t.vertical ? { ...t, w: Math.max(t.size, h), m: at } : { ...t, w, m: at, ...(tall && { h }) };
  }
  o.text = next;
  relayoutNow(o, true);
  return true;
}

// The letters being edited with the Type tool in obj, or null. With only a
// caret there, settings wait in range.next for what is typed next.
const rangeIn = (obj) => (ed.ui.typing?.id === obj.id && obj.text?.content ? ed.ui.typing : null);

// Changes font settings of the selected text, and of text made from now on.
export async function setTypeStyle(patch) {
  Object.assign(typeStyle, patch);
  const objs = selectedObjects().filter((o) => o.text);
  if (!objs.length) { changed('style'); return; }
  const own = runStyle(patch), whole = Object.fromEntries(Object.entries(patch).filter(([k]) => !(k in own)));
  if (objs.some((o) => !rangeIn(o) || rangeIn(o).to > rangeIn(o).from) || Object.keys(whole).length) checkpoint();
  for (const o of objs) {
    const range = rangeIn(o);
    if (!range) styleAll(o, own);
    else if (range.to > range.from) styleRange(o, range.from, range.to, own);
    else range.next = { ...range.next, ...own };
    o.text = { ...o.text, ...whole };
    if (!await relayout(o, true)) flash(`Could not load ${o.text.family}.`);
  }
}

// Gives obj a fill, stroke or other style. In text being edited the paint goes
// to the letters selected there.
export function applyStyle(obj, patch) {
  const range = obj.text && rangeIn(obj);
  if (!range) {
    if (obj.text) styleAll(obj, patch);
    Object.assign(obj, structuredClone(patch));
    // Not while the Pen is still drawing on from it.
    if (obj.id !== ed.ui.penId && ['stroke', 'strokeWidth', 'cap'].some((k) => k in patch)) showPoint(obj, patch.cap === 'butt' && Object.keys(patch).length === 1);
    return;
  }
  const own = Object.fromEntries(Object.entries(patch).filter(([k]) => PAINT_KEYS.includes(k)));
  for (const k of ['fill', 'stroke']) {
    if (typeof own[k] !== 'object') continue;
    own[k] = own[k].stops[0][1];
    flash('Gradients go on whole pieces of type. Press Esc, then apply it.');
  }
  Object.assign(obj, Object.fromEntries(Object.entries(patch).filter(([k]) => !(k in own))));
  if (range.to > range.from) {
    styleRange(obj, range.from, range.to, own);
    relayoutNow(obj, true);
  } else range.next = { ...range.next, ...own };
}

// Makes the fonts of text that came from a file ready, so it can be edited
// and rewrapped. Returns the names of fonts that aren't installed.
export async function prepareText(objs) {
  const missing = new Set();
  for (const o of objs) {
    if (o.text) for (const name of await loadFonts(o.text)) missing.add(name);
  }
  return [...missing];
}
