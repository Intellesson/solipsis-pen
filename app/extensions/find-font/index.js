// Illustrator's Type > Find Font…: a small window that stays open over the
// canvas. It lists every family and style the document's type uses (each
// letter's, so mixed type counts every font in it), with how many type objects
// use it; one that isn't installed is marked missing. Replace With is a font
// from that list or any installed one.
//
// Find selects the type using the font picked in the list. Change replaces it
// in the selected type, Change All in all type, each one undo step. Only the
// letters in that font change: a type object wholly in it through styleAll()
// (what setTypeStyle() does to a selected object), mixed type through
// setChars(); setTypeStyle() itself isn't used since it restyles every letter
// of the selection and the settings for new type. Then relayout() sets the
// outlines again, as setTypeStyle() would.

import { ed, checkpoint, changed, select, selectedObjects, flash } from '/js/editor.js';
import { eachObject } from '/js/doc.js';
import { relayout } from '/js/type.js';
import { charStyles, setChars, styleAll } from '/js/runs.js';
import { fontFamilies, fontStyles } from '/js/fonts.js';
import { fontMenu } from '/js/font-menu.js';
import { esc } from '/js/fields.js';

const PLAIN = /^(Regular|Normal|Roman|Book)$/;
const keyOf = (c) => `${c.family}|${c.style}`;
const nameOf = (key) => key.replace('|', ' ');

let box = null;
let picked = '';            // the font picked in the list, 'family|style'
const missing = new Map();  // 'family|style' -> true when not installed

// The fonts of one type object: a Set of 'family|style'.
function fontsIn(o) {
  const list = charStyles(o);
  return new Set(list.length ? list.map(keyOf) : [keyOf(o.text)]);
}

// Every font in the document: Map 'family|style' -> [objects using it].
function used() {
  const out = new Map();
  for (const [o] of eachObject(ed.doc)) {
    if (!o.text) continue;
    for (const k of fontsIn(o)) out.set(k, [...(out.get(k) || []), o]);
  }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

async function isMissing(key) {
  if (!missing.has(key)) {
    const [family, style] = key.split('|');
    missing.set(key, !(await fontStyles(family).catch(() => [])).includes(style));
  }
  return missing.get(key);
}

// ---------- acting ----------

function find() {
  const objs = used().get(picked) || [];
  const free = objs.filter((o) => o.visible !== false && !o.locked);
  const layerOk = (o) => ed.doc.layers.some((l) => l.objects.includes(o) && l.visible !== false && !l.locked);
  select(free.filter(layerOk).map((o) => o.id));
  changed('selection');
  say(objs.length ? `${objs.length} type object${objs.length === 1 ? '' : 's'}.` : 'Not found.');
}

// The font to put in, or null after saying why not.
async function replacement() {
  const $ = (k) => box.querySelector(`[data-k="${k}"]`);
  if ($('from').value === 'doc') {
    const key = $('docfont').value;
    if (!key) return null;
    if (await isMissing(key)) { say(`${nameOf(key)} isn't installed.`); return null; }
    const [family, style] = key.split('|');
    return { family, style };
  }
  const family = (await fontFamilies()).find((f) => f.toLowerCase() === $('family').value.trim().toLowerCase());
  if (!family) { say('Pick an installed font.'); return null; }
  const styles = await fontStyles(family);
  const style = styles.includes($('style').value) ? $('style').value : styles.find((s) => PLAIN.test(s)) || styles[0];
  return { family, style };
}

async function change(all) {
  if (!picked) { say('Pick a font in the list.'); return; }
  const to = await replacement();
  if (!to) return;
  if (keyOf(to) === picked) { say('That is the same font.'); return; }
  const chosen = new Set(selectedObjects().map((o) => o.id));
  const objs = (used().get(picked) || []).filter((o) => all || chosen.has(o.id));
  if (!objs.length) { say(all ? 'Not found.' : 'Select type using it, or Change All.'); return; }
  checkpoint();
  for (const o of objs) {
    const list = charStyles(o);
    if (!list.length || list.every((c) => keyOf(c) === picked)) styleAll(o, to);
    else setChars(o, o.text.content, list.map((c) => (keyOf(c) === picked ? { ...c, ...to } : c)));
  }
  changed();
  await Promise.all(objs.map((o) => relayout(o, true)));
  say(`Changed in ${objs.length} type object${objs.length === 1 ? '' : 's'}.`);
  if (!used().has(picked)) picked = keyOf(to);
  update();
}

// ---------- the window ----------

const part = (k) => box.querySelector(`[data-k="${k}"]`);
function say(text) { if (box) part('note').textContent = text; }

let drawing = 0;
async function update() {
  if (!box) return;
  const seq = ++drawing, fonts = used();
  const flags = new Map();
  for (const k of fonts.keys()) flags.set(k, await isMissing(k));
  if (seq !== drawing || !box) return;
  if (!fonts.has(picked)) picked = fonts.keys().next().value || '';
  const rows = [...fonts].map(([k, objs]) => `<div class="ff-row${k === picked ? ' active' : ''}${flags.get(k) ? ' missing' : ''}" data-key="${esc(k)}" role="option" aria-selected="${k === picked}"><span class="ff-name">${esc(nameOf(k))}</span><span class="ff-count">${objs.length}</span></div>`).join('');
  const list = part('list');
  if (list.innerHTML !== rows) list.innerHTML = rows;
  part('title-count').textContent = `(${fonts.size})`;
  const docfont = part('docfont'), was = docfont.value;
  const opts = [...fonts.keys()].filter((k) => !flags.get(k)).map((k) => `<option value="${esc(k)}">${esc(nameOf(k))}</option>`).join('');
  if (docfont.innerHTML !== opts) { docfont.innerHTML = opts; if ([...docfont.options].some((o) => o.value === was)) docfont.value = was; }
  const doc = part('from').value === 'doc';
  docfont.hidden = !doc;
  part('system').hidden = doc;
  for (const k of ['find', 'change', 'change-all']) part(k).disabled = !picked;
}

async function fillStyles() {
  const family = (await fontFamilies()).find((f) => f.toLowerCase() === part('family').value.trim().toLowerCase());
  const styles = family ? await fontStyles(family) : [];
  const was = part('style').value;
  part('style').replaceChildren(...styles.map((s) => new Option(s, s, false, s === was || (!styles.includes(was) && PLAIN.test(s)))));
}

function close() {
  box?.remove();
  box = null;
}

function open() {
  if (box) { part('list').focus(); return; }
  box = document.createElement('div');
  box.className = 'find-font';
  box.innerHTML = `<h2 data-k="title">Find Font</h2>
    <h3>Fonts in Document: <span data-k="title-count"></span></h3>
    <div class="ff-list" data-k="list" role="listbox" tabindex="0" aria-label="Fonts in Document"></div>
    <h3>Replace With</h3>
    <label class="ff-from">Replace With Font From<select data-k="from"><option value="doc">Document</option><option value="system">System</option></select></label>
    <select data-k="docfont" aria-label="Font in the document" style="width:100%"></select>
    <div class="ff-system" data-k="system" hidden>
      <input type="text" data-k="family" spellcheck="false" aria-label="Font family" title="Font family">
      <select data-k="style" aria-label="Font style" title="Font style"></select>
    </div>
    <p class="note" data-k="note"></p>
    <div class="buttons">
      <button type="button" data-k="find">Find</button>
      <button type="button" data-k="change">Change</button>
      <button type="button" data-k="change-all" class="default">Change All</button>
      <button type="button" data-k="done">Done</button>
    </div>`;
  document.body.append(box);
  part('list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-key]');
    if (!row) return;
    picked = row.dataset.key;
    say('');
    update();
  });
  part('list').addEventListener('dblclick', (e) => { if (e.target.closest('[data-key]')) find(); });
  part('from').addEventListener('change', () => { say(''); update(); });
  const family = part('family');
  family.value = 'Arial';
  family.addEventListener('focus', () => { family.placeholder = family.value; family.value = ''; });
  family.addEventListener('blur', () => { if (!family.value) family.value = family.placeholder; });
  family.addEventListener('change', fillStyles);
  fontMenu(family);
  fillStyles();
  part('find').addEventListener('click', find);
  part('change').addEventListener('click', () => change(false));
  part('change-all').addEventListener('click', () => change(true));
  part('done').addEventListener('click', close);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('.font-menu')) { e.preventDefault(); close(); }
  });
  // Dragged by its title.
  part('title').addEventListener('pointerdown', (e) => {
    const r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      box.style.left = `${Math.max(0, Math.min(innerWidth - 40, ev.clientX - dx))}px`;
      box.style.top = `${Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy))}px`;
      box.style.right = 'auto';
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
  update();
}

export function activate(api) {
  api.css('find-font.css');
  api.commands.add('type.find-font', open, { label: 'Find &Font…', menu: '&Type', after: 'type.outlines' });
  api.onChange((kinds) => { if (box && (kinds.has('doc') || kinds.has('style'))) update(); });
  api.onDispose(close);
}
