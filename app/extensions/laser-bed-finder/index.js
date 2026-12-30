// Find Bed Size: a panel to connect to a laser, run it to its edges (finder.js)
// and make what it reaches the bed.

import { choose, notify } from '/js/dialog.js';
import { flash } from '/js/editor.js';
import { make, addQuickAction, load, store, machineFields, machineNow } from '/ext/lasercutting/index.js';
import { connectMachine, lookForPorts, disconnect, laser, onLaser } from '/ext/laser-connection/index.js';
import { setMachine, currentMachine, machineList, useMachine } from '/ext/laser-machine/index.js';
import { EDGES, moveWhile, edgeToEdge } from './finder.js';

const ICON = '<path d="M4 4h16v16H4zM7 12h10M12 7v10M9 10l-2 2 2 2M15 10l2 2-2 2M10 9l2-2 2 2M10 15l2 2 2-2"/>';
const r1 = (v) => Math.round(v * 10) / 10;

export function activate(api) {
  api.css('finder.css');
  let ui = null, busy = false, going = false, info = null, edges = {}, size = null;

  // The size between the edges found, less the margin at each end.
  const between = () => {
    const m = Number(ui.margin.value) || 0, w = 'left' in edges && 'right' in edges ? Math.abs(edges.right - edges.left) - 2 * m : 0, h = 'front' in edges && 'back' in edges ? Math.abs(edges.back - edges.front) - 2 * m : 0;
    return { w: w > 0 ? r1(w) : 0, h: h > 0 ? r1(h) : 0 };
  };
  const draw = () => {
    if (!ui) return;
    const { state, machine } = laser(), on = state === 'ready' && !machine.burning;
    if (!on) { info = null; going = false; }
    ui.link.textContent = state === 'off' ? 'Connect' : state === 'ready' ? 'Disconnect' : 'Connecting…';
    ui.link.disabled = state === 'connecting' || busy || !!machine?.burning;
    ui.port.disabled = ui.machine.disabled = ui.look.disabled = state !== 'off';
    ui.state.textContent = on ? machine.status.state || '—' : machine?.burning ? 'Running a job' : 'Not connected';
    ui.x.textContent = on ? r1(machine.status.x).toFixed(1) : '—';
    ui.y.textContent = on ? r1(machine.status.y).toFixed(1) : '—';
    for (const b of ui.pad) b.disabled = !on || (busy && !b.classList.contains('on'));
    for (const [id] of EDGES) { ui.value[id].textContent = id in edges ? r1(edges[id]).toFixed(1) : '—'; ui.set[id].disabled = !on || busy; }
    ui.run.disabled = !on || busy || !info?.limits;
    ui.run.title = !on ? '' : info?.limits ? 'Runs the head to all four sides, laser off' : 'The machine has no limit switches turned on: use the arrows and Set';
    ui.read.disabled = !on || busy;
    ui.stop.disabled = !on || !busy;
    ui.bar.hidden = !busy;
    const s = size || between();
    ui.size.textContent = s.w || s.h ? `${s.w || '—'} × ${s.h || '—'} mm` : '—';
    ui.use.disabled = busy || !(s.w && s.h);
  };
  const work = async (fn) => {
    if (busy) return;
    busy = going = true;
    draw();
    try { await fn(laser().machine); } catch (err) {
      try { await laser().machine?.stop(); } catch { /* gone */ }
      notify('The bed could not be read.', String(err?.message || err));
    } finally { busy = going = false; draw(); }
  };
  const stop = () => { going = false; laser().machine?.stop?.(); };

  async function link() {
    if (laser().state !== 'off') { await disconnect(); return; }
    edges = {};
    size = null;
    try {
      const machine = await connectMachine();
      if (machine.status.state === 'Alarm' && await choose('The laser is locked.', { detail: 'It locks itself after a limit switch, or until it has been homed.', buttons: ['Unlock', 'Cancel'], defaultId: 0, cancelId: 1 }) === 0) await machine.free();
      info = await machine.read();
    } catch (err) { notify('The laser could not be connected.', String(err?.message || err)); }
    draw();
  }

  async function run() {
    const real = laser().port !== 'simulated';
    if (real && await choose('Run the head to all four edges?', { detail: 'The laser stays off. Clear the bed, and keep a hand on the machine\'s power switch.', buttons: ['Run', 'Cancel'], defaultId: 1, cancelId: 1 }) !== 0) return;
    edges = {};
    size = null;
    await work(async (machine) => {
      const all = await edgeToEdge(machine, Number(ui.speed.value) || 20, () => going, (id, v) => { edges[id] = v; draw(); });
      if (!all) flash('Stopped.');
    });
  }

  api.panels.add({
    id: 'laser-bed-finder', name: 'Find Bed Size', label: 'Find &Bed Size', icon: ICON, group: 'layers', remember: false,
    mount(el) {
      const b = (text, fn, cls = '') => { const x = make('button', { type: 'button', className: `small ${cls}`.trim(), textContent: text }); if (fn) x.addEventListener('click', fn); return x; };
      const num = (key, value, min, max, title) => { const i = make('input', { type: 'number', min, max, step: 'any', value: load(`finder-${key}`, value), title }); i.addEventListener('change', () => { i.value = Math.min(max, Math.max(min, Number(i.value) || value)); store(`finder-${key}`, Number(i.value)); size = null; draw(); }); return i; };
      ui = {
        machine: make('select', { title: 'Machine' }), port: make('select', { title: 'Port' }), look: b('↻', lookForPorts), link: b('Connect', link),
        state: make('b'), x: make('b'), y: make('b'), speed: num('speed', 20, 1, 100, 'How fast the head moves'), margin: num('margin', 2, 0, 50, 'Kept clear inside each edge'),
        value: {}, set: {}, pad: [], run: b('Run Edge to Edge', run, 'default'), stop: b('Stop', stop, 'lzb-stop'), read: b('Read Settings', null), use: b('Use as Bed', null), size: make('b'), bar: make('div', { className: 'busy-bar lzb-bar' }),
      };
      ui.look.title = 'Look for Ports Again';
      ui.machine.addEventListener('change', () => useMachine(ui.machine.value));
      ui.port.addEventListener('change', () => setMachine({ port: ui.port.value }));
      lookForPorts();
      const pad = make('div', { className: 'lzb-pad' });
      for (const [id, text] of [[null], ['back', '▲'], [null], ['left', '◀'], [null], ['right', '▶'], [null], ['front', '▼'], [null]]) {
        if (!id) { pad.append(make('span')); continue; }
        const [, name, dx, dy] = EDGES.find((e) => e[0] === id), key = make('button', { type: 'button', textContent: text, title: `Hold to move ${name.toLowerCase()}` });
        const end = () => { if (key.classList.contains('on')) { key.classList.remove('on'); stop(); } };
        key.addEventListener('pointerdown', (e) => {
          if (e.button || busy) return;
          key.setPointerCapture(e.pointerId);
          key.classList.add('on');
          work(async (machine) => {
            const why = await moveWhile(machine, dx, dy, Number(ui.speed.value) || 20, () => going);
            // A switch met by hand is that edge.
            if (why === 'switch') { await new Promise((r) => { setTimeout(r, 350); }); edges[id] = dx ? machine.status.x : machine.status.y; size = null; await machine.free(); await machine.off(); await machine.jog(-dx * 5, -dy * 5, 10); }
          });
        });
        for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) key.addEventListener(t, end);
        ui.pad.push(key);
        pad.append(key);
      }
      const table = make('div', { className: 'lzb-edges' });
      for (const [id, name, dx] of EDGES) {
        ui.value[id] = make('b');
        ui.set[id] = b('Set', () => { const s = laser().machine?.status; if (s) { edges[id] = dx ? s.x : s.y; size = null; draw(); } });
        ui.set[id].title = 'Where the head is now';
        table.append(make('span', { textContent: name }), ui.value[id], ui.set[id]);
      }
      ui.read.addEventListener('click', () => work(async (machine) => {
        info = await machine.read();
        if (info.width && info.height) size = { w: r1(info.width), h: r1(info.height) }; else flash('The machine doesn\'t say how big it is.');
      }));
      ui.use.addEventListener('click', () => { const s = size || between(); setMachine({ width: s.w, height: s.h }); flash(`${currentMachine().name}: ${s.w} × ${s.h} mm.`); });
      const field = (text, i, unit) => make('label', { className: 'lz-field' }, make('span', { textContent: text }), i, make('em', { textContent: unit }));
      el.append(
        make('div', { className: 'lz-top' }, ui.machine, ui.link),
        make('div', { className: 'lz-top' }, ui.port, ui.look),
        make('div', { className: 'lzb-now' }, ui.state, make('span', {}, 'X ', ui.x), make('span', {}, 'Y ', ui.y)),
        make('div', { className: 'lzb-mid' }, pad, table),
        make('div', { className: 'lz-form', style: 'margin-top: calc(10rem / 12)' }, field('Speed', ui.speed, 'mm/s'), field('Margin', ui.margin, 'mm')),
        make('div', { className: 'lz-buttons' }, ui.run, ui.stop, ui.read), ui.bar,
        make('div', { className: 'lzb-size' }, make('span', { textContent: 'Bed' }), ui.size, ui.use),
      );
      this.render();
    },
    render() {
      if (!ui) return;
      for (const [sel, list, v] of [[ui.port, machineFields.get('port')?.options || [], machineNow().port], [ui.machine, machineList().map((m) => [m.id, m.name]), currentMachine().id]]) {
        const key = JSON.stringify(list);
        if (sel.dataset.key !== key) { sel.dataset.key = key; sel.replaceChildren(...list.map(([id, name]) => new Option(name, id))); }
        sel.value = v ?? '';
      }
      draw();
    },
  });
  addQuickAction(api, { id: 'find-bed', label: 'Find Bed Size', command: 'window.laser-bed-finder' });
  api.onDispose(onLaser(draw));
  // Any key stops a run, wherever the focus is.
  const key = (e) => { if (busy && going) { e.preventDefault(); stop(); } };
  window.addEventListener('keydown', key, true);
  window.addEventListener('blur', stop);
  api.onDispose(() => { stop(); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', stop); ui = null; });
  // Out of the medium there is no panel to stop it from.
  api.medium.follow((is) => { if (!is && laser().state !== 'off' && !laser().machine?.burning) { stop(); disconnect(); } });
}
