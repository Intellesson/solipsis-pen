// The review: changes to the app go live at once, and stand out until the
// user accepts them. The workspace (electron/workspace.js) says what is
// waiting, by unit: an extension (extensions/<id>) or a replaced app file.
//
// Everything a waiting extension added is marked: its toolbar buttons, dock
// buttons and panels, Properties sections (data-pending, styled in
// styles.css) and menu items (a stark dot, electron/menu.js). A replaced app
// file marks the tools, panels and commands it was changed for
// (library-state.js). Other files and removed extensions can't be pointed at,
// so the Changes button in the dock glows while anything waits (dock.js,
// app/extensions/versions). Right-clicking a marked part accepts or undoes its
// change.
//
// It glows too for the user's mods that the app has changed under
// (electron/mod-check.js), which the Changes panel lists for the agent.

import { confirm } from './dialog.js';
import { refreshMenu } from './menus.js';
import { readModded, moddedNow } from './library-state.js';

let waiting = [];               // [{ unit, kind, id | path, change }]
let mods = [];                  // [{ unit, name, lines }]
let byOwner = new Map();        // extension id, or part of the Tools Library -> 'new' | 'changed'
const listeners = new Set();

// 'new' or 'changed' while what owner added is waiting for review, else null.
export const pendingOf = (owner) => (owner && owner !== 'core' ? byOwner.get(owner) || null : null);
export const waitingChanges = () => waiting;
export const modsToUpdate = () => mods;
export function onReview(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Marks el as belonging to owner's waiting change, or unmarks it.
export function mark(el, owner) {
  if (!el) return;
  const p = pendingOf(owner);
  if (p) { el.dataset.pending = p; el.dataset.pendingOwner = owner; }
  else { delete el.dataset.pending; delete el.dataset.pendingOwner; }
}

export async function refreshReview() {
  try {
    [waiting, mods] = await Promise.all([window.bridge?.workspace?.review?.() || [], window.bridge?.workspace?.mods?.() || []]);
  } catch {
    waiting = [];
  }
  byOwner = new Map(waiting.filter((w) => w.kind === 'extension' && w.change !== 'removed').map((w) => [w.id, w.change]));
  const files = new Set(waiting.filter((w) => w.kind === 'file' && w.change !== 'removed').map((w) => w.path));
  for (const [id, m] of await readModded()) if (m.files.some((f) => files.has(f))) byOwner.set(id, 'changed');
  for (const fn of [...listeners]) { try { fn(); } catch (err) { console.error(err); } }
  refreshMenu();
}

export async function acceptChanges(units = null) {
  await window.bridge?.workspace?.accept?.(units);
  await refreshReview();
}
// Undoes a unit's change; the main process reloads the page, keeping the work.
export async function rejectChange(unit) {
  await window.bridge?.workspace?.reject?.(unit);
}

// The waiting units an owner's mark stands for: an extension's folder, or the
// changed files of a part of the Tools Library.
const unitsOf = (owner) => waiting.filter((w) => (w.kind === 'extension' ? w.id === owner : moddedNow().get(owner)?.files.includes(w.path))).map((w) => w.unit);
export const describeChange = (w) => (w.kind === 'extension' ? `the ${w.id} extension` : w.path);

// What waits, in words for the Changes button in the dock, or '' (dock.js).
export const waitingNote = () => [
  waiting.length && `${waiting.length} change${waiting.length === 1 ? '' : 's'} to review`,
  mods.length && `${mods.length} mod${mods.length === 1 ? '' : 's'} to update`,
].filter(Boolean).join(', ');

// ---------- right-click on a marked part ----------
document.addEventListener('contextmenu', async (e) => {
  const el = e.target.closest?.('[data-pending-owner]'), units = el ? unitsOf(el.dataset.pendingOwner) : [];
  if (!units.length) return;
  e.preventDefault();
  e.stopPropagation();
  const owner = el.dataset.pendingOwner, [kind, id] = owner.split(':'), at = [e.clientX, e.clientY];
  const [{ popup }, { panelName }, { TOOLS }] = await Promise.all([import('./popup.js'), import('./dock.js'), import('./toolbar.js')]);
  const name = !id ? owner : kind === 'tool' ? TOOLS[id]?.[0] || id : panelName(id);
  popup(...at, [
    [`Accept the Change to ${name}`, () => acceptChanges(units)],
    [`Undo the Change to ${name}`, async () => {
      if (await confirm(`Undo the change to ${id ? name : `the ${owner} extension`}?`, { detail: 'It goes back to what you last accepted, as a new version. Your open document is kept.', ok: 'Undo' })) for (const u of units) await rejectChange(u);
    }],
  ]);
}, true);

window.bridge?.workspace?.onChanged?.(() => refreshReview());
window.bridge?.workspace?.onMods?.(() => refreshReview());
