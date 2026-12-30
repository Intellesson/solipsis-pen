// Recolours the whole interface for a theme. The app's stylesheets, its
// extensions' and the user's own are written in greys with a blue accent; this
// makes a stylesheet with the same rules in the theme's colours, to go after
// them all, so whatever is added later comes out right too. Pure (text in,
// text out; test/themes.mjs); index.js reads the page's stylesheets.
//
// palette: {
//   ramp: [[grey level 0-255, '#rrggbb'], …], what each grey becomes, between
//     the points blended; it may run backwards, which makes a light theme;
//   accent: what the blue becomes; line: what the darkest borders become (up to
//     the grey lineTo);
//   corners: how much rounder corners are, 0 sharp;
//   on: writing on the accent;
//   shade: { color, strength }: see-through black (shadows, backdrops), its
//     colour and how much of it is left. Black as it was without one.
// }

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

// [r, g, b] 0-255 <-> OKLab, where equal steps look equal.
export function toLab(rgb) {
  const [r, g, b] = rgb.map((v) => lin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function toLinear([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
// Too strong a colour for the screen loses strength, not lightness.
export function fromLab([L, a, b]) {
  let k = 1, rgb = toLinear([L, a, b]);
  while (k > 0 && rgb.some((v) => v < -0.0005 || v > 1.0005)) { k -= 0.05; rgb = toLinear([L, a * k, b * k]); }
  return rgb.map((v) => Math.round(255 * gam(Math.min(1, Math.max(0, v)))));
}

// '#rgb', '#rrggbb', either with alpha, 'rgb(…)' or 'rgba(…)' -> [r, g, b, a].
export function parseColour(text) {
  if (text[0] === '#') {
    let h = text.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = h.match(/../g).map((x) => parseInt(x, 16));
    return [n[0], n[1], n[2], n.length > 3 ? n[3] / 255 : 1];
  }
  const n = text.match(/[\d.]+%?/g)?.map((v, i) => (v.endsWith('%') ? parseFloat(v) * (i < 3 ? 2.55 : 0.01) : Number(v)));
  return n && n.length >= 3 && n.every(Number.isFinite) ? [n[0], n[1], n[2], n[3] ?? 1] : null;
}
const write = ([r, g, b], a) => (a >= 1 ? `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}` : `rgba(${[r, g, b].map(Math.round).join(', ')}, ${Math.round(a * 1000) / 1000})`);

const BLUE = [47, 140, 255];   // the app's accent
const hue = (lab) => Math.atan2(lab[2], lab[1]);

// Returns fn([r, g, b, a], kind) -> css colour; kind: 'line' for borders and
// outlines, 'surface' for backgrounds, 'own' for colours that say what
// something is (the libraries' cards), which keep their hue, 'on' for writing
// on the accent, 'button' for a button's own background, else ''.
export function mapper({ ramp, accent, line, lineTo = 48, shade, on, corners = 1 }) {
  const points = ramp.map(([v, hex]) => [v, toLab(parseColour(hex))]).sort((a, b) => a[0] - b[0]);
  const grey = (v) => {
    let i = points.findIndex((p) => p[0] >= v);
    if (i < 0) return points.at(-1)[1];
    if (i === 0) return points[0][1];
    const [v0, a] = points[i - 1], [v1, b] = points[i], t = (v - v0) / (v1 - v0);
    return a.map((x, k) => x + (b[k] - x) * t);
  };
  const acc = accent && toLab(parseColour(accent)), blue = toLab(BLUE), blueC = Math.hypot(blue[1], blue[2]);
  const map = ([r, g, b, a], kind = '') => {
    if (r === 0 && g === 0 && b === 0 && a < 1) return shade ? write(parseColour(shade.color), Math.min(0.95, a * shade.strength)) : write([0, 0, 0], a);
    if (acc && r === BLUE[0] && g === BLUE[1] && b === BLUE[2]) return write(parseColour(accent), a);
    const lab = toLab([r, g, b]), c = Math.hypot(lab[1], lab[2]);
    // The grey of the same lightness, 0-255.
    const v = 255 * gam(lab[0] ** 3);
    if (c < 0.012) {
      if (kind === 'button' && v > 52 && v < 90) return write(fromLab(grey(v < 71 ? 69 : 80)), a);
      if (kind === 'on' && on && v >= 200) return write(parseColour(on), a);
      // White behind something is paper, or a switch's knob, in any theme.
      if ((kind === 'surface' || kind === 'button') && v >= 224) return write([r, g, b], a);
      if (kind === 'line' && line && v < lineTo) return write(parseColour(line), a);
      return write(fromLab(grey(v)), a);
    }
    let h = hue(lab), k = c;
    if (acc && kind !== 'own' && Math.abs(h - hue(blue)) < 0.45) { h = hue(acc); k = c * Math.hypot(acc[1], acc[2]) / blueC; }
    return write(fromLab([grey(v)[0], k * Math.cos(h), k * Math.sin(h)]), a);
  };
  map.corners = corners;
  return map;
}

// Colours that are not the interface's: paint and paper, what is drawn over the
// artwork, and what has its own look in every theme.
const KEEP = /\.pv-paper|\.artboard|\.tool\.active$|\.ov-(?!name|tile)|squiggle|osc-picked|\.sw(?![\w-])|\.swatch|\.chip|\.ap-sw\.none|\.cp-ramp|#g-bar|\.gp-thumb(?!\.empty)|\.sep-sw|\.rg-(guide|origin)|#rg-grid|#text-threads|\.tabs-ruler|\.dock-home|\.dock-box\b(?! h4)|\.lib-svg|\.page-num-mark|\.pn-colour|\.info-paint/;
const COLOUR = /url\([^)]*\)|"[^"]*"|'[^']*'|#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;
const COLOURED = /^(color|fill|stroke|background(-.+)?|border(-.+)?|outline(-.+)?|box-shadow|text-shadow|text-decoration(-.+)?|caret-color|accent-color|scrollbar-color|column-rule(-.+)?|filter|stop-color)$/;
const LINES = /^(border|outline|column-rule|box-shadow)/;

// The declarations in a rule's text, split at the ';' that end them.
export function declarations(text) {
  const out = [];
  let from = 0, deep = 0, quote = '';
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; continue; }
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

// One rule in the theme's colours, or '' when it has none. Everything it says
// about colour is said again, changed or not, so that between two rules for the
// same thing the later one still wins.
export function recolourRule(selector, body, map) {
  // A rule for several things, some of which keep their colours, is said twice.
  const parts = selector.split(/,(?![^(]*\))/).map((s) => s.trim()), kept = parts.filter((s) => KEEP.test(s));
  if (kept.length && kept.length < parts.length) return recolourRule(parts.filter((s) => !kept.includes(s)).join(', '), body, map) + recolourRule(kept.join(', '), body, map);
  const keep = kept.length > 0, button = /button/.test(selector) && !/\.active/.test(selector), onAccent = /background(-color)?:[^;]*var\(--accent/.test(body), out = [];
  for (const [name, value] of declarations(body)) {
    if (name.includes('radius') && !keep && map.corners !== undefined && map.corners !== 1) { out.push(`${name}: ${value.replace(/([\d.]+)px/g, (_, n) => `${Math.round(n * map.corners * 10) / 10}px`)}`); continue; }
    const own = name.startsWith('--');
    if (own ? !COLOUR.test(value) : !COLOURED.test(name)) { COLOUR.lastIndex = 0; continue; }
    COLOUR.lastIndex = 0;
    const kind = name.startsWith('--lib-') ? 'own' : name === '--line' || LINES.test(name) ? 'line' : name.startsWith('background') ? (button ? 'button' : 'surface') : name === 'color' && onAccent ? 'on' : '';
    out.push(`${name}: ${keep ? value : value.replace(COLOUR, (c) => { const v = /^(url|["'])/i.test(c) ? null : parseColour(c); return v ? map(v, kind) : c; })}`);
  }
  return out.length ? `${selector} { ${out.join('; ')} }\n` : '';
}
