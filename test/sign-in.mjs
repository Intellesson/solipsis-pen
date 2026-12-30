// Signing in to Claude Code and Codex from the Agent Backdoor (electron/agent-run.js
// signedIn(), signIn()), played by stand-ins, so nobody's sign-in is touched.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const { programs, signedIn, signIn } = createRequire(import.meta.url)('../electron/agent-run.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-in-'));
const fake = path.join(dir, 'fake.cjs');
fs.writeFileSync(fake, `
const [how, cmd, sub] = process.argv.slice(2);
if (cmd === 'auth') {   // Claude Code's
  if (sub === '--help') console.log(how === 'old' ? 'Usage: claude [options] [command] [prompt]' : 'Commands:\\n  login [options]   Sign in\\n  status [options]  Show');
  else if (how === 'old') { console.error('took it for a prompt'); process.exit(7); }
  else if (sub === 'status') { console.log(how === 'odd' ? 'what?' : JSON.stringify({ loggedIn: how === 'in' })); process.exit(how === 'in' ? 0 : 1); }
  else if (how === 'code') { console.log("If the browser didn't open, visit:\\nhttps://claude.ai/oauth/authorize?a=1"); process.stdout.write('Paste code here if prompted > '); process.stdin.once('data', (d) => process.exit(String(d) === 'abcdefgh#12345678\\n' ? 0 : 3)); }
  else if (how === 'elsewhere') { console.log('visit:\\nhttps://claude.ai.example.com/x\\nhttp://claude.ai/x\\n'); process.exit(0); }
  else if (how === 'fails') { console.error('Opening browser\\nError: refused'); process.exit(1); }
  else if (how !== 'in') setInterval(() => {}, 1000);
} else if (cmd !== 'login') process.exit(9);
else if (sub === 'status') {
  if (how === 'in') console.error('Logged in using ChatGPT');
  else if (how === 'out') { console.error('Not logged in'); process.exit(1); }
  else console.log('what?');
} else if (how === 'in') console.log('Successfully logged in');
else if (how === 'fails') { console.error('Starting\\nError: port in use'); process.exit(1); }
else setInterval(() => {}, 1000);
`);
const program = (how) => {
  const file = path.join(dir, how);
  programs.set(file, { recipe: { command: process.execPath, args: [fake, how] }, version: '9.9.9' });
  return { found: true, path: file, version: '9.9.9' };
};

try {
  assert.equal(await signedIn('codex', program('in')), true);
  assert.equal(await signedIn('codex', program('out')), false);
  assert.equal(await signedIn('codex', program('odd')), null, 'an answer it does not know');
  assert.equal(await signedIn('codex', { found: false }), null);

  assert.deepEqual(await signIn('codex', program('in')).promise, { ok: true });
  assert.deepEqual(await signIn('codex', program('fails')).promise, { ok: false, error: 'Error: port in use' });
  assert.equal((await signIn('codex', { found: false }).promise).ok, false);

  assert.deepEqual([await signedIn('claude', program('in')), await signedIn('claude', program('out')), await signedIn('claude', program('odd'))], [true, false, null]);
  assert.deepEqual(await signIn('claude', program('in')).promise, { ok: true });
  assert.deepEqual(await signIn('claude', program('fails')).promise, { ok: false, error: 'Error: refused' });
  // One without the commands would take them for a prompt: never run with them.
  assert.equal(await signedIn('claude', program('old')), null);
  assert.match((await signIn('claude', program('old')).promise).error, /too old/);

  // The page's address is given out, its maker's only; the code it shows goes to the program.
  const got = [], byLink = signIn('claude', program('code'), (l) => { got.push(l); byLink.say('two\nlines'); byLink.say('abcdefgh#12345678'); });
  assert.deepEqual(await byLink.promise, { ok: true });
  assert.deepEqual(got, [{ url: 'https://claude.ai/oauth/authorize?a=1', code: true }]);
  assert.deepEqual(await signIn('claude', program('elsewhere'), () => assert.fail('not its maker\'s page')).promise, { ok: true });

  // Cancel ends the program, and one nobody finishes gives up.
  const waits = signIn('codex', program('waits'));
  setTimeout(() => waits.stop(), 300);
  assert.deepEqual(await waits.promise, { ok: false, stopped: true });
  assert.match((await signIn('codex', program('waits'), undefined, 300).promise).error, /too long/);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('sign-in: ok');
