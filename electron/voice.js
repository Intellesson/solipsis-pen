// Speech to text for voice calls with the agent (app/extensions/voice-calls),
// on this computer: whisper.cpp's whisper-cli and its English model. The page
// records, finds where the user stopped talking and sends the utterance here
// as a WAV (16 kHz, mono, 16-bit); it is written to a temporary file, read by
// whisper-cli (execFile, no shell) and deleted, and the words go back.
//
// whisper-cli: native/whisper/bin/Release/ or native/whisper/ when unpackaged, resources/whisper/
// when packaged (electron-builder.config.js copies the exe and the DLLs it
// loads). The model: whisper/ggml-base.en.bin in the user data folder,
// downloaded when the user asks (checked against its SHA-1, written beside
// and renamed over); unpackaged, the one in native/whisper/ or its download/ is used if the user
// data folder has none.
//
// While someone is speaking, words are wanted before they have finished: then
// whisper.cpp's whisper-server is kept running with the model loaded, so a few
// seconds of speech take about a second instead of loading it each time. It
// listens on this computer only, on a free port under a random path, and is
// ended a minute after it was last asked. Without it (not shipped for this
// system, or it won't start) whisper-cli does what it always did.
//
// The bytes from the page are untrusted: only a plain PCM WAV of the right
// shape and size is written. Whisper makes things up from silence and noise
// ("[BLANK_AUDIO]", "(music)", "Thanks for watching!"), so those come back
// as no words at all.

const { app, ipcMain, net } = require('electron');
const { execFile, spawn } = require('child_process');
const http = require('http');
const netServer = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const MODEL = {
  file: 'ggml-base.en.bin',
  size: 147964211,
  sha1: '137c40403d78fd54d454da0f9bd998f78703390c',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin',
};
const RATE = 16000;
const MAX_SECONDS = 75;
const MAX_BYTES = 44 + RATE * 2 * MAX_SECONDS;

const exeName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';

function whisperPath() {
  const places = app.isPackaged
    ? [path.join(process.resourcesPath, 'whisper', exeName)]
    : ['bin/Release', '.'].map((d) => path.join(__dirname, '..', 'native', 'whisper', d, exeName));
  return places.find((p) => fs.existsSync(p)) || null;
}

const ownModel = () => path.join(app.getPath('userData'), 'whisper', MODEL.file);
function modelPath() {
  const places = [ownModel(), ...(app.isPackaged ? [] : ['download', '.'].map((d) => path.join(__dirname, '..', 'native', 'whisper', d, MODEL.file)))];
  return places.find((p) => { try { return fs.statSync(p).size === MODEL.size; } catch { return false; } }) || null;
}

// Why bytes are not a WAV we take, or null if they are.
function checkWav(bytes) {
  if (!(bytes instanceof Uint8Array)) return 'not bytes';
  if (bytes.length < 44 + RATE / 5) return 'too short';
  if (bytes.length > MAX_BYTES) return 'too long';
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 'not a WAV';
  let fmt = false, data = false;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(at), size = v.getUint32(at + 4, true);
    if (at + 8 + size > bytes.length) return 'a chunk runs past the end';
    if (id === 'fmt ') {
      if (size < 16) return 'a short format chunk';
      if (v.getUint16(at + 8, true) !== 1 || v.getUint16(at + 10, true) !== 1 || v.getUint32(at + 12, true) !== RATE || v.getUint16(at + 22, true) !== 16) return 'not 16 kHz mono 16-bit PCM';
      fmt = true;
    } else if (id === 'data') {
      if (!fmt) return 'data before the format';
      if (size < RATE / 5 || size % 2) return 'no sound';
      data = true;
    }
    at += 8 + size + (size % 2);
  }
  return fmt && data ? null : 'no format or no data';
}

// What whisper heard on noise or silence, not words.
const MADE_UP = new Set(['you', 'thanks for watching', 'thank you for watching', 'thanks for listening', 'please subscribe', 'subtitles by the amara.org community']);

function cleanText(raw) {
  let t = String(raw || '').replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean).join(' ');
  t = t.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\*[^*]*\*/g, ' ').replace(/[♪♫]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return '';
  if (MADE_UP.has(t.toLowerCase().replace(/[\s.!?,]+$/g, ''))) return '';
  return t.slice(0, 4000);
}

const threads = () => Math.max(1, Math.min(8, (os.availableParallelism?.() || os.cpus().length) - 1));

// One at a time, in the order they came: a second utterance waits for the first.
let queue = Promise.resolve();
function transcribe(bytes, before) {
  const job = queue.then(() => run(bytes, before));
  queue = job.catch(() => {});
  return job;
}

// ---------- whisper-server ----------

let server = null;   // { child, port, path, ready: Promise<boolean> }
let idle = 0, broken = 0;
const IDLE = 60000;

function stopServer() {
  clearTimeout(idle);
  const s = server;
  server = null;
  if (s) { try { s.child.kill(); } catch { /* gone already */ } }
}

function serverPath() {
  const cli = whisperPath();
  const exe = cli && path.join(path.dirname(cli), process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server');
  return exe && fs.existsSync(exe) ? exe : null;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = netServer.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// { port, path, method, headers, body, timeout } -> { status, body }
const request = ({ body, timeout = 30000, ...opts }) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', agent: false, ...opts }, (res) => {
    const parts = [];
    let n = 0;
    res.on('data', (d) => { n += d.length; if (n > 1 << 20) req.destroy(new Error('too long an answer')); else parts.push(d); });
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
    res.on('error', reject);
  });
  req.setTimeout(timeout, () => req.destroy(new Error('no answer')));
  req.on('error', reject);
  req.end(body);
});

// Starts it if it isn't running. Resolves the server, or null.
let starting = null;
function readyServer() {
  clearTimeout(idle);
  idle = setTimeout(stopServer, IDLE);
  if (server) return server.ready.then((ok) => (ok ? server : null));
  return (starting ||= startServer().catch((err) => { console.error('whisper-server:', err); return null; }).finally(() => { starting = null; }));
}
async function startServer() {
  const exe = serverPath(), model = modelPath();
  // One that won't start isn't tried again and again.
  if (!exe || !model || broken > 2) return null;
  const port = await freePort(), at = `/${crypto.randomBytes(18).toString('hex')}`;
  const count = Math.max(2, Math.min(4, Math.floor((os.availableParallelism?.() || os.cpus().length) / 2)));
  const child = spawn(exe, ['-m', model, '--host', '127.0.0.1', '--port', String(port), '--request-path', at, '-t', String(count), '-l', 'en', '-bs', '1', '-bo', '1', '-nf'], { cwd: path.dirname(exe), stdio: 'ignore', windowsHide: true });
  const mine = { child, port, path: at };
  server = mine;
  let dead = false;
  const gone = () => { dead = true; if (server === mine) server = null; };
  child.once('exit', gone);
  child.once('error', gone);
  mine.ready = (async () => {
    for (const from = Date.now(); !dead && Date.now() - from < 20000;) {
      try { if ((await request({ port, path: `${at}/health`, timeout: 1000 })).status === 200) return true; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 60));
    }
    broken++;
    if (server === mine) stopServer();
    return false;
  })();
  return (await mine.ready) ? mine : null;
}

// Reads a WAV with it. before: the words said just before, so it carries on
// from them. Only as much of the model's 30 seconds as there is sound is used;
// quick: less still, for words that will be read again.
// Null if it couldn't.
async function ask(bytes, { before = '', quick = false } = {}) {
  const s = await readyServer();
  if (!s) return null;
  const edge = `----${crypto.randomBytes(12).toString('hex')}`, seconds = (bytes.length - 44) / (RATE * 2);
  const fields = { response_format: 'json', no_timestamps: 'true', temperature_inc: '0', suppress_nst: 'true', ...(before && { prompt: before }), audio_ctx: String(Math.min(1500, Math.max(quick ? 384 : 1024, Math.ceil(seconds * 50) + 128))) };
  const head = Object.entries(fields).map(([k, v]) => `--${edge}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('')
    + `--${edge}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`;
  const body = Buffer.concat([Buffer.from(head, 'utf8'), bytes, Buffer.from(`\r\n--${edge}--\r\n`)]);
  try {
    const r = await request({ port: s.port, path: `${s.path}/inference`, method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${edge}`, 'Content-Length': body.length }, body, timeout: quick ? 20000 : 60000 });
    const said = r.status === 200 ? JSON.parse(r.body) : null;
    return typeof said?.text === 'string' ? { text: cleanText(said.text) } : null;
  } catch (err) {
    console.error('whisper-server:', err?.message || err);
    if (server === s) stopServer();
    return null;
  }
}

// The words so far of someone still speaking: { text }, or null when that
// can't be done now (it is still reading, or there is no whisper-server).
let reading = false;
async function live(bytes, before) {
  if (reading || checkWav(bytes) || !serverPath()) return null;
  reading = true;
  try {
    const r = await ask(bytes, { before: wordsBefore(before), quick: true });
    return r && !looped(r.text) ? r : null;
  } finally { reading = false; }
}
// On the first second of sound it can get stuck, saying a few words over and over.
const looped = (t) => /(\S.{0,40}?)(?:[\s,.?!]+\1){4,}/i.test(t);
const wordsBefore = (t) => (typeof t === 'string' ? t.replace(/[\u0000-\u001f"]+/g, ' ').slice(-200) : '');

async function run(bytes, before) {
  const bad = checkWav(bytes);
  if (bad) return { error: `The recording couldn't be used (${bad}).` };
  if (server) { const r = await ask(bytes, { before: wordsBefore(before) }); if (r) return r; }
  const exe = whisperPath();
  if (!exe) return { error: 'Speech recognition (whisper-cli) is missing from this copy.' };
  const model = modelPath();
  if (!model) return { error: 'The speech model is missing.', missing: 'model' };
  const file = path.join(os.tmpdir(), `voice-${process.pid}-${crypto.randomBytes(6).toString('hex')}.wav`);
  try {
    await fs.promises.writeFile(file, bytes, { mode: 0o600 });
    const args = ['-m', model, '-f', file, '-l', 'en', '-nt', '-np', '-t', String(threads()), '-bs', '1', '-bo', '1', '-nf', '-sns'];
    const stdout = await new Promise((resolve, reject) => {
      execFile(exe, args, { cwd: path.dirname(exe), timeout: 120000, windowsHide: true, maxBuffer: 1 << 20, encoding: 'buffer' }, (err, out) => (err ? reject(err) : resolve(out)));
    });
    return { text: cleanText(stdout.toString('utf8')) };
  } catch (err) {
    console.error('whisper-cli failed:', err);
    return { error: err?.killed ? 'Speech recognition took too long.' : 'Speech recognition failed.' };
  } finally {
    fs.promises.rm(file, { force: true }).catch(() => {});
  }
}

// ---------- the model, downloaded when the user asks ----------

let download = null;   // { done, total, abort: AbortController, promise }

async function fetchModel(progress) {
  const target = ownModel();
  const part = `${target}.${process.pid}.part`;
  const abort = new AbortController();
  download = { done: 0, total: MODEL.size, abort };
  let out = null;
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const res = await net.fetch(MODEL.url, { signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    const hash = crypto.createHash('sha1');
    out = fs.createWriteStream(part, { mode: 0o644 });
    const reader = res.body.getReader();
    let told = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      download.done += value.length;
      if (download.done > MODEL.size) throw new Error('the file is bigger than it should be');
      hash.update(value);
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      if (Date.now() - told > 200) { told = Date.now(); progress({ done: download.done, total: MODEL.size }); }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    out = null;
    if (download.done !== MODEL.size || hash.digest('hex') !== MODEL.sha1) throw new Error("the file isn't the one expected");
    await fs.promises.rename(part, target);
    progress({ done: MODEL.size, total: MODEL.size, finished: true });
    return { ok: true };
  } catch (err) {
    out?.destroy();
    await fs.promises.rm(part, { force: true }).catch(() => {});
    const stopped = abort.signal.aborted;
    progress({ done: 0, total: MODEL.size, failed: true, stopped });
    return stopped ? { ok: false, stopped: true } : { ok: false, error: `The speech model couldn't be downloaded: ${err?.message || err}.` };
  } finally {
    download = null;
  }
}

function status() {
  return {
    whisper: !!whisperPath(),
    model: !!modelPath(),
    size: MODEL.size,
    downloading: download ? { done: download.done, total: download.total } : null,
  };
}

function register(trusted = () => true) {
  // { whisper, model, size (bytes of the model), downloading: { done, total } | null }
  ipcMain.handle('voice:status', () => status());
  // A WAV's bytes. Resolves { text } ('' when nothing was said) or { error }.
  ipcMain.handle('voice:transcribe', (e, bytes, before) => (trusted(e) ? transcribe(bytes, before) : { error: 'Not allowed.' }));
  // The same for speech still going on: { text }, or null if not now.
  ipcMain.handle('voice:live', (e, bytes, before) => (trusted(e) ? live(bytes, before) : null));
  // Someone is about to speak: the model is loaded meanwhile. Whether words can come live.
  ipcMain.handle('voice:ready', async (e) => trusted(e) && !!serverPath() && !!(await readyServer()));
  app.on('will-quit', stopServer);
  // Downloads the model; progress goes to the page as voice:download events.
  // Resolves { ok } or { ok: false, error | stopped }.
  ipcMain.handle('voice:download', (e) => {
    if (!trusted(e)) return { ok: false, error: 'Not allowed.' };
    if (modelPath()) return { ok: true };
    if (download) return download.promise;
    const to = e.sender;
    const promise = fetchModel((p) => { if (!to.isDestroyed()) to.send('voice:download', p); });
    download.promise = promise;
    return promise;
  });
  ipcMain.handle('voice:cancel-download', () => { download?.abort.abort(); });
}

module.exports = { register, checkWav, cleanText, looped, MODEL };
