// The window the libraries show themselves in (extensions-library.js,
// tools-library.js, and the Themes extension's library.js): search, filters, cards in the colours of Core, Custom and
// Modded, and a count. What is listed and what a card does is theirs. Each has
// the others' names beside its own, to go straight there.

import { commands } from './registry.js';
import { agentOff } from './library-state.js';

export const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const LIBRARIES = [['extensions.library', 'Extensions Library'], ['tools.library', 'Tools Library'], ['themes.library', 'Themes Library'], ['extensions.get', 'Verified Extensions']];
let current = null;   // the window that is open
export const words = (s) => String(s || '').toLowerCase();

// c: { id, core, modded, off, picture (an element), name, tags [[text, class]],
// description, features, error, needs, note, fixed (no switching it),
// inUse (one of a kind in use at a time: Use in place of the switch),
// act ([label, fn or null], a button of its own in place of the switch), kind (in place of Core or Custom),
// buttons ([[label, fn]], more of them), about (what it is for, in its corner),
// by (who made it, under its name),
// toggle(), back() (Back to Original, when modded), focus(), open() }.
export function makeCard(c) {
  const card = el('article', `lib-card ${c.core ? 'lib-core' : 'lib-custom'}${c.modded ? ' lib-modded' : ''}${c.off ? ' lib-off' : ''}${c.inUse ? ' lib-in-use' : ''}`);
  card.dataset.id = c.id;
  const head = el('div', 'lib-head'), title = el('div', 'lib-title'), tags = el('div', 'lib-tags');
  title.append(el('h3', '', c.name));
  if (c.by) title.append(el('p', 'lib-by', c.by));
  tags.append(el('span', 'lib-tag lib-kind', c.kind || (c.core ? 'Core' : 'Custom')));
  if (c.modded) tags.append(el('span', 'lib-tag lib-kind', 'Modded'));
  for (const [text, cls] of c.tags || []) tags.append(el('span', `lib-tag${cls ? ` ${cls}` : ''}`, text));
  title.append(tags);
  c.picture.classList.add('lib-icon');
  head.append(c.picture, title);
  if (c.about) head.append(el('span', 'lib-tag lib-about', c.about));

  const body = el('div', 'lib-body');
  if (c.description) body.append(el('p', 'lib-desc', c.description));
  if (c.features?.length) {
    const ul = el('ul', 'lib-features');
    for (const f of c.features) ul.append(el('li', '', f));
    body.append(ul);
  }
  if (c.error) body.append(el('p', 'lib-error', c.error));
  if (c.needs) body.append(el('p', 'lib-needs', c.needs));

  const foot = el('div', 'lib-foot');
  if (c.act) {
    const act = el('button', 'lib-use', c.act[0]);
    act.type = 'button';
    act.disabled = !c.act[1];
    act.addEventListener('click', () => c.act[1](act));
    foot.append(act);
  } else if (c.inUse === undefined) {
    const sw = el('label', `lib-switch${c.fixed ? ' lib-fixed' : ''}`), box = el('input');
    box.type = 'checkbox';
    box.checked = !c.off;
    box.disabled = !!c.fixed;
    sw.append(box, el('span', 'lib-slider'), el('span', 'lib-state', c.off ? 'Off' : 'On'));
    box.addEventListener('change', () => { box.checked = !c.off; c.toggle(); });
    foot.append(sw);
  } else {
    const use = el('button', 'lib-use', c.inUse ? 'In Use' : 'Use');
    use.type = 'button';
    use.disabled = c.inUse;
    use.addEventListener('click', c.toggle);
    foot.append(use);
  }
  foot.append(el('span', 'lib-version', c.note || ''));
  const button = (cls, label, fn) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    foot.append(b);
  };
  for (const [label, fn] of c.buttons || []) button('lib-more', label, fn);
  if (c.modded) button('lib-back', 'Back to Original', c.back);
  if (c.focus && !agentOff()) button('lib-focus', 'Agent Focus', c.focus);

  card.append(head, body, foot);
  // Clicking the card (not its switch or buttons) opens what it is about.
  if (!c.off && c.open) {
    card.classList.add('lib-openable');
    card.addEventListener('click', (ev) => { if (!ev.target.closest('.lib-switch, .lib-foot button')) c.open(); });
  }
  return card;
}

// o: { command (its own, of LIBRARIES), placeholder, none, filters [[key, label]], load() -> entries,
// add ([label, fn], a button beside the filters), groups(entry) (what it is for: the headings it goes
// under, the first of them on the page and all in the menu of them; none, no headings), beside(heading, all) ([label, fn], a button by a heading, or null), passes(entry, filter), text(entry) (what searching looks in), card(entry,
// all), count(all), closed() }; state: { query, filter, group } to begin with.
// Returns { search, filter, group, close(), refresh() }.
export function openWindow(o, state = {}) {
  current?.close();
  const dlg = el('dialog', 'lib'), top = el('div', 'lib-top');
  const search = el('input', 'lib-search');
  search.type = 'search';
  search.placeholder = o.placeholder;
  search.value = state.query || '';
  const grid = el('div', 'lib-grid'), count = el('div', 'lib-count'), chips = el('div', 'lib-filters'), pick = el('select', 'lib-group'), jumps = el('nav', 'lib-jumps');
  pick.title = 'What it is for';
  let all = [], loaded = false, gone = false;
  const win = {
    search, group: state.group || '', filter: o.filters.some(([k]) => k === state.filter) ? state.filter : 'all',
    // Tidies up at once: a window in the background may hold the dialog's close
    // event back, which left the library unable to open again.
    close() {
      if (gone) return;
      gone = true;
      if (current === win) current = null;
      dlg.close();
      dlg.remove();
      o.closed?.();
    },
    async refresh() { all = await o.load(); loaded = true; if (!gone) draw(); },
  };
  // The headings by name under the top bar, to go straight to one. The one
  // the list has reached is lit; near its end one gone to may not reach the
  // top, so it stays lit until the list is scrolled on.
  let went = null;   // { name, top }
  const headings = () => [...grid.querySelectorAll('.lib-heading')];   // each by its data-name
  const heading = (name) => {
    const h = el('h3', 'lib-heading', name), extra = o.beside?.(name, all);
    h.dataset.name = name;
    if (extra) {
      const b = el('button', 'lib-more', extra[0]);
      b.type = 'button';
      b.addEventListener('click', extra[1]);
      h.append(b);
    }
    return h;
  };
  const light = () => {
    if (went && Math.abs(grid.scrollTop - went.top) > 1) went = null;
    const top = grid.getBoundingClientRect().top + 24, all = headings();
    const at = went?.name ?? (all.filter((h) => h.getBoundingClientRect().top <= top).pop() || all[0])?.dataset.name;
    for (const b of jumps.children) b.classList.toggle('active', b.textContent === at);
  };
  const jump = (name) => {
    if (win.group) { win.group = ''; draw(); }
    const h = headings().find((x) => x.dataset.name === name);
    if (!h) return;
    grid.scrollTop += h.getBoundingClientRect().top - grid.getBoundingClientRect().top - 12;
    went = { name, top: grid.scrollTop };
    light();
  };
  const listJumps = (left) => {
    const names = [...new Set(all.map((e) => o.groups(e)[0]))].sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b));
    jumps.replaceChildren(...names.map((name) => {
      const b = el('button', 'lib-chip', name);
      b.type = 'button';
      b.disabled = !left.has(name);
      b.addEventListener('click', () => jump(name));
      return b;
    }));
  };
  const draw = () => {
    const q = words(search.value).trim().split(/\s+/).filter(Boolean), at = grid.scrollTop;
    if (o.groups) {
      const names = [...new Set(all.flatMap(o.groups))].sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b));
      if (loaded && !names.includes(win.group)) win.group = '';
      pick.replaceChildren(new Option('Everything', ''), ...names.map((n) => new Option(n, n)));
      pick.value = win.group;
    }
    const found = all.filter((e) => o.passes(e, win.filter) && q.every((w) => words(o.text(e)).includes(w)));
    const shown = found.filter((e) => !o.groups || !win.group || o.groups(e).includes(win.group));
    if (o.groups) {
      const under = new Map();
      for (const e of shown) { const g = win.group || o.groups(e)[0]; if (!under.has(g)) under.set(g, []); under.get(g).push(e); }
      grid.replaceChildren(...[...pick.options].filter((x) => under.has(x.value)).flatMap((x) => [heading(x.value), ...under.get(x.value).map((e) => o.card(e, all))]));
    } else grid.replaceChildren(...shown.map((e) => o.card(e, all)));
    if (!shown.length && loaded) grid.append(el('p', 'lib-none', o.none));
    grid.scrollTop = at;
    if (o.groups) { listJumps(new Set(found.map((e) => o.groups(e)[0]))); light(); }
    count.textContent = loaded ? o.count(all) : '';
  };
  for (const [key, label] of o.filters) {
    const b = el('button', key === win.filter ? 'lib-chip active' : 'lib-chip', label);
    b.type = 'button';
    b.dataset.k = key;
    b.addEventListener('click', () => {
      win.filter = key;
      for (const x of chips.querySelectorAll('.lib-chip')) x.classList.toggle('active', x.dataset.k === key);
      grid.scrollTop = 0;
      draw();
    });
    chips.append(b);
  }
  if (o.groups) {
    pick.addEventListener('change', () => { win.group = pick.value; grid.scrollTop = 0; draw(); });
    chips.prepend(pick);
  }
  const x = el('button', 'lib-close', '×');
  x.type = 'button';
  x.title = 'Close';
  x.addEventListener('click', win.close);
  const names = el('div', 'lib-names');
  for (const [command, name] of LIBRARIES) {
    if (command === o.command) { names.append(el('h2', '', name)); continue; }
    if (!commands.has(command)) continue;   // its extension is off
    const b = el('button', 'lib-other', name);
    b.type = 'button';
    b.addEventListener('click', () => { win.close(); import('./commands.js').then((m) => m.run(command)); });
    names.append(b);
  }
  top.append(names, search, chips);
  if (o.add) {
    const b = el('button', 'lib-add', o.add[0]);
    b.type = 'button';
    b.addEventListener('click', o.add[1]);
    top.append(b);
  }
  top.append(x);
  dlg.append(top, ...(o.groups ? [jumps] : []), grid, count);
  if (o.groups) grid.addEventListener('scroll', light);
  document.body.append(dlg);

  search.addEventListener('input', () => { grid.scrollTop = 0; draw(); });
  dlg.addEventListener('keydown', (e) => {
    // Typing anywhere searches.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT)$/.test(document.activeElement?.tagName)) search.focus();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) win.close(); });   // the backdrop
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); win.close(); });   // Esc
  dlg.addEventListener('close', win.close);
  current = win;
  dlg.showModal();
  search.focus();
  win.refresh();
  return win;
}
