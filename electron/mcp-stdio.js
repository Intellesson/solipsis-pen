// The way in for agent programs that start their tools themselves (Cursor, VS Code, Gemini
// CLI, Claude Desktop and the like): they run this file with our own program as a plain Node,
// and it carries each message between them and the running app's server (mcp-http.js).
// Started as: <program> mcp-stdio.js <data folder> <first port> <name>, with
// ELECTRON_RUN_AS_NODE=1. The token is read from the data folder each time, so it is in no
// other program's settings and a new one needs nothing done there. It works whether the app
// is open yet or not: what is asked while it isn't is answered with that.
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const readline = require('readline');

const LOOK = 4000, PORTS = 20;

function start({ dir, first, name, input = process.stdin, output = process.stdout, look = LOOK, done = () => process.exit(0) }) {
  const known = path.join(dir, 'backdoor-tools.json');
  const say = (m) => output.write(`${JSON.stringify(m)}\n`);
  const door = () => { try { const v = JSON.parse(fs.readFileSync(path.join(dir, 'backdoor.json'), 'utf8')); return { on: v.on === true, token: /^[0-9a-f]{64}$/.test(v.token) ? v.token : '' }; } catch { return { on: false, token: '' }; } };
  const asleep = () => (door().on ? `${name} isn't open. Ask the user to open it, then try again.` : `${name}'s Agent Backdoor is off. Ask the user to open ${name}, and in the Agent Backdoor panel press MCP and turn on the local server. Then try again.`);
  const going = new Map();   // request id -> its http request, so it can be given up
  let port = 0, session = '', hello = null, listed = '', looks = 0, looking = null;
  const names = (r) => (r?.result?.tools || []).map((t) => t.name).join();

  function post(to, message, id) {
    return new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify(message));
      const req = http.request({ host: '127.0.0.1', port: to, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': body.length, Authorization: `Bearer ${door().token}`, ...(session && { 'Mcp-Session-Id': session }) } }, (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c)); res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 200 && res.statusCode !== 202) { reject(new Error(`The app said ${res.statusCode}.`)); return; }
          if (res.headers['mcp-session-id']) session = res.headers['mcp-session-id'];
          try { const t = Buffer.concat(parts).toString('utf8'); resolve(t ? JSON.parse(t) : null); } catch (err) { reject(err); }
        });
      });
      if (id !== undefined) going.set(id, req);
      // A call may wait for the user as long as it takes; only finding the app is hurried.
      if (id === undefined) req.setTimeout(1500, () => req.destroy(new Error('No answer.')));
      req.on('error', reject); req.on('close', () => { if (going.get(id) === req) going.delete(id); });
      req.end(body);
    });
  }
  const ping = (p) => post(p, { jsonrpc: '2.0', id: 0, method: 'ping' }).then((r) => !!r && 'result' in r, () => false);
  // The port of the app that knows our token: the last one, else each of its own in turn.
  async function find() {
    const d = door();
    if (!d.on || !d.token) return 0;
    if (port && await ping(port)) return port;
    session = '';
    port = 0;
    for (let i = 0; i < PORTS && !port; i++) if (await ping(first + i)) port = first + i;
    // A window opened since: it is told who is asking.
    if (port && hello) await post(port, { ...hello, id: 0 }).catch(() => {});
    return port;
  }
  const open = () => (looking ||= find().finally(() => { looking = null; }));

  async function answer(m) {
    const id = m.id, is = 'id' in m && typeof m.method === 'string';
    if (!is) {
      if (m.method === 'notifications/cancelled') going.get(m.params?.requestId)?.destroy(new Error('cancelled'));
      return;
    }
    const at = await open(), ok = (result) => say({ jsonrpc: '2.0', id, result });
    if (m.method === 'ping') { ok({}); return; }
    if (m.method === 'initialize') {
      hello = m;
      const r = at ? await post(at, m, id).catch(() => null) : null;
      const v = m.params?.protocolVersion;
      ok(r?.result ? { ...r.result, capabilities: { ...r.result.capabilities, tools: { listChanged: true } } } : { protocolVersion: typeof v === 'string' ? v : '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name, version: '1' }, instructions: asleep() });
      return;
    }
    if (m.method === 'tools/list') {
      const r = at ? await post(at, m, id).catch(() => null) : null;
      if (r?.result) { listed = names(r); looks = 0; try { fs.writeFileSync(known, JSON.stringify(r.result)); } catch { /* not kept */ } say({ ...r, id }); return; }
      // Those it had last time, so an agent started before the app knows what there will be.
      listed = '';
      let last = null; try { last = JSON.parse(fs.readFileSync(known, 'utf8')); } catch { /* never open yet */ }
      ok({ tools: Array.isArray(last?.tools) ? last.tools : [] });
      return;
    }
    if (!at) { if (m.method === 'tools/call') ok({ content: [{ type: 'text', text: asleep() }], isError: true }); else say({ jsonrpc: '2.0', id, error: { code: -32603, message: asleep() } }); return; }
    try { const r = await post(at, m, id); say({ ...r, id }); } catch (err) {
      if (err.message === 'cancelled') return;
      ok({ content: [{ type: 'text', text: `${name} closed or stopped answering before this finished.` }], isError: true });
    }
  }
  // Whoever asked too early is told once there are tools: the app wasn't open yet, or was
  // still starting, when it gives only a few. A minute of looking covers a slow start.
  const timer = setInterval(async () => {
    if (!hello || (listed && ++looks > 60000 / look)) return;
    const at = await open(), now = at ? names(await post(at, { jsonrpc: '2.0', id: 0, method: 'tools/list' }).catch(() => null)) : '';
    if (now && now !== listed) { listed = now; say({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); }
  }, look);
  const lines = readline.createInterface({ input });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { say({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not JSON.' } }); return; }
    for (const one of Array.isArray(m) ? m : [m]) if (one && typeof one === 'object') answer(one).catch((err) => { if ('id' in one) say({ jsonrpc: '2.0', id: one.id, error: { code: -32603, message: String(err?.message || err) } }); });
  });
  lines.on('close', () => { clearInterval(timer); for (const r of going.values()) r.destroy(); done(); });
}

if (require.main === module || process.argv[1] === __filename) {
  const [dir, first, name] = process.argv.slice(2);
  start({ dir, first: Number(first), name: name || 'The app' });
}
module.exports = { start };
