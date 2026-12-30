// Run Job: a panel to connect to a laser, put the head where the job starts and
// begin it (run.js sends it). While it runs, a strip over the window has Pause
// and Stop, whatever document or medium is in front.
//
// Only the user begins a job: nothing an agent runs gets past begin().

import { ask, choose, notify } from '/js/dialog.js';
import { ed, flash, behindScreen } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { pagesOf, boardTitle } from '/js/boards.js';
import { working } from '/js/working.js';
import * as loading from '/js/loading.js';
import { onPause, paused } from '/js/halt.js';
import { onStopAll } from '/js/pause.js';
import { beforeReload } from '/js/reload.js';
import { beforeClosing } from '/js/commands.js';
import { showPanel } from '/js/dock.js';
import { agentOff } from '/js/library-state.js';
import { askAgent } from '/js/claude.js';
import { addOutput, addQuickAction, buildJob, boundsOf, placer, measure, timeText, isLaser, load, store, machineFields, machineNow, make } from '/ext/lasercutting/index.js';
import { gcodeOf } from '/ext/laser-gcode/index.js';
import { comPorts, connectMachine, disconnect, findBoard, languages, laser, lookForPorts, onLaser } from '/ext/laser-connection/index.js';
import { currentMachine, machineList, setMachine, useMachine } from '/ext/laser-machine/index.js';
import { count, frame, runGcode } from './run.js';

const ICON = '<path d="M3 20h18M9 2.500h6V7l-3 3-3-3zM12 10v10M12 20l-3-2.500M12 20l3-2.500"/>';
const r1 = (v) => Math.round(v * 10) / 10;
const held = (m) => /^(Hold|Door)/.test(m?.status.state || '');

export function activate(api) {
  api.css('job.css');
  // now: the job running, { text, total, time, left(), name }; busy: the head
  // is being moved by hand or round the frame.
  let ui = null, strip = null, now = null, busy = false, going = false, info = null;
  const waiting = new Set();   // what waits for the job to end

  // ---------- the strip, while a job runs ----------
  function showStrip() {
    const bar = make('progress', { max: 1, value: 0 }), name = make('b'), left = make('span');
    const hold = make('button', { type: 'button', className: 'small' }), stop = make('button', { type: 'button', className: 'small lzj-stop', textContent: 'Stop' });
    hold.addEventListener('click', () => { const m = laser().machine; if (held(m)) m.resume(); else m?.hold(); });
    stop.addEventListener('click', () => laser().machine?.halt());
    strip = { el: make('div', { className: 'lzj-strip' }, name, bar, left, hold, stop), bar, name, left, hold };
    document.body.append(strip.el);
  }
  function draw() {
    const { state, machine } = laser(), on = state === 'ready', burning = !!machine?.burning;
    if (!on) info = null;
    if (strip) {
      const part = now ? Math.min(1, (machine?.answered || 0) / now.total) : 1;
      strip.name.textContent = now?.name || '';
      strip.bar.value = part;
      strip.left.textContent = held(machine) ? 'Paused' : `${timeText(now ? now.time * (1 - part) : 0)} left`;
      strip.hold.textContent = held(machine) ? 'Resume' : 'Pause';
    }
    if (!ui) return;
    const free = on && !burning && !busy, locked = on && machine.status.state === 'Alarm';
    ui.link.textContent = state === 'off' ? 'Connect' : on ? 'Disconnect' : 'Connecting…';
    const own = !!languages.get(machineNow().board)?.handOver;
    ui.link.disabled = state === 'connecting' || burning || busy || own;
    ui.machine.disabled = state !== 'off';
    ui.port.disabled = ui.look.disabled = state !== 'off' || own;
    ui.state.textContent = own ? 'Its own software' : !on ? 'Not connected' : locked ? 'Locked' : machine.status.state || '—';
    ui.x.textContent = on ? r1(machine.status.atX ?? machine.status.x).toFixed(1) : '—';
    ui.y.textContent = on ? r1(machine.status.atY ?? machine.status.y).toFixed(1) : '—';
    for (const b of ui.move) b.disabled = !free || locked;
    ui.home.hidden = !info?.homing;
    ui.home.disabled = !free;
    ui.unlock.hidden = !locked;
    ui.unlock.disabled = !free;
    ui.frame.textContent = busy && going ? 'Stop' : 'Frame';
    ui.frame.disabled = !(busy && going) && (!free || locked);
    ui.begin.disabled = burning || busy || state === 'connecting' || !!now;
  }

  // ---------- connecting ----------
  const portName = () => { const p = machineNow().port, f = comPorts().find((c) => c.name === p); return f?.label && f.label !== p ? `${p}, ${f.label}` : p; };
  async function failed(err) {
    const text = String(err?.message || err), m = machineNow();
    if (!m.port) { notify('The laser could not be connected.', text); return false; }
    const buttons = ['Try Every Setting', 'OK', ...(agentOff() ? [] : ['Ask the Agent'])], pick = await choose('The laser could not be connected.', { detail: text, buttons, defaultId: 0, cancelId: 1 });
    if (pick === 0) return search();
    if (pick !== 2) return false;
    askAgent(`My laser cutter won't connect. In Window > Run Job I chose ${portName()}, ${languages.get(m.board)?.name || m.board} at ${m.baud} baud, and got: "${text}"\n\nFollow the guidebook's rule on lasers that have to be forced. Try anything you make only against a pretend board: never turn the real laser on.`);
    return false;
  }
  // Asks in every language and at every speed there is, until it answers.
  async function search() {
    const found = await working('Finding', portName(), () => findBoard(async (what) => { loading.step(what); await loading.frame(); return true; }), { text: 'Trying every setting' }).catch(() => null);
    if (!found) { notify('It didn\'t answer to anything.', 'In Window > Laser, Board can be Its Own Software: Begin Job then opens the job in the program the laser came with.'); return false; }
    setMachine({ board: found.board, baud: String(found.baud) });
    info = await laser().machine.read();
    flash(`Found it: ${languages.get(found.board).name}, ${found.baud} baud.`);
    return true;
  }
  // With no port chosen, the one laser plugged in is the one that is meant.
  async function choosePort() {
    if (machineNow().port) return true;
    await lookForPorts();
    const usb = comPorts().filter((p) => p.usb), list = usb.length ? usb : comPorts();
    if (!list.length) { notify('No laser was found.', 'Plug it in by USB and turn it on.'); return false; }
    let port = list[0].name;
    if (list.length > 1 || !usb.length) {
      const v = await ask('Which Port Is the Laser On?', [{ key: 'port', label: 'Port', value: port, options: list.map((p) => [p.name, p.label && p.label !== p.name ? p.label : p.name]) }]);
      if (!v) return false;
      port = v.port;
    }
    setMachine({ port });
    return true;
  }
  async function unlock(machine) {
    if (await choose('The laser is locked.', { detail: 'It locks itself after a limit switch, or until it has been homed.', buttons: [...(info?.homing ? ['Home'] : []), 'Unlock', 'Cancel'], defaultId: 0 }) >= (info?.homing ? 2 : 1)) return false;
    if (info?.homing) await machine.home(); else await machine.free();
    return true;
  }
  async function link() {
    if (laser().state === 'ready') return true;
    if (laser().state !== 'off') return false;
    try {
      if (!(await choosePort())) return false;
      const machine = await connectMachine();
      if (typeof machine.burn !== 'function') { await disconnect(); throw new Error(`${languages.get(machineNow().board)?.name || 'This kind of board'} can't run jobs yet.`); }
      info = await machine.read();
      draw();
      return true;
    } catch (err) { return !!(await failed(err)); } finally { draw(); }
  }

  // ---------- moving the head, laser off ----------
  async function move(fn) {
    const { machine } = laser();
    if (busy || !machine || machine.burning) return;
    busy = going = true;
    draw();
    try { await fn(machine); } catch (err) {
      try { await machine.stop(); } catch { /* unplugged */ }
      notify('The laser stopped.', String(err?.message || err));
    } finally { busy = going = false; draw(); }
  }
  const halt = () => { going = false; laser().machine?.stop?.(); };
  const made = () => working('Preparing', 'Job', () => buildJob(), { text: 'Working out the job' });
  // The job's edges, as the machine counts.
  function edges(job) {
    const b = boundsOf(job, true), put = placer(job), [ax, ay] = put(b.x, b.y), [bx, by] = put(b.x + b.w, b.y + b.h);
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  }
  const nothing = (job) => { if (job.ops.length) return false; notify('There is nothing to cut or engrave.', job.warnings.join('\n')); return true; };
  async function runFrame() {
    if (busy) { halt(); return; }
    const job = await made();
    if (nothing(job)) return;
    await move(async (machine) => { if (!(await frame(machine, edges(job), Math.min(machineNow().rapid, 100), () => going))) flash('Stopped.'); });
  }

  // ---------- the job ----------
  async function begin() {
    if (behindScreen()) throw new Error('Only the user can begin a job: ask them to press Begin Job in Window > Run Job.');
    if (!isLaser()) { notify('Only a lasercutting document can be sent to a laser.'); return; }
    if (now || busy || laser().state === 'connecting') { flash('The laser is busy.'); return; }
    const own = languages.get(machineNow().board)?.handOver;
    if (own) {
      try { await own(); } catch (err) { notify('The job could not be handed over.', String(err?.message || err)); }
      return;
    }
    showPanel('laser-job');
    if (!(await link())) return;
    const { machine } = laser(), board = activeBoard(ed.doc);
    now = { name: boardTitle(ed.doc, board), total: 1, time: 0 };
    draw();
    try {
      if (machine.status.state === 'Alarm' && !(await unlock(machine))) return;
      info = await machine.read();
      if (info.laserMode === false) {
        if (await choose('Laser Mode is off in this machine.', { detail: 'Without it the laser stays on while the head moves between cuts. The setting is $32.', buttons: ['Turn On', 'Cancel'], defaultId: 0, cancelId: 1 }) !== 0) return;
        await machine.laserMode();
      }
      const job = await made();
      if (nothing(job)) return;
      // What the machine calls full power, or 20% wouldn't be 20%.
      if (info.maxS && info.maxS !== job.machine.maxS) { job.machine.maxS = info.maxS; setMachine({ maxS: info.maxS }); }
      const sum = measure(job), [x0, y0, x1, y1] = edges(job), language = languages.get(machineNow().board);
      const detail = [
        ...job.ops.map((op) => `${op.name}: ${op.cut.speed} mm/s, ${op.cut.power}%, ${op.cut.passes}×`),
        `${r1(x1 - x0)} × ${r1(y1 - y0)} mm, from X ${r1(x0)}, Y ${r1(y0)}. About ${timeText(sum.time)}.`,
        ...job.warnings, '', 'The laser will turn on. Wear your goggles, turn on the fan and stay with it.',
      ].join('\n');
      if (await choose(pagesOf().length > 1 ? `Begin ${now.name}?` : 'Begin this job?', { detail, buttons: ['Begin Job', 'Cancel'], defaultId: 1, cancelId: 1 }) !== 0) return;
      if (laser().machine !== machine) { notify('The laser is no longer connected.'); return; }
      let run;
      if (language?.prepare) { const list = await language.prepare(job); now.total = list.length || 1; run = () => machine.burn(list); } else { const text = await gcodeOf(job); now.total = count(text); run = () => runGcode(machine, text); }
      now.time = sum.time;
      document.documentElement.dataset.machineRunning = '';
      await window.bridge?.serial?.awake?.(true);
      showStrip();
      const from = Date.now(), done = run();
      draw();
      if (await done) notify('The job is done.', `It took ${timeText((Date.now() - from) / 1000)}.`); else flash('The job was stopped.');
    } catch (err) { notify('The job stopped.', String(err?.message || err)); } finally {
      now = null;
      strip?.el.remove();
      strip = null;
      delete document.documentElement.dataset.machineRunning;
      await window.bridge?.serial?.awake?.(false);
      for (const go of waiting) go();
      waiting.clear();
      // Another medium came to the front meanwhile, with nothing in it to disconnect from.
      if (!isLaser() && laser().state === 'ready') disconnect();
      draw();
    }
  }
  const running = () => !!laser().machine?.burning;

  api.panels.add({
    id: 'laser-job', name: 'Run Job', label: 'R&un Job', icon: ICON, group: 'layers', remember: false,
    mount(el) {
      const b = (text, fn, title = '') => { const x = make('button', { type: 'button', className: 'small', textContent: text, title }); x.addEventListener('click', fn); return x; };
      ui = {
        machine: make('select', { title: 'Machine' }), port: make('select', { title: 'Port' }), look: b('↻', lookForPorts, 'Look for Ports Again'),
        link: b('Connect', () => (laser().state === 'ready' ? disconnect() : link())),
        state: make('b'), x: make('b'), y: make('b'), step: make('select', { title: 'How far an arrow moves the head' }), move: [],
        start: make('select', { title: 'Bed: the sheet is in the corner of the bed. Artwork: the job starts at the origin, wherever that is set.' }), home: b('Home', () => move((m) => m.home()), 'Finds the machine\'s own corner'), unlock: b('Unlock', () => move((m) => m.free())),
        frame: b('Frame', runFrame, 'Runs the head round the job\'s edges, laser off'), begin: b('Begin Job', () => begin()),
      };
      ui.begin.classList.add('default');
      for (const s of [0.1, 1, 10, 50, 100]) ui.step.add(new Option(`${s} mm`, s));
      for (const [v, t] of machineFields.get('start')?.options || []) ui.start.add(new Option(t, v));
      ui.start.addEventListener('change', () => setMachine({ start: ui.start.value }));
      ui.step.value = String(load('job-step', 10));
      ui.step.addEventListener('change', () => store('job-step', Number(ui.step.value)));
      ui.machine.addEventListener('change', () => useMachine(ui.machine.value));
      ui.port.addEventListener('change', () => setMachine({ port: ui.port.value }));
      lookForPorts();
      const pad = make('div', { className: 'lzj-pad' });
      for (const [text, dx, dy, title] of [['↖', -1, 1], ['▲', 0, 1, 'Back'], ['↗', 1, 1], ['◀', -1, 0, 'Left'], ['⌂', 0, 0, 'Go to Origin'], ['▶', 1, 0, 'Right'], ['↙', -1, -1], ['▼', 0, -1, 'Front'], ['↘', 1, -1]]) {
        const key = make('button', { type: 'button', textContent: text, title: title || '' });
        key.addEventListener('click', () => move(async (m) => {
          const speed = Math.min(machineNow().rapid, 100), d = Number(ui.step.value) || 10;
          await m.off();
          if (dx || dy) { if (await m.jog(dx * d, dy * d, speed) === false) flash('That is as far as it goes.'); } else await m.go(0, 0, speed);
          await m.rest();
        }));
        ui.move.push(key);
        pad.append(key);
      }
      const zero = b('Set Origin', () => move((m) => m.zero()), 'The job starts from where the head is now');
      ui.move.push(zero);
      el.append(
        make('div', { className: 'lz-top' }, ui.machine, ui.link),
        make('div', { className: 'lz-top' }, ui.port, ui.look),
        make('div', { className: 'lzj-now' }, ui.state, make('span', {}, 'X ', ui.x), make('span', {}, 'Y ', ui.y)),
        make('div', { className: 'lzj-mid' }, pad, make('div', { className: 'lzj-side' }, make('label', {}, make('span', { textContent: 'Step' }), ui.step), make('label', {}, make('span', { textContent: 'Start From' }), ui.start), zero, ui.home, ui.unlock)),
        make('div', { className: 'lzj-begin' }, ui.frame, ui.begin),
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
      ui.start.value = machineNow().start;
      draw();
    },
  });

  api.commands.add('laser.begin-job', begin, { label: '&Begin Job…', menu: 'E&xtensions/&Lasercutting', dialog: true });
  addOutput(api, { id: 'run-job', name: 'Begin Job', run: begin });
  addQuickAction(api, { id: 'run-job', label: 'Begin Job', command: 'laser.begin-job' });

  // ---------- what must not cut a job short ----------
  api.onDispose(onLaser(draw));
  // Pause Processes holds the laser too; going on is by Resume in the strip.
  api.onDispose(onPause(() => { if (paused() && running() && !held(laser().machine)) laser().machine.hold(); }));
  onStopAll(() => { if (busy) halt(); if (running()) laser().machine.halt(); });
  api.onDispose(beforeReload(() => (running() ? new Promise((go) => { waiting.add(go); }) : null)));
  api.onDispose(beforeClosing(async () => {
    if (!running()) return true;
    if (await choose('The laser is still working.', { detail: 'Closing stops the job.', buttons: ['Stop and Close', 'Cancel'], defaultId: 1, cancelId: 1 }) !== 0) return false;
    const over = new Promise((go) => { waiting.add(go); });
    laser().machine?.halt();
    await over;
    return true;
  }));
  api.onDispose(() => { if (busy) halt(); strip?.el.remove(); ui = strip = null; });
}
