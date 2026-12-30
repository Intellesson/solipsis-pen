// The stylesheet and the list a Web Layout exports, from what read.js made of
// the document. No DOM (test/web-layout.mjs).
//
// page: { name, background, sizes: [{ name, width, screen, height, picture }], narrowest
//         first, things: [thing] (every one, those in it after it) }
// thing: { name, as, words?, parent, order, pin, fixed, picture: bool,
//          at: [per size, or null where it isn't: { x, y, w, h, edge (border
//          width), order, css: { property: value }, image? (a file) }],
//          spans?: [{ name, words, at: [css per size] }] }

import { onFoot } from './fit.js';

export const num = (v) => { const n = Math.round(v * 100) / 100; return String(Object.is(n, -0) ? 0 : n); };
export const px = (v) => (Math.abs(v) < 0.005 ? '0' : `${num(v)}px`);
const NONE = {
  display: 'block', left: 'auto', right: 'auto', top: 'auto', bottom: 'auto', width: 'auto', height: 'auto', background: 'none', border: 'none',
  'border-radius': '0', 'box-shadow': 'none', 'text-shadow': 'none', filter: 'none', opacity: '1', 'mix-blend-mode': 'normal', 'z-index': 'auto', content: 'normal', transform: 'none',
};

// Where a thing is at size i, from what it is in.
function place(t, i, page) {
  const a = t.at[i], home = t.fixed ? null : t.parent?.at[i], size = page.sizes[i];
  const wide = home ? home.w - 2 * home.edge : size.width, x = a.x - (home ? home.x + home.edge : 0), y = a.y - (home ? home.y + home.edge : 0);
  const out = { position: t.fixed ? 'fixed' : 'absolute' };
  const spare = wide - a.w;
  if (t.pin === 'right') out.right = px(wide - x - a.w);
  else if (t.pin === 'center') out.left = Math.abs(x - wide / 2) < 0.005 ? '50%' : `calc(50% ${x < wide / 2 ? '-' : '+'} ${px(Math.abs(x - wide / 2))})`;
  else out.left = px(x);
  out.width = t.pin === 'stretch' ? (Math.abs(spare) < 0.005 ? '100%' : `calc(100% ${spare < 0 ? '+' : '-'} ${px(Math.abs(spare))})`) : px(a.w);
  if (t.fixed && onFoot(a, size.screen)) out.bottom = px(size.screen - a.y - a.h);
  else out.top = px(y);
  if (!t.words) out.height = px(a.h);
  return out;
}

// { selector: { property: value } } at size i.
function rulesAt(page, i) {
  const out = new Map([['body', { 'min-height': px(page.sizes[i].height), ...(page.background[i] && { background: page.background[i] }) }]]);
  for (const t of page.things) {
    const a = t.at[i];
    if (!a) { out.set(`.${t.name}`, { display: 'none' }); continue; }
    out.set(`.${t.name}`, { ...place(t, i, page), ...(t.stack && { 'z-index': String(a.order) }), ...a.css });
    for (const s of t.spans || []) if (s.at[i]) out.set(`.${s.name}`, s.at[i]);
  }
  return out;
}

// Things that lie in another order at one size than at another need saying so.
function stacking(page) {
  const homes = new Map();
  for (const t of page.things) { const k = t.parent; if (!homes.has(k)) homes.set(k, []); homes.get(k).push(t); }
  for (const list of homes.values()) {
    const mixed = page.sizes.some((_, i) => { const there = list.filter((t) => t.at[i]).map((t) => t.at[i].order); return there.some((v, k) => k && v < there[k - 1]); });
    if (mixed) for (const t of list) t.stack = true;
  }
}

const block = (sel, props, pad = '') => `${pad}${sel} {\n${Object.entries(props).map(([k, v]) => `${pad}  ${k}: ${v};\n`).join('')}${pad}}\n`;

export function stylesheet(page) {
  stacking(page);
  const { sizes } = page;
  let out = `/* ${page.name.replace(/\*\//g, '')}: ${sizes.map((s) => `${s.name} ${s.width}px`).join(', ')}.\n   The narrowest size first; each @media block holds only what changes from that width up. */\n\n`;
  out += '*, *::before, *::after {\n  box-sizing: border-box;\n}\n\n';
  const now = new Map();
  sizes.forEach((s, i) => {
    let part = '';
    for (const [sel, want] of rulesAt(page, i)) {
      const had = now.get(sel), props = {};
      if (!had) Object.assign(props, sel === 'body' ? { position: 'relative', margin: '0', ...want } : want);
      else {
        // Hidden at this size: nothing else about it needs to change.
        const gone = want.display === 'none';
        for (const [k, v] of Object.entries(want)) if (had[k] !== v) props[k] = v;
        if (!gone) for (const k of Object.keys(had)) if (!(k in want)) { const v = NONE[k] ?? 'unset'; if (had[k] !== v) props[k] = v; }
      }
      now.set(sel, { ...had, ...props });
      if (Object.keys(props).length) part += `${block(sel, props, i ? '  ' : '')}${i ? '' : '\n'}`;
    }
    if (!i) out += part;
    else if (part) out += `/* ${s.name.replace(/\*\//g, '')} */\n@media (min-width: ${num(s.width)}px) {\n${part}}\n\n`;
  });
  return `${out.trimEnd()}\n`;
}

const WHAT = {
  box: 'box', header: 'header', menu: 'menu', section: 'section', footer: 'footer', heading: 'heading', paragraph: 'paragraph', text: 'text',
  button: 'button', link: 'link', picture: 'picture', field: 'form field', rule: 'dividing line', group: 'group',
};
const PINS = { left: 'keeps to the left', center: 'stays in the middle', right: 'keeps to the right', stretch: 'stretches with the width' };
const quote = (t) => `“${t.replace(/\s*\n\s*/g, ' / ')}”`;

// What a person, or an agent, builds the page from.
export function listing(page, { fonts = [], colours = [], notes = [] } = {}) {
  const { sizes } = page, line = (t) => {
    const depth = (k) => (k.parent ? 1 + depth(k.parent) : 0), pad = '  '.repeat(depth(t));
    const words = t.words ? [...new Set(t.at.filter(Boolean).map((a) => a.words ?? t.words))] : [];
    const facts = [t.level ? `heading ${t.level}` : WHAT[t.as] || t.as, ...words.map((w) => quote(w)), PINS[t.pin], ...(t.fixed ? ['stays in place while the page scrolls'] : [])];
    const files = [...new Set(t.at.filter((a) => a?.image).map((a) => a.image))];
    if (files.length) facts.push(files.map((f) => `\`${f}\``).join(', '));
    if (t.pattern) facts.push(t.pattern);
    let out = `${pad}- \`.${t.name}\`: ${facts.join('; ')}\n`;
    out += `${pad}  - ${sizes.map((s, i) => { const a = t.at[i]; return `${s.name}: ${a ? `${num(a.x)}, ${num(a.y)}, ${num(a.w)} × ${num(a.h)}` : 'not shown'}`; }).join('; ')}\n`;
    for (const s of t.spans || []) out += `${pad}  - \`.${s.name}\`: the words ${quote(s.words)}\n`;
    return out;
  };
  let out = `# ${page.name}\n\nOne web page, drawn at ${sizes.length === 1 ? 'one screen size' : `${sizes.length} screen sizes`}. This is the drawing measured, for building the page from; it isn't a built page.\n\n`;
  out += '- `layout.css`: exact places, sizes, spacing, colours, type, corners and shadows at every size. A place is measured from the thing it is in. Its class names are the ones below.\n- `images/`: the pictures and drawn artwork.\n- `sizes/`: a picture of the finished page at each size, to check against.\n\n';
  out += `## Sizes\n\n| Size | From width | Screen | Page height | Picture |\n| --- | --- | --- | --- | --- |\n${sizes.map((s, i) => `| ${s.name} | ${i ? `${num(s.width)}px` : `any, drawn at ${num(s.width)}px`} | ${num(s.width)} × ${num(s.screen)} | ${num(s.height)} | \`${s.picture}\` |`).join('\n')}\n\n`;
  out += 'Page heights follow from what is on the page; there is no fixed height.\n\n';
  out += `## What is on the page\n\nIn order from the back, each thing inside what holds it. The numbers are x, y, width × height in pixels from the top left of the page.\n\n${page.things.map(line).join('') || 'Nothing yet.\n'}`;
  if (fonts.length) out += `\n## Fonts\n\nNot included.\n\n${fonts.map((f) => `- ${f}`).join('\n')}\n`;
  if (colours.length) out += `\n## Colours\n\n${colours.map((c) => `- \`${c}\``).join('\n')}\n`;
  if (notes.length) out += `\n## Notes\n\n${notes.map((n) => `- ${n}`).join('\n')}\n`;
  return out;
}
