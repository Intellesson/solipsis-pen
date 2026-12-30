// The Variables panel (Window > Variables), as Illustrator's: the data set
// menu with its arrows and Capture Data Set, the list of variables with the
// objects they are bound to, and Make Dynamic, Make Visibility Dynamic,
// Unbind, New and Delete Variable. Also importing data sets from CSV or
// Illustrator's XML, exporting them as CSV, and Export Data Sets… (a PNG or
// PDF per data set, or one PDF of them all).

import { ed, changed, checkpoint, select, flash, flushChanges, selectedObjects } from '/js/editor.js';
import { addAsset, uid } from '/js/doc.js';
import { ask, confirm, notify } from '/js/dialog.js';
import { icon16, part, esc } from '/js/fields.js';
import { relayout, prepareText, setTypeNow } from '/js/type.js';
import { finishType } from '/js/tools/type.js';
import { toSVG, exportReady } from '/js/markup.js';
import { pngOf, blobUrl } from '/js/raster.js';
import { pagesOf } from '/js/boards.js';
import { formats } from '/js/registry.js';
import * as loading from '/js/loading.js';
import { bigDoc, writing } from '/js/working.js';
import {
  KIND_NAMES, objectsById, boundObject, fits, freeName, parseCSV, toCSV, fromRows, toRows,
  applySet, capture, pictureValues, resolvePath,
} from './data.js';

// ---------- the document's data ----------

export const variablesOf = (doc = ed.doc) => doc.ext?.variables || [];
export const datasetsOf = (doc = ed.doc) => doc.ext?.datasets || { sets: [], current: -1 };

// Replaces doc.ext's key (after a checkpoint), or takes it away.
function setExt(key, value) {
  const { [key]: _, ...rest } = ed.doc.ext || {};
  const ext = value ? { ...rest, [key]: value } : rest;
  if (Object.keys(ext).length) ed.doc.ext = ext; else delete ed.doc.ext;
}
// Variables, with bindings to objects that have gone dropped.
function setVariables(list) {
  const objs = objectsById(ed.doc);
  setExt('variables', list.length ? list.map((v) => (v.obj && !boundObject(ed.doc, v, objs) ? (({ obj, ...rest }) => rest)(v) : v)) : null);
}
function setDatasets(ds) { setExt('datasets', ds.sets.length ? ds : null); }

// The variable picked in the panel.
let picked = null;
const pickedVariable = () => variablesOf().find((v) => v.id === picked) || null;

// ---------- pictures for Linked File variables ----------

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const pictureCache = new Map();   // path (lower case) -> { ref, w, h } or null
export const forgetPictures = () => pictureCache.clear();

// The folder relative picture paths go from: the data file's, else the document's.
const folderOf = (doc) => datasetsOf(doc).folder || (ed.filePath ? ed.filePath.replace(/[\\/][^\\/]*$/, '') : '');

// Reads a picture through the main process's linked-picture reader (the same
// one .ai files' linked pictures use: pictures on this computer only).
async function readPicture(path) {
  const type = TYPES[path.split('.').pop().toLowerCase()];
  if (!type) return null;
  const bytes = await window.bridge?.readLinked(path);
  if (!bytes) return null;
  const url = await blobUrl(new Blob([bytes], { type }));
  const img = new Image();
  img.src = url;
  await img.decode();
  return { ref: addAsset(url), w: img.naturalWidth, h: img.naturalHeight };
}

// value -> picture for every Linked File value of the given data sets.
export async function loadPictures(doc, sets) {
  const out = new Map(), folder = folderOf(doc);
  for (const value of pictureValues(variablesOf(doc), sets)) {
    const where = resolvePath(value, folder);
    let pic = null;
    if (where?.path) {
      const key = where.path.toLowerCase();
      if (!pictureCache.has(key)) pictureCache.set(key, await readPicture(where.path).catch(() => null));
      pic = pictureCache.get(key);
    }
    out.set(value, pic);
  }
  return out;
}

// ---------- applying, capturing, stepping ----------

// Applies data set i to the document as one undoable step.
export async function applyDataSet(i) {
  const ds = datasetsOf(), set = ds.sets[i];
  if (!set) return null;
  finishType();
  const vars = variablesOf(), pics = await loadPictures(ed.doc, [set]);
  const objs = objectsById(ed.doc);
  await prepareText(vars.filter((v) => v.kind === 'text').map((v) => boundObject(ed.doc, v, objs)).filter(Boolean));
  checkpoint();
  const { texts, missing } = applySet(ed.doc, vars, set, pics);
  setDatasets({ ...datasetsOf(), current: i });
  changed();
  for (const o of texts) await relayout(o, true);
  flushChanges();
  render();
  if (missing.length) flash(`Could not read ${missing.length === 1 ? `the picture ${missing[0]}` : `${missing.length} pictures`}`);
  return { set, missing };
}

const step = (by) => {
  const ds = datasetsOf();
  if (!ds.sets.length) return;
  const i = ds.current < 0 ? (by > 0 ? 0 : ds.sets.length - 1) : (ds.current + by + ds.sets.length) % ds.sets.length;
  applyDataSet(i);
};
export const nextDataSet = () => step(1);
export const previousDataSet = () => step(-1);

export function captureDataSet() {
  const vars = variablesOf();
  if (!vars.length) { flash('There are no variables to capture'); return; }
  const ds = datasetsOf(), last = ds.sets[ds.current] || null;
  checkpoint();
  const name = freeName('', ds.sets.map((s) => s.name)).replace(/^Variable/, 'Data Set');
  const sets = [...ds.sets, { name, values: capture(ed.doc, vars, last) }];
  setDatasets({ ...ds, sets, current: sets.length - 1 });
  changed();
}

export function updateDataSet() {
  const ds = datasetsOf(), last = ds.sets[ds.current];
  if (!last) return;
  checkpoint();
  setDatasets({ ...ds, sets: ds.sets.map((s, i) => (i === ds.current ? { ...s, values: capture(ed.doc, variablesOf(), last) } : s)) });
  changed();
}

export async function renameDataSet() {
  const ds = datasetsOf(), last = ds.sets[ds.current];
  if (!last) return;
  const v = await ask('Rename Data Set', [{ key: 'name', label: 'Name', value: last.name, text: true }]);
  const name = v && String(v.name).trim().slice(0, 200);
  if (!name || name === last.name) return;
  checkpoint();
  setDatasets({ ...ds, sets: ds.sets.map((s, i) => (i === ds.current ? { ...s, name } : s)) });
  changed();
}

export async function deleteDataSet() {
  const ds = datasetsOf(), last = ds.sets[ds.current];
  if (!last || !(await confirm(`Delete the data set "${last.name}"?`, { ok: 'Delete' }))) return;
  checkpoint();
  const sets = ds.sets.filter((_, i) => i !== ds.current);
  setDatasets({ ...ds, sets, current: Math.min(ds.current, sets.length - 1) });
  changed();
}

// ---------- variables ----------

// Make Dynamic (Text String or Linked File, by what is selected) and Make
// Visibility Dynamic: binds the picked variable to the one selected object,
// or a new variable if none is picked or it is of another kind.
export function makeDynamic(visibility = false) {
  const objs = selectedObjects();
  if (objs.length !== 1) { flash('Select one object'); return; }
  const [o] = objs;
  const kind = visibility ? 'visibility' : o.text ? 'text' : o.image ? 'image' : null;
  if (!kind) { flash('Only type and pictures can be made dynamic; any object can have its visibility made dynamic'); return; }
  const vars = variablesOf(), at = vars.find((v) => v.id === picked && v.kind === kind && !v.obj);
  checkpoint();
  // An object holds one content variable and one visibility variable.
  const slot = (k) => (k === 'visibility' ? 'v' : 'c');
  let list = vars.map((v) => (v.obj === o.id && slot(v.kind) === slot(kind) ? (({ obj, ...rest }) => rest)(v) : v));
  if (at) list = list.map((v) => (v.id === at.id ? { ...v, obj: o.id } : v));
  else {
    const v = { id: uid(), name: freeName('', list.map((x) => x.name)), kind, obj: o.id };
    list = [...list, v];
    picked = v.id;
  }
  setVariables(list);
  changed();
}

// Unbind Variable: the picked variable, else those of the selected objects.
export function unbind() {
  const ids = new Set(ed.selection), v = pickedVariable();
  const hit = (x) => (v ? x.id === v.id : ids.has(x.obj));
  if (!variablesOf().some((x) => x.obj && hit(x))) return;
  checkpoint();
  setVariables(variablesOf().map((x) => (x.obj && hit(x) ? (({ obj, ...rest }) => rest)(x) : x)));
  changed();
}

const KIND_OPTIONS = Object.entries(KIND_NAMES);

export async function newVariable() {
  const vars = variablesOf();
  const v = await ask('Variable Options', [
    { key: 'name', label: 'Name', value: freeName('', vars.map((x) => x.name)), text: true },
    { key: 'kind', label: 'Type', value: 'text', options: KIND_OPTIONS },
  ]);
  if (!v) return;
  checkpoint();
  const own = { id: uid(), name: freeName(String(v.name).trim().slice(0, 200), vars.map((x) => x.name)), kind: v.kind };
  picked = own.id;
  setVariables([...vars, own]);
  changed();
}

export async function variableOptions() {
  const vars = variablesOf(), at = pickedVariable();
  if (!at) { flash('Pick a variable in the Variables panel'); return; }
  const v = await ask('Variable Options', [
    { key: 'name', label: 'Name', value: at.name, text: true },
    { key: 'kind', label: 'Type', value: at.kind, options: KIND_OPTIONS },
  ]);
  if (!v) return;
  const name = freeName(String(v.name).trim().slice(0, 200), vars.filter((x) => x !== at).map((x) => x.name));
  checkpoint();
  // A new type that the bound object can't hold unbinds it.
  setVariables(vars.map((x) => {
    if (x !== at) return x;
    const out = { ...x, name, kind: v.kind };
    if (out.obj && !fits(v.kind, objectsById(ed.doc).get(out.obj))) delete out.obj;
    return out;
  }));
  changed();
}

export async function deleteVariable() {
  const at = pickedVariable();
  if (!at) { flash('Pick a variable in the Variables panel'); return; }
  checkpoint();
  picked = null;
  setVariables(variablesOf().filter((v) => v !== at));
  const ds = datasetsOf();
  if (ds.sets.length) setDatasets({ ...ds, sets: ds.sets.map((s) => ({ ...s, values: (({ [at.id]: _, ...rest }) => rest)(s.values) })) });
  changed();
}

export function selectBound(all = false) {
  const objs = objectsById(ed.doc);
  const list = (all ? variablesOf() : [pickedVariable()].filter(Boolean)).map((v) => boundObject(ed.doc, v, objs)).filter(Boolean);
  if (list.length) select(list.map((o) => o.id));
}

// ---------- data files ----------

// Illustrator's XML variable library: variables (trait textcontent,
// visibility, fileref) and sample data sets. Text is in <p> elements.
const TRAITS = { textcontent: 'text', visibility: 'visibility', fileref: 'image' };
function parseXml(text) {
  // The file declares its namespaces as entities in a DOCTYPE; put them in plainly.
  const ents = Object.fromEntries([...text.matchAll(/<!ENTITY\s+(\w+)\s+"([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const body = text.replace(/<!DOCTYPE[\s\S]*?\]>\s*/, '').replace(/<!DOCTYPE[^>]*>/, '').replace(/&(\w+);/g, (all, k) => ents[k] ?? all);
  const xml = new DOMParser().parseFromString(body, 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('The XML file could not be read.');
  const set = xml.getElementsByTagNameNS('*', 'variableSet')[0];
  if (!set) throw new Error('The XML file holds no variables.');
  const vars = [...set.getElementsByTagNameNS('*', 'variable')].map((el) => ({ name: el.getAttribute('varName') || '', kind: TRAITS[el.getAttribute('trait')] })).filter((v) => v.name && v.kind);
  const header = vars.map((v) => (v.kind === 'image' ? '@' : v.kind === 'visibility' ? '#' : '') + v.name);
  const names = [];
  const rows = [...set.getElementsByTagNameNS('*', 'sampleDataSet')].map((ds) => {
    names.push(ds.getAttribute('dataSetName') || '');
    return vars.map((v) => {
      const el = [...ds.children].find((c) => c.localName === v.name);
      if (!el) return '';
      const ps = [...el.children].filter((c) => c.localName === 'p');
      return ps.length ? ps.map((p) => p.textContent).join('\n') : el.textContent.trim();
    });
  });
  return { rows: [header, ...rows], names };
}

export async function importDataSets() {
  let r;
  try {
    r = await window.bridge.openFile('data');
  } catch (err) {
    notify(`Could not read the data file:\n${err.message}`);
    return;
  }
  if (!r) return;
  const text = new TextDecoder().decode(r.bytes);
  let table, names = [], read;
  try {
    if (/\.xml$/i.test(r.path) || /^\s*(<\?xml|<!DOCTYPE|<svg)/.test(text)) ({ rows: table, names } = parseXml(text));
    else table = parseCSV(text);
    read = fromRows(table, variablesOf(), uid);
  } catch (err) {
    notify(`Could not import ${r.path.split(/[\\/]/).pop()}:\n${err.message}`);
    return;
  }
  const { variables, sets } = read;
  sets.forEach((s, i) => { if (names[i]) s.name = names[i]; });
  if (!sets.length) { notify('The data file has a header row but no data sets.'); return; }
  const ds = datasetsOf();
  if (ds.sets.length && !(await confirm(`Replace the ${ds.sets.length} data set${ds.sets.length === 1 ? '' : 's'} there are with ${sets.length} from the file?`, { ok: 'Replace' }))) return;
  forgetPictures();
  checkpoint();
  setVariables(variables);
  setDatasets({ sets, current: -1, folder: r.path.replace(/[\\/][^\\/]*$/, '') });
  changed();
  await applyDataSet(0);
}

export async function exportCsv() {
  const ds = datasetsOf(), vars = variablesOf();
  if (!ds.sets.length) { flash('There are no data sets'); return; }
  const name = `${ed.docName.replace(/\.[^.]*$/, '')} Data Sets.csv`;
  await window.bridge.exportToFolder([{ name, data: toCSV(toRows(vars, ds.sets)) }]);
}

// ---------- Export Data Sets… ----------

const safe = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Untitled';

// Each data set applied to a copy of the document, in turn.
async function* copies(sets) {
  const vars = variablesOf(), pics = await loadPictures(ed.doc, sets);
  for (const [i, set] of sets.entries()) {
    const doc = structuredClone(ed.doc);
    const { texts, missing } = applySet(doc, vars, set, pics);
    await prepareText(texts);
    for (const o of texts) setTypeNow(o);
    await exportReady(doc);
    yield { i, set, doc, missing };
  }
}

export async function exportDataSets() {
  const ds = datasetsOf(), vars = variablesOf();
  if (!ds.sets.length) { flash('There are no data sets'); return; }
  const pdf = formats.has('pdf');
  const v = await ask('Export Data Sets', [
    { key: 'as', label: 'Format', value: 'png', options: [['png', 'PNG, a file per data set'], ...(pdf ? [['pdf', 'PDF, a file per data set'], ['pdf-one', 'PDF, every data set in one file']] : [])] },
    { key: 'name', label: 'File Names', value: '#', options: [['#', 'Data Set Number'], ['set', 'Data Set Name'], ...vars.filter((x) => x.kind === 'text').map((x) => [x.id, x.name])] },
    { key: 'scale', label: 'PNG Scale', value: '1', options: [['1', '1x'], ['2', '2x'], ['3', '3x'], ['4.1667', '300 ppi'], ['0.5', '0.5x']] },
    { key: 'bg', label: 'PNG Background', value: 'none', options: [['none', 'Transparent'], ['white', 'White']] },
  ]);
  if (!v) return;
  const files = await dataSetFiles(v);
  if (!files) return;
  const dir = await writing('Exporting', () => window.bridge.exportToFolder(files));
  if (dir) flash(`Exported ${files.length} file${files.length === 1 ? '' : 's'}`);
}

// The files of Export Data Sets: [{ name, data }]. opts: { as, name, scale, bg }.
export async function dataSetFiles({ as = 'png', name = '#', scale = 1, bg = 'none' } = {}, only = null) {
  const ds = datasetsOf(), sets = only || ds.sets, base = safe(ed.docName.replace(/\.[^.]*$/, ''));
  const taken = new Set(), files = [], sheets = [], missing = new Set();
  const nameOf = (set, i) => {
    let n = safe(name === '#' ? String(i + 1).padStart(String(sets.length).length, '0') : name === 'set' ? set.name : set.values[name] || String(i + 1));
    for (let k = 2; taken.has(n.toLowerCase()); k++) n = `${n.replace(/ \d+$/, '')} ${k}`;
    taken.add(n.toLowerCase());
    return n;
  };
  const pdf = as !== 'png' && await import('/ext/format-pdf/pdf-export.js');
  loading.begin('Exporting', 'Data Sets');
  try {
    if (bigDoc()) await loading.show();
    for await (const { i, set, doc, missing: gone } of copies(sets)) {
      await loading.measure(`Data set ${i + 1} of ${sets.length}`, 0, 0.9, i, sets.length);
      for (const m of gone) missing.add(m);
      const file = nameOf(set, i), pages = pagesOf(doc);
      if (as === 'png') {
        const k = Number(scale) || 1;
        for (const board of pages) {
          const w = Math.round(board.width * k), h = Math.round(board.height * k);
          if (w * h > 2.6e8 || Math.max(w, h) > 16384) throw new Error(`${w} x ${h} px is too big. Choose a smaller scale.`);
          const data = await pngOf(toSVG(doc, { board, crop: true, size: `width="${w}" height="${h}"` }), w, h, bg === 'white');
          files.push({ name: `${file}${pages.length > 1 ? `-${safe(board.name)}` : ''}.png`, data });
        }
      } else {
        const s = pdf.settingsOf(doc), these = pdf.lightSheets(doc, s, pages);
        const pics = await pdf.preparedFor(doc, these, s);
        const done = these.map((sh) => ({ svg: sh.svg.replace(/href="ref:([\w-]+)"/g, (_, ref) => `href="${pics.get(ref)?.url || ''}"`), width: sh.width, height: sh.height }));
        if (as === 'pdf') files.push({ name: `${file}.pdf`, data: await window.bridge.renderPdf(done, { info: { title: set.name } }) });
        else sheets.push(...done);
      }
    }
    if (as === 'pdf-one') {
      loading.step(`Writing ${sheets.length} pages`);
      files.push({ name: `${base} Data Sets.pdf`, data: await window.bridge.renderPdf(sheets, { info: { title: `${base} Data Sets` } }) });
    }
  } catch (err) {
    if (err instanceof loading.Cancelled) return null;
    notify(`Could not export the data sets:\n${err.message}`);
    return null;
  } finally {
    loading.end();
  }
  if (missing.size) notify(`${missing.size === 1 ? 'A picture' : `${missing.size} pictures`} could not be read, so the picture before stayed:`, [...missing].slice(0, 12).join('\n'));
  return files;
}

// ---------- the panel ----------

const KIND_ICON = {
  text: '<path d="M3.5 3.5h9M8 3.5v9"/>',
  visibility: '<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  image: '<rect x="2.5" y="3.5" width="11" height="9"/><path d="M2.5 11l3.5-3.5 3 3 2-2 2.5 2.5"/>',
};

let draws = [];

export function mount(root) {
  root.classList.add('variables-panel');
  root.innerHTML = `<div class="var-sets">
      <span>Data Set:</span>
      <select data-k="set" title="Data Set"></select>
      <button class="ic" data-k="prev" title="Previous Data Set">${icon16('<path d="M10 3.5L5.5 8l4.5 4.5"/>')}</button>
      <button class="ic" data-k="next" title="Next Data Set">${icon16('<path d="M6 3.5L10.5 8 6 12.5"/>')}</button>
      <button class="ic" data-k="capture" title="Capture Data Set">${icon16('<rect x="1.5" y="4.5" width="13" height="9" rx="1"/><circle cx="8" cy="9" r="2.5"/><path d="M5.5 4.5l1-2h3l1 2"/>')}</button>
    </div>
    <div class="var-head"><span></span><span>Variable</span><span>Objects</span></div>
    <div class="var-list" data-k="list"></div>
    <div class="var-foot">
      <button class="ic" data-k="vis" title="Make Visibility Dynamic">${icon16(KIND_ICON.visibility)}</button>
      <button class="ic" data-k="dyn" title="Make Dynamic">${icon16('<path d="M3 3.5h7M6.5 3.5v9"/><path d="M10 9.5l2 2 2.5-3.5"/>')}</button>
      <button class="ic" data-k="unbind" title="Unbind Variable">${icon16('<path d="M6.5 9.5l-2 2a2 2 0 01-3-3l2-2M9.5 6.5l2-2a2 2 0 013 3l-2 2M3 3l10 10"/>')}</button>
      <button class="ic" data-k="new" title="New Variable">${icon16('<rect x="2.5" y="2.5" width="11" height="11"/><path d="M8 5.5v5M5.5 8h5"/>')}</button>
      <button class="ic" data-k="delete" title="Delete Variable">${icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>')}</button>
    </div>`;
  const setMenu = part(root, 'set'), list = part(root, 'list');
  setMenu.addEventListener('change', () => applyDataSet(Number(setMenu.value)));
  part(root, 'prev').addEventListener('click', previousDataSet);
  part(root, 'next').addEventListener('click', nextDataSet);
  part(root, 'capture').addEventListener('click', captureDataSet);
  part(root, 'vis').addEventListener('click', () => makeDynamic(true));
  part(root, 'dyn').addEventListener('click', () => makeDynamic(false));
  part(root, 'unbind').addEventListener('click', unbind);
  part(root, 'new').addEventListener('click', newVariable);
  part(root, 'delete').addEventListener('click', deleteVariable);
  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-var]');
    picked = row && picked !== row.dataset.var ? row.dataset.var : null;
    render();
  });
  list.addEventListener('dblclick', (e) => {
    const row = e.target.closest('[data-var]');
    if (row) { picked = row.dataset.var; variableOptions(); }
  });
  let last = '';
  const draw = () => {
    const vars = variablesOf(), ds = datasetsOf(), objs = objectsById(ed.doc);
    const sel = ed.selection;
    const key = JSON.stringify([vars, ds.sets.map((s) => s.name), ds.current, picked, [...sel]]);
    if (key === last) return;
    last = key;
    setMenu.innerHTML = ds.sets.length
      ? `${ds.current < 0 ? '<option value="-1" selected disabled></option>' : ''}${ds.sets.map((s, i) => `<option value="${i}"${i === ds.current ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}`
      : '<option value="-1" disabled selected>None</option>';
    setMenu.disabled = !ds.sets.length;
    list.innerHTML = vars.map((v) => {
      const o = boundObject(ed.doc, v, objs);
      const on = v.id === picked || (!picked && o && sel.has(o.id));
      return `<div class="var-row${on ? ' on' : ''}" data-var="${esc(v.id)}" title="${esc(KIND_NAMES[v.kind])}">
        <span class="var-kind">${icon16(KIND_ICON[v.kind])}</span><span class="var-name">${esc(v.name)}</span>
        <span class="var-obj">${o ? esc(o.name || (o.text ? o.text.content.slice(0, 40) : 'Object')) : ''}</span></div>`;
    }).join('');
  };
  draws.push(draw);
  draw();
}

export function render() { for (const fn of draws) fn(); }
export function unmountAll() { draws = []; }

export function panelMenu() {
  const ds = datasetsOf(), has = ds.sets.length > 0;
  return [
    ['Capture Data Set', captureDataSet],
    ...(ds.current >= 0 ? [['Update Data Set', updateDataSet], ['Rename Data Set…', renameDataSet], ['Delete Data Set', deleteDataSet]] : []),
    ...(has ? [['Previous Data Set', previousDataSet], ['Next Data Set', nextDataSet]] : []),
    null,
    ['New Variable…', newVariable],
    ['Variable Options…', variableOptions],
    ['Delete Variable', deleteVariable],
    [selectedObjects()[0]?.image ? 'Make Linked File Dynamic' : 'Make Text Dynamic', () => makeDynamic(false)],
    ['Make Visibility Dynamic', () => makeDynamic(true)],
    ['Unbind Variable', unbind],
    null,
    ['Select Bound Object', () => selectBound(false)],
    ['Select All Bound Objects', () => selectBound(true)],
    null,
    ['Import Data Sets…', importDataSets],
    ...(has ? [['Export Data Sets as CSV…', exportCsv], ['Export Data Sets…', exportDataSets]] : []),
  ];
}
