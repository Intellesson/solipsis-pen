// The Character (Ctrl+T) and Paragraph (Alt+Ctrl+T) controls: the
// dock's panels and the Properties panel's sections for type. They show the
// selected type (or the letters the Type tool has selected), else the
// settings for new type.

import { changed, selectedObjects } from './editor.js';
import { refreshCaret } from './tools/type.js';
import { fontFamilies, fontStyles } from './fonts.js';
import { fontMenu } from './font-menu.js';
import { setTypeStyle, typeStyle } from './type.js';
import { pickedLook } from './appearance.js';
import { part, idOf, setField, bindNumber, round, icon16 } from './fields.js';

const PLAIN = /^(Regular|Normal|Roman|Book)$/;

const set = async (patch) => {
  await setTypeStyle(patch);
  refreshCaret();
};

async function fillStyles(el, family, style) {
  const key = `${family}|${style}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const styles = await fontStyles(family);
  if (el.dataset.key !== key) return;
  if (!styles.includes(style)) styles.unshift(style);
  el.replaceChildren(...styles.map((s) => new Option(s, s, false, s === style)));
}

// What the controls show: the selected type's settings, or those for new type.
const shown = () => {
  const obj = selectedObjects().find((o) => o.text);
  return obj ? { ...obj.text, ...pickedLook(obj).font } : typeStyle;
};

const SIZE = '<path d="M1.5 12.5L5 3.5l3.5 9M2.8 9.5h4.4"/><path d="M9.5 12.5l2.25-6 2.25 6M10.3 10.5h2.9"/>';
const LEADING = '<path d="M2 5.5h7M2 11.5h7"/><path d="M12.5 3v10M10.8 4.8l1.7-1.8 1.7 1.8M10.8 11.2l1.7 1.8 1.7-1.8"/>';
const TRACKING = '<path d="M3 9.5L5.5 3 8 9.5M3.8 7.5h3.4M10 3l2.5 6.5L15 3"/><path d="M2 13h12M3.5 11.5L2 13l1.5 1.5M12.5 11.5L14 13l-1.5 1.5"/>';

// primary: the Properties panel's section (carries the ids).
export function mountCharacter(root, { primary = false } = {}) {
  const id = idOf(primary);
  root.classList.add('character-panel');
  root.innerHTML = `<input type="text" class="full" data-k="family"${id('t-family')} spellcheck="false" aria-label="Font family" title="Font family">
    <select class="full" data-k="style"${id('t-style')} aria-label="Font style" title="Font style"></select>
    <div class="char-grid">
      <label title="Font size"><span class="gl">${icon16(SIZE)}</span><input type="number" data-k="size"${id('t-size')} min="0.1" step="1" aria-label="Font size"></label>
      <label title="Leading (0 is Auto, 120%)"><span class="gl">${icon16(LEADING)}</span><input type="number" data-k="leading"${id('t-leading')} min="0" step="1" aria-label="Leading"></label>
      <label title="Tracking, in thousandths of an em"><span class="gl">${icon16(TRACKING)}</span><input type="number" data-k="tracking"${id('t-tracking')} step="10" aria-label="Tracking"></label>
    </div>`;
  const q = (k) => part(root, k);
  const family = q('family');
  family.addEventListener('change', async () => {
    const name = (await fontFamilies()).find((f) => f.toLowerCase() === family.value.trim().toLowerCase());
    if (!name) {
      family.blur();
      changed('selection');
      return;
    }
    const styles = await fontStyles(name);
    const old = q('style').value;
    set({ family: name, style: styles.includes(old) ? old : styles.find((s) => PLAIN.test(s)) || styles[0] });
  });
  // Clears the old name, since the list only offers fonts that match what is typed.
  family.addEventListener('focus', () => {
    family.placeholder = family.value;
    family.value = '';
  });
  family.addEventListener('blur', () => {
    if (!family.value) family.value = family.placeholder;
  });
  fontMenu(family);
  q('style').addEventListener('change', (e) => set({ style: e.target.value }));
  bindNumber(q('size'), (v) => { if (v > 0) set({ size: v }); });
  bindNumber(q('leading'), (v) => set({ leading: Math.max(0, v) }));
  bindNumber(q('tracking'), (v) => set({ tracking: v }));
  return () => {
    const t = shown();
    setField(family, t.family);
    fillStyles(q('style'), t.family, t.style);
    setField(q('size'), round(t.size));
    setField(q('leading'), round(t.leading));
    setField(q('tracking'), round(t.tracking));
  };
}

const ALIGNS = [
  ['left', 'Align left', '<path d="M2 4h12M2 8h7M2 12h10"/>'],
  ['center', 'Align center', '<path d="M2 4h12M4.5 8h7M3 12h10"/>'],
  ['right', 'Align right', '<path d="M2 4h12M7 8h7M4 12h10"/>'],
  ['justify', 'Justify with last line aligned left', '<path d="M2 4h12M2 8h12M2 12h7"/>'],
  ['justify-all', 'Justify all lines', '<path d="M2 4h12M2 8h12M2 12h12"/>'],
];

export function mountParagraph(root) {
  root.classList.add('paragraph-panel');
  root.innerHTML = `<div class="icons">${ALIGNS.map(([k, t, s]) => `<button class="ic" data-align-text="${k}" title="${t}">${icon16(s)}</button>`).join('')}</div>`;
  for (const b of root.querySelectorAll('[data-align-text]')) b.addEventListener('click', () => set({ align: b.dataset.alignText }));
  return () => {
    const t = shown();
    for (const b of root.querySelectorAll('[data-align-text]')) b.classList.toggle('active', b.dataset.alignText === t.align);
  };
}
