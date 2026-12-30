// What the user turned off in the Tools Library, and which built-in parts are
// modded. A part that is off is out of the toolbar, the dock and the menus,
// and its shortcuts and commands do nothing; its code stays, since other parts
// may use it (the Type tool still opens when type is double-clicked). The
// choice is the user's (localStorage <id>.library-off), never the document's.

import { ID } from './brand.js';
import { PARTS, partOf, moddedParts } from './library-parts.js';

const KEY = `${ID}.library-off`;
const byCommand = new Map(PARTS.flatMap((p) => p.commands.map((c) => [c, p])));
const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []); } catch { return new Set(); } };
let off = read(), modded = new Map();
const listeners = new Set();
const tell = () => { for (const fn of [...listeners]) { try { fn(); } catch (err) { console.error(err); } } };

export const isOff = (id) => off.has(id) && !partOf(id)?.fixed;
export const toolOff = (tool) => isOff(`tool:${tool}`);
export const panelOff = (panel) => isOff(`panel:${panel}`);
// Agent Backdoor off: what else has to do with agents isn't shown either (the
// dock's button, Agent Focus, the voice buttons, the Agent Guidebook), and
// claude.js ends what agents are doing and stops the server they reach us by.
export const agentOff = () => isOff('function:backdoor');
// The part a command goes with, and that part if it is off.
export const partOfCommand = (id) => byCommand.get(id) || null;
export const commandOff = (id) => { const p = byCommand.get(id); return p && isOff(p.id) ? p : null; };
export const onOff = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function setOff(id, turnOff) {
  if (partOf(id)?.fixed || off.has(id) === !!turnOff) return false;
  off = read();
  if (turnOff) off.add(id); else off.delete(id);
  localStorage.setItem(KEY, JSON.stringify([...off]));
  tell();
  return true;
}
// Changed in another window.
globalThis.addEventListener?.('storage', (e) => { if (e.key === KEY) { off = read(); tell(); } });

// The modded parts, as the workspace has them now.
export const moddedNow = () => modded;
export async function readModded() {
  try {
    const { replaced = [], noted = {} } = (await globalThis.window?.bridge?.workspace?.parts?.()) || {};
    modded = moddedParts(replaced, noted);
  } catch { modded = new Map(); }
  return modded;
}
