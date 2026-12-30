// Medium: what a document is made as. This extension is the library
// (the Medium menu, also in Extensions; the document's own ticked). Each medium is an
// extension of its own with "requires": ["medium"], of one of three kinds:
//
//   a document mode   api.doc.mode({ id, name, … }) (/js/boards.js lists the
//                     hooks): the document is turned into it. It is listed
//                     here by itself. Print Pages is one.
//   a plain medium    addMedium(api, { id, name, is(), start() }). Artboards
//                     is the only one: a document in no mode.
//   a view            addMedium(api, { id, name, enter(), leave() }): shows
//                     the document another way and changes nothing in it.
//                     Page Previews is one. Choosing any other medium leaves
//                     it; so does leaveView().
//
// sidePanels in either says which panels have no button in the dock meanwhile
// (/js/boards.js).
//
// Every medium is the command mode.<id>, and a button in the dock's Medium box
// (icon: drawn on the 24 grid, in api.doc.mode() or addMedium()).

import { ed, behindScreen } from '/js/editor.js';
import { choose as question } from '/js/dialog.js';

import { modes } from '/js/registry.js';
import { modeOf, switchMode } from '/js/boards.js';
import { refreshMenu } from '/js/menus.js';
import { dockBox, setViewPanels } from '/js/dock.js';
import { run } from '/js/commands.js';

// In the menu bar after View, and first in Extensions.
const MENUS = [{ path: '&Medium', at: 'View' }, { path: 'E&xtensions/&Medium', first: true }];
const mediums = new Map();   // id -> what addMedium() was given
const PLAIN = '<rect x="5" y="4" width="14" height="16"/>';
let host = null, offs = [], view = null, box = null, rows = [];

export const viewing = () => view;
export function leaveView() {
  const was = view && mediums.get(view);
  view = null;
  if (was) { setViewPanels(null); was.leave(); refreshMenu(); box?.draw(); }
}

export async function choose(id) {
  picked = true;
  const m = mediums.get(id);
  if (m?.enter) {
    if (view === id || !ed.doc) return;
    leaveView();
    view = id;
    m.enter();
    setViewPanels(m.sidePanels);
    refreshMenu();
    box?.draw();
    return;
  }
  leaveView();
  if (m) await m.start(); else await switchMode(id);
}

// What the user opens is in the medium it was saved in. If that isn't the one
// they were in, they say which it is to be. The untitled document the app starts
// with is in no medium of theirs until they pick one.
let picked = false;
const documentMedium = () => { const m = modeOf(); return rows.find((r) => !r.view && (m ? modes.get(r.id) === m : mediums.get(r.id)?.is?.())) || null; };
const opens = {
  before(opening) {
    const own = ed.doc && !behindScreen() && (picked || modeOf() || ed.filePath || ed.dirty);
    opening.medium = own ? documentMedium()?.id : null;
  },
  async opened(opening) {
    const was = rows.find((r) => r.id === opening.medium), saved = documentMedium();
    if (!was || !saved || was.id === saved.id || behindScreen()) return;
    // Answered already, for the document chain this one is in.
    if (opening.answered) { if (opening.to === was.id) await switchMode(was.id); return; }
    const to = await question(`Open ${opening.name} in ${saved.label} or ${was.label}?`, {
      detail: `It is saved in ${saved.label}. You were in ${was.label}.`, buttons: [`${saved.label} (Saved)`, `${was.label} (Current)`], defaultId: 0, cancelId: 0,
    });
    opening.answered = true;
    opening.to = to === 1 ? was.id : null;
    if (to === 1) await switchMode(was.id);
  },
};

// The menu again: plain mediums, then the modes, then the views.
function build() {
  for (const off of offs) off();
  offs = [];
  rows = [];
  if (!host) return;
  const add = (id, name, checked, opts = {}) => {
    const command = `mode.${id}`, label = name.replace(/&/g, '');
    rows.push({ id, label, icon: opts.icon || PLAIN, on: checked, view: !!opts.view, command });
    offs.push(
      host.commands.add(command, () => choose(id), { label, dialog: !opts.view }),
      ...MENUS.map((m) => host.menus.add({ ...m, label: name.includes('&') ? name : `&${name}`, command, separator: opts.separator, checked: () => !!ed.doc && checked() })),
    );
  };
  const all = [...mediums.values()];
  for (const m of all) if (!m.enter) add(m.id, m.name, () => !view && !!m.is(), { icon: m.icon });
  for (const [id, m] of modes.entries()) if (!mediums.has(id)) add(id, String(m.name || id), () => !view && modeOf() === modes.get(id), { icon: m.icon });
  all.filter((m) => m.enter).forEach((m, i) => add(m.id, m.name, () => view === m.id, { view: true, separator: !i, icon: m.icon }));
  box?.draw();
}

export function addMedium(api, m) {
  mediums.set(m.id, m);
  build();
  api.onDispose(() => {
    if (mediums.get(m.id) !== m) return;
    if (view === m.id) leaveView();
    mediums.delete(m.id);
    build();
  });
}

// The box in the dock: the document's medium lit, pressing another goes to it.
// Pressing the view that is on leaves it.
const boxRows = () => ({
  name: 'Medium',
  rows: rows.map((r) => {
    const active = !!ed.doc && r.on();
    return { id: r.id, label: r.label, title: r.label, icon: r.icon, active, run: () => { if (!active) run(r.command); else if (r.view) leaveView(); } };
  }),
});

export function activate(api) {
  host = api;
  box = dockBox(boxRows);
  let lit = '';
  api.onChange(() => {
    const now = rows.filter((r) => ed.doc && r.on()).map((r) => r.id).join();
    if (now !== lit) { lit = now; box?.draw(); }
  });
  api.formats.onOpen('ask', opens);
  const off = modes.onChange(build);
  build();
  api.onDispose(() => { leaveView(); off?.(); box?.remove(); box = null; host = null; offs = []; });
}
