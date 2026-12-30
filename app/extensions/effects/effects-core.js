// The pure part of Effects: the effects' settings and their cleaning, Round
// Corners' geometry and the SVG filter the raster effects draw with. No DOM,
// so test/effects.mjs runs it in Node.
//
// obj.ext.effects (and looks[g].ext.effects) is a list applied in order:
// { kind, hidden?, ...settings }. Round Corners changes the outline (drawn,
// never stored); the rest are one SVG filter, each step reading the result
// of the one before, as Illustrator's appearance stack does.

export const KINDS = {
  'drop-shadow': { name: 'Drop Shadow', menu: 'Stylize', raster: true, defaults: { mode: 'multiply', opacity: 75, x: 7, y: 7, blur: 5, color: '#000000' } },
  feather: { name: 'Feather', menu: 'Stylize', raster: true, defaults: { radius: 5 } },
  'inner-glow': { name: 'Inner Glow', menu: 'Stylize', raster: true, defaults: { mode: 'screen', color: '#ffffff', opacity: 75, blur: 5, from: 'edge' } },
  'outer-glow': { name: 'Outer Glow', menu: 'Stylize', raster: true, defaults: { mode: 'screen', color: '#ffff00', opacity: 75, blur: 5 } },
  'round-corners': { name: 'Round Corners', menu: 'Stylize', raster: false, defaults: { radius: 10 } },
  'gaussian-blur': { name: 'Gaussian Blur', menu: 'Blur', raster: true, defaults: { radius: 5 } },
};

export const MODES = [
  ['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'],
  ['soft-light', 'Soft Light'], ['hard-light', 'Hard Light'], ['color-dodge', 'Color Dodge'], ['color-burn', 'Color Burn'],
  ['darken', 'Darken'], ['lighten', 'Lighten'], ['difference', 'Difference'], ['exclusion', 'Exclusion'],
  ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Luminosity'],
];
const MODE_SET = new Set(MODES.map(([m]) => m));
const LIMITS = { opacity: [0, 100], x: [-1000, 1000], y: [-1000, 1000], blur: [0, 250], radius: [0, 1000] };

// One effect as kept, or null when it won't do.
export function cleanEffect(e) {
  const kind = KINDS[e?.kind];
  if (!kind) return null;
  const out = { kind: e.kind };
  for (const [k, d] of Object.entries(kind.defaults)) {
    const v = e[k];
    if (typeof d === 'number') {
      const n = Number(v), [lo, hi] = LIMITS[k];
      out[k] = Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
    } else if (k === 'color') out[k] = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d;
    else if (k === 'mode') out[k] = MODE_SET.has(v) ? v : d;
    else if (k === 'from') out[k] = v === 'center' ? 'center' : 'edge';
  }
  if (e.hidden === true) out.hidden = true;
  return out;
}

// The list as kept from a file, or undefined (nothing to keep).
export function cleanEffects(v) {
  if (!Array.isArray(v)) return undefined;
  const out = v.slice(0, 32).map(cleanEffect).filter(Boolean);
  return out.length ? out : undefined;
}

// A shadow's offset as an angle (where the light comes from, in degrees
// counter-clockwise from the right) and a distance, and back.
export const polar = ({ x, y }) => ({ angle: Math.round(Math.atan2(y, -x) * 1800 / Math.PI) / 10, distance: Math.hypot(x, y) });
export const offset = (angle, distance) => {
  const a = angle * Math.PI / 180, n = (v) => Math.round(v * 1000) / 1000 || 0;
  return { x: n(-Math.cos(a) * distance), y: n(Math.sin(a) * distance) };
};

export const shown = (list) => (Array.isArray(list) ? list.filter((e) => !e.hidden && KINDS[e.kind]) : []);

// ---------- Round Corners ----------

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v) => Math.hypot(v.x, v.y);
const near = (a, b) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;

function cubicAt(c, t) {
  const u = 1 - t;
  return {
    x: u * u * u * c[0].x + 3 * u * u * t * c[1].x + 3 * u * t * t * c[2].x + t * t * t * c[3].x,
    y: u * u * u * c[0].y + 3 * u * u * t * c[1].y + 3 * u * t * t * c[2].y + t * t * t * c[3].y,
  };
}
// The part of cubic c from t0 to t1.
function part(c, t0, t1) {
  const split = (c, t) => {
    const l = (p, q) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    const a = l(c[0], c[1]), b = l(c[1], c[2]), d = l(c[2], c[3]), e = l(a, b), f = l(b, d), m = l(e, f);
    return [[c[0], a, e, m], [m, f, d, c[3]]];
  };
  let out = c;
  if (t1 < 1) out = split(out, t1)[0];
  if (t0 > 0) out = split(out, t0 / t1)[1];
  return out;
}
// Arc length table: [{ t, s }] along cubic c.
function lengths(c, steps = 96) {
  const out = [{ t: 0, s: 0 }];
  let prev = c[0], s = 0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, p = cubicAt(c, t);
    s += len(sub(p, prev));
    out.push({ t, s });
    prev = p;
  }
  return out;
}
// The t at distance s along the table.
function tAt(table, s) {
  if (s <= 0) return 0;
  for (let i = 1; i < table.length; i++) {
    if (table[i].s >= s) {
      const a = table[i - 1], b = table[i], f = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
      return a.t + (b.t - a.t) * f;
    }
  }
  return 1;
}

// Rounds the corner anchors of one subpath with arcs of radius r (smaller
// where a segment is too short: never past half of it). Smooth anchors stay.
// Returns new nodes; the input is left alone.
export function roundNodes(nodes, closed, r) {
  const n = nodes.length;
  if (n < 2 || !(r > 0)) return nodes;
  const segCount = closed ? n : n - 1;
  const segs = [];
  for (let j = 0; j < segCount; j++) {
    const a = nodes[j], b = nodes[(j + 1) % n];
    const c = [{ x: a.x, y: a.y }, { x: a.ox, y: a.oy }, { x: b.ix, y: b.iy }, { x: b.x, y: b.y }];
    const straight = near(c[0], c[1]) && near(c[2], c[3]);
    const table = straight ? null : lengths(c);
    segs.push({ c, table, straight, length: straight ? len(sub(c[3], c[0])) : table[table.length - 1].s });
  }
  const segIn = (i) => (i > 0 ? segs[i - 1] : closed ? segs[segCount - 1] : null);
  const segOut = (i) => (i < segCount ? segs[i] : null);
  // How far back along each side each anchor is cut, and its handle length.
  const cut = nodes.map((node, i) => {
    const si = segIn(i), so = segOut(i);
    if (!si || !so || si.length < 1e-6 || so.length < 1e-6) return null;
    const p = si.c[3];
    const di = [si.c[2], si.c[1], si.c[0]].find((q) => !near(q, p)), dout = [so.c[1], so.c[2], so.c[3]].find((q) => !near(q, p));
    if (!di || !dout) return null;
    const u = sub(di, p), v = sub(dout, p), lu = len(u), lv = len(v);
    const cos = Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (lu * lv)));
    const inside = Math.acos(cos), turn = Math.PI - inside;
    if (turn < 0.01 || inside < 0.01) return null;   // straight on, or doubling back
    let d = r * Math.tan(turn / 2);
    d = Math.min(d, si.length / 2, so.length / 2);
    if (d < 1e-6) return null;
    return { d, h: (d * (4 / 3) * Math.tan(turn / 4)) / Math.tan(turn / 2) };
  });
  // Each segment trimmed at its ends.
  const pieces = segs.map((s, j) => {
    const from = cut[j]?.d || 0, to = cut[(j + 1) % n]?.d || 0;
    if (!from && !to) return s.c;
    if (s.straight) {
      // Exact along a line, its handles kept on its ends.
      const at = (d) => { const f = s.length ? d / s.length : 0; return { x: s.c[0].x + (s.c[3].x - s.c[0].x) * f, y: s.c[0].y + (s.c[3].y - s.c[0].y) * f }; };
      const a = at(from), b = at(s.length - to);
      return [a, a, b, b];
    }
    const t0 = tAt(s.table, from), t1 = tAt(s.table, s.length - to);
    return part(s.c, t0, Math.max(t0 + 1e-9, t1));
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const node = nodes[i], k = cut[i];
    const pin = i > 0 ? pieces[i - 1] : closed ? pieces[segCount - 1] : null, pout = i < segCount ? pieces[i] : null;
    if (!k) {
      out.push({
        x: node.x, y: node.y,
        ix: pin ? pin[2].x : node.ix, iy: pin ? pin[2].y : node.iy,
        ox: pout ? pout[1].x : node.ox, oy: pout ? pout[1].y : node.oy,
      });
      continue;
    }
    const a = pin[3], b = pout[0];
    const toward = (q) => { const v = sub(node, q), l = len(v) || 1; return { x: q.x + (v.x / l) * k.h, y: q.y + (v.y / l) * k.h }; };
    const ah = toward(a), bh = toward(b);
    out.push({ x: a.x, y: a.y, ix: pin[2].x, iy: pin[2].y, ox: ah.x, oy: ah.y });
    out.push({ x: b.x, y: b.y, ix: bh.x, iy: bh.y, ox: pout[1].x, oy: pout[1].y });
  }
  return out;
}

// ---------- the filter ----------

const num = (v) => String(Math.round(v * 1000) / 1000);
const sd = (blur) => Math.max(0, blur) / 2;

// How far the raster effects in list reach past the artwork, in points.
export function reachOf(list) {
  let r = 0;
  for (const e of list) {
    if (e.kind === 'drop-shadow') r += sd(e.blur) * 3 + Math.max(Math.abs(e.x), Math.abs(e.y));
    else if (e.kind === 'outer-glow') r += sd(e.blur) * 3;
    else if (e.kind === 'gaussian-blur') r += sd(e.radius) * 3;
  }
  return r;
}

// A short, stable name for a piece of text.
export function hashOf(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// The <filter> drawing the raster effects of list (in order) over a box
// ({ x, y, w, h }, the artwork's), or null if none. Its id is base plus a
// hash of what it draws, so the same object drawn twice somewhere else (a
// parent page's art on each page) gets a filter of its own.
export function filterOf(list, box, base) {
  const fx = list.filter((e) => KINDS[e.kind]?.raster);
  if (!fx.length || !box) return null;
  let body = '', cur = 'SourceGraphic', k = 0;
  const r = () => `r${++k}`;
  const flood = (e, into) => `<feFlood flood-color="${/^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#000000'}" flood-opacity="${num(e.opacity / 100)}" result="${into}"/>`;
  for (const e of fx) {
    if (e.kind === 'gaussian-blur') {
      const o = r();
      body += `<feGaussianBlur in="${cur}" stdDeviation="${num(sd(e.radius))}" result="${o}"/>`;
      cur = o;
    } else if (e.kind === 'feather') {
      const a = r(), b = r(), o = r();
      body += `<feMorphology in="${cur}" operator="erode" radius="${num(e.radius / 2)}" result="${a}"/>`
        + `<feGaussianBlur in="${a}" stdDeviation="${num(e.radius * 0.35)}" result="${b}"/>`
        + `<feComposite in="${cur}" in2="${b}" operator="in" result="${o}"/>`;
      cur = o;
    } else if (e.kind === 'drop-shadow' || e.kind === 'outer-glow') {
      const b = r(), f = r(), s = r(), o = r();
      let moved = b;
      body += `<feGaussianBlur in="${cur}" stdDeviation="${num(sd(e.blur))}" result="${b}"/>`;
      if (e.kind === 'drop-shadow' && (e.x || e.y)) {
        moved = r();
        body += `<feOffset in="${b}" dx="${num(e.x)}" dy="${num(e.y)}" result="${moved}"/>`;
      }
      body += `${flood(e, f)}<feComposite in="${f}" in2="${moved}" operator="in" result="${s}"/>`
        + `<feMerge result="${o}"><feMergeNode in="${s}"/><feMergeNode in="${cur}"/></feMerge>`;
      cur = o;
    } else if (e.kind === 'inner-glow') {
      // Edge: the colour where the blurred shape thins out, inside it.
      // Centre: where it stays thick. Then blended onto the artwork.
      const b = r(), f = r(), g = r(), i = r(), o = r();
      const src = e.from === 'center' ? (() => { const m = r(); body += `<feMorphology in="${cur}" operator="erode" radius="${num(sd(e.blur))}" result="${m}"/>`; return m; })() : cur;
      body += `<feGaussianBlur in="${src}" stdDeviation="${num(sd(e.blur))}" result="${b}"/>${flood(e, f)}`
        + `<feComposite in="${f}" in2="${b}" operator="${e.from === 'center' ? 'in' : 'out'}" result="${g}"/>`
        + `<feComposite in="${g}" in2="${cur}" operator="in" result="${i}"/>`
        + `<feBlend in="${i}" in2="${cur}" mode="${e.mode}" result="${o}"/>`;
      cur = o;
    }
  }
  const pad = reachOf(fx) + 2;
  const x = box.x - pad, y = box.y - pad, w = box.w + pad * 2, h = box.h + pad * 2;
  const region = `x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}"`;
  const id = `${base}-${hashOf(body + region)}`;
  return { id, defs: `<filter id="${id}" filterUnits="userSpaceOnUse" ${region} color-interpolation-filters="sRGB">${body}</filter>` };
}
