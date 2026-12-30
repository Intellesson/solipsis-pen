// The font menu under a font field, as in Illustrator: each installed family
// by name, with a sample set in that font beside it. Typing narrows the list;
// arrows, Enter and Escape work as in any list. Picking writes the name into
// the field and fires its 'change', so the field's own handler does the rest.
// Only the rows in view exist, since a machine may have thousands of fonts.

import { fontFamilies } from './fonts.js';

const SAMPLE = 'Sample';
const EXTRA = 6;   // rows drawn past each edge of the view

// A family as a CSS value. Quoted and set with setProperty: a name is never
// pasted into CSS or HTML.
const familyValue = (name) => `"${String(name).replace(/[\\"]/g, '\\$&')}", var(--ui-font)`;

let menu = null;   // the open one: { input, el, spacer, families, shown, active, rowH }

// It is placed against the field, so it goes when anything else scrolls or the window changes size.
const away = (e) => { if (menu && !menu.el.contains(e.target)) close(); };
addEventListener('scroll', away, true);
addEventListener('resize', () => close());

export function fontMenu(input) {
  input.removeAttribute('list');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.autocomplete = 'off';
  // After the field's own focus handler, which may clear it for typing.
  input.addEventListener('focus', () => setTimeout(() => { if (document.activeElement === input) open(input); }));
  input.addEventListener('input', () => (menu?.input === input ? filter() : open(input)));
  input.addEventListener('blur', () => { if (menu?.input === input) close(); });
  input.addEventListener('keydown', (e) => keyDown(e, input));
  input.addEventListener('mousedown', () => { if (document.activeElement === input && !menu) open(input); });
}

async function open(input) {
  if (menu?.input === input) return;
  close();
  const families = await fontFamilies().catch(() => []);
  if (document.activeElement !== input || !families.length) return;
  const el = document.createElement('div');
  el.className = 'font-menu';
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', 'Fonts');
  const spacer = document.createElement('div');
  spacer.className = 'fm-spacer';
  el.append(spacer);
  // Clicking a row mustn't take the focus from the field, which would close the menu.
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    const row = e.target.closest('.fm-row');
    if (row) pick(menu.shown[Number(row.dataset.i)]);
  });
  el.addEventListener('scroll', () => draw());
  // Inside a modal dialog, so it shows above it (the top layer covers the body).
  (input.closest('dialog') || document.body).append(el);
  menu = { input, el, spacer, families, shown: families, active: -1, rowH: 0 };
  input.setAttribute('aria-expanded', 'true');
  place();
  filter(true);
}

function close() {
  if (!menu) return;
  menu.input.setAttribute('aria-expanded', 'false');
  menu.el.remove();
  menu = null;
}

// Below the field, or above it when there's more room there; never off the window.
function place() {
  const r = menu.input.getBoundingClientRect(), el = menu.el;
  const below = innerHeight - r.bottom - 8, above = r.top - 8;
  const up = below < 300 && above > below;
  const width = Math.max(r.width, 260);
  el.style.left = `${Math.max(4, Math.min(r.left, innerWidth - width - 4))}px`;
  el.style.width = `${width}px`;
  el.style.maxHeight = `${Math.min(400, up ? above : below)}px`;
  el.style.top = up ? '' : `${r.bottom + 2}px`;
  el.style.bottom = up ? `${innerHeight - r.top + 2}px` : '';
}

// The field's text narrows the list, names starting with it first. With
// nothing typed, the whole list, at the font in use.
function filter(first = false) {
  const typed = menu.input.value.trim().toLowerCase();
  const current = (menu.input.value || menu.input.placeholder).trim().toLowerCase();
  if (!typed || first) {
    menu.shown = menu.families;
    menu.active = menu.shown.findIndex((f) => f.toLowerCase() === current);
  } else {
    const words = typed.split(/\s+/);
    const hits = menu.families.filter((f) => words.every((w) => f.toLowerCase().includes(w)));
    menu.shown = [...hits.filter((f) => f.toLowerCase().startsWith(typed)), ...hits.filter((f) => !f.toLowerCase().startsWith(typed))];
    menu.active = menu.shown.length ? 0 : -1;
  }
  draw(true);
}

function draw(reveal = false) {
  const { el, spacer, shown } = menu;
  if (!menu.rowH) {
    const probe = row('Ag', -1);
    el.append(probe);
    menu.rowH = probe.offsetHeight || 24;
    probe.remove();
  }
  const h = menu.rowH;
  spacer.style.height = `${shown.length * h}px`;
  if (reveal && menu.active >= 0) {
    const top = menu.active * h;
    if (top < el.scrollTop || top + h > el.scrollTop + el.clientHeight) el.scrollTop = top - (el.clientHeight - h) / 2;
  }
  const from = Math.max(0, Math.floor(el.scrollTop / h) - EXTRA);
  const to = Math.min(shown.length, Math.ceil((el.scrollTop + el.clientHeight) / h) + EXTRA);
  el.querySelectorAll('.fm-row, .fm-empty').forEach((r) => r.remove());
  if (!shown.length) {
    const none = document.createElement('div');
    none.className = 'fm-empty';
    none.textContent = 'No matching fonts';
    el.append(none);
    return;
  }
  for (let i = from; i < to; i++) {
    const r = row(shown[i], i);
    r.style.top = `${i * h}px`;
    el.append(r);
  }
}

function row(name, i) {
  const r = document.createElement('div');
  r.className = `fm-row${i === menu.active ? ' active' : ''}`;
  r.setAttribute('role', 'option');
  r.dataset.i = i;
  const label = document.createElement('span');
  label.className = 'fm-name';
  label.textContent = name;
  const sample = document.createElement('span');
  sample.className = 'fm-sample';
  sample.textContent = SAMPLE;
  sample.style.setProperty('font-family', familyValue(name));
  r.append(label, sample);
  return r;
}

function pick(name) {
  if (!menu || !name) return;
  const input = menu.input;
  close();
  input.value = name;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.blur();
}

function keyDown(e, input) {
  if (menu?.input !== input) {
    if (e.key === 'ArrowDown' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); open(input); }
    return;
  }
  const n = menu.shown.length, page = Math.max(1, Math.floor(menu.el.clientHeight / (menu.rowH || 24)) - 1);
  const go = (i) => { e.preventDefault(); menu.active = Math.max(0, Math.min(n - 1, i)); draw(true); };
  if (e.key === 'ArrowDown') go(menu.active + 1);
  else if (e.key === 'ArrowUp') go(menu.active - 1);
  else if (e.key === 'PageDown') go(menu.active + page);
  else if (e.key === 'PageUp') go(menu.active - page);
  else if (e.key === 'Enter' && menu.active >= 0) { e.preventDefault(); pick(menu.shown[menu.active]); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); input.blur(); }
}
