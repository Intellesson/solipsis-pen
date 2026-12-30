// What the pointer is on: the topmost object there, passing through shadows
// that are pictures (shades.js) to what lies under them.

import { ed } from './editor.js';
import { findObject } from './doc.js';
import { isShade } from './shades.js';

// Whether a press on o goes through it. Not while its group is isolated, nor
// once it was selected on its own.
export function seeThrough(o) {
  if (!o?.image || !o.groups?.length || !isShade(ed.doc, o)) return false;
  const g = o.groups[o.groups.length - 1];
  if (ed.isolate === g) return false;
  if (!ed.selection.has(o.id)) return true;
  const f = findObject(ed.doc, o.id), next = f.layer.objects[f.index + 1];
  return !!next?.groups?.includes(g) && ed.selection.has(next.id);
}

// The id of the object a pointer event is on, or null.
export function idUnder(e) {
  const id = e.target.closest?.('[data-id]')?.dataset.id;
  if (!id || !seeThrough(findObject(ed.doc, id)?.obj)) return id || null;
  const passed = new Set([id]);
  for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
    const at = el.closest('#canvas [data-id]')?.dataset.id;
    if (!at || passed.has(at)) continue;
    if (!seeThrough(findObject(ed.doc, at)?.obj)) return at;
    passed.add(at);
  }
  return null;
}
