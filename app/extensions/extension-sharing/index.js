// Extension Sharing: Extensions > Export Extensions… packs extensions of the
// user's own (and changed copies of core ones) into one file, PACK_EXT, with
// what they need that isn't core; Extensions > Import Extensions…, or opening
// or dropping such a file, installs one. Either way an agent of the Agent
// Backdoor's reads every file first, with no tools and nothing else to look
// at, beside a scan that needs no agent.
//
// This is only the windows. Packing, reading, the check's outcome, the
// warnings and the installing are the main process's (electron/sharing.js),
// so nothing is installed without the user being warned.

import { flash } from '/js/editor.js';
import { PACK_EXT } from '/js/brand.js';
import { notify } from '/js/dialog.js';
import { picked } from '/js/claude.js';
import { agentOff } from '/js/library-state.js';

const bridge = window.bridge?.sharing;
const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const button = (text, onclick, cls = '') => Object.assign(el('button', cls, text), { type: 'button', onclick });
const AGENTS = { claude: 'Claude Code', codex: 'Codex', api: 'Claude' };
const STATES = { clear: 'Nothing harmful found', caution: 'Be careful', danger: 'Looks harmful', none: 'Not checked', library: 'Checked for the official library' };
const checker = () => (agentOff() ? null : picked());

let open = null;   // the window, while there is one

// A window: Esc, Cancel and a click outside close it. closed() runs once.
function openWindow(title, closed) {
  open?.close();
  const dlg = el('dialog', 'sharing'), form = el('form'), body = el('div', 'sh-body'), foot = el('div', 'buttons');
  form.method = 'dialog';
  form.addEventListener('submit', (e) => e.preventDefault());
  form.append(el('h2', '', title), body, foot);
  dlg.append(form);
  let gone = false;
  const win = {
    dlg, body, foot,
    get gone() { return gone; },
    close() {
      if (gone) return;
      gone = true;
      if (open === win) open = null;
      dlg.close();
      dlg.remove();
      closed();
    },
  };
  // A press that began inside (text being selected) isn't a click outside.
  let outside = false;
  dlg.addEventListener('pointerdown', (e) => { outside = e.target === dlg; });
  dlg.addEventListener('click', (e) => { if (outside && e.target === dlg) win.close(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); win.close(); });
  dlg.addEventListener('close', win.close);
  document.body.append(dlg);
  dlg.showModal();
  open = win;
  return win;
}

// The check of a package, as a panel: { el, run(token), stop(), clear(), result, busy }.
// changed() runs whenever it starts or ends.
function checkPanel(changed) {
  const box = el('section', 'sh-check'), panel = { el: box, result: null, busy: false };
  let token = null, turn = 0;
  const draw = (found = []) => {
    const r = panel.result;
    box.hidden = !panel.busy && !r;
    box.dataset.state = panel.busy ? 'busy' : r?.state || '';
    if (panel.busy) {
      const bar = el('div', 'busy-bar'), line = el('div', 'sh-line');
      line.append(el('b', '', `Checking with ${AGENTS[checker()?.agent] || 'an agent'}…`), button('Stop', () => bridge.stop(token)));
      box.replaceChildren(line, bar);
      return;
    }
    if (!r) { box.replaceChildren(); return; }
    const line = el('div', 'sh-line'), list = el('ul', 'sh-findings');
    line.append(el('b', '', STATES[r.state]), el('span', 'sh-by', r.by));
    if (r.state === 'none' || (r.state === 'library' && checker())) line.append(button(r.state === 'none' ? 'Check Again' : 'Check with My Agent', () => panel.run(token, found)));
    for (const f of r.state === 'none' ? found.filter((x) => x.level !== 'note') : r.findings) {
      const li = el('li', `sh-${f.level}`, f.what);
      if (f.file) li.append(el('span', 'sh-file', f.file));
      list.append(li);
    }
    box.replaceChildren(line, el('p', '', r.summary || r.why || ''), ...(list.children.length ? [list] : []));
  };
  panel.run = async (which, found = []) => {
    const mine = ++turn;
    token = which;
    panel.busy = true;
    panel.result = null;
    draw();
    changed();
    let r;
    try { r = await bridge.check(which, checker()); } catch (err) { r = { error: String(err?.message || err) }; }
    if (mine !== turn) return null;
    panel.busy = false;
    panel.result = r?.error ? { state: 'none', by: '', summary: '', findings: [], why: r.error } : r;
    draw(found);
    changed();
    return panel.result;
  };
  // One from the official library: checked before it went in.
  panel.approved = (which, found) => { token = which; panel.result = { state: 'library', by: '', summary: '', findings: found.filter((f) => f.level !== 'note') }; draw(found); changed(); };
  panel.clear = () => { turn++; panel.busy = false; panel.result = null; draw(); };
  draw();
  return panel;
}

// ---------- importing ----------

// done(): the window has gone, installed or not.
function showImport(p, done) {
  const win = openWindow(p.official ? 'Install from the Library' : 'Import Extensions', () => { bridge.drop(p.token); done?.(); });
  const list = el('ul', 'sh-list');
  for (const e of p.extensions) {
    const li = el('li'), head = el('div', 'sh-line');
    head.append(el('b', '', e.name), el('span', 'sh-by', [`v${e.version}`, e.author && `says it is by ${e.author}`].filter(Boolean).join(' · ')));
    li.append(head);
    if (e.description) li.append(el('p', '', e.description));
    if (e.replaces) li.append(el('p', 'sh-caution', `Replaces ${e.replaces.core ? 'the core extension' : 'your'} ${e.replaces.name}${e.replaces.version ? ` (v${e.replaces.version})` : ''}`));
    if (e.needs.length) li.append(el('p', 'sh-caution', `Needs ${e.needs.join(', ')}, which you don't have`));
    list.append(li);
  }
  // Made for another app of the suite: said at once, and again once an agent has
  // judged whether it has any use here.
  const other = el('div', 'sh-other');
  const drawOther = () => {
    const r = panel?.result, no = p.lacks?.length || r?.fit === 'no';
    other.hidden = !p.from;
    other.dataset.fit = no ? 'no' : r?.fit || '';
    const lacks = p.lacks?.length ? `It uses parts ${p.app} doesn't have: ${p.lacks.map((m) => m.split('/').pop()).slice(0, 6).join(', ')}${p.lacks.length > 6 ? '…' : ''}` : '';
    other.replaceChildren(el('b', '', no ? `Made for ${p.from}. It has no place in ${p.app}` : `Made for ${p.from}, not ${p.app}`),
      ...[r?.fitWhy, lacks].filter(Boolean).map((t) => el('p', '', t)));
  };
  let panel = null;
  const install = button('Install…', async () => {
    install.disabled = true;
    const r = await bridge.install(p.token).catch((err) => ({ error: String(err?.message || err) }));
    if (r?.ok) { win.close(); flash(`Installed ${r.names.join(', ')}.`); return; }
    if (r?.error) await notify('Could not install it.', r.error);
    install.disabled = panel.busy;
  });
  panel = checkPanel(() => {
    install.disabled = panel.busy;
    drawOther();
    const clear = ['clear', 'library'].includes(panel.result?.state) && (!p.from || (panel.result.fit === 'yes' && !p.lacks?.length));
    install.textContent = clear || panel.busy ? 'Install…' : 'Install Anyway…';
    install.classList.toggle('default', clear);
  });
  win.body.append(el('p', 'sh-from', p.name), other, list, panel.el,
    el('p', 'sh-warning', 'Extensions made by other people may not be stable or secure. Install only ones whose source you trust, and never without an agent\'s check.'));
  const cancel = button('Cancel', win.close);
  win.foot.append(cancel, install);
  cancel.focus();
  drawOther();
  if (p.official) panel.approved(p.token, p.found); else panel.run(p.token, p.found);
}

async function importFrom(ask) {
  let p;
  try { p = await ask(); } catch (err) { p = { error: String(err?.message || err) }; }
  if (p?.error) await notify('Could not open the package.', p.error);
  else if (p) showImport(p);
}

// ---------- exporting ----------

// ids: those ticked to begin with (the library's Export).
async function showExport(ids = []) {
  const all = (await window.bridge.workspace.extensions()).filter((e) => e.source === 'workspace' && !e.error).sort((a, b) => a.name.localeCompare(b.name));
  if (!all.length) { notify('You have no extensions of your own to export.'); return; }
  const chosen = new Set(ids.filter((id) => all.some((e) => e.id === id)));   // the first names the file
  let pack = null;   // what was packed from what is ticked now
  const forget = () => { if (pack) bridge.drop(pack.token); pack = null; panel.clear(); };
  const win = openWindow('Export Extensions', () => { if (pack) bridge.drop(pack.token); });
  const list = el('ul', 'sh-list sh-pick');
  // What a ticked one needs goes with it.
  const withNeeds = () => {
    const out = new Set();
    const add = (id) => { const e = all.find((x) => x.id === id); if (e && !out.has(id)) { out.add(id); e.requires.forEach(add); } };
    chosen.forEach(add);
    return out;
  };
  const rows = all.map((e) => {
    const li = el('li'), label = el('label'), box = Object.assign(el('input'), { type: 'checkbox' });
    label.append(box, el('b', '', e.name), el('span', 'sh-by', [`v${e.version}`, e.forked && 'changed core extension', e.imported && 'imported'].filter(Boolean).join(' · ')));
    label.title = e.description;
    li.append(label);
    box.addEventListener('change', () => {
      if (box.checked) chosen.add(e.id); else chosen.delete(e.id);
      forget();
      draw();
    });
    list.append(li);
    return { e, box };
  });
  const left = el('p', 'sh-caution');
  const go = button('Export…', async () => {
    // Checked already, and it wasn't clear: they mean it.
    if (!pack) {
      const mine = await bridge.pack([...chosen]).catch((err) => ({ error: String(err?.message || err) }));
      if (win.gone) { if (mine?.token) bridge.drop(mine.token); return; }
      if (mine?.error) { notify('Could not pack that.', mine.error); return; }
      pack = mine;
      draw();
      const r = await panel.run(mine.token, mine.found);
      if (pack !== mine || r?.state !== 'clear' || mine.left.length) return;
    }
    const r = await bridge.save(pack.token).catch((err) => ({ error: String(err?.message || err) }));
    if (r?.error) notify('Could not export it.', r.error);
    else if (r?.path) { win.close(); flash(`Exported ${r.path.split(/[\\/]/).pop()}.`); }
  });
  const draw = () => {
    const going = withNeeds();
    for (const { e, box } of rows) {
      const along = going.has(e.id) && !chosen.has(e.id);
      box.checked = going.has(e.id);
      box.disabled = along || panel.busy;
      box.title = along ? 'Goes along, since one you ticked needs it' : '';
    }
    left.hidden = !pack?.left.length;
    left.textContent = pack?.left.length ? `Left out: ${pack.left.join('; ')}` : '';
    go.disabled = !chosen.size || panel.busy;
    go.textContent = panel.result && panel.result.state !== 'clear' ? 'Export Anyway…' : 'Export…';
    go.classList.toggle('default', !panel.result || panel.result.state === 'clear');
  };
  const panel = checkPanel(() => draw());
  win.body.append(list, left, panel.el);
  win.foot.append(button('Cancel', win.close), go);
  draw();
  if (!chosen.size) { rows[0].box.focus(); return; }
  rows.find((r) => chosen.has(r.e.id)).box.scrollIntoView({ block: 'center' });
  go.focus();
}

export function activate(api) {
  // The main process may be older than the page until the app restarts.
  if (!bridge) return;
  api.css('sharing.css');
  api.commands.add('extensions.import', () => importFrom(() => bridge.choose()), { label: '&Import Extensions…', menu: 'E&xtensions', dialog: true });
  // One from the official library (the Verified Extensions extension, get-extensions): resolves once its window has gone.
  api.commands.add('extensions.install', async (id) => {
    const p = await bridge.get(id).catch((err) => ({ error: String(err?.message || err) }));
    if (p?.error) await notify('Could not get it.', p.error); else await new Promise((done) => showImport(p, done));
  });
  api.commands.add('extensions.export', (ids) => showExport(Array.isArray(ids) ? ids : []), { label: '&Export Extensions…', menu: 'E&xtensions', dialog: true });
  api.formats.add({
    id: 'extension-package', name: 'Extension Package', exts: [PACK_EXT], place: false,
    open: { priority: 0, sniff: (head, ext) => ext === PACK_EXT, read: async () => null, instead: (path) => importFrom(() => bridge.read(path)) },
  });
  api.onDispose(() => open?.close());
}
