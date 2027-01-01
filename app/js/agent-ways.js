// The Agent Backdoor's ways in, beside the chat (claude.js): Auto, a list of every agent and
// local model on this computer with a button to use or connect it; the programs under MCP;
// and the API form. The finding and connecting are the main process's (electron/other-agents.js).
import { NAME } from './brand.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PROGRAMS = { claude: 'Claude Code', codex: 'Codex' };
const plain = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const row = ({ on, name, state, button, act, id, title = '' }) => `<div class="claude-found ${on ? 'yes' : 'no'}"><i></i><b>${esc(name)}</b><span>${esc(state)}</span>${button ? `<button class="small" data-act="${act}" data-id="${esc(id)}"${title ? ` title="${esc(title)}"` : ''}>${button}</button>` : ''}</div>`;

// pick(agent), signIn(agent), show(view), copy(text), changed(): the API's service or key did.
export function makeWays({ bridge, pick, signIn, show, copy, changed }) {
  const bd = bridge?.backdoor, api = bridge?.claude;
  const auto = $('claude-auto'), setup = $('claude-setup');
  const fresh = new Set();         // connected just now: the program has to be started again
  let trouble = null;              // { id, error, lines } of one that couldn't be connected
  let drawing = 0;

  const programRow = (p, on) => (p.connected && !on
    ? row({ name: p.name, state: 'Local server is off', button: 'Turn On', act: 'on', id: p.id })
    : row({ on: p.connected, name: p.name, state: p.connected ? (fresh.has(p.id) ? 'Connected. Restart it' : 'Connected') : 'Not connected', button: p.connected ? 'Disconnect' : 'Connect', act: p.connected ? 'disconnect' : 'connect', id: p.id, title: p.connected ? `Takes ${NAME} out of its settings` : `Adds ${NAME}'s tools to its settings, which are copied first` }));
  const troubleLines = () => (trouble ? `<p class="claude-error">${esc(trouble.error)}</p>${trouble.lines ? `<div class="claude-copy"><pre>${esc(trouble.lines)}</pre><button class="small" data-act="copy-trouble">Copy</button></div>` : ''}` : '');
  const programs = (v) => `${v.programs.map((p) => programRow(p, v.on)).join('')}${troubleLines()}`;

  async function drawAuto(again = false) {
    const mine = ++drawing;
    if (!bd) return;
    if (!auto.innerHTML || again) auto.innerHTML = '<p class="muted">Looking…</p>';
    let v, s;
    try { [v, s] = await Promise.all([bd.others(again), api.status()]); } catch (err) { if (mine === drawing) auto.innerHTML = `<p class="claude-error">${esc(plain(err))}</p>${foot()}`; return; }
    if (mine !== drawing) return;
    const own = Object.entries(PROGRAMS).map(([id, name]) => {
      if (!v.agents[id].found) return row({ name, state: 'Not installed', button: 'Get…', act: 'get', id });
      return v.signedIn[id] === false ? row({ name, state: 'Not signed in', button: 'Sign In', act: 'sign-in', id }) : row({ on: true, name, state: v.signedIn[id] ? 'Ready' : 'Installed', button: 'Use', act: 'use', id });
    });
    if (s.ready) own.push(row({ on: true, name: `${s.name} API`, state: s.model || 'Ready', button: 'Use', act: 'use', id: 'api' }));
    const models = v.local.map((l) => (l.models ? row({ on: true, name: l.name, state: l.models.length === 1 ? l.models[0] : `${l.models.length} models`, button: l.models.length ? 'Use' : '', act: 'local', id: l.id }) : row({ name: l.name, state: 'Not running' })));
    auto.innerHTML = `<h4>In this panel</h4>${own.join('')}${models.length ? `<h4>Models on this computer</h4>${models.join('')}` : ''}${v.programs.length ? `<h4>Other agent programs</h4>${programs(v)}` : ''}${foot()}`;
  }
  const foot = () => `<div class="claude-setup-buttons"><button class="small" data-act="again">Look Again</button></div>
    <p>Can't connect? Any agent outside the app can fix it: Claude, ChatGPT, whichever you have.</p>
    <div class="claude-setup-buttons"><button class="small" data-act="outside" title="Copies what an agent needs to know, to paste into it">Copy the Details</button></div>`;

  // Under MCP: the programs, and the entry for any other.
  async function drawPrograms(box) {
    const v = await bd.others(false, true);
    box.innerHTML = `${programs(v)}<h4>Any other program</h4><p>Add this to its MCP servers.</p><div class="claude-copy"><pre>${esc(v.lines)}</pre><button class="small" data-act="copy-lines">Copy</button></div>`;
    box.querySelector('[data-act="copy-lines"]').dataset.text = v.lines;
  }

  async function act(b, redraw) {
    const { act: what, id } = b.dataset;
    if (what === 'use') pick(id);
    else if (what === 'sign-in') { pick(id); signIn(id); } else if (what === 'get') bd.getAgent(id);
    else if (what === 'again') drawAuto(true);
    else if (what === 'on') { await bd.setOn(true); redraw(); } else if (what === 'connect' || what === 'disconnect') {
      b.disabled = true;
      const r = await bd.connectOther(id, what === 'connect').catch((err) => ({ ok: false, error: plain(err) }));
      trouble = r.ok ? null : { id, ...r };
      if (r.ok && what === 'connect') fresh.add(id); else fresh.delete(id);
      redraw();
    } else if (what === 'local') { await show('setup'); await drawSetup(id); } else if (what === 'outside') said(b, await bd.outsideHelp(''));
    else if (what === 'copy-lines') said(b, b.dataset.text);
    else if (what === 'copy-trouble') said(b, trouble.lines);
  }
  async function said(b, text) { const was = b.textContent; await copy(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = was; }, 1500); }
  auto.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) act(b, () => drawAuto()); });

  // ---------- the API form ----------

  setup.innerHTML = `
    <label class="claude-way"><span>Service</span><select id="claude-service" title="Who answers. Each is paid for with its maker, apart from any subscription; models on this computer are free"></select></label>
    <label class="claude-way" data-for="address"><span>Address</span><input type="text" id="claude-address" placeholder="https://…/v1" spellcheck="false" autocomplete="off" title="Any service that works as OpenAI's Chat Completions do"></label>
    <label class="claude-way" data-for="key"><span>Key</span><input type="password" id="claude-key" spellcheck="false" autocomplete="off" title="Kept encrypted on this computer, and only ever sent to this service"></label>
    <label class="claude-way" data-for="model"><span>Model</span><select id="claude-api-model"></select><input type="text" id="claude-api-model-typed" spellcheck="false" autocomplete="off" hidden></label>
    <p class="muted" data-for="context">Needs a context length of 32k or more, set in the program itself.</p>
    <p class="claude-error" id="claude-setup-error" hidden></p>
    <div class="claude-setup-buttons">
      <button class="small" id="claude-key-get">Get a Key…</button>
      <button class="small" id="claude-key-remove" hidden>Remove Saved Key</button>
      <span class="grow"></span>
      <button class="small" id="claude-key-cancel">Cancel</button>
      <button class="small default" id="claude-key-save">Save</button>
    </div>`;
  const service = $('claude-service'), address = $('claude-address'), key = $('claude-key'), model = $('claude-api-model'), typed = $('claude-api-model-typed'), wrong = $('claude-setup-error');
  const part = (name) => setup.querySelector(`[data-for="${name}"]`);
  const fault = (text) => { wrong.textContent = text || ''; wrong.hidden = !text; };
  let st = null, asked = 0;
  const now = () => st.services.find((s) => s.id === service.value);

  async function drawSetup(id) {
    st = await api.status();
    service.innerHTML = st.services.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    service.value = id || st.service;
    drawService();
  }
  function drawService() {
    const s = now();
    fault('');
    address.value = s.address || ''; key.value = '';
    key.placeholder = s.saved ? 'Saved' : s.id === 'claude' ? 'sk-ant-…' : '';
    part('address').hidden = !(s.local || s.id === 'other');
    part('key').hidden = !!s.local; part('model').hidden = s.id === 'claude'; part('context').hidden = !s.local;
    $('claude-key-get').hidden = !(s.keys || s.id === 'claude'); $('claude-key-remove').hidden = !s.saved;
    drawModels([], s.model);
    if (s.id !== 'claude' && (s.local || s.saved)) listModels();
    (s.id === 'other' && !s.address ? address : s.local ? model : key).focus();
  }
  function drawModels(list, chosen) {
    const all = chosen && !list.includes(chosen) ? [chosen, ...list] : list;
    typed.hidden = true; model.hidden = false;
    model.innerHTML = `<option value="">Choose a model</option>${all.map((m) => `<option>${esc(m)}</option>`).join('')}`;
    model.value = chosen || (list.length === 1 ? list[0] : '');
  }
  // The service's own list; one that gives none has its model typed.
  async function listModels() {
    const s = now(), mine = ++asked;
    if (s.id === 'claude' || (!address.value.trim() && !s.address)) return;
    const r = await api.models({ service: s.id, address: address.value.trim(), key: key.value.trim() });
    if (mine !== asked || s !== now()) return;
    const chosen = (typed.hidden ? model.value : typed.value.trim()) || s.model;
    fault(r.error?.message);
    if (r.models?.length) drawModels(r.models, chosen);
    else if (r.error?.kind !== 'auth') { model.hidden = true; typed.hidden = false; typed.value = chosen || ''; }
  }
  service.addEventListener('change', drawService);
  for (const f of [address, key]) f.addEventListener('change', listModels);
  // Dropped in by pasting: the list is there without leaving the field.
  key.addEventListener('paste', () => setTimeout(listModels, 0));
  async function saveSetup() {
    const s = now(), k = key.value.trim(), m = typed.hidden ? model.value : typed.value.trim();
    if (s.id === 'claude' && !k && !s.saved && st.services[0].saved === false && !(st.service === 'claude' && st.ready)) { key.focus(); return; }
    if (s.id !== 'claude' && !m) { fault('Choose a model.'); (typed.hidden ? model : typed).focus(); return; }
    try {
      if (s.id === 'claude' && k) await api.setKey(k);
      await api.setService({ service: s.id, address: address.value.trim(), model: m, ...(s.id !== 'claude' && k && { key: k }) });
      key.value = '';
      changed();
    } catch (err) { fault(plain(err)); }
  }
  $('claude-key-save').addEventListener('click', saveSetup);
  for (const f of [address, key, typed]) f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveSetup(); } });
  $('claude-key-get').addEventListener('click', () => api.openConsole(service.value));
  $('claude-key-remove').addEventListener('click', async () => {
    const s = now();
    if (s.id === 'claude') await api.setKey(''); else await api.setService({ service: s.id, address: address.value.trim(), key: '' });
    drawSetup(s.id);
  });
  $('claude-key-cancel').addEventListener('click', () => { key.value = ''; show('chat'); });

  return { drawAuto, drawPrograms, drawSetup, act };
}
