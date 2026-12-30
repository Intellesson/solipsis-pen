// Edit > Edit Colors, as Illustrator's, simplified: Recolor Artwork… lists
// every colour of the selection (fills, strokes, gradient stops, type's
// letters) with how often it is used and gives each a new colour (a colour
// well or a hex field), with Recolor Art (a live preview), Colors (merge the
// nearest until that many are left), Randomly Change Color Order and Reset;
// Cancel puts everything back and OK is one undo step. Beside it Adjust
// Color Balance… (RGB or CMYK), Convert to CMYK, Convert to Grayscale and
// Invert Colors.
//
// Inks (ink.js): a colour that stays, or becomes another colour of the
// selection (merging, shuffling), keeps its hex and so its CMYK numbers; a
// colour typed in RGB is made plain (plainHex); CMYK results are registered
// (registerInk). Type's letters are recoloured run by run as a new text
// object (applyStyle would paint every letter one colour); paths go through
// applyStyle. A fill standing for something an extension draws (its data
// says the fill is its hex: a pattern's fallback colour) is left alone.

import { ed, changed, checkpoint, selectedObjects, flash } from '/js/editor.js';
import { isArt } from '/js/doc.js';
import { registerInk, plainHex, hasInk, inkOf, hexToInk } from '/js/ink.js';
import { applyStyle } from '/js/type.js';
import { ask } from '/js/dialog.js';
import { colorsOf, mappedLook, reduce, shuffle, invertHex, grayHex, lightness, balanceRgb, balanceInk, isHex } from './recolor-core.js';

const skip = (o) => Object.values(o.ext || {}).some((v) => v && typeof v === 'object' && v.hex === o.fill);
const targets = () => selectedObjects().filter((o) => isArt(o) && !o.image);

function setLook(o, look) {
  const { text, ...paint } = look;
  if (text) { o.text = text; Object.assign(o, paint); }
  else if (Object.keys(paint).length) applyStyle(o, paint);
}
// What to put back: the objects' paint and the ink table.
function snapshot(objs) {
  const inks = ed.doc.inks, s = objs.map((o) => [o, o.fill, o.stroke, o.text]);
  return () => {
    for (const [o, f, st, t] of s) { o.fill = f; o.stroke = st; if (t !== undefined) o.text = t; }
    if (inks) ed.doc.inks = inks; else delete ed.doc.inks;
  };
}
// Recolours objs through fn(hex), each colour asked once.
function paintWith(objs, fn) {
  const seen = new Map();
  const f = (h) => { if (!seen.has(h)) seen.set(h, fn(h)); return seen.get(h); };
  for (const o of objs) setLook(o, mappedLook(o, f, skip));
}

const inked = (hex) => hasInk(hex, ed.doc);
const withInk = (ink) => { const r = registerInk(ink, ed.doc); ed.doc.inks = r.inks; return r.hex; };
const plain = (hex) => plainHex(hex, ed.doc);

// One undo step through fn(hex).
function recolorWith(fn) {
  const objs = targets();
  if (!objs.length) { flash('Select artwork to change its colours.'); return false; }
  checkpoint();
  paintWith(objs, fn);
  changed('style');
  return true;
}

const invert = () => recolorWith((h) => (inked(h) ? withInk(hexToInk(invertHex(h))) : plain(invertHex(h))));
const grayscale = () => recolorWith((h) => (inked(h) ? withInk([0, 0, 0, 1 - lightness(h)]) : plain(grayHex(h))));
const toCmyk = () => recolorWith((h) => (inked(h) ? h : withInk(hexToInk(h))));

async function colorBalance() {
  const objs = targets();
  if (!objs.length) { flash('Select artwork to change its colours.'); return false; }
  const back = snapshot(objs);
  const fnOf = (v) => {
    const d = [v.a, v.b, v.c, v.k];
    return v.mode === 'cmyk' ? (h) => withInk(balanceInk(inkOf(h, ed.doc), d)) : (h) => plain(balanceRgb(h, d));
  };
  const range = (key, label) => ({ key, label, value: 0, min: -100, max: 100, step: 1 });
  const v = await ask('Adjust Colors', [
    { key: 'mode', label: 'Color Mode', value: 'rgb', options: [['rgb', 'RGB'], ['cmyk', 'CMYK']] },
    range('a', 'Red / Cyan (%)'), range('b', 'Green / Magenta (%)'), range('c', 'Blue / Yellow (%)'), range('k', 'Black (%, CMYK)'),
  ], ['OK'], '', (vals) => { back(); paintWith(objs, fnOf(vals)); changed('style'); });
  back();
  if (v) { checkpoint(); paintWith(objs, fnOf(v)); }
  changed('style');
  return !!v;
}

// ---------- Recolor Artwork ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (v) => Math.round(v * 100);
const tip = (hex) => (inked(hex) ? `${hex}  C=${inkOf(hex, ed.doc).map(pct).join(' ')}` : hex);

function recolorArtwork() {
  const objs = targets();
  const colors = colorsOf(objs, skip);
  if (!colors.length) { flash('Select artwork with colours to recolor.'); return Promise.resolve(false); }
  const from = new Set(colors.map(([h]) => h));
  const rows = colors.map(([hex, count]) => ({ from: hex, count, to: hex }));
  const back = snapshot(objs);
  // A colour of the selection stays as it is (inks and all); one typed is plain.
  const final = () => {
    const map = new Map(rows.map((r) => [r.from, r.to]));
    return (h) => { const t = map.get(h) || h; return t === h || from.has(t) ? t : plain(t); };
  };

  const dlg = document.createElement('dialog');
  dlg.className = 'recolor';
  dlg.innerHTML = `<form method="dialog">
    <h2>Recolor Artwork</h2>
    <div class="rc-head"><span>Current Colors (${rows.length})</span><span>New</span></div>
    <div class="rc-rows">${rows.map((r, i) => `<div class="rc-row" data-i="${i}">
      <span class="rc-sw" style="background:${r.from}" title="${esc(tip(r.from))}"></span><span class="rc-n">${r.count}</span><span class="rc-arrow">→</span>
      <input type="color" data-k="well" value="${r.to}"><input type="text" data-k="hex" maxlength="7" spellcheck="false" value="${r.to}"></div>`).join('')}</div>
    <div class="rc-opts">
      <label><input type="checkbox" data-k="live" checked> Recolor Art</label>
      <label>Colors <input type="number" data-k="reduce" min="1" max="${rows.length}" step="1" value="${rows.length}"></label>
      <button type="button" data-k="random">Randomly Change Color Order</button>
      <button type="button" data-k="reset">Reset</button>
    </div>
    <div class="buttons"><button type="button" data-k="cancel">Cancel</button><button value="ok" class="default">OK</button></div>
  </form>`;
  document.body.append(dlg);
  const q = (k) => dlg.querySelector(`[data-k="${k}"]`);
  const live = q('live');

  const show = () => {
    for (const el of dlg.querySelectorAll('.rc-row')) {
      const r = rows[Number(el.dataset.i)];
      el.querySelector('[data-k="well"]').value = r.to;
      const hex = el.querySelector('[data-k="hex"]');
      if (document.activeElement !== hex) hex.value = r.to;
      el.querySelector('[data-k="well"]').title = tip(r.to);
    }
  };
  const preview = () => {
    back();
    if (live.checked) paintWith(objs, final());
    changed('style');
  };
  const update = () => { show(); preview(); };

  dlg.addEventListener('input', (e) => {
    const row = e.target.closest('.rc-row');
    if (row) {
      const r = rows[Number(row.dataset.i)];
      let v = e.target.value.trim().toLowerCase();
      if (e.target.dataset.k === 'hex') { if (!v.startsWith('#')) v = `#${v}`; if (/^#[0-9a-f]{3}$/.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`; }
      if (!isHex(v)) return;
      r.to = v;
      update();
    } else if (e.target === q('reduce')) {
      const n = Math.round(Number(e.target.value));
      if (!(n >= 1)) return;
      const map = reduce(colors, Math.min(rows.length, n));
      for (const r of rows) r.to = map.get(r.from) || r.from;
      update();
    } else if (e.target === live) preview();
  });
  q('random').addEventListener('click', () => {
    const order = shuffle([...new Set(rows.map((r) => r.to))]);
    const was = [...new Set(rows.map((r) => r.to))];
    const to = new Map(was.map((h, i) => [h, order[i]]));
    for (const r of rows) r.to = to.get(r.to);
    update();
  });
  q('reset').addEventListener('click', () => {
    for (const r of rows) r.to = r.from;
    q('reduce').value = rows.length;
    update();
  });
  q('cancel').addEventListener('click', () => dlg.close());
  dlg.querySelector('form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); dlg.querySelector('form').requestSubmit(dlg.querySelector('.default')); }
  });

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      dlg.remove();
      back();
      if (ok) { checkpoint(); paintWith(objs, final()); }
      changed('style');
      resolve(ok);
    });
    dlg.showModal();
  });
}

export function activate(api) {
  api.css('recolor.css');
  const MENU = '&Edit/Edit C&olors', at = 'edit.deselect';
  api.commands.add('edit-colors.recolor', () => recolorArtwork(), { label: '&Recolor Artwork…', menu: MENU, at, dialog: true });
  api.commands.add('edit-colors.balance', () => colorBalance(), { label: '&Adjust Color Balance…', menu: MENU, at, dialog: true });
  api.commands.add('edit-colors.cmyk', toCmyk, { label: 'Convert to &CMYK', menu: MENU, at, separator: true });
  api.commands.add('edit-colors.grayscale', grayscale, { label: 'Convert to &Grayscale', menu: MENU, at });
  api.commands.add('edit-colors.invert', invert, { label: '&Invert Colors', menu: MENU, at });
}
