// The system's spell checker, for app/extensions/spelling. Electron's own
// webFrame.isWordMisspelled only knows Hunspell's dictionaries, which on
// Windows (where Chromium uses the system's checker) are never there, so on
// Windows the words go to Windows' Spell Checking API (ISpellCheckerFactory)
// through one long-lived PowerShell process: our script as -EncodedCommand, a
// JSON line per request on stdin with the words as base64 UTF-8, an answer
// line per request. Nothing is downloaded. Elsewhere, null: the preload asks
// webFrame instead.

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TIMEOUT = 20000;

const CS = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using EnumString = System.Runtime.InteropServices.ComTypes.IEnumString;

[ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpellCheckerFactory {
  EnumString GetSupportedLanguages();
  [return: MarshalAs(UnmanagedType.Bool)] bool IsSupported([MarshalAs(UnmanagedType.LPWStr)] string tag);
  ISpellChecker CreateSpellChecker([MarshalAs(UnmanagedType.LPWStr)] string tag);
}
[ComImport, Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpellChecker {
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetLanguageTag();
  IEnumSpellingError Check([MarshalAs(UnmanagedType.LPWStr)] string text);
  EnumString Suggest([MarshalAs(UnmanagedType.LPWStr)] string word);
  void Add([MarshalAs(UnmanagedType.LPWStr)] string word);
}
[ComImport, Guid("803E3BD4-2828-4410-8290-418D1D73C762"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IEnumSpellingError {
  [PreserveSig] int Next(out ISpellingError value);
}
[ComImport, Guid("B7C82D61-FBE8-4B47-9B27-6C0D2E0DE0A3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpellingError {
  uint GetStartIndex();
  uint GetLength();
  int GetCorrectiveAction();
}
public static class SpellHelper {
  static ISpellCheckerFactory factory;
  static Dictionary<string, ISpellChecker> made = new Dictionary<string, ISpellChecker>();
  static List<string> All(EnumString e, int most) {
    var list = new List<string>();
    var one = new string[1];
    while (list.Count < most && e.Next(1, one, IntPtr.Zero) == 0) list.Add(one[0]);
    return list;
  }
  // The checker for the first of the languages (tags with spaces between) there is.
  static ISpellChecker For(string languages) {
    ISpellChecker c;
    if (made.TryGetValue(languages, out c)) return c;
    string tag = null;
    foreach (var t in languages.Split(' ')) if (t.Length > 0 && factory.IsSupported(t)) { tag = t; break; }
    if (tag == null) { var first = All(factory.GetSupportedLanguages(), 1); if (first.Count > 0) tag = first[0]; }
    return made[languages] = tag == null ? null : factory.CreateSpellChecker(tag);
  }
  public static string Run(string op, string languages, string arg) {
    if (factory == null) factory = (ISpellCheckerFactory)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC")));
    if (op == "languages") return string.Join("\\n", All(factory.GetSupportedLanguages(), 200));
    var checker = For(languages);
    if (checker == null) throw new Exception("No spell checker");
    if (op == "check") {
      var bad = new List<string>();
      foreach (var w in arg.Split('\\n')) {
        if (w.Length == 0) continue;
        var errs = checker.Check(w);
        ISpellingError err;
        while (errs.Next(out err) == 0) {
          int a = err.GetCorrectiveAction();
          if (a != 0 && a != 3) { bad.Add(w); break; }
        }
      }
      return string.Join("\\n", bad);
    }
    if (op == "suggest") return string.Join("\\n", All(checker.Suggest(arg), 20));
    if (op == "add") { checker.Add(arg); return "1"; }
    return "";
  }
}
`;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CS}
'@
$out = [Console]::Out
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $id = 0
  try {
    $r = $line | ConvertFrom-Json
    $id = [int]$r.id
    $arg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$r.arg))
    $res = [SpellHelper]::Run([string]$r.op, [string]$r.languages, $arg)
    $out.WriteLine('{"id":' + $id + ',"b64":"' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$res)) + '"}')
  } catch {
    $out.WriteLine('{"id":' + $id + ',"error":true}')
  }
  $out.Flush()
}
`;

function powershell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(p) ? p : 'powershell.exe';
}

let proc = null, broken = false, nextId = 0;
const waiting = new Map();   // id -> { resolve, timer }

function start() {
  proc = spawn(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const w = waiting.get(r.id);
      if (!w) continue;
      waiting.delete(r.id);
      clearTimeout(w.timer);
      w.resolve(r.error ? null : Buffer.from(String(r.b64 || ''), 'base64').toString('utf8'));
    }
  });
  proc.stdin.on('error', () => {});
  const gone = () => {
    proc = null;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.resolve(null); }
    waiting.clear();
  };
  proc.on('error', () => { broken = true; gone(); });
  proc.on('exit', gone);
}

// Resolves null when the system's checker can't answer.
function call(op, languages, arg) {
  if (process.platform !== 'win32' || broken) return Promise.resolve(null);
  if (!proc) start();
  const id = ++nextId;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiting.delete(id); resolve(null); }, TIMEOUT);
    waiting.set(id, { resolve, timer });
    proc.stdin.write(`${JSON.stringify({ id, op, languages: languages.join(' '), arg: Buffer.from(String(arg), 'utf8').toString('base64') })}\n`);
  });
}

const clean = (w) => typeof w === 'string' && w.length > 0 && w.length <= 100 && !/[\n\r\u0000]/.test(w);

// languages: the tags to try, in order (letters, digits and hyphens). Each
// resolves null when the system's checker can't answer.
async function check(languages, words) {
  if (!Array.isArray(words)) return null;
  const list = words.slice(0, 5000).filter(clean);
  if (!list.length) return [];
  const r = await call('check', languages, list.join('\n'));
  return r === null ? null : r.split('\n').filter(Boolean);
}

async function suggest(languages, word) {
  if (!clean(word)) return null;
  const r = await call('suggest', languages, word);
  return r === null ? null : r.split('\n').filter(Boolean);
}

async function add(languages, word) {
  if (!clean(word)) return false;
  return (await call('add', languages, word)) === '1';
}

// The tags of every language there is a checker for.
async function languages() {
  const r = await call('languages', [], '');
  return r === null ? null : r.split('\n').filter(Boolean);
}

function stop() {
  try { proc?.stdin.end(); proc?.kill(); } catch { /* gone */ }
}

module.exports = { check, suggest, add, languages, stop };
