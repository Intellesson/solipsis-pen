// A printer's papers and where on each it can print, from the helper in
// native/printinfo.c, which asks the system (GDI on Windows, CUPS elsewhere)
// what Electron can't. Without the helper, or for a printer it can't read,
// the answer is null and printing goes on with the standard papers.
//
// The helper's output is untrusted like any file: only numbers in range and
// short names come through. Answers are kept for the session, per printer,
// as a driver can take seconds to answer.

const { app, ipcMain } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

const exe = process.platform === 'win32' ? 'printinfo.exe' : 'printinfo';
function helper() {
  const places = app.isPackaged
    ? [path.join(process.resourcesPath, 'native', exe)]
    : [path.join(__dirname, '..', 'native', 'build', exe)];
  return places.find((p) => fs.existsSync(p)) || null;
}

const num = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : null);

function clean(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.papers)) return null;
  const papers = [];
  for (const p of raw.papers.slice(0, 500)) {
    const w = num(p?.w, 36, 14400), h = num(p?.h, 36, 14400), id = num(p?.id, -1e9, 1e9);
    if (w === null || h === null || id === null) continue;
    // A margin is at most a third of the paper.
    const m = (v, side) => num(v, 0, side / 3) ?? 0;
    papers.push({
      id: Math.round(id),
      name: String(p.name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || `${Math.round(w)} × ${Math.round(h)} pt`,
      w, h, l: m(p.l, w), t: m(p.t, h), r: m(p.r, w), b: m(p.b, h),
    });
  }
  if (!papers.length) return null;
  const def = num(raw.default, -1e9, 1e9);
  return { papers, default: papers.some((p) => p.id === def) ? def : papers[0].id };
}

const known = new Map();   // printer name -> Promise of the answer
function infoOf(printer) {
  const name = String(printer || '').slice(0, 300);
  if (!name) return Promise.resolve(null);
  if (!known.has(name)) {
    const exePath = helper();
    known.set(name, !exePath ? Promise.resolve(null) : new Promise((resolve) => {
      execFile(exePath, ['info', name], { timeout: 20000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
        try {
          resolve(err ? null : clean(JSON.parse(String(stdout))));
        } catch {
          resolve(null);
        }
      });
    }));
  }
  return known.get(name);
}

function register() {
  // Resolves { papers: [{ id, name, w, h, l, t, r, b }], default } (points,
  // portrait) or null.
  ipcMain.handle('print:info', (_e, printer) => infoOf(printer));
}

module.exports = { register, infoOf, clean };
