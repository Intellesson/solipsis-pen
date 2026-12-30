// Print layout (app/js/print-layout.js): placement, scaling, tiling, marks.
// node test/print.mjs

import { layoutBoard, cleanPrint, DEFAULTS, paperOf, marksMarkup, paperFor, standardPaper, printerPaper } from '../app/js/print-layout.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const s = (patch) => cleanPrint({ ...DEFAULTS, ...patch });

// Whether the sheets' windows cover a box (sampled on a grid).
function covers(lay, box) {
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const x = box.x + (box.w * i) / 20, y = box.y + (box.h * j) / 20;
    if (!lay.sheets.some((sh) => x >= sh.view.x - 1e-6 && x <= sh.view.x + sh.view.w + 1e-6 && y >= sh.view.y - 1e-6 && y <= sh.view.y + sh.view.h + 1e-6)) return false;
  }
  return true;
}

// An A4 board on A4 paper, not scaled: one sheet showing exactly the board.
{
  const box = { x: 100, y: 50, w: 595.28, h: 841.89 };
  const lay = layoutBoard(box, s({ paper: 'a4' }));
  check(lay.sheets.length === 1 && lay.k === 1 && !lay.landscape, 'A4 on A4: one portrait sheet at 100%');
  const v = lay.sheets[0].view;
  check(near(v.x, 100) && near(v.y, 50) && near(v.w, 595.28) && near(v.h, 841.89), 'A4 on A4: the window is the board');
}

// Letter on A4, centred: the board hangs over each side equally.
{
  const box = { x: 0, y: 0, w: 612, h: 792 };
  const v = layoutBoard(box, s({ paper: 'a4' })).sheets[0].view;
  check(near(v.x, (612 - 595.28) / 2) && near(v.y, (792 - 841.89) / 2), 'Letter on A4 is centred');
  // Top-left placement puts the corners together.
  const tl = layoutBoard(box, s({ paper: 'a4', place: 0 })).sheets[0].view;
  check(near(tl.x, 0) && near(tl.y, 0), 'top-left placement');
  // Moving the artwork right on the paper moves the window left.
  const moved = layoutBoard(box, s({ paper: 'a4', place: 0, dx: 30, dy: -10 })).sheets[0].view;
  check(near(moved.x, -30) && near(moved.y, 10), 'dx and dy move the artwork on the paper');
}

// A wide board turns the paper; a tall one doesn't.
{
  check(layoutBoard({ x: 0, y: 0, w: 800, h: 500 }, s({})).landscape === true, 'auto-rotate: wide board, landscape');
  check(layoutBoard({ x: 0, y: 0, w: 500, h: 800 }, s({})).landscape === false, 'auto-rotate: tall board, portrait');
  check(layoutBoard({ x: 0, y: 0, w: 800, h: 500 }, s({ orient: 'portrait' })).landscape === false, 'portrait when asked');
}

// Fit to Page: the region reaches the paper exactly, with and without marks.
for (const marks of [false, true]) for (const bleed of [0, 9, 40]) {
  const box = { x: 10, y: 10, w: 1600, h: 900 };
  const lay = layoutBoard(box, s({ scaling: 'fit', trim: marks }), bleed), p = lay.paper;
  check(near(lay.region.w, p.w, 1e-6) || near(lay.region.h, p.h, 1e-6), `fit (marks ${marks}, bleed ${bleed}) reaches the paper`);
  check(lay.region.w <= p.w + 1e-6 && lay.region.h <= p.h + 1e-6, `fit (marks ${marks}, bleed ${bleed}) stays on the paper`);
  check(lay.landscape, 'fit turns the paper for a wide board');
}

// Custom scale.
{
  const lay = layoutBoard({ x: 0, y: 0, w: 400, h: 400 }, s({ scaling: 'custom', scale: 50 }));
  check(near(lay.k, 0.5) && near(lay.trim.w, 200), 'custom scale 50%');
}

// Tiling: the sheets cover the whole board, overlap as asked, and auto-rotate picks fewer sheets.
for (const overlap of [0, 18, 72]) for (const scale of [100, 37, 250]) {
  const box = { x: -300, y: 200, w: 2000, h: 1100 };
  const lay = layoutBoard(box, s({ scaling: 'tile', scale, overlap }));
  check(covers(lay, box), `tiles cover the board (overlap ${overlap}, ${scale}%)`);
  check(lay.sheets.length === lay.cols * lay.rows, `no empty tiles when centred (overlap ${overlap}, ${scale}%)`);
  const other = layoutBoard(box, s({ scaling: 'tile', scale, overlap, orient: lay.landscape ? 'portrait' : 'landscape' }));
  check(lay.cols * lay.rows <= other.cols * other.rows, `auto-rotate tiles into fewer sheets (overlap ${overlap}, ${scale}%)`);
  if (lay.cols > 1) {
    const [a, b] = lay.sheets;
    check(near(a.view.x + a.view.w - b.view.x, lay.overlap / lay.k, 1e-6), `neighbours overlap by ${overlap} pt`);
  }
  // Fewer sheets would not do.
  const usable = lay.paper.w - lay.overlap;
  check((lay.cols - 1) * usable + lay.overlap < lay.region.w + 1e-6, `no spare column (overlap ${overlap}, ${scale}%)`);
}

// With marks and bleed, the tiles still cover the bleed.
{
  const box = { x: 0, y: 0, w: 1500, h: 1500 }, bleed = 9;
  const lay = layoutBoard(box, s({ scaling: 'tile', trim: true, reg: true }), bleed);
  check(covers(lay, { x: -bleed, y: -bleed, w: 1500 + 2 * bleed, h: 1500 + 2 * bleed }), 'tiles cover the bleed');
}

// Moved right off the paper, nothing prints; too small a scale is refused.
check(layoutBoard({ x: 0, y: 0, w: 300, h: 300 }, s({ dx: 5000 })).sheets.length === 0, 'moved off the paper prints nothing');
check(layoutBoard({ x: 0, y: 0, w: 100000, h: 100000 }, s({ scaling: 'tile', scale: 100 })).tooMany === true, 'too many tiles is refused');

// The printer's margins (as the Canon on this machine reports A4).
{
  const m = { l: 9.6, t: 8.4, r: 9.6, b: 14.28 }, box = { x: 0, y: 0, w: 595.28, h: 841.89 };
  const lay = layoutBoard(box, s({ paper: 'a4' }), 0, m), sh = lay.sheets[0];
  check(near(sh.view.w, 595.28) && near(sh.view.h, 841.89), 'the window is still the whole sheet');
  check(near(sh.printable.x + sh.printable.w / 2, box.w / 2) && near(sh.printable.y + sh.printable.h / 2, box.h / 2), 'centred on the printable part, not the paper');
  check(near(sh.printable.x - sh.view.x, 9.6) && near(sh.view.y + sh.view.h - (sh.printable.y + sh.printable.h), 14.28), 'the printable part sits inside the margins');
  // Turned for landscape: the sheet's left edge is the paper's top.
  const land = layoutBoard(box, s({ paper: 'a4', orient: 'landscape' }), 0, { l: 1, t: 2, r: 3, b: 4 });
  check(land.margins.l === 2 && land.margins.t === 3 && land.margins.r === 4 && land.margins.b === 1, 'margins turn with a landscape sheet');
  // Fit to Page fits the printable part.
  const fit = layoutBoard({ x: 0, y: 0, w: 2000, h: 3000 }, s({ paper: 'a4', scaling: 'fit' }), 0, m);
  check(near(fit.region.h, 841.89 - 8.4 - 14.28, 1e-6) && fit.region.w <= 595.28 - 19.2 + 1e-6, 'fit to page fits the printable part');
  // Tile Full Pages ignores them; Tile Imageable Areas tiles by them and covers the board with what prints.
  const big = { x: 0, y: 0, w: 1800, h: 2400 };
  check(Object.values(layoutBoard(big, s({ scaling: 'tile' }), 0, m).margins).every((v) => v === 0), 'Tile Full Pages steps by whole sheets');
  const tiles = layoutBoard(big, s({ scaling: 'imageable', overlap: 9 }), 0, m);
  const printableOnly = { ...tiles, sheets: tiles.sheets.map((t) => ({ ...t, view: t.printable })) };
  check(covers(printableOnly, big), 'imageable tiles cover the board with what prints');
  const full = layoutBoard(big, s({ scaling: 'tile', overlap: 9 }), 0, m);
  check(tiles.sheets.length >= full.sheets.length, 'imageable tiles are no fewer than full-page tiles');
  if (tiles.cols > 1) {
    const [a, b] = tiles.sheets;
    check(near(a.printable.x + a.printable.w - b.printable.x, tiles.overlap / tiles.k), 'imageable tiles overlap by what is asked');
  }
}

// Papers.
check(standardPaper(842, 595) === 'a4' && standardPaper(612, 792) === 'letter' && standardPaper(500, 500) === null, 'standard papers by size');
{
  const list = [{ name: 'Letter 8.5"x11"', w: 612, h: 792, l: 18 }, { name: 'A4', w: 595.28, h: 841.89, l: 9.6 }];
  check(printerPaper(list, s({ paper: 'a4' }))?.l === 9.6, "the printer's own A4");
  check(printerPaper(list, s({ paper: 'custom', w: 612, h: 792, paperName: 'Letter 8.5"x11"' }))?.l === 18, "a printer's paper by name and size");
  check(printerPaper(list, s({ paper: 'a3' })) === null, "a paper the printer doesn't list");
}

// Settings from a file.
{
  const c = cleanPrint({ paper: 'nope', scale: -5, place: 12, overlap: 'x', dx: Infinity, trim: 'yes', range: 'a\u0000b', layers: 'all' });
  check(c.paper === DEFAULTS.paper && c.scale === 1 && c.place === 8 && c.overlap === 0 && c.dx === 0 && c.trim === false && c.range === 'ab' && c.layers === 'all', 'cleanPrint');
  check(JSON.stringify(Object.keys(cleanPrint(null))) === JSON.stringify(Object.keys(DEFAULTS)), 'cleanPrint keeps exactly the known keys');
  const custom = paperOf(cleanPrint({ paper: 'custom', w: 900, h: 400 }));
  check(custom.w === 400 && custom.h === 900, 'a custom paper is held portrait');
  check(paperFor('en-US') === 'letter' && paperFor('da-DK') === 'a4' && paperFor('en-GB') === 'a4', 'paper by language');
}

// Marks: only what is asked for, the same size on paper at any scale.
{
  const trim = { x: 0, y: 0, w: 500, h: 300 };
  check(marksMarkup(trim, 0, 1, s({})) === '', 'no marks, no markup');
  const at1 = marksMarkup(trim, 0, 1, s({ trim: true })), at2 = marksMarkup(trim, 0, 2, s({ trim: true }));
  check(/<path/.test(at1) && !/<circle/.test(at1), 'trim marks only');
  check(/stroke-width="0.25"/.test(at1) && /stroke-width="0.125"/.test(at2), 'marks keep their size on paper');
  const all = marksMarkup(trim, 0, 1, s({ trim: true, reg: true, bars: true, info: true }), 'a <b> & "c"');
  check((all.match(/<circle/g) || []).length === 8 && /<rect/.test(all) && /a &lt;b&gt; &amp; &quot;c&quot;/.test(all), 'every mark, information escaped');
}

console.log(failed ? `print: ${failed} failed` : 'print: all good');
process.exit(failed ? 1 : 0);
