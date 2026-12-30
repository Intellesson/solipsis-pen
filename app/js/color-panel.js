// The Color panel (Window > Color, F6), laid out as Illustrator's:
// the fill and stroke proxies at the top left, a thin slider per channel with
// a marker under it and a number beside it, the hex field, and a spectrum
// along the bottom with None, white and black at its end. The mode
// (Grayscale, RGB, HSB, CMYK) and Invert / Complement are in the panel's menu.
//
// It edits the colour the well points at, or the gradient stop being edited.
// A colour with ink numbers (doc.inks, ink.js) shows in CMYK with exactly
// those numbers; editing in CMYK keeps the numbers typed, editing in any other
// mode gives a plain colour. The same panel, without the proxies, is the
// Color Mixer in the Properties panel's Fill and Stroke flyouts.

import { ed, changed, checkpoint } from './editor.js';
import { isGradient } from './markup.js';
import { inkOf, hasInk, registerInk, plainHex, inkToHex, hexToInk } from './ink.js';
import {
  currentStyle, currentGradient, editStops, setStyle, setStyleCommitted, stopAt, paintSwatch, swapColors, defaultColors,
} from './appearance.js';
import { part, idOf, setField, icon16 } from './fields.js';

const COLOR_MODES = {
  gray: { names: ['K'], max: [100], units: ['%'], title: ['Black'] },
  rgb: { names: ['R', 'G', 'B'], max: [255, 255, 255], units: ['', '', ''], title: ['Red', 'Green', 'Blue'] },
  hsb: { names: ['H', 'S', 'B'], max: [360, 100, 100], units: ['°', '%', '%'], title: ['Hue', 'Saturation', 'Brightness'] },
  cmyk: { names: ['C', 'M', 'Y', 'K'], max: [100, 100, 100, 100], units: ['%', '%', '%', '%'], title: ['Cyan', 'Magenta', 'Yellow', 'Black'] },
};
export const MODE_NAMES = { gray: 'Grayscale', rgb: 'RGB', hsb: 'HSB', cmyk: 'CMYK' };

// Shared by every instance: they all show the same colour.
let colorMode = 'rgb', screenMode = 'rgb', shownHex = '#000000';
let colorEdit = null;   // { inks }: the ink table when the current edit began

const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const fromRgb = (v) => `#${v.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`;
function toHsb([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? (d / max) * 100 : 0, (max / 255) * 100];
}
function fromHsb([h, s, v]) {
  s /= 100; v = (v / 100) * 255;
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}
const pct = (v) => Math.round(v * 10000) / 100;
const grayOf = ([r, g, b]) => Math.round((1 - (0.299 * r + 0.587 * g + 0.114 * b) / 255) * 1000) / 10;

// A colour as the numbers of a mode.
function colorValues(hex, mode) {
  if (mode === 'cmyk') return inkOf(hex, ed.doc).map(pct);
  if (mode === 'hsb') return toHsb(toRgb(hex)).map(Math.round);
  if (mode === 'gray') return [grayOf(toRgb(hex))];
  return toRgb(hex);
}

// The screen colour of numbers in a mode.
function colorOf(v, mode) {
  if (mode === 'cmyk') return inkToHex(...v.map((n) => n / 100));
  if (mode === 'gray') { const c = 255 * (1 - v[0] / 100); return fromRgb([c, c, c]); }
  return fromRgb(mode === 'hsb' ? fromHsb(v) : v);
}

export const colorModeNow = () => colorMode;

// Chooses the mode the sliders work in (the panel menu).
export function chooseColorMode(mode) {
  if (!COLOR_MODES[mode]) return;
  colorMode = mode;
  if (mode !== 'cmyk') screenMode = mode;
  changed('style');
}

function startColorEdit() {
  if (colorEdit) return;
  if (ed.selection.size) checkpoint();
  colorEdit = { inks: ed.doc.inks };
}

// Puts a colour where the panel points: ink numbers (0..1) or a plain hex.
function applyColor(ink, hex) {
  const base = { ...ed.doc, inks: colorEdit.inks };
  if (ink) ({ hex, inks: ed.doc.inks } = registerInk(ink, base));
  else {
    hex = plainHex(hex, base);
    ed.doc.inks = colorEdit.inks;
  }
  if (currentGradient()) editStops((s) => { s[stopAt()][1] = hex; }, false);
  else setStyle({ [ed.well]: hex });
}

// One whole edit: a hex, or ink numbers.
function applyOnce(ink, hex) {
  startColorEdit();
  applyColor(ink, hex);
  colorEdit = null;
}

// Invert and Complement (the panel menu), as Illustrator's.
export function invertColor() {
  if (!/^#/.test(shownHex)) return;
  applyOnce(null, fromRgb(toRgb(shownHex).map((n) => 255 - n)));
}
export function complementColor() {
  const v = toRgb(shownHex), sum = Math.max(...v) + Math.min(...v);
  applyOnce(null, fromRgb(v.map((n) => sum - n)));
}

// The panel menu's items, for popup().
export const colorMenu = () => [
  ...Object.entries(MODE_NAMES).map(([m, name]) => [`${colorMode === m ? '✓ ' : '   '}${name}`, () => chooseColorMode(m)]),
  null,
  ['Invert', invertColor],
  ['Complement', complementColor],
];

// The colour at a point of the spectrum: hue across, white at the top to black at the bottom.
function spectrumAt(fx, fy) {
  const rgb = fromHsb([Math.min(359.9, Math.max(0, fx * 360)), 100, 100]).map((c) => {
    if (fy < 0.5) { const t = 1 - fy * 2; return c + (255 - c) * t; }
    return c * (1 - (fy - 0.5) * 2);
  });
  return fromRgb(rgb);
}

const PROXY = `<div class="cp-proxy">
  <button class="swatch fill" data-k="pfill" title="Fill (X switches)"></button>
  <button class="swatch stroke" data-k="pstroke" title="Stroke (X switches)"></button>
  <button class="well-corner" data-k="pswap" title="Swap Fill and Stroke (Shift+X)">${icon16('<path d="M3 13V8a5 5 0 0 1 5-5h5M10.5 1l2.5 2-2.5 2M1 10.5l2 2.5 2-2.5"/>')}</button>
  <button class="well-corner" data-k="pdefault" title="Default Fill and Stroke (D)">${icon16('<rect x="6" y="6" width="8.5" height="8.5" class="solid"/><rect x="1.5" y="1.5" width="8.5" height="8.5" class="paper"/>')}</button>
</div>`;

// Builds the panel in root. primary: the Color panel itself (carries the ids);
// proxy: show the fill and stroke proxies.
export function mountColor(root, { primary = false, proxy = true } = {}) {
  const id = idOf(primary);
  root.classList.add('color-panel');
  root.innerHTML = `<div class="cp-top">${proxy ? PROXY : ''}<div class="cp-rows"${id('c-rows')} data-k="rows"></div></div>
    <div class="c-row cp-hex"${id('c-hex-row')} data-k="hexrow" title="Hexadecimal colour"><span>#</span><input type="text"${id('c-hex')} data-k="hex" maxlength="7" spellcheck="false" aria-label="Hexadecimal colour"></div>
    <div class="cp-spectrum"><span class="cp-chips">
      <button class="chip none" data-k="cnone" title="None"></button><button class="chip" data-k="cwhite" style="background:#fff" title="White"></button><button class="chip" data-k="cblack" style="background:#000" title="Black"></button>
    </span><div class="cp-ramp" data-k="ramp" title="Click to pick a colour"></div></div>`;
  const rows = part(root, 'rows');
  let builtMode = '';

  const build = () => {
    const m = COLOR_MODES[colorMode];
    builtMode = colorMode;
    rows.dataset.mode = colorMode;
    rows.innerHTML = m.names.map((n, i) => `<div class="c-row" title="${m.title[i]}"><span>${n}</span>`
      + `<input type="range" class="c-slider" data-ch="${i}" min="0" max="${m.max[i]}" step="1" aria-label="${m.title[i]}">`
      + `<input type="number" data-ch="${i}" min="0" max="${m.max[i]}" step="any" aria-label="${m.title[i]}"><span class="unit">${m.units[i]}</span></div>`).join('');
    part(root, 'hexrow').hidden = colorMode === 'cmyk';
  };

  // The numbers in the fields, with channel ch set to v.
  const fields = (ch, v) => {
    const vals = [...rows.querySelectorAll('input[type=number]')].map((el) => parseFloat(el.value) || 0);
    vals[ch] = v;
    return vals.map((n, i) => Math.min(COLOR_MODES[colorMode].max[i], Math.max(0, n)));
  };
  const applyFields = (vals) => {
    if (colorMode === 'cmyk') applyColor(vals.map((n) => n / 100));
    else applyColor(null, colorOf(vals, colorMode));
  };

  rows.addEventListener('input', (e) => {
    if (!e.target.classList.contains('c-slider')) return;
    const ch = Number(e.target.dataset.ch), v = Number(e.target.value);
    e.target.nextElementSibling.value = v;
    startColorEdit();
    applyFields(fields(ch, v));
  });
  rows.addEventListener('change', (e) => {
    const ch = Number(e.target.dataset.ch);
    if (e.target.type === 'number') {
      const v = parseFloat(e.target.value);
      if (!Number.isFinite(v)) { changed('style'); return; }
      startColorEdit();
      applyFields(fields(ch, v));
    }
    colorEdit = null;
  });
  rows.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.type === 'number') e.target.blur(); });
  const hex = part(root, 'hex');
  hex.addEventListener('change', () => {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.value.trim());
    if (!m) { hex.value = shownHex.slice(1); return; }
    applyOnce(null, `#${(m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]).toLowerCase()}`);
  });
  hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') hex.blur(); });

  // The spectrum: click or drag to pick (one undo step). In CMYK mode the
  // colour is taken as ink numbers.
  const ramp = part(root, 'ramp');
  const pick = (e) => {
    const r = ramp.getBoundingClientRect();
    const c = spectrumAt((e.clientX - r.left) / r.width, Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    if (colorMode === 'cmyk') applyColor(hexToInk(c));
    else applyColor(null, c);
  };
  ramp.addEventListener('pointerdown', (e) => {
    ramp.setPointerCapture(e.pointerId);
    startColorEdit();
    pick(e);
    const move = (ev) => pick(ev);
    const up = () => { colorEdit = null; ramp.removeEventListener('pointermove', move); ramp.removeEventListener('pointerup', up); };
    ramp.addEventListener('pointermove', move);
    ramp.addEventListener('pointerup', up);
  });
  part(root, 'cnone').addEventListener('click', () => { if (!currentGradient()) setStyleCommitted({ [ed.well]: 'none' }); });
  part(root, 'cwhite').addEventListener('click', () => applyOnce(null, '#ffffff'));
  part(root, 'cblack').addEventListener('click', () => (colorMode === 'cmyk' ? applyOnce([0, 0, 0, 1]) : applyOnce(null, '#000000')));
  if (proxy) {
    for (const which of ['fill', 'stroke']) part(root, `p${which}`).addEventListener('click', () => { ed.well = which; changed('style'); });
    part(root, 'pswap').addEventListener('click', swapColors);
    part(root, 'pdefault').addEventListener('click', defaultColors);
  }

  const render = (s = currentStyle()) => {
    const p = s[ed.well], g = isGradient(p) ? p : null;
    const now = g ? g.stops[Math.min(stopAt(), g.stops.length - 1)][1] : p === 'none' ? null : p;
    // A colour shows in its own model: CMYK when it has ink numbers.
    if (now && now !== shownHex && !colorEdit) {
      const want = hasInk(now, ed.doc) ? 'cmyk' : colorMode === 'cmyk' ? screenMode : colorMode;
      if (want !== colorMode) { colorMode = want; if (want !== 'cmyk') screenMode = want; }
    }
    if (now) shownHex = now;
    if (builtMode !== colorMode) build();
    root.classList.toggle('none', !now);
    if (proxy) {
      paintSwatch(part(root, 'pfill'), s.fill);
      paintSwatch(part(root, 'pstroke'), s.stroke);
      part(root, 'pfill').classList.toggle('active', ed.well === 'fill');
      part(root, 'pstroke').classList.toggle('active', ed.well === 'stroke');
    }
    const vals = colorValues(shownHex, colorMode);
    if (colorMode === 'hsb' && (vals[1] === 0 || vals[2] === 0)) {
      // Grey has no hue (and black no saturation): keep what the fields say.
      const was = [...rows.querySelectorAll('input[type=number]')].map((el) => parseFloat(el.value));
      if (Number.isFinite(was[0])) vals[0] = was[0];
      if (vals[2] === 0 && Number.isFinite(was[1])) vals[1] = was[1];
    }
    const { max } = COLOR_MODES[colorMode];
    for (const row of rows.children) {
      const [range, num] = row.querySelectorAll('input'), ch = Number(range.dataset.ch);
      if (!colorEdit) range.value = vals[ch];   // a slider keeps its place while dragged
      setField(num, vals[ch]);
      // The track shows what moving this slider alone would give.
      const n = colorMode === 'rgb' || colorMode === 'gray' ? 2 : 7;
      const stops = Array.from({ length: n }, (_, i) => {
        const v = vals.slice();
        v[ch] = (max[ch] * i) / (n - 1);
        return colorOf(v, colorMode);
      });
      range.style.setProperty('--track', `linear-gradient(to right, ${stops.join(', ')})`);
    }
    setField(hex, shownHex.slice(1));
  };
  return render;
}
