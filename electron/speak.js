// Text to speech for voice calls (app/extensions/voice-calls): a piece of
// text in, a 16-bit WAV out, which the page plays itself. Playing it in the
// page rather than letting the system speak is what lets the microphone's
// echo cancellation take the app's own voice out of what it hears (so the
// user can talk over it), makes the speed exact and stopping instant.
//
// Two engines, each one long-lived process answering a line per request, so
// a sentence takes a fraction of a second and not a program's start:
// - Windows' own voices (SAPI) through PowerShell's System.Speech: a script
//   of ours (no user data in its command line) reads JSON requests on stdin,
//   the text as base64, and answers each with a line of JSON holding the PCM.
// - Piper (offline neural voices), when present: piper.exe from
//   native/piper/piper/ unpackaged or resources/piper/ packaged, and voices
//   (<name>.onnx beside <name>.onnx.json) from voices/ in the user data folder,
//   then those shipped: native/piper/voices/ (resources/piper-voices/ packaged). It reads a line of text and writes a
//   WAV into a folder of ours, printing its path. Its speed is the model's
//   length scale, fixed per process, so another speed starts another process.
//   The piper.exe of 2023.11.14-2 reads only voices as first published
//   (rhasspy/piper-voices at v1.0.0).
//
// The page only ever names a voice by an id from the list (never a path) and
// sends plain text, checked here.

const { app, ipcMain } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const MAX_TEXT = 1000;
const SAPI_RATE = 22050;
const TIMEOUT = 20000;

// ---------- the voices ----------

const piperName = process.platform === 'win32' ? 'piper.exe' : 'piper';

function piperExe() {
  const places = app.isPackaged
    ? [path.join(process.resourcesPath, 'piper', piperName)]
    : [path.join(__dirname, '..', 'native', 'piper', 'piper', piperName)];
  return places.find((p) => fs.existsSync(p)) || null;
}

function voiceDirs() {
  const shipped = app.isPackaged ? path.join(process.resourcesPath, 'piper-voices') : path.join(__dirname, '..', 'native', 'piper', 'voices');
  return [path.join(app.getPath('userData'), 'voices'), shipped];
}

const titled = (s) => String(s).replace(/[_-]+/g, ' ').trim().replace(/\b\p{L}/gu, (c) => c.toUpperCase());

// The Piper voices in these folders: each <name>.onnx with its .onnx.json.
// The first folder wins a name found twice.
function piperVoicesIn(dirs) {
  const out = [], seen = new Set();
  for (const dir of dirs) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files.sort()) {
      if (!/\.onnx$/i.test(f)) continue;
      const base = f.slice(0, -5);
      if (seen.has(base) || !/^[\w.-]{1,120}$/.test(base)) continue;
      let info;
      try { info = JSON.parse(fs.readFileSync(path.join(dir, `${f}.json`), 'utf8')); } catch { continue; }
      if (!info || typeof info !== 'object') continue;
      seen.add(base);
      const parts = base.split('-');   // en_GB-jenny_dioco-medium
      const lang = String(info.language?.code || parts[0] || '').replace('_', '-');
      const quality = String(info.audio?.quality || parts[2] || '');
      const scale = Number(info.inference?.length_scale);
      out.push({
        id: `piper:${base}`,
        name: titled(info.dataset || parts[1] || base),
        quality: titled(quality),
        engine: 'piper',
        lang,
        file: path.join(dir, f),
        scale: Number.isFinite(scale) && scale > 0.2 && scale < 5 ? scale : 1,
      });
    }
  }
  // Two voices of the same name say their quality.
  const count = {};
  for (const v of out) count[v.name] = (count[v.name] || 0) + 1;
  for (const v of out) if (count[v.name] > 1 && v.quality) v.name += ` (${v.quality})`;
  return out;
}

// "Microsoft Hazel Desktop" is Hazel.
function sapiShortName(name) {
  return String(name).replace(/^Microsoft\s+/i, '').replace(/\s+-\s+.*$/, '').replace(/\s+(Desktop|Mobile)$/i, '').trim() || String(name);
}

// Why a request from the page can't be taken, or null if it can.
function checkRequest(req) {
  if (!req || typeof req !== 'object') return 'no request';
  if (typeof req.voice !== 'string' || !/^(sapi|piper):.{1,200}$/.test(req.voice)) return 'no such voice';
  if (typeof req.text !== 'string' || !req.text.trim()) return 'no text';
  if (req.text.length > MAX_TEXT) return 'too much text';
  if (!/[\p{L}\p{N}]/u.test(req.text)) return 'no words';
  if (req.speed !== undefined && !(typeof req.speed === 'number' && req.speed >= 0.5 && req.speed <= 3)) return 'a speed out of range';
  return null;
}

// One line of plain text: nothing the engines would read as more than one request.
const oneLine = (t) => t.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

// A WAV around 16-bit mono PCM.
function wavOf(pcm, rate) {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

// ---------- a process answering a line per request ----------

class Cancelled extends Error {}

// Requests go one at a time, the next written once the last is answered, so
// those still waiting can be dropped (hush). accept(line) says whether a line
// on stdout is an answer (other output is ignored).
class LineProcess {
  constructor(cmd, args, { cwd, accept = () => true } = {}) {
    this.queue = [];
    this.current = null;
    this.accept = accept;
    this.dead = false;
    this.proc = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (this.current && this.accept(line)) this.answer(null, line);
      }
    });
    this.err = '';
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (d) => { this.err = (this.err + d).slice(-2000); });
    this.proc.stdin.on('error', () => {});
    const gone = (why) => {
      if (this.dead) return;
      this.dead = true;
      const err = new Error(`${path.basename(cmd)} ${why}${this.err ? `: ${this.err.trim().split('\n').pop()}` : ''}`);
      if (this.current) this.answer(err);
      for (const q of this.queue.splice(0)) q.reject(err);
    };
    this.proc.on('error', (e) => gone(`could not start (${e.message})`));
    this.proc.on('exit', (code) => gone(`stopped (${code})`));
  }

  request(line) {
    if (this.dead) return Promise.reject(new Error('the process has stopped'));
    return new Promise((resolve, reject) => {
      this.queue.push({ line, resolve, reject });
      this.next();
    });
  }

  next() {
    if (this.current || this.dead || !this.queue.length) return;
    this.current = this.queue.shift();
    this.current.timer = setTimeout(() => { this.answer(new Error('took too long')); this.kill(); }, TIMEOUT);
    this.proc.stdin.write(`${this.current.line}\n`);
  }

  answer(err, line) {
    const c = this.current;
    this.current = null;
    clearTimeout(c.timer);
    if (err) c.reject(err); else c.resolve(line);
    this.next();
  }

  // Drops what hasn't been written yet; what is being made still comes back.
  hush() {
    for (const q of this.queue.splice(0)) q.reject(new Cancelled('cancelled'));
  }

  kill() {
    this.hush();
    try { this.proc.stdin.end(); } catch { /* gone */ }
    try { this.proc.kill(); } catch { /* gone */ }
  }
}

// ---------- Windows' voices ----------

const SAPI_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${SAPI_RATE}, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$out = [Console]::Out
$out.WriteLine('{"ready":true}'); $out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $id = 0
  try {
    $r = $line | ConvertFrom-Json
    $id = [int]$r.id
    if ($r.op -eq 'voices') {
      $list = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { @{ name = $_.VoiceInfo.Name; lang = $_.VoiceInfo.Culture.Name; gender = [string]$_.VoiceInfo.Gender } })
      $out.WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{ id = $id; voices = $list }))
    } else {
      $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$r.text))
      $s.SelectVoice([string]$r.voice)
      $s.Rate = 0
      $ms = New-Object IO.MemoryStream
      $s.SetOutputToAudioStream($ms, $fmt)
      $s.Speak($text)
      $s.SetOutputToNull()
      $out.WriteLine('{"id":' + $id + ',"pcm":"' + [Convert]::ToBase64String($ms.ToArray()) + '"}')
    }
  } catch {
    $out.WriteLine((ConvertTo-Json -Compress -InputObject @{ id = $id; error = [string]$_.Exception.Message }))
  }
  $out.Flush()
}
`;

let sapi = null, sapiList = null, sapiId = 0;

function powershell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(p) ? p : 'powershell.exe';
}

function sapiProcess() {
  if (process.platform !== 'win32') return null;
  if (sapi && !sapi.dead) return sapi;
  const encoded = Buffer.from(SAPI_SCRIPT, 'utf16le').toString('base64');
  // The first line ("ready") is skipped: answers carry their id.
  sapi = new LineProcess(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    accept: (line) => /^\{.*"id":\d/.test(line),
  });
  return sapi;
}

async function sapiCall(req) {
  const p = sapiProcess();
  if (!p) throw new Error("this system has no Windows voices");
  const id = ++sapiId;
  const line = await p.request(JSON.stringify({ id, ...req }));
  const r = JSON.parse(line);
  if (r.error) throw new Error(r.error);
  return r;
}

async function sapiVoices() {
  if (sapiList) return sapiList;
  try {
    const r = await sapiCall({ op: 'voices' });
    const list = Array.isArray(r.voices) ? r.voices : r.voices ? [r.voices] : [];
    sapiList = list.filter((v) => typeof v?.name === 'string').map((v) => ({ id: `sapi:${v.name}`, name: sapiShortName(v.name), engine: 'sapi', lang: String(v.lang || ''), full: v.name }));
  } catch (err) {
    console.error('Speech: the Windows voices could not be listed:', err);
    return [];
  }
  return sapiList;
}

async function sapiSpeak(voice, text) {
  const r = await sapiCall({ op: 'speak', voice: voice.full, text: Buffer.from(text, 'utf8').toString('base64') });
  const pcm = Buffer.from(String(r.pcm || ''), 'base64');
  return wavOf(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.length - (pcm.length % 2)), SAPI_RATE);
}

// ---------- Piper ----------

let piper = null;   // { key, proc, dir }

function piperProcess(voice, speed, exe = piperExe()) {
  const scale = +(voice.scale / speed).toFixed(3);
  const key = `${voice.file}|${scale}`;
  if (piper && piper.key === key && !piper.proc.dead) return piper;
  stopPiper();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-speech-'));
  const args = ['--model', voice.file, '--output_dir', dir, '--length_scale', String(scale), '--quiet'];
  const espeak = path.join(path.dirname(exe), 'espeak-ng-data');
  if (fs.existsSync(espeak)) args.push('--espeak_data', espeak);
  piper = { key, dir, proc: new LineProcess(exe, args, { cwd: path.dirname(exe), accept: (line) => !!wavIn(dir, line) }) };
  return piper;
}

function stopPiper() {
  if (!piper) return;
  const { proc, dir } = piper;
  piper = null;
  proc.kill();
  setTimeout(() => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}), 1000);
}

// The WAV a line of piper's names, taken only by its name and only in our
// folder (it may print the folder in its short 8.3 form).
function wavIn(dir, line) {
  const name = path.win32.basename(String(line).trim());
  return /^[\w-]{1,80}\.wav$/i.test(name) ? path.join(dir, name) : null;
}

async function piperSpeak(voice, text, speed, exe) {
  const p = piperProcess(voice, speed, exe);
  const file = wavIn(p.dir, await p.proc.request(text));
  try {
    return new Uint8Array(await fs.promises.readFile(file));
  } finally {
    fs.promises.rm(file, { force: true }).catch(() => {});
  }
}

// ---------- what the page asks ----------

async function voices() {
  const exe = piperExe();
  const piperList = exe ? piperVoicesIn(voiceDirs()) : [];
  const list = [...(await sapiVoices()), ...piperList];
  return list.map(({ id, name, engine, lang }) => ({ id, name, engine, lang }));
}

// How fast the page plays what was made at a speed. Windows' voices are made
// at their own pace and played faster (pitch kept). Piper's are made faster
// through the model's length scale, which doesn't scale the time in step
// (at half the length scale Jenny takes 0.64 as long, not 0.5), so a little
// is made up in playing: speed^0.35, which brings 1.5x and 2x within a few
// percent and keeps the stretching mild.
function playRate(engine, speed = 1) {
  return engine === 'piper' ? +(speed ** 0.35).toFixed(3) : speed;
}

// { voice, text, speed } → { wav, rate } | { error } | { cancelled }, rate
// being the playback rate.
async function speak(req) {
  const bad = checkRequest(req);
  if (bad) return { error: `Speech couldn't be made (${bad}).` };
  const text = oneLine(req.text);
  const asked = hushes;
  try {
    if (req.voice.startsWith('piper:')) {
      const exe = piperExe();
      const v = exe && piperVoicesIn(voiceDirs()).find((x) => x.id === req.voice);
      if (!v) return { error: 'That voice is missing.' };
      if (asked !== hushes) return { cancelled: true };
      return { wav: await piperSpeak(v, text, req.speed || 1, exe), rate: playRate('piper', req.speed || 1) };
    }
    const v = (await sapiVoices()).find((x) => x.id === req.voice);
    if (!v) return { error: 'That voice is missing.' };
    if (asked !== hushes) return { cancelled: true };
    return { wav: await sapiSpeak(v, text), rate: playRate('sapi', req.speed || 1) };
  } catch (err) {
    if (err instanceof Cancelled) return { cancelled: true };
    console.error('Speech failed:', err);
    return { error: 'Speech failed.' };
  }
}

// Starts the engine a voice needs, so the first sentence of a reply comes
// quickly (Piper takes about a second to load a voice).
async function warm(req) {
  const voice = typeof req?.voice === 'string' ? req.voice : '';
  const speed = typeof req?.speed === 'number' && req.speed >= 0.5 && req.speed <= 3 ? req.speed : 1;
  if (voice.startsWith('piper:')) {
    const exe = piperExe();
    const v = exe && piperVoicesIn(voiceDirs()).find((x) => x.id === voice);
    if (v) piperProcess(v, speed, exe);
  } else await sapiVoices();
}

let hushes = 0;
function hush() {
  hushes++;
  sapi?.hush();
  piper?.proc.hush();
}

function stopAll() {
  sapi?.kill();
  sapi = null;
  stopPiper();
}

function register(trusted = () => true) {
  // [{ id, name, engine: 'sapi' | 'piper', lang }]
  ipcMain.handle('voice:voices', (e) => (trusted(e) ? voices() : []));
  ipcMain.handle('voice:speak', (e, req) => (trusted(e) ? speak(req) : { error: 'Not allowed.' }));
  // { voice, speed }: gets that voice's engine ready.
  ipcMain.handle('voice:warm', (e, req) => (trusted(e) ? warm(req) : undefined));
  // Drops every piece of speech not yet made.
  ipcMain.handle('voice:hush', (e) => { if (trusted(e)) hush(); });
  app.on('will-quit', stopAll);
}

module.exports = { register, playRate, wavIn, piperVoicesIn, sapiShortName, checkRequest, oneLine, wavOf, LineProcess, piperProcess, piperSpeak, stopAll, Cancelled };
