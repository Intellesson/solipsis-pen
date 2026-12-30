// The mod check in a thread of its own (mod-checker.js starts it): it reads
// the whole app, which on the main thread left the window not answering.
const { parentPort, workerData } = require('worker_threads');
const { serve } = require('./mod-checker');

const answer = serve(workerData);
parentPort.on('message', ({ id, name, args }) => {
  let reply;
  try { reply = { id, ...answer(name, args) }; } catch (err) { reply = { id, error: String(err?.message || err) }; }
  parentPort.postMessage(reply);
});
