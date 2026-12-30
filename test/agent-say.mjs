// Send for Context: a message from the user reaches a run at work
// (electron/agent-run.js say()), one sent as it finishes is still answered,
// and the program ends when there is nothing more. Played by a stand-in for
// Claude Code, so no sign-in and nothing sent.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const { programs, runAgent } = createRequire(import.meta.url)('../electron/agent-run.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-say-'));
const fake = path.join(dir, 'fake.cjs');
fs.writeFileSync(fake, `
const help = '--tools dontAsk --permission-prompt-tool' + (process.env.OLD_AGENT ? '' : ' --input-format --replay-user-messages');
if (process.argv.includes('--help')) { console.log(help); process.exit(0); }
const out = (m) => console.log(JSON.stringify({ session_id: 's1', ...m }));
const turn = (m) => {
  const words = m.message.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ');
  out({ type: 'user', isReplay: true, uuid: m.uuid, message: m.message });
  out({ type: 'assistant', message: { id: words, content: [{ type: 'text', text: 'heard ' + words + ' (' + m.message.content.filter((c) => c.type === 'image').length + ')' }] } });
  setTimeout(() => out({ type: 'result', subtype: 'success', result: 'ok', total_cost_usd: 0 }), 150);
};
const say = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const think = () => {
  out({ type: 'system', subtype: 'init', mcp_servers: [] });
  if (process.env.WITH_TOOL) out({ type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } } });
  long = setTimeout(() => out({ type: 'result', subtype: 'success', result: 'thought it through' }), 1500);
};
let b = '', long = null;
process.stdin.on('data', (d) => { b += d; let n; if (process.env.OLD_AGENT) return; while ((n = b.indexOf('\\n')) >= 0) { const m = JSON.parse(b.slice(0, n)); b = b.slice(n + 1); if (m.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } }); clearTimeout(long); say('broke off '); out({ type: 'result', subtype: 'error_during_execution', is_error: true }); } else if (process.argv.includes('long') && !long) think(); else turn(m); } });
process.stdin.on('end', () => { if (process.env.OLD_AGENT) { out({ type: 'assistant', message: { id: 'x', content: [{ type: 'text', text: 'heard ' + b }] } }); out({ type: 'result', subtype: 'success', result: 'ok' }); } setTimeout(() => process.exit(0), 100); });
`);
const program = (name) => {
  const file = path.join(dir, name);
  programs.set(file, { recipe: { command: process.execPath, args: [fake, name] }, version: '9.9.9' });
  return { found: true, path: file, version: '9.9.9' };
};
const KEY = '11111111-1111-4111-8111-111111111111';
const go = (name, onEvent) => runAgent({ agent: 'claude', prompt: 'first', program: program(name), mcpUrl: 'http://127.0.0.1:1/mcp', token: 't', cwd: dir, mode: 'auto' }, onEvent);

try {
  // Said while it works: taken, told as heard, answered before it ends.
  const events = [];
  let took = null, run = null;
  run = go('new', (ev) => {
    events.push(ev);
    if (took === null && ev.type === 'text') took = run.say('more', [{ type: 'image/png', data: 'AAAA' }], KEY);
  });
  assert.equal(run.say('too soon', [], KEY), false, 'not before it has started');
  const r = await run.promise;
  assert.equal(took, true);
  assert.ok(!r.error, r.error?.message);
  assert.deepEqual(r.heard, [KEY]);
  assert.deepEqual(events.filter((e) => e.type === 'heard').map((e) => e.key), [KEY]);
  assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => e.text), ['heard first (0)', 'heard more (1)']);
  assert.equal(run.say('late', [], KEY), false, 'not once it has ended');

  // Nothing said: it ends by itself after its answer.
  const plain = await go('new', () => {}).promise;
  assert.ok(!plain.error && plain.heard.length === 0);

  // Said while it thinks: it breaks off and takes it at once, and breaking off
  // is no failure. With a tool at work it is left to finish.
  const think = async () => {
    const words = [];
    const t = go('long', (ev) => {
      if (ev.type === 'thinking') assert.equal(t.say('now', [], KEY), true);
      if (ev.type === 'text') words.push(ev.text);
    });
    const res = await t.promise;
    assert.ok(!res.error, res.error?.message);
    assert.deepEqual(res.heard, [KEY]);
    return words.join('');
  };
  assert.equal(await think(), 'broke off ');
  process.env.WITH_TOOL = '1';
  assert.equal(await think(), '');
  delete process.env.WITH_TOOL;

  // A program that takes no more messages says so.
  process.env.OLD_AGENT = '1';
  let old = null;
  const o = go('old', (ev) => { if (ev.type === 'text') old = o.say('more', [], KEY); });
  const or = await o.promise;
  assert.ok(!or.error, or.error?.message);
  assert.equal(old, false);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('agent-say: ok');
