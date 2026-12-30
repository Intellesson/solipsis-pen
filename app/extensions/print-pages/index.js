// Print Pages, the InDesign side of the app: an artboard document converted
// so its artboards are pages (Extensions > Print Pages, or Medium > Document). It is one of the document modes (/js/boards.js lists the
// hooks; others, such as a web mode, are their own extensions, and nothing
// here assumes it is the only one): the core asks it which boards the canvas
// shows, where they go after each change, what they are called, what is drawn
// under each page (its parent's artwork), how the document goes to .ai and
// back to artboards. What pages are, their numbers and whose artwork is whose
// stay in the core, since export, print and page numbers use them in every
// document. The data keeps its first name: doc.pdf, the pdf.* commands.
//
// layout.js does the work, pages-panel.js is the Pages panel and the tabs
// above the canvas, tool.js what agents get.

import { ed, flash, changed } from '/js/editor.js';
import { isLeft } from '/js/boards.js';
import { ID } from '/js/brand.js';
import { finishType } from '/js/tools/type.js';
import * as layout from './layout.js';
import * as panel from './pages-panel.js';
import { describe, pagesTool } from './tool.js';

const ICON = '<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/><path d="M9 12h6M9 15.5h6"/>';
const MENU = 'E&xtensions/&Print Pages';
const FIRST = 'Convert to print pages first (Extensions > Print Pages).';

// What the View menu shows and hides is the user's, not the document's, and
// stays as they left it: { overflow: false (hidden), guides: [classes hidden] }.
const VIEW = `${ID}.print-pages.view`, KINDS = ['ov-edge', 'ov-bleed', 'ov-margin'];
function readView() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(VIEW)); } catch { /* as at first */ }
  ed.ui.hideOverflow = v?.overflow === false;
  ed.ui.hiddenGuides = new Set(Array.isArray(v?.guides) ? v.guides.filter((c) => KINDS.includes(c)) : []);
}
function keepView() {
  try { localStorage.setItem(VIEW, JSON.stringify({ overflow: !ed.ui.hideOverflow, guides: [...ed.ui.hiddenGuides] })); } catch { /* kept for the session */ }
}

// The bleed outside each page and the margins inside, as [class, x, y, w, h].
function guides(boards) {
  const doc = ed.doc, pdf = doc.pdf, out = [];
  for (const b of boards) {
    if (b.overflow) continue;
    const left = isLeft(doc, b), m = pdf.margin, l = left ? m.outside : m.inside, r = left ? m.inside : m.outside;
    // The page's own edge, drawn over the artwork so it shows on full-bleed art.
    out.push(['ov-edge', b.x, b.y, b.width, b.height]);
    if (pdf.bleed > 0) out.push(['ov-bleed', b.x - pdf.bleed, b.y - pdf.bleed, b.width + pdf.bleed * 2, b.height + pdf.bleed * 2]);
    if (b.width > l + r && b.height > m.top + m.bottom && (l || r || m.top || m.bottom)) out.push(['ov-margin', b.x + l, b.y + m.top, b.width - l - r, b.height - m.top - m.bottom]);
  }
  return out;
}

export function activate(api) {
  api.css('pages.css');
  readView();

  api.doc.mode({
    id: 'document',
    name: 'Print Pages',
    icon: '<path d="M3.5 5.5H12v14H3.5zM12 5.5h8.5v14H12zM6 9h3.5M6 12h3.5M14.5 9H18M14.5 12H18M14.5 15H18"/>',
    is: (doc) => !!doc.pdf,
    sidePanels: { hide: ['assets'] },
    boardsShown: layout.boardsShown,
    shows: layout.onShownSide,
    printable: (b) => b.x + b.w / 2 >= layout.DIVIDE,
    arrange: layout.tidy,
    arranged: layout.arranged,
    // The pages or the overflow; with View > Hide Page Overflow on, the pages
    // only up to their edges, so what runs off them doesn't show.
    clip: () => (layout.currentSide() !== 'pages' ? { x: -2e7, width: 2e7 + layout.DIVIDE }
      : ed.ui.hideOverflow ? { rects: ed.doc.artboards.filter((b) => !b.overflow).map((b) => [b.x, b.y, b.width, b.height]) }
      : { x: layout.DIVIDE, width: 2e7 }),
    canvasUnder: () => layout.parentArt(),
    exportUnder: layout.exportUnder,
    guides,
    title: (doc, board, names) => (board.parent || board.overflow ? undefined : `Page ${names.get(board.id)}`),
    note: (doc, board, names) => (board.uses ? `   [${names.get(board.uses)}]` : ''),
    boardKind: (board) => (board.overflow ? 'Overflow' : board.parent ? 'Parent Page' : 'Page'),
    boardWord: 'Page',
    boardsName: 'Pages',
    placesBoards: true,
    quickActions: [['Document Setup', 'pdf.setup'], ['Page Numbers', 'type.page-numbers'], ['Export PDF', 'file.export-pdf']],
    addBoard: () => layout.addPage(),
    duplicateBoard: () => layout.duplicatePage(),
    deleteBoard: () => layout.deletePage(),
    reveal: (board) => { if (layout.sideOf(board) !== layout.currentSide()) layout.showSide(layout.sideOf(board)); },
    reset: layout.resetSides,
    saveState: layout.sidesState,
    restoreState: layout.restoreSides,
    flatten: layout.flattenedPages,
    describe,
    panel: { name: 'Pages', label: 'Pa&ges', icon: ICON, mount: panel.mount, render: panel.render },
    offer: {
      text: 'Turn the artboards into a document: they become its pages, in order, with parent pages, automatic page numbers, bleed and a preflight. Artwork lying off the artboards is kept on an Overflow board.',
      label: 'Convert to Print Pages…',
      start: layout.convertToPdf,
    },
    release: layout.convertToArtboards,
  });

  // Extensions > Print Pages, with the app's own commands that belong there.
  const own = (id, label, run, opts = {}) => api.commands.add(id, run, { label, menu: MENU, ...opts });
  const app = (command, label, opts = {}) => api.menus.add({ path: MENU, label, command, ...opts });
  const pdfOnly = (fn) => () => (ed.doc.pdf ? fn() : flash(FIRST));
  own('pdf.convert', '&Convert to Print Pages…', () => { finishType(); layout.convertToPdf(); }, { dialog: true });
  own('pdf.release', 'Convert to &Artboards', () => { finishType(); layout.convertToArtboards(); });
  own('pdf.setup', 'Document &Setup…', layout.documentSetup, { separator: true, dialog: true });
  // View: each kind of page guide on its own, and the overflow.
  const kinds = [['ov-edge', 'Page &Edges', 'pdf.view-edges'], ['ov-bleed', '&Bleed Guides', 'pdf.view-bleed'], ['ov-margin', '&Margin Guides', 'pdf.view-margins']];
  for (const [cls, label, id] of kinds) {
    api.commands.add(id, () => {
      const hidden = ed.ui.hiddenGuides;
      if (hidden.has(cls)) hidden.delete(cls); else hidden.add(cls);
      keepView();
      changed('overlay');
    }, { label: label.replace(/&/g, '') });
    api.menus.add({ path: 'View', label, command: id, before: 'view.print-tiling', checked: () => !!ed.doc.pdf && !ed.ui.hiddenGuides?.has(cls), enabled: () => !!ed.doc.pdf });
  }
  // Artwork past the pages' edges hidden (Trim View until 2026-12-22, hence the id).
  api.commands.add('pdf.trim-view', pdfOnly(() => { ed.ui.hideOverflow = !ed.ui.hideOverflow; keepView(); changed(); }), { label: 'Hide Page Overflow' });
  api.menus.add({ path: 'View', label: '&Hide Page Overflow', command: 'pdf.trim-view', before: 'view.print-tiling', checked: () => !!ed.doc.pdf && !!ed.ui.hideOverflow, enabled: () => !!ed.doc.pdf });
  // And where Illustrator keeps it: File > Document Setup…, above Print.
  api.menus.add({ path: 'File', label: '&Document Setup…', command: 'pdf.setup', before: 'file.print', accelerator: 'CmdOrCtrl+Alt+P' });
  // Type > Page Numbers… is the page-numbers extension's; shown here while it is on.
  app('type.page-numbers', 'Page &Numbers…');
  // Kept here rather than in page-numbers: it is page number markers in type
  // (the core's) on a parent page (this mode's), not the automatic numbers.
  own('pdf.page-numbers', 'Page Numbers as Type on a Pa&rent…', () => { finishType(); layout.pageNumbersDialog(); }, { dialog: true });
  app('pdf.section', 'Numbering && Section &Options…');
  own('pdf.apply-parent', 'Apply &Parent…', pdfOnly(() => layout.applyParentDialog()), { dialog: true });
  own('pdf.add-page', '&Insert Page After', pdfOnly(() => layout.addPage()), { separator: true, accelerator: 'CmdOrCtrl+Shift+N' });
  own('pdf.duplicate-page', '&Duplicate Page', () => ed.doc.pdf && layout.duplicatePage());
  own('pdf.delete-page', 'De&lete Page', () => ed.doc.pdf && layout.deletePage());
  own('pdf.show-pages', 'Show Pa&ges', () => layout.showSide('pages'), { separator: true });
  own('pdf.show-overflow', 'Show O&verflow', () => layout.showSide('overflow'));
  own('pdf.to-overflow', 'Move Selection to Overflo&w', () => layout.sendSelection('overflow'));
  own('pdf.to-page', 'Move Selection to Pag&e', () => layout.sendSelection('page'));
  // Artwork wholly off the pages (and their bleed): the selection, or with
  // nothing selected all of it. Offered on the right-click menu and in Properties.
  own('pdf.move-to-overflow', 'Move to Over&flow', layout.moveToOverflow, { enabled: layout.canMoveToOverflow, offer: layout.canMoveToOverflow });
  own('pdf.select-off-pages', 'Select Artwor&k Off the Pages', layout.selectOffPages, { enabled: layout.canSelectOffPages, offer: layout.canSelectOffPages });
  // Kept for agents and documents that name it; Move to Overflow covers it in the menu.
  api.commands.add('pdf.collect', layout.collectStrays, { label: 'Move Artwork off the Pages to Overflow' });
  app('file.export-pdf', 'E&xport PDF…', { separator: true, accelerator: 'CmdOrCtrl+E' });

  api.agent.tool(pagesTool(api.agent.names));

  // The Pages / Overflow tabs follow every change.
  api.onChange(() => panel.renderSides());
  panel.renderSides();
  api.onDispose(() => { panel.removeTabs(); layout.resetSides(); });
}
