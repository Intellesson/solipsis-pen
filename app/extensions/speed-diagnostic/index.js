// Speed Diagnostic (Window > Speed Diagnostic, Extensions > Speed Diagnostic):
// notices when the mouse has slowed down a lot over the canvas (watch.js),
// works out what is holding it up (diagnose.js) and lists it, with a button
// for each cause something can be done about. It never pops up: its dock
// button glows and the status bar names the cause. Test Drawing times the
// canvas with one kind of artwork hidden at a time. Everything stays on this
// computer: the past slowdowns are in localStorage, <id>.speed-diagnostic.

import { ed, flash } from '/js/editor.js';
import { run } from '/js/commands.js';
import { TOOLS } from '/js/toolbar.js';
import { ID } from '/js/brand.js';
import { esc, part } from '/js/fields.js';
import { isOpen, showPanel, closePanel, onPanel, panelName } from '/js/dock.js';
import { openLibrary } from '/js/extensions-library.js';
import { atWork, paused } from '/js/halt.js';
import { togglePause } from '/js/pause.js';
import * as loading from '/js/loading.js';
import * as memory from '/js/memory.js';
import { watch } from './watch.js';
import { causes } from './diagnose.js';
import { testDrawing } from './test-drawing.js';

const PANEL = 'speed-diagnostic', KEY = `${ID}.speed-diagnostic`, AGAIN = 20000, PAST = 20;
const ICON = '<path d="M4.2 17.5a9 9 0 1 1 15.6 0"/><path d="M12 13.5l4.2-5"/><circle cx="12" cy="14" r="1.6" class="solid"/>';
const GB = 1024 ** 3;
const count = (n) => n.toLocaleString('en-GB');
const per = (v) => `${Math.round(v * 100)}%`;
const gb = (n) => `${(n / GB).toFixed(1)} GB`;

let root = null, now = null, slow = false, testing = false, tested = null, names = new Map(), looked = 0;
let past = [];
try { past = (JSON.parse(localStorage.getItem(KEY)) || []).filter((p) => p && typeof p.time === 'number' && Array.isArray(p.causes)).slice(0, PAST); } catch { /* none kept */ }

// The app's own files as people know them; a panel's by its panel.
const FILES = {
  'render.js': 'Outlines and handles', 'overlay-ink.js': 'Outlines and handles', 'markup.js': 'Redrawing artwork', 'hit.js': 'Finding what is under the mouse',
  'snap.js': 'Smart Guides', 'claude.js': 'Agent Backdoor', 'type.js': 'Setting type', 'properties.js': 'Properties', 'boards.js': 'Pages', 'trace.js': 'Image Trace', 'tabs.js': 'Document tabs',
};
const PANELS = { 'layers-panel.js': 'layers', 'swatches.js': 'swatches', 'color-panel.js': 'color', 'gradient-panel.js': 'gradient', 'stroke-panel.js': 'stroke', 'artboards-panel.js': 'pages', 'asset-export.js': 'assets' };

// A cause in words, and what can be done: { text, label, act }.
function say(c, tool) {
  switch (c.id) {
    case 'extension': return { text: names.get(c.of) || c.of, ...(c.of !== PANEL && { label: 'Turn Off…', act: () => openLibrary({ query: names.get(c.of) || c.of }) }) };
    case 'tool': return { text: TOOLS[tool]?.[0] || 'The tool in hand' };
    case 'app': {
      const p = PANELS[c.of];
      if (p) return { text: `${panelName(p)} panel`, ...(isOpen(p) && { label: 'Close', act: () => closePanel(p) }) };
      if (c.of === 'snap.js' && ed.snap) return { text: FILES[c.of], label: 'Turn Off', act: () => run('view.smart-guides') };
      return { text: FILES[c.of] || c.of };
    }
    case 'code': return { text: 'The app itself' };
    case 'selection': return { text: `${count(c.count)} objects selected`, label: 'Deselect', act: () => run('edit.deselect') };
    case 'drawing': return { text: `Drawing ${count(c.count)} objects${c.effects ? `, ${count(c.effects)} with effects` : ''}`, label: ed.outline ? null : 'Outline View', act: () => run('view.outline') };
    case 'others': return { text: `Other programs, ${per(c.used)} of the processor` };
    case 'busy': return { text: c.name, ...(!paused() && { label: 'Pause', act: togglePause }) };
    case 'heap': return { text: `Memory, ${gb(c.used)} of ${gb(c.limit)}`, label: 'Clear Leftovers', act: () => memory.sweep().then(() => flash(`${gb(memory.used())} in use.`)) };
    case 'memory': return { text: `Computer's memory, ${gb(c.free)} left` };
    default: return { text: 'No clear cause' };
  }
}

const HEAVY = '#content [filter], #content [mask], #content [style*="mix-blend-mode"], #content [style*="filter"]';
function inFront() {
  let objects = 0;
  for (const l of ed.doc.layers) objects += l.objects.length;
  return { objects, selected: ed.selection.size, effects: document.querySelectorAll(HEAVY).length, pictures: document.querySelectorAll('#content image').length };
}

async function diagnose(measured) {
  looked = performance.now();
  const tool = ed.ui.temp || ed.tool, name = ed.name || '';
  const busy = [];
  if (loading.busy()) busy.push({ id: 'loading', name: 'A file or job in progress' });
  const working = document.getElementById('claude-working');
  if (atWork() || (working && !working.hidden)) busy.push({ id: 'agent', name: 'Agent Backdoor at work' });
  const facts = inFront(), load = await window.bridge?.load?.().catch(() => null);
  const m = { ...measured, ...facts, heap: memory.used(), limit: Number.isFinite(memory.limit()) ? memory.limit() : 0, free: load?.free || 0, others: load?.others || 0, busy };
  const found = causes(m);
  const entry = {
    time: Date.now(), doc: name, tool, frame: m.frame, wait: m.wait,
    causes: found.map((c) => ({ ...c, text: say(c, tool).text })),
    facts: { ...facts, zoom: Math.round(ed.view.zoom * 100) / 100, code: Math.round(m.code), draw: Math.round(m.draw), total: Math.round(m.total), heap: m.heap, limit: m.limit, load, places: m.places.slice(0, 6), sampled: m.sampled, panels: document.querySelectorAll('.dock-panel.open').length },
  };
  past = [entry, ...past].slice(0, PAST);
  try { localStorage.setItem(KEY, JSON.stringify(past)); } catch { /* full: kept for this session */ }
  tested = null;
  if (!isOpen(PANEL)) {
    flag(true);
    flash(`Slow mouse: ${entry.causes[0]?.text || 'No clear cause'}`);
  }
  draw();
  return entry;
}

const button = () => document.querySelector(`.dock-btn[data-dock="${PANEL}"]`);
let flagged = false;
function flag(on) { flagged = on; button()?.toggleAttribute('data-flag', on); }

const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function speedLine() {
  const el = root && part(root, 'now');
  if (!el) return;
  el.textContent = now === null ? '' : `${Math.min(60, Math.round(1000 / Math.max(1, now)))} a second`;
  root.classList.toggle('slow', slow);
}
function draw() {
  if (!root?.isConnected) return;
  speedLine();
  part(root, 'busy').hidden = !testing;
  part(root, 'test').disabled = testing || loading.busy();
  const last = past[0];
  part(root, 'copy').disabled = !last;
  const list = part(root, 'causes');
  list.replaceChildren(...(last ? last.causes : []).map((c) => {
    const { text, label, act } = say(c, last.tool), row = document.createElement('div');
    row.className = 'spd-row';
    row.innerHTML = `<span class="spd-text">${esc(c.text || text)}</span><span class="spd-share">${c.share == null ? '' : per(c.share)}</span>`;
    if (c.where) row.title = c.where;
    if (c.share != null) row.style.setProperty('--share', per(c.share));
    if (label && act) {
      const b = Object.assign(document.createElement('button'), { className: 'small', textContent: label });
      b.addEventListener('click', act);
      row.append(b);
    }
    return row;
  }));
  if (last && !last.causes.length) list.innerHTML = '<div class="spd-none">No clear cause</div>';
  if (!last) list.innerHTML = '<div class="spd-none">No slowdowns</div>';
  const t = part(root, 'tested');
  t.hidden = !tested;
  if (tested) {
    t.innerHTML = `<h4>Drawing</h4><div class="spd-row"><span class="spd-text">Everything shown</span><span class="spd-share">${tested.all} ms</span></div>${tested.parts.filter((p) => p.saves).sort((a, b) => a.ms - b.ms).map((p) => `<div class="spd-row saves"><span class="spd-text">Without ${esc(p.name)}</span><span class="spd-share">${p.ms} ms</span></div>`).join('') || '<div class="spd-none">Nothing stands out</div>'}`;
  }
  part(root, 'past-title').hidden = past.length < 1;
  part(root, 'past').innerHTML = past.map((p) => `<div class="spd-past"><span>${esc(when(p.time))}</span><span class="spd-text" title="${esc(p.doc)}">${esc(p.causes[0]?.text || 'No clear cause')}</span><span class="spd-share">${p.frame} ms</span></div>`).join('');
}

// Everything known, in words an agent or a person can use.
export function report() {
  if (!past.length) return 'No slowdowns of the mouse have been noticed.';
  const one = (p) => [
    `${when(p.time)}, ${p.doc || 'untitled'}, ${TOOLS[p.tool]?.[0] || p.tool}: a frame every ${p.frame} ms (17 is smooth), each move waited ${p.wait} ms.`,
    ...p.causes.map((c) => `- ${c.text}${c.share == null ? '' : `: ${per(c.share)} of the time`}${c.where ? ` (${c.where})` : ''}`),
    `Measured: ${JSON.stringify(p.facts)}`,
  ].join('\n');
  return `${past.slice(0, 5).map(one).join('\n\n')}${tested ? `\n\nDrawing test: ${JSON.stringify(tested)}` : ''}`;
}

async function test() {
  if (testing || loading.busy() || ed.ui.dragging) return null;
  testing = true;
  draw();
  try { tested = await testDrawing(); } finally { testing = false; draw(); }
  return tested;
}

function mount(el) {
  root = el;
  el.classList.add('spd-panel');
  el.innerHTML = `<div class="spd-now"><span>Mouse</span><b data-k="now"></b></div>
    <div class="busy-bar" data-k="busy" hidden></div>
    <div data-k="causes"></div>
    <div data-k="tested" hidden></div>
    <h4 data-k="past-title" hidden><span>Past Slowdowns</span><button class="small" data-k="clear">Clear</button></h4><div class="spd-list" data-k="past"></div>
    <div class="asset-foot"><span></span><button class="small" data-k="copy">Copy Report</button><button class="small" data-k="test">Test Drawing</button></div>`;
  part(el, 'test').addEventListener('click', test);
  part(el, 'clear').addEventListener('click', () => { past = []; tested = null; localStorage.removeItem(KEY); flag(false); draw(); });
  part(el, 'copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(report()); flash('Report copied.'); } catch { flash('Could not copy the report.'); }
  });
  draw();
}

export async function activate(api) {
  api.css('speed.css');
  api.panels.add({ id: PANEL, name: 'Speed Diagnostic', label: 'Speed &Diagnostic', icon: ICON, group: 'layers', mount, render: () => {} });
  api.commands.add('speed.diagnostic', () => showPanel(PANEL), { label: 'S&peed Diagnostic', menu: 'E&xtensions' });
  api.agent.tool({
    name: 'speed_diagnostic',
    description: 'When the mouse has slowed down over the canvas and why: the last slowdowns noticed, each with its causes (their share of the time and the file and function the time went to) and what was measured.',
    input_schema: { type: 'object', properties: {} },
    kind: 'read',
    label: () => 'Read the Speed Diagnostic',
    run: () => report(),
  });
  api.onDispose(watch(document.getElementById('canvas'), {
    // Not while a file loads or a test runs, nor again at once for the same slowness.
    ready: () => !testing && !loading.busy() && (!looked || performance.now() - looked > AGAIN),
    speed: (ms, is) => {
      if (testing) return;
      now = ms; slow = is;
      if (flagged && !button()?.hasAttribute('data-flag')) flag(true);
      if (isOpen(PANEL)) speedLine();
    },
    slow: (m) => { diagnose(m).catch((err) => console.error(err)); },
  }));
  api.onDispose(onPanel((name, on) => { if (name === PANEL && on) { flag(false); draw(); } }) || (() => {}));
  api.onDispose(() => { root = null; });
  window.bridge?.extensions?.().then((r) => { for (const e of r?.extensions || r || []) names.set(e.id, e.name); }).catch(() => {});
}

// For trying it from DevTools.
export const debug = { test, diagnose, past: () => past, again: () => { looked = 0; } };
