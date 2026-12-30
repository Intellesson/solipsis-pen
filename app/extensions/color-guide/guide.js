// The Color Guide's colours, worked out from a base colour. No DOM, so
// test/color-guide.mjs runs it in Node. Colours are '#rrggbb'; hues turn on
// the HSB wheel (Illustrator turns on a painter's wheel, so its complements
// differ a little from these).

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const wrap = (h) => ((h % 360) + 360) % 360;

export function toHsb(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [wrap(h * 60), max ? d / max : 0, max];
}

export function fromHsb([h, s, v]) {
  h = wrap(h); s = clamp(s); v = clamp(v);
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return `#${[f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;
}

const mix = (a, b, t) => {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${pa.map((c, i) => Math.round(c + (pb[i] - c) * t).toString(16).padStart(2, '0')).join('')}`;
};

// Hue turns for the rules that only turn the hue.
const turns = (...degrees) => (hex) => { const [h, s, v] = toHsb(hex); return degrees.map((d) => fromHsb([h + d, s, v])); };
const shade = (hex, ...b) => { const [h, s] = toHsb(hex); return b.map((v) => fromHsb([h, s, v])); };

// Illustrator's harmony rules, in its order. Each gives the base colour first.
export const RULES = [
  ['Complementary', turns(0, 180)],
  ['Complementary 2', turns(0, 30, 180, 210)],
  ['Split Complementary', turns(0, 150, 210)],
  ['Left Complement', turns(0, 180, 150)],
  ['Right Complement', turns(0, 180, 210)],
  ['Analogous', turns(0, -30, 30)],
  ['Analogous 2', turns(0, -30, 30, -60, 60)],
  ['Monochromatic', (hex) => { const [h, s, v] = toHsb(hex); return [hex, fromHsb([h, s * 0.5, v]), fromHsb([h, s, v * 0.6]), fromHsb([h, s * 0.3, Math.min(1, v * 1.15 + 0.1)]), fromHsb([h, s, v * 0.3])]; }],
  ['Monochromatic 2', (hex) => { const [h, s, v] = toHsb(hex); return [hex, fromHsb([h, s * 0.75, v]), fromHsb([h, s * 0.5, v]), fromHsb([h, s * 0.25, v]), fromHsb([h, s * 0.1, v])]; }],
  ['Shades', (hex) => { const v = toHsb(hex)[2]; return shade(hex, v, v * 0.8, v * 0.6, v * 0.4, v * 0.2); }],
  ['Triad', turns(0, 120, 240)],
  ['Triad 2', turns(0, 120, 240, 60)],
  ['Tetrad', turns(0, 90, 180, 270)],
  ['Tetrad 2', turns(0, 60, 180, 240)],
  ['Compound', turns(0, 30, 165, 195)],
  ['Pentagram', turns(0, 72, 144, 216, 288)],
  ['High Contrast', (hex) => { const [h, s, v] = toHsb(hex); return [hex, fromHsb([h + 180, s, 1 - v * 0.8]), fromHsb([h, s * 0.3, v < 0.5 ? 0.95 : 0.15])]; }],
];

export const ruleNames = () => RULES.map(([n]) => n);
export function harmony(hex, name) {
  const rule = RULES.find(([n]) => n === name) || RULES[0];
  return rule[1](hex.toLowerCase());
}

export const VARIATIONS = { shades: 'Tints/Shades', warm: 'Warm/Cool', vivid: 'Vivid/Muted' };

// One row of the variations grid: steps colours on the left (darker, cooler,
// more muted), the colour, steps on the right (lighter, warmer, more vivid).
// amount (0..1) is how far the outermost step goes.
export function variations(hex, kind, steps, amount) {
  steps = Math.max(1, Math.min(20, Math.round(steps) || 4));
  amount = clamp(amount);
  const [h, s, v] = toHsb(hex);
  const at = (i) => {   // i from -steps to steps
    const t = (Math.abs(i) / steps) * amount;
    if (kind === 'warm') {
      const to = i < 0 ? 210 : 30, d = ((to - h + 540) % 360) - 180;
      return fromHsb([h + d * t, s, v]);
    }
    if (kind === 'vivid') return i < 0 ? fromHsb([h, s * (1 - t), v]) : fromHsb([h, s + (1 - s) * t, v + (1 - v) * t * 0.5]);
    return mix(hex, i < 0 ? '#000000' : '#ffffff', t);
  };
  const row = [];
  for (let i = -steps; i <= steps; i++) row.push(i ? at(i) : hex.toLowerCase());
  return row;
}
