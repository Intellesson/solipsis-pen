// Laser Bed & Machines: the machine in use (machines.js), a panel for all of
// its settings, and its bed in Properties.

import { confirm } from '/js/dialog.js';
import { addMachines, addQuickAction, machineFields, machineNow, make, form } from '/ext/lasercutting/index.js';
import { machineList, currentMachine, setMachine, useMachine, newMachine, dropMachine, sheetToBed } from './machines.js';

export { currentMachine, setMachine, machineList, useMachine, sheetToBed };

const ICON = '<path d="M4 4h16v16H4zM4 10h16M10 8h4v4h-4zM12 14v3"/>';

function picker() {
  const sel = make('select', { title: 'Machine' });
  let key = '';
  sel.addEventListener('change', () => useMachine(sel.value));
  return { el: sel, draw() {
    const list = machineList(), k = JSON.stringify(list.map((m) => [m.id, m.name]));
    if (k !== key) { key = k; sel.replaceChildren(...list.map((m) => new Option(m.name, m.id))); }
    sel.value = currentMachine().id;
  } };
}

export function activate(api) {
  api.css('machine.css');
  addMachines(api, { id: 'profiles', current: currentMachine });
  api.commands.add('laser.sheet-to-bed', sheetToBed, { label: 'Sheet to &Bed', menu: 'E&xtensions/&Lasercutting' });
  addQuickAction(api, { id: 'sheet-to-bed', label: 'Sheet to Bed', command: 'laser.sheet-to-bed' });

  let panel = null, bed = null;
  api.panels.add({
    id: 'laser-machine', name: 'Laser', label: 'Las&er', icon: ICON, group: 'layers',
    mount(el) {
      const pick = picker(), name = make('input', { type: 'text', maxLength: 60, title: 'Name', spellcheck: false }), host = make('div');
      name.addEventListener('change', () => setMachine({ name: name.value }));
      const plus = make('button', { type: 'button', className: 'small', textContent: '+', title: 'New Machine' }), first = make('div', { className: 'lzm-first' });
      plus.addEventListener('click', () => { newMachine(); name.value = currentMachine().name; name.focus(); name.select(); });
      const row = make('div', { className: 'lz-top' }, pick.el, plus), rowName = make('div', { className: 'lz-top' }, name);
      name.style.flex = '1';
      name.style.minWidth = '0';
      el.append(row, rowName, first, host);
      const set = (k, v) => setMachine({ [k]: v });
      panel = { pick, name, top: form(first, set), form: form(host, set) };
      this.render();
    },
    render() {
      if (!panel) return;
      const m = machineNow();
      panel.pick.draw();
      if (document.activeElement !== panel.name) panel.name.value = m.name;
      const get = (k) => ({ value: m[k], own: k in currentMachine() }), all = machineFields.values();
      panel.top.draw(all.filter((f) => f.first), get);
      panel.form.draw(all.filter((f) => !f.first), get);
    },
    menu: () => [
      ['New Machine', () => newMachine()],
      ['Duplicate Machine', () => newMachine(currentMachine())],
      ['Delete Machine', machineList().length > 1 ? async () => { const m = currentMachine(); if (await confirm(`Delete ${m.name}?`, { ok: 'Delete' })) dropMachine(m.id); } : null],
      null,
      ['Sheet to Bed', sheetToBed],
    ],
  });

  api.properties.add({
    id: 'laser-bed', title: 'Bed', when: (kind) => kind === 'none' || kind === 'artboard',
    mount(el) {
      const pick = picker(), num = (key, label) => {
        const i = make('input', { type: 'number', min: 1, max: 10000, step: 'any' });
        i.addEventListener('change', () => { if (Number(i.value) > 0) setMachine({ [key]: Number(i.value) }); else i.value = machineNow()[key]; });
        i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
        i.setAttribute('aria-label', label);
        return i;
      };
      const w = num('width', 'Bed width'), h = num('height', 'Bed height');
      pick.el.style.flex = '1';
      pick.el.style.minWidth = '0';
      el.append(
        make('div', { className: 'prop-row' }, make('span', { textContent: 'Machine' }), pick.el),
        make('div', { className: 'prop-row' }, make('span', { textContent: 'Width' }), w, make('span', { className: 'unit', textContent: 'mm' })),
        make('div', { className: 'prop-row' }, make('span', { textContent: 'Height' }), h, make('span', { className: 'unit', textContent: 'mm' })),
      );
      bed = { pick, w, h };
    },
    render() {
      if (!bed) return;
      const m = machineNow();
      bed.pick.draw();
      if (document.activeElement !== bed.w) bed.w.value = m.width;
      if (document.activeElement !== bed.h) bed.h.value = m.height;
    },
  });
  api.onDispose(() => { panel = bed = null; });
}
