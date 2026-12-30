// A small MCP server over HTTP (the Streamable HTTP transport, JSON answers
// only), so agents outside the app (Claude Code, Codex) can use the same
// tools as the Claude panel. It knows nothing about the app: every request
// that does real work goes to one callback, handle(), which backdoor.js
// forwards to the window. No electron here, so it can be tested in plain Node.
//
// Anything on this computer can reach a port on 127.0.0.1, web pages in a
// browser included, so every request is checked before its body is read: the
// bearer token, no Origin header (browsers always send one on a cross-site
// POST, agents don't) and a Host naming this port (DNS rebinding).

const http = require('http');
const crypto = require('crypto');

const PORTS = Array.from({ length: 20 }, (_, i) => 47821 + i);
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 4 * 1024 * 1024;
const MAX_SESSIONS = 200;
// Long enough for any agent to send its body; a tool call's answer may take
// minutes (the user approving it), and that is not limited at all.
const BODY_TIME = 60 * 1000;

const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, NO_METHOD = -32601, INVALID_PARAMS = -32602, INTERNAL = -32603;

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Compares in constant time, so the token can't be guessed a byte at a time.
// Hashing first makes both sides the same length.
function sameToken(given, wanted) {
  if (!wanted || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(wanted).digest();
  return crypto.timingSafeEqual(a, b) && given.length === wanted.length;
}

// Only text and pictures go back to the agent, in MCP's own shape.
function contentOf(list) {
  if (!Array.isArray(list)) return [{ type: 'text', text: String(list ?? '') }];
  return list.map((c) => {
    if (c && c.type === 'image' && typeof c.data === 'string') return { type: 'image', data: c.data, mimeType: String(c.mimeType || 'image/png') };
    if (c && c.type === 'text') return { type: 'text', text: String(c.text ?? '') };
    return { type: 'text', text: typeof c === 'string' ? c : JSON.stringify(c) };
  });
}

function toolOf(t) {
  const tool = {
    name: String(t?.name ?? ''),
    description: String(t?.description ?? ''),
    inputSchema: t?.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
  };
  if (typeof t?.title === 'string') tool.title = t.title;
  if (t?.annotations && typeof t.annotations === 'object') tool.annotations = t.annotations;
  return tool;
}

// getToken() is asked on every request, so a new token takes effect at once.
// getRuns() lists [token, run id] pairs: a run started from our panel gets
// a token of its own, so its calls can be told from any other agent's.
// handle(request, { agent, run, signal }) does the work; see backdoor.js.
// name is the server's name, as the client lists it.
function createMcpServer({ getToken, getRuns = () => [], handle, name: serverName = 'mcp', version = '0.0.0' }) {
  const sessions = new Map();   // session id -> the client's name
  let port = null;

  function remember(name) {
    const id = crypto.randomBytes(16).toString('hex');
    sessions.set(id, String(name || 'Agent').slice(0, 60) || 'Agent');
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    return id;
  }

  // One JSON-RPC message. Resolves its answer, or null for a notification
  // (or for a response the client sent us, which needs none).
  async function answer(msg, ctx) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Not a JSON-RPC 2.0 message.' } };
    }
    const isRequest = 'id' in msg && (typeof msg.id === 'string' || typeof msg.id === 'number');
    if (typeof msg.method !== 'string') {
      // A response from the client, or junk: nothing to say either way.
      return isRequest || !('id' in msg) ? null : { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'No method.' } };
    }
    if (!isRequest) return null;   // notifications/initialized, cancelled, …
    try {
      return { jsonrpc: '2.0', id: msg.id, result: await run(msg.method, msg.params || {}, ctx) };
    } catch (err) {
      const code = err instanceof RpcError ? err.code : INTERNAL;
      return { jsonrpc: '2.0', id: msg.id, error: { code, message: String(err?.message || err) } };
    }
  }

  async function run(method, params, ctx) {
    if (!params || typeof params !== 'object') throw new RpcError(INVALID_PARAMS, 'params must be an object.');
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        let instructions = '';
        try {
          instructions = String((await handle({ kind: 'hello' }, { agent: ctx.agent, run: ctx.run, signal: ctx.signal }))?.instructions || '');
        } catch { /* the tools still work without them */ }
        ctx.newSession = remember(params.clientInfo?.name);
        return {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version },
          instructions,
        };
      }
      case 'ping':
        return {};
      case 'tools/list': {
        const r = await handle({ kind: 'list' }, { agent: ctx.agent, run: ctx.run, signal: ctx.signal });
        return { tools: (Array.isArray(r?.tools) ? r.tools : []).map(toolOf) };
      }
      case 'tools/call': {
        if (typeof params.name !== 'string' || !params.name) throw new RpcError(INVALID_PARAMS, 'tools/call needs a tool name.');
        const input = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
        // A tool that fails is still an answer the agent can read and act on.
        try {
          const r = await handle({ kind: 'call', name: params.name, input }, { agent: ctx.agent, run: ctx.run, signal: ctx.signal });
          return { content: contentOf(r?.content), isError: !!r?.isError };
        } catch (err) {
          return { content: [{ type: 'text', text: String(err?.message || err) }], isError: true };
        }
      }
      default:
        throw new RpcError(NO_METHOD, `Unknown method: ${method}`);
    }
  }

  function refuse(res, status, message) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(message);
  }

  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    // Checks first, body later: nothing from a stranger is parsed.
    if (req.headers.origin !== undefined) return refuse(res, 403, 'Requests from web pages are not accepted.');
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(res, 403, 'Wrong host.');
    if (url !== '/mcp') return refuse(res, 404, 'Not found.');
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    let wanted = '';
    try { wanted = String(getToken() || ''); } catch { /* no token, no entry */ }
    let run = null, known = sameToken(token, wanted);
    if (!known) {
      let runs = [];
      try { runs = getRuns() || []; } catch { /* none */ }
      for (const [t, id] of runs) if (sameToken(token, t)) { known = true; run = id; }
    }
    if (!known) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'WWW-Authenticate': 'Bearer' });
      return res.end('Wrong or missing token.');
    }

    const sid = String(req.headers['mcp-session-id'] || '');
    if (req.method === 'GET') {
      // No stream from server to client: every answer comes with its request.
      res.writeHead(405, { Allow: 'POST, DELETE' });
      return res.end();
    }
    if (req.method === 'DELETE') {
      sessions.delete(sid);
      res.writeHead(200);
      return res.end();
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' });
      return res.end();
    }

    // A tool call can wait for the user as long as it takes.
    req.setTimeout(0);
    res.setTimeout(0);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });

    const chunks = [];
    let size = 0, done = false;
    const slow = setTimeout(() => { if (!done) { done = true; refuse(res, 408, 'Too slow.'); req.destroy(); } }, BODY_TIME);
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > MAX_BODY) {
        done = true;
        clearTimeout(slow);
        refuse(res, 413, 'Too large.');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('error', () => { done = true; clearTimeout(slow); });
    req.on('end', async () => {
      if (done) return;
      done = true;
      clearTimeout(slow);
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Not JSON.' } });
      }
      const ctx = { agent: sessions.get(sid) || 'Agent', run, signal: abort.signal, newSession: null };
      const batch = Array.isArray(body);
      if (batch && !body.length) return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Empty batch.' } });
      const answers = (await Promise.all((batch ? body : [body]).map((m) => answer(m, ctx)))).filter(Boolean);
      if (res.destroyed || abort.signal.aborted) return;
      const headers = ctx.newSession ? { 'Mcp-Session-Id': ctx.newSession } : {};
      if (!answers.length) {
        res.writeHead(202, headers);
        return res.end();
      }
      reply(res, 200, batch ? answers : answers[0], headers);
    });
  });
  // Node's defaults would cut off a request that is still waiting on the user.
  server.requestTimeout = 0;
  server.headersTimeout = 30 * 1000;
  server.timeout = 0;

  function reply(res, status, data, headers = {}) {
    const text = JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), ...headers });
    res.end(text);
  }

  // Tries each port in turn and keeps the first that is free (every app
  // window is a program of its own, so several may be listening).
  function listen(ports = PORTS) {
    return new Promise((resolve, reject) => {
      const list = [...ports];
      const next = () => {
        if (!list.length) return reject(new Error(`No free port between ${ports[0]} and ${ports[ports.length - 1]}.`));
        const p = list.shift();
        const fail = (err) => {
          server.off('listening', ok);
          if (err.code === 'EADDRINUSE' || err.code === 'EACCES') next();
          else reject(err);
        };
        const ok = () => {
          server.off('error', fail);
          port = server.address().port;
          resolve(port);
        };
        server.once('error', fail);
        server.once('listening', ok);
        server.listen(p, '127.0.0.1');
      };
      next();
    });
  }

  function close() {
    return new Promise((resolve) => {
      port = null;
      sessions.clear();
      if (!server.listening) return resolve();
      server.close(() => resolve());
      // Requests waiting on the user would hold the server open.
      server.closeAllConnections?.();
    });
  }

  return {
    listen,
    close,
    get port() { return port; },
  };
}

module.exports = { createMcpServer, PORTS, VERSIONS };
