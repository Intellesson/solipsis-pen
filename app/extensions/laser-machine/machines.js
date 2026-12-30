// The user's machines, kept on this computer and never in a document: { id,
// name, …a value for each machine field }. An extension that learns something
// about the machine (Find Bed Size) saves it with setMachine().

import { ed, checkpoint, changed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { load, store, plainName, machineFields, cleanValue, bedOf } from '/ext/lasercutting/index.js';

const FIRST = { id: 'laser', name: 'My Laser' };

function saved() {
  const v = load('machines', {});
  const list = (Array.isArray(v.list) ? v.list : []).filter((m) => m && typeof m.id === 'string');
  return { now: v.now, list: list.length ? list : [FIRST] };
}
export const machineList = () => saved().list;
export const currentMachine = () => { const { now, list } = saved(); return list.find((m) => m.id === now) || list[0]; };

// Saves what fn does to the machines. No sheet changes size with the bed.
function save(fn) {
  const all = structuredClone(saved());
  fn(all);
  store('machines', all);
  changed('selection');
}

export function setMachine(values) {
  const id = currentMachine().id, fields = Object.fromEntries(machineFields.values().map((f) => [f.key, f]));
  save((all) => {
    const m = all.list.find((x) => x.id === id);
    for (const [k, v] of Object.entries(values)) {
      if (k === 'name') { m.name = plainName(v, m.name); continue; }
      const got = fields[k] && cleanValue(fields[k], v);
      if (got !== undefined) m[k] = got; else if (v === null) delete m[k];
    }
  });
}
export const useMachine = (id) => save((all) => { all.now = id; });
export function newMachine(from = null) {
  const id = `m-${Date.now().toString(36)}`;
  save((all) => { all.list.push({ ...(from || {}), id, name: from ? `${from.name} copy` : 'New Laser' }); all.now = id; });
}
export function dropMachine(id) {
  save((all) => { all.list = all.list.filter((m) => m.id !== id); if (all.now === id) all.now = all.list[0]?.id; });
}

// Sheet to Bed, the one thing that changes a sheet: the active one becomes the
// size of the bed, its bottom left corner staying where it is.
export function sheetToBed() {
  const board = activeBoard(ed.doc), { x, y, width, height } = bedOf(board);
  if (board.width === width && board.height === height) return;
  checkpoint();
  Object.assign(board, { x, y, width, height });
  changed();
}
