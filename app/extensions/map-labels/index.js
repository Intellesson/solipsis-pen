// Map Labels, for the Role Play medium: place names as ordinary type. The Label
// tool puts one where the map is clicked and the panel's Name field takes the
// wording; the panel's settings are the picked style's, or the selected type's.

import { ed, changed, checkpoint, select, selectedObjects, insertObjects } from '/js/editor.js';
import { newPath, eachObject, DEFAULT_STYLE } from '/js/doc.js';
import { setSubpaths, subpaths } from '/js/geometry.js';
import { relayout, typeStyle } from '/js/type.js';
import { fontFamilies, fontStyles, firstFont } from '/js/fonts.js';
import { boardAt } from '/js/artboards.js';
import { chooseTool } from '/js/toolbar.js';
import { showPanel, isOpen } from '/js/dock.js';
import { ID } from '/js/brand.js';
import { esc } from '/js/fields.js';
import { layerFor } from '/ext/role-play/index.js';
import { controls } from '/js/setting-rows.js';

const KEY = `${ID}.map-labels`, HEX = /^#[0-9a-f]{6}$/i;
const SERIF = ['Palatino Linotype', 'Book Antiqua', 'Georgia', 'Times New Roman'];
const STYLES = {
  region: { name: 'Region', text: 'THE REGION', fonts: ['Cinzel', 'Trajan Pro', 'Trajan Pro 3', ...SERIF], size: 64, tracking: 300, fill: '#4a2f1c', halo: 3, haloColor: '#f3e7c9' },
  city: { name: 'City', text: 'City', fonts: ['IM FELL English SC', 'IM FELL English', 'Chomsky', 'Old English Text MT', 'UnifrakturCook', ...SERIF], size: 40, tracking: 0, fill: '#2b1d12', halo: 4, haloColor: '#f6ecd4' },
  town: { name: 'Town', text: 'Town', fonts: ['IM FELL English', 'Sylfaen', ...SERIF], size: 24, tracking: 10, fill: '#2b1d12', halo: 3, haloColor: '#f6ecd4' },
  water: { name: 'Water', text: 'The Water', fonts: ['Gabriola', 'Monotype Corsiva', ...SERIF], size: 44, tracking: 60, fill: '#1f4a63', halo: 2, haloColor: '#d5e8ef' },
  room: { name: 'Room', text: 'Room', fonts: SERIF, size: 20, tracking: 0, fill: '#1d1713', halo: 3, haloColor: '#ffffff' },
  number: { name: 'Number', text: '1', fonts: SERIF, size: 28, tracking: 0, fill: '#ffffff', halo: 5, haloColor: '#2b1d12' },
  note: { name: 'Note', text: 'Note', fonts: ['Segoe Print', 'Caveat', 'Comic Sans MS', ...SERIF], size: 16, tracking: 0, fill: '#6a1f1a', halo: 2, haloColor: '#ffffff' },
};
let set = { style: 'town', own: {} };
try {
  const s = JSON.parse(localStorage.getItem(KEY) || '{}');
  if (Object.hasOwn(STYLES, s.style)) set.style = s.style;
  for (const k of Object.keys(STYLES)) {
    const o = s.own?.[k], out = {};
    if (!o) continue;
    if (typeof o.family === 'string' && o.family.length < 100) out.family = o.family;
    for (const [q, lo, hi] of [['size', 4, 400], ['tracking', -100, 1000], ['halo', 0, 30]]) if (o[q] >= lo && o[q] <= hi) out[q] = o[q];
    for (const q of ['fill', 'haloColor']) if (HEX.test(o[q])) out[q] = o[q];
    set.own[k] = out;
  }
} catch { /* the defaults */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* full: not kept */ } };

const found = {};   // style -> the font it gets here
const lookOf = (k) => ({ family: found[k] || 'Georgia', ...STYLES[k], ...set.own[k] });
const faceOf = async (family) => { const all = await fontStyles(family); return all.includes('Regular') ? 'Regular' : all[0] || 'Regular'; };
const labels = () => selectedObjects().filter((o) => o.text);

// The halo is ext.halo ({ width, color }), an outline drawn under the letters.
const cleanHalo = (h) => (h && h.width > 0 && h.width <= 30 && HEX.test(h.color) ? { width: h.width, color: h.color } : undefined);
function setHalo(o, l) {
  const { halo, ...rest } = o.ext || {};
  if (l.halo > 0) o.ext = { ...rest, halo: { width: l.halo, color: l.haloColor } };
  else if (Object.keys(rest).length) o.ext = rest;
  else delete o.ext;
}
function markup(o, { d, extra }) {
  if (!o.text || o.text.runs?.length || typeof o.fill !== 'string' || o.stroke !== 'none') return null;
  return `<g${o.opacity < 1 ? ` opacity="${o.opacity}"` : ''}${o.blend ? ` style="mix-blend-mode:${o.blend}"` : ''}${extra}><path d="${d}" fill="none" stroke="${o.ext.halo.color}" stroke-width="${o.ext.halo.width * 2}" stroke-linejoin="round"/><path d="${d}" fill="${o.fill}"/></g>`;
}
function art(o) {
  if (!o.text || o.text.runs?.length || typeof o.fill !== 'string' || o.stroke !== 'none') return null;
  const part = (look) => Object.assign(setSubpaths(newPath([], true, { ...DEFAULT_STYLE, stroke: 'none', ...look }, 'Label'), structuredClone(subpaths(o))), { opacity: o.opacity, visible: o.visible, locked: o.locked });
  return [part({ fill: 'none', stroke: o.ext.halo.color, strokeWidth: o.ext.halo.width * 2, join: 'round' }), part({ fill: o.fill })];
}
async function setLook(o, l) {
  const { runs, ...text } = o.text, style = await faceOf(l.family);
  o.text = { ...text, family: l.family, style, size: l.size, tracking: l.tracking };
  Object.assign(o, { fill: l.fill, stroke: 'none' });
  setHalo(o, l);
  await relayout(o, true);
}
function nextNumber() {
  let most = 0;
  for (const [o] of eachObject(ed.doc)) if (o.name === 'Number' && /^\d{1,4}$/.test(o.text?.content)) most = Math.max(most, Number(o.text.content));
  return String(most + 1);
}

// Puts a label with its middle at x, y.
export async function placeLabel(content, x, y, k = set.style, look = lookOf(k)) {
  checkpoint();
  const layer = layerFor('labels');
  if (!layer) return null;
  const o = newPath([], true, { ...DEFAULT_STYLE, fill: look.fill, stroke: 'none' }, STYLES[k].name);
  setHalo(o, look);
  o.text = { ...typeStyle, content, family: look.family, style: await faceOf(look.family), size: look.size, leading: 0, tracking: look.tracking, align: 'center', w: 0, m: [1, 0, 0, 1, x, y + look.size * 0.34], glyphs: [] };
  insertObjects(layer, [o]);
  changed();
  await relayout(o, true);
  return o;
}

const tool = {
  cursor: 'text',
  down(p) {
    const b = boardAt(p.x, p.y);
    if (b && b.id !== ed.doc.activeArtboard) ed.doc.activeArtboard = b.id;
    const k = set.style;
    placeLabel(k === 'number' ? nextNumber() : STYLES[k].text, p.x, p.y, k).then((o) => {
      if (!o) return;
      select([o.id]);
      if (!isOpen('map-labels')) showPanel('map-labels');
      if (k !== 'number') setTimeout(() => { const f = [...document.querySelectorAll('.ml-name')].find((e) => e.offsetParent); f?.focus(); f?.select(); }, 60);
    });
  },
  move() {}, up() {},
};

const views = new Set(), renderAll = () => { for (const v of views) v(); };
let step = false;
function read(k) {
  const o = labels()[0];
  if (!o) return lookOf(set.style)[k];
  if (k === 'fill') return typeof o.fill === 'string' ? o.fill : '#000000';
  if (k === 'halo') return o.ext?.halo?.width || 0;
  if (k === 'haloColor') return o.ext?.halo?.color || lookOf(set.style).haloColor;
  return o.text[k];
}
function write(k, v) {
  const objs = labels();
  if (!objs.length) { set.own[set.style] = { ...set.own[set.style], [k]: v }; save(); return; }
  if (!step) { checkpoint(); step = true; }
  for (const o of objs) {
    if (k === 'fill') { o.fill = v; if (o.text.runs) o.text = (({ runs, ...t }) => t)(o.text); } else if (k === 'halo' || k === 'haloColor') { setHalo(o, { halo: o.ext?.halo?.width || 0, haloColor: o.ext?.halo?.color || read('haloColor'), [k]: v }); }
    else if (k === 'family') { faceOf(v).then((style) => { const { runs, ...t } = o.text; o.text = { ...t, family: v, style }; relayout(o, true); }); continue; } else { const { runs, ...t } = o.text; o.text = { ...t, [k]: v }; }
    if (k !== 'halo' && k !== 'haloColor') relayout(o, true);
  }
  changed();
}
function mount(body) {
  body.insertAdjacentHTML('beforeend', `<div class="mp-grid ml-styles">${Object.entries(STYLES).map(([k, s]) => `<button type="button" class="mp-item" data-style="${k}" title="${esc(s.name)}"><b></b><span>${esc(s.name)}</span></button>`).join('')}</div><label class="set-row"><span>Name</span><input class="ml-name" type="text" maxlength="200" spellcheck="false"></label>`);
  const name = body.querySelector('.ml-name'), grid = body.querySelector('.ml-styles');
  name.addEventListener('input', () => {
    const o = labels()[0];
    if (!o) return;
    if (!step) { checkpoint(); step = true; }
    const { runs, ...t } = o.text;
    o.text = { ...t, content: name.value || ' ' };
    relayout(o, true);
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); name.blur(); } });
  body.addEventListener('change', () => { step = false; });
  body.addEventListener('focusout', () => { step = false; });
  grid.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-style]')?.dataset.style;
    if (!k) return;
    set.style = k;
    save();
    const objs = labels();
    if (objs.length) { checkpoint(); for (const o of objs) await setLook(o, lookOf(k)); } else if (ed.tool !== 'map-label') chooseTool('map-label');
    renderAll();
  });
  const fields = [
    { key: 'family', label: 'Font', kind: 'select', options: [] },
    { key: 'size', label: 'Size', kind: 'range', min: 4, max: 400, title: 'Points; a square is 72' }, { key: 'tracking', label: 'Spacing', kind: 'range', min: -100, max: 1000, step: 5, title: 'Thousandths of the size' },
    { key: 'fill', label: 'Color', kind: 'color' }, { key: 'halo', label: 'Halo', kind: 'range', max: 30, step: 0.5, title: 'Points' }, { key: 'haloColor', label: 'Halo Color', kind: 'color' },
  ];
  const ui = controls(body, fields, { read, write, reset() { delete set.own[set.style]; save(); const objs = labels(); if (objs.length) { checkpoint(); for (const o of objs) setLook(o, lookOf(set.style)); } } });
  const fonts = body.querySelector('[data-c="family"]');
  const draw = () => {
    if (!body.isConnected) return;
    const o = labels()[0];
    for (const b of grid.children) {
      const l = lookOf(b.dataset.style), t = b.firstElementChild;
      b.classList.toggle('active', b.dataset.style === set.style);
      t.textContent = b.dataset.style === 'number' ? '12' : 'Ab';
      t.style.fontFamily = `"${l.family.replace(/["\\]/g, '')}"`;
      t.style.color = l.fill;
      t.style.webkitTextStroke = '';
      t.style.background = l.haloColor;
    }
    name.disabled = !o;
    if (document.activeElement !== name) name.value = o ? o.text.content : '';
    ui.render();
  };
  fontFamilies().then((all) => { fonts.innerHTML = all.map((f) => `<option>${esc(f)}</option>`).join(''); draw(); });
  views.add(draw);
  draw();
}

export function activate(api) {
  api.css('labels.css');
  api.doc.extend('halo', cleanHalo);
  api.render.object('halo', markup, { art });
  for (const [k, s] of Object.entries(STYLES)) firstFont(s.fonts).then((f) => { found[k] = f; renderAll(); });
  api.panels.add({ id: 'map-labels', name: 'Labels', label: 'La&bels', icon: '<path d="M3 6h14l4 5-4 5H3l3-5z"/><path d="M9 11h7M5 20h14"/>', group: 'map-terrain', mount, render: renderAll });
  api.tools.add({ id: 'map-label', name: 'Label Tool', slot: 'map-terrain', icon: '<path d="M3 6h14l4 6-4 6H3l3-6z"/><path d="M9 12h7"/>', handlers: tool, description: 'Puts a place name on a map, in the style picked in the Labels panel.', features: ['Click, then type the name', 'Room numbers count up'] });
  api.agent.tool({
    name: 'map_labels', kind: 'edit',
    description: `Puts names on the active map (the Role Play medium): labels: [{ text, at: [x, y] (the middle, in squares from the top left), style, size (points, a square is 72), color }]. Styles: ${Object.keys(STYLES).join(', ')}.`,
    input_schema: { type: 'object', properties: { labels: { type: 'array' } }, required: ['labels'] },
    label: (a) => `Label ${a.labels?.length === 1 ? a.labels[0].text : `${a.labels?.length || ''} places`}`,
    async run(a) {
      if (!api.medium.is()) throw new Error('This document is not a map. run_command role-play.convert, or the user chooses Medium > Role Play.');
      const { activeBoard } = await import('/js/doc.js'), b = activeBoard(ed.doc), out = [];
      for (const l of a.labels) {
        if (typeof l.text !== 'string' || !l.text || !l.at?.slice(0, 2).every(Number.isFinite)) throw new Error('Each label needs text and at: [x, y].');
        const k = Object.hasOwn(STYLES, l.style) ? l.style : 'town', look = lookOf(k);
        if (l.size >= 4 && l.size <= 400) look.size = l.size;
        if (HEX.test(l.color)) look.fill = l.color;
        const o = await placeLabel(l.text.slice(0, 500), b.x + l.at[0] * 72, b.y + l.at[1] * 72, k, look);
        if (!o) throw new Error('The labels layer is locked or hidden.');
        out.push(`${api.agent.names.short(o.id, 'o')} "${l.text}"`);
      }
      return `Placed ${out.join(', ')}.`;
    },
  });
  api.onDispose(() => views.clear());
}
