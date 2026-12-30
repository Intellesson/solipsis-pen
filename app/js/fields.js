// Small helpers shared by the panels: finding elements, number
// fields that apply on Enter or when left, and writing a field without
// overwriting what the user is typing in it.

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const round = (v) => Math.round(v * 100) / 100;

// A field's value, unless it has focus (typing is never overwritten).
export function setField(el, value) {
  if (el && document.activeElement !== el) el.value = value;
}

// Calls apply(number) when the field changes to a number. el may be an id.
export function bindNumber(el, apply) {
  if (typeof el === 'string') el = $(el);
  el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) apply(v);
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
}

// The element of a panel instance by its data-k name.
export const part = (root, k) => root.querySelector(`[data-k="${k}"]`);

// id="…" for the first instance of a panel only, so ids stay unique.
export const idOf = (primary) => (name) => (primary ? ` id="${name}"` : '');

// An SVG icon on a 16 x 16 grid.
export const icon16 = (inner) => `<svg viewBox="0 0 16 16">${inner}</svg>`;

// True while el is on screen (its panel is open).
export const showing = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
