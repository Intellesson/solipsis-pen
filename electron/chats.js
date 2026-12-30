// The Agent Backdoor's past conversations (app/js/claude.js): every chat that
// had a prompt sent is kept in backdoor-chats/ in the user data folder, one
// file each, so the panel's history list can open it again. They are the
// user's, not the document's or the workspace's, so never versioned.
//
// A file is two lines of JSON: what the list shows ({ title, agents, created,
// updated }), then the chat as the page keeps it. The list reads only the
// first line of each. Every window is a program of its own, so the folder is
// read afresh each time and nothing is held in memory; a file is written
// beside and renamed over, so no one ever reads half of one.
//
// The page never names a path: ids are made here and checked against ID. A
// file is untrusted like any other: the first line is cleaned here, and the
// page cleans the chat (its log is HTML) before showing it.

const { app, ipcMain } = require('electron');
const path = require('path');
const fsp = require('fs/promises');
const crypto = require('crypto');

const ID = /^[0-9a-z]{8,12}-[0-9a-f]{12}$/;
const KEEP = 200;                       // the newest are kept, the rest go
const MAX_BYTES = 32 * 1024 * 1024;     // one chat, pictures included
const HEAD_BYTES = 8 * 1024;            // the first line is never longer
const MAX_TITLE = 200;
const AGENTS = new Set(['claude', 'codex', 'api']);

const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
const fileOf = (dir, id) => path.join(dir, `${id}.jsonl`);
const when = (v, or) => (Number.isFinite(v) && v > 0 ? Math.min(v, Date.now() + 60000) : or);
const titleOf = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : '');
const agentsOf = (v) => (Array.isArray(v) ? [...new Set(v.filter((a) => AGENTS.has(a)))] : []);

// What the list shows of one chat, cleaned.
function headOf(id, v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const updated = when(v.updated, 0);
  if (!updated) return null;
  return { id, title: titleOf(v.title) || 'Untitled', agents: agentsOf(v.agents), created: when(v.created, updated), updated };
}

// A store in one folder (the user data folder's backdoor-chats, or a test's).
function store(dir) {
  async function readHead(id) {
    let fh;
    try {
      fh = await fsp.open(fileOf(dir, id), 'r');
      const buf = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
      const text = buf.subarray(0, bytesRead).toString('utf8');
      const end = text.indexOf('\n');
      return end > 0 ? headOf(id, JSON.parse(text.slice(0, end))) : null;
    } catch {
      return null;
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  // [{ id, title, agents, created, updated }], newest first. A file that
  // can't be read is left out.
  async function list() {
    let names;
    try { names = await fsp.readdir(dir); } catch { return []; }
    const ids = names.map((n) => /^(.+)\.jsonl$/.exec(n)?.[1]).filter((id) => id && ID.test(id));
    const heads = (await Promise.all(ids.map(readHead))).filter(Boolean);
    return heads.sort((a, b) => b.updated - a.updated);
  }

  // { id, title, agents, created, updated, chat } or null.
  async function load(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    try {
      const file = fileOf(dir, id);
      if ((await fsp.stat(file)).size > MAX_BYTES + HEAD_BYTES) return null;
      const text = await fsp.readFile(file, 'utf8');
      const end = text.indexOf('\n');
      if (end <= 0) return null;
      const head = headOf(id, JSON.parse(text.slice(0, end)));
      const chat = JSON.parse(text.slice(end + 1));
      if (!head || !chat || typeof chat !== 'object' || Array.isArray(chat)) return null;
      return { ...head, chat };
    } catch {
      return null;
    }
  }

  // Writes a chat: { title, agents, created, chat }. id null makes a new one.
  // Resolves { id } or { error }.
  async function save(id, v) {
    if (id != null && (typeof id !== 'string' || !ID.test(id))) return { error: 'Not a chat.' };
    if (!v || typeof v !== 'object' || !v.chat || typeof v.chat !== 'object' || Array.isArray(v.chat)) return { error: 'Nothing to keep.' };
    let body;
    try { body = JSON.stringify(v.chat); } catch { return { error: 'The chat can\'t be kept.' }; }
    if (Buffer.byteLength(body) > MAX_BYTES) return { error: 'The chat is too big to keep.' };
    id ||= newId();
    const now = Date.now();
    const head = { title: titleOf(v.title) || 'Untitled', agents: agentsOf(v.agents), created: when(v.created, now), updated: now };
    const file = fileOf(dir, id), tmp = `${file}.${process.pid}.tmp`;
    // The folder is only looked over when a chat is added: a chat is saved
    // again and again as it goes, and reading every file's head each time
    // was wasted.
    const added = !(await fsp.stat(file).then(() => true, () => false));
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(tmp, `${JSON.stringify(head)}\n${body}`);
      await fsp.rename(tmp, file);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      return { error: String(err?.message || err) };
    }
    if (added) await prune();
    return { id };
  }

  async function remove(id) {
    if (typeof id !== 'string' || !ID.test(id)) return false;
    try { await fsp.rm(fileOf(dir, id)); return true; } catch { return false; }
  }

  // Only the newest KEEP stay.
  async function prune() {
    const all = await list();
    for (const c of all.slice(KEEP)) await fsp.rm(fileOf(dir, c.id), { force: true }).catch(() => {});
  }

  return { list, load, save, remove };
}

// For our page only (trusted(e)).
function register(trusted = () => true) {
  let chats = null;
  const s = () => (chats ||= store(path.join(app.getPath('userData'), 'backdoor-chats')));
  ipcMain.handle('chats:list', (e) => (trusted(e) ? s().list() : []));
  ipcMain.handle('chats:load', (e, id) => (trusted(e) ? s().load(id) : null));
  ipcMain.handle('chats:save', (e, id, v) => (trusted(e) ? s().save(id, v) : { error: 'Not allowed.' }));
  ipcMain.handle('chats:delete', (e, id) => (trusted(e) ? s().remove(id) : false));
}

module.exports = { register, store, ID, KEEP, MAX_BYTES };
