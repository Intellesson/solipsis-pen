// Reads the lettering in a picture, for app/extensions/outline-spellcheck, with
// the text reader Windows has built in (Windows.Media.Ocr), through one
// long-lived PowerShell process: our script as -EncodedCommand, a JSON line per
// picture on stdin (a PNG as base64), a JSON line back. It says what is there,
// misspelled or not, and works offline; nothing is downloaded or sent. On other
// systems there is no reader and everything resolves null.

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TIMEOUT = 60000, IDLE = 120000;
const MOST = 32 * 1048576;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$out = [Console]::Out
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine,Windows.Foundation.UniversalApiContract,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation.UniversalApiContract,ContentType=WindowsRuntime]
[void][Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Foundation.UniversalApiContract,ContentType=WindowsRuntime]
[void][Windows.Globalization.Language,Windows.Foundation.UniversalApiContract,ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-Op($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result }
$engines = @{}
function Get-Engine($tag) {
  if (-not $engines.ContainsKey($tag)) { $engines[$tag] = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag)) }
  $engines[$tag]
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $id = 0
  try {
    $r = $line | ConvertFrom-Json
    $id = [int]$r.id
    if ($r.op -eq 'languages') {
      $res = @{ id = $id; languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }) }
    } else {
      $engine = Get-Engine ([string]$r.language)
      if ($engine -eq $null) { throw 'No reader' }
      $b = [Convert]::FromBase64String([string]$r.png)
      $ra = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $st = [System.IO.WindowsRuntimeStreamExtensions]::AsStream($ra)
      $st.Write($b, 0, $b.Length); $st.Flush(); $ra.Seek(0)
      $dec = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ra)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bmp = Wait-Op ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $found = Wait-Op ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
      $words = @(foreach ($l in $found.Lines) { foreach ($w in $l.Words) { $q = $w.BoundingRect; @{ t = $w.Text; x = $q.X; y = $q.Y; w = $q.Width; h = $q.Height } } })
      $angle = 0; if ($found.TextAngle -ne $null) { $angle = [double]$found.TextAngle }
      $res = @{ id = $id; angle = $angle; words = $words }
      $bmp.Dispose(); $st.Dispose()
    }
    $json = ConvertTo-Json $res -Depth 4 -Compress
    $out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
  } catch {
    $out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"id":' + $id + ',"error":true}')))
  }
  $out.Flush()
}
`;

function powershell() {
  const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(p) ? p : 'powershell.exe';
}

let proc = null, broken = false, nextId = 0, idle = null;
const waiting = new Map();   // id -> { resolve, timer }

function start() {
  const p = proc = spawn(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  p.stdout.setEncoding('latin1');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      let r;
      try { r = JSON.parse(Buffer.from(line, 'base64').toString('utf8')); } catch { continue; }
      const w = waiting.get(r?.id);
      if (!w) continue;
      waiting.delete(r.id);
      clearTimeout(w.timer);
      w.resolve(r.error ? null : r);
    }
  });
  p.stdin.on('error', () => {});
  const gone = () => {
    if (proc !== p) return;
    proc = null;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.resolve(null); }
    waiting.clear();
  };
  p.on('error', () => { broken = true; gone(); });
  p.on('exit', gone);
}

function call(msg) {
  if (process.platform !== 'win32' || broken) return Promise.resolve(null);
  if (!proc) start();
  // It holds some memory, so it goes once nothing has been read for a while.
  clearTimeout(idle);
  idle = setTimeout(stop, IDLE);
  idle.unref?.();
  const id = ++nextId;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiting.delete(id); resolve(null); }, TIMEOUT);
    waiting.set(id, { resolve, timer });
    proc.stdin.write(`${JSON.stringify({ ...msg, id })}\n`);
  });
}

const num = (v) => (Number.isFinite(v) ? v : 0);

// The words in a PNG: { angle, words: [{ t, x, y, w, h }] } in its pixels, or
// null when there is no reader for the language, or it isn't a picture.
async function read(png, language) {
  const b = png instanceof Uint8Array ? Buffer.from(png.buffer, png.byteOffset, png.byteLength) : null;
  if (!b || b.length < 24 || b.length > MOST || b.readUInt32BE(0) !== 0x89504e47) return null;
  if (typeof language !== 'string' || !/^[\w-]{2,20}$/.test(language)) return null;
  const r = await call({ op: 'read', language, png: b.toString('base64') });
  if (!r) return null;
  const words = Array.isArray(r.words) ? r.words : [];
  return { angle: num(r.angle), words: words.filter((w) => typeof w?.t === 'string').map((w) => ({ t: w.t.slice(0, 200), x: num(w.x), y: num(w.y), w: num(w.w), h: num(w.h) })) };
}

// The tags of the languages there is a reader for, or null.
async function languages() {
  const r = await call({ op: 'languages' });
  return r ? [r.languages].flat().filter((t) => typeof t === 'string') : null;
}

function stop() {
  clearTimeout(idle);
  try { proc?.stdin.end(); proc?.kill(); } catch { /* gone */ }
}

module.exports = { read, languages, stop };
