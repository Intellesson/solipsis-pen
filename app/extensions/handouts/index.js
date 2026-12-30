// Handouts: wanted posters, letters, scrolls and item cards as new documents
// of ordinary type and shapes. What each asks for is in KINDS; its make() lays
// it out with the few helpers here.

import { ed, setDocument, insertObjects, changed } from '/js/editor.js';
import { newDocument, newPath, newLayer, uid, groupLooks, DEFAULT_STYLE } from '/js/doc.js';
import { node, rectNodes, ellipseNodes, setSubpaths } from '/js/geometry.js';
import { parsePathData } from '/js/paths.js';
import { relayout, typeStyle } from '/js/type.js';
import { firstFont, fontStyles } from '/js/fonts.js';
import { freshTab, untitledName } from '/js/tabs.js';
import { ask, tell } from '/js/dialog.js';
import { resetModes } from '/js/boards.js';
import { fitArtboard } from '/js/view.js';
import { finishType } from '/js/tools/type.js';
import { busy } from '/js/loading.js';

const SERIF = ['Palatino Linotype', 'Book Antiqua', 'Georgia', 'Times New Roman'];
const FONTS = { poster: ['Rokkitt', 'Rockwell', 'Playbill', ...SERIF], black: ['Chomsky', 'Old English Text MT', 'UnifrakturCook', ...SERIF], hand: ['Gabriola', 'Monotype Corsiva', 'Segoe Script', ...SERIF], body: SERIF };

// ---------- helpers ----------

const shape = (nodes, fill, name, more = {}) => newPath(nodes, true, { ...DEFAULT_STYLE, fill, stroke: 'none', ...more }, name);
const lineOf = (d, stroke, width, name = 'Line') => { const o = newPath([], false, { ...DEFAULT_STYLE, fill: 'none', stroke, strokeWidth: width, cap: 'round' }, name); return setSubpaths(o, parsePathData(d)); };
const seeded = (s) => () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
const mix = (hex, to, by) => `#${[1, 3, 5].map((i) => { const a = parseInt(hex.slice(i, i + 2), 16), b = parseInt(to.slice(i, i + 2), 16); return Math.round(a + (b - a) * by).toString(16).padStart(2, '0'); }).join('')}`;

// A sheet of old paper: its edge worn by wear (0-100), stained by stains.
function paper(w, h, { color, wear, stains }, inset = 12) {
  const rnd = seeded(4711), pts = [], amp = (wear / 100) * inset, step = 9;
  const run = (x0, y0, x1, y1) => { const len = Math.hypot(x1 - x0, y1 - y0), m = Math.round(len / step), nx = (y1 - y0) / len, ny = -(x1 - x0) / len; let drift = 0; for (let i = 0; i < m; i++) { drift = drift * 0.8 + (rnd() - 0.5) * 0.7; const off = Math.max(-1, Math.min(1, drift + (rnd() < 0.05 ? -0.8 : 0))) * amp; pts.push(node(x0 + ((x1 - x0) * i) / m + nx * off, y0 + ((y1 - y0) * i) / m + ny * off)); } };
  const a = wear > 0 ? inset : 0;
  if (a) { run(a, a, w - a, a); run(w - a, a, w - a, h - a); run(w - a, h - a, a, h - a); run(a, h - a, a, a); }
  const sheet = shape(a ? pts : rectNodes(0, 0, w, h), color, 'Paper', a ? { stroke: mix(color, '#5b3a1a', 0.5), strokeWidth: 1.2 } : {});
  const out = [sheet], g = uid(), dark = mix(color, '#6b4520', 0.75);
  if (stains > 0) {
    groupLooks.set(g, { name: 'Stains' });
    const spot = (x, y, r, alpha, name) => { const o = shape(ellipseNodes(x, y, r, r), { kind: 'radial', m: [r, 0, 0, r, x, y], stops: [[0, dark, 0], [0.55, dark, alpha * 0.35], [1, dark, alpha]] }, name); return o; };
    // Darker towards the corners, and a few rings and blots.
    for (let i = 0; i < 9; i++) { const x = rnd() * w, y = rnd() * h, r = (0.05 + rnd() * 0.12) * w; const o = spot(x, y, r, (stains / 100) * (0.08 + rnd() * 0.14), 'Stain'); o.fill.stops = [[0, dark, o.fill.stops[2][2]], [0.7, dark, o.fill.stops[2][2] * 0.6], [1, dark, 0]]; out.push(o); }
    const R = Math.hypot(w, h) / 2, age = spot(w / 2, h / 2, R, (stains / 100) * 0.55, 'Age');
    age.nodes = structuredClone(sheet.nodes);
    out.push(age);
    const clip = { ...structuredClone({ nodes: sheet.nodes }) };
    const cut = shape(clip.nodes, 'none', 'Clipping Path');
    cut.clip = true;
    out.push(cut);
    for (const o of out.slice(1)) o.groups = [g];
  }
  return out;
}
// Wording. With w it wraps in a box from x; without, it runs from x as aligned.
function words(content, x, y, { font = 'body', size = 12, align = 'left', w = 0, fill = '#2b1d12', tracking = 0, leading = 0, style = 'Regular', name = 'Type' } = {}) {
  const o = newPath([], true, { ...DEFAULT_STYLE, fill, stroke: 'none' }, name);
  o.text = { ...typeStyle, content: content || ' ', family: font, style, size, leading, tracking, align, w, m: [1, 0, 0, 1, x, y], glyphs: [] };
  return o;
}
const rule = (x0, x1, y, fill, t = 1.5) => shape(rectNodes(x0, y, x1 - x0, t), fill, 'Rule');
// A rule with a diamond in the middle.
const fancy = (x0, x1, y, fill) => { const c = (x0 + x1) / 2; return [rule(x0, c - 9, y - 0.6, fill, 1.2), rule(c + 9, x1, y - 0.6, fill, 1.2), shape([node(c, y - 5), node(c + 5, y), node(c, y + 5), node(c - 5, y)], fill, 'Diamond')]; };

const INK = '#2b1d12';
const LOOK = (color, wear, stains) => [{ key: 'color', label: 'Paper', value: color, color: true }, { key: 'wear', label: 'Worn Edges', value: wear, range: true, min: 0, max: 100 }, { key: 'stains', label: 'Stains', value: stains, range: true, min: 0, max: 100 }];
const T = (key, label, value, max = 200) => ({ key, label, value, text: true, max });

const KINDS = {
  poster: {
    name: 'Wanted Poster', w: 595, h: 842,
    fields: [T('top', 'Heading', 'WANTED'), T('sub', 'Under It', 'DEAD OR ALIVE'), T('who', 'Name', 'Black-Eyed Maren'), T('why', 'For', 'Arson, smuggling, and the theft of the Duke’s second-best horse', 400), T('sum', 'Reward', '500 GOLD PIECES'), T('by', 'By Order Of', 'By order of the Town Watch'), ...LOOK('#e3cf9f', 60, 50)],
    make: (v, w, h) => [
      ...paper(w, h, v, 16),
      words(v.top, w / 2, 142, { font: 'poster', style: 'Bold', size: Math.min(112, 760 / Math.max(4, v.top.length)), align: 'center', tracking: 40, name: 'Heading' }),
      words(v.sub, w / 2, 186, { font: 'poster', size: 30, align: 'center', tracking: 160 }),
      ...fancy(80, w - 80, 208, INK),
      shape(rectNodes(w / 2 - 140, 232, 280, 290), mix(v.color, '#5b3a1a', 0.18), 'Picture Goes Here', { stroke: INK, strokeWidth: 3 }),
      shape(ellipseNodes(w / 2, 345, 48, 58), mix(v.color, '#3a2413', 0.55), 'Head'),
      Object.assign(shape([], mix(v.color, '#3a2413', 0.55), 'Shoulders'), (() => { const o = shape([], '#000000'); setSubpaths(o, parsePathData(`M${w / 2 - 104} 520C${w / 2 - 100} 440 ${w / 2 - 50} 418 ${w / 2} 418C${w / 2 + 50} 418 ${w / 2 + 100} 440 ${w / 2 + 104} 520Z`)); return { nodes: o.nodes, closed: true }; })()),
      words(v.who, w / 2, 572, { font: 'body', style: 'Bold', size: Math.min(40, 800 / Math.max(8, v.who.length)), align: 'center' }),
      words(v.why, 90, 606, { size: 17, align: 'center', w: w - 180, leading: 22 }),
      words('REWARD', w / 2, 694, { font: 'poster', size: 26, align: 'center', tracking: 240 }),
      words(v.sum, w / 2, 742, { font: 'poster', style: 'Bold', size: Math.min(50, 840 / Math.max(8, v.sum.length)), align: 'center', tracking: 20 }),
      ...fancy(80, w - 80, 764, INK),
      words(v.by, w / 2, 792, { size: 14, align: 'center' }),
    ],
  },
  letter: {
    name: 'Letter', w: 420, h: 595,
    fields: [T('to', 'Greeting', 'My dear friend,'), T('body', 'Letter', 'I write in haste. The bridge at Harrow Ford is watched, and the ferryman is not to be trusted. Come by the old mill road after dark, and bring the key. If I am not there by the third night, burn this and tell no one.', 1500), T('end', 'Ending', 'Yours, as ever,'), T('from', 'Signed', 'E. Vane'), { key: 'seal', label: 'Wax Seal', value: '#8f1d1d', color: true }, T('mark', 'On the Seal', 'V', 2), ...LOOK('#efe4c6', 35, 30)],
    make: (v, w, h) => [
      ...paper(w, h, v, 10),
      words(v.to, 48, 84, { font: 'hand', size: 26 }),
      words(v.body, 48, 122, { font: 'hand', size: 20, w: w - 96, leading: 27 }),
      words(v.end, 48, h - 148, { font: 'hand', size: 20 }), words(v.from, 72, h - 108, { font: 'hand', size: 34 }),
      ...seal(w - 88, h - 92, 34, v.seal, v.mark),
    ],
  },
  scroll: {
    name: 'Scroll', w: 595, h: 842,
    fields: [T('top', 'Title', 'A Proclamation'), T('body', 'Wording', 'Hear ye, all who dwell between the river and the hills. The old road through the Greywood is closed from the first frost until the thaw. Any who travel it do so at their own peril, and the Crown will send no one after them.', 1500), T('from', 'Signed', 'The Lord Steward'), { key: 'seal', label: 'Wax Seal', value: '#8f1d1d', color: true }, T('mark', 'On the Seal', 'S', 2), LOOK('#e9d8ab', 0, 45)[0], LOOK('#e9d8ab', 0, 45)[2]],
    make(v, w, h) {
      const dark = mix(v.color, '#5b3a1a', 0.45), light = mix(v.color, '#ffffff', 0.35), roll = (y) => [
        shape(ellipseNodes(48, y, 12, 25), dark, 'Roll End', { stroke: INK, strokeWidth: 1.5 }), shape(ellipseNodes(w - 48, y, 12, 25), dark, 'Roll End', { stroke: INK, strokeWidth: 1.5 }),
        shape(rectNodes(48, y - 25, w - 96, 50), { kind: 'linear', m: [0, 50, -50, 0, 0, y - 25], stops: [[0, dark, 1], [0.35, light, 1], [0.7, v.color, 1], [1, dark, 1]] }, 'Roll', { stroke: INK, strokeWidth: 1.5 })];
      const sheet = paper(w - 140, h - 150, { ...v, wear: 0 }).map((o) => { const mv = (n) => ({ x: n.x + 70, y: n.y + 75, ix: n.ix + 70, iy: n.iy + 75, ox: n.ox + 70, oy: n.oy + 75 }); o.nodes = o.nodes.map(mv); if (typeof o.fill === 'object') o.fill = { ...o.fill, m: [...o.fill.m.slice(0, 4), o.fill.m[4] + 70, o.fill.m[5] + 75] }; return o; });
      Object.assign(sheet[0], { stroke: dark, strokeWidth: 1.5 });
      return [...sheet, ...roll(75), ...roll(h - 75),
        words(v.top, w / 2, 172, { font: 'black', size: Math.min(50, 900 / Math.max(8, v.top.length)), align: 'center' }), ...fancy(130, w - 130, 200, '#7a2620'),
        words(v.body, 110, 244, { size: 19, w: w - 220, leading: 29 }),
        words(v.from, 110, h - 172, { font: 'hand', size: 34 }), ...seal(w - 150, h - 180, 38, v.seal, v.mark)];
    },
  },
  card: {
    name: 'Item Card', w: 180, h: 252,
    fields: [T('top', 'Name', 'Lantern of Last Light'), T('kind', 'Kind', 'Wondrous item, rare'), T('body', 'Wording', 'Lit, it shows what was true in this room one hour ago. It burns oil as any lantern does, and never warms the hand.', 600), T('cost', 'Value', '750 gp'), { key: 'ink', label: 'Color', value: '#6b2f7a', color: true }, ...LOOK('#f1e7cc', 0, 25)],
    make: (v, w, h) => [
      ...paper(w, h, v, 5),
      shape(rectNodes(7, 7, w - 14, h - 14), 'none', 'Frame', { stroke: v.ink, strokeWidth: 2.5 }), shape(rectNodes(10.5, 10.5, w - 21, h - 21), 'none', 'Frame', { stroke: v.ink, strokeWidth: 0.6 }),
      shape(rectNodes(7, 7, w - 14, 27), v.ink, 'Banner'),
      words(v.top, w / 2, 25, { style: 'Bold', size: Math.min(13, 270 / Math.max(10, v.top.length)), align: 'center', fill: '#ffffff' }),
      words(v.kind, w / 2, 45, { size: 7.5, align: 'center', style: 'Italic', fill: v.ink }),
      shape(rectNodes(20, 52, w - 40, 86), mix(v.color, v.ink, 0.12), 'Picture Goes Here', { stroke: v.ink, strokeWidth: 0.8 }),
      words(v.body, 20, 154, { size: 8.5, w: w - 40, leading: 11 }),
      ...fancy(40, w - 40, h - 30, v.ink), words(v.cost, w / 2, h - 16, { size: 9, style: 'Bold', align: 'center', fill: v.ink }),
    ],
  },
};
function seal(x, y, r, color, mark) {
  const g = uid(), rnd = seeded(99), m = 14, pts = Array.from({ length: m }, (_, i) => { const a = (i / m) * Math.PI * 2, q = r * (0.95 + rnd() * 0.17); return [x + Math.cos(a) * q, y + Math.sin(a) * q]; });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], s = mid(pts.at(-1), pts[0]);
  const wax = setSubpaths(shape([], color, 'Wax'), parsePathData(`M${s}${pts.map((p, i) => `Q${p} ${mid(p, pts[(i + 1) % m])}`).join('')}Z`));
  Object.assign(wax, { stroke: mix(color, '#000000', 0.45), strokeWidth: 1 });
  groupLooks.set(g, { name: 'Wax Seal' });
  const out = [wax, shape(ellipseNodes(x, y, r * 0.72, r * 0.72), mix(color, '#000000', 0.16), 'Wax', { stroke: mix(color, '#ffffff', 0.25), strokeWidth: 1.2 }), words(mark, x, y + r * 0.3, { font: 'black', size: r * 0.95, align: 'center', fill: mix(color, '#ffffff', 0.35) })];
  for (const o of out) o.groups = [g];
  return out;
}

// Makes a handout in a tab of its own, from what its dialog gives.
export async function makeHandout(id, given = {}) {
  const k = KINDS[id], v = { wear: 0, stains: 0, ...Object.fromEntries(k.fields.map((f) => [f.key, f.value])), ...given };
  const fonts = Object.fromEntries(await Promise.all(Object.entries(FONTS).map(async ([n, list]) => [n, await firstFont(list)])));
  finishType();
  freshTab();
  tell('', []);
  resetModes();
  const doc = newDocument(k.w, k.h);
  doc.artboards[0].name = k.name;
  setDocument(doc, null, untitledName());
  const layers = [doc.layers[0], newLayer('Wording')], objs = k.make(v, k.w, k.h);
  layers[0].name = 'Paper';
  ed.doc.layers = layers;
  for (const o of objs) if (o.text) { const all = await fontStyles(o.text.family = fonts[o.text.family]); if (!all.includes(o.text.style)) o.text.style = all.includes('Regular') ? 'Regular' : all[0]; }
  // The seal stays in one piece, on the paper.
  insertObjects(layers[0], objs.filter((o) => !o.text || o.groups));
  insertObjects(layers[1], objs.filter((o) => o.text && !o.groups));
  ed.doc.activeLayer = layers[1].id;
  changed();
  for (const o of objs) if (o.text) await relayout(o, true);
  fitArtboard();
  ed.undoStack = [];
  ed.redoStack = [];
}

const last = {};   // what each was filled in with, for this session
async function start(id) {
  if (busy()) return;
  const k = KINDS[id], v = await ask(k.name, k.fields.map((f) => ({ ...f, value: last[id]?.[f.key] ?? f.value })), ['Create']);
  if (!v) return;
  last[id] = v;
  await makeHandout(id, v);
}

export function activate(api) {
  for (const [id, k] of Object.entries(KINDS)) api.commands.add(`handouts.${id}`, () => start(id), { label: `${k.name}…`, menu: 'E&xtensions/&Handouts', dialog: true });
  api.agent.tool({
    name: 'make_handout', kind: 'edit',
    description: `Makes something to hand to players, as a new document to edit. ${Object.entries(KINDS).map(([id, k]) => `${id}: ${k.fields.map((f) => f.key).join(', ')}`).join('. ')}. Colors are "#rrggbb"; wear and stains 0-100.`,
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: Object.keys(KINDS) }, fields: { type: 'object' } }, required: ['kind'] },
    label: (a) => `Make a ${KINDS[a.kind]?.name.toLowerCase() || 'handout'}`,
    async run(a) {
      const v = {};
      for (const f of KINDS[a.kind].fields) {
        const g = a.fields?.[f.key];
        if (g === undefined) continue;
        if (f.color ? !/^#[0-9a-f]{6}$/i.test(g) : f.text ? typeof g !== 'string' : !(g >= 0 && g <= 100)) throw new Error(`${f.key} won't do.`);
        v[f.key] = f.text ? g.slice(0, 2000) : g;
      }
      await makeHandout(a.kind, v);
      return `Made a ${KINDS[a.kind].name} in a new document. get_document lists its parts.`;
    },
  });
}
