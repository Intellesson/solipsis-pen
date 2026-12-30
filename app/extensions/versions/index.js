// The Versions panel: every change to the app (an agent's, a restore, files
// edited from outside) is a version in the workspace (electron/workspace.js).
// This lists them, newest first, and brings back any one as a new version;
// the page then reloads, keeping the open document.
//
// The Changes panel beside it lists what is waiting for review (review.js):
// changes go live at once and stand out until accepted; undoing one puts
// back what was last accepted.
//
// It is a shipped extension, so the extension api is tried on a real feature.
// When the page itself is broken, the Help menu and the start-up check in the
// main process do the same job.

import { notify, confirm } from '/js/dialog.js';
import { agentOff, onOff } from '/js/library-state.js';
import { waitingChanges, acceptChanges, rejectChange, describeChange, onReview, modsToUpdate, refreshReview } from '/js/review.js';
import { draftPrompt } from '/js/claude.js';
import { NAME } from '/js/brand.js';
import { extensionStatus } from '/js/extensions.js';

const CHANGES_ICON = '<path d="M5 12.5l4 4 10-10"/><circle cx="19" cy="18" r="2.5" class="solid"/>';
const ICON = '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/><path d="M3.5 5v3.5H7"/>';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// "extensions/dot-tool/index.js" -> "dot-tool"; "app/js/render.js" -> "js/render.js".
function units(files) {
  const out = new Set();
  for (const f of files) {
    const m = /^extensions\/([^/]+)\//.exec(f);
    if (m) out.add(`extension ${m[1]}`);
    else if (f.startsWith('app/')) out.add(f.slice(4));
    else if (!f.startsWith('settings/') && f !== 'README.md') out.add(f);
  }
  return [...out];
}

function ago(time) {
  const s = Math.round((Date.now() - time) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(time).toLocaleString();
}

export function activate(api) {
  const bridge = window.bridge?.workspace;
  if (!bridge) return;
  api.css('versions.css');
  let body = null, stale = true;

  async function draw() {
    if (!body) return;
    stale = false;
    const [info, list, prefs] = await Promise.all([bridge.info(), bridge.log(200), bridge.changesPrefs?.() ?? { reloadOnChange: true }]);
    const rows = list.map((v) => {
      const changed = units(v.files);
      const tags = `${v.now ? '<span class="vs-tag">now</span>' : ''}${v.good && !v.now ? '<span class="vs-tag">last started</span>' : ''}`;
      return `<div class="vs-row${v.now ? ' now' : ''}" data-id="${esc(v.id)}">
        <div class="vs-msg">${esc(v.message.split('\n')[0])}${tags}</div>
        <div class="vs-meta">${esc(v.author)} · ${esc(ago(v.time))}</div>
        ${changed.length ? `<div class="vs-files">${esc(changed.join(', '))}</div>` : ''}
        ${v.now ? '' : '<button data-k="restore" title="Make a new version with the files of this one">Go Back</button>'}
      </div>`;
    }).join('');
    body.innerHTML = `<div class="vs-body">
      ${info.safe ? '<div class="vs-safe">Safe mode: the app as shipped, nothing from your workspace. Help &gt; Leave Safe Mode brings your changes back.</div>' : ''}
      <div class="vs-bar"><span class="vs-note grow">Agent Backdoor's changes, newest first.</span><button data-k="folder" title="${esc(info.dir || '')}">Open Folder</button></div>
      <div class="vs-list">${rows || '<div class="vs-note">No versions yet.</div>'}</div>
      <label class="vs-check" title="When the app's files are changed from outside (an editor, an agent working elsewhere), reload to show the change. Your open document is kept."><input type="checkbox" data-k="reload"${prefs.reloadOnChange ? ' checked' : ''}> Reload when the files change</label>
    </div>`;
  }

  api.panels.add({
    id: 'versions',
    name: 'Versions',
    icon: ICON,
    mount(el) {
      body = el;
      el.addEventListener('change', (e) => {
        if (e.target.dataset.k === 'reload') bridge.setChangesPrefs?.({ reloadOnChange: e.target.checked });
      });
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('button[data-k]');
        if (!b) return;
        if (b.dataset.k === 'folder') { bridge.openFolder(); return; }
        const row = b.closest('.vs-row');
        const msg = row.querySelector('.vs-msg').firstChild.textContent;
        if (!(await confirm(`Go back to "${msg}"?`, { detail: "The app's files become those of that version, as a new version, so you can come back here too. Your open document is kept.", ok: 'Go Back' }))) return;
        b.disabled = true;
        try {
          await bridge.restore(row.dataset.id);
        } catch (err) {
          b.disabled = false;
          notify(`Could not go back to that version:\n${err.message}`);
        }
      });
    },
    // Drawn when it opens, and again when the workspace changes.
    render() { if (stale) draw(); },
  });
  bridge.onChanged(() => { stale = true; if (api.panels.isOpen('versions')) draw(); });

  // ---------- Changes ----------
  let changesBody = null;
  const WORD = { new: 'New', changed: 'Changed', removed: 'Removed' };
  const KINDS = { tools: 'tool', commands: 'command', panels: 'panel', sections: 'Properties section', 'menu items': 'menu item', 'agent tools': 'agent tool', overlays: 'overlay', 'object renderers': 'renderer', 'document data': 'data' };
  function addsOf(id) {
    const s = extensionStatus().find((x) => x.id === id);
    if (!s) return '';
    if (s.status === 'failed') return `Failed to start: ${s.error}`;
    // A panel brings its own Window command; count only the commands the extension wrote.
    const adds = { ...(s.adds || {}) };
    if (adds.commands) adds.commands = adds.commands.filter((c) => !c.startsWith('window.'));
    const parts = Object.entries(adds).filter(([k, ids]) => k !== 'menu items' && ids.length).map(([k, ids]) => `${ids.length} ${KINDS[k] || k}${ids.length === 1 ? '' : 's'}`);
    return parts.length ? `Adds ${parts.join(', ')}` : '';
  }
  function drawChanges() {
    if (!changesBody) return;
    const list = waitingChanges();
    const rows = list.map((w) => `<div class="vs-row" data-unit="${esc(w.unit)}">
        <div class="vs-msg">${esc(WORD[w.change] || w.change)}: ${esc(describeChange(w))}</div>
        ${w.kind === 'extension' && w.change !== 'removed' ? `<div class="vs-meta">${esc(addsOf(w.id))}</div>` : w.kind === 'file' ? '<div class="vs-meta">A file of the app, replaced</div>' : ''}
        <div class="vs-files"><button data-k="accept">Accept</button> <button data-k="undo">Undo</button></div>
      </div>`).join('');
    // Mods the app has changed under since they were written.
    // A copy of a shipped extension, or a replaced file, whose original
    // changed: merge the update in, keep it as it is, or take the new one.
    const mods = modsToUpdate();
    const modRows = mods.map((m) => `<div class="vs-row" data-mod="${esc(m.unit)}">
        <div class="vs-msg">${esc(m.name[0].toUpperCase() + m.name.slice(1))}</div>
        <div class="vs-meta">${m.lines.map((l) => esc(l[0].toUpperCase() + l.slice(1)).replace(/`/g, "")).join("<br>")}</div>
        <div class="vs-files">${m.original
          ? `${m.original.merge === 'clean' ? '<button data-k="merge">Merge</button> ' : agentOff() ? '' : '<button data-k="merge">Merge with the Agent</button> '}<button data-k="keep">Keep Mine</button> <button data-k="new">Take New</button>`
          : `${agentOff() ? '' : '<button data-k="ask">Ask the Agent</button> '}<button data-k="updated">Mark as Updated</button>`}</div>
      </div>`).join('');
    changesBody.innerHTML = `<div class="vs-body">
      <div class="vs-bar"><span class="vs-note grow">${list.length ? 'These are live now, and marked in magenta until you accept them.' : 'Nothing is waiting. Changes to the app show up here, and stay marked until you accept them.'}</span>${list.length > 1 ? '<button data-k="all">Accept All</button>' : ''}</div>
      <div class="vs-list">${rows}</div>
      ${mods.length ? `<div class="vs-bar vs-mods"><span class="vs-note grow">To update for this version of ${esc(NAME)}</span>${mods.length > 1 && !agentOff() ? '<button data-k="ask-all">Ask the Agent</button>' : ''}</div>
      <div class="vs-list">${modRows}</div>` : ''}
    </div>`;
  }
  // Open with nothing in it, the panel closes itself after five seconds.
  let shutting = null, panel = null;
  const nothing = () => !waitingChanges().length && !modsToUpdate().length;
  function shutWhenEmpty() {
    if (!panel || panel.hidden || !nothing()) { clearTimeout(shutting); shutting = null; return; }
    shutting ||= setTimeout(() => { shutting = null; if (nothing()) api.panels.close('changes'); }, 5000);
  }
  const shown = new MutationObserver(shutWhenEmpty);
  api.onDispose(() => { shown.disconnect(); clearTimeout(shutting); });
  api.panels.add({
    id: 'changes',
    name: 'Changes',
    icon: CHANGES_ICON,
    group: 'versions',
    remember: false,   // starts closed: its button glows when something waits
    mount(el) {
      changesBody = el;
      panel = el.closest('.dock-panel');
      shown.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('button[data-k]');
        if (!b) return;
        if (b.dataset.k === 'all') { await acceptChanges(); return; }
        const mod = b.closest('[data-mod]')?.dataset.mod;
        const named = (list) => list.map((m) => m.name).join(', ');
        if (b.dataset.k === 'ask-all' || b.dataset.k === 'ask') {
          const list = b.dataset.k === 'ask' ? modsToUpdate().filter((m) => m.unit === mod) : modsToUpdate();
          draftPrompt(`Update ${named(list)} for this version of ${NAME}. The workspace's CLAUDE.md says what changed under ${list.length === 1 ? 'it' : 'each'}.`);
          return;
        }
        if (b.dataset.k === 'updated') {
          b.disabled = true;
          await window.bridge?.workspace?.modUpdated?.(mod);
          await refreshReview();
          return;
        }
        if (b.dataset.k === 'merge' || b.dataset.k === 'keep' || b.dataset.k === 'new') {
          const m = modsToUpdate().find((x) => x.unit === mod);
          if (!m) return;
          const askAgent = () => draftPrompt(`Merge the app's update into ${m.name}, keeping my changes. Where both changed the same thing, show me both and let me choose, or suggest one that has both for me to say yes to. The workspace's CLAUDE.md says what changed and where the versions are.`);
          if (b.dataset.k === 'merge' && m.original?.merge !== 'clean') { askAgent(); return; }
          const what = mod.startsWith('extensions/') ? `${mod.slice(11)} extension` : mod.slice(4);
          if (b.dataset.k === 'new' && !(await confirm(`Take the app's new ${what} in place of yours?`, { detail: 'Changes made with Agent Backdoor stay in Versions.', ok: 'Take New' }))) return;
          b.disabled = true;
          try {
            const r = await window.bridge.workspace.modChoice(mod, b.dataset.k);
            if (r?.conflicts) askAgent();
            else if (!r?.ok) notify(r?.message || 'That did not work.');
          } catch (err) {
            notify(`Could not do that:\n${err.message}`);
          } finally {
            b.disabled = false;
          }
          await refreshReview();
          return;
        }
        const unit = b.closest('[data-unit]').dataset.unit;
        const w = waitingChanges().find((x) => x.unit === unit);
        if (b.dataset.k === 'accept') { await acceptChanges([unit]); return; }
        if (w && (await confirm(`Undo the change to ${describeChange(w)}?`, { detail: 'It goes back to what you last accepted, as a new version. Your open document is kept.', ok: 'Undo' }))) {
          b.disabled = true;
          try { await rejectChange(unit); } catch (err) { b.disabled = false; notify(`Could not undo it:\n${err.message}`); }
        }
      });
    },
    render() { drawChanges(); },
  });
  api.onDispose(onOff(drawChanges));
  api.onDispose(onReview(() => { drawChanges(); shutWhenEmpty(); stale = true; if (api.panels.isOpen('versions')) draw(); }));
  // Times like "2 min ago" move on; drawn again on opening.
  api.onChange(() => {});
  const closeWatch = setInterval(() => { if (!api.panels.isOpen('versions')) stale = true; }, 30000);
  api.onDispose(() => clearInterval(closeWatch));
}
