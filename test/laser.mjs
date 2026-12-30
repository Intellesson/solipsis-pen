// The laser set: nothing said over the connection can turn a laser on but a job
// (burn), the head stops when told, a job is burned as written and stops with
// the laser off, and every bit of the set belongs to its medium.
import { register } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const app = join(dirname(fileURLToPath(import.meta.url)), '..', 'app'), dir = join(app, 'extensions');
let bad = 0;
const ok = (name, v, got) => { if (!v) { bad++; console.log('FAIL', name, got === undefined ? '' : JSON.stringify(got)); } };

const set = readdirSync(dir).filter((d) => /^laser-/.test(d)), read = (id) => JSON.parse(readFileSync(join(dir, id, 'extension.json'), 'utf8'));
ok('the whole set', set.length === 24, set);
ok('all in its medium', set.every((id) => read(id).medium === 'lasercutting') && read('lasercutting').category === 'Medium');

// What the connection's own code can send: no M3, M4 or M106 anywhere in it
// (an icon's path may start M4).
for (const f of ['laser-connection/index.js', 'laser-connection/grbl.js', 'laser-job/index.js', 'laser-job/run.js', 'laser-bed-finder/index.js', 'laser-bed-finder/finder.js']) ok(`${f} has no laser on`, !/\bM0*(3|4|106)\b/.test(readFileSync(join(dir, f), 'utf8').replace(/^const ICON = .*$/m, '')));

// A pretend board, through the simulator's own port, and all that is sent to it.
let port = null;
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (s, c, next) => s === '/ext/laser-connection/index.js' ? { url: 'data:text/javascript,export const addPort = (api, p) => api.port(p);', shortCircuit: true } : next(s, c);`)}`);
(await import(pathToFileURL(join(dir, 'laser-simulator/index.js')).href)).activate({ port: (p) => { port = p; } });
const { grbl } = await import(pathToFileURL(join(dir, 'laser-connection/grbl.js')).href), { moveWhile, edgeToEdge } = await import(pathToFileURL(join(dir, 'laser-bed-finder/finder.js')).href);
let text = '', sent = '', machine = null;
const link = await port.open({ hear(more) { text += more; const lines = text.split(/\r?\n/); text = lines.pop(); for (const l of lines) if (l.trim()) machine?.hear(l.trim()); } });
machine = await grbl.start({ write: (t) => { sent += t; return link.write(t); } }, () => {});
await machine.ready;
const info = await machine.read();
ok('its settings', info.width === 430 && info.height === 400 && info.limits, info);

sent = '';
let go = true;
setTimeout(() => { go = false; }, 400);
const from = machine.status.x, why = await moveWhile(machine, 1, 0, 50, () => go);
ok('stops when let go', why === 'let go' && machine.status.x > from && machine.status.x - from < 50 * 0.4 + 25, [why, machine.status.x - from]);
ok('laser off before it moves', sent.replace(/[?\x85]/g, '').startsWith('M5\n'), sent.slice(0, 40));

const edges = await edgeToEdge(machine, 400, () => true, () => {});
ok('the bed from edge to edge', edges && Math.abs(edges.right - edges.left - 415) < 2 && Math.abs(edges.back - edges.front - 390) < 2, edges);
await machine.end();
ok('ends with the laser off', sent.trimEnd().endsWith('M5'));
const said = [...new Set(sent.replace(/[?\x85\x18]/g, '').split('\n').filter(Boolean).map((l) => l.replace(/-?\d+\.\d+|F\d+/g, '#')))];
ok('only jogs, off, unlock and settings', said.every((l) => /^(M5|\$X|\$\$|\$J=G91 G21 X# Y# #)$/.test(l)), said);
await link.close();

// ---------- a job (laser-job), on the pretend board ----------
const { board } = await import(pathToFileURL(join(dir, 'laser-simulator/index.js')).href), { runGcode, frame, count } = await import(pathToFileURL(join(dir, 'laser-job/run.js')).href);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), near = (a, b, d = 0.01) => Math.abs(a - b) <= d;
async function plug(fast) {
  let m = null, rest = '', cut = false;
  const b = board((t) => setTimeout(() => { if (cut) return; rest += t; const l = rest.split(/\r?\n/); rest = l.pop(); for (const x of l) if (x.trim()) m?.hear(x.trim()); }, 1), { fast });
  m = await grbl.start({ async write(t) { if (cut) throw new Error('unplugged'); for (const c of t) b.take(c); } }, () => {});
  await m.ready;
  return { m, b, pull() { cut = true; } };
}
const head = '; a job\nG21\nG90\nM5\nM4 S0\n', tail = '\nM5\nG0 X0 Y0\n';
const failing = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
await Promise.all([
  (async () => {
    // Many short lines, as an engraving is: every one taken, none lost, and burned where it says.
    const { m, b } = await plug(40), rows = [];
    await m.jog(20, 10, 100); await m.rest(); await m.zero(); await sleep(250);
    ok('the origin is where the head is', near(m.status.atX, 0) && near(m.status.atY, 0) && near(m.status.x, 20), m.status);
    ok('framed', await frame(m, [0, 0, 40, 30], 100, () => true) && b.jogged > 140 && !b.burnt.length, [b.jogged, b.burnt.length]);
    for (let i = 0; i < 300; i++) rows.push(`G0 X0 Y${(i / 10).toFixed(1)}`, `G1 X20 S200${i ? '' : ' F6000'}`, 'X40 S0');
    const text = head + rows.join('\n') + tail;
    ok('done', await runGcode(m, text) === true);
    ok('nothing lost on the way', b.lost === 0, b.lost);
    const lit = b.burnt.reduce((n, p) => n + Math.hypot(p.x - p.x0, p.y - p.y0), 0);
    ok('burned what was asked', near(lit, 6000, 1) && b.burnt.every((p) => near(p.s, 0.2, 0.001) && p.x <= 20.01 && p.x0 >= -0.01 && near(p.y, p.y0)), lit);
    await sleep(250);
  ok('back at the origin, laser off', near(m.status.atX, 0, 0.1) && b.laserOn === '' && !m.burning, m.status);
    ok('counted', count(text) === text.split('\n').length + 4, count(text));
    await m.end(); b.end();
  })(),
  (async () => {
    // Paused, gone on with, then stopped halfway.
    const { m, b } = await plug(1), p = runGcode(m, `${head}G1 X100 S500 F3000\nX0\nX100\nX0${tail}`);
    await sleep(500);
    await m.hold(); await sleep(250);
    const n = b.burnt.length, at = m.status.x;
    await sleep(300);
    ok('held', m.status.state === 'Hold' && b.burnt.length === n && at > 1, [m.status.state, at]);
    await m.resume(); await sleep(300);
    ok('goes on', b.burnt.length > n);
    let second = '';
    try { m.burn([]); } catch (e) { second = e.message; }
    ok('one job at a time', second === 'A job is already running.', second);
    await m.halt();
    const k = b.burnt.length;
    ok('stopped: false, laser off', await p === false && b.laserOn === '' && b.state === 'Idle', b.state);
    await sleep(300);
    ok('and it stays off, knowing where it is', b.burnt.length === k && m.status.x > at && await m.go(0, 0, 100) === undefined, m.status);
    await m.end(); b.end();
  })(),
  (async () => {
    // A line it refuses stops the job there.
    const { m, b } = await plug(1), why = await failing(runGcode(m, `${head}G1 X10 S500 F3000\nM106 S20\nG1 X90${tail}`));
    ok('a refused line stops it and is named', why.includes('M106 S20') && why.includes('doesn\'t know') && b.laserOn === '', why);
    await m.end(); b.end();
  })(),
  (async () => {
    // Off the end of the bed.
    const { m, b } = await plug(4), why = await failing(runGcode(m, `${head}G1 X900 S500 F6000${tail}`));
    ok('a limit switch ends it', why === 'It ran into a limit switch.' && b.laserOn === '', why);
    await m.free();
    ok('unlocked after', await m.off() === undefined);
    await m.end(); b.end();
  })(),
  (async () => {
    // Pulled out in the middle: nothing hangs.
    const { m, b, pull } = await plug(1), p = failing(runGcode(m, `${head}G1 X200 S500 F600${tail}`));
    await sleep(200);
    pull();
    const why = await Promise.race([p, sleep(12000).then(() => 'hung')]);
    ok('unplugged is told', why.startsWith('It stopped answering'), why);
    await m.end(); b.end();
  })(),
  (async () => {
    // The app going away resets the board, which is the laser off.
    const { m, b } = await plug(1), p = failing(runGcode(m, `${head}G1 X200 S500 F600${tail}`));
    await sleep(200);
    await m.end();
    ok('closing turns it off', b.laserOn === '' && (await p).startsWith('The connection was lost'), b.laserOn);
    b.end();
  })(),
]);
ok('only laser-job burns', readdirSync(dir).filter((d) => /^laser/.test(d)).every((d) => d === 'laser-job' || readdirSync(join(dir, d)).filter((f) => f.endsWith('.js')).every((f) => !/\.burn\(/.test(readFileSync(join(dir, d, f), 'utf8')))));

console.log(bad ? `${bad} failed` : 'laser: all passed');
process.exit(bad ? 1 : 0);
