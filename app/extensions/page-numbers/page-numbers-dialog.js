// Type > Page Numbers: the dialog for automatic page numbers
// (page-numbers.js). Everything in a style can be set here: the lettering
// (any installed font), the badge (none, a made shape, or artwork taken from
// the selection), where it goes, and where numbering starts and in what
// format (the first page's section, which an artboard document has too).
// With more than one style, each style but the first names the pages it is
// for. The canvas shows every change at once; OK keeps them as one undo
// step, Cancel or Esc puts the document back as it was.

import { ed, changed, checkpoint, flash } from '/js/editor.js';
import { pageNumberSetup, numberStyle, NUMBER_STYLES, uid } from '/js/doc.js';
import { fontFamilies, fontStyles } from '/js/fonts.js';
import { fontMenu } from '/js/font-menu.js';
import { registerInk, hasInk, inkOf } from '/js/ink.js';
import { pagesOf, numbering, pagesInRange, STYLE_NAMES } from '/js/boards.js';
import { numberHooks, missingFonts, numbersReady } from './page-numbers.js';
import { readSelection, replaceHandPlaced } from './page-numbers-adopt.js';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// The style a document starts with: plain numbers at the foot of the page.
const FIRST = { name: 'Default', family: 'Arial', style: 'Bold', size: 14, color: '#000000', badge: 'none', v: 'bottom', h: 'outside', dx: 36, dy: 28 };
const PLAIN = /^(Regular|Normal|Roman|Book)$/;

// ---------- colours, as the Color panel takes them ----------

// '#3fa9f5', '3af', 'rgb 63 169 245', '63, 169, 245', 'cmyk 75 20 0 0' or
// '75 20 0 0' (CMYK percentages), 'none' where allowed. { hex } or
// { ink: [c, m, y, k] (0..1) } or null.
export function parseColour(text, none = false) {
  const s = String(text).trim().toLowerCase();
  if (none && (s === 'none' || s === '')) return { hex: 'none' };
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (m) return { hex: `#${m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]}` };
  const nums = (s.match(/-?\d*\.?\d+/g) || []).map(Number);
  if (/^(cmyk|c\b)/.test(s) || (nums.length === 4 && !/^rgb/.test(s))) {
    return nums.length === 4 && nums.every((v) => v >= 0 && v <= 100) ? { ink: nums.map((v) => v / 100) } : null;
  }
  if (nums.length === 3 && nums.every((v) => v >= 0 && v <= 255)) return { hex: `#${nums.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}` };
  return null;
}

// How a colour is written in a field: CMYK when it has ink numbers.
const colourText = (hex, doc) => (hex === 'none' ? 'none' : hasInk(hex, doc) ? `cmyk ${inkOf(hex, doc).map((v) => Math.round(v * 1000) / 10).join(' ')}` : hex);

let open = null;

export function pageNumbersDialog() {
  if (open || document.querySelector('dialog[open]')) return open;
  open = show().finally(() => { open = null; });
  return open;
}
numberHooks.dialog = pageNumbersDialog;

async function show() {
  const doc = ed.doc;
  const pages = pagesOf(doc), first = pages[0];
  // What the document had, put back on Cancel and before OK's one change.
  const before = { numbers: doc.pageNumbers, inks: doc.inks, section: first.section, own: new Map(pages.map((p) => [p.id, p.number])) };
  const work = structuredClone(doc.pageNumbers || pageNumberSetup({ on: true, styles: [FIRST] }));
  if (!doc.pageNumbers) work.on = true;
  let inks = doc.inks;
  const sec = { start: first.section?.start ?? 1, style: first.section?.style ?? '1', prefix: first.section?.prefix ?? '' };
  // Which pages each style but the first is for, as typed.
  const rangeText = new Map(work.styles.slice(1).map((s) => [s.id, listOf(doc, pages.filter((p) => p.number?.style === s.id))]));
  let picked = 0, then = null, families = [];

  const dlg = el('dialog', 'pn-dialog'), form = el('form');
  form.method = 'dialog';
  const status = el('p', 'pn-status');
  status.setAttribute('aria-live', 'polite');

  // ---------- fields ----------
  // A row: its name, then its controls. A row holding a colour swatch isn't a
  // <label>, so clicking its name doesn't open the system colour picker.
  const line = (label, ...controls) => {
    const swatch = controls.some((c) => c.classList?.contains('pn-colour'));
    const row = el(swatch ? 'div' : 'label', 'line');
    const name = el('span', 'pn-label', label);
    row.append(name, ...controls);
    if (swatch) controls.find((c) => c.classList?.contains('pn-colour')).querySelector('input[type=text]').setAttribute('aria-label', label);
    return row;
  };
  const number = (min, max, step = 'any', unit = '') => {
    const i = el('input');
    Object.assign(i, { type: 'number', min, max, step });
    return unit ? [i, el('span', 'unit', unit)] : [i];
  };
  const select = (options) => {
    const s = el('select');
    s.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
    return s;
  };
  const text = (placeholder = '') => {
    const i = el('input');
    Object.assign(i, { type: 'text', spellcheck: false, placeholder });
    return i;
  };
  const check = (label) => {
    const row = el('label', 'check'), i = el('input');
    i.type = 'checkbox';
    row.append(i, ` ${label}`);
    return [row, i];
  };
  // A colour: a swatch that opens the system picker, and a field taking hex,
  // RGB or CMYK.
  const colour = (allowNone) => {
    const wrap = el('span', 'pn-colour'), swatch = el('input'), field = text(allowNone ? '#rrggbb, rgb, cmyk or none' : '#rrggbb, rgb or cmyk');
    swatch.type = 'color';
    wrap.append(swatch, field);
    const c = { wrap, field, swatch, value: '#000000', onchange: null };
    c.set = (hex) => {
      c.value = hex;
      field.value = colourText(hex, { inks });
      swatch.value = hex === 'none' ? '#ffffff' : hex;
      wrap.classList.toggle('none', hex === 'none');
    };
    const take = (hex) => { c.set(hex); c.onchange?.(hex); };
    swatch.addEventListener('input', () => take(swatch.value));
    field.addEventListener('change', () => {
      const r = parseColour(field.value, allowNone);
      if (!r) { say(`"${field.value}" isn't a colour. Type a hex such as #3fa9f5, rgb 63 169 245 or cmyk 70 15 0 0.`, true); c.set(c.value); return; }
      if (r.ink) {
        const got = registerInk(r.ink, { ...ed.doc, inks });
        inks = got.inks;
        take(got.hex);
      } else take(r.hex);
    });
    return c;
  };

  const onBox = check('Number the pages automatically');
  const styleRow = el('div', 'pn-styles');
  const stylePick = el('select'), styleName = text('Style name'), addStyle = el('button', '', 'New Style'), dropStyle = el('button', '', 'Delete');
  addStyle.type = dropStyle.type = 'button';
  stylePick.setAttribute('aria-label', 'Style');
  styleName.setAttribute('aria-label', 'Style name');
  styleRow.append(el('span', 'pn-label', 'Style'), stylePick, styleName, addStyle, dropStyle);

  const fieldset = (legend, ...rows) => {
    const f = el('fieldset');
    f.append(el('legend', '', legend), ...rows);
    return f;
  };

  const start = number(1, 99999, 1), format = select(NUMBER_STYLES.map((s) => [s, STYLE_NAMES[s]])), prefix = text('none');
  const family = text('Font'), fontStyle = el('select');
  fontMenu(family);
  fontFamilies().then((f) => { families = f; }, () => {});
  const size = number(1, 1000, 'any', 'pt'), tracking = number(-1000, 10000, 1, '/1000 em'), textColour = colour(false);
  const kind = select([['none', 'None'], ['shape', 'Shape'], ['art', 'Artwork (from the selection)']]);
  const bw = number(1, 5000, 'any', 'pt'), bh = number(1, 5000, 'any', 'pt'), radius = number(0, 2500, 'any', 'pt');
  const fill = colour(true), lineColour = colour(true), weight = number(0, 500, 'any', 'pt');
  const square = check('Square the corner that touches the page corner');
  const artNote = el('span', 'pn-art-note'), takeArt = el('button', '', 'Use Selection');
  takeArt.type = 'button';
  const scope = numberHooks.scope?.() || null;
  const reach = select([['doc', 'This Document'], ...(scope ? [['all', scope.label]] : [])]);
  if (scope?.picked) reach.value = 'all';
  const ownColours = check('Keep Each Document\'s Colours');
  ownColours[1].checked = true;
  const showReach = () => { ownColours[0].hidden = reach.value !== 'all'; };
  reach.addEventListener('change', showReach);
  showReach();
  const nx = number(-1000, 1000, 'any', 'pt'), ny = number(-1000, 1000, 'any', 'pt');
  const vert = select([['bottom', 'Bottom'], ['top', 'Top']]);
  const side = select([['outside', 'Outside (alternating)'], ['inside', 'Inside (alternating)'], ['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]);
  const dx = number(-5000, 5000, 'any', 'pt'), dy = number(-5000, 5000, 'any', 'pt');
  const bleed = check('Run into the bleed where it touches the page edge');
  const range = text('e.g. 3, 7-9');

  const shapeRows = [line('Width', ...bw), line('Height', ...bh), line('Corner radius', ...radius), line('Fill', fill.wrap), line('Outline', lineColour.wrap), line('Outline weight', ...weight), square[0]];
  const artRow = line('Artwork', artNote, takeArt);
  const rangeRow = line('Pages', range);
  const dxRow = line('From the side', ...dx);

  const left = el('div', 'pn-col'), right = el('div', 'pn-col');
  left.append(
    fieldset('Numbering', line('Start at', ...start), line('Format', format), line('Prefix', prefix), ...(scope ? [line('Apply to', reach), ownColours[0]] : [])),
    fieldset('Lettering', line('Font', family), line('Font style', fontStyle), line('Size', ...size), line('Tracking', ...tracking), line('Colour', textColour.wrap)),
  );
  right.append(
    fieldset('Badge', line('Badge', kind), ...shapeRows, artRow, line('Nudge number across', ...nx), line('Nudge number up', ...ny)),
    fieldset('Position', line('Top or bottom', vert), line('Side', side), dxRow, line('From top or bottom', ...dy), bleed[0], rangeRow),
  );
  const cols = el('div', 'pn-cols');
  cols.append(left, right);

  const row = el('div', 'buttons');
  const fromSel = el('button', 'pn-left', 'Use Selection as Page Number'), replace = el('button', '', 'Replace Hand-Placed Numbers…');
  const cancel = el('button', '', 'Cancel'), ok = el('button', 'default', 'OK');
  fromSel.type = replace.type = cancel.type = 'button';
  ok.value = 'ok';
  row.append(fromSel, replace, cancel, ok);
  form.append(el('h2', '', 'Page Numbers'), onBox[0], styleRow, cols, status, row);
  dlg.append(form);

  // ---------- the working copy and the canvas ----------
  const cur = () => work.styles[picked];
  function say(msg, warn = false) {
    status.textContent = msg;
    status.classList.toggle('warn', warn);
  }

  // The pages each style is for, worked out from what is typed.
  const ownStyles = () => {
    const out = new Map();
    for (const s of work.styles.slice(1)) {
      const list = pagesInRange(ed.doc, rangeText.get(s.id) || '');
      if (!list || !String(rangeText.get(s.id) || '').trim()) continue;
      for (const p of list) if (!out.has(p.id)) out.set(p.id, s.id);
    }
    return out;
  };

  // Puts the working copy into the document (no undo: OK makes the one step).
  let frame = 0;
  function preview() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      applyTo(ed.doc);
      changed();
    });
  }
  function applyTo(d) {
    d.pageNumbers = pageNumberSetup(work);
    d.inks = inks;
    const firstNow = pagesOf(d)[0];
    if (sec.start !== 1 || sec.style !== '1' || sec.prefix || before.section) firstNow.section = { start: Math.max(1, Math.round(sec.start)), style: sec.style, prefix: sec.prefix.slice(0, 20) };
    else delete firstNow.section;
    const owners = ownStyles(), known = new Set(work.styles.map((s) => s.id));
    for (const p of pagesOf(d)) {
      const was = before.own.get(p.id);
      if (was?.hidden) { p.number = was; continue; }
      const next = { ...was };
      delete next.style;
      if (owners.has(p.id)) next.style = owners.get(p.id);
      else if (was?.style && known.has(was.style) && !rangeText.has(was.style)) next.style = was.style;
      if (Object.keys(next).length) p.number = next; else delete p.number;
    }
  }
  function putBack(d) {
    d.pageNumbers = before.numbers;
    if (!before.numbers) delete d.pageNumbers;
    d.inks = before.inks;
    if (!d.inks) delete d.inks;
    const firstNow = pagesOf(d)[0];
    if (before.section) firstNow.section = before.section; else delete firstNow.section;
    for (const p of pagesOf(d)) {
      const was = before.own.get(p.id);
      if (was) p.number = was; else delete p.number;
    }
  }

  // ---------- showing the working copy ----------
  const fillStyles = async (fam, want) => {
    let list = [];
    try { list = await fontStyles(fam); } catch { /* not readable */ }
    if (!list.includes(want)) list = [want, ...list];
    fontStyle.replaceChildren(...list.map((s) => new Option(s, s, false, s === want)));
  };
  function showStyles() {
    stylePick.replaceChildren(...work.styles.map((s, i) => new Option(i ? s.name : `${s.name} (default)`, String(i), false, i === picked)));
    const many = work.styles.length > 1;
    stylePick.hidden = !many;
    styleName.value = cur().name;
    dropStyle.hidden = !many;
    rangeRow.hidden = picked === 0;
    range.value = rangeText.get(cur().id) || '';
  }
  function showStyle() {
    const s = cur();
    family.value = s.family;
    fillStyles(s.family, s.style);
    size[0].value = s.size;
    tracking[0].value = s.tracking;
    textColour.set(s.color);
    kind.value = s.badge === 'art' && !s.art ? 'shape' : s.badge;
    bw[0].value = s.shape.w;
    bh[0].value = s.shape.h;
    radius[0].value = s.shape.radius;
    fill.set(s.shape.fill);
    lineColour.set(s.shape.line);
    weight[0].value = s.shape.weight;
    square[1].checked = s.shape.square;
    nx[0].value = s.nx;
    ny[0].value = s.ny;
    vert.value = s.v;
    side.value = s.h;
    dx[0].value = s.dx;
    dy[0].value = s.dy;
    bleed[1].checked = s.bleed;
    showKind();
  }
  function showKind() {
    const s = cur();
    for (const r of shapeRows) r.hidden = kind.value !== 'shape';
    artRow.hidden = kind.value !== 'art';
    artNote.textContent = s.art ? `${s.art.objs.length} shape${s.art.objs.length === 1 ? '' : 's'}, ${Math.round(s.art.w * 10) / 10} × ${Math.round(s.art.h * 10) / 10} pt` : 'None yet: select a badge on a page';
    dxRow.querySelector('input').disabled = side.value === 'center';
    for (const i of [nx[0], ny[0]]) i.disabled = kind.value === 'none';
  }
  function showAll() {
    onBox[1].checked = work.on;
    cols.classList.toggle('off', !work.on);
    start[0].value = sec.start;
    format.value = sec.style;
    prefix.value = sec.prefix;
    showStyles();
    showStyle();
    const missing = [...missingFonts].filter((m) => work.styles.some((s) => m === s.family || m === `${s.family} ${s.style}`));
    if (missing.length) say(`Not installed: ${missing.join(', ')}. Another font stands in for it.`, true);
  }

  // ---------- reading the fields ----------
  const numberOf = (input, fallback) => (input.value === '' || !Number.isFinite(Number(input.value)) ? fallback : Number(input.value));
  const setStyle = (patch) => {
    work.styles[picked] = numberStyle({ ...cur(), ...patch, shape: { ...cur().shape, ...patch.shape } }, picked);
    preview();
  };
  onBox[1].addEventListener('change', () => { work.on = onBox[1].checked; cols.classList.toggle('off', !work.on); preview(); });
  start[0].addEventListener('input', () => { sec.start = Math.max(1, Math.round(numberOf(start[0], sec.start))); preview(); });
  format.addEventListener('change', () => { sec.style = format.value; preview(); });
  prefix.addEventListener('input', () => { sec.prefix = prefix.value; preview(); });
  family.addEventListener('change', async () => {
    const name = (families.length ? families : await fontFamilies().catch(() => [])).find((f) => f.toLowerCase() === family.value.trim().toLowerCase());
    if (!name) { say(`"${family.value}" isn't an installed font.`, true); family.value = cur().family; return; }
    const styles = await fontStyles(name);
    const want = styles.includes(cur().style) ? cur().style : styles.find((s) => /^bold$/i.test(s)) || styles.find((s) => PLAIN.test(s)) || styles[0];
    say('');
    setStyle({ family: name, style: want });
    fillStyles(name, want);
  });
  fontStyle.addEventListener('change', () => setStyle({ style: fontStyle.value }));
  size[0].addEventListener('input', () => { const v = numberOf(size[0], 0); if (v > 0) setStyle({ size: v }); });
  tracking[0].addEventListener('input', () => setStyle({ tracking: numberOf(tracking[0], 0) }));
  textColour.onchange = (hex) => setStyle({ color: hex });
  kind.addEventListener('change', () => {
    if (kind.value === 'art' && !cur().art) { showKind(); say('Select a hand-made badge on a page, then press Use Selection.'); return; }
    setStyle({ badge: kind.value });
    showKind();
  });
  const shapeNumber = (input, key) => input.addEventListener('input', () => { const v = numberOf(input, NaN); if (Number.isFinite(v)) setStyle({ shape: { [key]: v } }); });
  shapeNumber(bw[0], 'w');
  shapeNumber(bh[0], 'h');
  shapeNumber(radius[0], 'radius');
  shapeNumber(weight[0], 'weight');
  fill.onchange = (hex) => setStyle({ shape: { fill: hex } });
  lineColour.onchange = (hex) => setStyle({ shape: { line: hex } });
  square[1].addEventListener('change', () => setStyle({ shape: { square: square[1].checked } }));
  for (const [input, key] of [[nx[0], 'nx'], [ny[0], 'ny'], [dx[0], 'dx'], [dy[0], 'dy']]) input.addEventListener('input', () => setStyle({ [key]: numberOf(input, 0) }));
  vert.addEventListener('change', () => setStyle({ v: vert.value }));
  side.addEventListener('change', () => { setStyle({ h: side.value }); showKind(); });
  bleed[1].addEventListener('change', () => setStyle({ bleed: bleed[1].checked }));
  range.addEventListener('input', () => {
    rangeText.set(cur().id, range.value);
    const ok = !range.value.trim() || pagesInRange(ed.doc, range.value);
    say(ok ? '' : `"${range.value}" doesn't name pages: use numbers such as 3, 7-9.`, !ok);
    preview();
  });

  // ---------- styles ----------
  stylePick.addEventListener('change', () => { picked = Number(stylePick.value); showStyles(); showStyle(); });
  styleName.addEventListener('input', () => {
    work.styles[picked] = { ...cur(), name: styleName.value.slice(0, 60) || (picked ? `Style ${picked + 1}` : 'Default') };
    stylePick.options[picked].text = picked ? cur().name : `${cur().name} (default)`;
  });
  addStyle.addEventListener('click', () => {
    const s = numberStyle({ ...structuredClone(cur()), id: uid(), name: `Style ${work.styles.length + 1}` }, work.styles.length);
    work.styles.push(s);
    rangeText.set(s.id, '');
    picked = work.styles.length - 1;
    showStyles();
    showStyle();
    say(`${s.name} is a copy of the style before. Type the pages it is for under Position.`);
    range.focus();
  });
  dropStyle.addEventListener('click', () => {
    if (work.styles.length < 2) return;
    const [gone] = work.styles.splice(picked, 1);
    rangeText.delete(gone.id);
    // The first style is the default: the next one takes its place.
    if (picked === 0) rangeText.delete(work.styles[0].id);
    picked = Math.max(0, picked - 1);
    showStyles();
    showStyle();
    say(`${gone.name} is gone; its pages have ${work.styles[0].name}.`);
    preview();
  });

  // ---------- taking a hand-made badge ----------
  const take = () => {
    const r = readSelection(ed.doc);
    if (r.error) { say(r.error, true); return false; }
    work.styles[picked] = numberStyle({ ...cur(), ...r.style, id: cur().id, name: cur().name }, picked);
    if (r.start && r.start.board === first) sec.start = r.start.start;
    else if (r.start) say(`${r.note} (Its numbering starts on a later page: set that in Numbering & Section Options.)`);
    work.on = true;
    showAll();
    say(r.note);
    preview();
    return true;
  };
  takeArt.addEventListener('click', take);
  fromSel.addEventListener('click', take);
  replace.addEventListener('click', () => { then = 'replace'; form.requestSubmit(ok); });

  // ---------- closing ----------
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      e.target.dispatchEvent(new Event('change', { bubbles: true }));
      form.requestSubmit(ok);
    }
  });
  cancel.addEventListener('click', () => dlg.close());

  return new Promise((resolve) => {
    dlg.addEventListener('close', async () => {
      cancelAnimationFrame(frame);
      dlg.remove();
      const d = ed.doc;
      putBack(d);
      if (dlg.returnValue !== 'ok' || d !== doc) {
        changed();
        resolve(false);
        return;
      }
      checkpoint();
      applyTo(d);
      changed();
      await numbersReady(d);
      const n = numbering(d).length;
      flash(work.on ? `Page numbers on ${n} page${n === 1 ? '' : 's'}${sec.start !== 1 ? `, from ${numbering(d)[0].label}` : ''}.` : 'Automatic page numbers are off.');
      if (scope && reach.value === 'all') await scope.run({ replace: then === 'replace', keepColours: ownColours[1].checked });
      else if (then === 'replace') await replaceHandPlaced();
      resolve(true);
    });
    document.body.append(dlg);
    showAll();
    dlg.showModal();
    onBox[1].focus();
    if (!doc.pageNumbers) preview();
  });
}

// "3, 7-9": a list of pages as their numbers read.
function listOf(doc, list) {
  const all = numbering(doc), at = new Map(all.map((e, i) => [e.page.id, i])), runs = [];
  for (const p of list) {
    const i = at.get(p.id), last = runs[runs.length - 1];
    if (last && last.to === i - 1) last.to = i; else runs.push({ from: i, to: i });
  }
  return runs.map((r) => (r.from === r.to ? all[r.from].label : `${all[r.from].label}-${all[r.to].label}`)).join(', ');
}

