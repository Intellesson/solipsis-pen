// Web Layout: a document that is one web page at several screen sizes. It is
// a document mode (/js/boards.js lists the hooks), in the Medium library.
//
//   layout.js    the boards: a width each, growing downwards; Add Size,
//                converting, copying to other sizes, linking
//   fit.js       what is inside what, and refitting a page to a width (pure)
//   shape.js     which paths CSS can draw (pure)
//   follow.js    an edit to one size carried to the others as it is made
//   carry.js     what an edit means at another width (pure)
//   isolate.js   the Isolate button over each size
//   sync.js      linked shapes sharing their wording and look across sizes
//   read.js      objects as page elements, and how each looks in CSS
//   page.js      the whole page, matched across sizes, and an export's files
//   css.js       layout.css and layout.md (pure)
//
// What goes out is the drawing measured, to build a page from. It is not a
// site exporter, on purpose (the user, 2026-12-25).

import { ed, flash } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { finishType } from '/js/tools/type.js';
import { working, writing } from '/js/working.js';
import * as loading from '/js/loading.js';
import { panBy, toScreen } from '/js/view.js';
import * as layout from './layout.js';
import { measured, exportFiles, cssOf } from './page.js';
import { mountBar } from './bar.js';
import { addSections } from './sections.js';
import { start, stop } from './follow.js';
import { isolateButtons } from './isolate.js';

const MENU = 'E&xtensions/&Web Layout';
const web = (fn) => () => (layout.isWeb() ? fn() : flash('Convert to a web layout first (Extensions > Web Layout).'));

async function exportLayout() {
  finishType();
  let files;
  try {
    files = await working('Exporting', ed.docName, () => exportFiles((name) => loading.measure(name, 0, 1, 0, 1)), { cancel: true, now: true });
  } catch (err) {
    if (err instanceof loading.Cancelled) return;
    throw err;
  }
  const dir = await writing('Exporting', () => window.bridge.exportToFolder(files));
  if (dir) flash(`Exported to ${dir}`);
}

async function copyCss() {
  const css = await cssOf(new Set(ed.selection));
  try { await navigator.clipboard.writeText(css); flash('CSS copied.'); } catch { flash('Could not copy the CSS.'); }
}

export function activate(api) {
  api.css('web.css');
  api.doc.extend(layout.KEY, layout.clean);
  api.doc.extend('web', layout.cleanWeb);

  api.doc.mode({
    id: 'web',
    name: 'Web Layout',
    icon: '<path d="M12.5 17H3V5h16v4M3 8.5h11"/><rect x="14.5" y="11" width="6.5" height="9.5"/>',
    is: layout.isWeb,
    sidePanels: { hide: ['variables', 'tabs', 'separations', 'preflight'] },
    arrange: layout.arrange,
    boardsShown: layout.boardsShown,
    shows: layout.shows,
    clip: layout.band,
    dragging: () => layout.live.drag?.(),
    title: (doc, board) => board.name,
    note: (doc, board) => `\n${Math.round(board.width)} × ${Math.round(board.height)}`,
    guides: (boards) => boards.filter((b) => b.height > layout.screenOf(b) + 0.5).map((b) => ['ov-fold', b.x, layout.screenOf(b), b.width, 0.01]),
    boardKind: () => 'Page',
    boardWord: 'Size',
    boardsName: 'Sizes',
    placesBoards: true,
    quickActions: [['Add Size', 'web.add-size'], ['Export CSS', 'web.export']],
    addBoard: () => layout.addSize(),
    duplicateBoard: () => layout.addSize(),
    deleteBoard: () => layout.deleteSize(),
    describe: (doc) => [`This is a web layout: one page at ${doc.artboards.length} screen size${doc.artboards.length === 1 ? '' : 's'}. Boards have no fixed height; linked objects share wording and look across sizes. The web_layout tool gives its CSS and what each thing is.`],
    offer: { text: 'Turn the artboard into a web page: a set width, as tall as what is on it, at as many screen sizes as you like.', label: 'Convert to Web Layout…', start: layout.convert },
    release: layout.release,
  });

  const own = (id, label, run, opts = {}) => api.commands.add(id, run, { label, menu: MENU, ...opts });
  const on = () => layout.isWeb();
  own('web.convert', '&Convert to Web Layout…', () => { finishType(); return layout.convert(); }, { dialog: true, enabled: () => !on() });
  own('web.release', 'Convert to &Artboards', () => { finishType(); return layout.release(); }, { enabled: on });
  own('web.add-size', 'Add &Size…', web(() => { finishType(); return layout.addSize(); }), { separator: true, dialog: true, enabled: on });
  own('web.sizes', 'S&izes…', layout.editPresets, { dialog: true });
  own('web.isolate', 'Isolate This Si&ze', web(() => layout.isolate()), { enabled: () => on() && ed.doc.artboards.length > 1, checked: () => on() && layout.isolated(activeBoard(ed.doc)) });
  own('web.delete-size', '&Delete Size', web(() => layout.deleteSize()), { enabled: () => on() && ed.doc.artboards.length > 1 });
  own('web.copy-to-sizes', 'Copy to &Other Sizes', web(() => { finishType(); return layout.copyToSizes(); }), { separator: true, enabled: () => on() && ed.doc.artboards.length > 1, offer: layout.canCopy });
  own('web.link', '&Link Across Sizes', web(layout.link), { enabled: layout.canLink, offer: layout.canLink });
  own('web.select-twins', 'Select at &Every Size', web(layout.selectTwins), { enabled: layout.canSelectTwins, offer: layout.canSelectTwins });
  own('web.copy-css', 'Copy C&SS', web(copyCss), { separator: true, enabled: () => on() && ed.selection.size > 0 });
  own('web.export', 'E&xport CSS…', web(exportLayout), { enabled: on });
  api.menus.add({ path: 'File/Export', label: '&CSS…', command: 'web.export', enabled: on, before: 'file.export-svg' });

  addSections(api);

  api.agent.tool({
    name: 'web_layout', kind: 'read',
    description: 'Reads the web layout in front (one web page drawn at several screen sizes): what each thing on the page is, what it is inside, where it is at every size, and the CSS with exact places, sizes, colours and type. what: "list", "css" or "both" (the default).',
    input_schema: { type: 'object', properties: { what: { type: 'string', enum: ['list', 'css', 'both'] } } },
    label: () => 'Reading the web layout',
    async run({ what = 'both' } = {}) {
      if (!on()) throw new Error('This document is not a web layout. Extensions > Web Layout > Convert to Web Layout makes it one (command web.convert).');
      const m = await measured();
      return [what !== 'css' && m.list, what !== 'list' && m.css].filter(Boolean).join('\n\n');
    },
  });

  start();
  const bar = mountBar(), alone = isolateButtons(), seen = new Map();   // document tab's board and where it was
  // One size at a time: when its place among the others changes (one came, went
  // or was widened), or undo brings another one back, the view goes along.
  const follow = () => {
    if (!on() || layout.view.all) { seen.clear(); return; }
    const b = activeBoard(ed.doc), was = seen.get('at');
    seen.set('at', { path: ed.filePath, name: ed.docName, id: b.id, x: b.x, w: b.width });
    if (!was || was.name !== ed.docName || was.path !== ed.filePath) return;
    if (was.id === b.id) { if (was.x !== b.x) panBy(-(b.x - was.x) * ed.view.zoom, 0); return; }
    const p = toScreen(b.x, 0), q = toScreen(b.x + b.width, 0), r = document.getElementById('canvas').clientWidth;
    if (q.x < 40 || p.x > r - 40) layout.show(b);
  };
  api.onChange(() => { bar.render(); follow(); });
  api.render.overlay('isolate', () => { alone.render(); return ''; });
  api.medium.follow(() => alone.render());   // the overlay isn't asked in another medium
  bar.render();
  api.onDispose(() => { stop(); bar.remove(); alone.remove(); });
}
