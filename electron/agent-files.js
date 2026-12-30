// File tools for Codex, answered by our own server (backdoor.js). Claude Code
// brings its own and asks us before each edit; Codex works on files through a
// shell, which on Windows needs a sandbox that adds accounts and firewall rules
// to the computer, and which can't ask first. So Codex's shell stays read-only
// and it works on files here instead: reading in the workspace and the app as
// shipped, changing only in the workspace, each change allowed by backdoor.js
// approve() as Claude Code's are. No electron here, so Node can test it.

const fs = require('fs');
const path = require('path');

const MAX_READ = 100000, MAX_FILE = 4 * 1024 * 1024, MAX_LIST = 500, MAX_HITS = 100;
const str = { type: 'string' }, int = { type: 'integer', minimum: 1 };
const tool = (name, description, properties, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });

const TOOLS = [
  tool('list_files', 'Lists the files under a folder of the workspace (the default) or of the app as shipped. match: only paths containing it.', { path: str, match: str }),
  tool('read_file', 'Reads a text file in the workspace or the app as shipped, with line numbers. offset: the first line; limit: how many.', { path: str, offset: int, limit: int }, ['path']),
  tool('search_files', 'Finds a text (not a pattern) in the files under a folder: path, line number and line.', { text: str, path: str }, ['text']),
  tool('write_file', 'Writes a whole text file in the workspace, making its folders. Use this, not a shell, to make files.', { path: str, content: str }, ['path', 'content']),
  tool('edit_file', 'Replaces old_text, which must be in the file exactly once, with new_text, in a file in the workspace.', { path: str, old_text: str, new_text: str }, ['path', 'old_text', 'new_text']),
  tool('delete_file', 'Deletes one file in the workspace.', { path: str }, ['path']),
];
const NAMES = new Set(TOOLS.map((t) => t.name));
const CHANGES = new Set(['write_file', 'edit_file', 'delete_file']);

const GUIDE = 'Your shell can only read, and may not run at all. Work on files with the list_files, read_file, search_files, write_file, edit_file and delete_file tools: they can change the workspace, so never say it is read-only. Paths are relative to the workspace, or full.';

const inside = (root, file) => {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(root), norm(file));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

// A path to read, links followed, if it is in one of the folders.
function readable(file, dirs) {
  const full = path.resolve(dirs[0], String(file || '.'));
  let real;
  try { real = fs.realpathSync.native(full); } catch { throw new Error(`There is no ${file || 'such folder'}.`); }
  const root = dirs.map((d) => { try { return fs.realpathSync.native(d); } catch { return null; } }).find((d) => d && inside(d, real));
  if (!root || /^\.git([\\/]|$)/i.test(path.relative(root, real))) throw new Error(`Only files in these folders can be read: ${dirs.join(', ')}`);
  return real;
}

// Every file under a folder, not following links.
function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(f);
    else if (e.isFile()) yield f;
  }
}

function text(file) {
  if (fs.statSync(file).size > MAX_FILE) throw new Error('That file is too large.');
  const data = fs.readFileSync(file);
  if (data.includes(0)) throw new Error('That isn\'t a text file.');
  return data.toString('utf8');
}

// Runs one. dirs: the workspace first, then what else may be read.
// allow(kind, args) resolves null, or why the change may not go ahead; it is
// what checks that the file is in the workspace.
async function run(name, input, { dirs, allow }) {
  const v = input && typeof input === 'object' ? input : {};
  const shown = (f) => { const root = fs.realpathSync.native(dirs[0]); return inside(root, f) ? path.relative(root, f).split(path.sep).join('/') : f; };
  if (name === 'list_files') {
    const out = [];
    let more = false;
    for (const f of walk(readable(v.path, dirs))) {
      const p = shown(f);
      if (v.match && !p.toLowerCase().includes(String(v.match).toLowerCase())) continue;
      if (out.length >= MAX_LIST) { more = true; break; }
      out.push(p);
    }
    return `${out.join('\n') || 'No files.'}${more ? `\n(the first ${MAX_LIST})` : ''}`;
  }
  if (name === 'read_file') {
    const lines = text(readable(v.path, dirs)).split('\n'), from = Math.max(1, v.offset || 1);
    let out = '', n = from;
    for (; n <= lines.length && n < from + (v.limit || Infinity) && out.length < MAX_READ; n++) out += `${n}\t${lines[n - 1].slice(0, MAX_READ)}\n`;
    return `${out}${n <= lines.length ? `(${lines.length} lines; the next is ${n})` : ''}`;
  }
  if (name === 'search_files') {
    if (!v.text) throw new Error('Say what to look for.');
    const at = readable(v.path, dirs), out = [];
    for (const f of fs.statSync(at).isDirectory() ? walk(at) : [at]) {
      let body;
      try { body = text(f); } catch { continue; }
      if (!body.includes(v.text)) continue;
      for (const [i, l] of body.split('\n').entries()) {
        if (l.includes(v.text)) out.push(`${shown(f)}:${i + 1}: ${l.trim().slice(0, 300)}`);
        if (out.length >= MAX_HITS) return `${out.join('\n')}\n(the first ${MAX_HITS})`;
      }
    }
    return out.join('\n') || 'Not found.';
  }
  if (!CHANGES.has(name)) throw new Error(`There is no tool ${name}.`);
  if (typeof v.path !== 'string' || !v.path) throw new Error('Say which file.');
  const file = path.resolve(dirs[0], v.path);
  let next = null, args;
  if (name === 'write_file') {
    next = String(v.content ?? '');
    args = { file_path: file, content: next };
  } else if (name === 'edit_file') {
    const was = text(readable(file, dirs)), old = String(v.old_text ?? '');
    // A file with Windows line ends is matched as the agent was shown it.
    const crlf = was.includes('\r\n') && !old.includes('\r');
    const from = crlf ? old.replace(/\n/g, '\r\n') : old, to = crlf ? String(v.new_text ?? '').replace(/\r?\n/g, '\r\n') : String(v.new_text ?? '');
    const count = from ? was.split(from).length - 1 : 0;
    if (count !== 1) throw new Error(count ? `old_text is there ${count} times; give more of what is around it.` : 'old_text isn\'t in the file. Read it again.');
    next = was.replace(from, () => to);
    args = { file_path: file, old_string: old, new_string: String(v.new_text ?? '') };
  } else {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file ${v.path}.`);
    args = { file_path: file, old_string: '(the whole file)', new_string: '(deleted)' };
  }
  if (next !== null && Buffer.byteLength(next) > MAX_FILE) throw new Error('That is too large for one file.');
  const why = await allow(name === 'write_file' ? 'Write' : 'Edit', args);
  if (why) throw new Error(why);
  if (next === null) fs.unlinkSync(file);
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
  }
  return next === null ? `Deleted ${v.path}.` : `Wrote ${v.path}.`;
}

module.exports = { TOOLS, NAMES, CHANGES, GUIDE, run };
