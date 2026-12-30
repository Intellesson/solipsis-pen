// Illustrator's Tabs panel (Window > Type > Tabs, Shift+Ctrl+T). The panel
// holds the stop kinds (Left, Centre, Right, Decimal), X, Leader and Align On,
// Clear All and Repeat Tab; the ruler itself floats over the canvas just above
// the selected type (point or area type, lines across), at its zoom, as
// Illustrator's does once snapped to the text. Click the ruler to add a stop of
// the chosen kind, drag one to move it, drag it off the ruler to remove it.
// Stops are text.tabs (app/js/tab-stops.js, cleaned in doc.js), laid out by
// type.js; they belong to the whole type object, not one paragraph.

import { ed, checkpoint, changed, selectedObjects } from '/js/editor.js';
import { findObject } from '/js/doc.js';
import { relayoutNow, layoutOf } from '/js/type.js';
import { toScreen } from '/js/view.js';
import { isOpen, onPanel } from '/js/dock.js';
import { cleanTabs, TAB_KINDS } from '/js/tab-stops.js';

const ICON = '<path d="M3.5 6.5h17M3.5 9.5h17"/><path d="M7 13v6h4M17 13v6h-4"/>';
const KIND_ICON = {
  left: '<path d="M5 3v9h7"/>',
  center: '<path d="M8 3v9M3 12h10"/>',
  right: '<path d="M11 3v9H4"/>',
  decimal: '<path d="M8 3v9M3 12h10"/><circle cx="11" cy="7" r="1" class="solid"/>',
};
const KIND_NAME = { left: 'Left-Justified Tab', center: 'Center-Justified Tab', right: 'Right-Justified Tab', decimal: 'Decimal-Justified Tab' };
let body = null, ruler = null;
let kind = 'left';
let picked = -1;          // the stop picked on the ruler (view state)
let drag = null;

const q = (k) => body?.querySelector(`[data-k="${k}"]`);
const num = (n) => (Math.round(n * 100) / 100).toString();

// The type the stops are for: what is being edited, else the selected type.
function targets() {
  const typing = ed.ui.typing?.id && findObject(ed.doc, ed.ui.typing.id)?.obj;
  const list = typing ? [typing] : selectedObjects();
  return list.filter((o) => o.text && !o.text.path && !o.text.vertical);
}
const tabsOf = (o) => o?.text.tabs || [];

function setTabs(tabs, commit = true) {
  const objs = targets();
  if (!objs.length) return;
  if (commit) checkpoint();
  const clean = cleanTabs(tabs);
  for (const o of objs) {
    const { tabs: _, ...rest } = o.text;
    o.text = clean ? { ...rest, tabs: clean } : rest;
    relayoutNow(o, true);
  }
  changed();
}

// Edits the picked stop.
function editPicked(patch) {
  const tabs = tabsOf(targets()[0]).slice(), s = tabs[picked];
  if (!s) return;
  tabs[picked] = { ...s, ...patch };
  const moved = tabs[picked];
  setTabs(tabs);
  picked = tabsOf(targets()[0]).findIndex((t) => Math.abs(t.x - Math.max(0, moved.x)) < 0.01);
  render();
}

function clearAll() { setTabs([]); picked = -1; render(); }

// Repeat Tab: copies of the picked stop at the distance from the one before
// it (or the left indent), across the ruler.
function repeatTab() {
  const o = targets()[0], tabs = tabsOf(o), s = tabs[picked];
  if (!s) return;
  const prev = picked > 0 ? tabs[picked - 1].x : o.text.indentLeft || 0, step = s.x - prev;
  if (step < 1) return;
  const until = frame(o).width, more = [];
  for (let x = s.x + step; x <= until + 0.01 && more.length < 60; x += step) more.push({ ...s, x });
  setTabs([...tabs, ...more]);
}

const menu = () => [['Clear All', targets().length ? clearAll : null], ['Repeat Tab', tabsOf(targets()[0])[picked] ? repeatTab : null]];

function mount(el) {
  body = el;
  el.classList.add('tabs-panel');
  el.innerHTML = `<div class="tb-kinds">${TAB_KINDS.map((k) => `<button class="ic" data-kind="${k}" title="${KIND_NAME[k]}"><svg viewBox="0 0 16 16">${KIND_ICON[k]}</svg></button>`).join('')}</div>
    <div class="tb-fields">
      <label>X: <input type="text" inputmode="decimal" data-k="x"></label>
      <label>Leader: <input type="text" data-k="leader" maxlength="8"></label>
      <label>Align On: <input type="text" data-k="on" maxlength="1"></label>
    </div>
    <div class="tb-buttons"><button data-k="clear">Clear All</button><button data-k="repeat">Repeat Tab</button></div>`;
  el.querySelector('.tb-kinds').addEventListener('click', (e) => {
    const k = e.target.closest('[data-kind]')?.dataset.kind;
    if (!k) return;
    kind = k;
    if (tabsOf(targets()[0])[picked]) editPicked({ kind: k });
    render();
  });
  q('x').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) editPicked({ x: v }); });
  q('leader').addEventListener('change', (e) => editPicked({ leader: e.target.value }));
  q('on').addEventListener('change', (e) => editPicked({ on: e.target.value || '.' }));
  q('clear').addEventListener('click', clearAll);
  q('repeat').addEventListener('click', repeatTab);
  render();
}

// Where the type's left edge and top are on screen, its width in points and
// the zoom from its own space.
function frame(o) {
  const t = o.text, m = t.m;
  let left = 0, top = t.w ? 0 : -t.size, width = t.w || 0;
  if (t.area) {
    const xs = t.area.flatMap((s) => s.nodes.map((n) => n.x)), ys = t.area.flatMap((s) => s.nodes.map((n) => n.y));
    left = Math.min(...xs); top = Math.min(...ys); width = Math.max(...xs) - left;
  }
  if (!width) width = Math.max(...(layoutOf(o)?.lines || []).map((l) => l.xs[l.xs.length - 1] || 0), 0);
  width = Math.max(width + 36, 216);
  const at = (x, y) => toScreen(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
  const a = at(left, top), b = at(left + 1, top);
  return { left, width, x: a.x, y: a.y, scale: Math.hypot(b.x - a.x, b.y - a.y) };
}

function stopMark(s, i, scale) {
  const x = s.x * scale;
  const line = { left: 5, center: 8, right: 11, decimal: 8 }[s.kind];
  return `<g class="tb-stop${i === picked ? ' picked' : ''}" data-i="${i}" transform="translate(${num(x - line)} 9)"><rect x="2" y="0" width="12" height="14" fill="transparent" stroke="none"/>${KIND_ICON[s.kind]}</g>`;
}

// The ruler over the canvas, while the panel is open and there is type to set.
function placeRuler() {
  const o = isOpen('tabs') ? targets()[0] : null;
  if (!o) { if (ruler) ruler.hidden = true; return; }
  if (!ruler) {
    ruler = document.createElement('div');
    ruler.className = 'tabs-ruler';
    ruler.addEventListener('pointerdown', press);
    document.body.append(ruler);
  }
  const f = frame(o), canvas = document.getElementById('canvas').getBoundingClientRect();
  const W = f.width * f.scale;
  ruler.hidden = false;
  ruler.style.left = `${canvas.left + f.x}px`;
  ruler.style.top = `${canvas.top + f.y - 30}px`;
  ruler.style.width = `${W}px`;
  ruler.dataset.scale = f.scale;
  const step = [1, 2, 4.5, 9, 18, 36, 72, 144, 288].find((s) => s * f.scale >= 7) || 288;
  let ticks = '';
  for (let k = 0, x = 0; x <= f.width; k++, x = k * step) {
    const big = k % 4 === 0;
    const px = Math.round(x * f.scale) + 0.5;
    ticks += `<path d="M${px} ${big ? 1 : 5}V9"/>`;
    if (big && k) ticks += `<text x="${px + 2}" y="7">${num(x)}</text>`;
  }
  ruler.innerHTML = `<svg width="${W}" height="24">${ticks}<path d="M0 9.5H${W}" class="tb-base"/>${tabsOf(o).map((s, i) => stopMark(s, i, f.scale)).join('')}</svg>`;
}

// Pressing the ruler: on a stop picks and drags it, elsewhere adds one there.
function press(e) {
  const o = targets()[0];
  if (!o || e.button !== 0) return;
  e.preventDefault();
  const r = ruler.getBoundingClientRect(), scale = +ruler.dataset.scale || 1;
  const at = (ev) => Math.max(0, (ev.clientX - r.left) / scale);
  const hit = e.target.closest('.tb-stop');
  let tabs = tabsOf(o).slice();
  checkpoint();
  if (hit) {
    picked = +hit.dataset.i;
    kind = tabs[picked].kind;
  } else {
    tabs.push({ x: at(e), kind });
    tabs = cleanTabs(tabs);
    picked = tabs.findIndex((t) => Math.abs(t.x - Math.round(at(e) * 1000) / 1000) < 0.01);
    setTabs(tabs, false);
  }
  const stop = tabs[picked];
  drag = { y: e.clientY, stop };
  const move = (ev) => {
    const off = Math.abs(ev.clientY - drag.y) > 30;
    const moved = { ...drag.stop, x: at(ev) };
    const rest = tabs.filter((_, i) => i !== picked);
    setTabs(off ? rest : [...rest, moved], false);
    ruler.classList.toggle('removing', off);
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    ruler.classList.remove('removing');
    const off = Math.abs(ev.clientY - drag.y) > 30, x = Math.round(at(ev) * 1000) / 1000;
    picked = off ? -1 : tabsOf(targets()[0]).findIndex((t) => Math.abs(t.x - x) < 0.01);
    drag = null;
    render();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  render();
}

function render() {
  placeRuler();
  if (!body || !isOpen('tabs')) return;
  const o = targets()[0], s = tabsOf(o)[picked];
  if (!s) picked = -1;
  for (const b of body.querySelectorAll('[data-kind]')) b.classList.toggle('on', b.dataset.kind === (s?.kind || kind));
  const field = (k, v, on) => { const el = q(k); el.disabled = !on; if (document.activeElement !== el) el.value = v; };
  field('x', s ? num(s.x) : '', !!s);
  field('leader', s?.leader || '', !!s);
  field('on', s?.kind === 'decimal' ? s.on || '.' : '', s?.kind === 'decimal');
  q('clear').disabled = !tabsOf(o).length;
  q('repeat').disabled = !s;
}

export function activate(api) {
  api.css('tabs.css');
  api.panels.add({ id: 'tabs', name: 'Tabs', label: '&Tabs', window: 'Type', key: 'Shift+CmdOrCtrl+T', icon: ICON, group: 'character', mount, render, menu });
  api.onChange(() => { if (!drag) placeRuler(); });
  let live = true;
  onPanel((name) => { if (live && name === 'tabs') placeRuler(); });
  const onResize = () => placeRuler();
  window.addEventListener('resize', onResize);
  api.onDispose(() => { live = false; window.removeEventListener('resize', onResize); ruler?.remove(); ruler = null; body = null; });
}
