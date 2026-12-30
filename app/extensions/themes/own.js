// The user's own themes, made in the Themes Library with nothing to write: a
// name, four colours, and as much more as they like (skin.js), each worked out
// while it is on Auto. New Theme starts from the theme in use, Copy from any
// made of colours. The app wears each change while the dialog is up. They are
// the user's: `<id>.themes` in the page's storage.

import { ID } from '/js/brand.js';
import { el } from '/js/library.js';
import { confirm, notify } from '/js/dialog.js';
import { cleanLook, fullColours, stripeOf, GLOW, START, MORE } from './skin.js';
import { PATTERNS } from './patterns.js';

const KEY = `${ID}.themes`, MOST = 1600;   // px, a picture's longer side
const PICTURE = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;
let library = null;   // index.js's { get, current, use, put, drop, preview }

function clean(t) {
  if (!t || typeof t !== 'object' || !/^own-[a-z0-9]{1,20}$/.test(t.id)) return null;
  const picture = PICTURE.test(t.picture?.url || '') ? { url: t.picture.url, tile: !!t.picture.tile } : null;
  return { id: t.id, name: String(t.name || '').replace(/\s*&\s*/g, ' and ').trim().slice(0, 40) || 'My Theme', look: cleanLook(t.look), picture };
}
let mine = [];
function save(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { notify('There is no room left to keep the theme. A smaller picture, or none, will fit.'); return false; }
  mine = list;
  return true;
}

export function loadOwn(lib) {
  library = lib;
  try { mine = JSON.parse(localStorage.getItem(KEY) || '[]').map(clean).filter(Boolean); } catch { mine = []; }
  for (const t of mine) lib.put(t);
}

// A picture (a Blob), made small enough to keep.
async function asPicture(blob, tile = false) {
  const pic = await createImageBitmap(blob), k = Math.min(1, MOST / Math.max(pic.width, pic.height));
  const cv = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(pic.width * k)), height: Math.max(1, Math.round(pic.height * k)) });
  cv.getContext('2d').drawImage(pic, 0, 0, cv.width, cv.height);
  pic.close();
  const url = cv.toDataURL('image/webp', 0.82);
  if (!PICTURE.test(url)) throw new Error('not kept');
  return { url, tile };
}
async function choosePicture() {
  const r = await window.bridge?.openFile?.('place');
  if (!r) return null;
  try { return await asPicture(new Blob([r.bytes])); } catch { notify('That picture could not be read. A PNG, JPEG or WebP will do.'); return null; }
}

const NAMES = { background: 'Background', text: 'Text', accent: 'Accent', canvas: 'Canvas', panels: 'Panels', buttons: 'Buttons', fields: 'Fields', borders: 'Borders', quiet: 'Quiet Text', selected: 'Selected Rows', pattern: 'Pattern' };
const LISTS = { stripe: ['Stripe', 2, 8], loader: ['Loading Bar', 2, 8], glow: ['Tool Glow', 1, 4] };

// The dialog. Resolves { name, look, picture } or null.
function maker(title, name, start, startPicture) {
  return new Promise((done) => {
    // Values left on Auto aren't in look; shown() says what they come out as.
    const look = structuredClone(start);
    let picture = startPicture, saved = false;
    const dlg = el('dialog', 'theme-maker'), form = el('form');
    form.method = 'dialog';
    const redraw = [];
    const change = () => { for (const fn of redraw) fn(); library.preview({ look: cleanLook(look), picture }); };
    const row = (box, label, ...parts) => { const r = el('div', 'tm-row'); r.append(el('span', 'tm-label', label), ...parts); box.append(r); };
    const well = (value, on, label) => {
      const w = el('input');
      w.type = 'color';
      w.value = value;
      w.setAttribute('aria-label', label);
      w.addEventListener('input', () => on(w.value));
      return w;
    };
    const tick = (label, on) => {
      const l = el('label', 'tm-tick'), i = el('input');
      i.type = 'checkbox';
      i.addEventListener('change', () => { on(i.checked); change(); });
      l.append(i, label);
      return [l, i];
    };
    const slider = (box, key, label, max) => {
      const i = Object.assign(el('input'), { type: 'range', min: 0, max, step: 0.05, value: look[key] ?? 1 });
      i.setAttribute('aria-label', label);
      i.addEventListener('input', () => { look[key] = Number(i.value); change(); });
      row(box, label, i);
    };

    const nameBox = Object.assign(el('input', 'tm-name'), { type: 'text', value: name, maxLength: 40 });
    nameBox.setAttribute('aria-label', 'Name');
    const colours = el('div', 'tm-side'), extras = el('div', 'tm-side'), sides = el('div', 'tm-sides');
    colours.append(el('h3', '', 'Colours'));
    extras.append(el('h3', '', 'Flourishes'));
    for (const key of [...Object.keys(START), ...MORE]) {
      const w = well('#000000', (v) => { look.colors[key] = v; change(); }, NAMES[key]);
      if (key in START) { row(colours, NAMES[key], w); redraw.push(() => { w.value = look.colors[key]; }); continue; }
      const [label, box] = tick('Auto', (on) => { if (on) delete look.colors[key]; else look.colors[key] = w.value; });
      box.setAttribute('aria-label', `${NAMES[key]}: Auto`);
      row(colours, NAMES[key], w, label);
      redraw.push(() => { w.value = fullColours(look)[key]; box.checked = !look.colors[key]; });
    }

    for (const [key, [title, least, most]] of Object.entries(LISTS)) {
      const list = () => (look[key] || (key === 'glow' ? GLOW : key === 'loader' && look.stripe ? look.stripe : stripeOf(look))).slice();
      const wells = el('span', 'tm-wells');
      const step = (text, fn, label) => { const b = el('button', 'tm-step', text); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', () => { look[key] = fn(list()); change(); }); return b; };
      const more = step('+', (l) => [...l, l.at(-1)], `${title}: one more colour`), fewer = step('−', (l) => l.slice(0, -1), `${title}: one colour less`);
      const [auto, box] = tick('Auto', (on) => { if (on) delete look[key]; else look[key] = list(); });
      const parts = [wells, fewer, more, auto];
      let off = null;
      if (key === 'glow') { const [l, i] = tick('Off', (on) => { if (on) look.glow = false; else delete look.glow; }); off = i; parts.push(l); }
      row(extras, title, ...parts);
      redraw.push(() => {
        const now = list();
        // The well being used must stay the same element while it is open.
        while (wells.children.length > now.length) wells.lastChild.remove();
        while (wells.children.length < now.length) {
          const i = wells.children.length;
          wells.append(well('#000000', (v) => { const l = list(); l[i] = v; look[key] = l; change(); }, `${title} ${i + 1}`));
        }
        now.forEach((c, i) => { wells.children[i].value = c; });
        box.checked = look[key] === undefined;
        if (off) off.checked = look.glow === false;
        wells.classList.toggle('off', look[key] === false);
        fewer.disabled = now.length <= least || look[key] === false;
        more.disabled = now.length >= most || look[key] === false;
      });
    }
    const track = el('div', 'loading-track'), fill = el('div', 'loading-fill');
    fill.style.transform = 'none';
    track.append(fill);
    row(extras, '', track);

    const behind = el('select');
    behind.setAttribute('aria-label', 'Behind the Artwork');
    const options = () => {
      behind.replaceChildren(new Option('None', ''), ...Object.entries(PATTERNS).map(([id, p]) => new Option(p.name, id)));
      if (picture) behind.add(new Option('Picture', ':own'));
      behind.add(new Option('Choose Picture…', ':choose'));
      behind.value = picture ? ':own' : look.pattern || '';
    };
    const [repeat, repeatBox] = tick('Repeat', (on) => { if (picture) picture = { ...picture, tile: on }; });
    behind.addEventListener('change', async () => {
      if (behind.value === ':choose') picture = await choosePicture() || picture;
      else if (behind.value !== ':own') { picture = null; if (behind.value) look.pattern = behind.value; else delete look.pattern; }
      options();
      change();
    });
    options();
    const [move, moveBox] = tick('Motion', (on) => { if (on) look.motion = true; else delete look.motion; });
    row(extras, 'Behind', behind, repeat, move);
    redraw.push(() => { move.hidden = !!picture || !PATTERNS[look.pattern]?.moving; moveBox.checked = !!look.motion; repeat.hidden = !picture; repeatBox.checked = !!picture?.tile; });
    slider(extras, 'corners', 'Corners', 3);
    slider(extras, 'shadows', 'Shadows', 2);

    const buttons = el('div', 'buttons'), cancel = el('button', '', 'Cancel'), ok = el('button', 'default', 'Save');
    cancel.type = 'button';
    cancel.addEventListener('click', () => dlg.close());
    form.addEventListener('submit', () => { saved = true; });
    buttons.append(cancel, ok);
    sides.append(colours, extras);
    form.append(el('h2', '', title), nameBox, sides, buttons);
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { dlg.remove(); done(saved ? { name: nameBox.value, look: cleanLook(look), picture } : null); });
    dlg.showModal();
    nameBox.select();
    change();
  });
}

// Makes a theme from what `from` looks like, or changes it (edit).
async function make(from, edit) {
  const was = library.current();
  const v = await maker(edit ? 'Edit Theme' : 'New Theme', edit ? from.name : from?.look ? `${from.name} Copy` : 'My Theme', from?.look || cleanLook({}), from?.picture || null);
  library.preview(null);
  if (!v) { library.use(was); return; }
  if (v.picture && !v.picture.url.startsWith('data:')) {
    // A shipped theme's own file: the copy keeps it itself.
    v.picture = await fetch(v.picture.url).then((r) => r.blob()).then((b) => asPicture(b, v.picture.tile)).catch(() => null);
  }
  const t = clean({ ...v, id: edit ? from.id : `own-${Date.now().toString(36)}` });
  if (!save(edit ? mine.map((x) => (x.id === t.id ? t : x)) : [...mine, t])) { library.use(was); return; }
  library.put(t);
  library.use(t.id);
}

export const newTheme = () => make(library.get(library.current()), false);
export const copyTheme = (id) => make(library.get(id), false);
export const editTheme = (id) => make(library.get(id), true);
export async function deleteTheme(id) {
  const t = library.get(id);
  if (!t || !(await confirm(`Delete ${t.name}?`, { ok: 'Delete' }))) return;
  if (save(mine.filter((x) => x.id !== id))) library.drop(id);
}
