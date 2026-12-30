// Laser Connection: one laser at a time, shared by whatever needs it.
//
//   addPort(api, { id, name, open({ baud, hear(text), closed() }) })
//     A way to reach a machine. open() gives { write(text), close() }; text is
//     bytes as characters, 0 to 255. hear() takes whatever comes back.
//   addLanguage(api, { id, name, baud, start(link, tell) })
//     How a kind of board talks (grbl.js is one). start() gives the machine:
//     { hear(line), status: { state, x, y, switches }, ready, alive, read(),
//       jog(dx, dy, speed), stop(), off(), free(), end() }, in mm and mm/s.
//     One that can run jobs also has burn(lines), burning, answered, hold(),
//     resume(), halt(), go(x, y, speed), rest(), zero() and home() (grbl.js says
//     what each does), and status.atX and atY, counted from the origin. A board
//     that takes something other than G-code gives the language prepare(job):
//     what burn() is to get, as an array. One that is reached by handing the job
//     to another program gives handOver() instead (laser-own-software).
//   connect(port, language, { name, baud }), disconnect()
//     port 'usb' is a COM port: name says which ('COM5').
//   connectMachine(machine)   by the machine's own Port, Board and Baud Rate
//   findBoard(on)   tries every kind of board and baud rate on the machine's
//     port until one answers: { board, baud }, or null. It only asks questions.
//     on(text) hears what is being tried and may resolve false to give up.
//   comPorts(), lookForPorts()   the ports there are, and looking again
//   laser(), onLaser(fn)   the connection as it is, and when it changes
//
// Only a machine's burn() may turn the laser on, and only laser-job calls it,
// after asking the user. Everything else keeps it off.

import { registry } from '/js/registry.js';
import { changed } from '/js/editor.js';
import { addMachineField, machineNow, machines } from '/ext/lasercutting/index.js';
import { grbl } from './grbl.js';

export const ports = registry('laser ports');
export const languages = registry('laser languages');
export const addPort = (api, p) => ports.add(p.id, p, api.id);
export const addLanguage = (api, l) => languages.add(l.id, l, api.id);

let now = { state: 'off', machine: null, link: null, port: '' };
const listeners = new Set();
const tell = () => { for (const fn of [...listeners]) fn(now); };
export const laser = () => now;
export function onLaser(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// ---------- the COM ports ----------
// [{ name: 'COM5', label, usb }], as they were when last looked for.
let found = [], looking = null;
export const comPorts = () => found;
export function lookForPorts() {
  looking ||= (async () => {
    try { found = await window.bridge.serial?.list() || []; } catch { found = []; }
    looking = null;
    changed('selection');
    return found;
  })();
  return looking;
}
// What a machine's Port can be: the COM ports, the other ways there are, and
// the one it has even while it is unplugged.
function portOptions() {
  const own = machines.values().at(-1)?.current()?.port, list = [['', 'None'], ...found.map((p) => [p.name, p.label && p.label !== p.name ? `${p.name}  ${p.label.replace(` (${p.name})`, '')}` : p.name]), ...ports.values().filter((p) => p.id !== 'usb').map((p) => [p.id, p.name])];
  if (own && !list.some(([v]) => v === own)) list.push([own, `${own}  Not plugged in`]);
  return list;
}
export function connectMachine(m = machineNow()) {
  if (!m.port) throw new Error(`Choose a port for ${m.name}.`);
  const other = ports.has(m.port) && m.port !== 'usb';
  return connect(other ? m.port : 'usb', m.board || 'grbl', { name: other ? '' : m.port, baud: Number(m.baud) || 0 });
}

export async function connect(portId, languageId = 'grbl', { name = '', baud = 0 } = {}) {
  if (now.state !== 'off') await disconnect();
  const port = ports.get(portId), language = languages.get(languageId);
  if (!port || !language) throw new Error('That connection is turned off.');
  let text = '', machine = null, link = null;
  now = { state: 'connecting', machine: null, link: null, port: portId };
  tell();
  try {
    link = await port.open({
      name,
      baud: baud || language.baud,
      hear(more) {
        text += more;
        const lines = text.split(/\r?\n/);
        text = lines.pop().slice(-1000);
        for (const l of lines) if (l.trim()) machine?.hear(l.trim());
      },
      closed() { if (now.link === link) disconnect(); },
    });
    machine = await language.start(link, tell);
    now = { ...now, machine, link };
    await machine.ready;
    await machine.off().catch(() => {});   // refused while it waits to be unlocked, when it is off anyway
    now = { state: 'ready', machine, link, port: portId };
    tell();
    return machine;
  } catch (err) {
    await disconnect();
    try { await link?.close(); } catch { /* it never opened */ }
    throw err;
  }
}

export async function findBoard(on = () => true) {
  const m = machineNow(), usb = m.port && (m.port === 'usb' || !ports.has(m.port)), rates = usb ? [115200, 250000, 230400, 57600, 9600] : [0];
  for (const baud of rates) {
    for (const l of languages.values()) {
      if (l.handOver) continue;
      if (await on(usb ? `${l.name}, ${baud} baud` : l.name) === false) return null;
      try { await connect(usb ? 'usb' : m.port, l.id, { name: usb ? m.port : '', baud }); return { board: l.id, baud: baud || l.baud }; } catch { /* not that one */ }
    }
  }
  return null;
}

export async function disconnect() {
  const { machine, link } = now;
  now = { state: 'off', machine: null, link: null, port: '' };
  tell();
  await machine?.end?.();
  try { await link?.close(); } catch { /* unplugged */ }
}

// A COM port, by its name.
const usb = {
  id: 'usb', name: 'USB',
  async open({ name, baud, hear, closed }) {
    if (!navigator.serial) throw new Error('This computer gives no access to USB ports here.');
    let port;
    if (!name) throw new Error('Choose a port first.');
    await window.bridge.serial.want(name);
    try { port = await navigator.serial.requestPort(); } catch { throw new Error(`${name} isn't there. Is the laser plugged in and turned on?`); }
    try { await port.open({ baudRate: baud }); } catch { throw new Error(`${name} can't be opened. Another program may be using it.`); }
    const writer = port.writable.getWriter(), reader = port.readable.getReader();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          hear(String.fromCharCode(...value));
        }
      } catch { /* unplugged */ }
      closed();
    })();
    return {
      write: (text) => writer.write(Uint8Array.from(text, (c) => c.charCodeAt(0) & 255)),
      async close() { await reader.cancel().catch(() => {}); reader.releaseLock(); writer.releaseLock(); await port.close(); },
    };
  },
};

export function activate(api) {
  addPort(api, usb);
  addLanguage(api, grbl);
  // Each machine has its own (laser-machine), at the top of its settings.
  addMachineField(api, { key: 'port', label: 'Port', value: '', first: true, get options() { return portOptions(); } });
  addMachineField(api, { key: 'board', label: 'Board', value: 'grbl', first: true, get options() { return languages.values().map((l) => [l.id, l.name]); } });
  addMachineField(api, { key: 'baud', label: 'Baud Rate', value: '115200', first: true, options: ['9600', '19200', '38400', '57600', '115200', '230400', '250000', '460800', '921600'].map((b) => [b, b]) });
  const look = () => { if (now.state === 'off') lookForPorts(); };
  api.medium.follow((is) => { if (is) look(); });
  window.addEventListener('focus', look);
  api.onDispose(() => window.removeEventListener('focus', look));
  const leave = () => { if (now.state !== 'off') disconnect(); };
  window.addEventListener('pagehide', leave);
  api.onDispose(() => { window.removeEventListener('pagehide', leave); leave(); });
}
