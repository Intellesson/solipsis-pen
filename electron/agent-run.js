// Starts the user's own agent program (Claude Code or Codex) for one prompt
// typed in the Agent Backdoor panel, connected to our MCP server
// (mcp-http.js), and turns what it prints into a few simple events for the
// panel. No electron here, so it can be tested in plain Node.
//
// We only ever start the official program, signed in however the user
// signed it in. It never reads, copies or keeps the program's sign-in files
// or tokens (both companies' terms forbid other programs using them).
//
// What the agent may do is decided by the flags below, not by the agent: it
// can use every tool of our server (the panel asks the user itself before
// anything changes), read files in its working folder (the workspace) and
// the app's own source, and change files in the workspace, each change
// approved by our server first (backdoor.js checks the path, the panel
// decides by its mode). Nothing else: no shell, no web. In Plan mode it only
// reads.

const { spawn, execFile } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const brand = require('./brand');
const { GUIDE: FILES_GUIDE } = require('./agent-files');

const WIN = process.platform === 'win32';
// Our MCP server's name, as the agent program knows it, and its tools' prefix.
const SERVER = brand.mcp;
const OUR_TOOLS = `mcp__${SERVER}__`;
const TOKEN_VAR = 'AGENT_BACKDOOR_TOKEN';
const STDERR_KEEP = 8000;

// ---------- finding the programs ----------

// "2.1.353 (Claude Code)", "codex-cli 0.179.0-alpha.5.1" -> [2, 1, 353] …
const versionOf = (text) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? m[0] : '';
};
const compare = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

// Every file of that name on PATH, in PATH order.
function onPath(name) {
  const names = WIN ? [`${name}.exe`, `${name}.cmd`] : [name];
  const found = [];
  for (const dir of String(process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const f = path.join(dir.replace(/^"|"$/g, ''), n);
      if (exists(f) && !found.includes(f)) found.push(f);
    }
  }
  return found;
}

// How to start a program without a shell. A .cmd can only run through
// cmd.exe, which re-reads the whole command line with its own rules, so an
// npm shim is opened up instead: it only ever runs node on one script.
function recipeOf(file) {
  if (!WIN || !/\.cmd$/i.test(file)) return { command: file, args: [] };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const m = /"%(?:~)?dp0%\\?([^"%]+\.js)"/i.exec(text);
  if (m) {
    const dir = path.dirname(file), script = path.join(dir, m[1]);
    if (!exists(script)) return null;
    const node = exists(path.join(dir, 'node.exe')) ? path.join(dir, 'node.exe') : onPath('node').find((f) => /\.exe$/i.test(f));
    if (node) return { command: node, args: [script] };
    // Electron is a Node too, when asked.
    if (process.versions.electron) return { command: process.execPath, args: [script], electronNode: true };
    return null;
  }
  // Some other .cmd: cmd.exe it is, with arguments checked (cmdLine below).
  return { command: file, args: [], viaCmd: true };
}

// The version of an npm shim's package, read from its package.json, so the
// program needn't be started just to ask.
function shimVersion(recipe) {
  const script = recipe?.args?.[0];
  if (!script) return '';
  for (let d = path.dirname(script), i = 0; i < 4; i++, d = path.dirname(d)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      if (pkg.version) return versionOf(pkg.version);
    } catch { /* go up */ }
  }
  return '';
}

function ask(recipe, args, timeout = 15000) {
  return new Promise((resolve) => {
    const env = childEnv();
    if (recipe.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
    const [command, list] = recipe.viaCmd ? cmdLine(recipe.command, args) : [recipe.command, [...recipe.args, ...args]];
    if (!command) return resolve('');
    execFile(command, list, { timeout, windowsHide: true, env, windowsVerbatimArguments: !!recipe.viaCmd, maxBuffer: 4 << 20 },
      (_err, stdout, stderr) => resolve(`${stdout || ''}${stderr || ''}`));
  });
}

// Editors keep their own copy of the program inside their extension folder.
const EDITORS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf'].map((d) => path.join(os.homedir(), d, 'extensions'));

function extensionCopies(prefix, inside) {
  const out = [];
  for (const root of EDITORS) {
    for (const name of dirs(root)) {
      if (!name.startsWith(prefix)) continue;
      const v = versionOf(name.slice(prefix.length));
      for (const f of inside(path.join(root, name))) if (exists(f)) out.push({ file: f, folderVersion: v });
    }
  }
  return out.sort((a, b) => compare(b.folderVersion, a.folderVersion));
}

const programs = new Map();   // path -> { recipe, version }, for runAgent

async function findClaude() {
  const exe = WIN ? 'claude.exe' : 'claude';
  const list = [];
  for (const f of [...onPath('claude'), path.join(os.homedir(), '.local', 'bin', exe)]) {
    const recipe = recipeOf(f);
    if (recipe && !list.some((c) => c.file === f)) list.push({ file: f, recipe, version: shimVersion(recipe) });
  }
  // The folder's name carries the version, so no need to start a 300 MB program.
  for (const c of extensionCopies('anthropic.claude-code-', (d) => [path.join(d, 'resources', 'native-binary', exe)]).slice(0, 1)) {
    list.push({ file: c.file, recipe: recipeOf(c.file), version: c.folderVersion });
  }
  for (const c of list) if (!c.version) c.version = versionOf(await ask(c.recipe, ['--version']));
  return best(list.filter((c) => c.version));
}

async function findCodex() {
  const exe = WIN ? 'codex.exe' : 'codex';
  const list = [];
  for (const f of onPath('codex')) {
    const recipe = recipeOf(f);
    if (recipe) list.push({ file: f, recipe });
  }
  // The ChatGPT extension's folder is versioned as the extension, not as
  // codex, so the newest copy is asked for its own version.
  const copy = extensionCopies('openai.chatgpt-', (d) => dirs(path.join(d, 'bin')).map((p) => path.join(d, 'bin', p, exe)))[0];
  if (copy) list.push({ file: copy.file, recipe: recipeOf(copy.file) });
  for (const c of list) c.version = shimVersion(c.recipe) || versionOf(await ask(c.recipe, ['--version']));
  return best(list.filter((c) => c.version));
}

// The newest; on a tie the first found (PATH before editor copies).
function best(list) {
  let pick = null;
  for (const c of list) if (!pick || compare(c.version, pick.version) > 0) pick = c;
  if (!pick) return { found: false, path: '', version: '' };
  programs.set(pick.file, { recipe: pick.recipe, version: pick.version });
  return { found: true, path: pick.file, version: pick.version };
}

// { claude: { found, path, version }, codex: { found, path, version } }
async function findAgents() {
  const [claude, codex] = await Promise.all([findClaude(), findCodex()]);
  return { claude, codex };
}

// What the program's --help lists, asked once per copy, so flags a newer
// version added are only passed to versions that know them.
const helps = new Map();
async function helpOf(file, recipe) {
  let stamp = '';
  try { stamp = String(fs.statSync(recipe.args[0] || file).mtimeMs); } catch { /* gone */ }
  const key = `${file}|${stamp}`;
  if (!helps.has(key)) helps.set(key, ask(recipe, ['--help']));
  return helps.get(key);
}

// ---------- starting one ----------

// A fresh environment for the child. We may ourselves have been started from
// a Claude Code terminal, and a child that saw its variables would think it
// was a session nested inside that one.
function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'ELECTRON_RUN_AS_NODE' || k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) delete env[k];
  }
  return Object.assign(env, extra);
}

// cmd.exe reads its command line once more, expanding %VAR% and treating
// quotes as switches, so only plain arguments may go through it. Every
// argument here is our own (flags, temp paths, checked names); the prompt
// always goes on stdin.
function cmdLine(file, args) {
  const all = [file, ...args];
  if (all.some((a) => /["%\r\n]/.test(a))) return [null, []];
  return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${all.map((a) => `"${a}"`).join(' ')}"`]];
}

const AUTH = /not logged in|log ?in again|please run \/login|\/login|invalid api key|authentication|unauthori[sz]ed|\b401\b|sign(ed)? in|oauth token/i;
// A session to resume that the program no longer has (Claude Code, Codex).
const LOST = /no conversation found|no (saved )?(session|thread|rollout)[^\n]{0,40}found|(session|thread|conversation)[^\n]{0,60}not (be )?found/i;

// o.alone: only reads what it is given (a package's check, backdoor.js
// review()): no tools, no server, no files.
async function claudeArgs(o, program, file, dir) {
  const help = await helpOf(file, program.recipe);
  if (!/--tools\b/.test(help) || !/dontAsk/.test(help)) {
    throw Object.assign(new Error(`Claude Code ${program.version} is too old to run with ${brand.name}'s limits. Update it (claude update) and try again.`), { kind: 'other' });
  }
  if (o.alone) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk'];
    for (const f of ['--disable-slash-commands', '--no-chrome']) if (help.includes(f)) args.push(f);
    if (/append-system-prompt(-file|\[-file\])/.test(help)) {
      const f = path.join(dir, 'system.md');
      await fsp.writeFile(f, o.system);
      args.push('--append-system-prompt-file', f);
    } else o.prompt = `${o.system}\n\n---\n\n${o.prompt}`;
    if (o.model) args.push('--model', o.model);
    if (o.effort && /--effort/.test(help)) args.push('--effort', o.effort);
    return args;
  }
  // The token stays out of every file and command line: Claude Code fills
  // ${AGENT_BACKDOOR_TOKEN} in from the environment it was started with.
  const config = path.join(dir, 'mcp.json');
  await fsp.writeFile(config, JSON.stringify({
    mcpServers: { [SERVER]: { type: 'http', url: o.mcpUrl, headers: { Authorization: `Bearer \${${TOKEN_VAR}}` } } },
  }));
  // Editing files needs our server to approve each edit. Without the flag
  // for that (an old Claude Code) or in Plan mode, it only reads.
  const edits = o.mode !== 'plan' && !!o.approveTool && /--permission-prompt-tool/.test(help);
  if (o.mode !== 'plan' && !edits) o.notes?.push(`This Claude Code can't change ${brand.name}'s files from here (it is too old to ask first). Update it (claude update) for that.`);
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--mcp-config', config, '--strict-mcp-config',
    // Built-in tools: reading, and editing files when allowed. MCP tools
    // aren't affected by --tools, and --strict-mcp-config leaves our server
    // as the only one.
    '--tools', edits ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep',
    // The panel asks the user itself, so our tools never prompt here.
    '--allowedTools', `mcp__${SERVER}`,
  ];
  // Reading the app as shipped, beside the workspace.
  if (/--add-dir/.test(help)) for (const d of o.readDirs || []) if (!program.recipe.viaCmd || !/["%]/.test(d)) args.push('--add-dir', d);
  if (edits) {
    // Whatever would ask (every edit, reads outside the folders) goes to our
    // server, which allows only edits inside the workspace.
    args.push('--permission-mode', 'default', '--permission-prompt-tool', o.approveTool);
  } else {
    // Anything that would ask is refused (reads outside the folders too).
    args.push('--permission-mode', 'dontAsk');
    if (/--permission-prompts/.test(help)) args.push('--permission-prompts', 'none');
  }
  if (/--include-partial-messages/.test(help)) args.push('--include-partial-messages');
  if (/--no-chrome/.test(help)) args.push('--no-chrome');
  if (o.system) {
    if (/append-system-prompt(-file|\[-file\])/.test(help)) {
      const f = path.join(dir, 'system.md');
      await fsp.writeFile(f, o.system);
      args.push('--append-system-prompt-file', f);
    } else if (!program.recipe.viaCmd) args.push('--append-system-prompt', o.system);
  }
  if (o.model) args.push('--model', o.model);
  if (o.effort && /--effort/.test(help)) args.push('--effort', o.effort);
  if (o.session) args.push('--resume', o.session);
  // Messages as JSON on stdin, which stays open, so the user can say more
  // while it works (say()); it says back each one it takes in.
  if (/--input-format/.test(help) && /--replay-user-messages/.test(help)) {
    args.push('--input-format', 'stream-json', '--replay-user-messages');
    o.asMessage = true;
    o.live = true;
  } else if (o.images?.length) {
    // Pictures go in the message itself when Claude Code takes JSON;
    // otherwise as files beside the run, for it to read.
    if (/--input-format/.test(help)) {
      args.push('--input-format', 'stream-json');
      o.asMessage = true;
    } else {
      o.picturesAsFiles = true;
      if (/--add-dir/.test(help)) args.push('--add-dir', path.join(dir, 'pictures'));
    }
  }
  return args;
}

async function codexArgs(o, program, file) {
  if (!o.alone) o.system = `${o.system || ''}\n\n${FILES_GUIDE}`.trim();
  const help = await helpOf(file, program.recipe);
  const toml = (s) => JSON.stringify(String(s));   // a JSON string is a TOML basic string
  const args = [
    'exec', '--json', '--skip-git-repo-check', '--color', 'never',
    // Never a shell that writes: on Windows that needs a sandbox which adds
    // accounts and firewall rules to the computer. It works on files through
    // our server (agent-files.js), which asks as the mode says.
    '--sandbox', 'read-only', '-c', 'features.shell_tool=false',
    '-c', 'approval_policy="never"',
    '-c', 'web_search="disabled"',
    '-c', 'features.browser_use=false', '-c', 'features.in_app_browser=false', '-c', 'features.computer_use=false',
    '-c', 'features.apps=false', '-c', 'features.plugins=false',
    // The token is read from the environment, by name.
    ...(o.alone ? [] : [
    '-c', `mcp_servers.${SERVER}.url=${toml(o.mcpUrl)}`,
    '-c', `mcp_servers.${SERVER}.bearer_token_env_var=${toml(TOKEN_VAR)}`,
    '-c', `mcp_servers.${SERVER}.default_tools_approval_mode="approve"`,
    '-c', `mcp_servers.${SERVER}.required=true`,
    '-c', `mcp_servers.${SERVER}.startup_timeout_sec=30`,
    // A call can wait for the user's approval for a long time.
    '-c', `mcp_servers.${SERVER}.tool_timeout_sec=86400`,
    ]),
  ];
  // Other MCP servers and settings from the user's config.toml would widen
  // what it can do; sign-in still comes from CODEX_HOME.
  if (/--ignore-user-config/.test(help)) args.push('--ignore-user-config');
  if (o.model) args.push('--model', o.model);
  if (o.effort) args.push('-c', `model_reasoning_effort=${toml(o.effort === 'max' ? 'xhigh' : o.effort)}`);
  if (o.system && o.system.length < 20000 && !program.recipe.viaCmd) args.push('-c', `developer_instructions=${toml(o.system)}`);
  args.push('--cd', o.cwd);
  // Pictures pasted with the prompt, as files beside the run.
  if (o.images?.length) {
    o.picturesAsFiles = true;
    if (/--image\b/.test(help)) for (const f of o.pictureFiles) args.push('--image', f);
    else o.notes?.push(`This Codex can't be shown pictures (it is too old); they went as files it can't look at. Update it for that.`);
  }
  // '-' reads the prompt from stdin.
  if (o.session) args.push('resume', o.session, '-');
  else args.push('-');
  return args;
}

// A message as Claude Code takes it on stdin, one line of JSON.
const messageLine = (text, images = [], uuid = undefined) => `${JSON.stringify({
  type: 'user',
  ...(uuid && { uuid }),
  message: { role: 'user', content: [{ type: 'text', text }, ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }))] },
})}\n`;

// Ends the child and everything it started.
function kill(child) {
  if (!child || child.exitCode !== null) return;
  if (WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => { if (err && child.exitCode === null) child.kill(); });
  else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  }
}

// options: { agent: 'claude' | 'codex', prompt, images?, session, model, effort,
// system, mcpUrl, token, cwd, mode, readDirs, approveTool, program? }
// (images: pictures pasted with the prompt, [{ type, data (base64) }])
// (program: what findAgents found for this agent, to skip looking again;
// readDirs: folders it may read besides cwd; approveTool: our server's tool
// that approves each edit). onEvent gets { type: 'text' |
// 'thinking' | 'tool' | 'tool-result' | 'note', … }. Returns { promise, stop, say };
// say(text, images, key) gives a run at work one more message from the user:
// false if it can't take one (not started yet, ending, Codex, an old Claude
// Code); { type: 'heard', key } follows once the agent has it.
// The promise resolves { session, cost, heard: [keys], error? } and never rejects; error.kind
// 'resume' means the session asked for is gone (session is then null).
function runAgent(options, onEvent = () => {}) {
  let child = null, stopped = false, open = false;   // open: it takes more messages
  let atWork = () => false, broken = false;   // broken: told to break off and take what was said
  const said = new Set(), heard = [];
  // Nothing more reaches the panel once it asked to stop, even lines already in the pipe.
  const emit = (ev) => {
    if (stopped) return;
    try { onEvent(ev); } catch (err) { console.error('Agent event handler:', err); }
  };

  const promise = (async () => {
    const o = { ...options };
    const name = o.agent === 'codex' ? 'Codex' : 'Claude Code';
    let session = o.session || null, cost = null;
    const found = o.program?.found ? o.program : (await findAgents())[o.agent === 'codex' ? 'codex' : 'claude'];
    const program = found?.found && programs.get(found.path);
    if (!program) return { session, cost, error: { kind: 'missing', message: `${name} isn't installed on this computer, or ${brand.name} couldn't find it.` } };
    if (stopped) return { session, cost, error: { kind: 'stopped', message: 'Stopped.' } };
    // Starting in a folder that isn't there fails as if the program were missing.
    try {
      if (!fs.statSync(o.cwd).isDirectory()) throw new Error();
    } catch {
      return { session, cost, error: { kind: 'other', message: `The folder to start ${name} in isn't there: ${o.cwd}` } };
    }

    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `${brand.id}-agent-`));
    try {
      let args;
      o.notes = [];
      // Pictures pasted with the prompt, written beside the run.
      o.pictureFiles = [];
      if (o.images?.length) {
        await fsp.mkdir(path.join(dir, 'pictures'));
        const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
        for (const [i, im] of o.images.entries()) {
          const f = path.join(dir, 'pictures', `picture-${i + 1}.${EXT[im.type] || 'png'}`);
          await fsp.writeFile(f, Buffer.from(im.data, 'base64'));
          o.pictureFiles.push(f);
        }
      }
      try {
        args = o.agent === 'codex' ? await codexArgs(o, program, found.path) : await claudeArgs(o, program, found.path, dir);
      } catch (err) {
        return { session, cost, error: { kind: err.kind || 'other', message: String(err.message || err) } };
      }
      for (const text of o.notes) emit({ type: 'note', text });
      // Without the file form, Codex gets long instructions with the prompt.
      let prompt = String(o.prompt || '');
      if (o.agent === 'codex' && o.system && !args.some((a) => a.startsWith('developer_instructions='))) {
        prompt = `${o.system}\n\n---\n\n${prompt}`;
      }
      if (o.picturesAsFiles && o.pictureFiles.length) {
        prompt += `\n\n(I pasted ${o.pictureFiles.length > 1 ? `${o.pictureFiles.length} pictures` : 'a picture'} with this: ${o.pictureFiles.join(', ')}${o.agent === 'codex' ? '' : '. Read them to see them.'})`;
      }
      // Claude Code taking JSON on stdin: the prompt and the pictures as one message.
      if (o.asMessage) {
        prompt = messageLine(prompt, o.images);
      }

      const env = childEnv({ [TOKEN_VAR]: String(o.token || '') });
      // Claude Code's own limit on an MCP call; ours can wait on the user.
      if (!env.MCP_TOOL_TIMEOUT) env.MCP_TOOL_TIMEOUT = String(24 * 3600 * 1000);
      // It also gives up a call that says nothing for five minutes: 0 is never.
      if (!env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT) env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT = '0';
      if (program.recipe.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
      const [command, list] = program.recipe.viaCmd ? cmdLine(program.recipe.command, args) : [program.recipe.command, [...program.recipe.args, ...args]];
      if (!command) return { session, cost, error: { kind: 'other', message: `${brand.name} can't start ${found.path} safely.` } };

      const parse = o.agent === 'codex' ? codexParser(emit) : claudeParser(emit, {
        heard(key) {
          if (!said.delete(key)) return;
          heard.push(key);
          emit({ type: 'heard', key });
        },
        // Finished, and nothing said meanwhile still to be answered: it may end.
        finished(failed) {
          const cut = broken;
          broken = false;
          // cut: broken off by say(), whose message it takes up now.
          if (!o.live || (said.size && (!failed || cut))) return;
          open = false;
          child?.stdin.end();
        },
      });
      if (parse.composing) atWork = parse.composing;
      let stderr = '';
      const outcome = await new Promise((resolve) => {
        try {
          child = spawn(command, list, {
            cwd: o.cwd, env, windowsHide: true, detached: !WIN,
            stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: !!program.recipe.viaCmd,
          });
        } catch (err) {
          return resolve({ spawnError: err });
        }
        if (stopped) kill(child);
        let buffer = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          buffer += chunk;
          let nl;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) parse.line(line);
          }
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_KEEP); });
        child.on('error', (err) => resolve({ spawnError: err }));
        child.on('close', (code) => {
          open = false;
          if (buffer.trim()) parse.line(buffer.trim());
          resolve({ code });
        });
        child.stdin.on('error', () => { /* it may exit before reading */ });
        if (o.live) { child.stdin.write(prompt); open = true; } else child.stdin.end(prompt);
      });

      const r = parse.result();
      session = r.session || session;
      cost = r.cost ?? null;
      if (stopped) return { session, cost, error: { kind: 'stopped', message: 'Stopped.' } };
      if (outcome.spawnError) {
        const missing = outcome.spawnError.code === 'ENOENT';
        return { session, cost, error: { kind: missing ? 'missing' : 'other', message: missing ? `${name} couldn't be started: ${found.path} is gone.` : String(outcome.spawnError.message) } };
      }
      let error = r.error || null;
      if (!error && outcome.code !== 0) error = { message: stderr.trim().split('\n').slice(-6).join('\n') || `${name} stopped with code ${outcome.code}.` };
      if (!error && !r.finished) error = { message: `${name} ended without finishing.` };
      if (error) {
        const said = `${error.message}\n${stderr}`;
        // The program has forgotten the session the panel asked to carry on
        // (Claude Code: "No conversation found with session ID: …"). The
        // session it started instead holds nothing, so it isn't passed back.
        if (o.session && LOST.test(said)) return { session: null, cost, error: { kind: 'resume', message: error.message } };
        error = { kind: r.auth || AUTH.test(said) ? 'auth' : 'other', message: error.message };
        if (error.kind === 'auth') {
          error.message = o.agent === 'codex'
            ? `Codex isn't signed in. Run "codex login" in a terminal, then try again.\n\n${error.message}`
            : `Claude Code isn't signed in. Run "claude" in a terminal and sign in (/login), then try again.\n\n${error.message}`;
        }
      }
      return error ? { session, cost, error } : { session, cost };
    } finally {
      child = null;
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  })();

  return {
    promise: promise.then((r) => ({ ...r, heard })),
    say(text, images, key) {
      if (!open || stopped || !child?.stdin.writable) return false;
      said.add(key);
      // It would take the message only once it had finished its thought or what
      // it is writing, which can be a minute: it breaks off instead. A tool at
      // work is let finish, since that comes right before its next step.
      if (!broken && atWork()) {
        broken = true;
        child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: key, request: { subtype: 'interrupt' } })}\n`);
        // Broken off, it could take the message for a new job and drop the old one.
        text = `The user sent this from the panel while you work, which is why you were broken off. Take it into account and carry on with what you were doing, unless it says otherwise:\n\n${text}`;
      }
      child.stdin.write(messageLine(text, images, key));
      return true;
    },
    stop() {
      stopped = true;
      open = false;
      kill(child);
    },
  };
}

// ---------- reading what they print ----------

// A Messages API usage object, as the panel wants it: the tokens in the
// context, and the cache lifetime this response used (minutes), if it says.
function usageOf(u) {
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const context = n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens);
  const made = u.cache_creation || {};
  const ttl = n(made.ephemeral_1h_input_tokens) > 0 ? 60 : n(made.ephemeral_5m_input_tokens) > 0 ? 5 : 0;
  return { context, ttl, cached: n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) > 0 };
}

// Claude Code's stream-json: one JSON object per line.
function claudeParser(emit, { heard = () => {}, finished = () => {} } = {}) {
  const st = { session: null, cost: null, error: null, finished: false, auth: false, streamed: false };
  const shown = new Set();   // tool_use ids passed on to the panel
  // Started, and the tools it asked for that haven't answered: with none, it
  // is the model that is at work.
  let begun = false;
  const running = new Set();
  // What it is doing now, for the panel's status line ({ type: 'activity',
  // what: 'thinking' | 'writing' | 'tool' | 'waiting', name, on, size }):
  // thinking and a tool's input being written show nowhere else until done.
  const blocks = new Map();  // content block index -> { type, name, input }
  let lastSent = 0;
  const toolName = (n) => String(n || '').replace(/^mcp__.*?__/, '');
  const fileOf = (json) => {
    const m = /"(?:file_path|path)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(json);
    if (!m) return '';
    try { return JSON.parse(`"${m[1]}"`).split(/[\\/]/).pop(); } catch { return ''; }
  };
  const parse = (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.session_id) st.session = m.session_id;
    // Subagents' messages: there are none with these tools, and if there
    // were, they would only clutter the panel.
    if (m.parent_tool_use_id) return;
    if (m.type === 'system') {
      if (m.subtype === 'init') {
        begun = true;
        const ours = (m.mcp_servers || []).find((s) => s?.name === SERVER);
        if (!ours) emit({ type: 'note', text: `Claude Code started without ${brand.name}'s server, so it can't see the document.` });
        else if (ours.status !== 'connected' && ours.status !== 'pending') emit({ type: 'note', text: `Claude Code couldn't connect to ${brand.name}'s server (${ours.status}).` });
        for (const e of m.mcp_server_errors || []) emit({ type: 'note', text: `Claude Code skipped the server "${e?.name}": ${e?.message || e?.type}` });
      } else if (m.subtype === 'api_retry') {
        if (/authentication|oauth|billing|account_on_hold/.test(m.error || '')) st.auth = st.auth || /authentication|oauth/.test(m.error);
        if (m.attempt === 1 || m.attempt % 5 === 0) emit({ type: 'note', text: `Claude Code is retrying (${String(m.error || 'error').replace(/_/g, ' ')}, attempt ${m.attempt}).` });
      } else if (m.subtype === 'permission_denied') {
        // The reason is written for the model; its first sentence is enough here.
        const tool = m.tool_name || m.tool || m.name || 'a tool';
        const why = String(m.reason || m.message || '').split(/(?<=\.)\s/)[0].slice(0, 160);
        emit({ type: 'note', text: `Not allowed: ${tool}${why ? `. ${why}` : '.'}` });
      }
      return;
    }
    if (m.type === 'stream_event') {
      const ev = m.event || {};
      if (ev.type === 'content_block_start') {
        const b = ev.content_block || {};
        blocks.set(ev.index, { type: b.type, name: toolName(b.name), input: '' });
        if (b.type === 'thinking' || b.type === 'redacted_thinking') emit({ type: 'activity', what: 'thinking' });
        else if (b.type === 'text') emit({ type: 'activity', what: 'writing' });
        else if (b.type === 'tool_use') emit({ type: 'activity', what: 'tool', name: toolName(b.name) });
      } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta') {
        const blk = blocks.get(ev.index);
        if (blk) {
          blk.input += ev.delta.partial_json || '';
          const now = Date.now();
          if (now - lastSent > 250) {
            lastSent = now;
            emit({ type: 'activity', what: 'tool', name: blk.name, on: fileOf(blk.input), size: blk.input.length });
          }
        }
      } else if (ev.type === 'message_start') blocks.clear();
      if (ev.type === 'content_block_delta') {
        if (ev.delta?.type === 'text_delta' && ev.delta.text) { st.streamed = true; emit({ type: 'text', text: ev.delta.text }); }
        else if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) { st.streamed = true; emit({ type: 'thinking', text: ev.delta.thinking }); }
      }
      return;
    }
    if (m.type === 'assistant') {
      // How full the context is and how long the prompt cache lasts, once per
      // message (parallel tool calls repeat the same message id).
      const u = m.message?.usage;
      if (u && m.message.id && m.message.id !== st.usageId) {
        st.usageId = m.message.id;
        emit({ type: 'usage', ...usageOf(u) });
      }
      for (const b of m.message?.content || []) {
        if (b.type === 'tool_use') running.add(b.id);
        if (b.type === 'tool_use' && !String(b.name).startsWith(OUR_TOOLS) && !shown.has(b.id)) {
          shown.add(b.id);
          emit({ type: 'tool', id: b.id, name: b.name, input: b.input ?? {} });
        } else if (!st.streamed && b.type === 'text' && b.text) emit({ type: 'text', text: b.text });
        else if (!st.streamed && b.type === 'thinking' && b.thinking) emit({ type: 'thinking', text: b.thinking });
      }
      return;
    }
    if (m.type === 'user' && m.isReplay) { heard(m.uuid); return; }
    if (m.type === 'user') {
      const content = m.message?.content;
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type === 'tool_result') running.delete(b.tool_use_id);
        if (b?.type === 'tool_result' && shown.has(b.tool_use_id)) emit({ type: 'tool-result', id: b.tool_use_id, isError: !!b.is_error });
      }
      // Its tools have answered: the model is asked again.
      emit({ type: 'activity', what: 'waiting' });
      return;
    }
    if (m.type === 'result') {
      st.finished = true;
      running.clear();
      // The context window of the model that did the work (the one that read the most).
      const models = Object.values(m.modelUsage || {}).filter((x) => x && typeof x === 'object');
      const main = models.sort((a, b) => (b.inputTokens + b.cacheReadInputTokens || 0) - (a.inputTokens + a.cacheReadInputTokens || 0))[0];
      if (Number(main?.contextWindow) > 0) emit({ type: 'usage', window: Number(main.contextWindow) });
      if (typeof m.total_cost_usd === 'number') st.cost = m.total_cost_usd;
      if (m.is_error || (m.subtype && m.subtype !== 'success')) {
        const why = (typeof m.result === 'string' && m.result) || (Array.isArray(m.errors) && m.errors.join('\n')) || String(m.subtype || 'error').replace(/_/g, ' ');
        st.error = { message: why };
      } else st.error = null;
      finished(!!st.error);
    }
  };
  return { line: parse, result: () => st, composing: () => begun && !running.size };
}

// codex exec --json: thread.started, turn.*, item.* and error lines. Codex
// sends each message whole when it is done, not in pieces.
function codexParser(emit) {
  const st = { session: null, cost: null, error: null, finished: false, auth: false };
  const shown = new Set();
  let lastWasText = false;
  const toolOf = (item) => {
    switch (item.type) {
      case 'command_execution': return { name: 'Shell', input: { command: item.command } };
      case 'file_change': return { name: 'Edit', input: { changes: item.changes } };
      case 'web_search': return { name: 'WebSearch', input: { query: item.query } };
      case 'mcp_tool_call': return item.server === SERVER ? null : { name: `mcp__${item.server}__${item.tool}`, input: item.arguments ?? {} };
      default: return null;
    }
  };
  const showTool = (item) => {
    const t = toolOf(item);
    if (!t || shown.has(item.id)) return !!t;
    shown.add(item.id);
    lastWasText = false;
    emit({ type: 'tool', id: item.id, name: t.name, input: t.input });
    return true;
  };
  const parse = (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'thread.started':
        st.session = m.thread_id || st.session;
        break;
      case 'item.started':
        if (m.item) showTool(m.item);
        break;
      case 'item.completed': {
        const item = m.item || {};
        if (item.type === 'agent_message' && item.text) {
          emit({ type: 'text', text: lastWasText ? `\n\n${item.text}` : item.text });
          lastWasText = true;
        } else if (item.type === 'reasoning' && item.text) emit({ type: 'thinking', text: item.text });
        else if (item.type === 'error') emit({ type: 'note', text: String(item.message || 'Codex reported an error.') });
        else if (showTool(item)) {
          const failed = item.status === 'failed' || item.status === 'declined' || !!item.error || (item.exit_code != null && item.exit_code !== 0);
          emit({ type: 'tool-result', id: item.id, isError: failed });
        }
        break;
      }
      case 'turn.completed':
        st.finished = true;
        st.error = null;
        break;
      case 'turn.failed':
        st.finished = true;
        st.error = { message: String(m.error?.message || 'Codex failed.') };
        break;
      case 'error': {
        const text = String(m.message || m.error?.message || 'Codex reported an error.');
        if (AUTH.test(text)) st.auth = true;
        // Reconnect notices come through here too; the last one stands if the turn never finishes.
        st.error = { message: text };
        emit({ type: 'note', text });
        break;
      }
      default:
    }
  };
  return { line: parse, result: () => st };
}

// ---------- signing in ----------

// Each program's own commands. Claude Code's came after its first versions: an
// older one would take them for a prompt, so it is asked what it has first.
const SIGN = {
  claude: { name: 'Claude Code', code: true, in: ['auth', 'login'], status: ['auth', 'status', '--json'], has: ['auth', '--help'], says: (t) => { try { const is = JSON.parse(t).loggedIn; return typeof is === 'boolean' ? is : null; } catch { return null; } } },
  codex: { name: 'Codex', in: ['login'], status: ['login', 'status'], says: (t) => (/^\s*not logged in/im.test(t) ? false : /^\s*logged in/im.test(t) ? true : null) },
};
async function canSign(id, recipe) { return !SIGN[id].has || /^\s+login\b/m.test(await ask(recipe, SIGN[id].has)); }

// Whether it is signed in, asked of the program itself: true, false, or null when
// it isn't there or doesn't say. id: 'claude' or 'codex'; found: what findAgents found.
async function signedIn(id, found) {
  const program = found?.found && programs.get(found.path);
  if (!program || !Object.hasOwn(SIGN, id) || !await canSign(id, program.recipe)) return null;
  return SIGN[id].says(await ask(program.recipe, SIGN[id].status));
}

// Runs the program's own login, which opens its maker's page in the browser and
// waits for it. The program keeps the sign-in. It also prints the page's address, for when
// no browser opens: link({ url, code }) is given it, code saying that the page then shows
// a code, which say(code) passes to the program; neither is kept. Returns { promise, stop,
// say }; the promise resolves { ok: true }, { ok: false, stopped: true } or { ok: false, error }.
const MAKERS = /^(?:claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com|auth\.openai\.com)$/;
function pageIn(said) {
  for (const m of said.matchAll(/https:\/\/\S+(?=\s)/g)) { try { const u = new URL(m[0]); if (MAKERS.test(u.hostname) && !u.username && !u.port) return u.href; } catch { /* no address */ } }
  return '';
}
const SIGN_IN_FOR = 10 * 60 * 1000;
function signIn(id, found, link = () => {}, wait = SIGN_IN_FOR) {
  let child = null, stopped = false, late = false, told = false;
  const { name, in: args, code: asks = false } = SIGN[id], program = found?.found && programs.get(found.path);
  const promise = (program ? canSign(id, program.recipe) : Promise.resolve(false)).then((can) => new Promise((resolve) => {
    if (!program) return resolve({ ok: false, error: `${name} wasn't found on this computer.` });
    if (stopped) return resolve({ ok: false, stopped: true });
    if (!can) return resolve({ ok: false, error: `${name} ${program.version} is too old to sign in from here. Update it and try again.` });
    const env = childEnv();
    if (program.recipe.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
    const [command, list] = program.recipe.viaCmd ? cmdLine(program.recipe.command, args) : [program.recipe.command, [...program.recipe.args, ...args]];
    if (!command) return resolve({ ok: false, error: `${brand.name} can't start ${found.path} safely.` });
    let said = '';
    const timer = setTimeout(() => { late = true; kill(child); }, wait);
    const end = (r) => { clearTimeout(timer); child = null; resolve(r); };
    try {
      child = spawn(command, list, { env, windowsHide: true, detached: !WIN, stdio: [asks ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsVerbatimArguments: !!program.recipe.viaCmd });
      child.stdin?.on('error', () => {});
    } catch (err) {
      return end({ ok: false, error: String(err.message || err) });
    }
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => {
      said = (said + d).slice(-STDERR_KEEP);
      const url = told ? '' : pageIn(said);
      if (url) { told = true; link({ url, code: asks }); }
    });
    child.on('error', (err) => end({ ok: false, error: String(err.message || err) }));
    child.on('close', (code) => {
      if (code === 0) end({ ok: true });
      else if (stopped) end({ ok: false, stopped: true });
      else if (late) end({ ok: false, error: 'The sign-in took too long.' });
      else end({ ok: false, error: said.replace(/Paste code[^>\n]*> ?/g, '').trim().split('\n').pop().trim().slice(0, 300) || `${name} stopped with code ${code}.` });
    });
  }));
  return { promise, stop() { stopped = true; kill(child); }, say(code) { if (asks && /^[\w\-#.~]{1,2000}$/.test(code)) child?.stdin?.write(`${code}\n`); } };
}

module.exports = { programs, findAgents, runAgent, signedIn, signIn, childEnv, compare, versionOf, usageOf };
