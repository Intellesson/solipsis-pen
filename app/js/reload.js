// Reloading the page without losing work: the session (editor.js
// exportSession) is handed to the main process, the page reloads, and app.js
// takes it back before anything else opens. Used when the app's files or
// extensions changed, or a version of the workspace was restored.
//
// Other parts of the page may carry their own state across too, through
// keep(name, { save, restore }): the Agent Backdoor keeps its chat and the
// run under way, which an agent reloading the page mid-run must not lose.

import { exportSession } from './editor.js';
import { notify } from './dialog.js';
import * as loading from './loading.js';

const parts = new Map();   // name -> { save, restore }

export function keep(name, part) { parts.set(name, part); }

// A page still starting hasn't taken back the work from before the last
// reload (its tabs, app.js), so a reload asked for meanwhile waits until it
// has: stashing earlier carried only an empty document across, and every
// tab was lost (two reloads close together, as an outside edit makes).
let markStarted;
const started = new Promise((resolve) => { markStarted = resolve; });
export const pageStarted = () => markStarted();

// What has to be put away before the page goes (tabs.js: documents too big to
// hand over in one go, which stopped the page). One that fails stops the reload.
const before = new Set();
export const beforeReload = (fn) => { before.add(fn); return () => before.delete(fn); };

let going = null;
export function reloadKeepingWork() {
  going ||= reload().catch((err) => {
    console.error('Not reloaded:', err);
    notify(`The page was not reloaded, since your work could not be kept:\n${err.message}`);
  }).finally(() => { going = null; });
  return going;
}

async function reload() {
  await started;
  // A file being opened or saved finishes first.
  for (const end = Date.now() + 15000; loading.busy() && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
  for (const fn of before) await fn();
  let session = exportSession();
  session.parts = {};
  for (const [name, part] of parts) {
    try { session.parts[name] = part.save(); } catch (err) { console.error(`Could not keep ${name} across the reload:`, err); }
  }
  try {
    await window.bridge?.stash?.(session);
  } catch {
    // Something in it couldn't be copied across: send it as plain JSON instead.
    session = JSON.parse(JSON.stringify(session));
    await window.bridge?.stash?.(session);
  }
  window.bridge?.reload?.();
}

// The parts kept by the page before (app.js, after importSession).
export function restoreParts(saved) {
  if (!saved || typeof saved !== 'object') return;
  for (const [name, part] of parts) {
    if (!(name in saved)) continue;
    try { part.restore(saved[name]); } catch (err) { console.error(`Could not bring back ${name} after the reload:`, err); }
  }
}
