// What a laser job is made of, as lists other extensions add to. Every add…()
// takes the extension's own api, and what it added goes when it is turned off.
//
//   addMode(api, { id, name, fields, make(op, job) })
//     A way of burning (Line, Fill). make() gives op's paths:
//     [{ pts: [{ x, y, s? }], closed?, raster?, outline? }], in mm from the
//     bed's top left. s is the share of the cut's power, 0 to 1, used on the
//     way to that point (1 if left out; 0 moves at cutting speed, laser off).
//     raster: paths that stay in the order given.
//   addField(api, field)
//     A setting cuts have: { key, label, unit?, value, min?, max?, step?,
//     options?, check?, title?, modes? }. modes: only in those modes.
//   addSorter(api, { id, name, sort(shapes, doc, job), cuts?(doc), start?(doc), describe?(doc), clear?(doc, keys) })
//     Which shape gets which cut: ops [{ id, name, color, cut, shapes }] in the
//     order they burn. cuts() lists the settings in use, without the artwork.
//     The last one added is used. Without one, everything is one cut with the
//     default settings.
//   addSource(api, { id, name, list(), current(doc), use(doc, id), values(doc, purpose), start?(doc) })
//     Where a cut's numbers come from (Materials), by its purpose.
//   addPurpose(api, { id, name })
//     What a cut is for: Cut, Score, Engrave.
//   addStage(api, { id, at, order?, run(target, job) })
//     A step on the way to the job. at 'shapes': an op before its mode runs;
//     'paths': an op after; 'job': the whole job.
//   addMachineField(api, field), addMachines(api, { id, current(), start?(doc) })
//     What there is to know about a machine, and the machine in use.
//   bedOf(board), primaryBoard(doc)
//     The bed is no artboard and changes none: it lies round a sheet, which is in
//     its bottom left corner. The canvas shows it round the first sheet; the
//     others are jobs of their own, each in that corner in its turn.
//   addOutput(api, { id, name, run(job?) })
//     Somewhere a job goes (G-code).
//   addQuickAction(api, { id, label, command })
//     A button in Properties while nothing is selected.

import { registry } from '/js/registry.js';
import { ed, checkpoint, changed } from '/js/editor.js';
import { ID } from '/js/brand.js';
import { pagesOf } from '/js/boards.js';

export const PT = 72 / 25.4;   // points in a millimetre
export const KEY = 'laser';    // doc.ext: the document is in this medium
export const SHAPE = 'laser-shape';   // obj.ext: settings of its own

export const cutModes = registry('cut modes');
export const cutFields = registry('cut fields');
export const sorters = registry('cut sorters');
export const sources = registry('cut sources');
export const purposes = registry('cut purposes');
export const stages = registry('cut stages');
export const machineFields = registry('machine fields');
export const machines = registry('machines');
export const outputs = registry('job outputs');
export const quickActions = registry('laser quick actions');

export const isLaser = (doc = ed.doc) => !!doc?.ext?.[KEY];

const adder = (reg, needs, key = 'id') => (api, def) => {
  for (const k of [key, ...needs]) if (!def?.[k]) throw new Error(`${reg.kind}: ${def?.[key] || 'an entry'} needs ${k}`);
  return reg.add(def[key], def, api.id);
};
export const addMode = adder(cutModes, ['name', 'make']);
export const addField = adder(cutFields, ['label'], 'key');
export const addSorter = adder(sorters, ['name', 'sort']);
export const addSource = adder(sources, ['name', 'list', 'current', 'use', 'values']);
export const addPurpose = adder(purposes, ['name']);
export const addStage = adder(stages, ['at', 'run']);
export const addMachineField = adder(machineFields, ['label'], 'key');
export const addMachines = adder(machines, ['current']);
export const addOutput = adder(outputs, ['name', 'run']);
export const addQuickAction = adder(quickActions, ['label', 'command']);

// ---------- settings ----------

const kindOf = (f) => (f.check ? 'check' : f.options ? 'options' : f.text || f.lines ? 'text' : 'number');

// v as field f takes it, or undefined when it won't do.
export function cleanValue(f, v) {
  const kind = kindOf(f);
  if (kind === 'check') return typeof v === 'boolean' ? v : undefined;
  if (kind === 'options') return f.options.some(([k]) => k === v) ? v : undefined;
  if (kind === 'text') return typeof v === 'string' ? v.replace(/\r/g, '').replace(f.lines ? /[^\x20-\x7e\n]/g : /[^\x20-\x7e]/g, '').slice(0, f.lines ? 4000 : 200) : undefined;
  if (v === '' || v === null || v === undefined || !Number.isFinite(Number(v))) return undefined;
  const n = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, Number(v)));
  return f.step === 1 ? Math.round(n) : Math.round(n * 1e4) / 1e4;
}

export const allFields = () => [...cutFields.values(), ...cutModes.values().flatMap((m) => m.fields || [])];
export const fieldsFor = (mode) => [
  ...cutFields.values().filter((f) => !f.modes || f.modes.includes(mode)), ...(cutModes.get(mode)?.fields || []),
];
export const defaultsOf = (list) => Object.fromEntries(list.map((f) => [f.key, f.value]));

// Settings from a file or an agent. Those of an extension that is off are kept
// while they are plain values.
export function cleanCut(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {}, list = allFields();
  for (const [k, val] of Object.entries(v).slice(0, 60)) {
    if (!/^[a-z][A-Za-z0-9]{0,30}$/.test(k)) continue;
    const known = list.filter((f) => f.key === k);
    const got = known.length ? known.map((f) => cleanValue(f, val)).find((x) => x !== undefined)
      : typeof val === 'boolean' || Number.isFinite(val) || (typeof val === 'string' && /^[\w -]{0,40}$/.test(val)) ? val : undefined;
    if (got !== undefined) out[k] = got;
  }
  return out;
}

// The settings a cut of this mode and purpose ends up with: the mode's own,
// then what the sources say (the material), then what was typed for it.
export function resolveCut({ mode, purpose, own }, doc = ed.doc) {
  const used = cutModes.has(mode) ? mode : mode || cutModes.ids()[0] || '';
  const out = { ...defaultsOf(fieldsFor(used)) };
  for (const s of sources.values()) Object.assign(out, cleanCut(s.values(doc, purpose) || {}));
  return { ...out, ...cleanCut(own), mode: used, purpose };
}

export const sorterNow = () => sorters.values().at(-1) || null;

export function machineNow() {
  const list = machineFields.values(), out = defaultsOf(list), own = machines.values().at(-1)?.current() || {};
  for (const f of list) { const v = cleanValue(f, own[f.key]); if (v !== undefined) out[f.key] = v; }
  return { name: String(own.name || 'Laser'), ...out };
}

export const primaryBoard = (doc = ed.doc) => pagesOf(doc)[0];
export function bedOf(board) {
  const m = machineNow(), width = m.width * PT, height = m.height * PT;
  return { id: board.id, name: board.name, x: board.x, y: board.y + board.height - height, width, height };
}

// Takes a material (or whatever a source offers): what was typed over the
// settings it gives goes, so its numbers are the ones that count. One step.
export function useSource(id, choice) {
  const s = sources.get(id);
  if (!s) return;
  checkpoint();
  s.use(ed.doc, choice);
  sorterNow()?.clear?.(ed.doc, (purpose) => Object.keys(s.values(ed.doc, purpose) || {}));
  changed();
}

// ---------- the user's own, kept on this computer ----------

const at = (k) => `${ID}.laser.${k}`;
export function load(k, fallback) {
  try { const v = JSON.parse(localStorage.getItem(at(k))); return v ?? fallback; } catch { return fallback; }
}
export function store(k, v) { try { localStorage.setItem(at(k), JSON.stringify(v)); return true; } catch { return false; } }

export const plainName = (v, fallback = '') => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || fallback;
