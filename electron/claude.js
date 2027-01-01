// The Claude panel's side of the main process. The API key lives only
// here, encrypted with safeStorage in the user data folder; the page never
// sees it. The page runs the conversation and the tools (app/js/claude.js) and
// asks this module to send each request, which streams back as events.
//
// Claude's is one of the services the API button can use (other-api.js has the rest). Which
// one, and each one's address and model, is in api-service.json; the others' keys are kept
// encrypted in api-keys.bin by address, so a key only ever goes where it was given for.

const { app, ipcMain, safeStorage, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs/promises');
const Anthropic = require('@anthropic-ai/sdk').default;
const other = require('./other-api');

const keyFile = () => path.join(app.getPath('userData'), 'claude-key.bin');
const MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// Haiku has no server-side fallback for refusals.
const FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

let client = null, midTurn = false;   // midTurn: Claude asked for a tool, whose answer hasn't been sent yet
const running = new Map();   // request id -> stream

async function savedKey() {
  try {
    const bytes = await fs.readFile(keyFile());
    return safeStorage.decryptString(bytes);
  } catch {
    return '';
  }
}

// A client with the saved key, or else whatever the SDK finds by itself
// (ANTHROPIC_API_KEY, or a profile from `ant auth login`). null if neither.
async function getClient() {
  if (client) return client;
  const apiKey = await savedKey();
  if (!apiKey && !(await claudeStatus()).ready) return null;
  try {
    client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();
  } catch {
    client = null;
  }
  return client;
}

const serviceFile = () => path.join(app.getPath('userData'), 'api-service.json');
const keysFile = () => path.join(app.getPath('userData'), 'api-keys.bin');
const serviceOf = (id) => other.SERVICES.find((s) => s.id === id);
async function otherKeys() { try { const v = JSON.parse(safeStorage.decryptString(await fs.readFile(keysFile()))); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
// The service picked: { id, name, address, model, of } (of: what each was last set to).
async function service() {
  let v = {};
  try { v = JSON.parse(await fs.readFile(serviceFile(), 'utf8')) || {}; } catch { /* Claude */ }
  const s = serviceOf(v.service) || other.SERVICES[0], of = v.of && typeof v.of === 'object' ? v.of : {};
  return { id: s.id, name: s.id === 'other' ? hostOf(of.other?.address) || s.name : s.name, address: addressFor(s, of[s.id]?.address), model: String(of[s.id]?.model || ''), of };
}
const hostOf = (a) => { try { return new URL(a).host; } catch { return ''; } };
// Only Other and the ones on this computer may be somewhere else.
const addressFor = (s, given) => (s.local || s.id === 'other' ? other.addressOf(given) || s.address || '' : s.address || '');
const otherRequest = async (s, p) => ({ ...p, address: s.address, model: s.model, key: (await otherKeys())[s.address] || '' });

// { service, address?, key?, model? }: key '' takes the saved one away, undefined leaves it.
async function setService(p) {
  const s = serviceOf(p?.service);
  if (!s) throw new Error('Unknown service.');
  const now = await service(), key = p.key === undefined ? undefined : String(p.key).trim();
  if (s.id !== 'claude') {
    if (p.address && !other.addressOf(p.address)) throw new Error('That address can\'t be used. It starts with https://, or http:// on this computer or your own network.');
    const address = addressFor(s, p.address);
    if (!address) throw new Error('There is no address yet.');
    if (key !== undefined) {
      const keys = await otherKeys();
      if (key) {
        if (!/^[\x21-\x7e]{1,1000}$/.test(key)) throw new Error('That isn\'t an API key.');
        if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot encrypt the key, so it was not saved.');
        keys[address] = key;
      } else delete keys[address];
      await fs.writeFile(keysFile(), safeStorage.encryptString(JSON.stringify(keys)));
    }
    now.of[s.id] = { address, model: String(p.model ?? now.of[s.id]?.model ?? '').trim().slice(0, 200) };
  }
  await fs.writeFile(serviceFile(), JSON.stringify({ service: s.id, of: now.of }, null, 1));
  return status();
}
async function serviceModels(p) {
  const s = serviceOf(p?.service);
  if (!s || s.id === 'claude') return { models: [] };
  const address = addressFor(s, p.address);
  return other.models({ address, key: String(p.key || '').trim() || (await otherKeys())[address] || '' });
}

// The SDK finds its credentials lazily, so a profile is only guessed at from
// its folder; a request that fails to authenticate shows the key form again.
async function status() {
  const s = await service(), keys = await otherKeys(), claude = await claudeStatus();
  const services = other.SERVICES.map((x) => { const address = addressFor(x, s.of[x.id]?.address); return { ...x, address, model: s.of[x.id]?.model || '', saved: x.id === 'claude' ? claude.source === 'saved' : !!keys[address] }; });
  const own = s.id === 'claude' ? claude : { ready: !!(s.address && s.model), source: keys[s.address] ? 'saved' : 'none' };
  return { ...own, service: s.id, name: s.name, model: s.model, services };
}
async function claudeStatus() {
  if (await savedKey()) return { ready: true, source: 'saved' };
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return { ready: true, source: 'environment' };
  try {
    await fs.stat(path.join(os.homedir(), '.config', 'anthropic'));
    return { ready: true, source: 'profile' };
  } catch {
    return { ready: false, source: 'none' };
  }
}

// Only the parts of a request the page decides; the rest is fixed here.
function requestOf(p) {
  const model = MODELS.has(p.model) ? p.model : 'claude-opus-5-5';
  const body = {
    model,
    max_tokens: 64000,
    system: String(p.system || ''),
    tools: Array.isArray(p.tools) ? p.tools : [],
    messages: Array.isArray(p.messages) ? p.messages : [],
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: EFFORTS.has(p.effort) ? p.effort : 'high' },
    cache_control: { type: 'ephemeral' },
  };
  if (FALLBACK.has(model)) {
    body.betas = ['server-side-fallback-2026-07-01'];
    body.fallbacks = 'default';
  }
  return body;
}

// What the page is told about an error: a short message and a kind it can act on.
function describe(err) {
  if (err instanceof Anthropic.APIUserAbortError) return { kind: 'aborted', message: 'Stopped.' };
  if (err instanceof Anthropic.AuthenticationError) return { kind: 'auth', message: 'The API key was refused. Check it (API, in the Agent Backdoor).' };
  if (err instanceof Anthropic.PermissionDeniedError) return { kind: 'auth', message: `Not allowed: ${err.message}` };
  if (err instanceof Anthropic.RateLimitError) return { kind: 'rate', message: 'Rate limited. Wait a moment and try again.' };
  if (err instanceof Anthropic.BadRequestError) return { kind: 'request', message: err.message };
  if (err instanceof Anthropic.APIError) return { kind: 'api', message: `API error ${err.status ?? ''}: ${err.message}` };
  if (err instanceof Anthropic.APIConnectionError) return { kind: 'network', message: 'Could not reach the Claude API. Check the connection.' };
  return { kind: 'other', message: String(err?.message || err) };
}

// One question with no tools and no chat (a package's check): { promise, stop }.
function askOnce({ system, prompt, model, effort }) {
  let stream = null, stopped = false;
  const stopper = new AbortController();
  const promise = (async () => {
    const s = await service();
    if (s.id !== 'claude') {
      const r = await other.send(await otherRequest(s, { system, effort, messages: [{ role: 'user', content: prompt }] }), { signal: stopper.signal });
      return r.error ? { error: r.error.kind === 'aborted' ? { kind: 'stopped', message: 'Stopped.' } : r.error } : { text: r.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('') };
    }
    const c = await getClient();
    if (!c) return { error: { kind: 'auth', message: 'There is no Claude API key.' } };
    if (stopped) return { error: { kind: 'stopped', message: 'Stopped.' } };
    try {
      const { tools, ...body } = requestOf({ system, model, effort, messages: [{ role: 'user', content: prompt }] });
      stream = c.beta.messages.stream(body);
      const m = await stream.finalMessage();
      return { text: m.content.filter((b) => b.type === 'text').map((b) => b.text).join('') };
    } catch (err) {
      const e = describe(err);
      return { error: e.kind === 'aborted' ? { kind: 'stopped', message: 'Stopped.' } : e };
    }
  })();
  return { promise, stop() { stopped = true; stopper.abort(); stream?.abort(); } };
}

function register(getWin) {
  const send = (...args) => {
    const win = getWin();
    if (win && !win.isDestroyed()) win.webContents.send('claude:event', ...args);
  };

  ipcMain.handle('claude:status', () => status());

  ipcMain.handle('claude:set-key', async (_e, key) => {
    key = String(key || '').trim();
    client = null;
    if (!key) {
      await fs.rm(keyFile(), { force: true });
      return status();
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot encrypt the key, so it was not saved.');
    await fs.writeFile(keyFile(), safeStorage.encryptString(key));
    return status();
  });

  ipcMain.handle('claude:set-service', (_e, p) => setService(p));
  ipcMain.handle('claude:models', (_e, p) => serviceModels(p));
  // Where a service gives out keys.
  ipcMain.handle('claude:open-console', (_e, id) => shell.openExternal(serviceOf(id)?.keys || 'https://platform.claude.com/settings/keys'));

  // Streams one request. Events go out as ('claude:event', id, event); the
  // promise resolves { message } or { error: { kind, message } }, with ended:
  // true when an { type: 'end' } event was sent after the last one. The answer
  // can overtake the events in a page that is held up, so it waits for that.
  ipcMain.handle('claude:send', async (_e, id, params) => {
    const s = await service();
    if (s.id !== 'claude') {
      const stopper = new AbortController();
      running.set(id, stopper);
      try {
        const r = await other.send(await otherRequest(s, params), { signal: stopper.signal, on: (ev) => send(id, ev) });
        midTurn = r.message?.stop_reason === 'tool_use';
        return { ...r, ended: true };
      } finally {
        running.delete(id);
        send(id, { type: 'end' });
      }
    }
    const c = await getClient();
    if (!c) return { error: { kind: 'auth', message: 'No API key yet. Add one in the Agent Backdoor.' } };
    let stream;
    try {
      stream = c.beta.messages.stream(requestOf(params));
      running.set(id, stream);
      stream.on('streamEvent', (ev) => {
        // Tool input arrives whole in the final message; its deltas aren't needed.
        if (ev.type === 'content_block_delta' && ev.delta.type === 'input_json_delta') return;
        if (ev.type === 'content_block_delta' && ev.delta.type === 'signature_delta') return;
        send(id, ev);
      });
      const message = await stream.finalMessage();
      midTurn = message.stop_reason === 'tool_use';
      return { message, ended: true };
    } catch (err) {
      return { error: describe(err), ended: true };
    } finally {
      running.delete(id);
      send(id, { type: 'end' });
    }
  });

  ipcMain.handle('claude:cancel', (_e, id) => {
    running.get(id)?.abort();
  });
}

module.exports = { register, status, service, askOnce, busy: () => midTurn || running.size > 0 };
