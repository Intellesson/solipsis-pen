// Edit > Preferences (Ctrl+K). Two sections. Advanced: whether agents get
// the Agent Guidebook (app/guidebook.md; prefs.json changes.guidebook), not
// shown while Agent Backdoor is off. Interface & Accessibility: the interface font (any installed family, so fonts made for
// dyslexia or low vision can be used), text size, letter spacing and weight.
// These belong to the user, not the document: they never touch the document
// or undo. The main process stores them (electron/prefs.js, prefs.json in
// the user data folder) and the preload applies them as custom properties on
// the root before the first paint; styles.css reads --ui-font, --ui-size,
// --ui-spacing and --ui-weight. The dialog previews live; OK stores, Cancel
// or Esc puts back what was there. Another window picks a change up when it
// next gains focus.

import { fontFamilies, fontStyles } from './fonts.js';
import { agentOff } from './library-state.js';

export const DEFAULTS = Object.freeze({ font: '', size: 12, spacing: 0, weight: 400 });
export const SIZE = [10, 20];
export const SPACING = [0, 15];
const DEFAULT_NAME = 'Segoe UI';
const WEIGHT_NAMES = { 400: 'Regular', 500: 'Medium', 600: 'Semibold' };

const bridge = () => window.bridge?.prefs;
const apply = (ui) => bridge()?.applyUi(ui);

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

// A family as a CSS value, for showing a name in its own font. Quoted, with
// the interface font after it, and set with setProperty: a name is never
// pasted into CSS or HTML.
const familyValue = (name) => `"${String(name).replace(/[\\"]/g, '\\$&')}", var(--ui-font)`;

// The weights a family has among Regular, Medium and Semibold.
export async function weightsOf(family) {
  const styles = (await fontStyles(family || DEFAULT_NAME)).map((s) => s.toLowerCase().replace(/[\s-]/g, ''));
  const out = [400];
  if (styles.includes('medium')) out.push(500);
  if (styles.some((s) => s === 'semibold' || s === 'demibold')) out.push(600);
  return out;
}

let current = null;   // the open dialog's promise

export function preferencesDialog() {
  if (current) return current;
  current = show().finally(() => { current = null; });
  return current;
}

async function show() {
  const before = { ...DEFAULTS, ...(await bridge()?.ui()) };
  // Advanced: whether agents get the Agent Guidebook (app/guidebook.md).
  const changes = await window.bridge?.workspace?.changesPrefs?.().catch(() => null);
  let families = [], unreadable = false;
  try {
    families = await fontFamilies();
  } catch (err) {
    console.warn('Could not list the installed fonts:', err);
    unreadable = true;
  }
  const installed = new Set(families);
  const ui = { ...before };

  return new Promise((resolve) => {
    const dlg = el('dialog', 'prefs');
    const form = el('form');
    form.method = 'dialog';
    const section = el('section');
    section.append(
      el('h3', '', 'Interface & Accessibility'),
      el('p', 'note', 'The lettering of the panels, dialogs and fields (the menu bar follows Windows). Fonts made for dyslexia or low vision work too: install one in Windows and it appears in the list.'),
    );

    // ---------- font: a search box over a list that only draws what shows ----------
    const fontBox = el('div', 'prefs-font');
    const fontLabel = el('label', 'prefs-font-label');
    const search = el('input');
    search.type = 'text';
    search.spellcheck = false;
    search.placeholder = 'Search installed fonts';
    search.setAttribute('aria-label', 'Search installed fonts');
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-controls', 'prefs-font-list');
    search.setAttribute('aria-expanded', 'true');
    fontLabel.append(el('span', '', 'Font'), search);
    const list = el('div', 'prefs-list');
    list.id = 'prefs-font-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Fonts');
    list.tabIndex = -1;
    const spacer = el('div', 'prefs-spacer');
    list.append(spacer);
    const status = el('p', 'prefs-status');
    status.setAttribute('aria-live', 'polite');
    fontBox.append(fontLabel, list, status);

    // ---------- size, spacing, weight ----------
    const numberField = (label, value, [min, max], unit) => {
      const row = el('label');
      const input = el('input');
      input.type = 'number';
      input.min = min;
      input.max = max;
      input.step = 1;
      input.value = value;
      const wrap = el('span', 'prefs-field');
      wrap.append(input, el('span', 'unit', unit));
      row.append(el('span', '', label), wrap);
      return { row, input };
    };
    const size = numberField('Size', ui.size, SIZE, 'px');
    const spacing = numberField('Letter spacing', ui.spacing, SPACING, '% of the size');
    const weightRow = el('label');
    const weight = el('select');
    weightRow.append(el('span', '', 'Weight'), weight);
    const sample = el('p', 'prefs-sample', 'Sphinx of black quartz, judge my vow. 0123456789 Il1 O0 rn m');
    section.append(fontBox, size.row, spacing.row, weightRow, sample);

    // ---------- buttons ----------
    const row = el('div', 'buttons');
    const reset = el('button', 'prefs-reset', 'Reset to Default');
    reset.type = 'button';
    const cancel = el('button', '', 'Cancel');
    cancel.type = 'button';
    const ok = el('button', 'default', 'OK');
    ok.value = 'ok';
    row.append(reset, cancel, ok);
    const advanced = el('section', 'prefs-advanced');
    const book = el('input');
    book.type = 'checkbox';
    book.checked = changes?.guidebook !== false;
    const bookLabel = el('label', 'prefs-check');
    bookLabel.append(book, el('span', '', 'Agent Guidebook'));
    advanced.append(el('h3', '', 'Advanced'), bookLabel);
    form.append(el('h2', '', 'Preferences'), section, ...(changes && !agentOff() ? [advanced] : []), row);
    dlg.append(form);

    // ---------- the list ----------
    // Entries: { name, label, missing }. '' is the default font.
    let shown = [];
    let active = -1;
    const rowHeight = () => list.querySelector('.prefs-row')?.offsetHeight || Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 2);

    const entries = () => {
      const out = [{ name: '', label: `${DEFAULT_NAME} (default)` }];
      if (ui.font && !installed.has(ui.font)) out.push({ name: ui.font, label: ui.font, missing: true });
      if (before.font && before.font !== ui.font && !installed.has(before.font)) out.push({ name: before.font, label: before.font, missing: true });
      return out.concat(families.map((f) => ({ name: f, label: f })));
    };

    const filter = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const all = entries();
      shown = words.length ? all.filter((e) => words.every((w) => e.label.toLowerCase().includes(w))) : all;
      active = shown.findIndex((e) => e.name === ui.font);
      draw(true);
    };

    // Only the rows in view (and a few more) exist, so hundreds of fonts
    // cost no more than ten.
    const draw = (scroll) => {
      for (const r of [...list.querySelectorAll('.prefs-row, .prefs-empty')]) r.remove();
      if (!shown.length) {
        spacer.style.height = '0';
        list.append(el('div', 'prefs-empty', families.length || !unreadable ? 'No matching fonts' : 'The installed fonts could not be read'));
        return;
      }
      const probe = makeRow(shown[0], 0);
      list.append(probe);
      const h = probe.offsetHeight || 24;
      probe.remove();
      spacer.style.height = `${shown.length * h}px`;
      if (scroll && active >= 0) {
        const top = active * h;
        if (top < list.scrollTop || top + h > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - (list.clientHeight - h) / 2);
      }
      const first = Math.max(0, Math.floor(list.scrollTop / h) - 3);
      const last = Math.min(shown.length, Math.ceil((list.scrollTop + list.clientHeight) / h) + 3);
      for (let i = first; i < last; i++) {
        const r = makeRow(shown[i], i);
        r.style.top = `${i * h}px`;
        list.append(r);
      }
    };

    const makeRow = (entry, i) => {
      const r = el('div', `prefs-row${i === active ? ' active' : ''}${entry.missing ? ' missing' : ''}`);
      r.setAttribute('role', 'option');
      r.setAttribute('aria-selected', String(i === active));
      r.id = `prefs-font-${i}`;
      r.title = entry.missing ? `${entry.label} (not installed)` : entry.label;
      const name = el('span', 'prefs-name', entry.label);
      const look = el('span', 'prefs-look', entry.missing ? 'not installed' : 'Aa Bb 123');
      if (!entry.missing) look.style.setProperty('font-family', entry.name ? familyValue(entry.name) : '"Segoe UI", system-ui, sans-serif');
      r.append(name, look);
      r.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
      return r;
    };

    const choose = async (i) => {
      if (!shown[i]) return;
      active = i;
      search.setAttribute('aria-activedescendant', `prefs-font-${i}`);
      ui.font = shown[i].name;
      await updateWeights();
      preview();
      draw(true);
    };

    const updateWeights = async () => {
      const have = ui.font && !installed.has(ui.font) ? [400] : await weightsOf(ui.font);
      if (!have.includes(ui.weight)) ui.weight = 400;
      weight.replaceChildren(...have.map((w) => new Option(WEIGHT_NAMES[w], String(w), false, w === ui.weight)));
      weight.disabled = have.length < 2;
      weight.title = have.length < 2 ? 'This font has no Medium or Semibold' : '';
    };

    const showStatus = () => {
      const missing = ui.font && !installed.has(ui.font);
      status.classList.toggle('warn', !!missing || unreadable);
      status.textContent = missing
        ? `“${ui.font}” isn't installed on this computer, so ${DEFAULT_NAME} is showing instead.`
        : unreadable ? 'The installed fonts could not be read.' : `${families.length} fonts installed.`;
      dlg.classList.toggle('missing-font', !!missing);
    };

    const preview = () => {
      apply(ui);
      showStatus();
      // The list's rows grow with the size, so it is drawn again.
      requestAnimationFrame(() => draw(false));
    };

    const numberInput = (input, key, [min, max]) => input.addEventListener('input', () => {
      const v = Number(input.value);
      if (input.value === '' || !Number.isFinite(v)) return;
      ui[key] = Math.min(max, Math.max(min, Math.round(v)));
      preview();
    });
    numberInput(size.input, 'size', SIZE);
    numberInput(spacing.input, 'spacing', SPACING);
    for (const [input, key] of [[size.input, 'size'], [spacing.input, 'spacing']]) input.addEventListener('change', () => { input.value = ui[key]; });
    weight.addEventListener('change', () => { ui.weight = Number(weight.value); preview(); });

    reset.addEventListener('click', async () => {
      Object.assign(ui, DEFAULTS);
      book.checked = true;
      size.input.value = ui.size;
      spacing.input.value = ui.spacing;
      search.value = '';
      filter();
      await updateWeights();
      preview();
    });

    let raf = 0;
    list.addEventListener('scroll', () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => draw(false));
    });
    search.addEventListener('input', filter);
    search.addEventListener('keydown', (e) => {
      const page = Math.max(1, Math.floor(list.clientHeight / rowHeight()) - 1);
      const moves = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + page, PageUp: active - page };
      if (e.key in moves && shown.length) {
        e.preventDefault();
        choose(Math.min(shown.length - 1, Math.max(0, moves[e.key])));
      }
    });
    // Enter is OK, wherever it is pressed (except on a button).
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
        e.preventDefault();
        form.requestSubmit(ok);
      }
    });
    cancel.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', async () => {
      dlg.remove();
      if (dlg.returnValue !== 'ok') {
        apply(before);
        resolve(null);
        return;
      }
      if (changes && book.checked !== (changes.guidebook !== false)) await window.bridge.workspace.setChangesPrefs({ guidebook: book.checked }).catch((err) => console.error(err));
      const stored = await bridge()?.setUi({ ...ui });
      apply(stored || ui);
      resolve(stored || { ...ui });
    });

    document.body.append(dlg);
    dlg.showModal();
    updateWeights().then(() => { showStatus(); filter(); });
    search.focus();
  });
}

// Settings changed in another window show here when this one next gains
// focus (not while this window's own dialog is open).
window.addEventListener('focus', async () => {
  if (current || !bridge()) return;
  try {
    apply(await bridge().ui());
  } catch { /* keep what shows */ }
});
