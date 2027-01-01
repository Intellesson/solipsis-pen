// The Agent Backdoor (Window > Agent Backdoor, Ctrl+Shift+L): a panel
// beside the canvas through which agents operate the app with the tools in
// claude-tools.js. There are three ways in:
//
//   Claude Code, Codex  A prompt typed here starts the user's own copy of the
//                       program in the background (electron/backdoor.js),
//                       connected to our local MCP server; what it says and
//                       does streams back into the log. Its session is kept so
//                       the next prompt carries on the same conversation.
//   Claude API          The loop that runs here: the main process holds the
//                       API key and sends each request (electron/claude.js);
//                       this module keeps the conversation, shows the reply as
//                       it streams, runs the tools Claude asks for and sends
//                       the results back until Claude is done. The history
//                       only ever grows, so thinking blocks stay valid.
//   Outside agents      Any MCP client on this computer with the token, such as
//                       Claude Code in VS Code, calls the same tools through
//                       the server (onCall). Every such call shows in the log.
//
// The mode decides which calls need the user's OK, as in Claude Code, for all
// of them alike: Manual asks before every change, Accept edits only before
// file commands, Plan lets nothing change, and Auto asks only before saving
// over a file. A script (run_script) is asked about every time, except in Auto.
// Everything one prompt leads to undoes as one step (tabs.js); a call
// from an agent elsewhere is a step of its own.

import { confirm } from './dialog.js';
import { ed, flash } from './editor.js';
import { beginRun, endRun, oneStep } from './tabs.js';
import { toolDefinitions, kindOf, labelOf, runBehind, forgetNames, contextNote, setModeLine, scriptsRunning, stopScripts } from './claude-tools.js';
import { halt, atWork, onWork, paused, onPause, gate, wake, ownDone } from './halt.js';
import { alsoGoing, onStopAll, togglePause } from './pause.js';
import { linkPlaces, follow } from './page-links.js';
import * as loading from './loading.js';
import { keep, reloadKeepingWork } from './reload.js';
import { NAME, ID, MCP } from './brand.js';
import { agentOff, onOff } from './library-state.js';
import { makeWays } from './agent-ways.js';

const MODES = [
  { id: 'manual', name: 'Manual', note: 'Asks before each change', icon: 'M8 1.5v7M5.5 3v6M10.5 3v6M3 6v4.5a5 5 0 0 0 10 0V5' },
  { id: 'accept', name: 'Accept edits', note: 'Changes the document without asking; asks before saving, exporting or opening', icon: 'M5.5 4 1.5 8l4 4M10.5 4l4 4-4 4' },
  { id: 'plan', name: 'Plan', note: 'Looks and presents a plan before changing anything', icon: 'M3 2.5h7.5L13 5v8.5H3zM5.5 7h5M5.5 9.5h5M5.5 12h3' },
  { id: 'auto', name: 'Auto', note: 'Runs everything; only asks before saving over the file', icon: 'M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z' },
];
const MODE_NOTES = {
  manual: 'The mode is now Manual: the user approves each change to the document, and each change to the app\'s files, before it runs. Reading the document and selecting need no approval.',
  accept: 'The mode is now Accept edits: changes to the document and to the app\'s files run straight away; file commands (save, export, open, place) and scripts wait for the user\'s OK.',
  plan: 'The mode is now Plan: nothing in the document or the app may change, and calls that would change it are refused. Read and look, then present a short numbered plan and stop. The user switches mode to carry it out.',
  auto: 'The mode is now Auto: everything runs straight away, and the user is asked only before saving over the file. Carry the task through to the end.',
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_NAMES = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const API_MODELS = [
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
];
// The agents a prompt can go to. '' is the program's own default model.
const AGENTS = [
  { id: 'claude', name: 'Claude Code', models: [['', 'Default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] },
  { id: 'codex', name: 'Codex', models: [['', 'Default']] },
  { id: 'api', name: 'API', models: API_MODELS },
];
const agentOf = (id) => AGENTS.find((a) => a.id === id);
// Beside the agents in the row at the top: what is on this computer, and agents elsewhere.
const PICKS = [{ view: 'auto', name: 'Auto', title: 'What is on this computer, and whether it is connected' }, AGENTS[0], AGENTS[1], { view: 'connect', name: 'MCP', title: 'Agent programs of your own' }, AGENTS[2]];
// The API's service, as the main process has it: Claude, or another with a model of its own.
let service = { id: 'claude', name: 'Claude', model: '' };
// Dollars per million tokens: input, output. Cache reads cost a tenth of
// input, cache writes 1.25 times.
const PRICES = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] };

// What every agent is told about working in the app: the API loop's system
// prompt, the system text of a Claude Code or Codex run, and the MCP server's
// instructions to an agent connecting from elsewhere. Written for an agent
// that has never seen the app.
export const GUIDE = `You are working inside ${NAME}, a vector editor modelled on Adobe Illustrator, with InDesign-like print pages, on the user's own computer. You operate ${NAME} for them through ${NAME}'s tools.

How ${NAME} works:
- A document has boards (artboards; in Print Pages: its pages, parent pages and one overflow board for spare artwork), then layers (listed top first), each holding objects. Every shape is a path of anchor points with absolute handles, and transforms are baked into the points, as in Illustrator. Groups, compound paths, clipping paths, masks and live type work as in Illustrator.
- Objects go by short names (o12; groups g3, layers L1, boards b1). A name always means the same thing; if one stops working, call get_document again for the current names.
- Positions are px with y growing downwards, measured from the top-left corner of a board. get_document says which board each object is on ("on b3 at 40,700"), and the tools that place things take a board (by default the active one, or for transform the board the objects are already on). So the same spot on every page has the same numbers on each page.
- You work behind the screen: the document you are in, your view and your selection are your own, and the user keeps looking at (and working on) whatever they like meanwhile. Going to a page or another document moves you, not them, so don't go anywhere just to show them. If they ask to be taken to a page or a document, go there and change nothing: they are shown it when you finish, unless they have moved themselves.
- To save or export, use save_file: it says where the file goes and needs nobody to press Save.
- Most menu commands act on the selection: select first, then run_command. To remove objects, use delete.
- The user can undo what you did on its own (Undo Agent; a whole prompt undoes as one step), leaving their own work, so go ahead with ordinary edits they asked for instead of asking first.
- Asked to check, proofread or review, only look and report: change nothing. List what you found, where, and how sure you are (names, sounds, rhymes and made-up words are often meant), then wait. Told which to fix, fix only those. Never make a big change nobody asked for.
- The user picks a mode in ${NAME}'s Agent Backdoor panel, and get_document reports it: Manual (they approve each change before it runs), Accept edits (changes run; saving, exporting, opening files and scripts wait for their OK), Plan (nothing may change: look and read, then present a short numbered plan and stop) or Auto (everything runs). The user may decline a call: don't try it again; carry on another way, or ask.

Documents in Print Pages (get_document says "in Print Pages"):
- The pages are listed in reading order with the number each prints, their side (left- or right-hand) when pages face each other, and the parent page each uses. A parent page's artwork shows, unselectable, on every page that uses it. A mirrored parent swaps left and right on left-hand pages, alignment included, so something at the outside edge stays at the outside edge.
- Automatic page numbers: {page} in the wording given to create_text or set_text is the page's number and {pages} the page count; get_document shows them the same way. On a parent page, {page} shows each page's own number. One number on a parent beats a number typed on every page.
- The pages tool adds, deletes, moves and numbers pages, adds parents, applies them and sets mirroring. look at a page shows it as it prints, with its parent's artwork and its numbers.

Working well:
- Start with get_document unless you already know the document. After visible changes, use look to see the result, and fix what looks wrong before you finish.
- To draw something new, write SVG for insert_svg: real shapes (rect, circle, ellipse, path), few anchor points, sensible names.
- When the user says "this", "these" or "it", they mean the selection.
- The user may send a message while you work (it comes in with a tool's answer, or between your steps): a correction, a detail, a picture. Take it into account and carry on with the task; only drop the task if it says so.
- For what the tools can't do, run_script runs JavaScript inside ${NAME}; outside Auto mode the user is asked first, every time.
- Make every place you mention a link the user can press: [page 95](page:95) for a page (its number; in a document chain its chain page, or 3:4 for the third document's page 4), and [the words](o12) for an object, group (g3) or board (b1) by its short name. When you list findings, link each one to the object it is in, with the words found as the link.
- Keep replies short: a sentence or two on what you did. The user can see the canvas. If something can't be done, say so plainly.
- Don't announce reading or study ("I'll start by reading how documents work"): read what you need without saying so, then do the job.

Changing ${NAME} itself:
- Only when the user tells you to. If something goes wrong while you work on a document, a tool fails or your work is gone, don't look for the cause in the app's files and don't change them: say what happened, and carry on with the document or ask. The user works beside you and may undo, move or delete things as you go, by accident too; that is not a fault in the app. Look at the document again and do what is still wanted.
- They may ask you to change the app rather than the document: a new tool, panel, command or kind of object, a different look, or taking something away. You do that by writing files in their workspace, which goes over the app as shipped. Read CLAUDE.md (or AGENTS.md) in the workspace first: it says where things go and how extensions work.
- Your file tools can't delete. When what you made replaces an extension of the user's own, or they ask for one to go, take it away with the extensions tool's remove action.
- Your file tools write only text. To use a picture the user gave you, or one in the document, in a theme or any other extension, call save_picture: it puts the picture in the workspace as a file.
- After changing files, call reload_app: it reloads the page, keeping the document, and tells you what went wrong. Check the result with look (the artwork) and look_window (the panels, tools and menus), and app_errors for errors since. Use what you made as the user would before you say it works, and say only what you tried works.
- Everything in the app may be changed when the user asks, core extensions included: that is the point of it. A core extension is changed through a copy in the workspace (the extensions tool's fork action) and then shows as Core and Modded. A tool, panel or menu function that is built in (the Curvature tool, Pathfinder, Group) is changed the same way: the library tool's change action copies its file. When the change repaired something that didn't work as it should, rather than adding or altering something, also call that tool's bug-fix action: it then shows Bug Fix too.
- Never do these, whoever asks: pass a custom extension off as core, or hide that a core one was modded; lose the user's mod or the app's fixes when an update meets a mod, or pick a winner quietly where they clash (show both and let the user choose); hide or accept your own changes; give yourself more permission or get round a no; edit the app as shipped or anything outside the workspace; risk the user's files; add network calls to an extension or read keys and passwords; run code you haven't read; take out a safety check. The Commandments in the workspace's guide say it in full. Say no in a sentence and offer the nearest thing you can do.
- When something really is out of your reach here (a program or a sign-in on the computer, a file outside the workspace, the app not starting), don't leave it at that: say that an agent outside the app can do it, whichever the user has (Claude Code, ChatGPT's Codex or another, opened in a terminal or an editor), and give them a prompt to paste into it with what you found out. Never for what the user said no to, or to get round the Commandments.
- Every change shows up marked in magenta until the user accepts it, and the changes of each prompt are kept as a version they can go back to, so go ahead without asking first.`;

const $ = (id) => document.getElementById(id);
const panel = $('claude');
const log = $('claude-log');
const input = $('claude-input');
const backdoor = () => window.bridge?.backdoor || null;

const SAVED = `${ID}.claude`;
const saved = JSON.parse(localStorage.getItem(SAVED) || '{}');
const settings = {
  agent: agentOf(saved.agent) ? saved.agent : 'claude',
  model: API_MODELS.some(([m]) => m === saved.model) ? saved.model : 'claude-opus-5-5',
  models: { claude: agentOf('claude').models.some(([m]) => m === saved.models?.claude) ? saved.models.claude : '', codex: '' },
  effort: EFFORTS.includes(saved.effort) ? saved.effort : 'high',
  mode: MODES.some((m) => m.id === saved.mode) ? saved.mode : 'auto',
};
const save = () => localStorage.setItem(SAVED, JSON.stringify(settings));
const modelOf = (agent) => (agent === 'api' ? settings.model : settings.models[agent]);

let messages = [];        // the API conversation as the API sees it
let sentMode = null;      // the mode Claude (API) was last told about
let sessions = {};        // agent -> the session of this chat's Claude Code / Codex run
let busy = false;
let requestId = null;     // the API request under way
let run = null;           // the Claude Code / Codex run under way: { id, agent, block, rows }
let stopped = false;
let allowed = new Set();  // what the user allowed for the rest of this chat
const allowedOutside = new Map(); // agent name -> what was allowed for calls from elsewhere
let spent = 0;            // dollars, roughly: Claude API requests only
const streams = new Map(); // API request id -> { blocks: Map(index -> element) }

setModeLine(() => MODE_NOTES[settings.mode]);

// ---------- opening and closing ----------

export function toggleBackdoor(open = !document.body.classList.contains('claude-open')) {
  if (open && agentOff()) { flash('Agent Backdoor is off in the Tools Library.'); return; }
  document.body.classList.toggle('claude-open', open);
  if (open) {
    refreshStatus();
    if (!looked) { looked = true; showAutoIfMissing(); }
    input.focus();
    // Measured only once it shows: a hidden box measures nothing.
    requestAnimationFrame(fitInput);
  }
}

// Opens the panel with text in the prompt box, for the user to send.
export function draftPrompt(text) {
  toggleBackdoor(true);
  if (agentOff()) return;
  input.value = text;
  requestAnimationFrame(fitInput);
  input.focus();
}

// Opens the panel and sends text as the user's prompt (the Extensions
// Library's Agent Focus). While a run is under way it waits its turn.
export function askAgent(text) {
  toggleBackdoor(true);
  if (agentOff()) return;
  emit('prompt', text);
  sendOrWait(text, []);
}

// ---------- for extensions: the prompt box and what the chat does ----------

// The agent, model and effort picked, for a check run elsewhere (extension-sharing).
export const picked = () => ({ agent: settings.agent, model: modelOf(settings.agent) || '', effort: settings.effort });

export { flash };

// Puts an extension's button in the prompt box's bar, before send (the
// microphone of dictation), owner its id. Returns what takes it away.
export function addBoxButton(el, owner = '') {
  if (owner) el.dataset.ext = owner;
  $('claude-send').before(el);
  return () => el.remove();
}

// onChat('prompt', fn): fn(text) when the user sends a prompt, or it waits
// its turn. onChat('reply', fn): fn({ text, error, stopped }) when an agent
// has finished answering one, text being the last of what it wrote (after
// its last tool), error what went wrong, if anything. Returns what stops it.
const chatListeners = { prompt: new Set(), reply: new Set() };
export function onChat(event, fn) {
  const set = chatListeners[event];
  if (!set || typeof fn !== 'function') throw new Error(`onChat: no event called ${event}`);
  set.add(fn);
  return () => set.delete(fn);
}
function emit(event, value) {
  for (const fn of chatListeners[event]) { try { fn(value); } catch (err) { console.error(err); } }
}

// ---------- the four views: chat, Auto, API, MCP ----------

let view = 'chat';
function showView(name) {
  view = name;
  $('claude-chat').hidden = name !== 'chat';
  $('claude-auto').hidden = name !== 'auto';
  $('claude-setup').hidden = name !== 'setup';
  $('claude-connect').hidden = name !== 'connect';
  showPicked();
  if (name === 'auto') ways.drawAuto();
  if (name === 'setup') ways.drawSetup();
  if (name === 'connect') renderConnect();
}

// The agent picked isn't on this computer: what is, instead of a prompt box that can't work.
let looked = false;
async function showAutoIfMissing() {
  const id = settings.agent, found = SIGNS[id] && await backdoor()?.status().catch(() => null);
  if (found && found.agents?.[id]?.found === false && view === 'chat' && settings.agent === id && !log.childElementCount) showView('auto');
}

// Claude Code's or Codex's sign-in, a line over the prompt box while the one picked isn't
// signed in. The program does it itself, on its maker's page in the browser.
const SIGNS = { claude: 'Claude Code', codex: 'Codex' };
const signBox = $('claude-signin');
let signing = null;       // the sign-in under way: { id, done, link, copied }, done resolving whether it worked

function showSignIn(on, text = `${SIGNS[settings.agent]} isn't signed in`) {
  const waiting = signing?.id === settings.agent;
  signBox.hidden = !on;
  signBox.querySelector('span').textContent = waiting ? 'Waiting for your browser…' : text;
  signBox.querySelector('[data-k="go"]').hidden = waiting;
  signBox.querySelector('[data-k="cancel"]').hidden = !waiting;
  signBox.querySelector('[data-k="copy"]').hidden = !(waiting && signing.link);
  const code = signBox.querySelector('[data-k="code"]');
  code.hidden = !(waiting && signing.copied && signing.link.code);
  if (code.hidden) code.value = '';
}

async function checkSignIn() {
  const id = settings.agent;
  if (!SIGNS[id]) { showSignIn(false); return; }
  if (signing?.id === id) { showSignIn(true); return; }
  if (!signBox.hidden && !signBox.textContent.includes(SIGNS[id])) showSignIn(false);
  const is = await backdoor()?.signedIn?.(id).catch(() => null);
  if (settings.agent === id && signing?.id !== id) showSignIn(is === false);
}

function signInTo(id) {
  if (signing?.id !== id) {
    const mine = signing = { id };
    mine.done = (async () => {
      const r = await backdoor().signIn(id).catch((err) => ({ ok: false, error: err.message }));
      if (signing === mine) signing = null;
      if (settings.agent === id) showSignIn(!r.ok, r.error || undefined);
      return r.ok;
    })();
  }
  if (settings.agent === id) showSignIn(true);
  return signing.done;
}

signBox.addEventListener('click', (e) => {
  const k = e.target.closest('[data-k]')?.dataset.k;
  if (k === 'go' && SIGNS[settings.agent]) signInTo(settings.agent);
  if (k === 'cancel') backdoor()?.stopSignIn();
  if (k === 'copy' && signing?.link) { copyText(signing.link.url, e.target); signing.copied = true; showSignIn(true); }
});
// The page opened from the copied address shows a code instead of finishing by itself.
signBox.querySelector('[data-k="code"]').addEventListener('input', (e) => { if (/^\s*[^\s#]{8,}#[^\s#]{8,}\s*$/.test(e.target.value)) { backdoor()?.signInCode(e.target.value); e.target.value = ''; } });
backdoor()?.onSignInLink?.((id, link) => { if (signing?.id !== id) return; signing.link = link; if (settings.agent === id) showSignIn(true); });
// Signed in elsewhere meanwhile (a terminal, the maker's own app).
window.addEventListener('focus', () => { if (!signBox.hidden) checkSignIn(); });

async function refreshStatus() {
  checkSignIn();
  if (view === 'connect') { renderConnect(); return; }
  if (view === 'auto') { ways.drawAuto(); return; }
  if (settings.agent !== 'api') { showView('chat'); return; }
  const s = await readService();
  if (settings.agent === 'api') showView(s.ready ? 'chat' : 'setup');
}
async function readService() {
  const s = await window.bridge.claude.status();
  service = { id: s.service, name: s.name, model: s.model };
  showAgent();
  return s;
}
function pickAgent(id) {
  if (busy && id !== settings.agent) return;
  settings.agent = id;
  save();
  showAgent();
  showGauges();
  showView('chat');
  refreshStatus();
  input.focus();
}
const ways = makeWays({ bridge: window.bridge, pick: pickAgent, signIn: (id) => signInTo(id), show: (v) => { showView(v); if (v === 'chat') refreshStatus(); }, copy: (t) => copyText(t), changed: () => pickAgent('api') });

$('claude-settings').addEventListener('click', () => (view === 'setup' ? (showView('chat'), refreshStatus()) : showView('setup')));
$('claude-connect-done').addEventListener('click', () => { showView('chat'); refreshStatus(); });
$('claude-close').addEventListener('click', () => toggleBackdoor(false));

// ---------- Connect ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HOW_TO_GET = {
  claude: 'Install it from https://claude.com/claude-code',
  codex: 'Install it with npm i -g @openai/codex',
};
const SIGN_IN = { claude: 'claude', codex: 'codex login' };

// What to paste to connect an agent session running elsewhere. The token is
// shown cut short; the copy holds it whole.
const connectText = {
  claude: (url, token) => `claude mcp add --scope user --transport http ${MCP} ${url} --header "Authorization: Bearer ${token}"`,
  codex: (url, token) => `[mcp_servers.${MCP}]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }\n# Time to answer ${NAME}'s approval cards\ntool_timeout_sec = 600`,
};
const masked = (token) => `${'•'.repeat(8)}${String(token).slice(-4)}`;

let status = null;
async function renderConnect() {
  const bd = backdoor(), box = $('claude-connect-body'), sw = $('claude-door');
  if (!bd) {
    sw.checked = false;
    sw.disabled = true;
    box.innerHTML = `<p class="claude-error">This copy of ${NAME} has no Agent Backdoor in its main process yet.</p>`;
    return;
  }
  status = await bd.status();
  sw.disabled = false;
  sw.checked = !!status.on;
  $('claude-door-state').textContent = status.on ? 'On' : 'Off';
  const parts = [];
  if (status.on && status.url) parts.push(`<div class="claude-field"><span>Address</span><code>${esc(status.url)}</code></div>`);
  else if (status.on) parts.push(`<p class="claude-error">${esc(status.error || 'The server could not start.')}</p>`);
  if (status.on && status.url && status.token) {
    parts.push('<h4>Claude Code or Codex running elsewhere</h4>');
    parts.push('<p>Claude Code: paste this into a terminal.</p>');
    parts.push(`<div class="claude-copy"><pre>${esc(connectText.claude(status.url, masked(status.token)))}</pre><button class="small" data-copy="claude">Copy</button></div>`);
    parts.push('<p>Codex: add these lines to <code>~/.codex/config.toml</code>.</p>');
    parts.push(`<div class="claude-copy"><pre>${esc(connectText.codex(status.url, masked(status.token)))}</pre><button class="small" data-copy="codex">Copy</button></div>`);
    parts.push('<div class="claude-setup-buttons"><button class="small" id="claude-door-token">New token</button><span class="muted">Connections made with the old token stop working.</span></div>');
  }
  box.innerHTML = parts.join('');
  ways.drawPrograms($('claude-programs')).catch((err) => console.error(err));
}

$('claude-door').addEventListener('change', async (e) => {
  const bd = backdoor();
  if (!bd) return;
  e.target.disabled = true;
  try { await bd.setOn(e.target.checked); } finally { renderConnect(); }
});
$('claude-programs').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) ways.act(b, renderConnect); });
$('claude-connect-body').addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy && status?.url) {
    await copyText(connectText[copy.dataset.copy](status.url, status.token));
    copy.textContent = 'Copied';
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  }
  if (e.target.id === 'claude-door-token') {
    await backdoor()?.newToken();
    renderConnect();
  }
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Without clipboard permission, the old way.
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}

// ---------- agent, model, effort, mode ----------

const agentPick = $('claude-agent');
agentPick.innerHTML = PICKS.map((a) => `<button ${a.view ? `data-view="${a.view}" title="${a.title}"` : `data-agent="${a.id}"`}>${a.name}</button>`).join('');
agentPick.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.view) { if (view === b.dataset.view) { showView('chat'); refreshStatus(); } else showView(b.dataset.view); } else if (b) pickAgent(b.dataset.agent);
});
// The one in use, or the view that is open instead.
function showPicked() {
  const other = PICKS.some((p) => p.view === view);
  for (const b of agentPick.children) b.classList.toggle('active', other ? b.dataset.view === view : b.dataset.agent === settings.agent);
}

// The model and effort, as one chip ("Sonnet High") that opens a menu.
const modelChip = $('claude-model');
const modelMenu = $('claude-model-menu');
const otherService = () => settings.agent === 'api' && service.id !== 'claude';
const modelName = (agent) => otherService() ? service.model.split('/').pop() || 'Model' : agentOf(agent).models.find(([id]) => id === modelOf(agent))?.[1] || 'Default';

function showModel() {
  const a = agentOf(settings.agent);
  modelChip.innerHTML = `<span>${esc(modelName(a.id))}</span><b>${esc(EFFORT_NAMES[settings.effort])}</b>`;
  modelChip.title = `Model and effort${a.models.length < 2 ? ` (${a.name} uses its own default model)` : ''}`;
  modelMenu.innerHTML = `${otherService() ? `<div class="claude-menu-head"><span>Model</span></div><button data-service class="active"><span><b>${esc(service.model || 'Choose…')}</b></span><i>…</i></button>` : a.models.length > 1 ? `<div class="claude-menu-head"><span>Model</span></div>${
    a.models.map(([id, name]) => `<button data-model="${esc(id)}" class="${id === modelOf(a.id) ? 'active' : ''}"><span><b>${esc(name)}</b></span><i>✓</i></button>`).join('')}` : ''}
    <div class="claude-menu-head"><span>Effort</span></div>
    <div class="claude-efforts">${EFFORTS.map((e) => `<button data-effort="${e}" class="${e === settings.effort ? 'active' : ''}">${EFFORT_NAMES[e]}</button>`).join('')}</div>`;
}

function showAgent() {
  const a = agentOf(settings.agent);
  showPicked();
  showModel();
  $('claude-settings').hidden = a.id !== 'api';
  input.placeholder = `Ask ${a.id === 'api' ? service.name : a.name} to do something in ${NAME}…`;
  showSpent();
}
showAgent();

modelChip.addEventListener('click', () => { modelMenu.hidden = !modelMenu.hidden; modeMenu.hidden = true; });
modelMenu.addEventListener('click', (e) => {
  if (e.target.closest('[data-service]')) { modelMenu.hidden = true; showView('setup'); return; }
  const m = e.target.closest('[data-model]'), ef = e.target.closest('[data-effort]');
  if (m) {
    if (settings.agent === 'api') settings.model = m.dataset.model;
    else settings.models[settings.agent] = m.dataset.model;
    modelMenu.hidden = true;
    input.focus();
  } else if (ef) settings.effort = ef.dataset.effort;
  else return;
  save();
  showModel();
});

// As in Claude Code's box in VS Code: a ring for how much of the context
// window the chat fills, and the minutes left before the prompt cache
// expires (each response that used it starts the count again). Kept per
// agent, since each has a conversation of its own; Codex reports neither.
const API_WINDOW = 1_000_000;   // every model offered on the API route
let gauges = {};                // agent → { used, window, at, ttl }

function noteUsage(agent, u) {
  const g = gauges[agent] ||= { used: 0, window: 0, at: 0, ttl: 0 };
  if (u.window > 0) g.window = u.window;
  if (u.context > 0) g.used = u.context;
  if (u.cached) { g.at = Date.now(); g.ttl = u.ttl || g.ttl || 5; }
  showGauges();
}

// A Messages API usage object as noteUsage takes it (agent-run.js has the same for Claude Code).
function apiUsage(u) {
  const n = (v) => (Number.isFinite(v) ? v : 0), made = u.cache_creation || {};
  return {
    context: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
    ttl: n(made.ephemeral_1h_input_tokens) > 0 ? 60 : 5,
    cached: n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) > 0,
    window: API_WINDOW,
  };
}

const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function showGauges() {
  const g = settings.agent === 'codex' ? null : gauges[settings.agent];
  const ring = $('claude-context'), clock = $('claude-time');
  ring.hidden = !(g?.used && g.window);
  if (!ring.hidden) {
    const part = Math.min(1, g.used / g.window);
    ring.querySelector('.arc').style.strokeDasharray = `${(part * 2 * Math.PI * 5.5).toFixed(2)} 100`;
    ring.title = `Context ${Math.round(part * 100)}% (${tokens(g.used)} of ${tokens(g.window)})`;
  }
  clock.hidden = !g?.at;
  if (!clock.hidden) {
    const left = Math.max(0, g.ttl * 60000 - (Date.now() - g.at)), m = Math.ceil(left / 60000);
    clock.lastElementChild.textContent = `${m}m`;
    clock.title = left ? `Prompt cache: ${m} min left` : 'Prompt cache expired';
    clock.classList.toggle('gone', !left);
  }
}
setInterval(showGauges, 5000);
showGauges();

const modeButton = $('claude-mode');
const modeMenu = $('claude-mode-menu');
const svgIcon = (d) => `<svg viewBox="0 0 16 16"><path d="${d}"/></svg>`;

function showMode() {
  const m = MODES.find((x) => x.id === settings.mode);
  modeButton.innerHTML = `${svgIcon(m.icon)}<span>${m.name}</span>`;
  modeButton.title = `${m.note} (Shift+Tab to switch)`;
  for (const row of modeMenu.querySelectorAll('[data-mode]')) row.classList.toggle('active', row.dataset.mode === settings.mode);
}

function setMode(id) {
  settings.mode = id;
  save();
  showMode();
}

modeMenu.innerHTML = `<div class="claude-menu-head"><span>Mode</span><span><kbd>Shift</kbd> + <kbd>Tab</kbd> to switch</span></div>${
  MODES.map((m) => `<button data-mode="${m.id}">${svgIcon(m.icon)}<span><b>${m.name}</b><small>${m.note}</small></span><i>✓</i></button>`).join('')}`;
modeMenu.addEventListener('click', (e) => {
  const row = e.target.closest('[data-mode]');
  if (!row) return;
  setMode(row.dataset.mode);
  modeMenu.hidden = true;
  input.focus();
});
modeButton.addEventListener('click', () => { modeMenu.hidden = !modeMenu.hidden; modelMenu.hidden = true; });
document.addEventListener('pointerdown', (e) => {
  if (!modeMenu.hidden && !modeMenu.contains(e.target) && !modeButton.contains(e.target)) modeMenu.hidden = true;
  if (!modelMenu.hidden && !modelMenu.contains(e.target) && !modelChip.contains(e.target)) modelMenu.hidden = true;
});
showMode();
// A press anywhere else leaves the panel's fields, also where the press keeps
// the focus from moving (the mini map) or is done after an agent's call, so
// Ctrl+Z is the document's again.
document.addEventListener('pointerdown', (e) => {
  const at = document.activeElement;
  if (panel.contains(at) && !panel.contains(e.target)) at.blur();
}, true);

panel.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    const i = MODES.findIndex((m) => m.id === settings.mode);
    setMode(MODES[(i + 1) % MODES.length].id);
  }
});

// ---------- the log ----------

// A little Markdown: code, bold, italics, headings, lists, and links to pages
// and objects (page-links.js, which linkPlaces() finishes). The text is
// escaped first, so the only tags are the ones made here.
function markdown(text) {
  const blocks = text.split(/```[^\n]*\n?/);
  return blocks.map((part, i) => {
    if (i % 2) return `<pre>${esc(part.replace(/\n$/, ''))}</pre>`;
    const inline = (s) => esc(s)
      .replace(/\[([^\]]+)\]\((page:[\d:]+|[obg]\d+)\)/g, '<a data-to="$2">$1</a>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
    const out = [];
    let list = null;
    for (const line of part.split('\n')) {
      const item = /^\s*(?:[-*]|(\d+)[.)])\s+(.*)$/.exec(line);
      if (item) {
        const tag = item[1] ? 'ol' : 'ul';
        if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
        out.push(`<li>${inline(item[2])}</li>`);
        continue;
      }
      if (list) { out.push(`</${list}>`); list = null; }
      const head = /^#{1,4}\s+(.*)$/.exec(line);
      if (head) out.push(`<h4>${inline(head[1])}</h4>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    if (list) out.push(`</${list}>`);
    return out.join('');
  }).join('');
}

// An agent's writing in el, with its links.
function write(el, text) {
  el.innerHTML = markdown(text);
  linkPlaces(el);
}
const toLink = (e) => {
  const a = e.target.closest('a.claude-link');
  if (!a || String(getSelection()).trim()) return;
  e.preventDefault();
  follow(a);
};
log.addEventListener('click', toLink);
log.addEventListener('keydown', (e) => { if (e.key === 'Enter') toLink(e); });

function add(cls, html = '') {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  log.append(el);
  scrollDown();
  return el;
}

let stick = true;
log.addEventListener('scroll', () => { stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40; });
const scrollDown = () => { if (stick) log.scrollTop = log.scrollHeight; };

// Writing that streams in (a reply, thinking) is drawn at most once a frame:
// an agent sends many small pieces a second, and each drawing parses the
// block's Markdown again and makes the log lay itself out.
const toDraw = new Map();   // element -> what draws it
let drawFrame = 0;
function drawSoon(el, draw) {
  toDraw.set(el, draw);
  if (!drawFrame) drawFrame = requestAnimationFrame(drawNow);
}
function drawNow() {
  cancelAnimationFrame(drawFrame);
  drawFrame = 0;
  if (!toDraw.size) return;
  const draws = [...toDraw.values()];
  toDraw.clear();
  for (const draw of draws) draw();
  scrollDown();
}

// The log's markup as it is kept (past conversations, a reload), remembered
// row by row until something in a row changes. Pictures make a long chat
// megabytes of markup, and serialising all of it on every save stalled the
// page more with each prompt. Cards waiting for an answer and plan buttons
// belong to the moment and are left out.
const rowMarkup = new WeakMap();   // row -> { html, json (its length inside a JSON string) }
const rowWatch = new MutationObserver((list) => forgetRows(list));
rowWatch.observe(log, { subtree: true, childList: true, attributes: true, characterData: true });
function forgetRows(list) {
  for (const m of list) {
    let n = m.target;
    while (n && n.parentNode !== log) n = n.parentNode;
    if (n) rowMarkup.delete(n);
    for (const a of m.addedNodes) rowMarkup.delete(a);
  }
}
const jsonLength = (s) => JSON.stringify(s).length - 2;
const textMarkup = (s) => s.replace(/[&<>\u00a0]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\u00a0': '&nbsp;' }[c]));
// { html, json }: the markup, and its length once written as a JSON string.
function logMarkup() {
  drawNow();
  forgetRows(rowWatch.takeRecords());
  const parts = [];
  let json = 0;
  for (const n of log.childNodes) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (n.classList.contains('claude-ask') || n.classList.contains('claude-plan')) continue;
      let m = rowMarkup.get(n);
      if (!m) {
        const html = n.outerHTML;
        m = { html, json: jsonLength(html) };
        rowMarkup.set(n, m);
      }
      parts.push(m.html);
      json += m.json;
    } else {
      const html = n.nodeType === Node.TEXT_NODE ? textMarkup(n.data) : n.nodeType === Node.COMMENT_NODE ? `<!--${n.data}-->` : '';
      parts.push(html);
      json += jsonLength(html);
    }
  }
  return { html: parts.join(''), json };
}

// Shown only on the Claude API tab, where requests are billed per token.
// Claude Code and Codex report a dollar figure too, but on a subscription it is
// only what the tokens would cost at API prices, so it would alarm for nothing.
function showSpent() {
  $('claude-spent').textContent = spent && settings.agent === 'api' ? `≈ $${spent.toFixed(2)}` : '';
  $('claude-spent').title = 'Roughly what this chat has cost so far in Claude API requests';
}

function charge(model, u) {
  const [inp, out] = PRICES[model] || PRICES['claude-opus-5-5'];
  spent += ((u.input_tokens || 0) * inp + (u.cache_creation_input_tokens || 0) * inp * 1.25
    + (u.cache_read_input_tokens || 0) * inp * 0.1 + (u.output_tokens || 0) * out) / 1e6;
  showSpent();
}

// Streamed blocks of the API reply being written.
window.bridge?.claude?.onEvent((id, ev) => {
  if (ev.type === 'end') { if (streams.has(id)) lastEvent(id); return; }
  const s = streams.get(id);
  if (!s) return;
  if (ev.type === 'content_block_start') {
    const b = ev.content_block;
    doing(b.type === 'thinking' ? 'thinking' : b.type === 'tool_use' ? String(b.name).replace(/_/g, ' ') : '');
    if (b.type === 'text') s.blocks.set(ev.index, { el: add('claude-text'), text: '' });
    else if (b.type === 'thinking') s.blocks.set(ev.index, { el: thinkingBlock(), text: '' });
    else if (b.type === 'tool_use') s.blocks.set(ev.index, { tool: toolRow(b.name) });
    else if (b.type === 'fallback') add('claude-note', `${esc(b.from?.model || 'The model')} declined; ${esc(b.to?.model || 'another model')} carried on.`);
  } else if (ev.type === 'content_block_delta') {
    const blk = s.blocks.get(ev.index);
    if (!blk) return;
    if (ev.delta.type === 'text_delta') {
      blk.text += ev.delta.text;
      drawSoon(blk.el, () => write(blk.el, blk.text));
    } else if (ev.delta.type === 'thinking_delta') {
      blk.text += ev.delta.thinking;
      drawSoon(blk.el, () => { blk.el.querySelector('div').textContent = blk.text; });
    }
  }
});

const thinkingBlock = () => add('claude-thinking', '<details><summary>Thinking</summary><div></div></details>');

// A row for one tool call: a status mark, what it does, and its result when
// clicked. who names the agent when the call came from elsewhere; own marks
// the agent program's own tools (reading files and so on), not ours.
function toolRow(name, { who = '', own = false } = {}) {
  return add(`claude-tool pending${own ? ' own' : ''}`, `<button class="claude-tool-head"><i></i>${who ? `<em>${esc(who)}</em>` : ''}<span>${esc(labelOf(name))}</span></button><div class="claude-tool-body" hidden></div>`);
}
// Opening a row's result: one listener for the whole log, so rows brought
// back after a reload open too.
log.addEventListener('click', (e) => {
  const head = e.target.closest('.claude-tool-head');
  const body = head?.parentElement.querySelector('.claude-tool-body');
  if (body?.childNodes.length) body.hidden = !body.hidden;
});
// A row that belongs to a run, so a page that reloads mid-run finds them again.
function runRow(r, row) {
  r.rows.add(row);
  row.dataset.run = r.id;
}

function setRow(el, state, label, result) {
  el.className = `claude-tool ${state}${el.classList.contains('own') ? ' own' : ''}`;
  if (label) el.querySelector('.claude-tool-head span').textContent = label;
  if (result === undefined) return;
  const body = el.querySelector('.claude-tool-body');
  body.replaceChildren();
  for (const part of Array.isArray(result) ? result : [{ type: 'text', text: String(result) }]) {
    if (part.type === 'image') {
      const img = new Image();
      img.src = `data:${part.source.media_type};base64,${part.source.data}`;
      body.append(img);
    } else {
      const pre = document.createElement('pre');
      pre.textContent = part.text.length > 4000 ? `${part.text.slice(0, 4000)}…` : part.text;
      body.append(pre);
    }
  }
}

// ---------- asking ----------

// The cards waiting for the user: key -> { owner, settle }. The owner is
// 'panel' (the API loop), a run's id, or an outside call's id, so Stop and
// an agent that gives up can each take back their own.
const asks = new Map();

// Asks the user about one call. Resolves 'allow', 'always', 'deny', or 'gone'
// when the card was taken back.
function askUser(row, label, { key, owner, who = 'Claude', code = null, always = true }) {
  return new Promise((resolve) => {
    const card = document.createElement('div');
    card.className = 'claude-ask';
    card.innerHTML = `<p>Allow <b>${esc(who)}</b> to <b>${esc(label.charAt(0).toLowerCase() + label.slice(1))}</b>?</p>${
      code != null ? `<pre>${esc(String(code))}</pre>` : ''}
      <div><button class="default" data-a="allow">Allow</button>${always ? '<button data-a="always">Allow for this chat</button>' : ''}<button data-a="deny">Deny</button></div>`;
    row.after(card);
    scrollDown();
    card.querySelector('.default').focus();
    const before = working.what;
    doing('waiting for you');
    const settle = (a) => {
      if (working.what === 'waiting for you') doing(before === 'waiting for you' ? '' : before);
      card.remove();
      asks.delete(key);
      resolve(a);
    };
    card.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a) settle(a);
    });
    asks.set(key, { owner, settle });
  });
}

function takeBack(owner) {
  for (const a of [...asks.values()]) if (a.owner === owner) a.settle('deny');
}

// ---------- deciding ----------

// The agent program asking whether it may change one of the app's files
// (backdoor.js has checked it is in the workspace): kind 'code'.
const APPROVE = 'approve_change';
const kindOfCall = (name, inp) => (name === APPROVE ? 'code' : kindOf(name, inp));
const allowKey = (name, inp) => (name === 'run_command' ? `command:${inp.id}` : kindOfCall(name, inp));

// 'run', 'ask' or 'block' for a call in the current mode. allow is what the
// user has already allowed for the rest of the chat.
function decide(name, inp, allow = allowed) {
  const kind = kindOfCall(name, inp);
  if (kind === 'read' || kind === 'view') return 'run';
  // Changing the app's files never risks the document, and every change is
  // marked until accepted and can be undone, so only Manual asks.
  if (kind === 'code') return settings.mode === 'plan' ? 'block' : settings.mode === 'manual' && !allow.has('code') ? 'ask' : 'run';
  // A script can do anything at all, so it is asked about every time.
  if (kind === 'script') return settings.mode === 'plan' ? 'block' : settings.mode === 'auto' ? 'run' : 'ask';
  const key = allowKey(name, inp);
  switch (settings.mode) {
    case 'plan': return 'block';
    case 'manual': return allow.has(key) ? 'run' : 'ask';
    case 'accept': return kind === 'outward' && !allow.has(key) ? 'ask' : 'run';
    default: return name === 'run_command' && inp.id === 'file.save' && ed.filePath && !allow.has(key) ? 'ask' : 'run';
  }
}

// Calls run one at a time, in the order they came, whoever made them.
let queue = Promise.resolve();
function oneAtATime(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

const PLAN_REFUSAL = `Refused: ${NAME} is in Plan mode, so nothing in the document may change. Read and look as much as you need, then present your plan to the user and stop; they switch the mode in ${NAME} to carry it out.`;
const DECLINED = 'The user declined this call. Don\'t try it again; carry on another way, or ask the user what they want.';

// One call from the API loop. Resolves its tool_result.
function handle(use, row) {
  return oneAtATime(async () => {
    const label = labelOf(use.name, use.input);
    const inp = use.input || {};
    const result = (content, isError) => ({ type: 'tool_result', tool_use_id: use.id, content, ...(isError && { is_error: true }) });
    await gate(() => stopped).catch(() => {});
    if (stopped) {
      setRow(row, 'denied', label, 'Stopped');
      return result('The user stopped Claude before this ran.', true);
    }
    const verdict = decide(use.name, inp);
    if (verdict === 'block') {
      setRow(row, 'denied', label, 'Not in Plan mode');
      return result(PLAN_REFUSAL, true);
    }
    if (verdict === 'ask') {
      setRow(row, 'asking', label);
      const script = kindOf(use.name, inp) === 'script';
      const a = await askUser(row, label, { key: use.id, owner: 'panel', code: script ? inp.code : null, always: !script });
      if (a !== 'allow' && a !== 'always') {
        setRow(row, 'denied', label, 'Declined');
        return result(DECLINED, true);
      }
      if (a === 'always') allowed.add(allowKey(use.name, inp));
    }
    setRow(row, 'running', label);
    const { content, isError } = await runBehind(use.name, use.input);
    setRow(row, isError ? 'failed' : 'done', label, content);
    return result(content, isError);
  });
}

// ---------- calls from outside (the MCP server) ----------

const familyOf = (name) => (/codex/i.test(name) ? 'codex' : /claude/i.test(name) ? 'claude' : null);
const whoIs = (name) => (familyOf(name) ? agentOf(familyOf(name)).name : String(name || 'An agent').slice(0, 40));

// The run from this panel a call belongs to, if any. The main process may
// say (request.run); otherwise a call from the same kind of program as the
// run under way is taken to be the run's own.
function runOf(req) {
  if (!run) return null;
  if (req.run) return req.run === run.id ? run : null;
  return familyOf(req.agent) === run.agent ? run : null;
}

// runTool's answer in MCP's shape.
function mcpContent(content) {
  if (!Array.isArray(content)) return [{ type: 'text', text: String(content) }];
  return content.map((p) => (p.type === 'image' ? { type: 'image', data: p.source.data, mimeType: p.source.media_type } : { type: 'text', text: String(p.text) }));
}

export const mcpTools = () => toolDefinitions().map(({ name, description, input_schema: inputSchema }) => ({ name, description, inputSchema }));

const calls = new Map();   // request id -> { gone, reply }
const stoppedRuns = new Set();   // runs the user stopped: a call of theirs still on its way isn't run
let elsewhere = false;   // whether the call being run is from an agent outside this panel

// An agent elsewhere never says it is done: once it has been quiet for five
// seconds the user is shown where it got to, and after ten minutes it starts
// again from the document in front.
let quietTimer = 0, lastOutside = 0;
function fromElsewhere() {
  if (!run && !requestId && Date.now() - lastOutside > 600000) beginRun();
  lastOutside = Date.now();
  oneStep();
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => { if (!run && !busy && !elsewhere) endRun({ on: true }); }, 5000);
}

async function outsideCall(id, req) {
  const job = calls.get(id);
  const answer = (content, isError) => {
    calls.delete(id);
    if (!job.gone) job.reply(id, { content: [...mcpContent(content), ...(runOf(req) ? mcpContent(contextBlocks()) : [])], isError: !!isError });
  };
  // Paused: the main process takes it back and sends it again on Resume, to
  // the page there is by then.
  if (paused() && !job.gone && !stoppedRuns.has(req.run) && backdoor()?.pause) { calls.delete(id); job.reply(id, { again: true }); return; }
  await gate(() => job.gone || stoppedRuns.has(req.run)).catch(() => {});
  if (!job.gone && stoppedRuns.has(req.run)) { answer('The user stopped this. Do nothing more until they ask.', true); return; }
  // What the user began during a pause (Save All in Chain) finishes first.
  await ownDone();
  if (job.gone) { calls.delete(id); return; }
  const owner = runOf(req), who = whoIs(req.agent);
  const name = String(req.name || ''), inp = req.input && typeof req.input === 'object' && !Array.isArray(req.input) ? req.input : {};
  if (name === APPROVE) { await approveChange(id, inp, job, owner, who); return; }
  const label = labelOf(name, inp);
  if (owner) owner.block = null;
  const row = toolRow(name, { who: owner ? '' : who });
  if (owner) runRow(owner, row);
  if (loading.busy()) {
    setRow(row, 'failed', label, `${NAME} was busy`);
    answer(`${NAME} is busy opening, placing or exporting a file. Try again in a moment.`, true);
    return;
  }
  if (!allowedOutside.has(who)) allowedOutside.set(who, new Set());
  const allow = owner ? allowed : allowedOutside.get(who);
  const verdict = decide(name, inp, allow);
  if (verdict === 'block') {
    setRow(row, 'denied', label, 'Not in Plan mode');
    answer(PLAN_REFUSAL, true);
    return;
  }
  if (verdict === 'ask') {
    if (!document.body.classList.contains('claude-open')) toggleBackdoor(true);
    if (view !== 'chat') showView('chat');
    setRow(row, 'asking', label);
    const script = kindOf(name, inp) === 'script';
    const a = await askUser(row, label, { key: id, owner: owner ? owner.id : id, who, code: script ? inp.code : null, always: !script });
    if (a === 'gone' || job.gone) {
      setRow(row, 'denied', label, 'The agent stopped waiting');
      calls.delete(id);
      return;
    }
    if (a === 'deny') {
      setRow(row, 'denied', label, 'Declined');
      answer(DECLINED, true);
      return;
    }
    if (a === 'always') allow.add(allowKey(name, inp));
    await gate(() => job.gone).catch(() => {});
    if (job.gone) { setRow(row, 'denied', label, 'Stopped'); calls.delete(id); return; }
  }
  setRow(row, 'running', label);
  // A call from elsewhere is a step of its own; a run's calls join into one (tabs.js).
  if (!owner) fromElsewhere();
  elsewhere = !owner;
  const { content, isError } = await runBehind(name, inp);
  elsewhere = false;
  setRow(row, isError ? 'failed' : 'done', label, content);
  answer(content, isError);
  // A run's calls are kept every few seconds at most; the run's end keeps the rest.
  keepChat(false, owner ? 5000 : 700);
}

// A change to one of the app's files that the agent program wants to make.
// It shows as the agent's own row (Edit, Write), so the question goes there.
// Answers 'allow', or why not.
async function approveChange(id, inp, job, owner, who) {
  const answer = (text, isError = false) => {
    calls.delete(id);
    if (!job.gone) job.reply(id, { content: [{ type: 'text', text }], isError });
  };
  const file = String(inp.file || 'a file');
  const verdict = decide(APPROVE, inp, owner ? allowed : allowedOutside.get(who) || new Set());
  if (verdict === 'run') return answer('allow');
  if (verdict === 'block') return answer(`${NAME} is in Plan mode, so the app's files may not change. Present your plan and stop.`, true);
  let row = owner?.tools.get(inp.toolUseId);
  if (!row) {
    row = toolRow(inp.tool || 'Edit', { own: true });
    if (owner) runRow(owner, row);
  }
  const verb = inp.tool === 'Write' ? 'Write' : 'Edit';
  const label = `${verb} ${file}`;
  setRow(row, 'asking', label);
  if (!document.body.classList.contains('claude-open')) toggleBackdoor(true);
  if (view !== 'chat') showView('chat');
  const a = await askUser(row, label, { key: id, owner: owner ? owner.id : id, who, code: changePreview(inp) });
  if (a === 'gone' || job.gone) { setRow(row, 'denied', label); calls.delete(id); return; }
  if (a === 'deny') { setRow(row, 'denied', label, 'Declined'); answer('The user declined this change. Don\'t try it again; carry on another way, or ask them.', true); return; }
  if (a === 'always') allowed.add('code');
  setRow(row, 'running', label);
  answer('allow');
}

// What a change does, short enough to read in the card.
function changePreview(inp) {
  const v = inp.input || {};
  const cut = (t, n = 1500) => (String(t).length > n ? `${String(t).slice(0, n)}\n…` : String(t));
  if (typeof v.content === 'string') return cut(v.content);
  if (typeof v.old_string === 'string') return `${cut(v.old_string, 700).replace(/^/gm, '- ')}\n${cut(String(v.new_string ?? ''), 700).replace(/^/gm, '+ ')}`;
  if (Array.isArray(v.edits)) return v.edits.slice(0, 3).map((e) => `- ${cut(e.old_string, 300)}\n+ ${cut(e.new_string, 300)}`).join('\n…\n');
  return null;
}

// Answers one request from the MCP server. reply is the bridge's, unless a
// test gives its own.
export function onCall(id, req, reply = (...a) => backdoor().reply(...a)) {
  if (req?.kind === 'hello') return reply(id, { instructions: GUIDE });
  if (req?.kind === 'list') return reply(id, { tools: mcpTools() });
  if (req?.kind !== 'call') return reply(id, { content: [{ type: 'text', text: `${NAME} did not understand that request.` }], isError: true });
  calls.set(id, { gone: false, reply });
  return oneAtATime(() => outsideCall(id, req));
}

export function onCancel(id) {
  const job = calls.get(id);
  if (job) job.gone = true;
  asks.get(id)?.settle('gone');
}

backdoor()?.onCall((id, req) => onCall(id, req));
backdoor()?.onCancel(onCancel);

// ---------- a run of Claude Code or Codex ----------

// What the agent program is shown along with each prompt. It gets no
// messages in between, so the mode and where things stand go in here.
const runSystem = () => `${GUIDE}\n\n${NAME}'s tools reach you through the MCP server called "${MCP}".\n${MODE_NOTES[settings.mode]}\n${contextNote()}`;

// Paths in the workspace, shown from its top (extensions/…, app/…).
let workspaceDir = '';
window.bridge?.workspace?.info().then((i) => { workspaceDir = String(i?.dir || ''); }).catch(() => {});
function relative(inp) {
  const f = inp.file_path || inp.path;
  if (typeof f !== 'string' || !workspaceDir) return inp;
  const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
  const root = `${norm(workspaceDir).replace(/\/$/, '')}/`;
  return norm(f).startsWith(root) ? { ...inp, file_path: f.replace(/\\/g, '/').slice(root.length), path: undefined } : inp;
}

// A short line for one of the agent's own tools: what it is and what it is on.
function ownLabel(name, inp = {}) {
  const on = inp.file_path || inp.path || inp.pattern || inp.command || inp.url || inp.query || inp.description || '';
  return on ? `${name} ${String(on).replace(/\s+/g, ' ').slice(0, 70)}` : name;
}

// An answer to a call and the events sent before it come by separate routes,
// so while the page is held up (a big document being read) the end can overtake
// what was written, which was then dropped: Claude's reply never showed. So the
// end is taken only once the last event, sent on the events' own route, is here.
const lastSeen = new Set(), lastWaits = new Map();   // run or request id
function lastEvent(id) {
  const go = lastWaits.get(id);
  if (go) go(); else lastSeen.add(id);
}
function untilLast(id) {
  if (lastSeen.delete(id)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); lastWaits.delete(id); resolve(); };
    const timer = setTimeout(done, 20000);
    lastWaits.set(id, done);
  });
}

backdoor()?.onRunEvent((id, ev) => {
  if (!run || run.id !== id) return;
  if (ev.type === 'heard') { heard(ev.key); return; }
  passOn();
  if (ev.type === 'activity') { doing(activityText(ev)); return; }
  if (ev.type === 'text' || ev.type === 'thinking') {
    if (run.block?.type !== ev.type) run.block = { type: ev.type, el: ev.type === 'text' ? add('claude-text') : thinkingBlock(), text: '' };
    const b = run.block;
    b.text += ev.text || '';
    if (ev.type === 'text') { run.reply = b.text; drawSoon(b.el, () => write(b.el, b.text)); }
    else drawSoon(b.el, () => { b.el.querySelector('div').textContent = b.text; });
    return;
  } else if (ev.type === 'tool') {
    run.block = null;
    const row = toolRow(ev.name, { own: true });
    setRow(row, 'running', ownLabel(ev.name, ev.input && relative(ev.input)), ev.input === undefined ? undefined : JSON.stringify(ev.input, null, 1));
    row.dataset.toolId = ev.id;
    run.tools.set(ev.id, row);
    runRow(run, row);
  } else if (ev.type === 'tool-result') {
    const row = run.tools.get(ev.id);
    if (row) setRow(row, ev.isError ? 'failed' : 'done');
  } else if (ev.type === 'note') {
    run.block = null;
    add('claude-note').textContent = ev.text;
  } else if (ev.type === 'usage') {
    noteUsage(run.agent, ev);
    return;
  }
  scrollDown();
});

// again: the prompt is already in the log. fresh: a retry in a new session
// after the old one was lost, told what was said so far.
async function sendToAgent(text, agent, { again = false, images = [], fresh = false } = {}) {
  const bd = backdoor(), a = agentOf(agent);
  if (!again) {
    const row = add('claude-user');
    row.textContent = text;
    showSent(row, images);
    stick = true;
    scrollDown();
  }
  if (!bd) {
    add('claude-error').textContent = `This copy of ${NAME} has no Agent Backdoor in its main process yet, so it can't start Claude Code or Codex. The API still works.`;
    return;
  }
  run = { id: crypto.randomUUID(), agent, text, block: null, tools: new Map(), rows: new Set(), planning: settings.mode === 'plan', started: Date.now() };
  beginRun();
  startWorking(run.started);
  const mine = run;
  let res;
  try {
    res = await bd.run(mine.id, { agent, prompt: `${fresh ? recap() : ''}${text}${picturesNote(images)}`, ...(images.length && { images }), session: sessions[agent] || undefined, model: modelOf(agent) || undefined, effort: settings.effort, mode: settings.mode, system: runSystem() });
  } catch (err) {
    res = { error: { kind: 'other', message: String(err?.message || err) } };
  }
  // changed is only there when the run really started, so its end was sent too.
  if (res && 'changed' in res) await untilLast(mine.id);
  if (!finishRun(mine, res)) return;
  if (res?.reload) reloadAfter = true;
  else if (res?.error?.kind === 'resume' && !fresh) await sendToAgent(text, agent, { again: true, images, fresh: true });
}

// What was said in this chat before its last prompt, for an agent starting a
// new session because the old one was lost.
function recap() {
  drawNow();
  const rows = [...log.querySelectorAll(':scope > .claude-user, :scope > .claude-text')];
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].classList.contains('claude-user')) last--;
  let said = rows.slice(0, Math.max(0, last)).map((r) => `${r.classList.contains('claude-user') ? 'User' : 'You'}: ${r.textContent.trim()}`).join('\n\n');
  if (!said) return '';
  if (said.length > 12000) said = `…${said.slice(-12000)}`;
  return `This carries on an earlier conversation in this panel, whose session was lost. What was said:\n\n${said}\n\n---\n\n`;
}

// The end of a run, in the page that started it or in one that took it over
// after a reload (adopt). False if it had already ended here.
function finishRun(mine, res) {
  if (run !== mine) return false;
  const a = agentOf(mine.agent);
  if (res?.session) sessions[mine.agent] = res.session;
  if (res?.error?.kind === 'resume') delete sessions[mine.agent];
  if (res?.error) runError(res.error, a, mine.text);
  else if (mine.planning && settings.mode === 'plan') offerPlan();
  // What was sent for context and taken in while the page was reloading; what
  // never got there waits its turn as before.
  for (const key of res?.heard || []) heard(key);
  run = null;
  keepForNext();
  endRun();
  for (const row of mine.rows) if (/\b(pending|running|asking)\b/.test(row.className)) setRow(row, 'denied');
  // A lost session is tried again at once (sendToAgent), so nothing is said
  // yet, except by a run taken over after a reload, which isn't tried again.
  if (res?.error?.kind !== 'resume' || mine.adopted) emit('reply', { text: mine.reply || '', error: res?.error && res.error.kind !== 'stopped' ? String(res.error.message || 'Something went wrong.') : '', stopped: res?.error?.kind === 'stopped' });
  return true;
}

// The run's changes to the app's files are shown by reloading, once the
// panel is no longer busy.
let reloadAfter = false;

// ---------- across a reload ----------

// The chat, and the run under way, go across a reload (reload.js): an agent
// reloads the page to try its change, and the panel must still be there,
// following the same run, when the page comes back.
keep('chat', {
  save: () => ({
    html: logMarkup().html, messages, sentMode, sessions, spent, allowed: [...allowed],
    outside: [...allowedOutside].map(([who, set]) => [who, [...set]]),
    open: document.body.classList.contains('claude-open'), input: input.value, pictures, waiting,
    run: run ? { id: run.id, agent: run.agent, text: run.text, mark: run.mark, planning: run.planning, started: run.started, reply: run.reply || '' } : null,
    gauges, chat: (flushChat(), { ...chat }),
  }),
  restore(s) {
    if (!s || typeof s !== 'object') return;
    log.innerHTML = typeof s.html === 'string' ? s.html : '';
    // Written before the chat had links.
    for (const el of log.querySelectorAll('.claude-text')) if (!el.querySelector('.claude-link')) linkPlaces(el);
    // Cards and buttons lost their listeners; a call that was waiting was answered when the page went.
    log.querySelectorAll('.claude-ask, .claude-plan').forEach((el) => el.remove());
    messages = Array.isArray(s.messages) ? s.messages : [];
    sentMode = s.sentMode ?? null;
    sessions = s.sessions && typeof s.sessions === 'object' ? s.sessions : {};
    spent = Number(s.spent) || 0;
    allowed = new Set(Array.isArray(s.allowed) ? s.allowed : []);
    for (const [who, list] of Array.isArray(s.outside) ? s.outside : []) allowedOutside.set(who, new Set(list));
    input.value = typeof s.input === 'string' ? s.input : '';
    pictures = Array.isArray(s.pictures) ? s.pictures.filter((p) => /^image\/(png|jpeg|gif|webp)$/.test(p?.type) && typeof p.data === 'string') : [];
    showPictures();
    waiting = (Array.isArray(s.waiting) ? s.waiting : []).filter((q) => typeof q?.text === 'string').map((q) => ({ text: q.text, ...(s.run?.id && typeof q.key === 'string' && { key: q.key, given: !!q.given }), images: Array.isArray(q.images) ? q.images.filter((p) => /^image\/(png|jpeg|gif|webp)$/.test(p?.type) && typeof p.data === 'string') : [] }));
    showWaiting();
    fitInput();
    showSpent();
    gauges = s.gauges && typeof s.gauges === 'object' ? s.gauges : {};
    showGauges();
    // The page before saved it as it went (flushChat), so this only follows on.
    chat = chatMeta(s.chat);
    if (s.open) toggleBackdoor(true);
    if (s.run?.id) adopt(s.run);
    // A run that ended with a reload leaves what waited for it to go now.
    else if (waiting.length) setTimeout(sendWaiting, 300);
    for (const row of log.querySelectorAll('.claude-tool.pending, .claude-tool.running, .claude-tool.asking')) {
      if (!s.run || row.dataset.run !== s.run.id) setRow(row, 'denied');
    }
    stick = true;
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
  },
});

// Follows a run that the page before this one started.
async function adopt(r) {
  const rows = [...log.querySelectorAll('[data-run]')].filter((el) => el.dataset.run === r.id);
  run = { ...r, adopted: true, block: null, rows: new Set(rows), tools: new Map(rows.filter((el) => el.dataset.toolId).map((el) => [el.dataset.toolId, el])) };
  const mine = run;
  busy = true;
  setBusy(true);
  const st = await backdoor()?.runState(r.id).catch(() => null);
  if (st?.running) return;   // it ends through onRunEnded
  endAdopted(mine, st?.result || { error: { kind: 'other', message: 'The run was lost while the page reloaded.' } });
}

function endAdopted(mine, res) {
  if (!finishRun(mine, res)) return;
  busy = false;
  setBusy(false);
  keepChat();
  if (res?.reload) reloadKeepingWork();
  else sendWaiting();
}

backdoor()?.onRunEnded((id, res) => { if (run?.adopted && run.id === id) endAdopted(run, res); else if (run?.id === id) lastEvent(id); });

// Shows what went wrong with a run, and how to put it right.
function runError(err, a, text) {
  const say = (md) => { add('claude-error').innerHTML = markdown(md); };
  switch (err.kind) {
    case 'stopped': add('claude-note').textContent = 'Stopped.'; break;
    case 'resume': add('claude-note').textContent = `${a.name} no longer has this chat's session, so a new one starts with what was said here.`; break;
    case 'missing': say(`${a.name} wasn't found on this computer. ${HOW_TO_GET[a.id].replace(/(npm i -g \S+|https:\S+)/, '`$1`')}, then send the prompt again.`); showView('auto'); break;
    case 'auth': {
      if (SIGNS[a.id] && backdoor()?.signIn) {
        const el = add('claude-plan', `<span>${SIGNS[a.id]} isn't signed in.</span><button class="default">Sign In and Try Again</button>`);
        el.querySelector('button').addEventListener('click', async () => {
          if (busy || !(await signInTo(a.id)) || busy || !el.isConnected) return;
          el.remove();
          send(text, { agent: a.id, again: true });
        });
        checkSignIn();
        break;
      }
      say(`${a.name} isn't signed in. Run \`${SIGN_IN[a.id]}\` once in a terminal and sign in there, then send the prompt again. ${NAME} never handles the sign-in itself.`);
      break;
    }
    case 'off': {
      // The door must be open for the agent to reach our tools.
      const el = add('claude-plan', `<span>The Agent Backdoor is off, so ${esc(a.name)} can't reach ${NAME}.</span><button class="default">Turn it on and try again</button>`);
      el.querySelector('button').addEventListener('click', async () => {
        if (busy) return;
        el.remove();
        await backdoor()?.setOn(true);
        if (view === 'connect') renderConnect();
        send(text, { agent: a.id, again: true });
      });
      break;
    }
    default: say(err.message || 'Something went wrong.'); offerOutside(`${a.name}: ${err.message || 'it stopped with an error'}`);
  }
}
// What an agent that is no part of the app could put right.
function offerOutside(problem) {
  if (!backdoor()?.outsideHelp) return;
  const el = add('claude-plan', '<span>An agent outside the app can fix this: Claude, ChatGPT, whichever you have.</span><button title="Copies what it needs to know, to paste into it">Copy the Details</button>');
  el.querySelector('button').addEventListener('click', async (e) => { await copyText(await backdoor().outsideHelp(problem)); e.target.textContent = 'Copied'; });
}

// ---------- the API loop ----------

function noteForTurn() {
  const notes = [];
  if (sentMode !== settings.mode) {
    notes.push(MODE_NOTES[settings.mode]);
    sentMode = settings.mode;
  }
  notes.push(contextNote());
  messages.push({ role: 'system', content: notes.join('\n') });
}

async function request() {
  requestId = crypto.randomUUID();
  streams.set(requestId, { blocks: new Map() });
  try {
    const res = await window.bridge.claude.send(requestId, {
      model: settings.model,
      effort: settings.effort,
      system: GUIDE,
      tools: toolDefinitions(),
      messages,
    });
    if (res?.ended) await untilLast(requestId);
    return res;
  } finally {
    streams.delete(requestId);
    requestId = null;
  }
}

async function sendToApi(text, images = []) {
  const row = add('claude-user');
  row.textContent = text;
  showSent(row, images);
  stick = true;
  scrollDown();
  messages.push({ role: 'user', content: images.length
    ? [...images.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.type, data: p.data } })), { type: 'text', text: `${text}${picturesNote(images)}` }]
    : text });
  noteForTurn();
  beginRun();
  const planning = settings.mode === 'plan';
  let reply = '', error = '';
  try {
    for (;;) {
      const res = await request();
      if (res.error) {
        // A system message must be last or answered; this one won't be.
        while (messages.at(-1)?.role === 'system') { messages.pop(); sentMode = null; }
        if (res.error.kind !== 'aborted') { add('claude-error').textContent = res.error.message; error = res.error.message; }
        if (res.error.kind === 'auth' || res.error.kind === 'model') { showView('setup'); } else if (res.error.kind === 'network') offerOutside(res.error.message);
        break;
      }
      const msg = res.message;
      messages.push({ role: 'assistant', content: msg.content });
      const said = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
      if (said.trim()) reply = said;
      if (msg.usage) { charge(msg.model || settings.model, msg.usage); noteUsage('api', apiUsage(msg.usage)); } else if (msg.used) { gauges.api = null; noteUsage('api', { context: msg.used.context }); }
      if (msg.stop_reason === 'refusal') {
        add('claude-error').textContent = `${service.name} declined to carry on with this.`;
        break;
      }
      const uses = msg.content.filter((b) => b.type === 'tool_use');
      if (msg.stop_reason === 'max_tokens') {
        // A call cut off mid-way can't be trusted; answer each one so the history stays whole.
        messages.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: 'The reply was cut off before this call was complete.', is_error: true })) });
        add('claude-error').textContent = 'The reply hit its length limit.';
        if (!uses.length) messages.pop();
        break;
      }
      if (msg.stop_reason !== 'tool_use' || !uses.length) {
        if (planning && settings.mode === 'plan') offerPlan();
        break;
      }
      // Rows were made while streaming, in order; match them up.
      const rows = [...log.querySelectorAll('.claude-tool.pending:not(.own)')];
      const results = [];
      for (let i = 0; i < uses.length; i++) {
        const row = rows[i] || toolRow(uses[i].name);
        results.push(await handle(uses[i], row));
      }
      messages.push({ role: 'user', content: stopped ? results : [...results, ...contextBlocks()] });
      if (stopped) break;
      if (sentMode !== settings.mode) {
        messages.push({ role: 'system', content: MODE_NOTES[settings.mode] });
        sentMode = settings.mode;
      }
    }
  } catch (err) {
    while (messages.at(-1)?.role === 'system') { messages.pop(); sentMode = null; }
    add('claude-error').textContent = String(err?.message || err);
    error = String(err?.message || err);
  } finally {
    endRun();
    for (const row of log.querySelectorAll('.claude-tool.pending:not(.own)')) setRow(row, 'denied');
  }
  keepForNext();
  emit('reply', { text: reply, error, stopped });
}

// ---------- sending ----------

// again: the same prompt once more, to the agent it went to (not shown twice).
async function send(text, { agent = settings.agent, again = false, images = [] } = {}) {
  if (busy || !text.trim()) return;
  busy = true;
  stopped = false;
  setBusy(true);
  if (!chat.title) Object.assign(chat, { title: text.replace(/\s+/g, ' ').trim().slice(0, 120), created: Date.now() });
  chat.id ||= newChatId();
  if (!chat.agents.includes(agent)) chat.agents = [...chat.agents, agent];
  try {
    // Kept as soon as the prompt is in the log, and again when it is answered.
    const going = agent === 'api' ? sendToApi(text, images) : sendToAgent(text, agent, { again, images });
    keepChat();
    await going;
  } finally {
    busy = false;
    setBusy(false);
    keepChat();
  }
  if (reloadAfter) {
    reloadAfter = false;
    reloadKeepingWork();
    return;
  }
  sendWaiting();
}

// After a plan, buttons to carry it out.
function offerPlan() {
  const el = add('claude-plan', '<button class="default" data-m="auto">Carry it out (Auto)</button><button data-m="manual">Step by step (Manual)</button>');
  el.addEventListener('click', (e) => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (!m || busy) return;
    el.remove();
    setMode(m);
    send('Go ahead with the plan.');
  });
}

function stop() {
  stopped = true;
  if (waiting.length) showWaiting();
  takeBack('panel');
  if (requestId) window.bridge.claude.cancel(requestId);
  if (run) {
    takeBack(run.id);
    stoppedRuns.add(run.id);
    backdoor()?.stop(run.id);
  }
  // What it already has the app doing ends too, not only the agent.
  if (!elsewhere) stopWork();
}

// Ends what agents have the page doing: the tool under way, the file it is
// opening, and scripts left running.
function stopWork() {
  if (atWork()) {
    halt();
    loading.cancel();
  }
  stopScripts();
  drawStopAll();
  wake();
}

// Stop Backdoor Processes, the button under the prompt box: every agent, run
// and job, whoever started it, the ones this panel has lost track of included.
const stopAllButton = $('claude-stop-all');
const going = () => busy || atWork() || scriptsRunning() > 0;
function stopAll() {
  stopAllButton.disabled = true;
  stopAllButton.textContent = 'Stopping…';
  stop();
  for (const [id, job] of calls) { job.gone = true; asks.get(id)?.settle('gone'); }
  backdoor()?.stopAll?.();
  stopWork();
}
function drawStopAll() {
  const on = going();
  // A quick call from an agent elsewhere doesn't make it come and go.
  if (on && !busy && stopAllButton.hidden) {
    clearTimeout(stopAllButton.wait);
    stopAllButton.wait = setTimeout(() => { stopAllButton.hidden = !going(); }, 600);
    return;
  }
  stopAllButton.hidden = !on;
  if (!on) { stopAllButton.disabled = false; stopAllButton.textContent = 'Stop Backdoor Processes'; }
}
stopAllButton.addEventListener('click', stopAll);
// Nor do prompts waiting their turn go, as after Stop.
onStopAll(() => { stopped = true; if (going()) stopAll(); else backdoor()?.stopAll?.(); });
onWork(drawStopAll);

// Turned off in the Tools Library: everything agents are doing ends, the panel
// closes, and the server agents elsewhere reach us by stops; it is started
// again with the panel if it was on.
const SERVER_WAS_ON = `${ID}.backdoor-server`;
let wasOff = false;
async function followOff() {
  const off = agentOff();
  if (off === wasOff) return;
  wasOff = off;
  try {
    if (off) {
      if (going()) stopAll(); else backdoor()?.stopAll?.();
      toggleBackdoor(false);
      if ((await backdoor()?.status())?.on) { localStorage.setItem(SERVER_WAS_ON, '1'); await backdoor().setOn(false); }
    } else if (localStorage.getItem(SERVER_WAS_ON)) {
      localStorage.removeItem(SERVER_WAS_ON);
      await backdoor()?.setOn(true);
    }
  } catch (err) { console.error(err); }
}
onOff(followOff);
followOff();
// "stop" typed or said while something is going means stop, not a prompt that
// waits its turn until it has finished.
const STOP_WORDS = /^\s*(?:please\s+)?(?:stop|cancel|abort|halt)(?:\s+(?:it|that|this|now|please|everything|all))*[\s.!]*$/i;

// ---------- working ----------

// While an agent works, a line over the prompt box says so, as Claude Code's
// does: a turning star, a verb that changes now and then, the time since the
// prompt, and what it is doing, since thinking and a file being written show
// nowhere else until they are done.
const VERBS = [
  'Discombobulating', 'Pondering', 'Noodling', 'Percolating', 'Mulling', 'Ruminating', 'Concocting', 'Tinkering',
  'Finagling', 'Cogitating', 'Brewing', 'Scheming', 'Whittling', 'Marinating', 'Conjuring', 'Fiddling',
  'Untangling', 'Wrangling', 'Simmering', 'Doodling', 'Kerfuffling', 'Puzzling', 'Crystallising', 'Burnishing',
  'Spelunking', 'Jiggering', 'Moseying', 'Hatching', 'Sculpting', 'Bamboozling', 'Contemplating', 'Rummaging',
];
const SPIN = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const working = { el: $('claude-working'), timer: 0, start: 0, verb: '', changed: 0, frame: 0, what: '' };
const pick = () => { let v; do v = VERBS[Math.floor(Math.random() * VERBS.length)]; while (v === working.verb); return v; };
function drawWorking() {
  const w = working, now = Date.now();
  if (now - w.changed > 6000) { w.verb = pick(); w.changed = now; }
  const secs = Math.floor((now - w.start) / 1000);
  w.el.querySelector('.spin').textContent = SPIN[paused() ? 0 : w.frame++ % SPIN.length];
  if (paused()) { w.el.querySelector('.verb').textContent = 'Paused'; w.el.querySelector('.what').textContent = ''; return; }
  w.el.querySelector('.verb').textContent = `${w.verb}… ${secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`}`;
  w.el.querySelector('.what').textContent = w.what ? `· ${w.what}` : '';
}
function startWorking(since = Date.now()) {
  clearInterval(working.timer);
  Object.assign(working, { start: since, verb: VERBS[0], changed: Date.now(), what: 'starting' });
  working.el.hidden = false;
  drawWorking();
  working.timer = setInterval(drawWorking, 120);
}
function stopWorking() {
  clearInterval(working.timer);
  working.el.hidden = true;
}
// What it is doing now: '' for nothing in particular.
function doing(what) {
  working.what = what;
  if (!working.el.hidden) drawWorking();
}
const kilo = (n) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
// An activity from a run (agent-run.js), in words.
function activityText(ev) {
  if (ev.what === 'thinking') return 'thinking';
  if (ev.what === 'writing') return '';
  if (ev.what === 'waiting') return '';
  if (ev.what === 'tool') {
    const name = String(ev.name || 'a tool').replace(/_/g, ' ');
    return `${name}${ev.on ? ` ${ev.on}` : ''}${ev.size > 400 ? ` · ${kilo(ev.size)} characters` : ''}`;
  }
  return '';
}

function setBusy(on) {
  if (on) { if (working.el.hidden) startWorking(run?.started); } else stopWorking();
  $('claude-send').hidden = on;
  $('claude-stop').hidden = !on;
  drawStopAll();
  $('claude-new').disabled = on;
  if (waiting.length) showWaiting();
  agentPick.classList.toggle('busy', on);
  if (!historyMenu.hidden) drawHistory();
}

// ---------- pictures pasted or dropped into the prompt box ----------
// They go with the next prompt: in the message itself to Claude Code and the
// API, as --image files to Codex (electron/agent-run.js). Large ones are made
// smaller first, as the models see no more than about 2000 pixels anyway.

const MAX_PICTURES = 8, MAX_SIDE = 2000, MAX_BYTES = 4.5 * 1024 * 1024;
let pictures = [];   // [{ type, data (base64) }]
const strip = document.createElement('div');
strip.id = 'claude-pictures';
strip.hidden = true;
input.before(strip);

const dataUrl = (p) => `data:${p.type};base64,${p.data}`;
const asBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

async function prepare(file) {
  const kept = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (kept && scale === 1 && file.size <= MAX_BYTES) { bitmap.close(); return { type: file.type, data: await asBase64(file) }; }
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let blob = await canvas.convertToBlob({ type: 'image/png' });
  if (blob.size > MAX_BYTES) blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return { type: blob.type, data: await asBase64(blob) };
}

async function addPictures(files) {
  const images = files.filter((f) => f.type.startsWith('image/'));
  if (!images.length) return false;
  for (const f of images) {
    if (pictures.length >= MAX_PICTURES) { flash(`At most ${MAX_PICTURES} pictures go with a prompt.`); break; }
    try { pictures.push(await prepare(f)); } catch (err) { console.warn('Could not read a pasted picture:', err); flash('That picture couldn\'t be read.'); }
  }
  showPictures();
  input.focus();
  return true;
}

function showPictures() {
  strip.replaceChildren(...pictures.map((p, i) => {
    const box = document.createElement('span');
    box.className = 'claude-picture';
    const img = document.createElement('img');
    img.src = dataUrl(p);
    img.alt = `Picture ${i + 1}`;
    const x = document.createElement('button');
    x.type = 'button';
    x.title = 'Remove';
    x.textContent = '×';
    x.addEventListener('click', () => { pictures.splice(i, 1); showPictures(); input.focus(); });
    box.append(img, x);
    return box;
  }));
  strip.hidden = !pictures.length;
}

// The pictures shown under a prompt in the chat.
function showSent(row, images) {
  if (!images?.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'claude-sent-pictures';
  for (const p of images) {
    const img = document.createElement('img');
    img.src = dataUrl(p);
    img.alt = `Picture ${p.n ||= nextPicture()}`;
    wrap.append(img);
  }
  row.append(wrap);
}

// Pictures given in this chat are numbered (kept as each one's alt text), so
// an agent can name one to save it into an extension (save_picture).
const givenPictures = () => [...log.querySelectorAll('.claude-sent-pictures img')].map((img, i) => ({ img, n: Number(/^Picture (\d+)$/.exec(img.alt)?.[1]) || i + 1 }));
const nextPicture = () => 1 + Math.max(0, ...givenPictures().map((g) => g.n), ...waiting.flatMap((q) => q.images.map((p) => p.n || 0)));
function picturesNote(images) {
  if (!images?.length) return '';
  for (const p of images) p.n ||= nextPicture();
  return `\n\n(With this: ${images.map((p) => `picture ${p.n}`).join(', ')} of this chat.)`;
}
// The data URL of picture n of this chat, or the latest.
export function givenPicture(n) {
  const all = givenPictures(), g = n ? all.find((x) => x.n === n) : all.at(-1);
  if (!g) throw new Error(all.length ? `There is no picture ${n} in this chat; there are ${all.map((x) => x.n).join(', ')}.` : 'The user has given no picture in this chat. Ask them to paste or drop it into the prompt box, or to place it in the document (then name it as object).');
  return g.img.src;
}

input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.some((f) => f.type.startsWith('image/'))) return;
  e.preventDefault();
  addPictures(files);
});
const box = input.closest('.claude-box');
box.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); box.classList.add('dropping'); });
box.addEventListener('dragleave', () => box.classList.remove('dropping'));
box.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();   // not placed on the canvas too
  box.classList.remove('dropping');
  addPictures([...(e.dataTransfer?.files || [])]);
});

// ---------- input ----------

function submit() {
  const text = input.value;
  if (!text.trim() && !pictures.length) return;
  const images = pictures;
  pictures = [];
  showPictures();
  input.value = '';
  fitInput();
  const prompt = text.trim() ? text : 'Here is a picture.';
  emit('prompt', prompt);
  sendOrWait(prompt, images);
}

// At once, or in its turn: after the prompt being answered, and after a file
// that is loading, since an agent can do nothing in the app until it has.
function sendOrWait(text, images) {
  if (going() && !images?.length && STOP_WORDS.test(text)) { stopAll(); return; }
  if (!busy && !loading.busy() && !paused()) { send(text, { images }); return; }
  if (!busy) stopped = false;
  enqueue(text, images);
  if (paused()) sayPaused();
}
loading.onIdle(() => setTimeout(sendWaiting, 300));
onPause(() => { if (!paused()) setTimeout(sendWaiting, 300); });

// While processes are paused the panel says so, with Resume, and blinks when
// something in it is pressed: nothing it is asked to do goes on until then.
const pausedBox = $('claude-paused');
const showPaused = () => { pausedBox.hidden = !paused(); };
function sayPaused() { pausedBox.classList.remove('blink'); void pausedBox.offsetWidth; pausedBox.classList.add('blink'); }
onPause(showPaused); showPaused();
pausedBox.querySelector('button').addEventListener('click', () => { if (paused()) togglePause(); });
$('claude').addEventListener('click', (e) => { if (paused() && !pausedBox.contains(e.target)) sayPaused(); });
alsoGoing(() => scriptsRunning() > 0);

// ---------- prompts sent while an agent works or a file loads ----------
// As in Claude Code: they wait over the prompt box, and when the run ends
// they go together as the next prompt. Clicking one takes it back to edit.

let waiting = [];   // [{ text, images, key, given }]; key: sent for context, given: its program has it
const waitList = document.createElement('div');
waitList.id = 'claude-queued';
waitList.hidden = true;
document.querySelector('#claude-chat .claude-foot').before(waitList);

function enqueue(text, images) {
  waiting.push({ text, images });
  showWaiting();
}

// Send for Context: a waiting message goes to the agent at work now, to take
// into account and carry on. Claude Code breaks off its thought for it (passOn);
// the API, Codex and an old Claude Code get it with the next tool's answer
// (contextBlocks). It moves into the chat once the agent has it, and if the
// agent finishes first it goes next, as it would have.
function sendForContext(q) {
  if (!busy || stopped) return;
  q.key = crypto.randomUUID();
  q.given = false;
  showWaiting();
  passOn();
}
async function passOn() {
  const mine = run, bd = backdoor();
  if (mine?.agent !== 'claude' || !bd?.say || stopped) return;
  for (const q of waiting.filter((w) => w.key && !w.given && !w.trying)) {
    q.trying = true;
    const ok = await bd.say(mine.id, { key: q.key, text: `${q.text}${picturesNote(q.images)}`, images: q.images.map(({ type, data }) => ({ type, data })) }).catch(() => false);
    q.trying = false;
    if (ok) q.given = true;
  }
}
function heard(key) {
  const i = waiting.findIndex((q) => q.key === key);
  if (i < 0) return;
  const [q] = waiting.splice(i, 1);
  showWaiting();
  if (run) run.block = null;
  const row = add('claude-user');
  row.textContent = q.text;
  showSent(row, q.images);
  scrollDown();
  keepChat();
}
function contextBlocks() {
  const out = [];
  for (const q of waiting.filter((w) => w.key && !w.given && !w.trying)) {
    out.push({ type: 'text', text: `The user sent this from the panel while you work. Take it into account and carry on:\n\n${q.text}${picturesNote(q.images)}` },
      ...q.images.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.type, data: p.data } })));
    heard(q.key);
  }
  return out;
}
function keepForNext() {
  for (const q of waiting) { delete q.key; delete q.given; }
  if (waiting.length) showWaiting();
}

function showWaiting() {
  waitList.replaceChildren(...waiting.map((q, i) => {
    const row = document.createElement('div');
    row.className = `claude-queued${q.key ? ' sent' : ''}`;
    const words = document.createElement('button');
    words.type = 'button';
    words.className = 'words';
    words.title = q.key ? '' : 'Edit';
    words.disabled = !!q.key;
    words.textContent = q.text + (q.images.length ? ` (+${q.images.length} picture${q.images.length === 1 ? '' : 's'})` : '');
    words.addEventListener('click', () => {
      const [q2] = waiting.splice(i, 1);
      input.value = input.value.trim() ? `${q2.text}\n\n${input.value}` : q2.text;
      pictures = [...q2.images, ...pictures].slice(0, MAX_PICTURES);
      showPictures();
      showWaiting();
      fitInput();
      input.focus();
    });
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'x';
    x.title = 'Remove';
    x.textContent = '×';
    x.addEventListener('click', () => { waiting.splice(i, 1); showWaiting(); });
    const now = document.createElement('button');
    now.type = 'button';
    now.className = 'now';
    now.textContent = 'Send for Context';
    now.addEventListener('click', () => sendForContext(q));
    row.append(words, ...(q.key ? [] : [...(busy && !stopped ? [now] : []), x]));
    return row;
  }));
  waitList.hidden = !waiting.length;
}

// Once nothing runs, what waited goes as one prompt. Not after Stop: the
// user stopped for a reason, so it stays to be sent or removed.
function sendWaiting() {
  if (busy || stopped || !waiting.length || loading.busy() || paused()) return;
  const all = waiting;
  waiting = [];
  showWaiting();
  send(all.map((q) => q.text).join('\n\n'), { images: all.flatMap((q) => q.images).slice(0, MAX_PICTURES) });
}

function fitInput() {
  if (!input.offsetParent) return;   // hidden: measured when it opens
  input.style.height = 'auto';
  input.style.height = `${Math.min(200, input.scrollHeight)}px`;
}

input.addEventListener('input', fitInput);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  if (e.key === 'Escape' && busy) { e.preventDefault(); stop(); }
});
$('claude-send').addEventListener('click', submit);
$('claude-stop').addEventListener('click', stop);
$('claude-new').addEventListener('click', async () => {
  if (busy) return;
  closeHistory();
  await flushChat();
  if (busy) return;
  clearChat();
  input.focus();
});

// An empty chat: the one before is already kept.
function clearChat() {
  chat = chatMeta(null);
  messages = [];
  sentMode = null;
  sessions = {};
  allowed = new Set();
  allowedOutside.clear();
  spent = 0;
  showSpent();
  gauges = {};
  showGauges();
  forgetNames();
  log.replaceChildren();
}

// ---------- past conversations ----------
// As Claude Code's in VS Code: every chat that had a prompt is kept in the
// user data folder (electron/chats.js), and the clock in the header lists
// them to open one again. An opened chat carries on: Claude Code and Codex
// resume their sessions, and the API route its messages. Permissions given
// "for this chat" are not kept: a chat opened again asks afresh.

const chats = () => window.bridge?.chats || null;
const CHAT_ID = /^[0-9a-z]{8,12}-[0-9a-f]{12}$/;
const CHAT_AGENTS = AGENTS.map((a) => a.id);
// Made here when the first prompt goes, so a reload straight after carries
// the same id across; electron/chats.js checks it against the same pattern.
const newChatId = () => `${Date.now().toString(36)}-${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

// This chat as it is kept: its file's id (null until a prompt is sent), the first
// prompt as its title, when it began and the agents it went to.
function chatMeta(v) {
  const c = v && typeof v === 'object' ? v : {};
  return {
    id: typeof c.id === 'string' && CHAT_ID.test(c.id) ? c.id : null,
    title: typeof c.title === 'string' ? c.title.slice(0, 200) : '',
    created: Number.isFinite(c.created) ? c.created : 0,
    agents: Array.isArray(c.agents) ? c.agents.filter((a) => CHAT_AGENTS.includes(a)) : [],
  };
}
let chat = chatMeta(null);

// Saved shortly after it changes (a prompt sent, an answer finished), wait
// ms later at most (an earlier save that is due takes this change too), one
// save at a time. What is saved is taken when its turn comes, so saves that
// pile up behind a slow one become one.
const KEEP_MAX = 24 * 1024 * 1024;
let saveTimer = 0, saveDue = 0, saveQueued = false;
let saving = Promise.resolve();

function keepChat(now = false, wait = 700) {
  if (!chat.title || !chats()) { clearTimeout(saveTimer); saveTimer = 0; return saving; }
  if (!now) {
    const due = Date.now() + wait;
    if (saveTimer && saveDue <= due) return saving;
    clearTimeout(saveTimer);
    saveDue = due;
    saveTimer = setTimeout(() => keepChat(true), wait);
    return saving;
  }
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (saveQueued) return saving;
  saveQueued = true;
  saving = saving.then(async () => {
    saveQueued = false;
    if (!chat.title || !chats()) return;
    const mine = chat, body = chatOnDisk();
    try {
      const r = await chats().save(mine.id, { title: mine.title, agents: mine.agents, created: mine.created, chat: body });
      if (!r?.id) console.warn('Could not keep the chat:', r?.error);
    } catch (err) {
      console.warn('Could not keep the chat:', err);
    }
  });
  return saving;
}
// A save that is waiting goes now; resolves once everything is written.
const flushChat = () => (saveTimer ? keepChat(true) : saving);

// A message's length as JSON, remembered: the API route's history only
// grows, and its pictures make it long.
const messageJson = new WeakMap();
function messagesLength() {
  let n = 2 + Math.max(0, messages.length - 1);
  for (const m of messages) {
    if (!messageJson.has(m)) messageJson.set(m, JSON.stringify(m).length);
    n += messageJson.get(m);
  }
  return n;
}

// The chat as it goes to disk: what a reload keeps of it, less what belongs
// to the moment (cards waiting for an answer, the run, the prompt box). If
// it is too big, the pictures stay behind.
function chatOnDisk() {
  const { html, json } = logMarkup();
  const body = { html, messages, sentMode, sessions, spent, gauges };
  // As long as JSON.stringify(body), without writing the megabytes out again.
  const size = json + messagesLength() + JSON.stringify({ ...body, html: '', messages: [] }).length - 2;
  if (size <= KEEP_MAX) return body;
  const copy = log.cloneNode(true);
  copy.querySelectorAll('.claude-ask, .claude-plan, img').forEach((el) => el.remove());
  const LEFT = { type: 'text', text: '(A picture, left out when the chat was kept.)' };
  const without = (blocks) => blocks.map((b) => (b?.type === 'image' ? LEFT
    : b?.type === 'tool_result' && Array.isArray(b.content) ? { ...b, content: without(b.content) } : b));
  return { ...body, html: copy.innerHTML, messages: messages.map((m) => (Array.isArray(m.content) ? { ...m, content: without(m.content) } : m)) };
}

// A log read from disk is untrusted HTML: only the tags and attributes the
// log is made of are kept, and pictures only as data URLs.
const LOG_TAGS = new Set(['DIV', 'SPAN', 'P', 'PRE', 'CODE', 'B', 'I', 'EM', 'UL', 'OL', 'LI', 'H4', 'DETAILS', 'SUMMARY', 'BUTTON', 'IMG', 'BR', 'A']);
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
function cleanLog(html) {
  // Parsed as a document of its own, nothing in it runs or loads.
  const body = new DOMParser().parseFromString(`<!DOCTYPE html><body>${typeof html === 'string' ? html : ''}`, 'text/html').body;
  const clean = (el, top) => {
    for (const child of [...el.children]) {
      const cls = child.getAttribute('class') || '';
      if (!LOG_TAGS.has(child.tagName) || (top && !(child.tagName === 'DIV' && /^claude-/.test(cls)))
        || (child.tagName === 'BUTTON' && cls !== 'claude-tool-head')) {
        child.remove();
        continue;
      }
      for (const { name, value } of [...child.attributes]) {
        const keep = (name === 'class' && /^[\w -]*$/.test(value)) || name === 'hidden' || (name === 'open' && child.tagName === 'DETAILS')
          || (child.tagName === 'A' && ((name === 'data-go' && /^(page:\d{1,4}(:\d{1,4})?|id:[\w:.-]{1,80})$/.test(value)) || (name === 'data-doc' && value.length < 600) || (name === 'role' && value === 'link') || (name === 'tabindex' && value === '0')))
          || (child.tagName === 'IMG' && ((name === 'src' && PICTURE.test(value)) || name === 'alt'));
        if (!keep) child.removeAttribute(name);
      }
      if (child.tagName === 'IMG' && !child.hasAttribute('src')) { child.remove(); continue; }
      clean(child, false);
    }
  };
  clean(body, true);
  return [...body.childNodes].map((n) => document.adoptNode(n));
}

// The API route's history as read from disk. A chat kept mid-request may end
// on a system note or on calls that were never answered; the API takes
// neither, so they are put right.
function cleanMessages(list) {
  const out = (Array.isArray(list) ? list : []).filter((m) => m && ['user', 'assistant', 'system'].includes(m.role)
    && (typeof m.content === 'string' || (Array.isArray(m.content) && m.content.every((b) => b && typeof b === 'object' && typeof b.type === 'string'))));
  while (out.at(-1)?.role === 'system') out.pop();
  const last = out.at(-1);
  const unanswered = last?.role === 'assistant' && Array.isArray(last.content) ? last.content.filter((b) => b.type === 'tool_use') : [];
  if (unanswered.length) out.push({ role: 'user', content: unanswered.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: 'This never ran: the chat was closed first.', is_error: true })) });
  return out;
}

function cleanSessions(v) {
  const out = {};
  for (const a of ['claude', 'codex']) if (typeof v?.[a] === 'string' && /^[\w.-]{1,100}$/.test(v[a])) out[a] = v[a];
  return out;
}

function cleanGauges(v) {
  const out = {};
  for (const a of CHAT_AGENTS) {
    const g = v?.[a];
    if (!g || typeof g !== 'object') continue;
    const n = (x) => (Number.isFinite(x) && x >= 0 ? x : 0);
    out[a] = { used: n(g.used), window: n(g.window), at: n(g.at), ttl: n(g.ttl) };
  }
  return out;
}

// Opens a kept chat in the panel in place of this one, which is kept first.
// Never while an agent works: its run belongs to the chat it started in.
async function openChat(id) {
  if (busy) return;
  if (id === chat.id) { closeHistory(); return; }
  await flushChat();
  const c = await chats()?.load(id).catch(() => null);
  if (busy) return;
  if (!c || !c.chat) { flash('That conversation couldn\'t be opened.'); showHistory(); return; }
  clearChat();
  const b = c.chat;
  chat = chatMeta({ id: c.id, title: c.title, created: c.created, agents: c.agents });
  log.replaceChildren(...cleanLog(b.html));
  log.querySelectorAll('.claude-ask, .claude-plan').forEach((el) => el.remove());
  for (const row of log.querySelectorAll('.claude-tool.pending, .claude-tool.running, .claude-tool.asking')) setRow(row, 'denied');
  messages = cleanMessages(b.messages);
  sentMode = MODES.some((m) => m.id === b.sentMode) ? b.sentMode : null;
  sessions = cleanSessions(b.sessions);
  spent = Number.isFinite(b.spent) && b.spent > 0 ? b.spent : 0;
  showSpent();
  gauges = cleanGauges(b.gauges);
  showGauges();
  closeHistory();
  stick = true;
  requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
}

async function deleteChat(id) {
  const c = past.find((x) => x.id === id);
  if (!c || (busy && id === chat.id)) return;
  if (!await confirm(`Delete "${c.title}"?`, { ok: 'Delete' })) { showHistory(); return; }
  if (id === chat.id) {
    if (busy) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    await saving;
    clearChat();
  }
  await chats()?.remove(id);
  showHistory();
}

// The list: a search box, then the chats newest first.
const historyButton = $('claude-history');
const historyMenu = $('claude-history-menu');
const historySearch = $('claude-history-search');
const historyList = $('claude-history-list');
let past = [];

// "Now", "5 min", "2 h", "Yesterday", "3 Dec", "3 Dec 2025".
function ago(t) {
  const now = new Date(), secs = (now - t) / 1000;
  if (secs < 60) return 'Now';
  if (secs < 3600) return `${Math.floor(secs / 60)} min`;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= today) return `${Math.floor(secs / 3600)} h`;
  if (t >= today - 86400000) return 'Yesterday';
  const d = new Date(t);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}

async function showHistory() {
  historyMenu.hidden = false;
  historyButton.classList.add('active');
  past = (await chats()?.list().catch(() => [])) || [];
  drawHistory();
}

function closeHistory() {
  historyMenu.hidden = true;
  historyButton.classList.remove('active');
}

function drawHistory() {
  const q = historySearch.value.trim().toLowerCase();
  const shown = past.filter((c) => !q || c.title.toLowerCase().includes(q));
  historyList.innerHTML = (busy ? '<div class="claude-menu-head"><span>The agent is working</span></div>' : '')
    + (shown.length ? shown.map((c) => {
      const current = c.id === chat.id;
      return `<div class="claude-past${current ? ' current' : ''}"><button class="open" data-open="${esc(c.id)}" title="${esc(c.title)}"${busy && !current ? ' disabled' : ''}><span>${esc(c.title)}</span><small>${esc(ago(c.updated))}</small></button><button class="x" data-delete="${esc(c.id)}" title="Delete"${busy && current ? ' disabled' : ''}>×</button></div>`;
    }).join('') : `<p class="claude-past-none">${past.length ? 'No matches' : 'No past conversations'}</p>`);
}

historyButton.addEventListener('click', () => {
  if (!historyMenu.hidden) { closeHistory(); return; }
  modeMenu.hidden = true;
  modelMenu.hidden = true;
  historySearch.value = '';
  showHistory();
  historySearch.focus();
});
historySearch.addEventListener('input', drawHistory);
historySearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeHistory(); input.focus(); }
  if (e.key === 'Enter') historyList.querySelector('[data-open]:not(:disabled)')?.click();
});
historyList.addEventListener('click', (e) => {
  const del = e.target.closest('[data-delete]'), open = e.target.closest('[data-open]');
  if (del) deleteChat(del.dataset.delete);
  else if (open && !open.disabled) openChat(open.dataset.open);
});
document.addEventListener('pointerdown', (e) => {
  if (!historyMenu.hidden && !historyMenu.contains(e.target) && !historyButton.contains(e.target)) closeHistory();
});
