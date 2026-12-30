// The other ways to a laser: a plain G-code board (a pretend Marlin), one on
// the network, and handing the job to the program it came with.
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, utimesSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import dgram from 'node:dgram';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), dir = join(root, 'app', 'extensions');
let bad = 0;
const ok = (name, v, got) => { if (!v) { bad++; console.log('FAIL', name, got === undefined ? '' : JSON.stringify(got)); } };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), failing = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

// ---------- a plain G-code board ----------
const { plain } = await import(pathToFileURL(join(dir, 'laser-other-gcode/plain.js')).href), { runGcode } = await import(pathToFileURL(join(dir, 'laser-job/run.js')).href);
function marlin({ mute = false } = {}) {
  let m = null, line = '', on = false, x = 0, y = 0, most = 0, open = 0;
  const got = [], b = { got, get on() { return on; }, get most() { return most; }, lit: 0, silent: mute, plug(v) { m = v; } };
  const run = (t) => {
    if (b.silent) return;
    got.push(t);
    most = Math.max(most, ++open);
    setTimeout(() => {
      if (b.silent) return;
      open--;
      if (/^M(3|4|106)\b/.test(t) && !/S0\b/.test(t)) on = true;
      if (/^M(5|107)\b/.test(t)) on = false;
      const nx = /X(-?[\d.]+)/.exec(t), ny = /Y(-?[\d.]+)/.exec(t);
      if (/^(G[01]|[XY])/.test(t)) { if (on) b.lit += Math.hypot(nx ? nx[1] - x : 0, ny ? ny[1] - y : 0); if (nx) x = Number(nx[1]); if (ny) y = Number(ny[1]); }
      if (t.startsWith('G92')) { x = 0; y = 0; }
      if (t === 'M114') m?.hear(`X:${x.toFixed(2)} Y:${y.toFixed(2)} Z:0.00 E:0.00 Count X:0 Y:0`);
      if (t === 'M115') m?.hear('FIRMWARE_NAME:Marlin 2.1');
      if (/^M(777|94)/.test(t)) m?.hear(`echo:Unknown command: "${t}"`);
      m?.hear('ok');
    }, 2);
  };
  b.link = { async write(t) { for (const c of t) if (c === '\n') { const l = line.trim(); line = ''; if (l) run(l); } else line += c; } };
  return b;
}
async function plug(o) { const b = marlin(o), m = await plain.start(b.link, () => {}); b.plug(m); await m.ready; return { b, m }; }
const job = 'G21\nG90\nM5\nM3 S0\nG0 X10 Y0\nM3 S200\nG1 X60 F600\nY50\nM5\nG0 X0 Y0\nM5\n';
await Promise.all([
  (async () => {
    const { b, m } = await plug();
    await m.jog(10, 5, 50);
    ok('moves', m.status.x === 10 && m.status.y === 5 && b.lit === 0, m.status);
    ok('laser off before it moves', b.got.indexOf('M5') >= 0 && b.got.indexOf('M5') < b.got.findIndex((l) => l.startsWith('G0')), b.got);
    await m.zero();
    ok('done', await runGcode(m, job) === true);
    ok('burned what was asked, one line at a time, laser off after', b.lit === 100 && b.most === 1 && !b.on && !m.burning, [b.lit, b.most, b.on]);
    const why = await failing(runGcode(m, 'M3 S10\nM777\nG1 X9\n'));
    ok('an unknown command stops it, laser off', why.includes('line 4, M777') && !b.on, why);
    await m.end();
  })(),
  (async () => {
    const { b, m } = await plug(), rows = [];
    for (let i = 1; i <= 200; i++) rows.push(`G1 X${i} F600`);
    const p = runGcode(m, `M4 S0\n${rows[0]} S300\nM4 S300\n${rows.join('\n')}\nM5\n`);
    await sleep(500);
    await m.hold();
    const n = b.got.length;
    ok('held with the laser off', !b.on && m.status.state === 'Hold');
    await sleep(200);
    ok('nothing sent while held', b.got.length === n, b.got.length - n);
    await m.resume();
    ok('on again with the power it had', b.on && b.got.at(-1) === 'M4 S300' || b.got.includes('M4 S300', n), b.got.slice(n));
    await m.halt();
    ok('stopped', await p === false && !b.on && !b.got.includes('G1 X200 F600'));
    await m.end();
  })(),
  (async () => { const b = marlin({ mute: true }), m = await plain.start(b.link, () => {}); ok('silence is no laser', (await failing(m.ready)).startsWith('Nothing on that port')); })(),
]);

// ---------- the network, and its own program ----------
const { register, local, plainName } = createRequire(import.meta.url)(join(root, 'electron', 'laser-link.js'));
ok('only the user\'s own network', ['192.168.1.50', '10.0.0.4', '172.20.1.2'].every(local) && ['8.8.8.8', '172.32.0.1', '127.0.0.1', '192.168.1.255', 'laser.example.com', '192.168.1', '', null, '192.168.1.999'].every((h) => !local(h)));
const tmp = mkdtempSync(join(tmpdir(), 'laser-')), calls = {}, asked = [], heard = [], started = [];
let say = true, page = 'app://ours/';
const sender = { id: 1, getURL: () => page, isDestroyed: () => false, once() {}, send: (...a) => heard.push(a) };
const program = join(tmp, 'Maker Laser.exe'), store = join(tmp, 'program.json');
writeFileSync(program, 'x');
const it = register({ ipcMain: { handle: (n, fn) => { calls[n] = (...a) => fn({ sender }, ...a); } }, allowed: (u) => u === 'app://ours/', isLocal: (h) => h === '127.0.0.1' || local(h), ask: async (p) => { asked.push(p); return say; }, choose: async () => program, launch: async (...a) => { started.push(a); }, dir: join(tmp, 'jobs'), store });

const server = net.createServer((s) => { s.on('data', (b) => s.write(Buffer.concat([Buffer.from('got '), b]))); });
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const { port } = server.address(), bytes = (t) => new Uint8Array(Buffer.from(t, 'latin1'));
say = false;
ok('not without a yes', await failing(calls['lan:open']({ host: '127.0.0.1', port })) === 'Not connected.');
say = true;
const id = await calls['lan:open']({ host: '127.0.0.1', port, kind: 'tcp' });
await calls['lan:write'](id, bytes('\x18?'));
await sleep(80);
ok('there and back, as bytes', heard.some(([w, i, b]) => w === 'lan:data' && i === id && Buffer.from(b).toString('latin1') === 'got \x18?'), heard.length);
const again = await calls['lan:open']({ host: '127.0.0.1', port });
ok('asked once an address', asked.length === 2, asked);
await calls['lan:close'](again);
ok('closed is closed', (await failing(Promise.resolve().then(() => calls['lan:write'](again, bytes('x'))))).includes('not connected'));
ok('nowhere else', (await failing(calls['lan:open']({ host: '8.8.8.8', port: 80 }))).includes('own network') && asked.length === 2);
page = 'https://other/';
ok('only our page', !!(await failing(calls['lan:open']({ host: '127.0.0.1', port }))) && !!(await failing(calls['laser:hand-over']('a', 'dxf', 'x'))));
page = 'app://ours/';
const echo = dgram.createSocket('udp4');
echo.on('message', (b, w) => echo.send(b, w.port, w.address));
await new Promise((r) => { echo.bind(0, '127.0.0.1', r); });
const u = await calls['lan:open']({ host: '127.0.0.1', port: echo.address().port, kind: 'udp' });
await calls['lan:write'](u, bytes('\xda\x00'));
await sleep(80);
ok('UDP too', heard.some(([w, i, b]) => w === 'lan:data' && i === u && b[0] === 0xda && b.length === 2));
it.end(); echo.close(); server.close();

ok('no program yet', await calls['laser:program']() === '' && (await failing(calls['laser:hand-over']('Sign', 'dxf', 'x'))).startsWith('Choose'));
ok('chosen, and named', await calls['laser:program'](true) === 'Maker Laser' && await calls['laser:program']() === 'Maker Laser');
mkdirSync(join(tmp, 'jobs'), { recursive: true });
const old = join(tmp, 'jobs', 'old.dxf');
writeFileSync(old, 'x'); utimesSync(old, 1e9, 1e9);
const file = await calls['laser:hand-over']('..\\..\\Sign: "one"', 'dxf', '0\nEOF\n');
ok('handed over as a file in its own folder', dirname(file) === join(tmp, 'jobs') && readFileSync(file, 'utf8') === '0\nEOF\n' && started[0][0] === program && started[0][1] === file, file);
ok('old jobs go', !existsSync(old));
ok('no other kind of file', !!(await failing(calls['laser:hand-over']('a', 'exe', 'x'))) && plainName('...') === 'Job');
rmSync(tmp, { recursive: true, force: true });

console.log(bad ? `${bad} failed` : 'laser link: all passed');
process.exit(bad ? 1 : 0);
