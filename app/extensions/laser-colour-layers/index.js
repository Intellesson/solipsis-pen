// Colour Layers: which shape gets which cut, by its colour (layers.js), the
// Cuts panel to set them in (panel.js), and laser_layers for agents.

import { findObject, eachObject } from '/js/doc.js';
import { addSorter, addQuickAction, isLaser, cutModes, purposes, sources, useSource, fieldsFor, cleanValue } from '/ext/lasercutting/index.js';
import { KEY, clean, sorter, stateOf, edit, setMode, lineOf, setups, setupOf, firstSetup, saveSetup, useSetup, makeFirst, repaint, colourName } from './layers.js';
import { mount, render, menu, unmount, saveAs, otherColours, reorder } from './panel.js';

const ICON = '<path d="M4 4h4v4H4zM4 10h4v4H4zM4 16h4v4H4zM11 6h9M11 12h6M11 18h9"/>';

export function activate(api) {
  const { ed, checkpoint, changed } = api.editor;
  api.css('cuts.css');
  api.doc.extend(KEY, clean);
  addSorter(api, sorter);
  api.panels.add({ id: 'laser-cuts', name: 'Cuts', label: 'C&uts', icon: ICON, group: 'layers', mount, render, menu });
  addQuickAction(api, { id: 'cuts', label: 'Cuts', command: 'window.laser-cuts' });
  api.commands.add('laser.save-setup', saveAs, { label: '&Save Setup…', menu: 'E&xtensions/&Lasercutting', dialog: true });
  api.commands.add('laser.other-colours', otherColours, { label: '&Other Colours…', menu: 'E&xtensions/&Lasercutting', dialog: true });
  api.onDispose(unmount);

  // ---------- agents ----------

  // A layer by its colour or name; named: names given in the same call.
  const colourIn = (v, named = []) => {
    const c = String(v || '').trim().toLowerCase();
    if (/^(#[0-9a-f]{6}|picture)$/.test(c)) return c;
    const fresh = named.find(([, w]) => String(w.name || '').trim().toLowerCase() === c);
    if (fresh) return fresh[0];
    const l = stateOf().list.find((x) => (x.name || colourName(x.color)).toLowerCase() === c);
    if (!l) throw new Error(`"${v}" is no layer: give its colour (#rrggbb, or "picture") or its name.`);
    return l.color;
  };
  const objectsOf = (ids) => ids.flatMap((s) => {
    const id = api.agent.names.long(s), f = findObject(ed.doc, id);
    if (f) return [f.obj];
    const members = [...eachObject(ed.doc)].filter(([o]) => o.groups?.includes(id)).map(([o]) => o);
    if (!members.length) throw new Error(`Nothing is called ${s}. Call get_document for the current names.`);
    return members;
  });
  const need = (reg, v, what) => { if (!reg.has(v)) throw new Error(`${what} must be one of ${reg.ids().join(', ')}.`); return v; };

  function set(l, w) {
    if (w.name !== undefined) l.name = String(w.name);
    if (w.mode !== undefined) setMode(l, need(cutModes, w.mode, 'mode'));
    if (w.purpose !== undefined) l.purpose = need(purposes, w.purpose, 'purpose');
    if (w.output !== undefined) l.output = !!w.output;
    for (const [k, v] of Object.entries(w.settings || {})) {
      if (v === null) { delete l.own[k]; continue; }
      const f = fieldsFor(l.mode).find((x) => x.key === k);
      if (!f) throw new Error(`${l.mode} has no setting called ${k}; it has ${fieldsFor(l.mode).map((x) => x.key).join(', ')}.`);
      const got = cleanValue(f, v);
      if (got === undefined) throw new Error(`${k} can't be ${JSON.stringify(v)}${f.options ? `: one of ${f.options.map(([o]) => o).join(', ')}` : ''}.`);
      l.own[k] = got;
    }
  }
  const report = () => {
    const s = stateOf(), used = s.list.filter((l) => s.used.has(l.color)), rest = s.list.filter((l) => !s.used.has(l.color));
    return [
      `Setup: ${s.setup || 'none'} (setups: ${setups().map((x) => `${x.name}${x.id === firstSetup().id ? ', used for new jobs' : ''}`).join('; ')}). Colours without a layer: ${s.other.purpose}, ${s.other.mode}.`,
      ...sources.values().map((x) => `${x.name}: ${x.list().find((k) => k.id === x.current(ed.doc))?.name || 'none'} (${x.list().map((k) => `${k.id} = ${k.name}`).join('; ')}).`),
      'Layers in the artwork, in burning order:', ...(used.length ? used.map((l) => `  ${lineOf(l)}`) : ['  none']),
      ...(rest.length ? ['Set up but not in the artwork:', ...rest.map((l) => `  ${lineOf(l)}`)] : []),
      `Modes: ${cutModes.values().map((m) => `${m.id} (${fieldsFor(m.id).map((f) => `${f.key}${f.unit ? ` ${f.unit}` : ''}${f.options ? ` ${f.options.map(([o]) => o).join('|')}` : ''}`).join(', ')})`).join('; ')}. Purposes: ${purposes.ids().join(', ')}.`,
    ].join('\n');
  };

  api.agent.tool({
    name: 'laser_layers',
    kind: 'edit',
    description: 'The cut layers of a lasercutting document: one per colour, burned in order. With nothing given it lists them, the setups, the material, the modes and their settings. Everything given is done in one call, in this order: setup (starts from a saved setup), source (e.g. { "material": "<id>" }, which gives every layer its numbers by its purpose), assign (puts objects on layers by recolouring them), layers (changes any number of layers), other (what colours without a layer do), order (the burning order: engrave first, cut the outside last), save_as (keeps the result as a setup; use_for_new makes new jobs start with it). Prefer setting a layer\'s purpose and letting the material give the numbers; use settings to override them, null to go back to the material\'s.',
    input_schema: {
      type: 'object',
      properties: {
        setup: { type: 'string', description: 'A saved setup, by name.' },
        source: { type: 'object', description: 'Source id to choice, e.g. { "material": "ply-3" }.' },
        assign: { type: 'array', items: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, description: 'Objects or groups (o12, g3).' }, color: { type: 'string', description: 'The layer: #rrggbb or its name.' } }, required: ['ids', 'color'] } },
        layers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              color: { type: 'string', description: '#rrggbb, "picture", or the layer\'s name.' }, name: { type: 'string' }, purpose: { type: 'string', description: 'engrave, score or cut.' },
              mode: { type: 'string', description: 'line, fill, offset-fill, image…' }, output: { type: 'boolean' }, settings: { type: 'object', description: '{ speed, power, passes, interval… }; null clears one.' },
            },
            required: ['color'],
          },
        },
        other: { type: 'object', properties: { purpose: { type: 'string' }, mode: { type: 'string' } } },
        order: { type: 'array', items: { type: 'string' }, description: 'Layers in burning order; ones left out follow as they are.' },
        save_as: { type: 'string' },
        use_for_new: { type: 'boolean' },
      },
    },
    label: (i) => (i && Object.keys(i).length ? 'Organise the cut layers' : 'Look at the cut layers'),
    run(i = {}) {
      if (!isLaser()) throw new Error('This document is not in the Lasercutting medium. run_command mode.lasercutting makes it one.');
      // All of it is checked first, so that nothing is left half done.
      const setup = i.setup === undefined ? null : setupOf(i.setup);
      if (setup === undefined) throw new Error(`There is no setup called ${i.setup}.`);
      const chosen = Object.entries(i.source || {}).map(([id, v]) => {
        const s = sources.get(id), it = s?.list().find((k) => k.id === v || k.name.toLowerCase() === String(v).toLowerCase());
        if (!it) throw new Error(s ? `${s.name} has no "${v}".` : `There is no source called ${id}; there is ${sources.ids().join(', ')}.`);
        return [id, it.id];
      });
      const wants = (i.layers || []).map((w) => [colourIn(w.color), w]), order = (i.order || []).map((c) => colourIn(c, wants));
      const moves = (i.assign || []).map((a) => [objectsOf(a.ids), colourIn(a.color, wants)]);
      if (moves.some(([, c]) => c === 'picture')) throw new Error('Only pictures are on the picture layer.');
      const other = i.other && { ...stateOf().other, ...(i.other.purpose && { purpose: need(purposes, i.other.purpose, 'purpose') }), ...(i.other.mode && { mode: need(cutModes, i.other.mode, 'mode') }) };
      const apply = (s) => {
        for (const c of [...wants.map(([x]) => x), ...order, ...moves.map(([, x]) => x)]) if (!s.list.some((l) => l.color === c)) s.list.push({ color: c, name: '', ...s.other, output: true, own: {} });
        for (const [c, w] of wants) set(s.list.find((l) => l.color === c), w);
        if (other) s.other = other;
        if (order.length) { const rest = s.list.filter((l) => !order.includes(l.color)); s.list = [...order.map((c) => s.list.find((l) => l.color === c)), ...rest]; }
      };
      if (wants.length || order.length || other) apply(setup ? structuredClone(setup) : structuredClone(stateOf()));

      if (setup) useSetup(setup);
      for (const [id, v] of chosen) useSource(id, v);
      if (wants.length || order.length || other || moves.length) edit(apply);
      if (moves.length) { checkpoint(); for (const [objs, c] of moves) repaint(objs, c); changed(); }
      if (i.save_as) saveSetup(i.save_as, !!i.use_for_new);
      else if (i.use_for_new) { const s = setupOf(stateOf().setup); if (s) makeFirst(s.id); }
      return report();
    },
  });
}
export { reorder };
