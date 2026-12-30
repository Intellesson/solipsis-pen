// Image Trace (Object > Image Trace). A tracing is a picture object
// with obj.trace, its settings (trace-core.js cleanTrace; replaced, never
// changed in place). It keeps its picture, and is drawn as the traced shapes
// in the picture's place, through the picture's matrix, by markup.js, so the
// canvas and every export show the same thing.
//
// The result is not in the document or the undo history: it is kept here, by
// picture and settings, and made again when a document is opened. Tracing
// runs in a worker (trace-worker.js), one picture at a time; asking for new
// settings for an object cancels what was being traced for it before. Until
// its result is ready an object shows the result it showed last, or else
// its picture. Exports call tracesReady() first, so they never catch one
// half done.
//
// Make, Expand, Make and Expand and Release are here too. The Image Trace
// panel is trace-panel.js.

import { ed, changed, checkpoint, select, selectedObjects, flash, openDocuments } from './editor.js';
import { assets, eachObject, findObject, newPath, groupLooks, uid } from './doc.js';
import { multiply, applyMatrix } from './geometry.js';
import { cleanTrace, resultKey, reversedNodes } from './trace-core.js';
import { readyHooks } from './registry.js';
import { working } from './working.js';

export class TraceCancelled extends Error {}

const results = new Map();   // key -> result, oldest first
const failed = new Map();    // key -> why it couldn't be traced
const jobs = new Map();      // key -> { key, ref, settings, slots, promise, resolve, reject }
const queue = [];
const shownFor = new Map();  // object id -> key of the result last drawn for it
const KEEP = 16;             // results kept beyond those the document uses
let worker = null, running = null, sentRef = null, nextId = 1;

const keyOf = (ref, t) => `${ref}|${resultKey(t)}`;
export const isTracing = (o) => !!(o?.image && o.trace);

// The keys the open documents' tracings use (every tab's, tabs.js), which
// are never let go.
function inUse() {
  const keys = new Set();
  for (const doc of openDocuments()) for (const [o] of eachObject(doc)) if (isTracing(o)) keys.add(keyOf(o.image.ref, o.trace));
  return keys;
}

function store(key, result) {
  results.delete(key);
  results.set(key, result);
  if (results.size <= KEEP) return;
  const keep = inUse();
  for (const k of results.keys()) {
    if (results.size <= KEEP) break;
    if (!keep.has(k)) results.delete(k);
  }
}

function makeWorker() {
  const w = new Worker(new URL('./trace-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => {
    const job = running;
    if (!job || job.id !== data.id) return;
    running = null;
    jobs.delete(job.key);
    sentRef = data.error ? null : job.ref;
    if (data.error) {
      failed.set(job.key, data.error);
      job.reject(new Error(data.error));
    } else {
      data.result.ref = job.ref;
      store(job.key, data.result);
      job.resolve(data.result);
    }
    changed('doc');
    pump();
  };
  w.onerror = (e) => {
    e.preventDefault?.();
    const job = running;
    running = null;
    w.terminate();
    worker = null;
    if (job) {
      jobs.delete(job.key);
      failed.set(job.key, e.message || 'Image Trace failed.');
      job.reject(new Error(e.message || 'Image Trace failed.'));
      changed('doc');
    }
    pump();
  };
  sentRef = null;
  return w;
}

function pump() {
  if (running || !queue.length) return;
  const job = queue.shift();
  const url = job.url || assets.get(job.ref);
  if (!url) {
    jobs.delete(job.key);
    job.reject(new Error('The picture is missing.'));
    pump();
    return;
  }
  running = job;
  job.id = nextId++;
  worker ??= makeWorker();
  // The worker keeps the picture it traced last, so it needn't be sent again.
  worker.postMessage({ id: job.id, ref: job.ref, url: sentRef === job.ref ? '' : url, settings: job.settings });
}

function cancel(job) {
  jobs.delete(job.key);
  const i = queue.indexOf(job);
  if (i >= 0) queue.splice(i, 1);
  if (running === job) {
    // Tracing is one long loop, so the only way to stop it is to end the worker.
    worker.terminate();
    worker = null;
    running = null;
  }
  job.reject(new TraceCancelled('A newer trace took its place.'));
}

// Resolves the result for picture ref with settings. slot (an object id) says
// who wants it: a new request from the same slot cancels the one before.
export function traceFor(ref, settings, slot) {
  const key = keyOf(ref, settings);
  if (results.has(key)) {
    const r = results.get(key);
    store(key, r);
    return Promise.resolve(r);
  }
  for (const job of [...jobs.values()]) if (job.key !== key && job.slots.delete(slot) && !job.slots.size) cancel(job);
  let job = jobs.get(key);
  if (!job) {
    failed.delete(key);
    // The picture is taken now: by the time the job runs, another tab's
    // document (and its pictures) may be in front (tabs.js).
    job = { key, ref, url: assets.get(ref), settings: cleanTrace(settings), slots: new Set() };
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    job.promise.catch(() => {});
    jobs.set(key, job);
    queue.push(job);
  }
  job.slots.add(slot);
  pump();
  return job.promise;
}

// The result to draw for obj: its own if it is ready, else the one it showed
// last (while that is of the same picture), else null. Asks for its own if it
// isn't ready.
export function resultOf(obj, exact = false) {
  if (!isTracing(obj) || !assets.has(obj.image.ref)) return null;
  const key = keyOf(obj.image.ref, obj.trace), hit = results.get(key);
  if (hit) {
    shownFor.set(obj.id, key);
    return hit;
  }
  if (!failed.has(key)) traceFor(obj.image.ref, obj.trace, obj.id).catch(() => {});
  if (exact) return null;
  const before = results.get(shownFor.get(obj.id));
  return before?.ref === obj.image.ref ? before : null;
}

// What the panel says about obj's tracing: 'ready', 'tracing' or the error.
export function stateOf(obj) {
  if (!isTracing(obj)) return null;
  const key = keyOf(obj.image.ref, obj.trace);
  if (results.has(key)) return 'ready';
  return failed.get(key) || 'tracing';
}

// Resolves once every tracing in doc has its result (or has failed).
export async function tracesReady(doc = ed.doc) {
  let said = false;
  for (let round = 0; round < 50; round++) {
    const want = [...eachObject(doc)].map(([o]) => o).filter((o) => isTracing(o) && assets.has(o.image.ref))
      .filter((o) => { const k = keyOf(o.image.ref, o.trace); return !results.has(k) && !failed.has(k); });
    if (!want.length) break;
    if (!said) flash('Tracing…');
    said = true;
    await Promise.all(want.map((o) => traceFor(o.image.ref, o.trace, o.id).catch(() => {})));
  }
  if (said) flash('');
}
// Every export waits for the tracings (markup.exportReady).
readyHooks.add('traces', (doc) => tracesReady(doc), 'core');

// Whether markup.js draws obj's picture (rather than, or under, its tracing).
export const drawsPicture = (o) => !isTracing(o) || o.trace.view === 'source' || o.trace.view === 'outlines-source' || !resultOf(o);

// ---------- drawing ----------

const num = (v) => String(Math.round(v * 1e6) / 1e6);
const traceMatrix = (obj, r) => multiply(obj.image.m, [1 / r.width, 0, 0, 1 / r.height, 0, 0]);

// The shapes of a result as SVG, kept with it. 'fill' is the stack of
// overlapping shapes, which is what both methods look like, without the
// hairlines anti-aliasing leaves between shapes that only abut. 'abutting' and
// 'overlapping' are the outlines of each method's shapes.
function bodyOf(r, kind) {
  r.bodies ??= {};
  if (r.bodies[kind]) return r.bodies[kind];
  const d = (list) => list.map((c) => (c < 0 ? r.curves[~c].dr : r.curves[c].d)).join('');
  r.bodies[kind] = r.layers.map((l) => {
    if (kind === 'fill') return l.over.length ? `<path d="${d(l.over)}" fill="${l.color}"/>` : '';
    const list = kind === 'abutting' ? l.abut : l.over;
    return list.length ? `<path d="${d(list)}" fill="none" stroke="#000" stroke-width="0.75" vector-effect="non-scaling-stroke"/>` : '';
  }).join('');
  return r.bodies[kind];
}

// The markup of a tracing, or null to draw its picture instead. attrs go on
// the outer element; picture() is the plain picture, for the view that shows
// outlines over it.
export function traceMarkup(obj, attrs, picture) {
  if (obj.trace.view === 'source') return null;
  const r = resultOf(obj);
  if (!r) return null;
  const lines = obj.trace.view !== 'result';
  const body = bodyOf(r, lines ? obj.trace.method : 'fill');
  return `<g${attrs}>${obj.trace.view === 'outlines-source' ? picture() : ''}<g transform="matrix(${traceMatrix(obj, r).map(num).join(' ')})">${body}</g></g>`;
}

// ---------- making and expanding ----------

// A tracing's result as paths in document space: one compound path per
// colour (nonzero), bottom first, shaped by the tracing's method.
export function expandedPaths(obj, r = resultOf(obj, true)) {
  if (!r) return [];
  const f = applyMatrix(traceMatrix(obj, r));
  return r.layers.map((layer) => {
    const list = obj.trace.method === 'abutting' ? layer.abut : layer.over;
    if (!list.length) return null;
    const nodes = [], subs = [];
    for (const c of list) {
      const a = c < 0 ? reversedNodes(r.curves[~c].nodes) : r.curves[c].nodes;
      for (let i = 0; i < a.length; i += 6) {
        const [x, y] = f(a[i], a[i + 1]), [ix, iy] = f(a[i + 2], a[i + 3]), [ox, oy] = f(a[i + 4], a[i + 5]);
        nodes.push({ x, y, ix, iy, ox, oy });
      }
      subs.push({ n: a.length / 6, closed: true });
    }
    const o = newPath(nodes, true, { fill: layer.color, stroke: 'none' }, subs.length > 1 ? 'Compound Path' : 'Path');
    if (subs.length > 1) o.subs = subs;
    return o;
  }).filter(Boolean);
}

const pictures = () => selectedObjects().filter((o) => o.image);

// Make: the selected pictures become tracings with settings (tracings take
// the new settings). One undo step.
export function makeTracing(settings, objs = pictures()) {
  if (!objs.length) { flash('Select a picture to trace.'); return false; }
  checkpoint();
  const t = cleanTrace(settings);
  for (const o of objs) o.trace = { ...t };
  changed();
  return true;
}

// Release: the tracings go back to being plain pictures.
export function releaseTracing(objs = pictures().filter((o) => o.trace)) {
  if (!objs.length) return false;
  checkpoint();
  for (const o of objs) delete o.trace;
  changed();
  return true;
}

// Replaces each object in list ({ obj, result }) with its expanded paths, in
// a group of their own. The caller has taken the checkpoint.
function replaceWithPaths(list) {
  const ids = [];
  for (const { obj, result } of list) {
    const f = findObject(ed.doc, obj.id);
    if (!f) continue;
    const paths = expandedPaths(obj, result), g = uid();
    // The group takes the object's opacity and blending, so it looks the same.
    if (obj.opacity < 1 || obj.blend) groupLooks.set(g, { ...(obj.opacity < 1 && { opacity: obj.opacity }), ...(obj.blend && { blend: obj.blend }) });
    for (const p of paths) {
      p.groups = [...(obj.groups || []), g];
      if (!obj.visible) p.visible = false;
      if (obj.locked) p.locked = true;
    }
    f.layer.objects.splice(f.index, 1, ...paths);
    ids.push(...paths.map((p) => p.id));
  }
  return ids;
}

// Waits for the results of objs with their own settings (or settings),
// saying so meanwhile. Resolves [{ obj, result }] for those still there and
// unchanged once traced.
async function traced(objs, settings) {
  const want = objs.map((obj) => ({ obj, t: settings ? cleanTrace(settings) : obj.trace }));
  if (want.some(({ obj, t }) => !results.has(keyOf(obj.image.ref, t)))) return working('Tracing', want.length > 1 ? `${want.length} Pictures` : 'the Picture', () => traceAll(want, settings), { text: 'Finding the shapes' });
  return traceAll(want, settings);
}
async function traceAll(want, settings) {
  const out = [];
  for (const { obj, t } of want) {
    try {
      out.push({ obj, t, result: await traceFor(obj.image.ref, t, obj.id) });
    } catch (err) {
      if (!(err instanceof TraceCancelled)) flash(`Could not trace the picture: ${err.message}`);
      return [];
    }
  }
  flash('');
  return out.filter(({ obj, t }) => findObject(ed.doc, obj.id)?.obj === obj && obj.image && (settings || obj.trace === t));
}

// Expand: the selected tracings become ordinary paths. One undo step.
export async function expandTracing(objs = pictures().filter((o) => o.trace)) {
  if (!objs.length) { flash('Select an image tracing to expand.'); return false; }
  const list = await traced(objs);
  if (!list.length) return false;
  checkpoint();
  select(replaceWithPaths(list));
  changed();
  return true;
}

// Make and Expand: straight from picture to paths, in one undo step.
export async function makeAndExpand(settings, objs = pictures()) {
  if (!objs.length) { flash('Select a picture to trace.'); return false; }
  const t = cleanTrace(settings);
  const list = await traced(objs, t);
  if (!list.length) return false;
  checkpoint();
  select(replaceWithPaths(list.map(({ obj, result }) => ({ obj: { ...obj, trace: { ...t } }, result }))));
  changed();
  return true;
}
