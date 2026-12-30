// Illustrator's Character Styles and Paragraph Styles panels (Window > Type).
// Styles are the document's: doc.ext['char-styles'] and doc.ext['para-styles'] (data keys are lowercase), lists
// of { id, name, ...settings }, replaced, never changed in place. A character
// style holds font, style, size, leading, tracking and colour; a paragraph
// style alignment, indents and the space before and after.
//
// Which style type uses is a reference kept with it: the run key cs (so a
// character style can cover some letters; runs.js) and text.ps (paragraph
// settings are the whole object's here, as align is). The settings
// themselves are baked into the type as ordinary settings, so type looks the
// same with this extension off, in .ai and everywhere else. A "+" after the
// style's name shows the selection differs from it (an override).
//
// Clicking a style applies it to the type selected with the Type tool, or to
// the selected type objects: the font settings through setTypeStyle(), the
// colour through applyStyle(), which both work on a range or the whole.
// Leading is the object's own, so a character style's leading goes on the
// whole object. Redefine takes the selection's settings into the style and
// puts them on all type using it (overrides of those settings go); Style
// Options does the same with typed settings.

import { ed, changed, checkpoint, selectedObjects, flash } from '/js/editor.js';
import { setTypeStyle, applyStyle, typeStyle, relayout, relayoutNow } from '/js/type.js';
import { styleAt, styleAll, charStyles, setChars } from '/js/runs.js';
import { refreshCaret } from '/js/tools/type.js';
import { fontFamilies, fontStyles } from '/js/fonts.js';
import { ask } from '/js/dialog.js';
import { uid } from '/js/doc.js';
import { esc, part, icon16 } from '/js/fields.js';

const ALIGNS = [['left', 'Align Left'], ['center', 'Align Center'], ['right', 'Align Right'], ['justify', 'Justify with Last Line Aligned Left'], ['justify-all', 'Justify All Lines']];
const SPACES = ['indentLeft', 'indentRight', 'indentFirst', 'spaceBefore', 'spaceAfter'];
const HEX = /^#[0-9a-f]{6}$/i;
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);

// What each setting may be, cleaned.
const CHECK = {
  family: (v) => (typeof v === 'string' && v.trim() ? v.slice(0, 100) : undefined),
  style: (v) => (typeof v === 'string' && v.trim() ? v.slice(0, 100) : undefined),
  size: (v) => num(v, 0.1, 1296),
  leading: (v) => num(v, 0, 5000),
  tracking: (v) => num(v, -1000, 10000),
  fill: (v) => (typeof v === 'string' && (HEX.test(v) || v === 'none') ? v.toLowerCase() : undefined),
  align: (v) => (ALIGNS.some(([k]) => k === v) ? v : undefined),
  indentLeft: (v) => num(v, 0, 5000),
  indentRight: (v) => num(v, 0, 5000),
  indentFirst: (v) => num(v, -5000, 5000),
  spaceBefore: (v) => num(v, 0, 5000),
  spaceAfter: (v) => num(v, 0, 5000),
};

const KINDS = {
  char: {
    key: 'char-styles', ref: 'cs', name: 'Character Style', normal: '[Normal Character Style]',
    attrs: ['family', 'style', 'size', 'leading', 'tracking', 'fill'],
  },
  para: {
    key: 'para-styles', ref: 'ps', name: 'Paragraph Style', normal: '[Normal Paragraph Style]',
    attrs: ['align', ...SPACES],
  },
};

function cleanList(kind) {
  return (v) => {
    if (!Array.isArray(v)) return undefined;
    const out = [], ids = new Set();
    for (const s of v.slice(0, 1000)) {
      if (!s || typeof s.id !== 'string' || !/^[\w-]{1,60}$/.test(s.id) || ids.has(s.id)) continue;
      ids.add(s.id);
      const st = { id: s.id, name: String(s.name ?? '').slice(0, 80).trim() || KINDS[kind].name };
      for (const k of KINDS[kind].attrs) { const c = CHECK[k](s[k]); if (c !== undefined) st[k] = c; }
      out.push(st);
    }
    return out.length ? out : undefined;
  };
}

const listOf = (kind) => ed.doc.ext?.[KINDS[kind].key] || [];
function setList(kind, list) {
  const ext = { ...ed.doc.ext, [KINDS[kind].key]: list.length ? list : undefined };
  if (!list.length) delete ext[KINDS[kind].key];
  ed.doc.ext = ext;
}
const textObjects = () => ed.doc.layers.flatMap((l) => l.objects.filter((o) => o.text));

// ---------- the selection ----------

// The selected type's settings where the Type tool is, or of its first
// letter: { ...settings, ref } (ref: the style it uses), or null.
function current(kind) {
  const obj = selectedObjects().find((o) => o.text);
  if (!obj) return null;
  const t = obj.text;
  if (kind === 'para') return { align: t.align || 'left', ...Object.fromEntries(SPACES.map((k) => [k, t[k] || 0])), ref: t.ps || '' };
  const range = ed.ui.typing?.id === obj.id ? ed.ui.typing : null;
  const at = range ? Math.max(0, range.from - (range.from === range.to ? 1 : 0)) : 0;
  const c = styleAt(obj, at);
  return { family: c.family, style: c.style, size: c.size, leading: t.leading || 0, tracking: c.tracking || 0, fill: typeof c.fill === 'string' ? c.fill : undefined, ref: c.cs || '' };
}

const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.005 : a === b);
const overridden = (kind, s, cur) => KINDS[kind].attrs.some((k) => s[k] !== undefined && !same(s[k], cur[k] ?? (k === 'align' ? 'left' : k === 'fill' ? undefined : 0)));

// ---------- applying ----------

// Puts style s (null: none, the Normal style) on the selection.
async function apply(kind, s) {
  const objs = selectedObjects().filter((o) => o.text);
  if (!objs.length) { flash('Select type to apply the style to.'); return; }
  const { ref, attrs } = KINDS[kind];
  const patch = { [ref]: s ? s.id : '' };
  for (const k of attrs) if (s && s[k] !== undefined && k !== 'fill') patch[k] = s[k];
  await setTypeStyle(patch);
  // The settings for new type keep the font, not the reference.
  for (const k of ['cs', 'ps', ...SPACES]) delete typeStyle[k];
  if (s?.fill) for (const o of selectedObjects().filter((x) => x.text)) applyStyle(o, { fill: s.fill });
  refreshCaret();
  changed('style');
}

// Puts style s's settings on all type using it (one undo step with the change
// that called it).
async function restyleUsers(kind, s) {
  const font = Object.fromEntries(['family', 'style', 'size', 'tracking'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
  const paint = s.fill ? { fill: s.fill } : {};
  const busy = [];
  for (const o of textObjects()) {
    if (kind === 'para') {
      if (o.text.ps !== s.id) continue;
      o.text = { ...o.text, ...Object.fromEntries(KINDS.para.attrs.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) };
    } else {
      const list = charStyles(o);
      if (!list.some((c) => c.cs === s.id)) continue;
      if (list.every((c) => c.cs === s.id)) styleAll(o, { ...font, ...paint });
      else setChars(o, o.text.content, list.map((c) => (c.cs === s.id ? { ...c, ...font, ...paint } : c)));
      if (s.leading !== undefined) o.text = { ...o.text, leading: s.leading };
    }
    busy.push(relayout(o, true));
  }
  await Promise.all(busy);
  changed();
}

// The style the panel's commands act on: the one last clicked, else the
// selection's.
const picked = { char: null, para: null };
function target(kind) {
  const id = picked[kind] ?? current(kind)?.ref;
  return listOf(kind).find((s) => s.id === id) || null;
}

function nextName(kind) {
  const names = new Set(listOf(kind).map((s) => s.name));
  let n = 1;
  while (names.has(`${KINDS[kind].name} ${n}`)) n++;
  return `${KINDS[kind].name} ${n}`;
}

// A new style from the selection's settings (or the settings for new type).
function newStyle(kind) {
  const cur = current(kind) || (kind === 'char'
    ? { family: typeStyle.family, style: typeStyle.style, size: typeStyle.size, leading: typeStyle.leading, tracking: typeStyle.tracking }
    : { align: typeStyle.align || 'left' });
  const s = cleanList(kind)([{ id: uid().slice(0, 13), name: nextName(kind), ...cur }])[0];
  checkpoint();
  setList(kind, [...listOf(kind), s]);
  picked[kind] = s.id;
  changed('style');
  return s;
}

function duplicate(kind) {
  const s = target(kind);
  if (!s) { flash(`Pick a ${KINDS[kind].name.toLowerCase()} to duplicate.`); return; }
  const copy = { ...s, id: uid().slice(0, 13), name: `${s.name} copy`.slice(0, 80) };
  checkpoint();
  const list = listOf(kind).slice();
  list.splice(list.indexOf(s) + 1, 0, copy);
  setList(kind, list);
  picked[kind] = copy.id;
  changed('style');
}

// Deletes the style; type using it keeps its settings and loses the reference.
function remove(kind) {
  const s = target(kind);
  if (!s) { flash(`Pick a ${KINDS[kind].name.toLowerCase()} to delete.`); return; }
  checkpoint();
  setList(kind, listOf(kind).filter((x) => x !== s));
  for (const o of textObjects()) {
    if (kind === 'para') {
      if (o.text.ps === s.id) { o.text = { ...o.text }; delete o.text.ps; }
      continue;
    }
    const list = charStyles(o);
    if (!list.some((c) => c.cs === s.id)) continue;
    o.text = { ...o.text };
    if (o.text.cs === s.id) delete o.text.cs;
    setChars(o, o.text.content, list.map((c) => (c.cs === s.id ? { ...c, cs: undefined } : c)));
    relayoutNow(o, true);
  }
  picked[kind] = null;
  changed();
}

async function redefine(kind) {
  const s = target(kind), cur = current(kind);
  if (!s) { flash(`Pick a ${KINDS[kind].name.toLowerCase()} to redefine.`); return; }
  if (!cur) { flash('Select type to take the settings from.'); return; }
  const { ref, ...settings } = cur;
  const next = cleanList(kind)([{ ...s, ...settings }])[0];
  checkpoint();
  setList(kind, listOf(kind).map((x) => (x.id === s.id ? next : x)));
  await restyleUsers(kind, next);
}

async function options(kind, s = target(kind)) {
  if (!s) { flash(`Pick a ${KINDS[kind].name.toLowerCase()} first.`); return; }
  const fields = [{ key: 'name', label: 'Style Name', value: s.name, text: true }];
  if (kind === 'char') {
    fields.push(
      { key: 'family', label: 'Font Family', value: s.family ?? '', text: true },
      { key: 'style', label: 'Font Style', value: s.style ?? '', text: true },
      { key: 'size', label: 'Size (pt)', value: s.size ?? 12, min: 0.1, max: 1296 },
      { key: 'leading', label: 'Leading (pt, 0 is Auto)', value: s.leading ?? 0, min: 0, max: 5000 },
      { key: 'tracking', label: 'Tracking', value: s.tracking ?? 0, min: -1000, max: 10000, step: 10 },
      { key: 'fill', label: 'Color', value: HEX.test(s.fill || '') ? s.fill : '#000000', color: true },
    );
  } else {
    fields.push(
      { key: 'align', label: 'Alignment', value: s.align ?? 'left', options: ALIGNS },
      { key: 'indentLeft', label: 'Left Indent (pt)', value: s.indentLeft ?? 0, min: 0, max: 5000 },
      { key: 'indentRight', label: 'Right Indent (pt)', value: s.indentRight ?? 0, min: 0, max: 5000 },
      { key: 'indentFirst', label: 'First Line Indent (pt)', value: s.indentFirst ?? 0, min: -5000, max: 5000 },
      { key: 'spaceBefore', label: 'Space Before (pt)', value: s.spaceBefore ?? 0, min: 0, max: 5000 },
      { key: 'spaceAfter', label: 'Space After (pt)', value: s.spaceAfter ?? 0, min: 0, max: 5000 },
    );
  }
  const v = await ask(`${KINDS[kind].name} Options`, fields);
  if (!v) return;
  if (kind === 'char') {
    // A font that isn't installed keeps the one the style had.
    const family = (await fontFamilies()).find((f) => f.toLowerCase() === String(v.family).trim().toLowerCase());
    if (v.family.trim() && !family) flash(`${v.family} isn't installed.`);
    v.family = family || s.family;
    const styles = v.family ? await fontStyles(v.family) : [];
    v.style = styles.find((x) => x.toLowerCase() === String(v.style).trim().toLowerCase())
      || (styles.includes(s.style) ? s.style : styles.find((x) => /^(Regular|Normal|Roman|Book)$/.test(x)) || styles[0] || s.style);
  }
  const next = cleanList(kind)([{ ...s, ...v, id: s.id }])[0];
  checkpoint();
  setList(kind, listOf(kind).map((x) => (x.id === s.id ? next : x)));
  await restyleUsers(kind, next);
}

// ---------- the panels ----------

const mounts = [];
const TRASH = icon16('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>');
const NEW = icon16('<path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M8 7v4M6 9h4"/>');

function mountFor(kind) {
  return (root) => {
    root.classList.add('type-styles-panel');
    root.innerHTML = `<div class="ts-list" data-k="list"></div>
      <div class="ts-foot"><span class="grow"></span><button class="ic" data-k="new" title="Create New Style">${NEW}</button><button class="ic" data-k="del" title="Delete Selected Style">${TRASH}</button></div>`;
    const m = { root, kind, html: '' };
    mounts.push(m);
    const list = part(root, 'list');
    list.addEventListener('click', (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      const id = row.dataset.id;
      picked[kind] = id || null;
      draw(m);
      if (selectedObjects().some((o) => o.text)) apply(kind, listOf(kind).find((s) => s.id === id) || null);
    });
    list.addEventListener('dblclick', (e) => {
      const id = e.target.closest('[data-id]')?.dataset.id;
      const s = id && listOf(kind).find((x) => x.id === id);
      if (s) options(kind, s);
    });
    part(root, 'new').addEventListener('click', () => newStyle(kind));
    part(root, 'del').addEventListener('click', () => remove(kind));
    draw(m);
  };
}

function draw(m) {
  const { kind } = m, cur = current(kind);
  const on = picked[kind] ?? cur?.ref ?? '';
  const row = (id, name, plus) => `<div class="ts-row${id === on ? ' active' : ''}" data-id="${esc(id)}">${esc(name)}${plus ? '<span class="ts-plus">+</span>' : ''}</div>`;
  const html = row('', KINDS[kind].normal, false)
    + listOf(kind).map((s) => row(s.id, s.name, cur && cur.ref === s.id && overridden(kind, s, cur))).join('');
  if (html !== m.html) { part(m.root, 'list').innerHTML = html; m.html = html; }
}

function render() {
  for (const m of mounts) if (m.root.isConnected) draw(m);
}

const menuFor = (kind) => () => {
  const n = KINDS[kind].name;
  return [
    [`New ${n}…`, () => { const s = newStyle(kind); options(kind, s); }],
    [`Duplicate ${n}`, () => duplicate(kind)],
    [`Delete ${n}`, () => remove(kind)],
    null,
    [`Redefine ${n}`, () => redefine(kind)],
    [`${n} Options…`, () => options(kind)],
  ];
};

const CHAR_ICON = '<path d="M3 19L8.5 5h1L15 19M5.2 14h7.6"/><path d="M15 9h6M15 12.5h6M17 16h4"/>';
const PARA_ICON = '<path d="M10 19V5h7M14 5v14M10 5a4 4 0 0 0 0 8"/><path d="M3 17h4M3 20h4"/>';

export function activate(api) {
  api.css('type-styles.css');
  api.doc.extend('char-styles', cleanList('char'));
  api.doc.extend('para-styles', cleanList('para'));
  // A selection that moves into or out of a style, or a style dropped by undo.
  api.onChange((kinds) => { if (kinds.has('selection') || kinds.has('doc') || kinds.has('style')) render(); });
  api.panels.add({ id: 'char-styles', name: 'Character Styles', label: '&Character Styles', window: 'Type', icon: CHAR_ICON, group: 'character', mount: mountFor('char'), render, menu: menuFor('char') });
  api.panels.add({ id: 'para-styles', name: 'Paragraph Styles', label: '&Paragraph Styles', window: 'Type', icon: PARA_ICON, group: 'character', mount: mountFor('para'), render, menu: menuFor('para') });
  for (const kind of ['char', 'para']) {
    const n = KINDS[kind].name, id = kind === 'char' ? 'char-style' : 'para-style';
    api.commands.add(`type.new-${id}`, () => newStyle(kind), { label: `New ${n}` });
    api.commands.add(`type.redefine-${id}`, () => redefine(kind), { label: `Redefine ${n}` });
  }
}
