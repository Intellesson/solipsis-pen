// Lasercutting: a medium whose artboards are sheets of material, on the machine's
// bed. It never changes their sizes, so they are as they were on the way back. It is a
// document mode (/js/boards.js lists the hooks) and the lists a laser job is
// made from. Nothing here knows about colours, materials, modes or G-code: each
// is an extension of its own ("medium": "lasercutting") that adds itself with
// the functions below.
//
//   library.js  the lists, and how to add to them: read this one first
//   art.js      the artwork as shapes, a colour and a use each
//   job.js      shapes -> ops -> paths; moves, time, where the machine puts it
//   form.js     settings as a form, for any panel

import { ed, flash } from '/js/editor.js';
import { fitAll } from '/js/view.js';
import * as lib from './library.js';

export * from './library.js';
export * from './job.js';
export * from './form.js';
export { shapesOf, coloursIn, colourOf, toPaper, fromPaper, polysOf, boundsMm } from './art.js';

// The laser warning sign, a burst and its beam in a triangle, in the dock's own colour.
const WARNING = '<path d="M12 3L22.200 20.700H1.800z"/>'
  + '<path d="M11 15.200h7M11 15.200H7.400M11 15.200v-4.500M11 15.200v3.300M11 15.200l2.500-2.500M11 15.200l-2.500-2.500M11 15.200l2.300 2.300M11 15.200l-2.300 2.300" stroke-width="0.900"/><circle cx="11" cy="15.200" r="1.300" class="solid"/>';

const mm = (v) => Math.round((v / lib.PT) * 10) / 10;

export function activate(api) {
  const { checkpoint, changed } = api.editor;
  api.css('laser.css');
  api.doc.extend(lib.KEY, (v) => (v && typeof v === 'object' ? { version: 1 } : undefined));
  api.doc.extend(lib.SHAPE, (v) => { const c = lib.cleanCut(v); return Object.keys(c).length ? c : undefined; });

  for (const [id, name] of [['engrave', 'Engrave'], ['score', 'Score'], ['cut', 'Cut']]) lib.addPurpose(api, { id, name });
  lib.addField(api, { key: 'speed', label: 'Speed', unit: 'mm/s', value: 20, min: 0.1, max: 10000 });
  lib.addField(api, { key: 'power', label: 'Power', unit: '%', value: 20, min: 0, max: 100 });
  lib.addField(api, { key: 'passes', label: 'Passes', value: 1, min: 1, max: 100, step: 1 });
  lib.addMachineField(api, { key: 'width', label: 'Bed Width', unit: 'mm', value: 400, min: 1, max: 10000 });
  lib.addMachineField(api, { key: 'height', label: 'Bed Height', unit: 'mm', value: 400, min: 1, max: 10000 });
  lib.addMachineField(api, { key: 'origin', label: 'Origin', value: 'bl', options: [['bl', 'Bottom Left'], ['tl', 'Top Left'], ['br', 'Bottom Right'], ['tr', 'Top Right'], ['c', 'Center']] });
  lib.addMachineField(api, { key: 'start', label: 'Start From', value: 'board', options: [['board', 'Bed'], ['art', 'Artwork']], title: 'What the origin is a corner of' });
  lib.addMachineField(api, { key: 'rapid', label: 'Travel Speed', unit: 'mm/s', value: 100, min: 1, max: 10000 });
  lib.addMachineField(api, { key: 'accel', label: 'Acceleration', unit: 'mm/s²', value: 1000, min: 1, max: 100000, title: 'Used for the time estimate' });

  function start() {
    if (lib.isLaser()) { flash('This is already a lasercutting document.'); return; }
    checkpoint();
    ed.doc.ext = { ...ed.doc.ext, [lib.KEY]: { version: 1 } };
    for (const b of ed.doc.artboards) b.name = b.name.replace(/^Artboard (\d+)$/, 'Sheet $1');
    // What the user starts every job with: their bed, their material, their layers.
    for (const s of [...lib.machines.values(), ...lib.sources.values()]) s.start?.(ed.doc);
    lib.sorterNow()?.start?.(ed.doc);
    changed();
    fitAll([...ed.doc.artboards, lib.bedOf(lib.primaryBoard())]);
  }
  function release() {
    checkpoint();
    const { [lib.KEY]: _, ...rest } = ed.doc.ext || {};
    if (Object.keys(rest).length) ed.doc.ext = rest; else delete ed.doc.ext;
    for (const b of ed.doc.artboards) b.name = b.name.replace(/^Sheet (\d+)$/, 'Artboard $1');
    changed();
  }

  api.doc.mode({
    id: 'lasercutting',
    name: 'Lasercutting',
    icon: WARNING,
    is: lib.isLaser,
    // Of no use on the laser: no button in the dock (they still open from Window or the library).
    sidePanels: { hide: ['gradient', 'transparency', 'effects', 'appearance', 'graphic-styles', 'brushes', 'symbols', 'color-guide', 'mask-manager', 'links',
      'shrink-originals', 'opentype', 'char-styles', 'para-styles', 'tabs', 'separations', 'preflight', 'assets'] },
    note: (doc, board) => `\n${mm(board.width)} × ${mm(board.height)} mm`,
    boardKind: () => 'Sheet',
    boardWord: 'Sheet',
    boardsName: 'Sheets',
    get quickActions() { return lib.quickActions.values().map((q) => [q.label, q.command]); },
    describe: (doc) => {
      const m = lib.machineNow();
      return [
        `This is a lasercutting document: boards are sheets of material, and 1 mm is ${lib.PT.toFixed(4)} px. White is never burned.`,
        `Machine: ${m.name}, bed ${m.width} × ${m.height} mm, drawn round the first sheet, which is in its bottom left corner. Sheets keep their own sizes.`,
        ...lib.sources.values().map((s) => `${s.name}: ${s.list().find((k) => k.id === s.current(doc))?.name || 'none'}.`),
        ...(lib.sorterNow()?.describe?.(doc) || []),
      ];
    },
    offer: { text: 'Turn the artboards into sheets of material to cut and engrave.', label: 'Convert to Lasercutting', start },
    release,
  });
}
