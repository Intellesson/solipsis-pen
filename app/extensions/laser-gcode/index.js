// G-code Export: File > Export > G-code, and what a machine needs told about
// it. gcode.js writes it.

import { ed } from '/js/editor.js';
import { ask, choose, notify } from '/js/dialog.js';
import { pagesOf, boardTitle } from '/js/boards.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';
import { addField, addMachineField, addOutput, addQuickAction, buildJob, isLaser } from '/ext/lasercutting/index.js';
import { gcodeOf } from './gcode.js';

export { gcodeOf };

async function run() {
  if (!isLaser()) { notify('Only a lasercutting document can be exported as G-code.'); return; }
  let v = {};
  if (pagesOf().length > 1) { v = await ask('Export as G-code', boardField()); if (!v) return; }
  const jobs = new Map(), said = [];
  await exporting('gcode', async () => { for (const b of boardsFor(v)) { const j = await buildJob({ board: b }); if (j.ops.length) jobs.set(b, j); for (const w of j.warnings) said.push(pagesOf().length > 1 ? `${boardTitle(ed.doc, b)}: ${w}` : w); } });
  if (!jobs.size) { notify('There is nothing to cut or engrave.', said.join('\n')); return; }
  if (said.length && await choose('Export this job anyway?', { detail: said.join('\n'), buttons: ['Export', 'Cancel'], defaultId: 1, cancelId: 1 }) !== 0) return;
  await exportBoards('gcode', [...jobs.keys()], (b) => gcodeOf(jobs.get(b)));
}

export function activate(api) {
  api.formats.add({ id: 'gcode', name: 'G-code', exts: ['gcode', 'nc', 'gc'], order: 19, export: { label: '&G-code…', order: 19, run } });
  addOutput(api, { id: 'gcode', name: 'Export G-code', run });
  addQuickAction(api, { id: 'gcode', label: 'Export G-code', command: 'file.export-gcode' });

  addField(api, { key: 'air', label: 'Air Assist', value: false, check: true });
  addMachineField(api, { key: 'maxS', label: 'Full Power', unit: 'S', value: 1000, min: 1, max: 100000, step: 1, title: 'The S value for 100% power' });
  addMachineField(api, { key: 'laserOn', label: 'Laser On', value: 'M4', options: [['M4', 'M4 Follows Speed'], ['M3', 'M3 Steady'], ['M106', 'M106 Fan Output']] });
  addMachineField(api, { key: 'powerApart', label: 'Power on Own Line', value: false, check: true, title: 'For machines that don\'t take S in a move' });
  addMachineField(api, { key: 'finish', label: 'At the End', value: 'origin', options: [['origin', 'Go to Origin'], ['stay', 'Stay There']] });
  addMachineField(api, { key: 'airOn', label: 'Air On', value: 'M8', text: true });
  addMachineField(api, { key: 'airOff', label: 'Air Off', value: 'M9', text: true });
  addMachineField(api, { key: 'startLines', label: 'Start G-code', value: '', lines: true });
  addMachineField(api, { key: 'endLines', label: 'End G-code', value: '', lines: true });
}
