// The API button's other services: anything that answers as OpenAI's Chat Completions do
// (OpenAI, Gemini, OpenRouter, Ollama, LM Studio and the rest). The chat is kept as Claude's
// API has it, whichever service is picked, and put into their shape here on the way out and
// back, so a chat can go on with another service. No Electron; the same file in every app.
'use strict';

const crypto = require('crypto');

const SERVICES = [
  { id: 'claude', name: 'Claude' },
  { id: 'openai', name: 'OpenAI', address: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', name: 'Gemini', address: 'https://generativelanguage.googleapis.com/v1beta/openai', keys: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', name: 'OpenRouter', address: 'https://openrouter.ai/api/v1', keys: 'https://openrouter.ai/settings/keys' },
  { id: 'ollama', name: 'Ollama', address: 'http://127.0.0.1:11434/v1', local: true },
  { id: 'lmstudio', name: 'LM Studio', address: 'http://127.0.0.1:1234/v1', local: true },
  { id: 'other', name: 'Other', address: '' },
];
const PRIVATE = /^(localhost|\[::1\]|(127\.\d+|10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+)(:\d+)?(\/|$)/i;
// An address as it is kept, or '' if it can't be used: a key never goes over the internet unencrypted.
function addressOf(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(s)) s = `${PRIVATE.test(s) ? 'http' : 'https'}://${s}`;
  try {
    const u = new URL(s);
    if (u.username || u.password || (u.protocol !== 'https:' && !(u.protocol === 'http:' && PRIVATE.test(u.hostname)))) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '')}`;
  } catch { return ''; }
}

const textOf = (c) => (typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
const pictureOf = (b) => ({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
// What came with a tool call and has to go back with it (Gemini's signature): our id -> it.
const extras = new Map();
function messagesOf(system, messages, gemini) {
  const out = [{ role: 'system', content: String(system || '') }];
  // One after another from the user are one message: many local models need the turns to alternate.
  const user = (parts) => { if (!parts.length) return; const last = out.at(-1); if (last.role === 'user') last.content.push(...parts); else out.push({ role: 'user', content: [...parts] }); };
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'system') user([{ type: 'text', text: `<from-the-app>\n${textOf(blocks)}\n</from-the-app>` }]);
    else if (m.role === 'assistant') {
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => { const extra = extras.get(b.id) || (gemini && { google: { thought_signature: 'skip_thought_signature_validator' } }); return { id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) }, ...(extra && { extra_content: extra }) }; });
      out.push({ role: 'assistant', content: textOf(blocks) || (calls.length ? null : '…'), ...(calls.length && { tool_calls: calls }) });
    } else {
      // The answers come first, straight after the calls; their pictures can only be shown by the user.
      const pictures = [];
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        const seen = Array.isArray(b.content) ? b.content.filter((c) => c.type === 'image') : [];
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: `${b.is_error ? 'Error: ' : ''}${textOf(b.content)}${seen.length ? '\n(The picture follows.)' : ''}`.trim() || '(nothing)' });
        pictures.push(...seen.map(pictureOf));
      }
      user([...pictures, ...blocks.filter((b) => b.type === 'text' || b.type === 'image').map((b) => (b.type === 'image' ? pictureOf(b) : { type: 'text', text: b.text }))]);
    }
  }
  // Words alone go as words: some take nothing else.
  for (const m of out) if (Array.isArray(m.content) && m.content.every((p) => p.type === 'text')) m.content = m.content.map((p) => p.text).join('\n\n');
  return out;
}
const toolsOf = (tools) => (tools || []).map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object', properties: {} } } }));

// Models that only draw, listen, speak or measure.
const NOT_CHAT = /embed|whisper|\btts\b|-tts|dall-e|moderation|realtime|transcribe|-image\b|gpt-image|\bsora|babbage|davinci|\bveo|imagen|\baqa\b/i;
const fewer = new Set();   // address and model that refused the finer settings
const LINES = { 401: ['auth', 'The API key was refused. Check it.'], 403: ['auth', 'The API key isn\'t allowed to do this.'], 402: ['api', 'The account has run out of credit.'], 429: ['rate', 'Rate limited, or out of credit. Wait a moment and try again.'] };
async function problem(r) {
  let said = ''; try { const t = await r.text(); try { const v = JSON.parse(t), e = (Array.isArray(v) ? v[0] : v)?.error; said = typeof e === 'string' ? e : e?.message || ''; } catch { said = t.slice(0, 300); } } catch { /* nothing more */ }
  if (/support.{0,20}tools?|tools?.{0,30}not supported/i.test(said)) return { kind: 'model', message: 'This model can\'t use tools, so it can\'t work here. Pick another.' };
  const [kind, line] = LINES[r.status] || [r.status === 404 ? 'model' : 'api', r.status === 404 ? `There is no such model there. ${said}`.trim() : said || `The service said ${r.status}.`];
  return { kind, message: line };
}
const headers = (key) => ({ 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) });

// One request, answered as Claude's API would: { message } or { error: { kind, message } }.
// on(event) hears it as it comes, in the shape of Claude's stream.
async function send({ address, key, model, effort, system, tools, messages }, { on = () => {}, signal, get = (...a) => fetch(...a) } = {}) {
  if (!address) return { error: { kind: 'auth', message: 'There is no address for the API yet.' } };
  if (!model) return { error: { kind: 'auth', message: 'Pick a model first.' } };
  const gemini = /googleapis\.com/.test(address), id = `${address} ${model}`;
  const body = { model, messages: messagesOf(system, messages, gemini), stream: true, ...(tools?.length && { tools: toolsOf(tools) }) };
  const finer = { stream_options: { include_usage: true }, ...(/api\.openai\.com/.test(address) && { reasoning_effort: { max: 'high', xhigh: 'high' }[effort] || effort || 'medium' }) };
  try {
    const ask = (more) => get(`${address}/chat/completions`, { method: 'POST', signal, headers: headers(key), redirect: 'error', body: JSON.stringify({ ...body, ...more }) });
    let r = await ask(fewer.has(id) ? {} : finer);
    if (r.status === 400 && !fewer.has(id)) { const again = await ask({}); if (again.ok) { fewer.add(id); r = again; } else r = again; }
    if (!r.ok) return { error: await problem(r) };
    const content = [], calls = new Map(); let text = null, think = -1, n = 0, stop = '', used = null, left = '', ended = false, called = model;
    const close = (i) => on({ type: 'content_block_stop', index: i });
    const heed = (v) => {
      if (v.error) throw Object.assign(new Error(typeof v.error === 'string' ? v.error : v.error.message || 'The service stopped with an error.'), { ours: true });
      if (v.model) called = v.model;
      if (v.usage) used = v.usage;
      const c = v.choices?.[0]; if (!c) return;
      const d = c.delta || c.message || {}, thought = d.reasoning_content || d.reasoning;
      if (typeof thought === 'string' && thought) { if (think < 0) { think = n++; on({ type: 'content_block_start', index: think, content_block: { type: 'thinking', thinking: '' } }); } on({ type: 'content_block_delta', index: think, delta: { type: 'thinking_delta', thinking: thought } }); }
      const words = typeof d.content === 'string' ? d.content : Array.isArray(d.content) ? textOf(d.content) : '';
      if (words) { if (!text) { text = { type: 'text', text: '', at: n++ }; content.push(text); on({ type: 'content_block_start', index: text.at, content_block: { type: 'text', text: '' } }); } text.text += words; on({ type: 'content_block_delta', index: text.at, delta: { type: 'text_delta', text: words } }); }
      for (const t of d.tool_calls || []) {
        // Some number the pieces of a call, some send each whole with no number.
        const k = t.index ?? (t.id ? `id ${t.id}` : calls.size ? [...calls.keys()].at(-1) : 0);
        let call = calls.get(k);
        if (call && t.id && call.theirs && t.id !== call.theirs && t.function?.name) { calls.set(`${k} ${call.theirs}`, call); call = null; }
        if (!call) { call = { theirs: t.id || '', name: t.function?.name || '', raw: '', id: `toolu_${crypto.randomBytes(12).toString('hex')}`, at: n++ }; calls.set(k, call); text = null; on({ type: 'content_block_start', index: call.at, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } }); }
        const a = t.function?.arguments; if (a) call.raw += typeof a === 'string' ? a : JSON.stringify(a);
        if (t.extra_content) extras.set(call.id, t.extra_content);
      }
      if (c.finish_reason) stop = c.finish_reason;
    };
    const line = (l) => { if (!l.startsWith('data:')) return; const s = l.slice(5).trim(); if (s === '[DONE]') ended = true; else if (s) heed(JSON.parse(s)); };
    if (/json/.test(r.headers.get('content-type') || '')) heed(await r.json());   // one that doesn't stream
    else { const words = new TextDecoder(); for await (const bytes of r.body) { left += words.decode(bytes, { stream: true }); const all = left.split(/\r?\n/); left = all.pop(); all.forEach(line); } if (left) line(left); }
    if (!stop && !ended) return { error: { kind: 'network', message: 'The service stopped before it had finished.' } };
    for (const b of content) { close(b.at); delete b.at; }
    let cut = stop === 'length';
    for (const c of calls.values()) { let input = {}; try { input = c.raw ? JSON.parse(c.raw) : {}; } catch { cut = true; } content.push({ type: 'tool_use', id: c.id, name: c.name, input: input && typeof input === 'object' && !Array.isArray(input) ? input : {} }); close(c.at); }
    while (extras.size > 2000) extras.delete(extras.keys().next().value);
    if (stop === 'content_filter') return { message: { role: 'assistant', model: called, content, stop_reason: 'refusal' } };
    if (!content.length) return { error: { kind: 'api', message: cut ? 'The reply hit its length limit before it said anything.' : 'The model gave no answer.' } };
    return { message: { role: 'assistant', model: called, content, stop_reason: cut ? 'max_tokens' : calls.size ? 'tool_use' : 'end_turn', ...(used && { used: { context: (used.prompt_tokens || 0) + (used.completion_tokens || 0) } }) } };
  } catch (err) {
    if (signal?.aborted) return { error: { kind: 'aborted', message: 'Stopped.' } };
    if (err.ours) return { error: { kind: 'api', message: err.message } };
    return { error: { kind: 'network', message: `${new URL(address).host} couldn't be reached.${PRIVATE.test(new URL(address).hostname) ? ' Is it running?' : ''}` } };
  }
}
// The models a service has: { models } or { error }.
async function models({ address, key }, { get = (...a) => fetch(...a) } = {}) {
  if (!address) return { error: { kind: 'auth', message: 'There is no address.' } };
  try {
    const r = await get(`${address}/models`, { headers: headers(key), redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { error: await problem(r) };
    const v = await r.json(), list = Array.isArray(v) ? v : v.data || v.models || [];
    return { models: [...new Set(list.map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter((m) => m && !NOT_CHAT.test(m)))].sort((a, b) => a.localeCompare(b)).slice(0, 2000) };
  } catch { return { error: { kind: 'network', message: `${new URL(address).host} couldn't be reached.` } }; }
}
module.exports = { SERVICES, addressOf, messagesOf, send, models };
