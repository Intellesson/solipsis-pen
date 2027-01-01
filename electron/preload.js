// Electron preload. File dialogs, file writes, the recent files,
// printing, menu commands, the Claude panel's requests, the Agent Backdoor (agents
// outside the app, through a local MCP server) and speech to text are the only bridge;
// contextIsolation stays on and no Node reaches the page.

const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

// Words for the spell checker (app/extensions/spelling): plain strings, short.
const spellWord = (w) => (typeof w === 'string' && w.length > 0 && w.length <= 100 ? w : null);

// ---------- interface and accessibility settings (app/js/prefs.js) ----------
// Applied here, before the page first paints, as custom properties on the
// root that styles.css reads. A font name is untrusted text: it only ever
// goes in as a quoted CSS string, with the default stack after it.

const UI_DEFAULT_FONT = '"Segoe UI", system-ui, sans-serif';
const uiFontName = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100).trim() : '');
const uiClamp = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

function applyUi(ui = {}) {
  const root = document.documentElement;
  if (!root) return;
  const name = uiFontName(ui.font);
  const family = name ? `"${name.replace(/[\\"]/g, '\\$&')}", ${UI_DEFAULT_FONT}` : '';
  if (family && CSS.supports('font-family', family)) root.style.setProperty('--ui-font', family);
  else root.style.removeProperty('--ui-font');
  root.style.setProperty('--ui-size', `${uiClamp(ui.size, 10, 20, 12)}px`);
  const spacing = uiClamp(ui.spacing, 0, 15, 0);
  root.style.setProperty('--ui-spacing', spacing ? `${spacing / 100}em` : 'normal');
  root.style.setProperty('--ui-track', `${spacing / 100}em`);
  root.style.setProperty('--ui-weight', String([400, 500, 600].includes(Number(ui.weight)) ? Number(ui.weight) : 400));
}

let uiStart = {};
try { uiStart = ipcRenderer.sendSync('prefs:ui-sync') || {}; } catch { /* defaults */ }
// The panel dock (app/js/dock.js), read before the page builds it.
let dockStart = {};
try { dockStart = ipcRenderer.sendSync('prefs:dock-sync') || {}; } catch { /* defaults */ }
if (document.documentElement) applyUi(uiStart);
else {
  // The root element doesn't exist yet: apply the moment the parser makes it.
  const wait = new MutationObserver(() => {
    if (!document.documentElement) return;
    wait.disconnect();
    applyUi(uiStart);
  });
  wait.observe(document, { childList: true });
}

contextBridge.exposeInMainWorld('bridge', {
  // The computer's free memory and this page's own, in bytes (app/js/memory.js).
  memory: async () => {
    const [own, all] = [await process.getProcessMemoryInfo(), process.getSystemMemoryInfo()];
    return { ours: own.private * 1024, free: all.free * 1024, total: all.total * 1024 };
  },
  // How hard the computer is working (electron/load.js), measured over half a second.
  load: () => ipcRenderer.invoke('load:measure'),
  // The Burn Ward (electron/burn-ward.js): show() covers the window and
  // resolves true once it has gone again, false if it couldn't be shown.
  burnWard: {
    show: () => ipcRenderer.invoke('burn-ward:show'),
    hide: () => ipcRenderer.send('burn-ward:hide'),
  },
  // purpose: 'open', 'place', 'data' (CSV or XML data sets) or 'chain' (a Document Chain file). Resolves { path, bytes } or null if cancelled.
  openFile: (purpose) => ipcRenderer.invoke('file:open', purpose),
  // Copy marks the system clipboard as ours; clipIsMine resolves whether it
  // still is. pasteEvent makes the page get a paste event, as Ctrl+V does.
  markClip: () => ipcRenderer.send('clip:mark'),
  clipIsMine: () => ipcRenderer.invoke('clip:mine'),
  pasteEvent: () => ipcRenderer.send('clip:paste'),
  // The file the app was started with, as openFile gives it, or null. Asked
  // again, the next file sent to this window since (onFilesWaiting).
  startFile: () => ipcRenderer.invoke('file:start'),
  // Called when a file opened while the app runs (double-clicked) is waiting for startFile.
  onFilesWaiting: (cb) => ipcRenderer.on('file:waiting', () => cb()),
  // A file dropped on the window, opened as openFile gives it, or null if it
  // isn't a file on disk. Only a dropped File has a path, so the page can't
  // name any other.
  openDropped: (file) => {
    let p = '';
    try { p = webUtils.getPathForFile(file); } catch { /* not a dropped file */ }
    return p ? ipcRenderer.invoke('file:open-dropped', p) : Promise.resolve(null);
  },
  // A dropped file to open later (a tab that loads when brought to the
  // front): resolves its path, or null.
  laterDropped: (file) => {
    let p = '';
    try { p = webUtils.getPathForFile(file); } catch { /* not a dropped file */ }
    return p ? ipcRenderer.invoke('file:later-dropped', p) : Promise.resolve(null);
  },
  // Reads again a file chosen this run (or on the recent list), as openFile
  // gives it; { missing: true } if it has gone.
  reopen: (path) => ipcRenderer.invoke('file:reopen', path),
  // Tabs put away with unsaved changes (app/js/tabs.js), in pieces:
  // write(key, text) adds one, read(key, n) gives piece n (undefined past the
  // last, null unless it is what this run wrote), drop(key).
  tabStore: {
    write: (key, text) => ipcRenderer.invoke('tabstore:write', key, text),
    read: (key, n) => ipcRenderer.invoke('tabstore:read', key, n),
    drop: (key) => ipcRenderer.invoke('tabstore:drop', key),
  },
  // Document Chain files (app/extensions/document-chain). read(path): a chain
  // file opened as a file, { path, name, keep, pdf, members: [{ path,
  // missing, pages, first, last }] }, its documents readable from then on;
  // chooseSave(defaultPath): where a new one goes; write(path, chain);
  // status(paths): [{ path, ok, missing }]. pdfBegin(defaultPath) asks where a
  // chain's PDF goes ({ token, path } or null); each document's pages then go
  // through renderPdf with opts.part { token, index }; pdfEnd(token, { title,
  // author, layout }) puts them together, pdfCancel(token) drops them.
  chain: {
    read: (path) => ipcRenderer.invoke('chain:read', path),
    chooseSave: (defaultPath) => ipcRenderer.invoke('chain:choose-save', defaultPath),
    write: (path, chain) => ipcRenderer.invoke('chain:write', path, chain),
    saveBeside: (member, text, opts) => ipcRenderer.invoke('chain:save-beside', member, text, opts),
    status: (paths) => ipcRenderer.invoke('chain:status', paths),
    pdfBegin: (defaultPath) => ipcRenderer.invoke('chain:pdf-begin', defaultPath),
    pdfEnd: (token, opts) => ipcRenderer.invoke('chain:pdf-end', token, opts),
    pdfCancel: (token) => ipcRenderer.invoke('chain:pdf-cancel', token),
  },
  // A file's pages without opening it: { boards } or { count }, or null (peek.js).
  peekPages: (path) => ipcRenderer.invoke('file:peek-pages', path),
  // Copies an open document's file to an Originals folder beside it. Resolves the copy's path.
  backUp: (path) => ipcRenderer.invoke('file:back-up', path),
  // Recently opened files, newest first: [{ path, name, dir, opened, missing }].
  recentFiles: (beside) => ipcRenderer.invoke('recent:list', beside),
  // Opens a file from that list, as openFile gives it. Resolves
  // { missing: true } if it has gone.
  openRecent: (path) => ipcRenderer.invoke('recent:open', path),
  // Opens it in another window.
  openRecentWindow: (path) => ipcRenderer.invoke('recent:open-window', path),
  removeRecent: (path) => ipcRenderer.invoke('recent:remove', path),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),
  // The bytes of a picture linked from the file just opened, or null.
  readLinked: (path) => ipcRenderer.invoke('file:linked', path),
  // opts: { kind: 'doc' or a format's id, defaultPath, data } or, for
  // several files, { files: [{ suffix, data }] }. Resolves the path, or ''.
  saveAs: (opts) => ipcRenderer.invoke('file:save-as', opts),
  // Where the next save window's file goes, for an agent (save-place.js).
  // Resolves { file } or { why } not; '' as the path forgets it ({ made }: written or not).
  saveTo: (filePath) => ipcRenderer.invoke('save:to', filePath),
  // files: [{ name, data }], name relative ('2x/icon@2x.png'). Asks for a
  // folder and writes them there. Resolves the folder, or ''.
  exportToFolder: (files) => ipcRenderer.invoke('file:export-folder', files),
  // pages: [{ svg, width, height }]. Resolves the bytes of a PDF. opts adds
  // { boxes: [{ trim, bleed }], labels, info: { title, author }, layout }.
  renderPdf: (pages, opts) => ipcRenderer.invoke('export:pdf', pages, opts),
  // Opens a file exported in this session with whatever the system uses for it.
  showFile: (filePath) => ipcRenderer.invoke('file:show', filePath),
  // Only paths previously chosen in a dialog are writable. opts: { compress }.
  writeFile: (filePath, text, opts) => ipcRenderer.invoke('file:write', filePath, text, opts),
  canCompress: true,
  // Several documents saved together (app/extensions/super-saver). folder(source):
  // where a new file goes, beside the file it came from or the last folder
  // chosen; chooseFolder(dir) asks for one; saveNew(dir, name, data, opts) writes
  // our document there under a free name and resolves its path. data, as
  // writeFile's, may be { store }: a tab put away, written from its stored file.
  saver: {
    folder: (source) => ipcRenderer.invoke('saver:folder', source),
    chooseFolder: (dir) => ipcRenderer.invoke('saver:choose-folder', dir),
    saveNew: (dir, name, data, opts) => ipcRenderer.invoke('saver:save-new', dir, name, data, opts),
  },
  // The file formats the page reads and writes (app/js/formats.js), for the dialogs.
  setFormats: (list) => ipcRenderer.send('formats:set', list),
  // Save As for a document: { defaultPath, first: 'doc' | 'ai', kinds }. Resolves
  // { path, kind } or null. The path can then be written with writeFile
  // (our own document) or writeAi (.ai).
  chooseSave: (opts) => ipcRenderer.invoke('file:choose-save', opts),
  // payload: what ai-save.js aiPayload() makes. Resolves { path }, or
  // { refused: true } if the file is no longer one we wrote.
  writeAi: (filePath, payload) => ipcRenderer.invoke('file:write-ai', filePath, payload),
  // 'normal', 'menus' (full screen with the menu bar) or 'full'.
  setScreenMode: (mode) => ipcRenderer.send('window:screen-mode', String(mode)),
  setDirty: (dirty) => ipcRenderer.send('doc:dirty', !!dirty),
  // Closes the window without the unsaved-changes prompt.
  closeWindow: () => ipcRenderer.send('window:close'),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, id) => cb(id)),
  // Questions from the main process, for the page's own modal: cb(id, { close,
  // message, detail, buttons, defaultId, cancelId }). took(id) at once, then
  // answer(id, index of the button pressed).
  onAsk: (cb) => ipcRenderer.on('dialog:ask', (_e, id, q) => cb(id, q)),
  took: (id) => ipcRenderer.send('dialog:took', id),
  answer: (id, n) => ipcRenderer.send('dialog:answer', id, n),
  // Called with the file's name when the main process starts reading a file
  // the page asked for (after the dialog closes).
  onReading: (cb) => ipcRenderer.on('file:reading', (_e, name) => cb(String(name))),
  // The taskbar button's progress: a number from 0 to 1, or 'none'.
  setProgress: (value) => ipcRenderer.send('window:progress', value === 'none' ? 'none' : Number(value)),
  // The Claude panel (app/js/claude.js). The key stays in the main process.
  claude: {
    // Resolves { ready, source: 'saved' | 'environment' | 'profile' | 'none' }.
    status: () => ipcRenderer.invoke('claude:status'),
    // Saves the key encrypted ('' removes it). Resolves the new status.
    setKey: (key) => ipcRenderer.invoke('claude:set-key', String(key)),
    openConsole: (service) => ipcRenderer.invoke('claude:open-console', service),
    // Which service answers (other-api.js). status has { service, name, model, services } too.
    // { service, address, key, model } (key '' removes the saved one). Resolves the new status.
    setService: (p) => ipcRenderer.invoke('claude:set-service', p),
    // { service, address, key }: { models: [id] } or { error: { kind, message } }.
    models: (p) => ipcRenderer.invoke('claude:models', p),
    // params: { model, effort, system, tools, messages }. Resolves { message }
    // or { error: { kind, message } }; stream events go to onEvent meanwhile.
    send: (id, params) => ipcRenderer.invoke('claude:send', String(id), params),
    cancel: (id) => ipcRenderer.invoke('claude:cancel', String(id)),
    onEvent: (cb) => ipcRenderer.on('claude:event', (_e, id, ev) => cb(id, ev)),
  },
  // The Agent Backdoor (electron/backdoor.js): a local MCP server through
  // which outside agents use the page's tools, and the user's own Claude Code
  // or Codex started from a prompt in the panel.
  backdoor: {
    // Resolves { on, port, url, token, agents: { claude, codex } }, each agent
    // { found, path, version }; port and url are null while off. error is
    // added when it is on but no port was free.
    status: () => ipcRenderer.invoke('backdoor:status'),
    // Turns the server on or off (a token is made the first time). Resolves the new status.
    setOn: (on) => ipcRenderer.invoke('backdoor:set-on', !!on),
    // What is on this computer (other-agents.js): { on, agents, signedIn, programs: [{ id,
    // name, connected }], local: [{ id, name, address, models }], lines }. fresh looks again; few is only on, programs and lines.
    others: (fresh, few) => ipcRenderer.invoke('backdoor:others', !!fresh, !!few),
    // Puts our tools in that program's settings, or takes them out. { ok } or { ok: false, error, lines }.
    connectOther: (id, on) => ipcRenderer.invoke('backdoor:connect-other', String(id), !!on),
    getAgent: (id) => ipcRenderer.invoke('backdoor:get-agent', String(id)),
    // What an agent outside the app needs to know to put this right, as text.
    outsideHelp: (problem) => ipcRenderer.invoke('backdoor:outside-help', String(problem || '')),
    // Replaces the token; the old one stops working at once. Resolves the new status.
    newToken: () => ipcRenderer.invoke('backdoor:new-token'),
    // Claude Code's or Codex's sign-in (id: 'claude' or 'codex'), by the program itself in the browser. signedIn resolves true,
    // false, or null if it can't be told; signIn { ok, stopped?, error? }.
    signedIn: (id) => ipcRenderer.invoke('backdoor:signed-in', id),
    signIn: (id) => ipcRenderer.invoke('backdoor:sign-in', id),
    stopSignIn: () => ipcRenderer.invoke('backdoor:sign-in-stop'),
    // The sign-in page's address, for when no browser opens: fn(id, { url, code }). code: that page shows one, for signInCode.
    onSignInLink: (fn) => { ipcRenderer.on('backdoor:sign-in-link', (_e, id, link) => fn(id, link)); },
    signInCode: (code) => ipcRenderer.invoke('backdoor:sign-in-code', code),
    // params: { agent: 'claude' | 'codex', prompt, images?, session, model,
    // effort, system } (images: [{ type, data (base64) }], pasted pictures). Resolves { session, cost, error? }, error being { kind:
    // 'missing' | 'auth' | 'stopped' | 'off' | 'other', message }; events
    // go to onRunEvent meanwhile.
    run: (id, params) => ipcRenderer.invoke('backdoor:run', String(id), params),
    stop: (id) => ipcRenderer.invoke('backdoor:stop', String(id)),
    // One more message for a run at work: { key (a uuid), text, images }. True if
    // its program took it; a 'heard' event with the key says when the agent has it.
    say: (id, m) => ipcRenderer.invoke('backdoor:say', String(id), m),
    // Every run, and every call waiting for an answer.
    stopAll: () => ipcRenderer.invoke('backdoor:stop-all'),
    // Pause Processes: agents' calls wait in the main process while on;
    // still: everything has stopped (the menu line says which).
    pause: (on, still, short) => ipcRenderer.send('backdoor:pause', !!on, !!still, !!short),
    // A run this page took over from the page before a reload: resolves
    // { running } or { running: false, result } (null if it is unknown).
    runState: (id) => ipcRenderer.invoke('backdoor:run-state', String(id)),
    // Every run's end, whichever page started it: cb(id, result).
    onRunEnded: (cb) => ipcRenderer.on('backdoor:run-ended', (_e, id, result) => cb(id, result)),
    // Runs source in this page (past the CSP). Resolves { ok: true, value }
    // or { ok: false, error: { message, stack } }.
    script: (source) => ipcRenderer.invoke('backdoor:script', String(source)),
    lookWindow: (area) => ipcRenderer.invoke('backdoor:look-window', area),
    // An agent's request: cb(id, { kind: 'hello' | 'list' | 'call', agent,
    // name, input }). Answer each with reply(id, result): { instructions },
    // { tools } or { content, isError }.
    onCall: (cb) => ipcRenderer.on('backdoor:call', (_e, id, request) => cb(id, request)),
    reply: (id, result) => ipcRenderer.send('backdoor:reply', String(id), result),
    // The agent stopped waiting for that request: cb(id).
    onCancel: (cb) => ipcRenderer.on('backdoor:cancel', (_e, id) => cb(id)),
    // cb(id, event): { type: 'text' | 'thinking', text }, { type: 'tool', id,
    // name, input }, { type: 'tool-result', id, isError } or { type: 'note', text }.
    onRunEvent: (cb) => ipcRenderer.on('backdoor:run-event', (_e, id, ev) => cb(id, ev)),
  },
  // The Agent Backdoor's past conversations (electron/chats.js). list()
  // resolves [{ id, title, agents, created, updated }], newest first; load(id)
  // { id, title, agents, created, updated, chat } or null; save(id | null,
  // { title, agents, created, chat }) { id } or { error }; remove(id) true if
  // it went.
  chats: {
    list: () => ipcRenderer.invoke('chats:list'),
    load: (id) => ipcRenderer.invoke('chats:load', String(id)),
    save: (id, chat) => ipcRenderer.invoke('chats:save', id == null ? null : String(id), chat),
    remove: (id) => ipcRenderer.invoke('chats:delete', String(id)),
  },
  // Speech to text (electron/voice.js), for dictation
  // (app/extensions/voice-calls).
  voice: {
    // Resolves { whisper, model, size, downloading: { done, total } | null }.
    status: () => ipcRenderer.invoke('voice:status'),
    // wav: the bytes of a 16 kHz mono 16-bit WAV. Resolves { text } ('' when
    // nothing was said) or { error }.
    // before: the words said just before it, if any.
    transcribe: (wav, before = '') => ipcRenderer.invoke('voice:transcribe', wav instanceof Uint8Array ? wav : new Uint8Array(0), String(before || '')),
    // The same while someone is still speaking: { text }, or null when that
    // can't be done now. ready() gets the model loaded (whether it can at all).
    live: (wav, before = '') => ipcRenderer.invoke('voice:live', wav instanceof Uint8Array ? wav : new Uint8Array(0), String(before || '')),
    ready: () => ipcRenderer.invoke('voice:ready'),
    // Downloads the speech model. Resolves { ok } or { ok: false, error | stopped }.
    download: () => ipcRenderer.invoke('voice:download'),
    cancelDownload: () => ipcRenderer.invoke('voice:cancel-download'),
    // cb({ done, total, finished?, failed?, stopped? }) while it downloads.
    // Returns what stops listening.
    onDownload: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('voice:download', f);
      return () => ipcRenderer.removeListener('voice:download', f);
    },
  },
  // The spell checker Electron uses (on Windows the system's): check(words)
  // resolves the ones it doesn't know, suggest(word) its suggestions, add(word)
  // puts a word in the user's dictionary (resolves true if it went). Each may
  // take a language's tag ('en-GB'); languages() lists those there are, null
  // when the system doesn't say.
  // The COM ports there are, and which one the next navigator.serial.requestPort() gets (electron/serial.js).
  serial: {
    list: () => ipcRenderer.invoke('serial:list'),
    want: (name) => ipcRenderer.invoke('serial:want', name),
    awake: (on) => ipcRenderer.invoke('serial:awake', on === true),   // no sleep while a machine works
  },
  // A laser on the user's own network, and the program a laser came with
  // (electron/laser-link.js). open() gives { write(bytes), close() }.
  laser: {
    async open(o, hear, closed) {
      let id = 0;
      const early = [], data = (e, from, b) => { if (!id) early.push([from, b]); else if (from === id) hear(new Uint8Array(b)); };
      const off = () => { ipcRenderer.removeListener('lan:data', data); ipcRenderer.removeListener('lan:closed', over); };
      const over = (e, from) => { if (from === id) { off(); closed(); } };
      ipcRenderer.on('lan:data', data);
      ipcRenderer.on('lan:closed', over);
      try { id = await ipcRenderer.invoke('lan:open', o); } catch (err) { off(); throw new Error(String(err.message).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')); }
      for (const [from, b] of early) if (from === id) hear(new Uint8Array(b));
      return { write: (b) => ipcRenderer.invoke('lan:write', id, b), close: () => { off(); return ipcRenderer.invoke('lan:close', id); } };
    },
    program: (pick) => ipcRenderer.invoke('laser:program', pick === true),
    handOver: (name, kind, text) => ipcRenderer.invoke('laser:hand-over', name, kind, text).catch((err) => { throw new Error(String(err.message).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')); }),
  },
  spell: {
    // The main process answers on Windows (electron/spell.js); else webFrame.
    check: async (words, language) => {
      const list = Array.isArray(words) ? words.slice(0, 5000).map(spellWord).filter(Boolean) : [];
      const sys = await ipcRenderer.invoke('spell:check', list, language);
      if (Array.isArray(sys)) return sys.map(String);
      try { return list.filter((w) => webFrame.isWordMisspelled(w)); } catch { return []; }
    },
    suggest: async (word, language) => {
      if (!spellWord(word)) return [];
      const sys = await ipcRenderer.invoke('spell:suggest', word, language);
      if (Array.isArray(sys)) return sys.map(String);
      try { return webFrame.getWordSuggestions(word).slice(0, 20).map(String); } catch { return []; }
    },
    add: (word, language) => (spellWord(word) ? ipcRenderer.invoke('spell:add', word, language) : Promise.resolve(false)),
    languages: () => ipcRenderer.invoke('spell:languages'),
  },
  // The system's text reader (electron/read-text.js), offline: read(png,
  // language) resolves { angle, words: [{ t, x, y, w, h }] }, or null when there
  // is none; languages() the tags it reads, or null.
  readText: {
    read: (png, language) => ipcRenderer.invoke('read-text:read', png, language),
    languages: () => ipcRenderer.invoke('read-text:languages'),
  },
  // Interface and accessibility settings: { font, size, spacing, weight }.
  // They belong to the user, not the document, and are shared by every window.
  prefs: {
    // What the window started with (already applied).
    start: uiStart,
    // Resolves what is stored now.
    ui: () => ipcRenderer.invoke('prefs:ui'),
    // Stores them. Resolves what was stored, after the main process cleaned it.
    setUi: (ui) => ipcRenderer.invoke('prefs:set-ui', ui),
    // Shows them in this window without storing (the dialog's live preview).
    applyUi: (ui) => applyUi(ui && typeof ui === 'object' ? { font: ui.font, size: ui.size, spacing: ui.spacing, weight: ui.weight } : {}),
    // The panel dock: { open: [panel names], collapsed, ref }, as the window started.
    dock: dockStart,
    // Stores it. Resolves what was stored.
    setDock: (dock) => ipcRenderer.invoke('prefs:set-dock', dock),
  },
  // Printing (app/js/print.js).
  print: {
    // Resolves [{ name, label, isDefault }].
    printers: () => ipcRenderer.invoke('print:printers'),
    // A printer's papers and where on each it can print: { papers: [{ id,
    // name, w, h, l, t, r, b }] (points, portrait), default }, or null.
    info: (printer) => ipcRenderer.invoke('print:info', String(printer || '')),
    // The system's locale, such as 'en-GB'.
    locale: () => ipcRenderer.invoke('print:locale'),
    // sheets: [{ svg }]; opts: { printer, copies, collate, colour, paper:
    // { width, height } (points), dialog }. Resolves { ok, reason }.
    run: (sheets, opts) => ipcRenderer.invoke('print:run', sheets, opts),
    // The printer last used and the presets: { printer, presets: [{ name, settings }] }.
    prefs: () => ipcRenderer.invoke('prefs:print'),
    setPrefs: (p) => ipcRenderer.invoke('prefs:set-print', p),
  },
  // Packages of extensions (electron/sharing.js). pack(ids), choose() and
  // read(path) resolve { token, name, size, extensions, found, left }, null if
  // cancelled, or { error }; check(token, { agent, model, effort } | null) {
  // state, by, summary, findings, why }; save(token) and install(token) ask the
  // user themselves.
  sharing: {
    pack: (ids) => ipcRenderer.invoke('sharing:pack', ids),
    choose: () => ipcRenderer.invoke('sharing:choose'),
    read: (path) => ipcRenderer.invoke('sharing:read', path),
    check: (token, by) => ipcRenderer.invoke('sharing:check', token, by),
    stop: (token) => ipcRenderer.invoke('sharing:stop', token),
    save: (token) => ipcRenderer.invoke('sharing:save', token),
    install: (token) => ipcRenderer.invoke('sharing:install', token),
    drop: (token) => ipcRenderer.invoke('sharing:drop', token),
    // The official library (electron/ext-library.js): list() resolves its
    // entries, null where there is no library; get(id) a package as read() does.
    library: () => ipcRenderer.invoke('sharing:library'),
    get: (id) => ipcRenderer.invoke('sharing:get', String(id)),
    // The one the app was started to show, once; onWanted when a copy started so sends one here.
    wanted: () => ipcRenderer.invoke('library:wanted'),
    onWanted: (cb) => ipcRenderer.on('library:wanted', () => cb()),
  },
  // The menu bar, as data (app/js/menus.js); the main process builds it.
  setMenu: (tree) => ipcRenderer.send('menu:set', tree),
  // The extensions to load (electron/extensions.js), in order.
  extensions: () => ipcRenderer.invoke('extensions:list'),
  // Started: the main process stops waiting and remembers this version as one that starts.
  // info: { failed: [{ id, error }] }, the extensions that didn't start.
  ready: (info) => ipcRenderer.send('app:ready', info),
  // The session carried across a reload (editor.js exportSession/importSession).
  stash: (session) => ipcRenderer.invoke('app:stash', session),
  takeStash: () => ipcRenderer.invoke('app:take-stash'),
  reload: () => ipcRenderer.send('app:reload'),
  onReloadRequest: (cb) => ipcRenderer.on('app:reload-request', () => cb()),
  // Extensions written by hand (electron/extension-code.js).
  extensionCode: {
    kinds: () => ipcRenderer.invoke('extension-code:kinds'),
    create: (name, kind) => ipcRenderer.invoke('extension-code:create', String(name), String(kind)),
    open: (id) => ipcRenderer.invoke('extension-code:open', String(id)),
    guide: () => ipcRenderer.invoke('extension-code:guide'),
    chooseEditor: () => ipcRenderer.invoke('extension-code:choose-editor'),
  },
  // New versions (electron/updater.js); status is null where there are none to be had.
  updates: {
    status: () => ipcRenderer.invoke('updates:status'),
    check: () => ipcRenderer.invoke('updates:check'),
    setAuto: (on) => ipcRenderer.invoke('updates:auto', !!on),
    restart: () => ipcRenderer.invoke('updates:restart'),
    onState: (fn) => { const f = (_e, s) => fn(s); ipcRenderer.on('updates:state', f); return () => ipcRenderer.removeListener('updates:state', f); },
  },
  // The workspace's versions (electron/workspace.js).
  workspace: {
    info: () => ipcRenderer.invoke('workspace:info'),
    log: (limit) => ipcRenderer.invoke('workspace:log', limit),
    restore: (id) => ipcRenderer.invoke('workspace:restore', id),
    openFolder: () => ipcRenderer.invoke('workspace:open-folder'),
    // Changes waiting for review: [{ unit, kind, id | path, change }].
    review: () => ipcRenderer.invoke('workspace:review'),
    accept: (units) => ipcRenderer.invoke('workspace:accept', units),
    reject: (unit) => ipcRenderer.invoke('workspace:reject', unit),
    onChanged: (cb) => ipcRenderer.on('workspace:changed', (_e, files) => cb(files)),
    // Mods the app changed under (electron/mod-check.js): [{ unit, name, lines }].
    mods: () => ipcRenderer.invoke('workspace:mods'),
    onMods: (cb) => ipcRenderer.on('workspace:mods', (_e, list) => cb(list)),
    modUpdated: (unit) => ipcRenderer.invoke('workspace:mod-updated', String(unit)),
    modChoice: (unit, choice) => ipcRenderer.invoke('workspace:mod-choice', String(unit), String(choice)),
    // The extensions: [{ id, name, version, source, disabled, forked }].
    extensions: () => ipcRenderer.invoke('workspace:extensions'),
    // The Tools Library's parts (app/js/library-parts.js): what the workspace
    // replaces, { replaced: [path under app/], noted }; and an action on one,
    // 'change' | 'original' | 'bug-fix' | 'not-bug-fix', with { id, name, files,
    // file, ids }. Resolves { ok, message, file }.
    parts: () => ipcRenderer.invoke('workspace:parts'),
    part: (action, o) => ipcRenderer.invoke('workspace:part', String(action), o),
    // action: 'disable' | 'enable' | 'fork' | 'updated' | 'merge' | 'original' | 'bug-fix' | 'not-bug-fix'. Resolves { ok, message }.
    extension: (action, id) => ipcRenderer.invoke('workspace:extension', String(action), String(id)),
    // Writes a picture (bytes) into the workspace: file is its path there, under
    // extensions/ or app/. Resolves { ok, message, file }.
    savePicture: (file, bytes) => ipcRenderer.invoke('workspace:save-picture', String(file), bytes),
    // { reloadOnChange }: whether the page reloads when its files are edited from outside.
    changesPrefs: () => ipcRenderer.invoke('prefs:changes'),
    setChangesPrefs: (c) => ipcRenderer.invoke('prefs:set-changes', c),
  },
});
