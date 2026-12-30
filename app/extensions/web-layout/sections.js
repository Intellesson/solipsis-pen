// Properties: what the selection is on the page (Web), and the size worked on
// when nothing is selected (Size).

import { ed } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { isWeb, picked, setPicked, twinsOf, setSize, screenOf, unitsOn, boardOf } from './layout.js';
import { elementsOf, guess, KINDS, KIND_NAME } from './read.js';
import { nest, pinOf } from './fit.js';

const PIN = [
  ['left', 'Pin Left', 'M3 2.5v11M5.5 5.5h7v5h-7z'], ['center', 'Pin Center', 'M8 2v2.5M8 11.5V14M4 5.5h8v5H4z'],
  ['right', 'Pin Right', 'M13 2.5v11M3.5 5.5h7v5h-7z'], ['stretch', 'Stretch', 'M2.5 2.5v11M13.5 2.5v11M4.5 8h7M6.5 6L4.5 8l2 2M9.5 6l2 2-2 2'],
];

// What the first thing picked is and which way it is pinned, as it would go out.
function reading(p) {
  const board = boardOf(p.objs[0]);
  if (!board) return {};
  const els = elementsOf(unitsOn(board), board), open = (el) => { if (el.items) { el.children = nest(el.items.map(open)); el.leaf = true; for (const c of el.children) c.parent = el; } return el; };
  const all = [];
  (function walk(list) { for (const el of list) { all.push(el); walk(el.children); } })(nest(els.map(open)));
  const el = (p.group && all.find((k) => k.group === p.group)) || all.find((k) => k.objs.includes(p.objs[0]));
  if (!el) return {};
  const texts = all.filter((k) => k.kind === 'text').map((k) => Math.round(k.size)).sort((a, b) => a - b);
  const home = el.parent;
  return {
    as: guess({ ...el, web: null }, { width: board.width, height: board.height, screen: screenOf(board), body: texts[Math.floor(texts.length / 2)] || 16 }),
    pin: pinOf({ ...el, pin: undefined }, home ? { x: home.x, w: home.w } : { x: 0, w: board.width }),
  };
}

export function addSections(api) {
  let web = null, size = null;
  api.properties.add({
    id: 'web', title: 'Web',
    when: (kind, objs) => isWeb() && objs.length > 0 && kind !== 'artboard',
    mount(body) {
      body.innerHTML = `<div class="wl-row"><select data-k="as" aria-label="What it is"></select><span class="wl-pins">${PIN.map(([id, name, d]) => `<button class="ic" type="button" data-pin="${id}" title="${name}"><svg viewBox="0 0 16 16"><path d="${d}"/></svg></button>`).join('')}</span></div>
        <label class="wl-check"><input type="checkbox" data-k="fixed"> Stays While Scrolling</label>
        <label class="wl-check"><input type="checkbox" data-k="linked"> Linked</label>`;
      web = body;
      const as = body.querySelector('[data-k="as"]');
      as.append(new Option('', ''), ...KINDS.map(([v, t]) => new Option(t, v)));
      as.addEventListener('change', () => { setPicked({ as: as.value || undefined }); as.blur(); });
      for (const b of body.querySelectorAll('[data-pin]')) b.addEventListener('click', () => setPicked({ pin: picked()[0]?.web.pin === b.dataset.pin ? undefined : b.dataset.pin }));
      body.querySelector('[data-k="fixed"]').addEventListener('change', (e) => setPicked({ fixed: e.target.checked || undefined }));
      body.querySelector('[data-k="linked"]').addEventListener('change', (e) => linked(e.target.checked));
    },
    render() {
      const list = picked(), p = list[0];
      if (!web || !p) return;
      const auto = reading(p), as = web.querySelector('[data-k="as"]');
      as.options[0].text = auto.as ? `Auto (${KIND_NAME[auto.as] || (auto.as === 'rule' ? 'Line' : 'Group')})` : 'Auto';
      as.value = p.web.as || '';
      for (const b of web.querySelectorAll('[data-pin]')) {
        b.classList.toggle('active', p.web.pin === b.dataset.pin);
        b.classList.toggle('auto', !p.web.pin && auto.pin === b.dataset.pin);
      }
      web.querySelector('[data-k="fixed"]').checked = !!p.web.fixed;
      const link = web.querySelector('[data-k="linked"]'), has = twinsOf(list.flatMap((k) => k.objs)).length > 0;
      link.disabled = !has;
      link.checked = has && !list.some((k) => k.objs.some((o) => o.ext?.web?.own));
    },
  });
  // Each object keeps its own look, whether alone or in a group.
  async function linked(on) {
    const { checkpoint, changed } = await import('/js/editor.js'), { setWeb } = await import('./sync.js');
    checkpoint();
    for (const p of picked()) for (const o of p.objs) setWeb(o, { own: on ? undefined : true });
    changed();
  }
  api.properties.add({
    id: 'web-size', title: 'Size',
    when: (kind) => isWeb() && (kind === 'none' || kind === 'artboard'),
    mount(body) {
      body.innerHTML = '<div class="wl-row"><input data-k="name" aria-label="Name" spellcheck="false"></div><div class="wl-row"><label>Screen height <input data-k="screen" type="number" min="1" max="16383"></label></div>';
      size = body;
      const name = body.querySelector('[data-k="name"]'), screen = body.querySelector('[data-k="screen"]');
      name.addEventListener('change', () => name.value.trim() && setSize(activeBoard(ed.doc), { name: name.value.trim() }));
      screen.addEventListener('change', () => Number(screen.value) > 0 && setSize(activeBoard(ed.doc), { screen: Number(screen.value) }));
      for (const el of [name, screen]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
    },
    render() {
      if (!size) return;
      const b = activeBoard(ed.doc);
      for (const [k, v] of [['name', b.name], ['screen', Math.round(screenOf(b))]]) { const el = size.querySelector(`[data-k="${k}"]`); if (document.activeElement !== el) el.value = v; }
    },
  });
}
