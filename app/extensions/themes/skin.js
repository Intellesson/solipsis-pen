// A theme as a short list anyone can fill in, and the stylesheet made from it.
//
//   colors: background, text, accent, canvas; and if wanted panels, buttons,
//     fields, borders, quiet (lesser text), selected (rows) and pattern
//   stripe: the thin line of colour along panels and dialogs, 2 to 12 colours
//   loader: the loading bar's colours
//   glow: the glow of the tool in hand, 1 to 4 colours, or false
//   pattern: what is drawn behind the artwork, by name (patterns.js)
//   motion: true for a pattern that can move (Stars, Clouds) to do so, slowly
//   corners: how round, 0 sharp, 1 as the app's own, up to 3
//   shadows: how strong, 0 none, 1 as the app's own, up to 2
//
// Only the first four colours are needed; the rest are worked out from them. A
// background lighter than the text makes a light theme. Pure
// (test/themes.mjs).

import { toLab, fromLab, parseColour } from './recolour.js';
import { PATTERNS } from './patterns.js';

const HEX = /^#[0-9a-f]{6}$/i;
const lab = (hex) => toLab(parseColour(hex));
const hex = (l) => `#${fromLab(l).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const light = (l, d, k = 1) => [Math.min(1, Math.max(0, l[0] + d)), l[1] * k, l[2] * k];

const luminance = (c) => {
  const [r, g, b] = parseColour(c).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export const START = { background: '#323232', text: '#d8d8d8', accent: '#2f8cff', canvas: '#535353' };
export const MORE = ['panels', 'buttons', 'fields', 'borders', 'quiet', 'selected', 'pattern'];
export const GLOW = ['#f2c35b', '#e65a8c', '#8f5cf0', '#35c6d4'];   // the app's own (styles.css)

const colourList = (list, least, most) => {
  const out = Array.isArray(list) ? list.filter((x) => HEX.test(x)).slice(0, most).map((x) => x.toLowerCase()) : [];
  return out.length >= least ? out : null;
};
const amount = (v, most) => (Number.isFinite(v) ? Math.min(most, Math.max(0, v)) : 1);

// Anything at all -> a theme's look, with only what is known and well formed.
export function cleanLook(look) {
  const c = look?.colors, colors = {};
  for (const k of Object.keys(START)) colors[k] = HEX.test(c?.[k] || '') ? c[k].toLowerCase() : START[k];
  for (const k of MORE) if (HEX.test(c?.[k] || '')) colors[k] = c[k].toLowerCase();
  const out = { colors, corners: amount(look?.corners, 3), shadows: amount(look?.shadows, 2) };
  for (const k of ['stripe', 'loader']) { const list = colourList(look?.[k], 2, 12); if (list) out[k] = list; }
  if (look?.glow === false) out.glow = false;
  else { const list = colourList(look?.glow, 1, 4); if (list) out.glow = list; }
  if (Object.hasOwn(PATTERNS, look?.pattern ?? '')) out.pattern = look.pattern;
  if (look?.motion === true && PATTERNS[out.pattern]?.moving) out.motion = true;
  return out;
}
export const isLight = (c) => lab(c.background)[0] > lab(c.text)[0];

// Text too close to its background to be read is moved away from it.
function readable(text, background, least) {
  const away = lab(text)[0] >= lab(background)[0] ? 0.02 : -0.02;
  let l = lab(text);
  while (contrast(hex(l), background) < least && l[0] > 0 && l[0] < 1) l = light(l, away);
  return l;
}

// The colours in full, those not given worked out.
export function fullColours(look) {
  const c = look.colors, day = isLight(c), B = lab(c.background), T = lab(c.text), C = lab(c.canvas), up = (1 - B[0]) / 0.7;
  return {
    panels: c.background,
    buttons: hex(day ? light(B, -0.06, 1.4) : light(B, 0.085 * up, 1.25)),
    fields: hex(day ? mix(B, [1, 0, 0], 0.75) : [B[0] * 0.68, B[1] * 0.8, B[2] * 0.8]),
    borders: hex(day ? light(B, -0.13, 1.4) : [B[0] * 0.5, B[1] * 0.6, B[2] * 0.6]),
    quiet: hex(readable(hex(mix(B, T, 0.66)), c.background, 3.6)),
    selected: hex(mix(B, lab(c.accent), day ? 0.3 : 0.38)),
    pattern: hex(light(C, C[0] > 0.6 ? 0.07 : 0.12, 1.2)),
    ...c,
    text: hex(readable(c.text, c.background, 6)),
  };
}

// What each of the interface's greys becomes, for recolour.js.
export function paletteOf(look) {
  const c = fullColours(look), day = isLight(look.colors), B = lab(c.background), T = lab(c.text), Q = lab(c.quiet), U = lab(c.buttons), up = (1 - B[0]) / 0.7;
  const common = {
    accent: c.accent, on: contrast(c.accent, '#ffffff') >= 3 ? '#ffffff' : hex(light(day ? T : B, -0.06)), line: c.borders, lineTo: look.colors.borders ? 110 : 48,
    corners: look.corners, shade: { color: day ? c.text : '#000000', strength: (day ? 0.45 : 1) * look.shadows },
  };
  if (day) {
    return { ...common, ramp: [
      [0, hex(mix(B, [1, 0, 0], 0.85))], [31, c.fields], [40, hex(light(B, -0.028, 1.15))], [50, c.background], [62, hex(light(B, -0.045, 1.4))],
      [69, c.buttons], [80, hex(light(U, -0.035, 1.1))], [90, hex(light(B, -0.12, 1.4))], [138, hex(mix(B, T, 0.58))], [154, c.quiet], [200, hex(mix(Q, T, 0.75))], [216, c.text], [255, hex(light(T, -0.08))],
    ] };
  }
  return { ...common, ramp: [
    [0, hex([B[0] * 0.2, B[1] * 0.3, B[2] * 0.3])], [31, c.fields], [40, hex([B[0] * 0.84, B[1] * 0.9, B[2] * 0.9])], [50, c.background],
    [62, hex(light(B, 0.055 * up, 1.2))], [69, c.buttons], [80, hex(light(U, 0.045, 1.05))], [90, hex(light(B, 0.16 * up, 1.25))], [138, hex(mix(B, T, 0.6))], [154, c.quiet],
    [200, hex(mix(Q, T, 0.75))], [216, c.text], [255, hex(light(T, 0.12, 0.5))],
  ] };
}

// The thin line of colour, one hue running into the next.
export function stripeOf(look) {
  if (look.stripe) return look.stripe;
  const [l, a, b] = lab(look.colors.accent), turn = (d) => hex([l, a * Math.cos(d) - b * Math.sin(d), a * Math.sin(d) + b * Math.cos(d)]);
  return [turn(-0.7), look.colors.accent, turn(0.7)];
}

const see = (c, a) => `rgba(${parseColour(c).slice(0, 3).join(', ')}, ${a})`;
function glowCss(look) {
  if (look.glow === undefined) return '';
  if (look.glow === false) return '.tool.active { border-color: var(--accent); background: var(--bg-deep); box-shadow: none; }\n';
  const g = look.glow, at = (i) => g[Math.floor((i * g.length) / 4)], ring = g.length > 1 ? g : [g[0], g[0]];
  return `.tool.active { background: linear-gradient(var(--bg-deep), var(--bg-deep)) padding-box, linear-gradient(135deg, ${ring.join(', ')}) border-box; box-shadow: -2px -2px 7px ${see(at(0), 0.45)}, 2px -1px 8px ${see(at(1), 0.5)}, -1px 2px 8px ${see(at(2), 0.6)}, 2px 2px 7px ${see(at(3), 0.55)}; }\n`;
}

// Layers of their own under the canvas, moved by the graphics card alone, so the
// artwork is never drawn again for them; in small steps, a few a second, so it
// rests in between; and still while the window is not in front (index.js) or
// the system asks for less motion.
const movingCss = ({ moving: [one, two], moves, size }) => {
  const drift = moves === 'drift', tile = `${size}px ${size}px`;
  return `#stage { isolation: isolate; }
#stage::before, #stage::after { content: ""; position: absolute; z-index: -1; pointer-events: none; will-change: ${drift ? 'transform' : 'transform, opacity'}; }
#stage::before { inset: 0 0 ${drift ? '0' : `-${size}px`} -${size}px; background: url("${one}") 0 0 / ${tile}; animation: theme-drift ${drift ? 640 : 512}s steps(${size * 2}) infinite; }
#stage::after { inset: ${drift ? `0 0 0 -${size}px` : '0'}; background: url("${two}") 0 0 / ${tile}; animation: ${drift ? `theme-drift 300s steps(${size * 2}) infinite` : 'theme-twinkle 5s steps(30) infinite alternate'}; }
@keyframes theme-drift { to { transform: translate(${size}px, ${drift ? '0' : `-${size}px`}); } }
@keyframes theme-twinkle { from { opacity: 1; } to { opacity: 0.25; } }
:root[data-theme-still] #stage::before, :root[data-theme-still] #stage::after { animation-play-state: paused; }
@media (prefers-reduced-motion: reduce) { #stage::before, #stage::after { animation: none; } }
`;
};

// The rules every such theme shares. picture: { url, tile } behind the
// artwork, the theme's own or its pattern drawn, or none; size: how large
// a tile shows; moving: its two layers that move, and moves: 'drift' (clouds,
// one faster than the other) or 'twinkle' (stars).
export function skinCss(look, picture = null) {
  const c = fullColours(look), day = isLight(look.colors), stripe = stripeOf(look), loader = look.loader || stripe;
  const back = picture ? `url("${picture.url}") ${picture.tile ? `0 0${picture.size ? ` / ${picture.size}px` : ''} repeat` : 'center / cover no-repeat'}, ` : '';
  const P = lab(c.panels), panels = look.colors.panels ? `.dock-panel, #properties, .popover, .flyout, dialog { --bg: ${c.panels}; --bg-deep: ${hex(day ? light(P, -0.028, 1.15) : [P[0] * 0.84, P[1] * 0.9, P[2] * 0.9])}; background-color: ${c.panels}; }\n` : '';
  return `:root { color-scheme: ${day ? 'light' : 'dark'}; --canvas: ${c.canvas}; --accent: ${c.accent}; --select-row: ${c.selected}; --stripe: linear-gradient(90deg, ${stripe.join(', ')}); --loader: linear-gradient(90deg, ${loader.join(', ')}); }
#stage { background: ${back}var(--canvas); }
${picture?.moving ? movingCss(picture) : ''}${panels}.dp-head, .props-tab { border-bottom-color: transparent; background: var(--stripe) bottom / 100% 1px no-repeat, var(--bg-deep); }
.popover { background: var(--stripe) top / 100% 1px no-repeat, var(--bg); }
dialog, #loading .loading-box { background: var(--stripe) top / 100% 2px no-repeat, var(--bg); }
.loading-fill { background: var(--loader); }
.loading-rest > div, .busy-bar::after { background: linear-gradient(90deg, transparent, ${loader[0]}, ${loader.at(-1)}, transparent); }
#statusbar { border-top: 1px solid transparent; border-image: var(--stripe) 1; }
input { accent-color: var(--accent); }
.dock-btn.active { box-shadow: inset 2px 0 0 var(--accent); }
${glowCss(look)}${day ? '.tool.active { color: var(--text); }\n.lib-card .lib-icon { background: #46506a; }\n' : ''}`;
}
