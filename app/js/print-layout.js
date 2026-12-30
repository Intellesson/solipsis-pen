// Print layout: where an artboard goes on the paper, at what scale, and how
// one bigger than the paper is tiled across sheets (File > Print, the Print
// Tiling tool). Pure: no DOM and no editor, so test/print.mjs runs it in Node.
//
// Lengths on the paper are points; lengths on the artboard are document
// points, the same thing at 100%. k is how many paper points a document point
// becomes.
//
// A layout is worked out per board: its trim box (the artboard), its bleed,
// and the room printer's marks need round it make the region that prints. With
// tiling the paper repeats in a grid, each sheet overlapping the one before by
// `overlap`; otherwise there is one sheet. The region sits in the printed
// area by the reference point (`place`, 0 to 8 as in the Transform panel),
// then is moved by (dx, dy), paper points: the Print Tiling tool's drag and
// the dialog's preview both set those. A sheet is then simply a window onto
// the document, which is how print.js draws it (toSVG with that window as the
// board).
//
// When the printer's margins are known (native/printinfo.c finds them), all of
// that happens on the part of the paper it can print, as Illustrator does;
// Tile Imageable Areas tiles by that part, Tile Full Pages by whole sheets.

export const PAPERS = [
  ['letter', 'Letter', 612, 792],
  ['legal', 'Legal', 612, 1008],
  ['tabloid', 'Tabloid', 792, 1224],
  ['a5', 'A5', 419.53, 595.28],
  ['a4', 'A4', 595.28, 841.89],
  ['a3', 'A3', 841.89, 1190.55],
  ['b5', 'B5', 498.9, 708.66],
  ['b4', 'B4', 708.66, 1000.63],
];
const PAPER = new Map(PAPERS.map(([id, name, w, h]) => [id, { name, w, h }]));
export const SCALINGS = [['none', 'Do Not Scale'], ['fit', 'Fit to Page'], ['custom', 'Custom Scale'], ['tile', 'Tile Full Pages'], ['imageable', 'Tile Imageable Areas']];
const TILES = new Set(['tile', 'imageable']);
export const isTiling = (s) => TILES.has(s.scaling);

export const DEFAULTS = Object.freeze({
  paper: 'a4', w: 595.28, h: 841.89,      // w and h are the size of a custom paper
  paperName: '',                           // a custom paper's name: one of the printer's own
  orient: 'auto',                          // 'auto', 'portrait' or 'landscape'
  scaling: 'none', scale: 100, overlap: 0,
  place: 4, dx: 0, dy: 0,
  boards: 'all',                           // 'all', 'range' or 'ignore' (all the artwork as one)
  range: '', skipBlank: false,
  layers: 'visible',                       // or 'all'
  trim: false, reg: false, bars: false, info: false,
  docBleed: true, bleed: 0,                // docBleed: a page layout's own bleed
  colour: true,
});

// Letter where it is the usual paper, A4 elsewhere.
export const paperFor = (lang = '') => (/^(en-(us|ca)|es-(mx|us)|fr-ca)\b/i.test(lang) ? 'letter' : 'a4');

const finite = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const clamp = (v, lo, hi, d) => Math.min(hi, Math.max(lo, finite(v, d)));
const pick = (v, list, d) => (list.includes(v) ? v : d);

// Settings from anywhere untrusted (a file, a preset): only known keys, in range.
export function cleanPrint(raw, base = DEFAULTS) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    paper: pick(r.paper, [...PAPER.keys(), 'custom'], base.paper),
    w: clamp(r.w, 36, 14400, base.w),
    h: clamp(r.h, 36, 14400, base.h),
    paperName: String(r.paperName ?? base.paperName).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80),
    orient: pick(r.orient, ['auto', 'portrait', 'landscape'], base.orient),
    scaling: pick(r.scaling, SCALINGS.map(([k]) => k), base.scaling),
    scale: clamp(r.scale, 1, 10000, base.scale),
    overlap: clamp(r.overlap, 0, 720, base.overlap),
    place: Math.round(clamp(r.place, 0, 8, base.place)),
    dx: clamp(r.dx, -100000, 100000, base.dx),
    dy: clamp(r.dy, -100000, 100000, base.dy),
    boards: pick(r.boards, ['all', 'range', 'ignore'], base.boards),
    range: String(r.range ?? base.range).replace(/[\u0000-\u001f]/g, '').slice(0, 200),
    skipBlank: typeof r.skipBlank === 'boolean' ? r.skipBlank : base.skipBlank,
    layers: pick(r.layers, ['visible', 'all'], base.layers),
    trim: typeof r.trim === 'boolean' ? r.trim : base.trim,
    reg: typeof r.reg === 'boolean' ? r.reg : base.reg,
    bars: typeof r.bars === 'boolean' ? r.bars : base.bars,
    info: typeof r.info === 'boolean' ? r.info : base.info,
    docBleed: typeof r.docBleed === 'boolean' ? r.docBleed : base.docBleed,
    bleed: clamp(r.bleed, 0, 72, base.bleed),
    colour: typeof r.colour === 'boolean' ? r.colour : base.colour,
  };
}

// The paper's size, portrait: { w, h, name }.
export function paperOf(s) {
  const p = PAPER.get(s.paper);
  if (p) return { ...p };
  return { name: s.paperName || 'Custom', w: Math.min(s.w, s.h), h: Math.max(s.w, s.h) };
}

// One of the standard papers this size, or null.
export const standardPaper = (w, h) => PAPERS.find(([, , pw, ph]) => Math.abs(pw - Math.min(w, h)) < 1 && Math.abs(ph - Math.max(w, h)) < 1)?.[0] || null;

// The printer's paper matching the settings' paper, from a printer's list
// ([{ name, w, h, l, t, r, b }], portrait), or null.
export function printerPaper(list, s) {
  const p = paperOf(s), same = (q) => Math.abs(q.w - p.w) < 1 && Math.abs(q.h - p.h) < 1;
  return (list || []).find((q) => same(q) && q.name === p.name) || (list || []).find(same) || null;
}

export const hasMarks = (s) => !!(s.trim || s.reg || s.bars || s.info);

// Printer's marks sit outside the trim: a gap (at least the bleed), then the
// marks. Paper points, so they are the same size at any scale.
export const MARK_GAP = 6, MARK_LENGTH = 12;
const MARK_PAD = 3;
const roomFor = (bleedPaper) => Math.max(bleedPaper, MARK_GAP) + MARK_LENGTH + MARK_PAD;

// How far a board of length t (document) with bleed b reaches on paper at k.
const extent = (t, b, k, marks) => (marks ? t * k + 2 * roomFor(b * k) : (t + 2 * b) * k);

// The scale that makes it reach exactly P.
function fitScale(t, b, P, marks) {
  if (!marks) return P / (t + 2 * b);
  const k = (P - 2 * (MARK_LENGTH + MARK_PAD)) / (t + 2 * b);
  return b * k >= MARK_GAP ? k : (P - 2 * (MARK_GAP + MARK_LENGTH + MARK_PAD)) / t;
}

const MAX_TILES = 2500;

// The printer's margins on paper laid landscape, from its margins held
// portrait. A landscape sheet is turned clockwise onto the paper (print.js),
// so its left edge is the paper's top.
const turnMargins = (m) => ({ l: m.t, t: m.r, r: m.b, b: m.l });

// One orientation's layout. m is where the printer can't print, as the paper
// lies. Everything is laid out on the printable part of the paper, except
// with Tile Full Pages, which steps by whole sheets.
function layoutOn(box, s, bleed, paper, m) {
  const marks = hasMarks(s), tw = Math.max(box.w, 0.01), th = Math.max(box.h, 0.01);
  if (s.scaling === 'tile') m = { l: 0, t: 0, r: 0, b: 0 };
  const room = { w: Math.max(18, paper.w - m.l - m.r), h: Math.max(18, paper.h - m.t - m.b) };
  let k = s.scaling === 'none' ? 1 : s.scale / 100;
  if (s.scaling === 'fit') k = Math.min(fitScale(tw, bleed, room.w, marks), fitScale(th, bleed, room.h, marks));
  k = Math.max(k, 0.0001);
  const ex = extent(tw, bleed, k, marks), ey = extent(th, bleed, k, marks);
  const tile = TILES.has(s.scaling);
  // Overlap less than half a sheet, or tiles would never move on.
  const ov = tile ? Math.min(s.overlap, room.w / 2 - 1, room.h / 2 - 1) : 0;
  const stepX = room.w - ov, stepY = room.h - ov;
  const cols = tile ? Math.max(1, Math.ceil((ex - ov) / stepX - 1e-9)) : 1;
  const rows = tile ? Math.max(1, Math.ceil((ey - ov) / stepY - 1e-9)) : 1;
  if (cols * rows > MAX_TILES) return { k, cols, rows, tooMany: true };
  const area = { w: cols * room.w - (cols - 1) * ov, h: rows * room.h - (rows - 1) * ov };
  const fx = (s.place % 3) / 2, fy = Math.floor(s.place / 3) / 2;
  // Where the region, then the trim box, land in the printed area.
  const region = { x: (area.w - ex) * fx + s.dx, y: (area.h - ey) * fy + s.dy, w: ex, h: ey };
  const trim = { x: region.x + (ex - tw * k) / 2, y: region.y + (ey - th * k) / 2, w: tw * k, h: th * k };
  const sheets = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      // at: where the sheet can print; page: the whole sheet.
      const at = { x: i * stepX, y: j * stepY, w: room.w, h: room.h };
      const page = { x: at.x - m.l, y: at.y - m.t, w: paper.w, h: paper.h };
      // A sheet the region has been moved off prints nothing.
      const over = Math.min(at.x + at.w, region.x + region.w) - Math.max(at.x, region.x) > 0.5
        && Math.min(at.y + at.h, region.y + region.h) - Math.max(at.y, region.y) > 0.5;
      if (!over) continue;
      sheets.push({
        col: i, row: j, at, page,
        // The window onto the document the whole sheet shows, and the part of it that prints.
        view: { x: box.x + (page.x - trim.x) / k, y: box.y + (page.y - trim.y) / k, w: paper.w / k, h: paper.h / k },
        printable: { x: box.x + (at.x - trim.x) / k, y: box.y + (at.y - trim.y) / k, w: room.w / k, h: room.h / k },
      });
    }
  }
  return { k, cols, rows, overlap: ov, area, region, trim, sheets, paper, margins: m, marks };
}

// The layout of a board (box: { x, y, w, h }, document points) with bleed
// (document points), on a printer that can't print within margins ({ l, t,
// r, b }, points, the paper held portrait; none if not known): { k,
// landscape, paper: { w, h } as it lies, margins as it lies, cols, rows,
// overlap, area, region, trim (all three in the printed area, paper points),
// sheets: [{ col, row, at (where it prints), page (the whole sheet), view and
// printable (the same in the document) }] }. tooMany is set, and sheets left
// out, when tiling would need more than MAX_TILES sheets.
const NO_MARGINS = Object.freeze({ l: 0, t: 0, r: 0, b: 0 });
export function layoutBoard(box, s, bleed = 0, margins = null) {
  const p = paperOf(s), m = margins || NO_MARGINS;
  const portrait = { w: p.w, h: p.h, name: p.name }, landscape = { w: p.h, h: p.w, name: p.name };
  const on = (paper, land) => ({ ...layoutOn(box, s, bleed, paper, land ? turnMargins(m) : m), landscape: land, paper });
  if (s.orient === 'portrait') return on(portrait, false);
  if (s.orient === 'landscape') return on(landscape, true);
  // Auto-rotate: the way round that tiles into fewer sheets or, for Fit to
  // Page, prints bigger; otherwise the paper turned the way the board is.
  const a = on(portrait, false), b = on(landscape, true);
  if (TILES.has(s.scaling) && a.cols * a.rows !== b.cols * b.rows) return a.cols * a.rows < b.cols * b.rows ? a : b;
  if (s.scaling === 'fit' && Math.abs(a.k - b.k) > 1e-9) return a.k > b.k ? a : b;
  return box.w > box.h ? b : a;
}

// ---------- printer's marks ----------

const n = (v) => String(Math.round(v * 1000) / 1000);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The marks round a trim box (document points) as SVG in document space, at
// scale k so they come out the same size on paper. info is the page
// information line.
export function marksMarkup(trim, bleed, k, s, info = '') {
  if (!hasMarks(s)) return '';
  const u = 1 / k, g = Math.max(bleed, MARK_GAP * u), l = MARK_LENGTH * u, w = 0.25 * u;
  const { x, y } = trim, X = trim.x + trim.w, Y = trim.y + trim.h;
  let out = '';
  if (s.trim) {
    const d = [[x, y, -1, -1], [X, y, 1, -1], [x, Y, -1, 1], [X, Y, 1, 1]]
      .map(([cx, cy, sx, sy]) => `M${n(cx + sx * g)} ${n(cy)}h${n(sx * l)}M${n(cx)} ${n(cy + sy * g)}v${n(sy * l)}`).join('');
    out += `  <path d="${d}" fill="none" stroke="#000" stroke-width="${n(w)}"/>\n`;
  }
  const mid = g + l / 2, r = 4 * u;
  if (s.reg) {
    // A target in the middle of each side.
    for (const [cx, cy] of [[(x + X) / 2, y - mid], [(x + X) / 2, Y + mid], [x - mid, (y + Y) / 2], [X + mid, (y + Y) / 2]]) {
      out += `  <g fill="none" stroke="#000" stroke-width="${n(w)}"><circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"/><circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r / 2)}"/>`
        + `<path d="M${n(cx - r * 1.5)} ${n(cy)}h${n(r * 3)}M${n(cx)} ${n(cy - r * 1.5)}v${n(r * 3)}"/></g>\n`;
    }
  }
  if (s.bars) {
    // Inks and tints, along the top, left of the middle.
    const colours = ['#00ffff', '#ff00ff', '#ffff00', '#000000', '#ff0000', '#00ff00', '#0000ff', '#404040', '#808080', '#bfbfbf'];
    const q = 7 * u, end = (x + X) / 2 - r * 3;
    colours.forEach((c, i) => {
      const bx = end - (colours.length - i) * q;
      if (bx >= x) out += `  <rect x="${n(bx)}" y="${n(y - mid - q / 2)}" width="${n(q)}" height="${n(q)}" fill="${c}"/>\n`;
    });
  }
  if (s.info && info) {
    out += `  <text x="${n(x)}" y="${n(Y + g + 7 * u)}" font-family="Arial, sans-serif" font-size="${n(6 * u)}" fill="#000">${esc(info)}</text>\n`;
  }
  return out;
}
