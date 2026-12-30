// What is on a size's board, as elements a web page is made of (fit.js), and
// how each looks in CSS. Boxes, type and photos are CSS; anything else drawn
// (icons, logos, tracings, brushes) is a picture.

import { ed } from '/js/editor.js';
import { groupTree, groupLooks, assets, isArt } from '/js/doc.js';
import { bounds, unionBounds } from '/js/geometry.js';
import { layoutOf, isFrame, frameHeight } from '/js/type.js';
import { runsOf } from '/js/runs.js';
import { boxShape } from './shape.js';
import { num, px } from './css.js';

const AUTO = 1.2;   // type.js: the leading when none is set
const upright = (m) => Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && m[0] > 0 && m[3] > 0;
const LIVE = ['repeat', 'envelope', 'graph', 'blendSteps'];   // looks drawn from something else

export const webOf = (o) => o?.ext?.web || null;

// What an element is linked by: the same at every size.
export const firstOf = (el) => el.objs[0] || firstOf(el.items?.[0] || el.children[0]);
export const keyOf = (el) => (el.kind === 'group' ? 'w:' : el.group && el.objs.length > 1 ? 'g:' : '') + (webOf(firstOf(el))?.k || el.id);

// Effects CSS has: a shadow and a blur.
const soft = (list = []) => list.filter((e) => !e.hidden);
const cssEffects = (list) => soft(list).every((e) => e.kind === 'drop-shadow' || e.kind === 'gaussian-blur');
const plainExt = (ext) => Object.keys(ext || {}).every((k) => ['web', 'effects', 'symbol', 'selections'].includes(k) || (k === 'shade-off')) && cssEffects(ext?.effects);
const solid = (p) => typeof p === 'string';
const plainStroke = (o) => o.stroke === 'none' || !(o.strokeWidth > 0) || (solid(o.stroke) && !o.dash?.length && !o.widths && o.arrowStart !== undefined && o.arrowStart === 'none' && o.arrowEnd === 'none');
const hasStroke = (o) => o.stroke !== 'none' && o.strokeWidth > 0;

// The box type takes up, on the canvas: { x, y, w, h, frame, base (the first
// line's baseline), lines }.
export function typeBox(o) {
  const l = layoutOf(o), { m } = o.text;
  if (!l?.lines.length || !upright(m)) return null;
  const at = (x, y) => [m[4] + x * m[0], m[5] + y * m[3]], first = l.lines[0], last = l.lines[l.lines.length - 1];
  const base = at(0, first.y)[1], ends = l.lines.flatMap((n) => [n.xs[0], n.xs[n.xs.length - 1]]), x0 = Math.min(...ends), x1 = Math.max(...ends);
  if (isFrame(o) && !o.text.area) return { x: m[4], y: m[5], w: o.text.w * m[0], h: frameHeight(o) * m[3], frame: true, base, lines: l.lines };
  if (o.text.area) { const b = unionBounds(o.text.area.map(bounds)), [x, y] = at(b.x, b.y); return { x, y, w: b.w * m[0], h: b.h * m[3], frame: true, base, lines: l.lines }; }
  const [x, y] = at(x0, first.y - first.ascent);
  return { x, y, w: (x1 - x0) * m[0], h: at(0, last.y + last.descent)[1] - y, base, lines: l.lines };
}

// One object as an element, places from (ox, oy).
function element(o, ox, oy) {
  const web = webOf(o), el = { objs: [o], web, id: o.id, name: o.name, ...(web?.pin && { pin: web.pin }) };
  const b = bounds(o);
  if (!b) return null;
  const put = (r) => Object.assign(el, { x: r.x - ox, y: r.y - oy, w: r.w, h: r.h });
  const art = web?.as === 'picture' && !o.image;
  if (o.text && !art && !o.text.path && !o.text.vertical && !hasStroke(o) && solid(o.fill) && plainExt(o.ext)) {
    const t = typeBox(o);
    if (t) return put(Object.assign(el, { kind: 'text', type: t, size: o.text.size * o.text.m[3], ...t }));
  }
  if (o.image) return put(Object.assign(el, { kind: 'picture', photo: upright(o.image.m) && !o.trace && !hasStroke(o) && plainExt(o.ext) && assets.has(o.image.ref) }, b));
  const shape = !o.text && !o.mesh && boxShape(o);
  if (shape && !art && plainStroke(o) && plainExt(o.ext) && (!shape.line || hasStroke(o)) && !(shape.r === 'ellipse' && hasStroke(o) && solid(o.fill) && Math.abs(b.w - b.h) > 0.5 && o.strokeWidth > 4)) {
    if (!shape.line) return put(Object.assign(el, { kind: 'box', shape }, shape));
    const s = o.strokeWidth, cap = o.cap === 'butt' ? 0 : s, flat = shape.w > shape.h;
    el.kind = 'box'; el.shape = shape; el.rule = true;
    return put({ x: shape.x - (flat ? cap / 2 : s / 2), y: shape.y - (flat ? s / 2 : cap / 2), w: flat ? shape.w + cap : s, h: flat ? s : shape.h + cap });
  }
  // A box CSS can't draw (dashes, a brush) still holds what is on it.
  if (shape && !art && !shape.line) return put(Object.assign(el, { kind: 'box', shape, art: true }, shape));
  return put(Object.assign(el, { kind: 'picture', leaf: true }, b));
}

const flat = (entry) => (entry.group ? entry.items.flatMap(flat) : [entry]);

// A group: one picture (a logo), or what is in it, held together by a box of
// its own, by nothing, or by a wrapper when it has a look or was given a name.
function grouped(entry, ox, oy) {
  const objs = flat(entry), look = groupLooks.get(entry.group) || {}, web = look.ext?.web || null;
  const seen = objs.filter((o) => o.visible && isArt(o));
  if (!seen.length) return [];
  const members = entry.items.flatMap((k) => (k.group ? grouped(k, ox, oy) : k.visible && isArt(k) ? [element(k, ox, oy)] : [])).filter(Boolean);
  const all = members.flatMap((m) => [m, ...(m.items || [])]);
  const cut = objs.some((o) => o.clip || o.mask), live = LIVE.some((k) => look[k]) || !plainExt(look.ext);
  const words = all.some((m) => m.kind === 'text' || m.photo), boxes = all.every((m) => m.kind === 'box' && !m.art);
  const box = unionBounds(seen.map(bounds)), small = box && Math.max(box.w, box.h) <= 96;
  const own = { group: entry.group, web, name: look.name || '', ...(web?.pin && { pin: web.pin }) };
  if (web?.as === 'picture' || cut || live || (!words && (!boxes || small))) {
    const frame = cut ? unionBounds(objs.filter((o) => o.clip).map(bounds).filter(Boolean)) || box : box;
    return [{ ...own, kind: 'picture', leaf: true, id: seen[0].id, objs, x: frame.x - ox, y: frame.y - oy, w: frame.w, h: frame.h }];
  }
  // A box beneath everything else in it is the group.
  const base = members[0], within = (m) => m.x >= base.x - 1 && m.y >= base.y - 1 && m.x + m.w <= base.x + base.w + 1 && m.y + m.h <= base.y + base.h + 1;
  const dressed = (look.opacity ?? 1) < 1 || (look.blend && look.blend !== 'normal') || soft(look.ext?.effects).length;
  if (base.kind === 'box' && !base.group && members.length > 1 && members.every(within)) {
    Object.assign(base, { group: entry.group, look, name: look.name || base.name, web: { ...base.web, ...web }, ...(web?.pin && { pin: web.pin }) });
    return members;
  }
  if (!dressed && !web?.as && !web?.pin && !web?.fixed && !look.name) return members;
  const u = unionBounds(members);
  return [{ ...own, kind: 'group', look, id: seen[0].id, objs: [], items: members, x: u.x, y: u.y, w: u.w, h: u.h }];
}

// Everything on a board, bottom first. units: what is on it (layout.js).
export function elementsOf(units, board) {
  const out = [];
  for (const u of units) {
    if (!u.layer.visible) continue;
    for (const entry of groupTree(u.objs)) {
      if (entry.group) out.push(...grouped(entry, board.x, board.y));
      else if (entry.visible) out.push(element(entry, board.x, board.y));
    }
  }
  return out.filter(Boolean);
}

// ---------- looks ----------

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const colour = (hex, a = 1) => (a >= 0.999 ? hex : `rgba(${rgb(hex).join(', ')}, ${num(a)})`);

// A gradient in CSS, for a box (places as on the canvas), or null when CSS
// has none like it.
export function gradientCss(g, box, alpha = 1) {
  const [a, b, c, d, e, f] = g.m, stop = (at) => ([, hex, o = 1], i) => `${colour(hex, o * alpha)} ${num(at(g.stops[i][0]))}px`;
  if (g.kind === 'radial') {
    const rx = Math.hypot(a, b), ry = Math.hypot(c, d);
    if (Math.abs(a * c + b * d) > 1e-3 * rx * ry || !(rx > 0) || !(ry > 0)) return null;
    const round = Math.abs(rx - ry) < 0.01 * rx, flatAxes = Math.abs(b) < 1e-3 * rx, stood = Math.abs(a) < 1e-3 * rx;
    if (!round && !flatAxes && !stood) return null;
    const [w, h] = stood && !round ? [ry, rx] : [rx, ry];
    return `radial-gradient(${round ? `circle ${px(rx)}` : `ellipse ${px(w)} ${px(h)}`} at ${px(e - box.x)} ${px(f - box.y)}, ${g.stops.map(([at, hex, o = 1]) => `${colour(hex, o * alpha)} ${num(at * 100)}%`).join(', ')})`;
  }
  // CSS's line runs square to the bands, which lie along (c, d).
  const across = Math.hypot(c, d), side = Math.sign(a * d - b * c), ux = (side * d) / across, uy = (-side * c) / across, long = a * ux + b * uy;
  if (!(long > 0)) return null;
  const half = (Math.abs(ux) * box.w + Math.abs(uy) * box.h) / 2;
  const from = (e - box.x - box.w / 2) * ux + (f - box.y - box.h / 2) * uy + half;
  const turn = Math.round((Math.atan2(ux, -uy) * 180 / Math.PI + 360) % 360 * 100) / 100;
  return `linear-gradient(${num(turn)}deg, ${g.stops.map(stop((t) => from + t * long)).join(', ')})`;
}

const sd = (blur) => blur / 2;   // effects-core.js: how far a blur of this spreads
const shadows = (list) => soft(list).filter((e) => e.kind === 'drop-shadow').map((e) => `${px(e.x)} ${px(e.y)} ${px(sd(e.blur) * 2)} ${colour(e.color, e.opacity / 100)}`);
const blurs = (list) => soft(list).filter((e) => e.kind === 'gaussian-blur').map((e) => `blur(${px(sd(e.radius))})`);

const WEIGHTS = [[/thin|hairline/i, 100], [/(extra|ultra)[ -]?light/i, 200], [/semi[ -]?light/i, 350], [/light/i, 300], [/(semi|demi)[ -]?bold/i, 600], [/(extra|ultra)[ -]?bold/i, 800], [/bold/i, 700], [/medium/i, 500], [/black|heavy/i, 900]];
export const weightOf = (style) => WEIGHTS.find(([re]) => re.test(style))?.[1] || 400;
const GENERIC = /mono|consol|courier|code/i, SERIF = /times|georgia|garamond|cambria|palatino|serif|roman|book antiqua|constantia|caslon|baskerville/i;
const family = (name) => `${/^[a-z][a-z0-9-]*$/i.test(name) ? name : `"${name.replace(/["\\]/g, '')}"`}, ${GENERIC.test(name) ? 'monospace' : SERIF.test(name) && !/sans/i.test(name) ? 'serif' : 'sans-serif'}`;

function letters(s, k, alpha) {
  return {
    'font-family': family(s.family), 'font-size': px(s.size * k), 'font-weight': String(weightOf(s.style)), 'font-style': /italic|oblique/i.test(s.style) ? 'italic' : 'normal',
    'letter-spacing': s.tracking ? `${num(s.tracking / 1000)}em` : 'normal', color: solid(s.fill) && s.fill !== 'none' ? colour(s.fill, alpha) : 'transparent',
  };
}

// The rise and fall of a font as the browser takes them, in whole pixels.
function metrics(font, size) {
  const os2 = font.tables.os2 || {}, em = font.unitsPerEm, typo = os2.fsSelection & 128;
  const win = !navigator.userAgent.includes('Mac') && os2.usWinAscent;
  const [a, d] = typo ? [os2.sTypoAscender, -os2.sTypoDescender] : win ? [os2.usWinAscent, os2.usWinDescent] : [font.ascender, -font.descender];
  return [Math.round((a / em) * size), Math.round((d / em) * size)];
}

// How an element looks: { x, y, w, h, edge, css, spans? }, its place that of its
// CSS box. fonts: family|style -> font.
export function look(el, fonts) {
  const o = el.objs[0], out = { x: el.x, y: el.y, w: el.w, h: el.h, edge: 0, css: {} }, { css } = out;
  const mine = el.group ? el.look || groupLooks.get(el.group) || {} : null;
  const whole = (a) => { if (a < 1) css.opacity = num(a); };
  if (mine && el.kind !== 'picture') {
    whole(mine.opacity ?? 1);
    if (mine.blend && mine.blend !== 'normal') css['mix-blend-mode'] = mine.blend;
    const fx = mine.ext?.effects, f = [...shadows(fx).map((s) => `drop-shadow(${s})`), ...blurs(fx)];
    if (f.length) css.filter = f.join(' ');
  }
  if (el.kind === 'group') return out;
  if (el.kind === 'text') {
    const { text } = o, k = text.m[3], runs = runsOf(text), base = { ...text, fill: o.fill };
    // The look of most of its letters is the text's; the others get their own.
    const look = ({ n, c, ...own }) => ({ ...base, ...own }), all = runs.map(look), key = (s) => JSON.stringify(letters(s, k, 1));
    const count = new Map();
    runs.forEach((r, i) => count.set(key(all[i]), (count.get(key(all[i])) || 0) + r.n));
    const top = [...count].sort((a, b) => b[1] - a[1])[0][0], main = all.find((s) => key(s) === top), alpha = o.opacity ?? 1;
    const size = Math.max(...all.map((s) => s.size)), high = (text.leading || size * AUTO) * k;
    Object.assign(css, { margin: '0', ...letters(main, k, alpha), 'line-height': px(high), 'text-align': text.align.startsWith('justify') ? 'justify' : text.align, 'white-space': el.type.frame ? 'pre-wrap' : 'pre' });
    const sh = shadows(o.ext?.effects), bl = blurs(o.ext?.effects), font = fonts?.get(`${main.family}|${main.style}`);
    if (sh.length) css['text-shadow'] = sh.join(', ');
    if (bl.length) css.filter = bl.join(' ');
    if (o.blend && o.blend !== 'normal') css['mix-blend-mode'] = o.blend;
    // Its box is the browser's: lines of one height, the first baseline where it was drawn.
    const [up, dn] = font ? metrics(font, main.size * k) : [main.size * k * 0.9, main.size * k * 0.22];
    out.y = el.type.base - (el.type.y - el.y) - up - (high - up - dn) / 2;
    out.h = high * el.type.lines.length;
    if (count.size > 1) {
      let at = 0;
      out.spans = [];
      runs.forEach((r, i) => {
        const words = text.content.slice(at, at + r.n), css = letters(all[i], k, alpha), own = Object.fromEntries(Object.entries(css).filter(([p, v]) => letters(main, k, alpha)[p] !== v));
        at += r.n;
        if (Object.keys(own).length && words.trim()) out.spans.push({ words, css: own });
      });
    }
    return out;
  }
  if (el.kind === 'picture') {
    if (!el.photo) return out;
    css.display = 'block';
    whole(o.opacity ?? 1);
    if (o.blend && o.blend !== 'normal') css['mix-blend-mode'] = o.blend;
    const f = [...shadows(o.ext?.effects).map((s) => `drop-shadow(${s})`), ...blurs(o.ext?.effects)];
    if (f.length) css.filter = f.join(' ');
    return out;
  }
  const alpha = o.opacity ?? 1, box = { x: 0, y: 0, w: el.w, h: el.h };
  if (el.rule) { css.background = colour(o.stroke, alpha); if (o.cap === 'round') css['border-radius'] = px(o.strokeWidth / 2); return out; }
  if (el.art) return { ...out, drawn: true };
  const s = hasStroke(o) ? o.strokeWidth : 0, grow = s * (o.strokeAlign === 'inside' ? 0 : o.strokeAlign === 'outside' ? 1 : 0.5);
  Object.assign(out, { x: el.x - grow, y: el.y - grow, w: el.w + grow * 2, h: el.h + grow * 2, edge: s });
  if (s) css.border = `${px(s)} solid ${colour(o.stroke, alpha)}`;
  if (solid(o.fill)) { if (o.fill !== 'none') css.background = colour(o.fill, alpha); }
  else {
    // A background is laid out inside the border and repeats under it.
    const inner = { x: el.shape.x - grow + s, y: el.shape.y - grow + s, w: out.w - 2 * s, h: out.h - 2 * s };
    const g = gradientCss(o.fill, inner, alpha);
    if (g) css.background = `${g}${s ? ' no-repeat' : ''}`;
    else out.drawn = true;
  }
  const { r } = el.shape;
  if (r === 'ellipse') css['border-radius'] = '50%';
  else if (r.some((v) => v > 0)) { const v = r.map((q) => px(q > 0 ? q + grow : 0)); css['border-radius'] = v.every((q) => q === v[0]) ? v[0] : v.join(' '); }
  const sh = shadows(o.ext?.effects), bl = blurs(o.ext?.effects);
  if (sh.length) css['box-shadow'] = sh.join(', ');
  if (bl.length) css.filter = bl.join(' ');
  if (o.blend && o.blend !== 'normal') css['mix-blend-mode'] = o.blend;
  return out;
}

// ---------- what a thing is ----------

export const KINDS = [
  ['box', 'Box'], ['header', 'Header'], ['menu', 'Menu'], ['section', 'Section'], ['footer', 'Footer'], ['heading', 'Heading'], ['paragraph', 'Paragraph'],
  ['text', 'Text'], ['link', 'Link'], ['button', 'Button'], ['picture', 'Picture'], ['field', 'Form Field'], ['page', 'Page Background'],
];
export const KIND_NAME = Object.fromEntries(KINDS);

// What an element most likely is, from how it is drawn. page: { width, height, screen, body (the type size most used) }
export function guess(el, page) {
  if (el.web?.as) return el.web.as;
  const kids = el.children || el.items || [];
  if (el.kind === 'picture') return 'picture';
  if (el.kind === 'text') {
    const words = el.objs[0].text.content.trim(), n = words.split(/\s+/).length;
    if (el.parent && /^(header|menu|footer)$/.test(guess(el.parent, page)) && n <= 4) return /^[^\p{L}\p{N}]/u.test(words) ? 'text' : 'link';
    if (el.size >= Math.max(22, page.body * 1.4)) return 'heading';
    return n > 8 || el.type.lines.length > 1 ? 'paragraph' : 'text';
  }
  const texts = kids.filter((k) => k.kind === 'text'), across = el.w >= page.width * 0.96;
  if (el.kind === 'box' && el.h >= 20 && el.h <= 80 && el.w <= 360 && texts.length === 1 && kids.length <= 2 && texts[0].type.lines.length === 1 && texts[0].objs[0].text.content.trim().split(/\s+/).length <= 5) return 'button';
  if (el.rule) return 'rule';
  if (across && kids.length && el.y <= 2 && el.h <= Math.max(160, page.screen * 0.2)) return 'header';
  if (across && kids.length && el.y > page.screen * 0.5 && el.y + el.h >= page.height - 2) return 'footer';
  if (across && kids.length) return 'section';
  if (el.kind === 'group' && texts.length >= 3 && texts.length === kids.length && kids.every((k) => k.h < 60)) return 'menu';
  return el.kind === 'group' ? 'group' : 'box';
}
