// Laser's Own Software: a "board" that is the program the laser came with. The
// job goes to it as a file (electron/laser-link.js opens it), so this works for
// a laser nothing else can talk to. Speed and power are set there.

import { ed, flash } from '/js/editor.js';
import { notify } from '/js/dialog.js';
import { activeBoard } from '/js/doc.js';
import { boardTitle, pagesOf } from '/js/boards.js';
import { toSVG, exportReady } from '/js/markup.js';
import { docName } from '/js/formats.js';
import { PT, addMachineField, buildJob, machineNow } from '/ext/lasercutting/index.js';
import { addLanguage } from '/ext/laser-connection/index.js';
import { gcodeOf } from '/ext/laser-gcode/index.js';
import { dxfFrom } from '/ext/format-dxf/index.js';

const mm = (v) => Math.round((v / PT) * 1000) / 1000;

async function fileOf(kind, board) {
  if (kind === 'gcode') { const job = await buildJob({ board }); if (!job.ops.length) throw new Error('There is nothing to cut or engrave.'); return gcodeOf(job); }
  await exportReady(ed.doc);
  if (kind === 'svg') return toSVG(ed.doc, { board, crop: true, size: `width="${mm(board.width)}mm" height="${mm(board.height)}mm"` });
  const { of, pictures } = dxfFrom(ed.doc, { curves: 'polyline', fills: 'none' }), text = await of(board);
  if (pictures.size) notify('Pictures were left out: DXF has no place for them.', 'Choose SVG under File for Its Own Software in Window > Laser if the program opens that.');
  return text;
}

async function handOver() {
  const { laser } = window.bridge || {};
  let name = await laser?.program();
  if (laser && !name) name = await laser.program(true);
  if (!name) return;
  const board = activeBoard(ed.doc), kind = machineNow().ownFile, title = docName().replace(/\.\w+$/, '');
  const text = await fileOf(kind, board);
  await laser.handOver(pagesOf().length > 1 ? `${title} ${boardTitle(ed.doc, board)}` : title, kind, text);
  flash(`Opened in ${name}.`);
}

export function activate(api) {
  addMachineField(api, { key: 'ownFile', label: 'File for Its Own Software', value: 'dxf', options: [['dxf', 'DXF'], ['svg', 'SVG'], ['gcode', 'G-code']] });
  // handOver: Run Job calls it in place of connecting.
  addLanguage(api, { id: 'own-software', name: 'Its Own Software', handOver, async start() { throw new Error('This laser only listens to its own software: press Begin Job.'); } });
  api.commands.add('laser.own-program', async () => { const n = await window.bridge?.laser?.program(true); if (n) flash(`Jobs open in ${n}.`); }, { label: '&Choose Its Own Software…', menu: 'E&xtensions/&Lasercutting', dialog: true });
}
