// Agents of the user's own and other services' APIs: our entry put in other programs' settings
// (in a pretend home), the connector they start (mcp-stdio.js) against our real server, and
// the chat put into the shape of OpenAI's API and back, against a pretend service.
// node test/other-agents.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const agents = require('../electron/other-agents.js'), api = require('../electron/other-api.js'), { createMcpServer, PORTS } = require('../electron/mcp-http.js');
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${more}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'other agents-')), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- settings ----------
{
  const home = path.join(tmp, 'home'), env = { APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local'), XDG_CONFIG_HOME: path.join(home, 'Roaming'), PATH: '' }, where = { home, env, platform: 'win32' };
  const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }, get = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const server = { name: 'ours', command: 'C:\\App Folder\\app.exe', args: ['a b.js', 'd'], env: { X: '1' } }, backups = path.join(tmp, 'backups');
  check('nothing is found in an empty home', agents.list(server, where).length === 0);
  const cursor = path.join(home, '.cursor', 'mcp.json'), code = path.join(home, 'Roaming', 'Code', 'User', 'mcp.json');
  const before = '\ufeff{\n\t"mcpServers": { "theirs": { "command": "x" } },\n\t"other": [1]\n}';
  put(cursor, before); fs.mkdirSync(path.dirname(code), { recursive: true });
  check('the ones there are listed, not connected', same(agents.list(server, where).map((c) => [c.id, c.connected]), [['cursor', false], ['vscode', false]]), JSON.stringify(agents.list(server, where)));
  check('connecting works', agents.connect('cursor', server, { backups, where }).ok);
  check('what was there stays', same(get(cursor).mcpServers.theirs, { command: 'x' }) && same(get(cursor).other, [1]) && /\n\t"other"/.test(fs.readFileSync(cursor, 'utf8')));
  check('and it says connected', agents.list(server, where)[0].connected);
  check('the file as it was is kept', fs.readdirSync(backups).length === 1 && fs.readFileSync(path.join(backups, fs.readdirSync(backups)[0]), 'utf8') === before);
  check('one with no file yet gets one, its own way', agents.connect('vscode', server, { backups, where }).ok && get(code).servers.ours.type === 'stdio');
  check('an entry for a program moved elsewhere isn\'t connected', !agents.list({ ...server, command: 'D:\\app.exe' }, where)[0].connected);
  check('disconnecting takes only ours out', agents.connect('cursor', server, { on: false, backups, where }).ok && same(Object.keys(get(cursor).mcpServers), ['theirs']));
  const commented = '{ // mine\n "mcpServers": {} }'; put(cursor, commented);
  const no = agents.connect('cursor', server, { backups, where });
  check('a file with comments is left alone, and the lines given', !no.ok && /"ours"/.test(no.lines) && fs.readFileSync(cursor, 'utf8') === commented);
  check('one that isn\'t there is refused', !agents.connect('gemini', server, { backups, where }).ok && !fs.existsSync(path.join(home, '.gemini')));
}

// ---------- the connector ----------
{
  const dir = path.join(tmp, 'data folder'); fs.mkdirSync(dir);
  const token = require('node:crypto').randomBytes(32).toString('hex'), first = PORTS[0]; // of its own, or a copy of this test running beside it would answer
  // A port well away from a running app's.
  const own = Array.from({ length: 5 }, (_, i) => 39210 + i);
  let asked = [], release, started = false;
  const server = createMcpServer({ getToken: () => token, name: 'x', version: '1', handle: async (r, ctx) => { asked.push([r.kind, ctx.agent]); if (r.kind === 'hello') return { instructions: 'HELLO' }; if (r.kind === 'list') return { tools: [{ name: 'look', description: 'd' }, ...(started ? [{ name: 'draw', description: 'd' }] : [])] }; if (r.name === 'slow') await new Promise((go) => { release = go; ctx.signal.addEventListener('abort', () => { asked.push(['gone']); go(); }); }); return { content: [{ type: 'text', text: `did ${r.name} é` }] }; } });
  const child = spawn(process.execPath, [require.resolve('../electron/mcp-stdio.js'), dir, String(own[0]), 'The Thing'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const got = []; let left = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { left += d; const l = left.split('\n'); left = l.pop(); got.push(...l.map((x) => JSON.parse(x))); });
  const until = async (fn, ms = 9000) => { const end = Date.now() + ms; for (;;) { const r = got.find(fn); if (r || Date.now() > end) return r; await new Promise((go) => setTimeout(go, 20)); } };
  let n = 0; const tell = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const ask = (method, params) => { const id = ++n; child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); return until((m) => m.id === id); };
  const hi = await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'Cursor' }, capabilities: {} });
  check('it starts with the app closed', hi.result.serverInfo.name === 'The Thing' && /off/.test(hi.result.instructions));
  check('no tools yet, and no error', same((await ask('tools/list')).result.tools, []));
  fs.writeFileSync(path.join(dir, 'backdoor.json'), JSON.stringify({ on: true, token }));
  const shut = await ask('tools/call', { name: 'look', arguments: {} });
  check('a call while it is closed says to open it', shut.result.isError && /isn't open/.test(shut.result.content[0].text));
  await server.listen(own);
  check('once it opens, the agent hears there are tools', !!await until((m) => m.method === 'notifications/tools/list_changed'));
  check('and gets them', (await ask('tools/list')).result.tools[0].name === 'look');
  got.length = 0; started = true;
  check('one that came while it was starting hears of the rest', !!await until((m) => m.method === 'notifications/tools/list_changed') && (await ask('tools/list')).result.tools.length === 2);
  const did = await ask('tools/call', { name: 'draw', arguments: { a: 1 } });
  check('a call goes through and back', did.result.content[0].text === 'did draw é', JSON.stringify(did));
  check('the app knows who is asking', asked.some(([k, who]) => k === 'call' && who === 'Cursor'), JSON.stringify(asked));
  const id = ++n; child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'slow', arguments: {} } })}\n`);
  for (let i = 0; i < 200 && !release; i++) await new Promise((go) => setTimeout(go, 20));
  tell('notifications/cancelled', { requestId: id });
  for (let i = 0; i < 100 && !asked.some(([k]) => k === 'gone'); i++) await new Promise((go) => setTimeout(go, 20));
  check('a call given up is given up in the app', asked.some(([k]) => k === 'gone'));
  check('the token is in nothing it says or keeps', !JSON.stringify(got).includes(token) && !fs.readFileSync(path.join(dir, 'backdoor-tools.json'), 'utf8').includes(token));
  await server.close();
  check('closed again, the tools are still known', (await ask('tools/list')).result.tools.length === 2);
  const ended = new Promise((go) => child.on('exit', go)); child.stdin.end();
  check('it ends with the program that started it', await ended === 0);
  check('each app has ports of its own', first > 47000);
}

// ---------- other services ----------
{
  check('addresses', api.addressOf('localhost:11434/v1/') === 'http://localhost:11434/v1' && api.addressOf('api.x.com/v1/chat/completions') === 'https://api.x.com/v1' && api.addressOf('http://api.x.com/v1') === '' && api.addressOf('http://10.0.0.5:80/v1') === 'http://10.0.0.5/v1' && api.addressOf('http://10.evil.com/v1') === '' && api.addressOf('file:///c') === '' && api.addressOf('https://a:b@x.com') === '');
  const history = [
    { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'Hi' }] }, { role: 'system', content: 'Mode: auto' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 's' }, { type: 'text', text: 'Looking' }, { type: 'tool_use', id: 'toolu_1', name: 'look', input: { a: 1 } }, { type: 'tool_use', id: 'toolu_2', name: 'get', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'seen' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBBB' } }] }, { type: 'tool_result', tool_use_id: 'toolu_2', content: 'bad', is_error: true }, { type: 'text', text: 'And this' }] },
  ];
  const m = api.messagesOf('SYS', history);
  check('the chat in their shape', same(m.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'tool', 'user']) && m[1].content.length === 3 && m[2].tool_calls[0].function.arguments === '{"a":1}' && !JSON.stringify(m).includes('hm') && m[4].content === 'Error: bad' && m[5].content[0].image_url.url.endsWith('BBBB') && m[5].content[1].text === 'And this', JSON.stringify(m));
  let mode = '', bodies = [], auth = [];
  const service = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      auth.push(req.headers.authorization);
      if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'b-chat' }, { id: 'text-embedding-3' }, { id: 'models/a-chat' }] })); return; }
      const body = JSON.parse(b); bodies.push(body);
      if (mode === 'refuse') { res.statusCode = 401; res.end('{"error":{"message":"bad key sk-secret"}}'); return; }
      if (mode === 'plain' && body.stream_options) { res.statusCode = 400; res.end('{"error":{"message":"Unknown stream_options"}}'); return; }
      if (mode === 'whole') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'All at once' }, finish_reason: 'stop' }] })); return; }
      res.setHeader('content-type', 'text/event-stream');
      const say = (v) => res.write(`data: ${JSON.stringify(v)}\r\n\r\n`), d = (delta, finish_reason = null) => say({ choices: [{ delta, finish_reason }] });
      if (mode === 'hang') { d({ content: 'He' }); return; }
      if (mode === 'cut') { d({ content: 'Half' }); res.end(); return; }
      if (mode === 'plain') { d({ content: 'Fine' }, 'stop'); res.end('data: [DONE]\n\n'); return; }
      if (mode === 'loose') { d({ tool_calls: [{ id: 'x1', function: { name: 'one', arguments: '{"a":1}' } }] }); d({ tool_calls: [{ id: 'x2', function: { name: 'two', arguments: '{}' } }] }, 'stop'); res.end('data: [DONE]\n\n'); return; }
      d({ reasoning_content: 'Hmm' }); d({ content: 'Let ' }); d({ content: 'me' });
      d({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'look', arguments: '' }, extra_content: { google: { thought_signature: 'SIG' } } }] }); d({ tool_calls: [{ index: 0, function: { arguments: '{"wh' } }] }); d({ tool_calls: [{ index: 0, function: { arguments: 'at":"é"}' } }] });
      d({ tool_calls: [{ index: 1, id: 'c2', function: { name: 'get', arguments: '{}' } }] }, 'tool_calls'); say({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 10 } }); res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((go) => service.listen(0, '127.0.0.1', go));
  const address = `http://127.0.0.1:${service.address().port}/v1`, base = { address, key: 'sk-secret', model: 'm', system: 'S', effort: 'high', tools: [{ name: 'look', description: 'd', input_schema: { type: 'object' } }] };
  const evs = [], r = await api.send({ ...base, messages: [{ role: 'user', content: 'x' }] }, { on: (e) => evs.push(e) }), c = r.message?.content;
  check('words and calls come back as Claude\'s', r.message?.stop_reason === 'tool_use' && c[0].text === 'Let me' && c[1].name === 'look' && c[1].input.what === 'é' && c[2].name === 'get' && /^toolu_\w+$/.test(c[1].id) && r.message.used.context === 100, JSON.stringify(r));
  check('and as they are written', same(evs.filter((e) => e.type === 'content_block_start').map((e) => e.content_block.type), ['thinking', 'text', 'tool_use', 'tool_use']) && evs.filter((e) => e.delta?.type === 'text_delta').map((e) => e.delta.text).join('') === 'Let me');
  check('the tools and the key went', bodies[0].tools[0].function.name === 'look' && auth[0] === 'Bearer sk-secret');
  check('what came with a call goes back with it', api.messagesOf('', [{ role: 'assistant', content: c }])[1].tool_calls[0].extra_content.google.thought_signature === 'SIG');
  mode = 'loose'; const l = await api.send({ ...base, messages: [] });
  check('calls with no numbers are kept apart', same(l.message?.content.map((b) => b.name), ['one', 'two']) && l.message.stop_reason === 'tool_use', JSON.stringify(l));
  mode = 'plain'; const p = await api.send({ ...base, messages: [] });
  check('a service that knows fewer settings is asked with fewer', p.message?.content[0].text === 'Fine', JSON.stringify(p));
  mode = 'whole'; check('one that doesn\'t stream works', (await api.send({ ...base, messages: [] })).message?.content[0].text === 'All at once');
  mode = 'refuse'; const no = await api.send({ ...base, messages: [] });
  check('a refused key says so, and isn\'t repeated', no.error?.kind === 'auth' && !JSON.stringify(no).includes('secret'));
  mode = 'cut'; check('an answer cut off is an error', (await api.send({ ...base, messages: [] })).error?.kind === 'network');
  mode = 'hang'; const stop = new AbortController(), h = api.send({ ...base, messages: [] }, { signal: stop.signal, on: () => stop.abort() });
  check('Stop stops it', (await h).error?.kind === 'aborted');
  const list = await api.models(base); check('the models, without those that don\'t chat', same(list.models, ['a-chat', 'b-chat']), JSON.stringify(list));
  service.closeAllConnections(); service.close();
  check('one that isn\'t there', /Is it running/.test((await api.send({ ...base, messages: [] })).error?.message));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
