// Laser Materials: where the layers' numbers come from. A material is { id, name,
// cuts: { <purpose>: { speed, power, passes, … } } }, the user's, kept on this
// computer; the document has a copy of the one it uses. Another extension can
// add its own with addMaterial(api, material).

import { registry } from '/js/registry.js';
import { ed, checkpoint, changed, flash } from '/js/editor.js';
import { confirm } from '/js/dialog.js';
import { addSource, useSource, purposes, cutFields, cleanCut, plainName, load, store, make, control, show, coloursIn } from '/ext/lasercutting/index.js';

const KEY = 'laser-material', KEYS = ['speed', 'power', 'passes'];
const added = registry('laser materials');
export const addMaterial = (api, m) => added.add(m.id, m, api.id);

const cut = (speed, power, passes = 1) => ({ speed, power, passes });
// Somewhere to start from with a small diode laser. Nobody has tried them.
const SUPPLIED = [
  { id: 'card', name: 'Card 1 mm (untested)', cuts: { engrave: cut(100, 15), score: cut(50, 15), cut: cut(15, 60) } },
  { id: 'ply-3', name: 'Plywood 3 mm (untested)', cuts: { engrave: cut(80, 30), score: cut(40, 30), cut: cut(5, 100, 2) } },
  { id: 'acrylic-3', name: 'Dark Acrylic 3 mm (untested)', cuts: { engrave: cut(80, 25), score: cut(40, 30), cut: cut(4, 100, 3) } },
  { id: 'leather-2', name: 'Leather 2 mm (untested)', cuts: { engrave: cut(80, 20), score: cut(40, 20), cut: cut(8, 90, 2) } },
];

const clean = (m) => {
  const id = String(m?.id || '');
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(id)) return undefined;
  const cuts = {};
  for (const [p, v] of Object.entries(m.cuts || {}).slice(0, 20)) if (/^[a-z][a-z0-9-]{0,30}$/.test(p)) cuts[p] = cleanCut(v);
  return { id, name: plainName(m.name, 'Material'), cuts };
};
const saved = () => { const v = load('materials', null); return v?.list ? { last: v.last, list: v.list.map(clean).filter(Boolean) } : { last: 'ply-3', list: SUPPLIED }; };
const keep = (fn) => { const all = structuredClone(saved()); fn(all); store('materials', all); };
const mine = () => saved().list;
const all = () => [...mine(), ...added.values().map(clean).filter((m) => m && !mine().some((x) => x.id === m.id))];
const inDoc = (doc) => doc.ext?.[KEY];
// The document's own copy counts, and is listed when this computer hasn't got it.
const list = () => { const d = inDoc(ed.doc), l = all(); return d && !l.some((m) => m.id === d.id) ? [...l, d] : l; };
const usual = () => all().find((m) => m.id === saved().last) || all()[0] || null;
const now = (doc = ed.doc) => inDoc(doc) || usual();
const put = (doc, m) => { doc.ext = { ...doc.ext, [KEY]: structuredClone(m) }; };

const source = {
  id: 'material', name: 'Material',
  list: () => list().map(({ id, name }) => ({ id, name })),
  current: (doc) => now(doc)?.id || '',
  use(doc, id) { const m = list().find((x) => x.id === id); if (!m) return; put(doc, m); keep((a) => { a.last = id; }); },
  values: (doc, purpose) => now(doc)?.cuts[purpose] || {},
  start(doc) { const m = usual(); if (m) put(doc, m); },
};

// Changes the material in use, here and in the user's list.
function edit(fn) {
  const m = structuredClone(now());
  if (!m) return;
  fn(m);
  const c = clean(m);
  checkpoint();
  put(ed.doc, c);
  keep((a) => { const i = a.list.findIndex((x) => x.id === c.id); if (i < 0) a.list.push(c); else a.list[i] = c; a.last = c.id; });
  changed();
}
function add(from) {
  const m = { id: `m-${Date.now().toString(36)}`, name: from ? `${from.name.replace(/ \(untested\)$/, '')} copy` : 'New Material', cuts: structuredClone(from?.cuts || SUPPLIED[1].cuts) };
  keep((a) => { a.list.push(m); });
  useSource('material', m.id);
}

const ICON = '<path d="M12 4l9 4.500-9 4.500-9-4.500zM3 12.500L12 17l9-4.500M3 16.500L12 21l9-4.500"/>';

export function activate(api) {
  api.css('materials.css');
  api.doc.extend(KEY, clean);
  addSource(api, source);
  let ui = null;

  // What the layers for each purpose are set to by hand, kept in the material.
  async function takeFromLayers() {
    const { stateOf } = await import('/ext/laser-colour-layers/layers.js').catch(() => ({}));
    if (!stateOf) { flash('Colour Layers is turned off.'); return; }
    const { list: layers, used } = stateOf(ed.doc, coloursIn(ed.doc)), taken = layers.filter((l) => used.has(l.color) && Object.keys(l.own).length);
    if (!taken.length) { flash('No layer has numbers of its own.'); return; }
    edit((m) => { for (const l of taken) m.cuts[l.purpose] = { ...m.cuts[l.purpose], ...l.own }; });
  }

  api.panels.add({
    id: 'laser-materials', name: 'Materials', label: 'Ma&terials', icon: ICON, group: 'layers',
    mount(el) {
      const sel = make('select', { title: 'Material' }), name = make('input', { type: 'text', maxLength: 60, title: 'Name', spellcheck: false }), table = make('div', { className: 'lzm-table' });
      sel.addEventListener('change', () => useSource('material', sel.value));
      name.addEventListener('change', () => edit((m) => { m.name = name.value; }));
      name.style.flex = '1';
      name.style.minWidth = '0';
      el.append(make('div', { className: 'lz-top' }, sel), make('div', { className: 'lz-top' }, name), table);
      ui = { sel, name, table, key: '', cells: [] };
      this.render();
    },
    render() {
      if (!ui) return;
      const m = now(), l = list();
      ui.sel.replaceChildren(...l.map((x) => new Option(x.name, x.id)));
      ui.sel.value = m?.id || '';
      if (document.activeElement !== ui.name) ui.name.value = m?.name || '';
      const fields = KEYS.map((k) => cutFields.get(k)).filter(Boolean), rows = purposes.values(), key = JSON.stringify([fields.map((f) => f.key), rows.map((p) => p.id)]);
      if (key !== ui.key) {
        ui.key = key;
        ui.cells = [];
        ui.table.replaceChildren(make('span'), ...fields.map((f) => make('span', { className: 'lzm-head', textContent: f.label, title: f.unit || '' })), ...rows.flatMap((p) => [
          make('span', { textContent: p.name }),
          ...fields.map((f) => { const c = control(f, (v) => edit((x) => { x.cuts[p.id] = { ...x.cuts[p.id], [f.key]: v === null ? undefined : v }; })); ui.cells.push([p.id, f, c]); return c; }),
        ]));
      }
      for (const [p, f, c] of ui.cells) { show(c, f, m?.cuts[p]?.[f.key]); c.disabled = !m; }
    },
    menu: () => [
      ['New Material', () => add(null)],
      ['Duplicate Material', now() ? () => add(now()) : null],
      ['Delete Material', mine().length > 1 && now() && mine().some((m) => m.id === now().id) ? async () => {
        const m = now();
        if (!await confirm(`Delete ${m.name}?`, { ok: 'Delete' })) return;
        keep((a) => { a.list = a.list.filter((x) => x.id !== m.id); });
        useSource('material', mine()[0].id);
      } : null],
      null,
      ['Take From Layers', takeFromLayers],
    ],
  });
  api.onDispose(() => { ui = null; });
}
