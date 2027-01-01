// The agent programs on this computer that can use our tools, and connecting one: our entry
// is put in its own settings file, beside whatever else is there, and nothing else in it
// changes. The file is copied to our data folder first. One whose settings aren't plain JSON
// (comments in them, say) is left alone, and the user is given the entry to paste.
// No Electron, so it can be tested in plain Node. The same file in every app of the suite.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

// key: where its servers are kept. entry: ours, as it wants it.
const usual = ({ command, args, env }) => ({ command, args, env });
function clients({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const win = platform === 'win32', H = (...p) => path.join(home, ...p);
  const roaming = win ? env.APPDATA || H('AppData', 'Roaming') : platform === 'darwin' ? H('Library', 'Application Support') : env.XDG_CONFIG_HOME || H('.config');
  const local = win ? env.LOCALAPPDATA || H('AppData', 'Local') : '';
  const onPath = (name) => String(env.PATH || env.Path || '').split(path.delimiter).some((d) => d && (win ? ['.exe', '.cmd'] : ['']).some((x) => isFile(path.join(d.replace(/^"|"$/g, ''), name + x))));
  // Claude Desktop from the Store keeps its files in its package's own folder.
  let desktop = path.join(roaming, 'Claude');
  if (win) try { const p = fs.readdirSync(path.join(local, 'Packages')).find((n) => /^Claude_/.test(n)), d = p && path.join(local, 'Packages', p, 'LocalCache', 'Roaming', 'Claude'); if (d && isDir(d)) desktop = d; } catch { /* no packages */ }
  return [
    { id: 'claude-desktop', name: 'Claude Desktop', there: isDir(desktop), file: path.join(desktop, 'claude_desktop_config.json'), key: 'mcpServers', entry: usual },
    { id: 'cursor', name: 'Cursor', there: isDir(H('.cursor')) || onPath('cursor'), file: H('.cursor', 'mcp.json'), key: 'mcpServers', entry: usual },
    { id: 'vscode', name: 'VS Code (Copilot)', there: isDir(path.join(roaming, 'Code', 'User')), file: path.join(roaming, 'Code', 'User', 'mcp.json'), key: 'servers', entry: (e) => ({ type: 'stdio', ...usual(e) }) },
    { id: 'copilot', name: 'Copilot CLI', there: onPath('copilot'), file: H('.copilot', 'mcp-config.json'), key: 'mcpServers', entry: (e) => ({ type: 'local', ...usual(e), tools: ['*'] }) },
    { id: 'gemini', name: 'Gemini CLI', there: onPath('gemini') || isDir(H('.gemini')), file: H('.gemini', 'settings.json'), key: 'mcpServers', entry: usual },
    { id: 'windsurf', name: 'Windsurf', there: isDir(H('.codeium', 'windsurf')), file: H('.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers', entry: usual },
    { id: 'kiro', name: 'Kiro', there: isDir(H('.kiro')), file: H('.kiro', 'settings', 'mcp.json'), key: 'mcpServers', entry: usual },
    { id: 'qwen', name: 'Qwen Code', there: onPath('qwen') || isDir(H('.qwen')), file: H('.qwen', 'settings.json'), key: 'mcpServers', entry: usual },
    { id: 'opencode', name: 'OpenCode', there: onPath('opencode') || isDir(H('.config', 'opencode')), file: H('.config', 'opencode', 'opencode.json'), key: 'mcp', entry: ({ command, args, env: e }) => ({ type: 'local', command: [command, ...args], environment: e, enabled: true }) },
    { id: 'lmstudio', name: 'LM Studio', there: isDir(H('.lmstudio')), file: H('.lmstudio', 'mcp.json'), key: 'mcpServers', entry: usual },
  ];
}
// Its settings: { value, indent } ({} if there is no file yet), or null if they can't be changed safely.
function readSettings(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { value: {}, indent: 2 } : null; }
  const bom = text.startsWith('\ufeff'); if (bom) text = text.slice(1);
  if (!text.trim()) return { value: {}, indent: 2 };
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? { value, indent: /\n(\t| +)"/.exec(text)?.[1] || 2 } : null; } catch { return null; }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// server: { name, command, args, env }. Those installed: [{ id, name, file, connected }].
const list = (server, where) => clients(where).filter((c) => c.there).map((c) => { const all = readSettings(c.file)?.value?.[c.key]; return { id: c.id, name: c.name, file: c.file, connected: plain(all) && same(all[server.name], c.entry(server)) }; });
// The lines to paste by hand, for c or for any program that takes them the usual way.
const lines = (server, id, where) => { const c = clients(where).find((x) => x.id === id); return JSON.stringify({ [c?.key || 'mcpServers']: { [server.name]: (c?.entry || usual)(server) } }, null, 2); };

function write(file, value, indent, backups) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (isFile(file)) { fs.mkdirSync(backups, { recursive: true }); fs.copyFileSync(file, path.join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')} ${path.basename(path.dirname(file))} ${path.basename(file)}`)); }
  // Through a link to the file it stands for, so the link stays.
  let to = file; try { to = fs.realpathSync(file); } catch { /* new */ }
  const tmp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, indent)}\n`);
  fs.renameSync(tmp, to);
}
// Puts our entry in, or takes it out (on: false). { ok } or { ok: false, error, lines }.
function connect(id, server, { on = true, backups, where } = {}) {
  const c = clients(where).find((x) => x.id === id);
  if (!c?.there) return { ok: false, error: 'It isn\'t on this computer.' };
  const s = readSettings(c.file), byHand = { ok: false, error: `${c.name}'s settings can't be changed safely from here. Paste these lines into ${c.file}.`, lines: lines(server, id, where) };
  if (!s || (c.key in s.value && !plain(s.value[c.key]))) return byHand;
  const all = { ...s.value[c.key] };
  if (on) all[server.name] = c.entry(server); else if (server.name in all) delete all[server.name]; else return { ok: true };
  try { write(c.file, { ...s.value, [c.key]: all }, s.indent, backups); } catch (err) { return { ...byHand, error: `${byHand.error} (${err.code || err.message})` }; }
  return { ok: true };
}

// Programs that run models on this computer, which the API button can use: [{ id, name, address, models }], models null while it isn't running.
const LOCAL = [['ollama', 'Ollama', 'http://127.0.0.1:11434/v1'], ['lmstudio', 'LM Studio', 'http://127.0.0.1:1234/v1']];
async function localModels({ get = (...a) => fetch(...a), where = {}, local = LOCAL } = {}) {
  const home = where.home || os.homedir(), env = where.env || process.env;
  const there = { ollama: isDir(path.join(home, '.ollama')) || isDir(path.join(env.LOCALAPPDATA || home, 'Programs', 'Ollama')), lmstudio: isDir(path.join(home, '.lmstudio')) };
  const all = await Promise.all(local.map(async ([id, name, address]) => {
    try { const r = await get(`${address}/models`, { signal: AbortSignal.timeout(1200) }), v = r.ok ? await r.json() : null; if (Array.isArray(v?.data)) return { id, name, address, models: v.data.map((m) => String(m.id)).filter(Boolean) }; } catch { /* not running */ }
    return there[id] ? { id, name, address, models: null } : null;
  }));
  return all.filter(Boolean);
}
module.exports = { clients, list, connect, lines, localModels };
