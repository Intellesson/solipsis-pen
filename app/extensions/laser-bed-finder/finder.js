// Running the head to the edges. Every move is a run of short steps, never
// more than a couple ahead, so that letting go, pressing Stop or the page
// failing leaves it only a little way to go. The laser is turned off first.

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
export const EDGES = [['left', 'Left', -1, 0], ['right', 'Right', 1, 0], ['front', 'Front', 0, -1], ['back', 'Back', 0, 1]];
const FURTHEST = 3000, BACK_OFF = 5;   // mm

// Moves while going() says so. Gives why it stopped: 'let go', 'switch' or
// 'end' (the machine's own soft limits), or 'far'.
export async function moveWhile(machine, dx, dy, speed, going) {
  const step = Math.min(10, Math.max(0.5, speed * 0.2)), each = (step / speed) * 1000, begun = performance.now();
  // Only the switch of the way it is going counts, and not one it starts on.
  const axis = dx ? 'X' : 'Y';
  let sent = 0, held = machine.status.switches.includes(axis);
  await machine.off();
  while (going()) {
    if (!machine.alive) throw new Error('The laser stopped answering.');
    const pressed = machine.status.switches.includes(axis);
    if (!pressed) held = false;
    if (machine.status.state === 'Alarm' || (pressed && !held)) { if (machine.status.state !== 'Alarm') await machine.stop(); return 'switch'; }
    if (sent * step >= FURTHEST) { await machine.stop(); return 'far'; }
    // Two steps ahead of where it should have got to.
    if (sent * each - (performance.now() - begun) < each * 2) {
      let ok;
      try { ok = await machine.jog(dx * step, dy * step, speed); } catch (err) { await wait(200); if (machine.status.state === 'Alarm') return 'switch'; throw err; }
      if (!ok) { await settled(machine); return 'end'; }
      sent++;
    } else await wait(15);
  }
  await machine.stop();
  await settled(machine);
  return 'let go';
}

// Waits until it has stopped and said where.
async function settled(machine) {
  await wait(320);
  for (let i = 0; i < 100 && machine.status.state === 'Jog'; i++) await wait(100);
}

// All four edges: { left, right, front, back }, where the head was at each, or
// null if it was stopped. found(edge, value) hears each.
export async function edgeToEdge(machine, speed, going, found) {
  const out = {};
  if (machine.status.switches) throw new Error('The head is on a limit switch: move it off with the arrows first.');
  for (const [id, name, dx, dy] of EDGES) {
    const why = await moveWhile(machine, dx, dy, speed, going);
    if (why === 'let go') return null;
    if (why === 'far') throw new Error(`No switch was met going ${name.toLowerCase()}.`);
    await wait(350);
    out[id] = dx ? machine.status.x : machine.status.y;
    found(id, out[id]);
    if (why === 'switch') {
      await machine.free();
      if (!going()) return null;
      await machine.off();
      await machine.jog(-dx * BACK_OFF, -dy * BACK_OFF, Math.min(speed, 10));
      await settled(machine);
      if (machine.status.state === 'Alarm') await machine.free();
      if (machine.status.switches) throw new Error(`The switch at the ${name.toLowerCase()} edge is still pressed.`);
    }
  }
  return out;
}
