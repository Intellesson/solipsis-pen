// New versions (electron/updater.js) against a pretend GitHub: which release is
// taken, a damaged download refused, going in on closing or on Restart, never
// under another open window.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const { createUpdater, pickRelease, compareVersions } = createRequire(import.meta.url)('../electron/updater.js');
let bad = 0;
const ok = (what, yes, more = '') => { if (!yes) bad++; console.log(yes ? 'ok  ' : 'FAIL', what, yes ? '' : JSON.stringify(more)); };

const order = ['1.0.0-beta.9', '1.0.0-beta.12', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0'];
ok('versions in order', order.every((v, i) => !i || (compareVersions(v, order[i - 1]) === 1 && compareVersions(order[i - 1], v) === -1)) && compareVersions('1.0.0', '1.0.0') === 0);

// What the window says while an update goes in (updating.js).
const { PHRASES } = createRequire(import.meta.url)('../electron/updating.js');
ok('silly phrases: enough, no two alike, short enough for the window', PHRASES.length >= 20 && new Set(PHRASES).size === PHRASES.length && PHRASES.every((p) => /^[A-Z]/.test(p) && !/[.…]$/.test(p) && p.length <= 44), PHRASES.filter((p) => p.length > 44));

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex'), exe = Buffer.alloc(300000, 7), newer = Buffer.alloc(200000, 9);
let base = '', releases = [], serve = exe, status = 200;
const rel = (tag, more = {}, asset = {}) => ({ tag_name: tag, body: 'Notes', assets: [{ name: 'App Setup.exe', size: exe.length, digest: `sha256:${sha(exe)}`, browser_download_url: `${base}files/app.exe`, ...asset }], ...more });
const server = http.createServer((q, a) => { if (q.url === '/releases') { a.writeHead(status, { 'content-type': 'application/json' }); a.end(JSON.stringify(releases)); } else a.end(serve); });
await new Promise((done) => server.listen(0, '127.0.0.1', done));
base = `http://127.0.0.1:${server.address().port}/`;

const o = { tag: 'pen-', from: base }, pick = (list, now = '0.1.0') => pickRelease(list, now, o)?.version ?? null;
ok('the newest is taken', pick([rel('pen-v0.2.0'), rel('pen-v0.10.0'), rel('pen-v0.9.0')]) === '0.10.0');
ok('not another app\'s, a draft, or an old one', pick([rel('clip-v3.0.0'), rel('v4.0.0'), rel('pen-v2.0.0', { draft: true }), rel('pen-v0.1.0'), rel('pen-v0.0.9')]) === null);
ok('betas only for those with one', pick([rel('pen-v0.2.0-beta.1', { prerelease: true })]) === null && pick([rel('pen-v0.2.0-beta.2')], '0.2.0-beta.1') === '0.2.0-beta.2');
ok('nothing without a checksum, or from elsewhere', pick([rel('pen-v2.0.0', {}, { digest: null })]) === null && pick([rel('pen-v2.0.0', {}, { browser_download_url: 'https://example.com/x.exe' })]) === null);
ok('nonsense is nothing', pick(null) === null && pick([null, {}, { tag_name: 'pen-v../../x' }, rel('pen-v2.0.0/../x')]) === null);

const dirs = [], make = (more = {}) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-')), ran = [], told = []; dirs.push(dir); const u = createUpdater({ version: '0.1.0', api: `${base}releases`, ...o, dir, told: (s) => told.push(s.state), run: (f, a) => ran.push([f, a]), first: 1e6, ...more }); u.start(); return { u, dir, ran, told }; };
const files = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith('setup-'));

releases = []; let t = make(); let s = await t.u.check();
ok('nothing newer', s.state === 'latest' && s.current === '0.1.0' && !t.u.quit() && !t.ran.length, s);
releases = [rel('pen-v0.2.0')]; t = make(); s = await t.u.check();
ok('it is downloaded', s.state === 'ready' && s.version === '0.2.0' && s.notes === 'Notes' && fs.readFileSync(path.join(t.dir, 'setup-0.2.0.exe')).equals(exe) && t.told.includes('downloading'), s);
ok('closing puts it in, without opening again', t.u.quit() && t.ran.length === 1 && !t.ran[0][1].includes('--force-run') && t.ran[0][1].includes('/S'), t.ran);
t = make(); await t.u.check(); ok('Restart puts it in and opens again', t.u.restart().ok && t.u.quit() && t.ran[0][1].includes('--force-run'), t.ran);
t = make(); await t.u.check(); t.u.setAuto(false); ok('not on closing with automatic off', !t.u.quit() && !t.ran.length && t.u.status().auto === false);
t = make(); await t.u.check(); t.u.setAuto(false); t.u.restart(); ok('but on Restart', t.u.quit());
t = make({ on: () => false }); await t.u.check(); ok('never with the extension off', !t.u.quit());
t = make(); await t.u.check(); t.u.restart(); t.u.stay(); t.u.quit(); ok('staying after all takes the restart back', !t.ran[0][1].includes('--force-run'));

t = make(); await t.u.check();
const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
fs.writeFileSync(path.join(t.dir, 'running', String(other.pid)), '');
ok('not under another window', t.u.restart().others === 1 && !t.u.quit() && !t.ran.length);
const gone = new Promise((done) => other.on('exit', done)); other.kill(); await gone;
ok('one that has gone doesn\'t count', t.u.restart().ok && t.u.quit());

serve = Buffer.from('damaged'); t = make(); s = await t.u.check();
ok('a damaged download is refused', s.state === 'error' && /damaged/.test(s.error) && !files(t.dir).length && !t.u.quit(), [s, files(t.dir)]);
serve = exe; s = await t.u.check(); ok('and got again', s.state === 'ready');
releases = [rel('pen-v0.3.0', {}, { digest: `sha256:${sha(newer)}` }), ...releases]; serve = newer; s = await t.u.check();
ok('a newer one takes its place', s.version === '0.3.0' && files(t.dir).join() === 'setup-0.3.0.exe', [s, files(t.dir)]);
status = 403; s = await t.u.check(); ok('one downloaded stays when GitHub can\'t be reached', s.state === 'ready' && t.u.quit(), s);
t = make(); s = await t.u.check(); ok('otherwise it says why', s.state === 'error' && /403/.test(s.error), s);

server.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : 'all passed'); if (bad) process.exitCode = 1;
