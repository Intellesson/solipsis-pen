// Makes what an extension of the user's own shows look like the app, whatever
// its stylesheet says, so whoever wrote it needn't think about it: greys become
// the app's colours (which themes change), fixed fonts the interface's, and
// sizes in px grow with the user's text size. api.css() runs it on each
// stylesheet as it loads. Left alone: other colours, see-through ones, pure
// black and white, monospace type, swatches and the like, and themes, whose
// job is to look different. styles.css's .ext-ui gives plain buttons, sliders
// and text boxes in its panels the app's look. The same file in all the apps.

const ART = /swatch|paper|\bsw\b|chip|colou?r|artboard|thumb/i;
const MONO = /mono|consolas|courier|menlo/i;
const COLOURED = /^(color|background(-color|-image)?|border(-(top|right|bottom|left))?(-color)?|outline(-color)?|accent-color|scrollbar-color|column-rule(-color)?|box-shadow)$/;

// 'a: b; c: d' as [[a, b], [c, d]], split at the ';' that end them.
function declarations(text) {
  const out = [];
  let from = 0, deep = 0, quote = '';
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quote && i < text.length) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') deep++;
    else if (c === ')') deep--;
    else if (i === text.length || (c === ';' && !deep)) {
      const d = text.slice(from, i), at = d.indexOf(':');
      if (at > 0) out.push([d.slice(0, at).trim(), d.slice(at + 1).trim()]);
      from = i + 1;
    }
  }
  return out;
}

// How light a grey is, 0-255, or null for anything else.
function grey(c) {
  let n;
  if (c[0] === '#') {
    let h = c.slice(1);
    if (h.length === 3) h = [...h].map((x) => x + x).join('');
    if (h.length !== 6) return null;
    n = h.match(/../g).map((x) => parseInt(x, 16));
  } else {
    n = c.match(/[\d.]+/g)?.map(Number) || [];
    if (n.length !== 3 || c.includes('%')) return null;
  }
  const hi = Math.max(...n), lo = Math.min(...n);
  return hi - lo > 10 || hi === 0 || lo === 255 ? null : (hi + lo) / 2;
}
// The app's colour for a grey used as kind: 'surface', 'line' or 'text'.
function house(v, kind) {
  if (kind === 'line') return v < 130 ? '--line' : v < 215 ? '--muted' : '--text';
  if (kind === 'text') return v < 100 ? null : v < 190 ? '--muted' : '--text';
  return v < 36 ? '--field' : v < 46 ? '--bg-deep' : v < 58 ? '--bg' : v < 125 ? '--hover' : null;
}
const kindOf = (name) => (/^--/.test(name)
  ? (/border|line|stroke|divider/.test(name) ? 'line' : /text|fore|\bfg|ink|muted|label/.test(name) ? 'text' : /bg|back|panel|surface|field|card|hover/.test(name) ? 'surface' : '')
  : /^(border|outline|column-rule|box-shadow)/.test(name) ? 'line' : /^background/.test(name) ? 'surface' : 'text');
const rem = (px) => `calc(${Number(px)}rem / 12)`;

// One declaration as the app would say it, or null when it is fine as it is.
export function housed(name, value) {
  let v = value;
  if (name === 'font-family') { if (!MONO.test(v) && !/^(inherit|unset|var\()/.test(v)) v = 'var(--ui-font)'; }
  else if (name === 'font-size') v = v.replace(/^([\d.]+)px$/, (_, n) => rem(n));
  else if (name === 'font') {
    const m = v.match(/^(.*?)([\d.]+)px(\s*\/\s*[\w.]+)?\s+(.+)$/);
    if (m && !MONO.test(m[4])) v = `${m[1]}${rem(m[2])}${m[3] || ''} ${/^(inherit|var\()/.test(m[4]) ? m[4] : 'var(--ui-font)'}`;
  } else if (name.startsWith('--') ? kindOf(name) : COLOURED.test(name)) {
    const kind = kindOf(name);
    v = v.replace(/url\([^)]*\)|#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi, (c) => {
      const g = /^url/i.test(c) ? null : grey(c.toLowerCase()), to = g === null ? null : house(g, kind);
      return to && to !== name ? `var(${to})` : c;
    });
  }
  return v === value ? null : v;
}

// A rule's changes: [[name, value]], none for one about colours to show.
export function changesTo(selector, body) {
  const out = [];
  for (const [name, raw] of declarations(body)) {
    const important = /\s*!important$/.test(raw), v = housed(name, raw.replace(/\s*!important$/, ''));
    if (v !== null && !(ART.test(selector) && !name.startsWith('font'))) out.push([name, v, important]);
  }
  return out;
}

// Changes a loaded stylesheet in place.
export function houseSheet(sheet) {
  const walk = (rules) => {
    for (const r of rules) {
      if (r.selectorText) for (const [name, v, important] of changesTo(r.selectorText, r.style.cssText)) r.style.setProperty(name, v, important ? 'important' : '');
      if (r.cssRules?.length) walk(r.cssRules);
    }
  };
  try { walk(sheet.cssRules); } catch { /* not ours to read */ }
}

// Whether an extension is put right: the user's own, but for themes and copies
// of ours. m is its manifest; own comes from electron/extensions.js.
export const housedOne = (m) => !!m.own && m.category !== 'Themes' && !(m.requires || []).includes('themes');
