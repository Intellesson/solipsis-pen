// Separations Preview's maths, no DOM (test/separations.mjs runs it in Node).
//
// The canvas is recoloured in two ways while an ink is hidden:
// - colours with ink numbers of their own (doc.inks) are swapped by CSS for a
//   stand-in whose plain RGB reading (proxyHex) is exactly those inks, so the
//   filter below takes them apart into the right plates;
// - the filter (filterMarkup) reads every pixel as hexToInk() does
//   (K = 1 - max(R, G, B), C = (max - R) / max ...), drops the hidden inks and
//   puts the rest back as (1 - C)(1 - K). max is two lighten blends, the
//   division a color-dodge blend; for an RGB colour that is exact up to 8-bit
//   rounding. The plates come back as plain process colours (cyan is #00ffff),
//   not through the coated-paper profile the app shows CMYK colours with
//   (inkToHex), so a plate looks brighter than the colour does in full.

export const INKS = [['c', 'Cyan', '#00aeef'], ['m', 'Magenta', '#ec008c'], ['y', 'Yellow', '#fff200'], ['k', 'Black', '#231f20']];

const hexOf = (v) => `#${v.map((n) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, '0')).join('')}`;

// The RGB colour that hexToInk() reads as these inks (to 8 bits).
export const proxyHex = ([c, m, y, k]) => hexOf([(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]);

// What a colour shows as with only the shown inks ({ c, m, y, k } true when shown).
export function plateHex(ink, shown) {
  const [c, m, y, k] = ink.map((v, i) => (shown['cmyk'[i]] ? v : 0));
  return proxyHex([c, m, y, k]);
}

export const allShown = (shown) => shown.c && shown.m && shown.y && shown.k;

// CSS swapping each colour with inks of its own for its stand-in, inside the
// canvas's artwork (fills, strokes, gradient stops).
export function proxyRules(inks, scope = '#canvas') {
  let css = '';
  for (const [key, ink] of Object.entries(inks || {})) {
    const to = proxyHex(ink), from = `#${key}`;
    if (to === from) continue;
    css += `${scope} [fill="${from}" i]{fill:${to}}${scope} [stroke="${from}" i]{stroke:${to}}${scope} [stop-color="${from}" i]{stop-color:${to}}\n`;
  }
  return css;
}

// The filter, for the inks shown.
export function filterMarkup(id, shown) {
  const row = (i, on) => (on ? ['1 0 0 0 0', '0 1 0 0 0', '0 0 1 0 0'][i] : '0 0 0 0 1');
  const grey = (i) => { const r = ['1 0 0 0 0', '0 1 0 0 0', '0 0 1 0 0'][i]; return `${r} ${r} ${r} 0 0 0 0 1`; };
  return `<filter id="${id}" color-interpolation-filters="sRGB" x="-5%" y="-5%" width="110%" height="110%">
  <feColorMatrix in="SourceGraphic" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 0 1" result="s"/>
  <feColorMatrix in="s" values="1 0 0 0 .004 0 1 0 0 .004 0 0 1 0 .004 0 0 0 0 1" result="lift"/>
  <feColorMatrix in="s" values="${grey(0)}" result="r"/>
  <feColorMatrix in="s" values="${grey(1)}" result="g"/>
  <feColorMatrix in="s" values="${grey(2)}" result="b"/>
  <feBlend in="r" in2="g" mode="lighten" result="rg"/>
  <feBlend in="rg" in2="b" mode="lighten" result="max"/>
  <feColorMatrix in="max" values="-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 0 1" result="key"/>
  <feBlend in="key" in2="lift" mode="color-dodge" result="cmy"/>
  <feColorMatrix in="cmy" values="${row(0, shown.c)} ${row(1, shown.m)} ${row(2, shown.y)} 0 0 0 0 1" result="cmyShown"/>
  <feColorMatrix in="max" values="${shown.k ? '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0' : '0 0 0 0 1 0 0 0 0 1 0 0 0 0 1'} 0 0 0 0 1" result="kShown"/>
  <feBlend in="cmyShown" in2="kShown" mode="multiply" result="plates"/>
  <feComposite in="plates" in2="SourceGraphic" operator="in"/>
</filter>`;
}
