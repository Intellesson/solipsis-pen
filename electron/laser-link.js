// The ways to a laser that isn't on a COM port: over the local network, or by
// handing the job to the program it came with (Network Laser and Its Own
// Software, two of the laser extensions). No Electron, so test/laser-link.mjs
// runs it in Node: register() is handed what it needs.
//
// The page can't open connections itself, and this doesn't change that for
// anything but a laser: only addresses of the user's own network, and each one
// only once the user has said yes.

const fs = require('fs');
const net = require('net');
const dgram = require('dgram');
const path = require('path');

// An address on the user's own network, written as numbers.
function local(host) {
  const p = typeof host === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? host.split('.').map(Number) : null;
  if (!p || p.some((n) => n > 255) || p[3] === 0 || p[3] === 255) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
}
const portOk = (n) => Number.isInteger(n) && n > 0 && n < 65536;
const KINDS = ['dxf', 'svg', 'gcode', 'nc'];
const plainName = (v) => String(v ?? '').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/^[. ]+|[. ]+$/g, '').trim().slice(0, 80) || 'Job';

function register({ ipcMain, allowed, ask, choose, launch, dir, store, isLocal = local }) {
  const links = new Map(), yes = new Set();
  let last = 0;
  const own = (e) => allowed(e.sender.getURL());
  const drop = (id) => { const l = links.get(id); if (!l) return; links.delete(id); try { l.end(); } catch { /* gone */ } };

  // { host, port, kind: 'tcp' | 'udp', from: the port answers come to (udp) }
  // -> an id. What comes back goes to the page as lan:data; lan:closed ends it.
  ipcMain.handle('lan:open', async (e, o) => {
    if (!own(e) || !o || !isLocal(o.host) || !portOk(o.port)) throw new Error('That is not an address on your own network. It looks like 192.168.1.50.');
    const place = `${o.host}:${o.port}`;
    if (!yes.has(place)) {
      if (!(await ask(place))) throw new Error('Not connected.');
      yes.add(place);
    }
    const wc = e.sender, id = ++last, say = (what, ...v) => { if (!wc.isDestroyed()) wc.send(what, id, ...v); };
    if (o.kind === 'udp') {
      const s = dgram.createSocket('udp4');
      await new Promise((done, fail) => { s.once('error', fail); s.bind(portOk(o.from) ? o.from : 0, done); });
      s.on('message', (b, who) => { if (who.address === o.host) say('lan:data', b); });
      s.on('error', () => { drop(id); say('lan:closed'); });
      links.set(id, { write: (b) => new Promise((done, fail) => s.send(b, o.port, o.host, (err) => (err ? fail(err) : done()))), end: () => s.close() });
    } else {
      const s = net.connect({ host: o.host, port: o.port });
      s.setNoDelay(true);
      await new Promise((done, fail) => {
        const timer = setTimeout(() => { s.destroy(); fail(new Error(`Nothing answered at ${place}.`)); }, 6000);
        s.once('connect', () => { clearTimeout(timer); done(); });
        s.once('error', () => { clearTimeout(timer); fail(new Error(`Nothing answered at ${place}.`)); });
      });
      s.on('data', (b) => say('lan:data', b));
      s.on('error', () => {});
      s.on('close', () => { if (links.delete(id)) say('lan:closed'); });
      links.set(id, { write: (b) => new Promise((done, fail) => s.write(b, (err) => (err ? fail(err) : done()))), end: () => s.end() });
    }
    links.get(id).owner = wc.id;
    wc.once('destroyed', () => drop(id));
    return id;
  });
  ipcMain.handle('lan:write', (e, id, data) => {
    const l = links.get(id);
    if (!own(e) || l?.owner !== e.sender.id) throw new Error('The laser is not connected.');
    if (!(data instanceof Uint8Array) || data.length > 1e6) throw new Error('That can\'t be sent.');
    return l.write(Buffer.from(data));
  });
  ipcMain.handle('lan:close', (e, id) => { if (own(e) && links.get(id)?.owner === e.sender.id) drop(id); });

  // The laser's own program, only ever one the user chose in a file window.
  const program = () => { try { const f = JSON.parse(fs.readFileSync(store, 'utf8')).program; return typeof f === 'string' && fs.statSync(f).isFile() ? f : ''; } catch { return ''; } };
  const nameOf = (f) => (f ? path.basename(f).replace(/\.\w+$/, '') : '');
  ipcMain.handle('laser:program', async (e, pick) => {
    if (!own(e)) return '';
    if (pick === true) { const f = await choose(); if (f) fs.writeFileSync(store, JSON.stringify({ program: f })); }
    return nameOf(program());
  });
  // The job as a file, opened in that program. Gives the file's place.
  ipcMain.handle('laser:hand-over', async (e, name, kind, text) => {   // text, or bytes
    if (!own(e) || !KINDS.includes(kind) || !(typeof text === 'string' || text instanceof Uint8Array)) throw new Error('That job can\'t be handed over.');
    const f = program();
    if (!f) throw new Error('Choose the laser\'s own program first.');
    fs.mkdirSync(dir, { recursive: true });
    // Yesterday's jobs go; today's may still be open in the program.
    for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (Date.now() - fs.statSync(p).mtimeMs > 86400000) fs.unlinkSync(p); } catch { /* in use */ } }
    const file = path.join(dir, `${plainName(name)}.${kind}`);
    fs.writeFileSync(file, text);
    await launch(f, file);
    return file;
  });
  return { end() { for (const id of [...links.keys()]) drop(id); } };
}

module.exports = { register, local, plainName };
