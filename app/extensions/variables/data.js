// Variables and data sets, the pure part (no DOM, so test/variables.mjs runs
// it in Node): cleaning them from files, CSV in and out, and applying a data
// set to a document's objects.
//
// doc.ext.variables: [{ id, name, kind, obj }], kind 'text' (Text String: the
//   whole wording of a type object), 'visibility' (any object's hidden state)
//   or 'image' (Linked File: a picture object's picture). obj is the bound
//   object's id, absent while unbound.
// doc.ext.datasets: { sets: [{ name, values: { <variable id>: text } }],
//   current (the index of the data set applied last, or -1), folder (where the
//   data file was, for relative picture paths) }.
// Both are replaced, never changed in place.

export const KINDS = ['text', 'visibility', 'image'];
export const KIND_NAMES = { text: 'Text String', visibility: 'Visibility', image: 'Linked File' };
// Illustrator's CSV marks a picture column with @ and a visibility column with #.
const PREFIX = { image: '@', visibility: '#', text: '' };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const str = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);

// Every object in a document, by id.
export function objectsById(doc) {
  const out = new Map();
  for (const l of doc?.layers || []) for (const o of l.objects || []) out.set(o.id, o);
  return out;
}

// Whether obj can be bound to a variable of this kind.
export const fits = (kind, obj) => !!obj && (kind === 'visibility' || (kind === 'text' ? !!obj.text : kind === 'image' ? !!obj.image : false));

// A name not yet in the list: "Variable 3", or the name with " 2".
export function freeName(want, names) {
  const taken = new Set(names);
  if (want && !taken.has(want)) return want;
  const base = want || 'Variable';
  for (let n = want ? 2 : 1; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

// doc.ext.variables from a file. With the document (doc.ext), bindings to
// objects that are gone, or that can't hold that kind, are dropped.
export function cleanVariables(v, doc) {
  if (!Array.isArray(v)) return undefined;
  const objs = doc ? objectsById(doc) : null;
  const out = [], ids = new Set(), names = [];
  for (const x of v.slice(0, 2000)) {
    if (!x || typeof x !== 'object' || !ID.test(x.id) || ids.has(x.id) || !KINDS.includes(x.kind)) continue;
    const name = freeName(str(x.name, 200).trim(), names);
    const own = { id: x.id, name, kind: x.kind };
    if (typeof x.obj === 'string' && ID.test(x.obj) && (!objs || fits(x.kind, objs.get(x.obj)))) own.obj = x.obj;
    ids.add(x.id);
    names.push(name);
    out.push(own);
  }
  return out.length ? out : undefined;
}

// doc.ext.datasets from a file.
export function cleanDatasets(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.sets)) return undefined;
  const sets = v.sets.slice(0, 10000).filter((s) => s && typeof s === 'object').map((s, i) => {
    const values = {};
    if (s.values && typeof s.values === 'object') {
      for (const [k, val] of Object.entries(s.values).slice(0, 2000)) if (ID.test(k)) values[k] = str(val, 100000);
    }
    return { name: str(s.name, 200).trim() || `Data Set ${i + 1}`, values };
  });
  if (!sets.length) return undefined;
  const out = { sets, current: Number.isInteger(v.current) && v.current >= 0 && v.current < sets.length ? v.current : -1 };
  if (typeof v.folder === 'string' && v.folder) out.folder = v.folder.slice(0, 2000);
  return out;
}

// A variable's binding, or null if it has none or its object has gone.
export function boundObject(doc, variable, objs = objectsById(doc)) {
  const o = variable.obj && objs.get(variable.obj);
  return o && fits(variable.kind, o) ? o : null;
}

// ---------- CSV ----------

// Rows of fields. Quotes may hold commas, quotes ("") and line breaks. The
// delimiter is a comma, or a tab or semicolon if the first line has more of those.
export function parseCSV(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.slice(0, text.search(/\r?\n|$/)).replace(/"[^"]*"/g, '');
  const count = (c) => first.split(c).length - 1;
  const sep = [',', '\t', ';'].reduce((a, b) => (count(b) > count(a) ? b : a), ',');
  const rows = [];
  let row = [], field = '', quoted = false, i = 0;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === sep) { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // Lines with nothing in them don't count.
  return rows.filter((r) => r.some((f) => f !== ''));
}

const quote = (f) => (/[",\r\n]|^\s|\s$/.test(f) ? `"${f.replace(/"/g, '""')}"` : f);
export const toCSV = (rows) => `\uFEFF${rows.map((r) => r.map((f) => quote(String(f ?? ''))).join(',')).join('\r\n')}\r\n`;

// A header cell as { name, kind }: @ for a picture column, # for visibility.
export function column(cell) {
  const s = String(cell).trim();
  if (s.startsWith('@')) return { name: s.slice(1).trim(), kind: 'image' };
  if (s.startsWith('#')) return { name: s.slice(1).trim(), kind: 'visibility' };
  return { name: s, kind: 'text' };
}

// Data sets from rows (the first a header naming the variables), against the
// variables there are: a column takes the variable of its name, or makes a new
// unbound one. Returns { variables, sets }.
export function fromRows(rows, variables = [], newId = () => Math.random().toString(36).slice(2, 12)) {
  if (rows.length < 1) throw new Error('The file has no header row.');
  const vars = [...variables];
  const cols = rows[0].map((cell) => {
    const { name, kind } = column(cell);
    if (!name) return null;
    let v = vars.find((x) => x.name === name);
    if (!v) {
      v = { id: newId(), name, kind };
      vars.push(v);
    }
    return v.id;
  });
  if (!cols.some(Boolean)) throw new Error('The header row names no variables.');
  const sets = rows.slice(1).map((r, i) => {
    const values = {};
    cols.forEach((id, c) => { if (id) values[id] = r[c] ?? ''; });
    return { name: `Data Set ${i + 1}`, values };
  });
  return { variables: vars, sets };
}

// The rows of a CSV for the data sets: a header of the variables (marked as
// Illustrator marks them), then a row per data set.
export function toRows(variables, sets) {
  return [
    variables.map((v) => PREFIX[v.kind] + v.name),
    ...sets.map((s) => variables.map((v) => s.values[v.id] ?? '')),
  ];
}

// ---------- applying ----------

// A visibility value: true, false, or null for one that says neither.
export function visibleOf(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (/^(true|1|yes|y|on|visible|show|shown)$/.test(s)) return true;
  if (/^(false|0|no|n|off|hidden|hide|invisible)$/.test(s)) return false;
  return null;
}

// Where a Linked File value points: { path } on this computer (relative ones
// against folder, the data file's), { url } on the web, or null.
export function resolvePath(value, folder = '') {
  let s = String(value ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return { url: s };
  if (/^file:\/\//i.test(s)) {
    try { s = decodeURIComponent(s.replace(/^file:\/\/(localhost)?\/?/i, '')); } catch { return null; }
    if (!/^[a-z]:/i.test(s)) s = `/${s}`;
  }
  const win = (p) => p.replace(/\//g, '\\');
  if (/^[a-z]:[\\/]/i.test(s) || /^\\\\/.test(s)) return { path: win(s) };
  if (s.startsWith('/') && !folder.includes('\\')) return { path: s };
  if (!folder) return null;
  const sep = folder.includes('\\') || /^[a-z]:/i.test(folder) ? '\\' : '/';
  const parts = folder.replace(/[\\/]+$/, '').split(/[\\/]/);
  for (const seg of s.split(/[\\/]+/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (parts.length > 1) parts.pop(); } else parts.push(seg);
  }
  return { path: parts.join(sep) };
}

// A picture's matrix and frame for a new picture w x h in the old one's place:
// fitted in proportion inside the old frame, centred, along its axes.
export function fitPicture(m, w, h) {
  const [a, b, c, d, e, f] = m;
  const la = Math.hypot(a, b), lb = Math.hypot(c, d);
  let su = 1, sv = 1;
  if (la > 0 && lb > 0 && w > 0 && h > 0) {
    if (w / h > la / lb) sv = (la * h) / w / lb; else su = (lb * w) / h / la;
  }
  const ou = (1 - su) / 2, ov = (1 - sv) / 2;
  const nm = [a * su, b * su, c * sv, d * sv, e + a * ou + c * ov, f + b * ou + d * ov];
  const at = (u, v) => {
    const x = nm[0] * u + nm[2] * v + nm[4], y = nm[1] * u + nm[3] * v + nm[5];
    return { x, y, ix: x, iy: y, ox: x, oy: y };
  };
  return { m: nm, nodes: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)] };
}

const sameMatrix = (a, b) => Array.isArray(a) && a.length === 6 && a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

// obj.ext.datamerge on a picture a data set has changed: { m, frame }, its
// matrix as fitted and the frame it was fitted into.
export function cleanFrame(v) {
  const six = (a) => Array.isArray(a) && a.length === 6 && a.every(Number.isFinite);
  return v && six(v.m) && six(v.frame) ? { m: [...v.m], frame: [...v.frame] } : undefined;
}

// Type with new wording, in the style of its first letter.
const FONT_KEYS = ['family', 'style', 'size', 'tracking'], PAINT_KEYS = ['fill', 'stroke', 'strokeWidth'];
export function retext(obj, content) {
  const [first] = obj.text.runs || [];
  const t = { ...obj.text, content };
  delete t.runs;
  for (const k of FONT_KEYS) if (first?.[k] !== undefined) t[k] = first[k];
  for (const k of PAINT_KEYS) if (first?.[k] !== undefined) obj[k] = first[k];
  obj.text = t;
}

// Puts a data set's values on the bound objects of doc (changing them in
// place; the caller checkpoints first). pictures maps a value to a picture as
// { ref, w, h }, or null if it couldn't be read. Returns { texts: the type
// objects whose wording changed (to be set again), missing: values that gave
// no picture }.
export function applySet(doc, variables, set, pictures = new Map()) {
  const objs = objectsById(doc), texts = [], missing = [];
  for (const v of variables) {
    if (!set || !(v.id in set.values)) continue;
    const o = boundObject(doc, v, objs), value = set.values[v.id];
    if (!o) continue;
    if (v.kind === 'text') {
      const content = String(value).replace(/\r\n?/g, '\n').replace(/[\uFFFB\uFFFC]/g, '');
      if (content !== o.text.content) { retext(o, content); texts.push(o); }
    } else if (v.kind === 'visibility') {
      const on = visibleOf(value);
      if (on !== null) o.visible = on;
    } else if (v.kind === 'image') {
      if (!String(value).trim()) continue;
      const pic = pictures.get(value);
      if (!pic) { missing.push(value); continue; }
      if (pic.ref === o.image.ref) continue;
      // Fitted into the frame the picture had before data sets changed it,
      // unless it has been moved or resized since, so frames don't shrink.
      const was = o.ext?.datamerge, frame = was && sameMatrix(was.m, o.image.m) ? was.frame : o.image.m;
      const { m, nodes } = fitPicture(frame, pic.w, pic.h);
      o.image = { ...o.image, ref: pic.ref, m };
      o.nodes = nodes;
      o.ext = { ...(o.ext || {}), datamerge: { m, frame } };
    }
  }
  return { texts, missing };
}

// What the bound objects hold now, as a data set's values. A Linked File
// keeps the value it was last given (the picture's own path isn't known).
export function capture(doc, variables, last = null) {
  const objs = objectsById(doc), values = {};
  for (const v of variables) {
    const o = boundObject(doc, v, objs);
    if (v.kind === 'text') values[v.id] = o ? o.text.content.replace(/[\uFFFB\uFFFC]/g, '') : last?.values[v.id] ?? '';
    else if (v.kind === 'visibility') values[v.id] = o ? String(o.visible !== false) : last?.values[v.id] ?? 'true';
    else values[v.id] = last?.values[v.id] ?? '';
  }
  return values;
}

// The image values of the data sets, for reading the pictures beforehand.
export const pictureValues = (variables, sets) => [...new Set(sets.flatMap((s) => variables.filter((v) => v.kind === 'image').map((v) => s.values[v.id]).filter((x) => x && String(x).trim())))];
