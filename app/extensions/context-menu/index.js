// The canvas's right-click menu, as Illustrator's: right-clicking an object
// that isn't selected selects it (its whole group, as a click would), then a
// menu offers what can be done with the selection. Items are the app's
// commands; one whose command has gone with its extension isn't shown, and
// one that can't act on the selection is greyed. Commands another extension
// offers for the selection (commands.add's offer()) come first.

import { ed, select, selectedObjects, expandUnits, canUndo, canRedo } from '/js/editor.js';
import { idUnder } from '/js/hit.js';
import { run, isTyping } from '/js/commands.js';
import { commands, offeredCommands } from '/js/registry.js';
import { popup } from '/js/popup.js';
import { findObject } from '/js/doc.js';

// [label, command id, whether it can act now] or null for a line.
function items() {
  const objs = selectedObjects();
  const n = objs.length;
  const grouped = objs.some((o) => o.groups);
  const cmd = (label, id, on = true) => (commands.has(id) ? [label, on ? () => run(id) : null] : undefined);
  const sub = (label, list) => {
    const rows = tidy(list);
    return rows.length ? [label, null, rows] : undefined;
  };
  // What other extensions offer for the selection now (commands.add's offer()).
  const offered = offeredCommands().map(([label, id]) => [label, () => run(id)]);
  return tidy([
    ...offered,
    null,
    cmd('Undo', 'edit.undo', canUndo()),
    cmd('Redo', 'edit.redo', canRedo()),
    null,
    cmd('Cut', 'edit.cut', n > 0),
    cmd('Copy', 'edit.copy', n > 0),
    cmd('Paste', 'edit.paste'),
    null,
    ed.isolate ? cmd('Exit Isolation Mode', 'object.isolate') : cmd('Isolate Selected Group', 'object.isolate', grouped),
    cmd('Group', 'object.group', n > 0),
    cmd('Ungroup', 'object.ungroup', grouped),
    cmd('Join', 'object.join', n > 0),
    cmd('Expand', 'object.expand', n > 0),
    null,
    objs.some((o) => o.clip) ? cmd('Release Clipping Mask', 'object.release-clip') : cmd('Make Clipping Mask', 'object.clip', n > 1),
    objs.some((o) => o.subs && !o.text) ? cmd('Release Compound Path', 'object.release-compound') : cmd('Make Compound Path', 'object.compound', n > 1),
    null,
    sub('Transform', [
      cmd('Transform Again', 'object.transform-again', n > 0),
      null,
      cmd('Move…', 'transform.move', n > 0),
      cmd('Rotate…', 'transform.rotate', n > 0),
      cmd('Reflect…', 'transform.reflect', n > 0),
      cmd('Scale…', 'transform.scale', n > 0),
      cmd('Shear…', 'transform.shear', n > 0),
    ]),
    sub('Arrange', [
      cmd('Bring to Front', 'object.front', n > 0),
      cmd('Bring Forward', 'object.forward', n > 0),
      cmd('Send Backward', 'object.backward', n > 0),
      cmd('Send to Back', 'object.back', n > 0),
    ]),
    sub('Select', [
      cmd('All', 'edit.select-all'),
      cmd('Deselect', 'edit.deselect', n > 0),
    ]),
    null,
    sub('Collect For Export', [
      cmd('As Single Asset', 'assets.add-single', n > 0),
      cmd('As Multiple Assets', 'assets.add-multiple', n > 0),
    ]),
  ]);
}

// Drops missing items, and lines at the ends or next to each other.
function tidy(list) {
  const out = [];
  for (const it of list) {
    if (it === undefined) continue;
    if (it === null && (!out.length || out[out.length - 1] === null)) continue;
    out.push(it);
  }
  while (out.length && out[out.length - 1] === null) out.pop();
  return out;
}

function onContext(e) {
  if (!e.target.closest?.('#canvas') || isTyping()) return;
  e.preventDefault();
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (id && !ed.selection.has(id) && findObject(ed.doc, id)) select(expandUnits([id]));
  popup(e.clientX, e.clientY, items());
}

export function activate(api) {
  document.addEventListener('contextmenu', onContext);
  api.onDispose(() => document.removeEventListener('contextmenu', onContext));
}
