// Compressed Saving (File > Compressed Saving, a tick, off by default): our
// documents are gzipped as they are saved, by Save, Save As and Save All in Chain
// alike, and go back to plain at the next save once it is off. The setting is
// the user's, not the document's. The main process does the packing
// (electron/write-file.js) and the core the unpacking (app/js/packed.js), so
// a compressed document opens without this extension.

import { compressWhen } from '/js/commands.js';
import { ID } from '/js/brand.js';

const KEY = `${ID}.compressed-saving`;
// Read afresh each time: another window may have changed it.
const isOn = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export function activate(api) {
  api.commands.add('file.compressed-saving', () => localStorage.setItem(KEY, isOn() ? '0' : '1'), {
    label: 'Co&mpressed Saving', menu: 'File', after: 'file.save-as', checked: isOn,
    // The main process may be older than the page until the app restarts.
    enabled: () => !!window.bridge?.canCompress,
  });
  api.onDispose(compressWhen(isOn));
}
