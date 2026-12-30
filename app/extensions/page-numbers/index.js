// Automatic page numbers, in any document: every page numbered from a style
// (doc.pageNumbers), on a badge, over all its artwork, on the canvas and in
// every export. page-numbers.js places and draws them, page-numbers-dialog.js
// is Type > Page Numbers…, page-numbers-adopt.js takes over numbers placed by
// hand. What a page asks of its number (board.number) and the cleaning of
// both are the document's (/js/boards.js, /js/doc.js), so a document keeps
// them with this extension off; it just shows none.

import { ed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { setPageNumber } from '/js/boards.js';
import { finishType } from '/js/tools/type.js';
import { numbersReady, numbersOver, numbersAsArt, canvasNumbers, numberMarks, numberGesture } from './page-numbers.js';
import { pageNumbersDialog } from './page-numbers-dialog.js';
import { useSelection, replaceHandPlaced } from './page-numbers-adopt.js';

const TYPE = '&Type', THIS_PAGE = '&Type/Page Number on &This Page';

export function activate(api) {
  api.css('page-numbers.css');

  // Exports wait for the numbers' fonts, then draw them over each page, and
  // .ai gets them as a top layer of plain artwork.
  api.render.ready('fonts', (doc) => numbersReady(doc));
  api.render.exportLayer({ id: 'numbers', name: 'Page Numbers', draw: numbersOver, art: numbersAsArt });

  // On the canvas, where the Selection tool can pick one: drag it to another
  // place, Delete hides it, a double-click opens the dialog.
  api.render.layer({
    id: 'page-numbers',
    items: () => canvasNumbers(),
    live: () => !!ed.ui.numberDrag,
    marks: numberMarks,
    gesture: numberGesture,
  });

  // The Type menu, as Illustrator's has its page numbering. This Page is the active board.
  const page = (choice) => () => setPageNumber([activeBoard(ed.doc).id], choice);
  api.commands.add('type.page-numbers', () => { finishType(); pageNumbersDialog(); }, { label: 'Page &Numbers…', menu: TYPE, separator: true, dialog: true });
  api.commands.add('type.number-default', page('default'), { label: '&Default', menu: THIS_PAGE });
  api.commands.add('type.number-top', page('top'), { label: '&Top', menu: THIS_PAGE });
  api.commands.add('type.number-bottom', page('bottom'), { label: '&Bottom', menu: THIS_PAGE });
  api.commands.add('type.number-hidden', page('hidden'), { label: '&Hidden', menu: THIS_PAGE });
  api.commands.add('type.number-from-selection', () => { finishType(); useSelection(); }, { label: '&Use Selection as Page Number', menu: TYPE });
  api.commands.add('type.replace-numbers', () => { finishType(); replaceHandPlaced(); }, { label: '&Replace Hand-Placed Numbers…', menu: TYPE, dialog: true });

  api.onDispose(() => numberGesture.drop());
}
