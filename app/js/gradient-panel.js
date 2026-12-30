// The Gradient panel (Window > Gradient, Ctrl+F9), laid out as
// Illustrator's: the gradient's thumbnail with the type buttons beside it, the
// angle and Reverse, the ramp with a stop under it for each colour (click the
// ramp to add one, click a stop to pick it; the Color panel then edits its
// colour), and the picked stop's opacity and location under that.

import { ed, changed } from './editor.js';
import { plainHex } from './ink.js';
import {
  currentGradient, editStops, setGradientAngle, solidColor, toGradient, ramp, stopAt, pickStop,
} from './appearance.js';
import { $, setField, bindNumber, round, icon16 } from './fields.js';
import { showPanel } from './dock.js';

const percent = (v) => Math.min(100, Math.max(0, v)) / 100;

export function mountGradient(root) {
  root.classList.add('gradient-panel');
  root.innerHTML = `<div class="gp-top">
      <button id="g-thumb" class="gp-thumb" title="Gradient fill: click to apply"></button>
      <div class="gp-side">
        <div class="gp-line"><span class="lab">Type:</span><span class="icons">
          <button class="ic" data-gkind="linear" title="Linear Gradient">${icon16('<defs><linearGradient id="gk-l"><stop offset="0" stop-color="#eee"/><stop offset="1" stop-color="#333"/></linearGradient></defs><rect x="2" y="3" width="12" height="10" fill="url(#gk-l)" stroke="#111" stroke-width="1"/>')}</button>
          <button class="ic" data-gkind="radial" title="Radial Gradient">${icon16('<defs><radialGradient id="gk-r"><stop offset="0" stop-color="#eee"/><stop offset="1" stop-color="#333"/></radialGradient></defs><rect x="2" y="3" width="12" height="10" fill="url(#gk-r)" stroke="#111" stroke-width="1"/>')}</button>
          <button class="ic" id="g-solid" title="Make solid (Color)">${icon16('<rect x="2" y="3" width="12" height="10" class="solid" stroke="#111" stroke-width="1"/>')}</button>
        </span></div>
        <div class="gp-line"><span class="lab" title="Angle">${icon16('<path d="M2.5 13.5h11M2.5 13.5L11 4"/><path d="M8 13.5a5.5 5.5 0 0 0-1.6-3.9"/>')}</span><input type="number" id="g-angle" class="short" title="Angle"><span class="unit">°</span>
          <button class="ic" id="g-reverse" title="Reverse Gradient">${icon16('<path d="M3 5.5h10l-2.5-2.5M13 10.5H3l2.5 2.5"/>')}</button></div>
      </div>
    </div>
    <div id="g-edit">
      <div class="gp-ramp-row"><div id="g-bar" title="Click to add a stop"></div>
        <button class="ic" id="g-remove" title="Delete Stop">${icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>')}</button></div>
      <div class="gp-line"><span class="lab">Color:</span><input type="color" id="g-color" title="The picked stop's colour">
        <span class="lab">Opacity:</span><input type="number" id="g-alpha" class="short" min="0" max="100"><span class="unit">%</span></div>
      <div class="gp-line"><span class="lab">Location:</span><input type="number" id="g-offset" class="short" min="0" max="100" title="Location"><span class="unit">%</span></div>
    </div>
    <p class="gp-none panel-note" id="g-none">Select a filled object, then choose a type to give it a gradient.</p>`;

  for (const b of root.querySelectorAll('[data-gkind]')) b.addEventListener('click', () => toGradient(b.dataset.gkind));
  $('g-solid').addEventListener('click', solidColor);
  $('g-thumb').addEventListener('click', () => { if (!currentGradient()) toGradient('linear'); });
  const bar = $('g-bar');
  bar.addEventListener('click', (e) => {
    const stop = e.target.closest('[data-stop]');
    if (stop) {
      pickStop(Number(stop.dataset.stop));
      changed('style');
      return;
    }
    // Clicking the ramp adds a stop, in the colour of the one nearest to it.
    const r = bar.getBoundingClientRect(), at = percent(((e.clientX - r.left) / r.width) * 100);
    editStops((stops) => {
      const near = stops.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
      const s = [at, near[1], near[2]];
      stops.push(s);
      return s;
    });
  });
  // Double-clicking a stop edits its colour in the Color panel, as in Illustrator.
  bar.addEventListener('dblclick', (e) => { if (e.target.closest('[data-stop]')) showPanel('color'); });
  $('g-color').addEventListener('change', (e) => editStops((s) => { s[stopAt()][1] = plainHex(e.target.value, ed.doc); }));
  bindNumber('g-offset', (v) => editStops((s) => { s[stopAt()][0] = percent(v); }));
  bindNumber('g-alpha', (v) => editStops((s) => { s[stopAt()][2] = percent(v); }));
  bindNumber('g-angle', setGradientAngle);
  $('g-reverse').addEventListener('click', () => editStops((s) => { for (const x of s) x[0] = 1 - x[0]; }));
  $('g-remove').addEventListener('click', () => {
    if (!(currentGradient()?.stops.length > 2)) return;
    editStops((s) => {
      const i = stopAt();
      s.splice(i, 1);
      return s[Math.max(0, i - 1)];
    });
  });

  return () => {
    const g = currentGradient();
    for (const b of root.querySelectorAll('[data-gkind]')) b.classList.toggle('active', g?.kind === b.dataset.gkind);
    $('g-thumb').style.background = g ? (g.kind === 'radial' ? `radial-gradient(${g.stops.map(([o, c]) => `${c} ${o * 100}%`).join(', ')})` : ramp(g.stops)) : '';
    $('g-thumb').classList.toggle('empty', !g);
    $('g-edit').hidden = !g;
    $('g-none').hidden = !!g;
    $('g-angle').disabled = $('g-reverse').disabled = !g;
    if (!g) return;
    const i = Math.min(stopAt(), g.stops.length - 1);
    pickStop(i);
    const s = g.stops[i];
    bar.style.setProperty('--ramp', ramp(g.stops));
    bar.innerHTML = g.stops.map(([o, c], k) => (
      `<button data-stop="${k}"${k === i ? ' class="active"' : ''} style="left:${o * 100}%;background:${c}" title="Stop ${k + 1}"></button>`
    )).join('');
    $('g-remove').disabled = g.stops.length < 3;
    setField($('g-color'), s[1]);
    setField($('g-offset'), Math.round(s[0] * 100));
    setField($('g-alpha'), Math.round(s[2] * 100));
    setField($('g-angle'), round((-Math.atan2(g.m[1], g.m[0]) * 180) / Math.PI) || 0);
  };
}
