// Recently opened files. The list lives in the user data folder as
// recent.json, newest first. Every window is a program of its own, so
// the file is read afresh before each change and never held in memory.

const { app } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { exts } = require('./brand');

const MAX = 100;
const store = () => path.join(app.getPath('userData'), 'recent.json');
// Windows paths differ only by case or slashes and are still the same file.
const key = (p) => (process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p));

// [{ path, opened, hidden }] with opened in milliseconds; hidden, one taken off Projects.
// A missing or damaged file is an empty list.
async function all() {
  try {
    const list = JSON.parse(await fs.readFile(store(), 'utf8'));
    if (!Array.isArray(list)) return [];
    return list
      .filter((e) => e && typeof e.path === 'string' && path.isAbsolute(e.path))
      .map((e) => ({ path: e.path, opened: Number(e.opened) || 0, ...(e.hidden === true ? { hidden: true } : {}) }))
      .slice(0, MAX);
  } catch {
    return [];
  }
}

const read = async () => (await all()).filter((e) => !e.hidden);

async function write(list) {
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(list.slice(0, MAX), null, 1));
  await fs.rename(tmp, file);
}

// Puts a file at the top of the list.
async function add(filePath) {
  const full = path.resolve(filePath);
  const list = (await all()).filter((e) => key(e.path) !== key(full));
  list.unshift({ path: full, opened: Date.now() });
  await write(list);
  // The taskbar's jump list.
  app.addRecentDocument(full);
}

async function remove(filePath) {
  const full = String(filePath), rest = (await all()).filter((e) => key(e.path) !== key(full));
  // Kept as hidden, or it would be back as one lying in the same folder.
  if (path.isAbsolute(full) && ours(full)) rest.push({ path: full, opened: 0, hidden: true });
  await write(rest);
}

// Our own files lying beside those opened, which somebody else or an agent put there: [{ path, opened }],
// opened being when the file was last changed.
const ours = (p) => exts.includes(path.extname(p).slice(1).toLowerCase());
async function near() {
  const known = await all(), have = new Set(known.map((e) => key(e.path))), found = [];
  const dirs = [...new Map(known.filter((e) => !e.hidden).map((e) => [key(path.dirname(e.path)), path.dirname(e.path)])).values()].slice(0, 20);
  await Promise.all(dirs.map(async (dir) => {
    for (const name of await fs.readdir(dir).catch(() => [])) if (ours(name) && !/^[.~]/.test(name) && !have.has(key(path.join(dir, name)))) found.push(path.join(dir, name));
  }));
  return (await Promise.all(found.slice(0, MAX).map((p) => fs.stat(p).then((s) => (s.isFile() ? { path: p, opened: Math.round(s.mtimeMs) } : null), () => null)))).filter(Boolean);
}

async function clear() {
  await write([]);
  app.clearRecentDocuments();
}

async function has(filePath) {
  const k = key(String(filePath));
  return (await read()).some((e) => key(e.path) === k) || (ours(String(filePath)) && (await near()).some((e) => key(e.path) === k));
}

// The list as the page shows it: [{ path, name, dir, opened, missing }]; beside: those near them too, for Projects.
async function list(beside = false) {
  const entries = await read();
  if (beside === true) entries.push(...await near());
  entries.sort((a, b) => b.opened - a.opened);
  return Promise.all(entries.map(async (e) => ({
    path: e.path,
    name: path.basename(e.path),
    dir: path.dirname(e.path),
    opened: e.opened,
    missing: await fs.access(e.path).then(() => false, () => true),
  })));
}

module.exports = { add, remove, clear, has, list, read };
