// Illustrator's Separations Preview (Window > Separations Preview): Overprint
// Preview, then the process inks with an eye each. While Overprint Preview is
// on and an ink is hidden, the canvas shows only the plates left: an SVG filter
// on the artwork (the artwork, parent pages and canvas layers, not the
// artboards) and CSS stand-ins for colours with ink numbers of their own
// (plates.js says how exact that is). Only the canvas changes, never the
// document or exports, and it all goes off when the panel closes. Objects carry
// no overprint setting, so with every ink shown the canvas is as it always is.

import { ed } from '/js/editor.js';
import { isOpen, onPanel } from '/js/dock.js';
import { INKS, allShown, proxyRules, filterMarkup } from './plates.js';

const ICON = '<circle cx="9" cy="10" r="5.5"/><circle cx="15" cy="10" r="5.5"/><circle cx="12" cy="15" r="5.5"/>';
const EYE = '<svg viewBox="0 0 16 16"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
const FILTER = 'sep-preview';
const LAYERS = ['content', 'parent-art', 'canvas-layers', 'solid-background'];
let body = null;
let overprint = false;
let shown = { c: true, m: true, y: true, k: true };
let applied = '';     // what the canvas has now, so nothing is redone needlessly
let defs = null, style = null;

const q = (k) => body?.querySelector(`[data-k="${k}"]`);

function mount(el) {
  body = el;
  el.classList.add('separations');
  el.innerHTML = `<label class="sep-op"><input type="checkbox" data-k="op"> Overprint Preview</label>
    <div class="sep-list">
      <div class="sep-row" data-ink="all"><button class="sep-eye" title="Show or hide all inks">${EYE}</button><i class="sep-sw cmyk"></i><span>CMYK</span></div>
      ${INKS.map(([k, name, hex]) => `<div class="sep-row" data-ink="${k}"><button class="sep-eye" title="Show or hide ${name}">${EYE}</button><i class="sep-sw" style="background:${hex}"></i><span>${name}</span></div>`).join('')}
    </div>`;
  q('op').addEventListener('change', (e) => { overprint = e.target.checked; render(); });
  el.querySelector('.sep-list').addEventListener('click', (e) => {
    const ink = e.target.closest('.sep-eye') && e.target.closest('.sep-row')?.dataset.ink;
    if (!ink || !overprint) return;
    if (ink === 'all') { const on = !allShown(shown); shown = { c: on, m: on, y: on, k: on }; } else shown = { ...shown, [ink]: !shown[ink] };
    render();
  });
  render();
}

// Puts the preview on the canvas, or takes it off.
function apply() {
  const on = overprint && isOpen('separations') && !allShown(shown);
  const key = on ? `${'cmyk'.split('').map((k) => +shown[k]).join('')}|${JSON.stringify(ed.doc.inks || {})}` : '';
  if (key === applied) return;
  applied = key;
  const canvas = document.getElementById('canvas');
  if (!on) {
    defs?.remove(); style?.remove(); defs = style = null;
    for (const id of LAYERS) document.getElementById(id)?.style.removeProperty('filter');
    return;
  }
  if (!defs) {
    defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.id = 'sep-defs';
    canvas.prepend(defs);
    style = document.createElement('style');
    style.id = 'sep-style';
    document.head.append(style);
  }
  defs.innerHTML = filterMarkup(FILTER, shown);
  style.textContent = proxyRules(ed.doc.inks);
  for (const id of LAYERS) document.getElementById(id)?.style.setProperty('filter', `url(#${FILTER})`);
}

function render() {
  apply();
  if (!body) return;
  q('op').checked = overprint;
  body.querySelector('.sep-list').classList.toggle('off', !overprint);
  for (const row of body.querySelectorAll('.sep-row')) {
    const k = row.dataset.ink;
    row.classList.toggle('hidden', k === 'all' ? !allShown(shown) : !shown[k]);
  }
}

export function activate(api) {
  api.css('separations.css');
  api.panels.add({ id: 'separations', name: 'Separations Preview', label: 'Separation&s Preview', icon: ICON, group: 'align', mount, render });
  let live = true;
  onPanel((name, on) => {
    if (!live || name !== 'separations' || on) return;
    overprint = false;
    shown = { c: true, m: true, y: true, k: true };
    render();
  });
  api.onChange(() => apply());
  api.onDispose(() => { live = false; overprint = false; apply(); body = null; });
}
