// Illustrator's Effect menu, with live effects: Stylize > Drop Shadow, Feather,
// Inner Glow, Outer Glow and Round Corners, and Blur > Gaussian Blur, plus
// Apply Last Effect (Shift+Ctrl+E) and Last Effect… (Alt+Shift+Ctrl+E), and
// Window > Appearance (Shift+F6), which lists the selection's fill, stroke,
// opacity and effects: click one to edit it, the eye hides it, × deletes it,
// drag to reorder. Window > Effects (fx-panel.js) has every effect as a tick
// box with its settings beside it.
//
// Effects are obj.ext.effects, or looks[g].ext.effects for a group selected
// whole (effects-core.js), replaced, never changed in place. They draw through
// render.wrap: Round Corners reshapes the outline as it is drawn (never
// stored), the rest are one SVG filter around the object or group, so the
// canvas and every export match. Round Corners is put on the paths
// themselves, a group's members included, since only an object's outline can
// be reshaped. .ai gets rounded corners as real paths; the raster effects
// aren't in Illustrator's data (they are in the file's PDF pages and our own
// copy), and saving says so. Off, the data is kept and objects draw without it.

import { ed, changed, checkpoint, selectedUnits, flash, flushChanges, select } from '/js/editor.js';
import { groupLooks, isArt, findObject, uid } from '/js/doc.js';
import { subpaths, bounds } from '/js/geometry.js';
import { restyleGroup } from '/js/structure.js';
import { extensionArt } from '/js/markup.js';
import { ask } from '/js/dialog.js';
import { KINDS, MODES, cleanEffect, cleanEffects, shown, roundNodes, filterOf } from './effects-core.js';
import { mount, render } from './panel.js';
import * as fxPanel from './fx-panel.js';

const FX = '<path d="M5 6.5h9M5 12h9M5 17.5h9"/><rect x="17" y="4.5" width="4" height="4" rx="1" class="solid"/><rect x="17" y="10" width="4" height="4" rx="1"/><rect x="17" y="15.5" width="4" height="4" rx="1" class="solid"/>';
const ICON = '<path d="M5 19c3-1 4-4 5-8s2-7 6-7"/><path d="M7 11h7"/><path d="M14 14l5 6M19 14l-5 6"/>';

// ---------- targets ----------

// What the selection's effects go on: groups selected whole, then loose objects.
export function targets() {
  const { groups, objs } = selectedUnits();
  return [
    ...groups.map((g) => ({ group: g })),
    ...objs.filter((o) => isArt(o)).map((o) => ({ obj: o })),
  ];
}
// The paths a geometric effect goes on: loose objects, and a group's members.
function pathTargets() {
  const { groups, objs } = selectedUnits(), out = [];
  const take = (o) => { if (isArt(o) && !o.text && !o.image && o.nodes?.length > 1) out.push({ obj: o }); };
  objs.forEach(take);
  if (groups.length) for (const l of ed.doc.layers) for (const o of l.objects) if (o.groups?.some((g) => groups.includes(g))) take(o);
  return out;
}

// What an effect of kind goes on.
export const targetsOf = (kind) => (KINDS[kind].raster ? targets() : pathTargets());

export const effectsOf = (t) => (t.group ? groupLooks.get(t.group)?.ext?.effects : t.obj.ext?.effects) || [];

// Sets t's list. preview: a group's look is swapped under the same id (put
// back before anything is kept); otherwise it is restyled as a new look.
export function setEffects(t, list, preview = false) {
  const keep = list.length ? list : undefined;
  if (t.group) {
    const look = groupLooks.get(t.group) || {};
    const ext = { ...look.ext, effects: keep };
    if (!keep) delete ext.effects;
    const patch = { ext: Object.keys(ext).length ? ext : undefined };
    if (preview) groupLooks.set(t.group, { ...look, ...patch });
    else t.group = restyleGroup(t.group, patch);
  } else {
    const ext = { ...t.obj.ext, effects: keep };
    if (!keep) delete ext.effects;
    if (Object.keys(ext).length) t.obj.ext = ext;
    else delete t.obj.ext;
  }
}
// What to put back on Cancel.
export const saved = (t) => (t.group ? { t, look: groupLooks.get(t.group) } : { t, ext: t.obj.ext });
export function putBack(s) {
  if (s.t.group) { if (s.look) groupLooks.set(s.t.group, s.look); else groupLooks.delete(s.t.group); }
  else if (s.ext) s.t.obj.ext = s.ext;
  else delete s.t.obj.ext;
}

// ---------- dialogs ----------

let last = null;                       // { kind, settings }: Apply Last Effect
export const remembered = {};                 // kind -> settings last OK'd

function fieldsOf(kind, v) {
  const mode = { key: 'mode', label: 'Mode', value: v.mode, options: MODES };
  const opacity = { key: 'opacity', label: 'Opacity (%)', value: v.opacity, min: 0, max: 100, step: 1 };
  const blur = { key: 'blur', label: 'Blur (pt)', value: v.blur, min: 0, max: 250 };
  const color = { key: 'color', label: 'Color', value: v.color, color: true };
  switch (kind) {
    case 'drop-shadow': return [mode, opacity, { key: 'x', label: 'X Offset (pt)', value: v.x, min: -1000, max: 1000 }, { key: 'y', label: 'Y Offset (pt)', value: v.y, min: -1000, max: 1000 }, blur, color];
    case 'inner-glow': return [mode, color, opacity, blur, { key: 'from', label: 'Glow From', value: v.from, options: [['center', 'Center'], ['edge', 'Edge']] }];
    case 'outer-glow': return [mode, color, opacity, blur];
    case 'gaussian-blur': return [{ key: 'radius', label: 'Radius (px)', value: v.radius, min: 0.1, max: 250 }];
    default: return [{ key: 'radius', label: 'Radius (pt)', value: v.radius, min: 0, max: 1000 }];
  }
}

// Opens kind's dialog. at: { target, index } edits that effect of one
// target (from the Appearance panel); otherwise a new one goes on the
// selection. Previews live; Cancel puts everything back; OK is one undo step.
export async function openEffect(kind, at = null, start = null) {
  const def = KINDS[kind];
  const list = at ? [at.target] : def.raster ? targets() : pathTargets();
  if (!list.length) { flash(`Select an object to apply ${def.name} to.`); return false; }
  const before = list.map(saved);
  const base = at ? effectsOf(at.target)[at.index] : null;
  const initial = { ...def.defaults, ...(start || base || remembered[kind]) };
  const listFor = (t, v) => {
    const now = effectsOf(t).slice(), e = cleanEffect({ ...initial, ...v, kind, hidden: base?.hidden });
    if (at) now[at.index] = e; else now.push(e);
    return now;
  };
  const preview = (v) => {
    before.forEach(putBack);
    for (const t of list) setEffects(t, listFor(t, v), true);
    changed();
  };
  preview(initial);
  flushChanges();
  const v = await ask(def.name, fieldsOf(kind, initial), ['OK'], '', preview);
  before.forEach(putBack);
  if (v) {
    checkpoint();
    for (const t of list) setEffects(t, listFor(t, v));
    const settings = cleanEffect({ ...initial, ...v, kind });
    delete settings.kind;
    remembered[kind] = settings;
    if (!at) last = { kind, settings };
  }
  changed();
  return !!v;
}

function applyLast() {
  if (!last) { flash('No effect has been applied yet.'); return; }
  const def = KINDS[last.kind];
  const list = def.raster ? targets() : pathTargets();
  if (!list.length) { flash(`Select an object to apply ${def.name} to.`); return; }
  checkpoint();
  for (const t of list) setEffects(t, [...effectsOf(t), cleanEffect({ ...last.settings, kind: last.kind })]);
  changed();
}
function lastEffect() {
  if (!last) { flash('No effect has been applied yet.'); return; }
  openEffect(last.kind, null, last.settings);
}

// ---------- the Appearance panel's edits (one undo step each) ----------

export function editEffects(t, fn) {
  const now = effectsOf(t).slice();
  const next = fn(now);
  if (!next) return;
  checkpoint();
  setEffects(t, next);
  changed();
}

// ---------- drawing ----------

// The box of objects as drawn, strokes included.
function boxOf(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of items) {
    if (o.visible === false || !o.nodes?.length) continue;
    const b = bounds(o);
    if (!b) continue;
    const s = o.stroke && o.stroke !== 'none' ? (o.strokeWidth || 0) * 2 : 0;
    x0 = Math.min(x0, b.x - s); y0 = Math.min(y0, b.y - s);
    x1 = Math.max(x1, b.x + b.w + s); y1 = Math.max(y1, b.y + b.h + s);
  }
  return x0 <= x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function wrap(target, ctx) {
  const list = shown(ctx.obj ? target.ext?.effects : ctx.look?.ext?.effects);
  if (!list.length) return null;
  const f = filterOf(list, boxOf(ctx.items || []), ctx.obj ? `fx-${ctx.obj.id}` : `fx-${ctx.group}`);
  return f && { defs: f.defs, attrs: { filter: `url(#${f.id})` } };
}

// Round Corners, worked out once per outline and setting.
const rounded = new WeakMap();
function shape(obj) {
  const fx = shown(obj.ext?.effects).filter((e) => e.kind === 'round-corners' && e.radius > 0);
  if (!fx.length || obj.text || obj.image || obj.mesh || !obj.nodes?.length) return obj;
  const key = fx.map((e) => e.radius).join(','), hit = rounded.get(obj.nodes);
  let out = hit?.key === key && hit.subs === obj.subs && hit.closed === obj.closed ? hit.out : null;
  if (!out) {
    let subs = subpaths(obj).map((s) => ({ nodes: s.nodes, closed: s.closed }));
    for (const e of fx) subs = subs.map((s) => ({ nodes: roundNodes(s.nodes, s.closed, e.radius), closed: s.closed }));
    const nodes = subs.flatMap((s) => s.nodes);
    out = { nodes, closed: subs.every((s) => s.closed), subs: subs.length > 1 ? subs.map((s) => ({ n: s.nodes.length, closed: s.closed })) : undefined };
    rounded.set(obj.nodes, { key, subs: obj.subs, closed: obj.closed, out });
  }
  return { ...obj, ...out };
}

const lost = (target) => [...new Set(shown(target?.ext?.effects).filter((e) => KINDS[e.kind].raster).map((e) => KINDS[e.kind].name))];

// ---------- Expand Appearance ----------

// Brushed and rounded paths become their artwork (extensionArt: the brush's
// paths, drawn from the rounded outline), a group named after the path in its
// place, which keeps the raster effects and the opacity. Shadows, glows and
// blurs stay live.
function expandAppearance() {
  const objs = targets().flatMap((t) => (t.obj ? [t.obj] : [])).concat(pathTargets().map((t) => t.obj));
  const list = [...new Set(objs)].filter((o) => o.ext && extensionArt(o));
  if (!list.length) { flash('Select a path with a brush stroke or Round Corners to expand.'); return false; }
  checkpoint();
  const ids = [];
  for (const obj of list) {
    const f = findObject(ed.doc, obj.id);
    if (!f) continue;
    const parts = extensionArt(obj).map((p) => ({ ...p, id: uid() }));
    for (const p of parts) delete p.ext;
    const raster = shown(obj.ext.effects).filter((e) => KINDS[e.kind].raster);
    const g = uid();
    groupLooks.set(g, {
      name: obj.name && obj.name !== 'Path' ? obj.name : obj.ext.brush?.name || 'Path',
      ...(obj.opacity < 1 && { opacity: obj.opacity }), ...(obj.blend && { blend: obj.blend }),
      ...(raster.length && { ext: { effects: raster } }),
    });
    for (const p of parts) { p.groups = [...(obj.groups || []), g]; p.opacity = p.opacity ?? 1; }
    f.layer.objects.splice(f.index, 1, ...parts);
    ids.push(...parts.map((p) => p.id));
  }
  select(ids);
  changed();
  return true;
}

export function activate(api) {
  api.css('effects.css');
  api.doc.extend('effects', cleanEffects);
  api.doc.extend('shade-off', fxPanel.cleanShadeOff);
  api.render.wrap('effects', { wrap, shape, lost });

  const MENU = '&Effect';
  api.commands.add('effect.apply-last', applyLast, { label: 'Apply Last Effect', menu: MENU, at: 'Type', accelerator: 'Shift+CmdOrCtrl+E' });
  api.commands.add('effect.last', lastEffect, { label: 'Last Effect…', menu: MENU, at: 'Type', accelerator: 'Alt+Shift+CmdOrCtrl+E', dialog: true });
  for (const [kind, def] of Object.entries(KINDS).filter(([, d]) => d.menu === 'Stylize').concat(Object.entries(KINDS).filter(([, d]) => d.menu === 'Blur'))) {
    api.commands.add(`effect.${kind}`, () => openEffect(kind), {
      label: `${def.name}…`, menu: `${MENU}/${def.menu === 'Blur' ? '&Blur' : '&Stylize'}`, at: 'Type', dialog: true,
    });
  }
  api.commands.add('object.expand-appearance', () => expandAppearance(), { label: 'Expand Appear&ance', menu: '&Object', after: 'object.expand' });

  api.panels.add({ id: 'appearance', name: 'Appearance', label: '&Appearance', icon: ICON, key: 'Shift+F6', group: 'transparency', mount, render });

  api.panels.add({ id: 'effects', name: 'Effects', label: 'E&ffects', icon: FX, group: 'transparency', mount: fxPanel.mount, render: fxPanel.render });

  // So agents can read and set effects too.
  api.agent.tool({
    name: 'effects',
    description: 'Lists or sets the live effects (Effect menu) of objects or groups. action "list" lists them; "set" replaces the list on the given objects (or the selection) with effects, in order: [{ kind, ...settings }]. Kinds and settings (points, opacity in %): drop-shadow { mode, opacity, x, y, blur, color }, inner-glow { mode, color, opacity, blur, from: "edge"|"center" }, outer-glow { mode, color, opacity, blur }, feather { radius }, round-corners { radius }, gaussian-blur { radius }. hidden: true keeps one but hides it. Round corners only goes on paths, not groups.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set'] },
        ids: { type: 'array', items: { type: 'string' }, description: 'Objects (o12) or groups (g3); the selection if left out.' },
        effects: { type: 'array', items: { type: 'object' } },
      },
      required: ['action'],
    },
    kind: 'edit',
    label: (input) => (input?.action === 'set' ? 'Set effects' : 'List effects'),
    run({ action, ids, effects }) {
      const names = api.agent.names;
      const list = ids?.length ? ids.map((n) => {
        const s = String(n);
        if (/^g/.test(s)) { const g = names.long(s); if (!groupLooks.has(g)) throw new Error(`There is no ${s}.`); return { group: g, name: s }; }
        const o = findObject(ed.doc, names.long(s))?.obj;
        if (!o) throw new Error(`There is no ${s}.`);
        return { obj: o, name: s };
      }) : targets().map((t) => ({ ...t, name: t.group ? names.short(t.group, 'g') : names.short(t.obj.id, 'o') }));
      if (!list.length) throw new Error('Nothing selected: give ids or select something.');
      if (action === 'set') {
        const clean = cleanEffects(effects) || [];
        checkpoint();
        for (const t of list) setEffects(t, t.group ? clean.filter((e) => e.kind !== 'round-corners') : clean);
        changed();
        flushChanges();
      }
      return list.map((t) => `${t.name}: ${JSON.stringify(effectsOf(t))}`).join('\n');
    },
  });
}

