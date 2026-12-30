// How objects are combined: groups, clipping masks, compound paths,
// and stacking order.

import {
  ed, changed, checkpoint, undo, select, selectedObjects, unitOf, unitRuns, expandUnits, isolationPath, flash,
} from './editor.js';
import { findObject, eachObject, uid, groupLooks, isArt, isLive, newPath } from './doc.js';
import {
  envelopeOf, guideOf, isGuide as isEnvelopeGuide, guideNodes as envelopeGuideNodes, mapperOf, distortObject, outlineLines,
  meshFrom, setPreview, cleanEnvelope, editing, GUIDE as ENVELOPE, WARPS, WARP_DEFAULT, MESH_DEFAULT,
} from './envelope.js';
import { subpaths, setSubpaths, bounds, unionBounds, transformNow, node } from './geometry.js';
import {
  repeatOf, isGuide, copies, guideNodes, sourceMiddle, GUIDE, DEFAULTS as REPEAT_DEFAULTS,
} from './repeat.js';
import { paintRuns } from './runs.js';
import { ask } from './dialog.js';
import { blendOf, blendSteps, blendable, DEFAULT_BLEND } from './blend.js';

const setGroups = (o, groups) => { if (groups.length) o.groups = groups; else delete o.groups; };

// Changes how a group looks as a whole. Its members move to a new id, which
// keeps every look as it was for undo and for copies.
export function restyleGroup(g, patch) {
  const to = uid();
  groupLooks.set(to, { ...groupLooks.get(g), ...patch });
  for (const [o] of eachObject(ed.doc)) if (o.groups?.includes(g)) o.groups = o.groups.map((k) => (k === g ? to : k));
  if (ed.isolate === g) ed.isolate = to;
  return to;
}

// Pulls the selection together at its topmost object and puts it in a new
// group inside the isolated one. Returns the members, back to front.
function gather() {
  const depth = isolationPath().length;
  const ids = new Set(expandUnits([...ed.selection]));
  const objs = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => ids.has(o.id));
  if (!objs.length) return [];
  checkpoint();
  const top = findObject(ed.doc, objs[objs.length - 1].id);
  const mark = { id: null };
  top.layer.objects.splice(top.index + 1, 0, mark);
  for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !ids.has(o.id));
  top.layer.objects.splice(top.layer.objects.indexOf(mark), 1, ...objs);
  const group = uid();
  for (const o of objs) o.groups = [...(o.groups || []).slice(0, depth), group, ...(o.groups || []).slice(depth)];
  return objs;
}

export function group() {
  if (!ed.selection.size) return;
  select(gather().map((o) => o.id));
  changed();
}

// Takes apart the selected groups, one level.
export function ungroup() {
  const units = new Set(selectedObjects().map(unitOf).filter(Boolean));
  if (!units.size) return;
  checkpoint();
  // A group's opacity and blending go on to what was in it; its mask goes.
  const done = new Set();
  for (const layer of ed.doc.layers) {
    layer.objects = layer.objects.filter((o) => !(o.mask && units.has(o.groups[o.groups.length - 1])));
    for (const o of layer.objects) {
      const i = o.groups ? o.groups.findIndex((id) => units.has(id)) : -1;
      const { opacity = 1, blend } = (i >= 0 && groupLooks.get(o.groups[i])) || {}, child = o.groups?.[i + 1];
      if ((opacity === 1 && !blend) || done.has(child)) continue;
      if (child) {
        const old = groupLooks.get(child) || {};
        done.add(restyleGroup(child, { opacity: (old.opacity ?? 1) * opacity, blend: old.blend || blend }));
      } else {
        o.opacity *= opacity;
        if (blend && !o.blend) o.blend = blend;
      }
    }
  }
  for (const [o] of eachObject(ed.doc)) {
    const g = o.groups?.find((id) => units.has(id));
    if (!g) continue;
    if (o.clip && o.groups[o.groups.length - 1] === g) delete o.clip;
    setGroups(o, o.groups.filter((id) => id !== g));
  }
  changed();
}

// ---------- blends ----------

let blendDefaults = { ...DEFAULT_BLEND };

// The blends the selection is in.
const selectedBlends = () => [...new Set(selectedObjects().map(unitOf).filter((g) => g && blendOf(g)))];

// Alt+Ctrl+B: blends the selected objects (two or more), back to front.
export function makeBlend() {
  const units = new Set(selectedObjects().map((o) => unitOf(o) || o.id));
  if (units.size < 2) {
    flash('Select two or more objects to blend.');
    return false;
  }
  const objs = gather();
  const depth = isolationPath().length, g = objs[0].groups[depth];
  const to = restyleGroup(g, { blendSteps: { ...blendDefaults } });
  select(objs.map((o) => o.id));
  changed();
  return to;
}

// Alt+Shift+Ctrl+B: takes the selected blends apart, leaving their keys.
export function releaseBlend() {
  const blends = selectedBlends();
  if (!blends.length) return;
  checkpoint();
  for (const [o] of eachObject(ed.doc)) {
    const i = o.groups?.findIndex((g) => blends.includes(g)) ?? -1;
    if (i >= 0) setGroups(o, o.groups.filter((_, k) => k !== i));
  }
  changed();
}

// Turns the steps of the selected blends into objects of their own, in a
// plain group with the keys.
export function expandBlend() {
  const blends = selectedBlends();
  if (!blends.length) return;
  checkpoint();
  const ids = [];
  for (const g of blends) {
    const spec = blendOf(g);
    const to = restyleGroup(g, { blendSteps: undefined });
    for (const layer of ed.doc.layers) {
      const keys = layer.objects.filter((o) => o.groups?.includes(to) && blendable(o));
      for (let k = 0; k + 1 < keys.length; k++) {
        const steps = blendSteps(keys[k], keys[k + 1], spec).map((o) => ({ ...o, id: uid(), groups: keys[k].groups }));
        layer.objects.splice(layer.objects.indexOf(keys[k]) + 1, 0, ...steps);
      }
      for (const o of layer.objects) if (o.groups?.includes(to)) ids.push(o.id);
    }
  }
  select(ids);
  changed();
}

// Blend Options: the spacing of the selected blends, and of new ones.
export async function blendOptions() {
  const blends = selectedBlends();
  const now = blends.length ? blendOf(blends[0]) : blendDefaults;
  const res = await ask('Blend Options', [
    { key: 'spacing', label: 'Spacing', value: now.spacing, options: [['smooth', 'Smooth Color'], ['steps', 'Specified Steps'], ['distance', 'Specified Distance']] },
    { key: 'value', label: 'Steps or distance', value: now.value, min: 0.1 },
  ]);
  if (!res) return;
  blendDefaults = { spacing: res.spacing, value: res.value };
  if (!blends.length) return;
  checkpoint();
  for (const g of blends) restyleGroup(g, { blendSteps: { ...blendDefaults } });
  changed();
}

// ---------- repeats ----------

const repeatDefaults = structuredClone(REPEAT_DEFAULTS);

// The repeats the selection is in, at any depth (so options also reach the
// repeat whose source is being edited in isolation).
const selectedRepeats = () => [...new Set(selectedObjects().flatMap((o) => o.groups || []).filter((g) => repeatOf(g)))];

// The guide and flat source objects of repeat g, found in the document.
function repeatParts(g) {
  const spec = repeatOf(g);
  const members = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => o.groups?.includes(g));
  const guide = members.find((o) => o.groups[o.groups.length - 1] === g && isGuide(o, spec?.kind));
  return guide ? { spec, guide, source: members.filter((o) => o !== guide) } : null;
}

// Object > Repeat > Radial, Grid or Mirror: the selection becomes the source
// of a repeat, with a guide for where the copies go.
export function makeRepeat(kind) {
  if (!ed.selection.size) {
    flash('Select the artwork to repeat.');
    return false;
  }
  const objs = gather();
  if (!objs.length) return false;
  const b = unionBounds(objs.filter((o) => o.visible && isArt(o)).map(bounds));
  if (!b) return false;
  const depth = isolationPath().length, g = objs[0].groups[depth];
  const guide = newPath(guideNodes(kind, b, repeatDefaults[kind]), false, { fill: 'none', stroke: 'none' }, GUIDE);
  guide.groups = objs[0].groups.slice(0, depth + 1);
  const first = findObject(ed.doc, objs[0].id);
  first.layer.objects.splice(first.index, 0, guide);
  const to = restyleGroup(g, { repeat: { ...repeatDefaults[kind] } });
  select([guide.id, ...objs.map((o) => o.id)]);
  changed();
  return to;
}

// Object > Repeat > Release: the source is left, without its copies.
export function releaseRepeat() {
  const reps = selectedRepeats();
  if (!reps.length) return;
  checkpoint();
  const guides = new Set(reps.map(repeatParts).filter(Boolean).map((p) => p.guide.id));
  for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !guides.has(o.id));
  const ids = [];
  for (const [o] of eachObject(ed.doc)) {
    const i = o.groups?.findIndex((g) => reps.includes(g)) ?? -1;
    if (i < 0) continue;
    setGroups(o, o.groups.filter((_, k) => k !== i));
    ids.push(o.id);
  }
  select(ids);
  changed();
}

// Object > Repeat > Expand (and Object > Expand): the copies become objects
// of their own. Each copy, and the source, is a group inside the repeat's
// group, which stays as a plain group; groups inside a copy get new ids with
// their looks, so copies don't share them.
export function expandRepeat() {
  const reps = selectedRepeats();
  if (!reps.length) return false;
  checkpoint();
  const ids = [];
  for (const g of reps) {
    const parts = repeatParts(g);
    if (!parts) continue;
    const { spec, guide, source } = parts;
    const fns = copies(spec, guide, source);
    const to = restyleGroup(g, { repeat: undefined });
    const depth = guide.groups.length;
    const wrap = (o, id) => { o.groups = [...o.groups.slice(0, depth), id, ...o.groups.slice(depth)]; };
    const own = uid();
    const made = fns.flatMap((fn) => {
      const instance = uid(), renamed = new Map();
      return source.map((o) => {
        const c = structuredClone(o);
        c.id = uid();
        c.groups = c.groups.map((id, k) => {
          if (k < depth) return id;
          if (!renamed.has(id)) {
            const fresh = uid();
            renamed.set(id, fresh);
            if (groupLooks.has(id)) groupLooks.set(fresh, groupLooks.get(id));
          }
          return renamed.get(id);
        });
        transformNow(c, fn);
        wrap(c, instance);
        return c;
      });
    });
    for (const o of source) wrap(o, own);
    const layer = findObject(ed.doc, guide.id).layer;
    const last = source[source.length - 1];
    layer.objects.splice(layer.objects.indexOf(last) + 1, 0, ...made);
    layer.objects.splice(layer.objects.indexOf(guide), 1);
    for (const o of layer.objects) if (o.groups?.includes(to)) ids.push(o.id);
  }
  select(ids);
  changed();
  return true;
}

// Object > Repeat > Repeat Options: the settings of the selected repeat. They
// also become the defaults for new repeats of that kind.
export async function repeatOptions() {
  const g = selectedRepeats()[0], parts = g && repeatParts(g);
  if (!parts) {
    flash('Select a repeat to change its options.');
    return;
  }
  const { spec, guide, source } = parts, mid = sourceMiddle(source);
  if (!mid) return;
  const [a, b, c] = guide.nodes;
  const yesNo = [['no', 'No'], ['yes', 'Yes']];
  let fields;
  if (spec.kind === 'radial') {
    fields = [
      { key: 'count', label: 'Number of instances', value: spec.count, min: 2, max: 360, step: 1 },
      { key: 'radius', label: 'Radius', value: Math.round(Math.hypot(b.x - mid.x, b.y - mid.y) * 100) / 100, min: 0 },
    ];
  } else if (spec.kind === 'grid') {
    fields = [
      { key: 'cols', label: 'Columns', value: spec.cols, min: 1, max: 100, step: 1 },
      { key: 'rows', label: 'Rows', value: spec.rows, min: 1, max: 100, step: 1 },
      { key: 'gapX', label: 'Horizontal spacing', value: Math.round((Math.hypot(b.x - a.x, b.y - a.y) - mid.w) * 100) / 100 },
      { key: 'gapY', label: 'Vertical spacing', value: Math.round((Math.hypot(c.x - a.x, c.y - a.y) - mid.h) * 100) / 100 },
      { key: 'type', label: 'Grid type', value: spec.type, options: [['grid', 'Grid'], ['brickRow', 'Brick by Row'], ['brickCol', 'Brick by Column']] },
      { key: 'flipRows', label: 'Flip rows', value: spec.flipRows ? 'yes' : 'no', options: yesNo },
      { key: 'flipCols', label: 'Flip columns', value: spec.flipCols ? 'yes' : 'no', options: yesNo },
    ];
  } else {
    fields = [{ key: 'angle', label: 'Axis angle (°)', value: Math.round((-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI * 100) / 100 }];
  }
  const res = await ask('Repeat Options', fields);
  if (!res) return;
  checkpoint();
  let next = spec, nodes = guide.nodes;
  if (spec.kind === 'radial') {
    next = { ...spec, count: Math.max(2, Math.min(360, Math.round(res.count))) };
    const len = Math.hypot(b.x - mid.x, b.y - mid.y), ux = len > 1e-9 ? (b.x - mid.x) / len : 0, uy = len > 1e-9 ? (b.y - mid.y) / len : 1;
    nodes = [node(mid.x, mid.y), node(mid.x + ux * res.radius, mid.y + uy * res.radius)];
  } else if (spec.kind === 'grid') {
    next = { ...spec, cols: Math.round(res.cols), rows: Math.round(res.rows), type: res.type, flipRows: res.flipRows === 'yes', flipCols: res.flipCols === 'yes' };
    const step = (p, along) => {
      const len = Math.hypot(p.x - a.x, p.y - a.y) || 1;
      return node(a.x + ((p.x - a.x) / len) * along, a.y + ((p.y - a.y) / len) * along);
    };
    nodes = [node(a.x, a.y), step(b, Math.max(0.01, mid.w + res.gapX)), step(c, Math.max(0.01, mid.h + res.gapY))];
  } else {
    // Turned about the axis's middle; the angle runs anticlockwise from the x axis.
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, half = Math.hypot(b.x - a.x, b.y - a.y) / 2 || 1;
    const t = (-res.angle * Math.PI) / 180, dx = Math.cos(t) * half, dy = Math.sin(t) * half;
    nodes = [node(mx - dx, my - dy), node(mx + dx, my + dy)];
  }
  repeatDefaults[spec.kind] = { ...next };
  restyleGroup(g, { repeat: next });
  guide.nodes = nodes;
  changed();
}

// ---------- envelopes ----------

let warpDefaults = { ...WARP_DEFAULT }, meshDefaults = { ...MESH_DEFAULT };

const selectedEnvelopes = () => [...new Set(selectedObjects().flatMap((o) => o.groups || []).filter((g) => envelopeOf(g)))];

// The guide and flat contents of envelope g, found in the document.
function envelopeParts(g) {
  const spec = envelopeOf(g), guide = guideOf(ed.doc, g);
  if (!guide || !isEnvelopeGuide(guide, spec)) return null;
  const source = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => o !== guide && o.groups?.includes(g));
  return { spec, guide, source };
}

// Puts gathered objs in an envelope of spec; top is the top object's outline.
// Returns the envelope's group id, or null.
function makeEnvelope(spec, objs, top = null) {
  const b = unionBounds(objs.filter((o) => o.visible && isArt(o)).map(bounds));
  if (!b) return null;
  const depth = isolationPath().length, g = objs[0].groups[depth];
  const guide = newPath(envelopeGuideNodes(spec, b, top), true, { fill: 'none', stroke: 'none' }, ENVELOPE);
  guide.groups = objs[0].groups.slice(0, depth + 1);
  const first = findObject(ed.doc, objs[0].id);
  first.layer.objects.splice(first.index, 0, guide);
  const to = restyleGroup(g, { envelope: spec });
  select([guide.id, ...objs.map((o) => o.id)]);
  return to;
}

// Takes back a make that was cancelled, leaving nothing to redo.
function unmake() {
  undo();
  ed.redoStack.pop();
}

// The Warp Options dialog, previewing on envelope g as the fields change.
async function warpDialog(title, g, start) {
  const pc = (v) => Math.round(v * 100);
  const fields = [
    { key: 'style', label: 'Style', value: start.style, options: WARPS },
    { key: 'vertical', label: 'Orientation', value: start.vertical ? 'v' : 'h', options: [['h', 'Horizontal'], ['v', 'Vertical']] },
    { key: 'bend', label: 'Bend (%)', value: pc(start.bend), min: -100, max: 100, step: 1 },
    { key: 'h', label: 'Horizontal distortion (%)', value: pc(start.h), min: -100, max: 100, step: 1 },
    { key: 'v', label: 'Vertical distortion (%)', value: pc(start.v), min: -100, max: 100, step: 1 },
  ];
  const toSpec = (r) => cleanEnvelope({ kind: 'warp', style: r.style, vertical: r.vertical === 'v', bend: r.bend / 100, h: r.h / 100, v: r.v / 100 });
  const res = await ask(title, fields, ['OK'], '', (r) => { setPreview(g, toSpec(r)); changed(); });
  setPreview(g, null);
  changed();
  return res && toSpec(res);
}

const meshFields = (start) => [
  { key: 'rows', label: 'Rows', value: start.rows, min: 1, max: 50, step: 1 },
  { key: 'cols', label: 'Columns', value: start.cols, min: 1, max: 50, step: 1 },
];
const meshSpec = (r) => cleanEnvelope({ kind: 'mesh', rows: r.rows, cols: r.cols });

// Object > Envelope Distort > Make with Warp (Alt+Shift+Ctrl+W).
export async function makeWarpEnvelope() {
  if (!ed.selection.size) { flash('Select the artwork to distort.'); return; }
  const objs = gather();
  if (!objs.length) return;
  const g = makeEnvelope({ ...warpDefaults }, objs);
  if (!g) { unmake(); return; }
  changed();
  const spec = await warpDialog('Warp Options', g, warpDefaults);
  if (!spec) { unmake(); return; }
  warpDefaults = spec;
  restyleGroup(g, { envelope: spec });
  changed();
}

// Object > Envelope Distort > Make with Mesh (Alt+Ctrl+M).
export async function makeMeshEnvelope() {
  if (!ed.selection.size) { flash('Select the artwork to distort.'); return; }
  const res = await ask('Envelope Mesh', meshFields(meshDefaults));
  if (!res) return;
  const objs = gather();
  if (!objs.length) return;
  meshDefaults = meshSpec(res);
  if (!makeEnvelope({ ...meshDefaults }, objs)) { unmake(); return; }
  flash('Drag the mesh points with the Mesh tool (U) to distort.');
  changed();
}

// Object > Envelope Distort > Make with Top Object (Alt+Ctrl+C): the topmost
// selected path becomes the shape the rest is fitted into.
export function makeTopEnvelope() {
  const ids = new Set(expandUnits([...ed.selection]));
  const picked = [...eachObject(ed.doc)].map(([o]) => o).filter((o) => ids.has(o.id));
  if (picked.length < 2) { flash('Select the artwork and, on top of it, the path to fit it into.'); return; }
  const shape = picked[picked.length - 1];
  if (isLive(shape) || shape.clip || shape.mask || shape.nodes.length < 2 || (shape.groups?.length || 0) > isolationPath().length) {
    flash('The topmost object must be a path, not in a group.');
    return;
  }
  const outline = subpaths(shape)[0].nodes;
  const objs = gather();
  if (!objs.length) return;
  const layer = findObject(ed.doc, shape.id).layer;
  layer.objects.splice(layer.objects.indexOf(shape), 1);
  if (!makeEnvelope({ kind: 'top' }, objs.filter((o) => o !== shape), outline)) { unmake(); return; }
  changed();
}

// Object > Envelope Distort > Release: the contents as they were, and the
// envelope's shape as a grey path above them, as Illustrator gives it back.
export function releaseEnvelope() {
  const envs = selectedEnvelopes();
  if (!envs.length) { flash('Select an envelope.'); return; }
  checkpoint();
  const ids = [];
  for (const g of envs) {
    const parts = envelopeParts(g);
    if (!parts) continue;
    const { spec, guide, source } = parts;
    const nodes = spec.kind === 'top' ? guide.nodes.slice(3).map((n) => ({ ...n })) : outlineLines(spec, guide)[0].slice(0, -1).map(([x, y]) => node(x, y));
    const shape = newPath(nodes, true, { fill: '#cccccc', stroke: 'none' }, ENVELOPE);
    setGroups(shape, guide.groups.slice(0, -1));
    const layer = findObject(ed.doc, guide.id).layer;
    layer.objects.splice(layer.objects.indexOf(guide), 1);
    layer.objects.splice(layer.objects.indexOf(source[source.length - 1]) + 1, 0, shape);
    for (const o of source) {
      setGroups(o, o.groups.filter((k) => k !== g));
      ids.push(o.id);
    }
    ids.push(shape.id);
    editing.delete(g);
  }
  select(ids);
  changed();
}

// Object > Envelope Distort > Expand (and Object > Expand): the contents
// become the distorted shapes, type as outlines; the group stays a group.
export function expandEnvelope() {
  const envs = selectedEnvelopes();
  if (!envs.length) return false;
  checkpoint();
  const ids = [];
  for (const g of envs) {
    const parts = envelopeParts(g);
    const F = parts && mapperOf(parts.spec, parts.guide);
    if (!F) continue;
    const { guide, source } = parts;
    const [o0, a, b] = guide.nodes;
    const piece = Math.max(0.5, Math.max(Math.hypot(a.x - o0.x, a.y - o0.y), Math.hypot(b.x - o0.x, b.y - o0.y)) / 60);
    const layer = findObject(ed.doc, guide.id).layer;
    layer.objects.splice(layer.objects.indexOf(guide), 1);
    for (const o of source) {
      const d = distortObject(o, F, piece);
      const f = findObject(ed.doc, o.id);
      f.layer.objects.splice(f.index, 1, ...(d.text ? typeOutlines(d) : [d]));
    }
    editing.delete(g);
    const to = restyleGroup(g, { envelope: undefined });
    for (const [o] of eachObject(ed.doc)) if (o.groups?.includes(to)) ids.push(o.id);
  }
  select(ids);
  changed();
  return true;
}

// Object > Envelope Distort > Edit Contents: shows the selected envelopes'
// contents as they are, to edit with Direct Selection; again to go back.
export function editEnvelopeContents() {
  const envs = selectedEnvelopes();
  if (!envs.length) { flash('Select an envelope.'); return; }
  const on = !envs.every((g) => editing.has(g));
  for (const g of envs) if (on) editing.add(g); else editing.delete(g);
  flash(on ? 'Editing the contents. Choose Edit Contents again to go back to the envelope.' : 'Editing the envelope.');
  changed('selection');
}

// Object > Envelope Distort > Reset with Warp: a warp in place of the
// selected envelope's distortion, or new settings for its warp.
export async function resetWithWarp() {
  const g = selectedEnvelopes()[0], parts = g && envelopeParts(g);
  if (!parts) { flash('Select an envelope.'); return; }
  const spec = await warpDialog('Warp Options', g, parts.spec.kind === 'warp' ? parts.spec : warpDefaults);
  if (!spec) return;
  checkpoint();
  warpDefaults = spec;
  parts.guide.nodes = parts.guide.nodes.slice(0, 3);
  restyleGroup(g, { envelope: spec });
  changed();
}

// Object > Envelope Distort > Reset with Mesh: a mesh that keeps the
// envelope's present shape, with this many rows and columns.
export async function resetWithMesh() {
  const g = selectedEnvelopes()[0], parts = g && envelopeParts(g);
  if (!parts) { flash('Select an envelope.'); return; }
  const res = await ask('Reset Envelope Mesh', meshFields(parts.spec.kind === 'mesh' ? parts.spec : meshDefaults));
  if (!res) return;
  checkpoint();
  const mesh = meshSpec(res);
  meshDefaults = mesh;
  parts.guide.nodes = meshFrom(parts.spec, parts.guide, mesh);
  restyleGroup(g, { envelope: mesh });
  changed();
}

// Ctrl+7: the topmost object becomes the mask for the rest.
export function makeClip() {
  const objs = selectedObjects();
  const top = objs[objs.length - 1];
  if (objs.length < 2) {
    flash('Select the artwork and, on top of it, the shape to clip it with.');
    return;
  }
  if (unitOf(top) || top.image) {
    flash('The topmost object has to be a single path, compound path or type.');
    return;
  }
  const members = gather();
  Object.assign(members[members.length - 1], { clip: true, fill: 'none', stroke: 'none' });
  select(members.map((o) => o.id));
  changed();
}

export function releaseClip() {
  const groups = new Set();
  for (const o of selectedObjects()) if (o.clip) groups.add(o.groups[o.groups.length - 1]);
  if (!groups.size) return;
  checkpoint();
  for (const [o] of eachObject(ed.doc)) {
    if (!o.groups?.some((g) => groups.has(g))) continue;
    if (o.clip && groups.has(o.groups[o.groups.length - 1])) delete o.clip;
    setGroups(o, o.groups.filter((g) => !groups.has(g)));
  }
  changed();
}

// Make Opacity Mask: the topmost object fades the rest, opaque where it is
// white and clear where it is black.
export function makeMask() {
  const objs = selectedObjects(), top = objs[objs.length - 1];
  const g = top && unitOf(top);
  const over = g ? objs.filter((o) => unitOf(o) === g) : [top];
  if (!top || over.length === objs.length) {
    flash('Select the artwork and, on top of it, what to mask it with.');
    return;
  }
  const ids = new Set(over.map((o) => o.id));
  const members = gather();
  for (const o of members) if (ids.has(o.id)) { o.mask = true; o.groups = o.groups.slice(0, isolationPath().length + 1); }
  select(members.map((o) => o.id));
  changed();
}

export function releaseMask() {
  const groups = new Set();
  for (const o of selectedObjects()) if (o.mask) groups.add(o.groups[o.groups.length - 1]);
  if (!groups.size) return;
  checkpoint();
  for (const [o] of eachObject(ed.doc)) if (o.mask && groups.has(o.groups[o.groups.length - 1])) delete o.mask;
  changed();
}

// Ctrl+8: one path out of several, with holes where they overlap. It takes
// the look of the backmost one, as in Illustrator.
export function makeCompound() {
  const objs = selectedObjects().filter((o) => !o.image && isArt(o));
  if (objs.length < 2) return;
  checkpoint();
  const { text, ...keep } = objs[0];
  const top = findObject(ed.doc, objs[objs.length - 1].id);
  const made = setSubpaths({ ...keep, id: uid(), name: 'Compound Path', rule: 'evenodd' }, objs.flatMap(subpaths));
  setGroups(made, top.obj.groups || []);
  top.layer.objects.splice(top.index + 1, 0, made);
  const gone = new Set(objs.map((o) => o.id));
  for (const layer of ed.doc.layers) layer.objects = layer.objects.filter((o) => !gone.has(o.id));
  select([made.id]);
  changed();
}

export function releaseCompound() {
  const objs = selectedObjects().filter((o) => o.subs && !o.text);
  if (!objs.length) return;
  checkpoint();
  const ids = [...ed.selection].filter((id) => !objs.some((o) => o.id === id));
  for (const obj of objs) {
    const { subs, rule, ...rest } = obj;
    const parts = subpaths(obj).map((s) => ({ ...structuredClone(rest), id: uid(), name: 'Path', nodes: s.nodes, closed: s.closed }));
    const f = findObject(ed.doc, obj.id);
    f.layer.objects.splice(f.index, 1, ...parts);
    ids.push(...parts.map((o) => o.id));
  }
  select(ids);
  changed();
}

// Live type as plain paths, one per letter, in a group of their own.
function typeOutlines(obj) {
  const { text, subs, ...rest } = obj;
  const all = subpaths(obj);
  const letters = [], paints = paintRuns(obj) || [];
  let at = 0;
  for (const n of text.glyphs || [all.length]) {
    const start = at;
    letters.push({ subs: all.slice(at, at + n), paint: paints.find((r) => start < r.from + r.c)?.paint });
    at += n;
  }
  const groups = [...(obj.groups || []), uid()];
  return letters.filter((l) => l.subs.length).map((l) => (
    setSubpaths({ ...structuredClone(rest), ...l.paint, id: uid(), name: 'Path', groups }, l.subs)
  ));
}

// Type > Create Outlines: the outlines are already there, so just let go of
// the text. Letters become separate paths, grouped, as Illustrator does.
export function createOutlines() {
  const objs = selectedObjects().filter((o) => o.text);
  if (!objs.length) return;
  checkpoint();
  const ids = [...ed.selection].filter((id) => !objs.some((o) => o.id === id));
  for (const obj of objs) {
    const parts = typeOutlines(obj);
    const f = findObject(ed.doc, obj.id);
    f.layer.objects.splice(f.index, 1, ...parts);
    ids.push(...parts.map((o) => o.id));
  }
  select(ids);
  changed();
}

// Stacking order, moving groups as one. In isolation it stays in the group.
export function arrange(mode) {
  if (!ed.selection.size) return;
  checkpoint();
  const depth = isolationPath().length;
  for (const layer of ed.doc.layers) {
    let from = 0, to = layer.objects.length;
    if (depth) {
      const inside = (o) => o.groups?.includes(ed.isolate);
      from = layer.objects.findIndex(inside);
      if (from < 0) continue;
      to = layer.objects.findLastIndex(inside) + 1;
    }
    let runs = unitRuns(layer.objects.slice(from, to));
    const sel = (run) => run.some((o) => ed.selection.has(o.id));
    const swap = (i, j) => { [runs[i], runs[j]] = [runs[j], runs[i]]; };
    if (mode === 'front') runs = [...runs.filter((r) => !sel(r)), ...runs.filter(sel)];
    else if (mode === 'back') runs = [...runs.filter(sel), ...runs.filter((r) => !sel(r))];
    else if (mode === 'forward') {
      for (let i = runs.length - 2; i >= 0; i--) if (sel(runs[i]) && !sel(runs[i + 1])) swap(i, i + 1);
    } else {
      for (let i = 1; i < runs.length; i++) if (sel(runs[i]) && !sel(runs[i - 1])) swap(i, i - 1);
    }
    layer.objects.splice(from, to - from, ...runs.flat());
  }
  changed();
}
