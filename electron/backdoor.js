// The Agent Backdoor's side of the main process. Two ways in for agents
// outside the app, both through the tools the page already has
// (app/js/claude-tools.js):
//  - a local MCP server (mcp-http.js) that any MCP client can use with the
//    token shown in the panel, and
//  - a prompt typed in the panel, which starts the user's own Claude Code or
//    Codex in the background (agent-run.js), connected to that server.
// The page runs every tool and asks the user before anything changes; this
// module carries requests across and keeps the settings. A few tools are
// answered here instead, because they must work when the page doesn't:
// reload_app and app_errors (main.js does the work), and, for a run from
// the panel, the approval of each file it wants to change (APPROVE).
//
// A run works in the workspace (workspace.js): it may read the shipped app
// and change files only there. Nothing is committed while it works; when it
// ends, everything it changed becomes one version named after the prompt.
//
// Settings live in backdoor.json in the user data folder: { on, token }. Each
// window is a program of its own, so the file is read afresh for every
// use, as prefs.js does, and each program runs its own server on its own port.

const { app, ipcMain, shell } = require('electron');
const vm = require('vm');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { createMcpServer, PORTS } = require('./mcp-http');
const files = require('./agent-files');
const { findAgents, runAgent, signedIn, signIn } = require('./agent-run');
const claude = require('./claude');
const others = require('./other-agents');
const brand = require('./brand');

const store = () => path.join(app.getPath('userData'), 'backdoor.json');

// The page waits for the user on a tool call, so that has no time limit; the
// greeting and the tool list are answered at once by a page that is there.
const QUICK = 20 * 1000;
const SCRIPT_TIME = 120 * 1000;
const AGENTS_FOR = 60 * 1000;
// A call still unanswered after this long is waiting for the user's OK.
const NOTICE = 1500;
// What ends a page before it can answer.
const GONE = ['destroyed', 'render-process-gone', 'did-navigate'];

const CLAUDE_MODELS = new Set(['fable', 'opus', 'sonnet', 'haiku']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const MAX_PROMPT = 200000, MAX_SYSTEM = 100000, MAX_SCRIPT = 2 * 1024 * 1024;
const MAX_IMAGES = 8, MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MODES = new Set(['manual', 'accept', 'plan', 'auto']);
// Claude Code asks this tool (--permission-prompt-tool) before it edits a
// file; only a run's own token sees it.
const APPROVE = 'approve_change';
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// Runs under way, across every window's register(): while one is, the
// workspace isn't committed or reloaded on its own (main.js asks).
let activeRuns = 0, callsUnderWay = () => 0;
const holding = () => activeRuns > 0;
// Whether an agent is at work, here or from outside.
const busy = () => holding() || callsUnderWay() > 0;

// The tools answered here.
const LOCAL_TOOLS = [
  {
    name: 'reload_app',
    description: 'Reloads the app\'s page so changes to its files (the workspace: extensions and replaced app files) take effect, keeping the user\'s document, undo and view. Says whether the app started, which extensions failed and what errors there were. Call it after changing the app\'s files.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'app_errors',
    description: 'Whether the app\'s page is running, the extensions that failed to start, and the errors in its console since it last loaded. Works even when the page did not start.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];
const APPROVE_TOOL = {
  name: APPROVE,
  description: 'Asks whether a change to a file may go ahead. Used by the agent program itself, not called directly.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError && { isError: true }) });
const shortSource = (src) => String(src || '').replace(/^app:\/\/[^/]+/, '');

// What reload_app and app_errors say about the page.
function reportText(r, reloaded) {
  const lines = [];
  if (r.started) lines.push(reloaded ? 'Reloaded: the app started, with the user\'s document, undo and view kept.' : 'The app is running.');
  else lines.push(`The app did not start: ${r.reason}`, 'Fix the files, then call reload_app again. Until it starts, only reload_app and app_errors work.');
  if (r.failed?.length) {
    lines.push('', 'Extensions that failed to start (left out until fixed):');
    for (const f of r.failed) lines.push(`- ${f.id}: ${f.error}`);
  }
  if (r.mods?.length) {
    lines.push('', 'The user\'s mods that the app has changed under (see the workspace\'s CLAUDE.md and .updates/; mark each with the extensions tool\'s updated action once done):');
    for (const m of r.mods) lines.push(`- ${m.name}: ${m.lines.join('; ')}`);
  }
  const errors = r.errors || [];
  if (errors.length) {
    lines.push('', `Errors in the console since it ${reloaded ? 'reloaded' : 'last loaded'}${errors.length > 15 ? ' (the last 15)' : ''}:`);
    for (const e of errors.slice(-15)) lines.push(`- ${e.text}${e.source ? ` (${shortSource(e.source)}${e.line ? `:${e.line}` : ''})` : ''}`);
  } else lines.push('', 'No errors in the console.');
  return lines.join('\n');
}

// Files an agent may not change even in the workspace (app/commandments.md):
// what tells the user which extensions are core and what an agent changed, and
// the rules themselves. The user still can, by hand.
const OFF_LIMITS = [
  [/^app\/js\/(extensions-library|tools-library|library|library-parts|library-state)\.js$/i, 'it is what tells the user what is core, modded or custom'],
  [/^app\/js\/review\.js$/i, 'it is what shows the user what agents changed'],
  [/^(app\/commandments\.md|claude\.md|agents\.md)$/i, 'agents don\'t change their own rules'],
  [/^settings\//i, 'the app looks after it (use the extensions tool to turn extensions on and off)'],
];
const offLimits = (rel) => OFF_LIMITS.find(([is]) => is.test(rel))?.[1] || null;

// The file an edit is for, if it is inside the workspace (and not its .git).
function insideWorkspace(file, dir) {
  if (typeof file !== 'string' || !file || !dir) return null;
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const root = real(dir);
  if (!root) return null;
  let target = path.resolve(dir, file);
  // A file that doesn't exist yet: its nearest folder that does decides.
  let probe = target, rest = '';
  while (!fs.existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) return null;
    rest = path.join(path.basename(probe), rest);
    probe = up;
  }
  const at = real(probe);
  if (!at) return null;
  target = rest ? path.join(at, rest) : at;
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(root), norm(target));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (/^\.git([\\/]|$)/i.test(rel)) return null;
  return rel.split(path.sep).join('/');
}

// Only known settings, each well formed. A damaged token is dropped (and a
// new one made when the backdoor is next turned on).
function clean(s) {
  const v = s && typeof s === 'object' ? s : {};
  return {
    on: v.on === true,
    token: typeof v.token === 'string' && /^[0-9a-f]{64}$/.test(v.token) ? v.token : '',
  };
}

function read() {
  try {
    return clean(JSON.parse(fs.readFileSync(store(), 'utf8')));
  } catch {
    return clean({});
  }
}

function write(settings) {
  const s = clean(settings);
  const file = store(), tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, file);
  return s;
}

const newToken = () => crypto.randomBytes(32).toString('hex');

// hooks (from main.js): ready(), reloadForAgent(), pageReport(),
// afterRun(reload), workspaceDir(), appSource, hold(), release(message,
// author), lastEventAt(), loadedAt(), alsoRead() ([{ name, dir }]: other apps'
// code a run may read, never change).
function register(getWin, hooks = {}) {
  let server = null, starting = null, serverError = '';
  let agents = null, agentsAt = 0;
  const pending = new Map();   // request id -> { resolve, timer }
  callsUnderWay = () => pending.size;
  const alsoRead = () => { try { return hooks.alsoRead?.() || []; } catch { return []; } };
  const running = new Map();   // run id -> runAgent's { stop }
  const early = new Map();     // run id -> { stopped }, for a stop before its program has started
  const runTokens = new Map(); // a run's own token -> its run id
  const runModes = new Map();  // run id -> the mode it started in
  const codexRuns = new Set(); // runs of Codex, which work on files through agent-files.js
  const ended = new Map();     // run id -> its result, kept a while for a page that reloaded
  let nextId = 1;

  const liveWin = () => {
    const win = getWin();
    return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null;
  };

  // ---------- the MCP server ----------

  // Paused (Pause Processes, app/js/pause.js): calls wait here, not in the
  // page, so they outlive its reload when the user turns an extension off.
  let paused = false;
  const waiting = new Set();   // { go, drop }
  ipcMain.on('backdoor:pause', (e, on, still, short) => {
    if (e.sender !== liveWin()?.webContents) return;
    paused = !!on;
    hooks.onPause?.(paused ? (still ? 'paused' : 'pausing') : 'off', !!short);
    if (!paused) for (const w of [...waiting]) w.go();
  });
  function whenFree(signal) {
    if (!paused) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = {
        go: () => { over(); resolve(); },
        drop: (why) => { over(); reject(new Error(why)); },
      };
      const gone = () => w.drop('The agent stopped waiting.');
      const over = () => { waiting.delete(w); signal?.removeEventListener('abort', gone); };
      if (signal?.aborted) return reject(new Error('The agent stopped waiting.'));
      signal?.addEventListener('abort', gone, { once: true });
      waiting.add(w);
    });
  }
  async function handle(request, ctx) {
    if (request.kind !== 'call') return answerOne(request, ctx);
    for (;;) {
      await whenFree(ctx.signal);
      const r = await answerOne(request, ctx);
      // The page was paused before it began this one.
      if (r?.again !== true) return r;
      if (!paused) await new Promise((next) => setTimeout(next, 300));
    }
  }

  // One request from an agent, carried to the page and back. The page
  // answers with ('backdoor:reply', id, result).
  function answerOne(request, ctx) {
    const { run } = ctx;
    const pageUp = !hooks.ready || hooks.ready();
    if (request.kind === 'list') {
      const local = codexRuns.has(run) ? [...LOCAL_TOOLS, ...files.TOOLS] : run ? [...LOCAL_TOOLS, APPROVE_TOOL] : LOCAL_TOOLS;
      if (!pageUp) return Promise.resolve({ tools: local });
      return toPage(request, ctx).then((r) => ({ ...r, tools: [...(Array.isArray(r?.tools) ? r.tools : []), ...local] }));
    }
    if (request.kind === 'hello') {
      const where = hooks.workspaceDir?.() ? `\n\nChanging the app itself: its workspace is ${hooks.workspaceDir()}. Read CLAUDE.md (or AGENTS.md) there first.` : '';
      const others = run ? alsoRead() : [];
      const more = others.length ? `\n\nOther apps' code, to read and never change, when the user asks about them or for something about them (extensions/*/extension.json in each says what its features do): ${others.map((o) => `${o.name}, ${o.dir}`).join('; ')}.` : '';
      if (!pageUp) return Promise.resolve({ instructions: `${brand.name}'s page isn't running right now. Use app_errors to see why and reload_app once the files are fixed.${where}${more}` });
      return toPage(request, ctx).then((r) => ({ ...r, instructions: `${r?.instructions || ''}${where}${more}` }));
    }
    if (request.kind === 'call') {
      if (request.name === 'reload_app' && hooks.reloadForAgent) {
        return hooks.reloadForAgent().then((r) => {
          // The panel following the run (the page that came back) says so.
          const win = liveWin();
          if (run && win) {
            const trouble = !r.started ? ' It didn\'t start; the agent is fixing it.' : r.failed?.length || r.errors?.length ? ' There were errors; the agent can see them.' : '';
            win.webContents.send('backdoor:run-event', run, { type: 'note', text: `Reloaded the app to try the change.${trouble}` });
          }
          return textResult(reportText(r, true), !r.started);
        });
      }
      if (request.name === 'app_errors' && hooks.pageReport) {
        const r = hooks.pageReport();
        return Promise.resolve(textResult(reportText(r, false)));
      }
      if (files.NAMES.has(request.name) && codexRuns.has(run)) return fileTool(request, ctx);
      if (request.name === APPROVE) return run ? approve(request.input, ctx) : Promise.resolve(textResult('Only for the agent program itself.', true));
      if (!pageUp) return Promise.resolve(textResult(`${brand.name}'s page didn't start, so this tool can't run. Call app_errors to see why, fix the files, then reload_app.`, true));
    }
    return toPage(request, ctx);
  }

  // One of Codex's file tools (agent-files.js), shown in the panel as Claude
  // Code's own are and allowed the same way.
  async function fileTool({ name, input }, ctx) {
    const id = `file${nextId++}`;
    const show = (ev) => liveWin()?.webContents.send('backdoor:run-event', ctx.run, { id, ...ev });
    const label = { list_files: 'Glob', search_files: 'Grep', read_file: 'Read', write_file: 'Write' }[name] || 'Edit';
    const dir = hooks.workspaceDir?.();
    let again = null;
    show({ type: 'tool', name: label, input: { ...(input?.path && { file_path: String(input.path) }), ...(input?.text && { pattern: String(input.text) }) } });
    try {
      const said = await files.run(name, input, {
        dirs: [dir, hooks.appSource, ...alsoRead().map((o) => o.dir)].filter((d) => d && fs.existsSync(d)),
        allow: async (kind, args) => {
          const r = await approve({ tool_name: kind, input: args, tool_use_id: id }, ctx);
          if (r?.again === true) { again = r; return 'Paused.'; }
          const v = JSON.parse(r.content[0].text);
          return v.behavior === 'allow' ? null : v.message;
        },
      });
      show({ type: 'tool-result', isError: false });
      return textResult(said);
    } catch (err) {
      show({ type: 'tool-result', isError: true });
      return again || textResult(String(err?.message || err), true);
    }
  }

  // Whether the agent program may make an edit. Only files in the workspace,
  // checked here; whether to ask the user is the page's choice (its mode),
  // or, when the page isn't running, the mode the run started in.
  async function approve(input, ctx) {
    const v = input && typeof input === 'object' ? input : {};
    const tool = String(v.tool_name || ''), args = v.input && typeof v.input === 'object' ? v.input : {};
    const allow = () => textResult(JSON.stringify({ behavior: 'allow', updatedInput: args }));
    const deny = (message) => textResult(JSON.stringify({ behavior: 'deny', message }));
    if (!EDIT_TOOLS.has(tool)) return deny(`${tool || 'That'} isn't available here. You can read files, change files in the workspace (${hooks.workspaceDir?.()}), and use ${brand.name}'s tools.`);
    const rel = insideWorkspace(args.file_path || args.notebook_path, hooks.workspaceDir?.());
    if (!rel) return deny(`Only files in the workspace (${hooks.workspaceDir?.()}) may be changed. To change a shipped file, copy it to the same path under app/ in the workspace and change the copy.`);
    const why = offLimits(rel);
    if (why) return deny(`${rel} can't be changed by an agent: ${why}. See the Commandments in the workspace's guide.`);
    if (hooks.ready && !hooks.ready()) {
      const mode = runModes.get(ctx.run);
      return mode === 'auto' || mode === 'accept' ? allow() : deny(`${brand.name}'s page isn't running, so the user can't be asked.`);
    }
    try {
      const r = await toPage({ kind: 'call', name: APPROVE, input: { tool, file: rel, input: args, toolUseId: typeof v.tool_use_id === 'string' ? v.tool_use_id : '' } }, ctx);
      if (r?.again === true) return r;
      const said = String(r?.content?.[0]?.text || '');
      return !r?.isError && said === 'allow' ? allow() : deny(said || 'The user declined this change.');
    } catch (err) {
      return deny(String(err?.message || err));
    }
  }

  function toPage(request, { agent, run, signal }) {
    const win = liveWin();
    if (!win) {
      if (request.kind === 'call') return Promise.resolve({ content: [{ type: 'text', text: `${brand.name} has no window open.` }], isError: true });
      return Promise.reject(new Error(`${brand.name} has no window open.`));
    }
    const id = `r${nextId++}`;
    const wc = win.webContents;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(entry.timer);
        clearTimeout(entry.notice);
        if (entry.flashed && !win.isDestroyed()) win.flashFrame(false);
        pending.delete(id);
        signal?.removeEventListener('abort', onAbort);
        for (const ev of GONE) wc.off(ev, onGone);
      };
      const entry = {
        resolve: (result) => { done(); resolve(result); },
        reject: (err) => { done(); reject(err); },
        cancel: (err) => {
          done();
          if (!wc.isDestroyed()) wc.send('backdoor:cancel', id);
          reject(err);
        },
        webContents: wc,
        timer: null,
        notice: null,
        flashed: false,
      };
      // The agent gave up (or we are closing the server): the page stops
      // waiting for the user, and whatever it says later is dropped.
      const onAbort = () => entry.cancel(new Error('The agent stopped waiting.'));
      // A page that reloads, crashes or closes will never answer.
      const onGone = () => entry.reject(new Error(paused
        ? `The user paused ${brand.name} and it reloaded partway through this call. See how far it got before carrying on.`
        : `${brand.name}'s window closed or reloaded before answering.`));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      for (const ev of GONE) wc.on(ev, onGone);
      if (request.kind !== 'call') entry.timer = setTimeout(() => entry.reject(new Error(`${brand.name} did not answer.`)), QUICK);
      // The agent is often driven from another window (an editor, a
      // terminal): the taskbar button says we are asking something.
      else entry.notice = setTimeout(() => {
        if (win.isDestroyed() || win.isFocused()) return;
        entry.flashed = true;
        win.flashFrame(true);
      }, NOTICE);
      pending.set(id, entry);
      const message = { kind: request.kind, agent: String(agent || 'Agent') };
      // Set when the call belongs to a run started from this window's panel.
      if (run) message.run = run;
      if (request.kind === 'call') {
        message.name = request.name;
        message.input = request.input;
      }
      wc.send('backdoor:call', id, message);
    });
  }

  // Requests still waiting when the backdoor is turned off are answered, not
  // left hanging, and the page stops asking the user about them.
  function dropPending(why) {
    for (const w of [...waiting]) w.drop(why);
    for (const entry of [...pending.values()]) entry.cancel(new Error(why));
  }

  async function startServer() {
    if (server) return server;
    if (starting) return starting;
    starting = (async () => {
      const s = createMcpServer({ getToken: () => read().token, getRuns: () => [...runTokens], handle, name: brand.mcp, version: app.getVersion() });
      try {
        await s.listen();
        serverError = '';
        server = s;
        return s;
      } catch (err) {
        serverError = String(err.message || err);
        await s.close().catch(() => {});
        return null;
      } finally {
        starting = null;
      }
    })();
    return starting;
  }

  async function stopServer() {
    if (starting) await starting;
    const s = server;
    server = null;
    if (s) await s.close();
    dropPending('The backdoor was turned off.');
  }

  // Another window may have switched the backdoor since: follow the file.
  async function follow() {
    const s = read();
    if (s.on && !server) await startServer();
    else if (!s.on && server) await stopServer();
    return s;
  }

  async function knownAgents() {
    if (!agents || Date.now() - agentsAt > AGENTS_FOR) {
      agents = await findAgents().catch(() => ({ claude: { found: false, path: '', version: '' }, codex: { found: false, path: '', version: '' } }));
      agentsAt = Date.now();
    }
    return agents;
  }

  async function status() {
    const s = await follow();
    const port = s.on && server ? server.port : null;
    const st = {
      on: s.on,
      port,
      url: port ? `http://127.0.0.1:${port}/mcp` : null,
      token: s.token,
      agents: await knownAgents(),
    };
    if (s.on && !port && serverError) st.error = serverError;
    return st;
  }

  ipcMain.on('backdoor:reply', (e, id, result) => {
    const entry = pending.get(String(id));
    // Only the window the request went to may answer it.
    if (!entry || e.sender !== entry.webContents) return;
    entry.resolve(result && typeof result === 'object' ? result : {});
  });

  ipcMain.handle('backdoor:status', () => status());

  ipcMain.handle('backdoor:set-on', async (_e, on) => {
    const s = read();
    write({ on: !!on, token: s.token || (on ? newToken() : '') });
    return status();
  });

  // The server asks for the token on every request, so the old one stops
  // working at once and nothing needs restarting.
  ipcMain.handle('backdoor:new-token', async () => {
    write({ ...read(), token: newToken() });
    return status();
  });

  // ---------- other agent programs (other-agents.js) ----------

  // What one of them runs to reach us: mcp-stdio.js with our own program as a plain Node.
  const entry = () => ({ name: brand.mcp, command: process.execPath, args: [path.join(__dirname, 'mcp-stdio.js'), app.getPath('userData'), String(PORTS[0]), brand.name], env: { ELECTRON_RUN_AS_NODE: '1' } });
  const GET = { claude: 'https://claude.com/claude-code', codex: 'https://developers.openai.com/codex' };
  ipcMain.handle('backdoor:others', async (_e, fresh, few) => {
    if (fresh) agentsAt = 0;
    const s = await follow();
    // few: the programs alone, for MCP, without asking anyone whether they are signed in.
    if (few) return { on: s.on, programs: others.list(entry()), lines: others.lines(entry()) };
    const found = await knownAgents();
    const [local, one, two] = await Promise.all([others.localModels(), found.claude.found ? signedIn('claude', found.claude) : null, found.codex.found ? signedIn('codex', found.codex) : null]);
    return { on: s.on, agents: found, signedIn: { claude: one, codex: two }, programs: others.list(entry()), local, lines: others.lines(entry()) };
  });
  ipcMain.handle('backdoor:connect-other', async (e, id, on) => {
    if (e.sender !== liveWin()?.webContents) return { ok: false, error: 'Not this window.' };
    const s = read();
    if (on && !s.on) { write({ on: true, token: s.token || newToken() }); await follow(); }
    return others.connect(id, entry(), { on, backups: path.join(app.getPath('userData'), 'agent-settings-backups') });
  });
  ipcMain.handle('backdoor:get-agent', (_e, id) => (Object.hasOwn(GET, id) ? shell.openExternal(GET[id]) : null));
  // Never the token, only where it is kept.
  ipcMain.handle('backdoor:outside-help', async (_e, problem) => {
    const st = await status(), is = (a) => (a.found ? `${a.version || 'found'} at ${a.path}` : 'not found');
    return [
      `Please help me with the Agent Backdoor in ${brand.name} ${app.getVersion()}, a desktop app (Electron, plain JavaScript) on this computer. It is the panel that lets an agent work in the app.`,
      problem && `What is wrong: ${problem.slice(0, 4000)}`,
      '',
      `The app's code: ${hooks.appSource || app.getAppPath()}`,
      hooks.workspaceDir?.() && `My own changes to the app go here, never in its code: ${hooks.workspaceDir()} (read CLAUDE.md there first)`,
      `Its settings: ${app.getPath('userData')} (backdoor.json holds a private token: never show it or send it anywhere)`,
      `Local server: ${st.on ? st.url || `on, but not running: ${st.error || 'no reason given'}` : 'off'}`,
      `Claude Code: ${is(st.agents.claude)}`,
      `Codex: ${is(st.agents.codex)}`,
      `To connect you yourself as an MCP server:\n${others.lines(entry())}`,
      '',
      'Find out why it doesn\'t work and put it right. Ask me before you change any other program\'s settings, and never ask me for a password or a key in the chat.',
    ].filter((l) => l !== undefined && l !== null && l !== false).join('\n');
  });

  // Signing in to Claude Code or Codex from the panel. One at a time; a page that asks
  // again (after a reload) waits for the one under way.
  let signing = null;
  ipcMain.handle('backdoor:signed-in', async (_e, id) => { id = id === 'claude' ? id : 'codex'; return signedIn(id, (await knownAgents())[id]); });
  ipcMain.handle('backdoor:sign-in', async (e, id) => {
    if (e.sender !== liveWin()?.webContents) return { ok: false, error: 'Not this window.' };
    id = id === 'claude' ? id : 'codex';
    const found = (await knownAgents())[id];
    if (signing?.id !== id) {
      signing?.stop();
      const mine = signing = { id, link: null, ...signIn(id, found, (l) => { mine.link = l; liveWin()?.webContents.send('backdoor:sign-in-link', id, l); }) };
      mine.promise.finally(() => { if (signing === mine) signing = null; });
    }
    else if (signing.link) e.sender.send('backdoor:sign-in-link', id, signing.link);
    return signing.promise;
  });
  ipcMain.handle('backdoor:sign-in-stop', () => { signing?.stop(); });
  ipcMain.handle('backdoor:sign-in-code', (e, code) => { if (e.sender === liveWin()?.webContents) signing?.say(String(code).trim()); });

  // ---------- running an agent from the panel ----------

  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

  // Everything from the page is checked: it ends up as the arguments of a
  // program. The prompt and system text only ever go through stdin and a file.
  function paramsOf(p) {
    const v = p && typeof p === 'object' ? p : {};
    const agent = v.agent === 'codex' ? 'codex' : v.agent === 'claude' ? 'claude' : null;
    if (!agent) return { error: 'Unknown agent.' };
    const prompt = text(v.prompt, MAX_PROMPT);
    if (!prompt.trim()) return { error: 'The prompt is empty.' };
    const session = typeof v.session === 'string' && /^[\w.-]{1,100}$/.test(v.session) ? v.session : undefined;
    let model;
    if (typeof v.model === 'string' && v.model) {
      if (agent === 'claude' ? CLAUDE_MODELS.has(v.model) : /^[\w.-]{1,60}$/.test(v.model)) model = v.model;
      else return { error: `Unknown model: ${v.model.slice(0, 60)}` };
    }
    const effort = EFFORTS.has(v.effort) ? v.effort : undefined;
    const mode = MODES.has(v.mode) ? v.mode : 'manual';
    const images = imagesOf(v.images);
    if (images.error) return images;
    return { agent, prompt, session, model, effort, mode, system: text(v.system, MAX_SYSTEM), images };
  }

  // Pictures pasted into the prompt box: [{ type, data (base64) }], checked.
  function imagesOf(list) {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > MAX_IMAGES) return { error: `At most ${MAX_IMAGES} pictures go with a prompt.` };
    const out = [];
    for (const im of list) {
      const type = im?.type, data = im?.data;
      if (!IMAGE_TYPES.has(type) || typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: 'One of the pictures can\'t be read.' };
      if (data.length * 0.75 > MAX_IMAGE_BYTES) return { error: 'One of the pictures is too big (5 MB at most).' };
      out.push({ type, data });
    }
    return out;
  }

  // Resolves { session, cost, error? }; events go out meanwhile as
  // ('backdoor:run-event', id, event).
  ipcMain.handle('backdoor:run', async (_e, id, params) => {
    id = String(id).slice(0, 100);
    const p = paramsOf(params);
    if (p.error) return { session: null, cost: null, error: { kind: 'other', message: p.error } };
    if (running.has(id) || early.has(id)) return { session: null, cost: null, error: { kind: 'other', message: 'That run is already going.' } };
    const mine = { stopped: false };
    early.set(id, mine);
    try {
      return await startRun(id, p, mine);
    } finally {
      early.delete(id);
    }
  });

  async function startRun(id, p, mine) {
    const s = await follow();
    if (!s.on || !server?.port) {
      return { session: p.session ?? null, cost: null, error: { kind: 'off', message: `The Agent Backdoor is off. Turn it on so the agent can reach ${brand.name}.` } };
    }
    const found = (await knownAgents())[p.agent];
    // The agent starts in the workspace, where it may change files, and may
    // read the app as shipped beside it.
    const cwd = hooks.workspaceDir?.() || app.getPath('userData');
    const readDirs = [];
    try { if (hooks.appSource && fs.statSync(hooks.appSource).isDirectory()) readDirs.push(hooks.appSource); } catch { /* not there */ }
    readDirs.push(...alsoRead().map((o) => o.dir));
    // The run's own token, good only while it lasts: the page then knows which
    // calls are this run's, and the user's token never leaves this process.
    const runToken = newToken();
    runTokens.set(runToken, id);
    runModes.set(id, p.mode);
    if (p.agent === 'codex') codexRuns.add(id);
    activeRuns++;
    hooks.hold?.();
    let result = { session: null, cost: null, error: { kind: 'other', message: 'The run did not finish.' } };
    try {
      const run = runAgent({
        ...p, program: found, mcpUrl: `http://127.0.0.1:${server.port}/mcp`, token: runToken, cwd, readDirs,
        approveTool: `mcp__${brand.mcp}__${APPROVE}`,
      }, (ev) => {
        const win = liveWin();
        if (win) win.webContents.send('backdoor:run-event', id, ev);
      });
      running.set(id, run);
      // Stopped while it was getting ready.
      if (mine.stopped) run.stop();
      result = await run.promise;
      // A program that has gone (an editor updated its copy) is looked for afresh.
      if (result.error?.kind === 'missing') agents = null;
    } finally {
      running.delete(id);
      runTokens.delete(runToken);
      runModes.delete(id);
      codexRuns.delete(id);
      activeRuns = Math.max(0, activeRuns - 1);
      // Whatever the run changed becomes one version, named after the prompt.
      let made = null;
      try {
        const first = p.prompt.trim().split('\n')[0];
        made = await hooks.release?.(first.length > 200 ? `${first.slice(0, 199)}…` : first, { name: p.agent === 'codex' ? 'Codex' : 'Claude Code' });
      } catch (err) {
        console.error('Could not keep the run\'s changes as a version:', err);
      }
      // The run changed files the page hasn't loaded: it reloads to show
      // them. A run that changed nothing (it made no version) never reloads,
      // which would mean packing up and restoring the whole document.
      const reload = !!made && !!hooks.lastEventAt && hooks.lastEventAt() > hooks.loadedAt();
      result = { ...result, changed: !!made, reload };
      ended.set(id, result);
      if (ended.size > 20) ended.delete(ended.keys().next().value);
      const win = liveWin();
      if (win) win.webContents.send('backdoor:run-ended', id, result);
      hooks.afterRun?.(reload);
    }
    return result;
  }

  // Has an agent read something and answer, with no tools, no files and
  // nothing of the app's: what it reads may be hostile (sharing.js). The agent
  // picked in the panel, or another the user has when that one isn't there.
  // Returns { promise, stop }; the promise resolves { text, name } or { error }.
  reviewWith = ({ agent, model, effort, system, prompt }) => {
    const id = `review-${crypto.randomUUID()}`;
    let run = null, stopped = false;
    const stop = () => { stopped = true; run?.stop(); };
    const promise = (async () => {
      running.set(id, { stop });
      let dir = null;
      try {
        const found = await knownAgents();
        const there = {
          claude: async () => found.claude.found,
          codex: async () => found.codex.found && (await signedIn('codex', found.codex)) !== false,
          api: async () => (await claude.status()).ready,
        };
        const order = [...new Set([agent, 'claude', 'codex', 'api'])].filter((a) => Object.hasOwn(there, a));
        let pick = null;
        for (const a of order) if (await there[a]()) { pick = a; break; }
        if (stopped) return { error: { kind: 'stopped', message: 'Stopped.' } };
        if (!pick) return { error: { kind: 'missing', message: 'No agent is set up in Agent Backdoor to check it.' } };
        const own = pick === agent, name = { claude: 'Claude Code', codex: 'Codex', api: (await claude.service()).name }[pick];
        const level = EFFORTS.has(effort) && effort !== 'low' ? effort : 'medium';
        if (pick === 'api') {
          run = claude.askOnce({ system, prompt, model: own ? model : undefined, effort: level });
          return { ...await run.promise, name };
        }
        // An empty folder to start in, and nothing else to look at.
        dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `${brand.id}-check-`));
        const known = own && typeof model === 'string' && (pick === 'claude' ? CLAUDE_MODELS.has(model) : /^[\w.-]{1,60}$/.test(model));
        let text = '';
        run = runAgent({ agent: pick, alone: true, system, prompt, model: known ? model : undefined, effort: level, program: found[pick], cwd: dir, mode: 'plan' }, (ev) => { if (ev.type === 'text') text += ev.text; });
        if (stopped) run.stop();
        const r = await run.promise;
        return r.error ? { error: r.error, name } : { text, name };
      } catch (err) {
        return { error: { kind: 'other', message: String(err?.message || err) } };
      } finally {
        running.delete(id);
        if (dir) fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    })();
    return { promise, stop };
  };

  // Send for Context: one more message from the user for a run at work. True
  // if its program took it (its 'heard' event follows), false if it can't.
  ipcMain.handle('backdoor:say', (e, id, m) => {
    if (e.sender !== liveWin()?.webContents) return false;
    const words = text(m?.text, MAX_PROMPT), key = String(m?.key || ''), images = imagesOf(m?.images);
    if (!words.trim() || images.error || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) return false;
    return running.get(String(id))?.say(words, images, key) || false;
  });

  function stopRun(id) {
    const e = early.get(id);
    if (e) e.stopped = true;
    running.get(id)?.stop();
  }
  ipcMain.handle('backdoor:stop', (_e, id) => stopRun(String(id)));
  // Stop Backdoor Processes: every run, and every agent elsewhere waiting for
  // an answer is told.
  stopEvery = () => {
    for (const id of new Set([...early.keys(), ...running.keys()])) stopRun(id);
    dropPending('The user stopped this. Do nothing more until they ask.');
  };
  ipcMain.handle('backdoor:stop-all', () => stopEvery());

  // For a page that reloaded during a run and took it over.
  ipcMain.handle('backdoor:run-state', (_e, id) => {
    id = String(id);
    if (running.has(id)) return { running: true };
    return ended.has(id) ? { running: false, result: ended.get(id) } : null;
  });

  // Runs the page's own code in the page, past its CSP (the backdoor's
  // run_script tool). It gives the page nothing it doesn't already have:
  // only the page can ask, and only for itself.
  ipcMain.handle('backdoor:script', async (e, source) => {
    const win = liveWin();
    if (!win || e.sender !== win.webContents) return { ok: false, error: { message: 'Not this window.', stack: '' } };
    if (typeof source !== 'string' || source.length > MAX_SCRIPT) return { ok: false, error: { message: 'No script, or too long.', stack: '' } };
    // Chromium only says "Script failed to execute" for code that doesn't
    // parse; compiling it here first gives the agent the real error.
    try {
      new vm.Script(source, { filename: 'run_script' });
    } catch (err) {
      return { ok: false, error: { message: String(err?.message || err), stack: String(err?.stack || '').split('\n').slice(0, 6).join('\n') } };
    }
    let timer;
    try {
      const value = await Promise.race([
        win.webContents.executeJavaScript(source, true),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`The script took longer than ${SCRIPT_TIME / 1000} s.`)), SCRIPT_TIME); }),
      ]);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: { message: String(err?.message || err), stack: String(err?.stack || '') } };
    } finally {
      clearTimeout(timer);
    }
  });

  // The window as the user sees it, for the look_window tool: the panels,
  // the tools and anything open over them. area: a part of it, in the page's
  // pixels, which comes at the screen's full sharpness.
  ipcMain.handle('backdoor:look-window', async (e, area) => {
    const win = liveWin();
    if (!win || e.sender !== win.webContents) return { ok: false, message: 'Not this window.' };
    if (win.isMinimized()) return { ok: false, message: 'The window is minimised, so there is nothing to see. The user has to bring it back.' };
    const [w, h] = win.getContentSize(), n = (v, or, lo, hi) => Math.round(Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : or)));
    const x = n(area?.x, 0, 0, w - 8), y = n(area?.y, 0, 0, h - 8), part = { x, y, width: n(area?.w, w - x, 8, w - x), height: n(area?.h, h - y, 8, h - y) };
    try {
      let img = await win.webContents.capturePage(part);
      const s = img.getSize();
      if (img.isEmpty() || !s.width) return { ok: false, message: 'The window could not be seen just now. Try again.' };
      const k = 1568 / Math.max(s.width, s.height);
      if (k < 1) img = img.resize({ width: Math.round(s.width * k), quality: 'good' });
      // A JPEG: a PNG this size holds the window ten times as long.
      return { ok: true, type: 'image/jpeg', data: img.toJPEG(92).toString('base64'), window: [w, h], area: part, size: img.getSize() };
    } catch (err) {
      return { ok: false, message: String(err?.message || err) };
    }
  });

  // ---------- starting and ending ----------

  app.whenReady().then(() => {
    if (read().on) startServer();
  });
  app.on('will-quit', () => {
    for (const run of running.values()) run.stop();
    signing?.stop();
    running.clear();
    stopServer().catch(() => {});
  });
}

// Every run and call ended, whether or not the page answers.
let stopEvery = () => {};
const stopAll = () => stopEvery();
let reviewWith = () => ({ promise: Promise.resolve({ error: { kind: 'other', message: 'Not ready.' } }), stop() {} });
const review = (o) => reviewWith(o);

module.exports = { stopAll, review, register, read, write, clean, holding, busy, insideWorkspace, offLimits, reportText };
