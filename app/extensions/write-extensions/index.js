// Write Extensions: Extensions > Write Extensions > New Extension… makes one
// of the user's own that already works and opens its code; Code on a card in
// the Extensions Library (extensions-library.js) opens that of one there is, a
// core one as a copy. Saving in the editor reloads the page by itself, as any
// edit from outside does (Versions).
//
// The files are written and the editor started by the main process
// (electron/extension-code.js): the page only names an extension. The same file
// in all the apps but for where flash() is.

import { flash } from '/js/editor.js';
import { ask, confirm, notify } from '/js/dialog.js';

const MENU = 'E&xtensions/&Write Extensions';

export function activate(api) {
  const bridge = window.bridge?.extensionCode;
  if (!bridge) return;
  const done = async (work) => {
    const r = await work.catch((err) => ({ error: String(err?.message || err) }));
    if (r?.error) notify(r.error);
    return r;
  };

  api.commands.add('extensions.new', async () => {
    const kinds = await bridge.kinds();
    const v = await ask('New Extension', [
      { key: 'name', label: 'Name', text: true, value: 'My Extension', max: 60 },
      { key: 'kind', label: 'Starts as', options: kinds, value: kinds[0][0] },
    ], ['Create']);
    if (v) await done(bridge.create(v.name, v.kind));
  }, { label: '&New Extension…', menu: MENU, dialog: true });

  // e: one of the library's, { id, name, source }.
  api.commands.add('extensions.code', async (e) => {
    if (!e?.id) return;
    if (e.source !== 'workspace' && !(await confirm(`Make a copy of ${e.name} to change?`, { detail: 'The copy is used in place of the original. Back to Original on its card undoes that.', ok: 'Make Copy' }))) return;
    await done(bridge.open(e.id));
  });

  api.commands.add('extensions.guide', () => done(bridge.guide()), { label: 'Extension &Guide', menu: MENU });
  api.commands.add('extensions.editor', async () => {
    const r = await done(bridge.chooseEditor());
    if (r?.name) flash(`Code opens in ${r.name}.`);
  }, { label: '&Choose Editor…', menu: MENU, dialog: true });
}
