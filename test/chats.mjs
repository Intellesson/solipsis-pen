// The Agent Backdoor's past conversations (electron/chats.js): saving,
// listing, loading and deleting, ids checked, sizes capped, only the newest
// kept, and a damaged file left out. node test/chats.mjs
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const { store, ID, KEEP, MAX_BYTES } = require('../electron/chats.js');

let fails = 0;
const ok = (cond, what) => { if (!cond) { fails++; console.error(`FAIL ${what}`); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-test-'));
const chats = store(dir);
const chat = (n) => ({ html: `<div class="claude-user">prompt ${n}</div>`, messages: [], sessions: { claude: `s-${n}` } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // A new chat gets an id made here; the page's own ids are taken as they are.
  const a = await chats.save(null, { title: '  Draw   a\ncircle  ', agents: ['claude', 'nobody'], created: 5, chat: chat(1) });
  ok(a.id && ID.test(a.id), `a new chat gets an id (${a.id})`);
  await sleep(5);
  const own = 'mj1abcde-0123456789ab';
  const b = await chats.save(own, { title: 'Second', agents: ['api'], chat: chat(2) });
  ok(b.id === own, 'a chat saved under the page\'s id keeps it');

  // The list: newest first, titles cleaned, agents checked.
  let list = await chats.list();
  ok(list.length === 2, `two chats listed (got ${list.length})`);
  ok(list[0].id === own, 'the newest first');
  ok(list[1].title === 'Draw a circle', `the title on one line (got "${list[1].title}")`);
  ok(JSON.stringify(list[1].agents) === '["claude"]', 'unknown agents dropped');
  ok(list[1].created === 5 && list[1].updated >= list[1].created, 'created kept, updated set');

  // Loading gives the chat back whole; saving again updates it in place.
  const got = await chats.load(a.id);
  ok(got?.chat?.sessions?.claude === 's-1' && got.chat.html.includes('prompt 1'), 'loaded as saved');
  await sleep(5);
  await chats.save(a.id, { title: 'Draw a circle', agents: ['claude', 'codex'], created: 5, chat: { ...chat(1), spent: 2 } });
  list = await chats.list();
  ok(list.length === 2 && list[0].id === a.id, 'saving again moves it to the top, no copy');
  ok((await chats.load(a.id)).chat.spent === 2, 'and holds the new state');

  // Ids: nothing that could name another file.
  for (const bad of ['../evil', 'x', 'MJ1ABCDE-0123456789AB', 'mj1abcde-0123456789ab/..', 'mj1abcde-0123456789abc', '', 42]) {
    ok((await chats.save(bad, { title: 't', chat: {} })).error, `save refuses the id ${JSON.stringify(bad)}`);
    ok((await chats.load(bad)) === null, `load refuses the id ${JSON.stringify(bad)}`);
    ok((await chats.remove(bad)) === false, `delete refuses the id ${JSON.stringify(bad)}`);
  }
  ok((await chats.save(null, { title: 't', chat: [] })).error, 'a chat must be an object');
  ok((await chats.save(null, { title: 't' })).error, 'a chat must be there');
  ok(fs.readdirSync(dir).length === 2, 'nothing written by refused saves');

  // Size: a chat over the cap isn't written.
  const big = await chats.save(null, { title: 'big', chat: { html: 'x'.repeat(MAX_BYTES + 10) } });
  ok(big.error && !big.id, 'a chat over the cap is refused');
  ok(fs.readdirSync(dir).filter((f) => !f.endsWith('.tmp')).length === 2, 'and leaves nothing behind');
  // A file grown past the cap from outside isn't read.
  const huge = 'mj1huge0-aaaaaaaaaaaa';
  fs.writeFileSync(path.join(dir, `${huge}.jsonl`), `${JSON.stringify({ title: 'huge', updated: 1 })}\n"${'y'.repeat(MAX_BYTES + 9000)}"`);
  ok((await chats.load(huge)) === null, 'a file over the cap isn\'t loaded');
  fs.rmSync(path.join(dir, `${huge}.jsonl`));

  // Damaged files are left out of the list and don't load.
  const broken = { 'mj1bad00-000000000000': '{not json', 'mj1bad01-000000000001': '{"title":"no body","updated":5}', 'mj1bad02-000000000002': '{"title":"no time"}\n{}', 'mj1bad03-000000000003': `${JSON.stringify({ title: 'body not an object', updated: 9 })}\n[1,2]` };
  for (const [id, text] of Object.entries(broken)) fs.writeFileSync(path.join(dir, `${id}.jsonl`), text);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a chat');
  fs.writeFileSync(path.join(dir, '..evil.jsonl'), '{}');
  list = await chats.list();
  ok(list.length === 3 && list.every((c) => !c.id.startsWith('mj1bad0') || c.id === 'mj1bad03-000000000003'), `damaged files left out of the list (got ${list.map((c) => c.id).join(', ')})`);
  for (const id of Object.keys(broken)) ok((await chats.load(id)) === null, `a damaged file doesn't load (${id})`);
  ok(list.find((c) => c.id === 'mj1bad03-000000000003')?.title === 'body not an object', 'a readable head lists even if the body is wrong');
  // A head with hostile values is cleaned.
  const odd = 'mj1odd00-000000000000';
  fs.writeFileSync(path.join(dir, `${odd}.jsonl`), `${JSON.stringify({ title: `<b>${'t'.repeat(500)}`, agents: 'claude', created: -4, updated: 7 })}\n{}`);
  const oddHead = (await chats.list()).find((c) => c.id === odd);
  ok(oddHead && oddHead.title.length === 200 && Array.isArray(oddHead.agents) && !oddHead.agents.length && oddHead.created === 7, 'a hostile head is cleaned');

  // Deleting.
  ok(await chats.remove(own), 'delete says it went');
  ok((await chats.load(own)) === null, 'and it is gone');
  ok(!(await chats.remove(own)), 'deleting twice says no');

  // Only the newest KEEP stay.
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  const first = await chats.save(null, { title: 'oldest', chat: {} });
  for (let i = 0; i < KEEP + 4; i++) await chats.save(null, { title: `chat ${i}`, chat: {} });
  list = await chats.list();
  ok(list.length === KEEP, `only ${KEEP} kept (got ${list.length})`);
  ok(!list.some((c) => c.id === first.id), 'the oldest went first');
  ok(list[0].title === `chat ${KEEP + 3}`, 'the newest stays');
  ok(fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).length === KEEP, 'their files went too');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// A folder that isn't there lists nothing.
ok((await store(path.join(dir, 'nowhere')).list()).length === 0, 'no folder, no chats');

if (fails) { console.error(`${fails} failed`); process.exit(1); }
console.log('chats: all passed');
