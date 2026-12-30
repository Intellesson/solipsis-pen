// The mod check (mod-check.js) kept off the main process's own thread. A check
// reads and takes apart every file of the app, seconds of work on a busy
// computer, and it comes at every start, after every agent's run and with
// every change to the workspace: Windows said "Not responding" meanwhile. So a
// worker thread (mod-worker.js) does it, one thing at a time in the order
// asked, and ends once it has had nothing to do for a while. If no thread can
// be had, the work is done here as before.
//
// No Electron, test/mod-check.mjs.

const path = require('path');
const modCheck = require('./mod-check');

const IDLE = 60000;

// What the thread does with a request. Answers { value, issues }: the issues
// without the app's files and code, which only writeUpdates needs.
function serve(where) {
  const check = modCheck.create(where);
  let looked = false;
  const light = () => check.issues().map(({ unit, problems }) => ({ unit, problems: problems.map(({ nowText, nowFiles, ...p }) => p) }));
  const can = {
    run: (info) => { check.run(info); looked = true; return true; },
    updated: (unit, only) => check.updated(unit, only),
    mergeOf: (unit) => check.mergeOf(unit),
    writeUpdates: (appSource) => { if (!looked) can.run({}); modCheck.writeUpdates(where.workspaceDir, check, check.issues(), appSource); return true; },
  };
  return (name, args) => ({ value: can[name](...args), issues: light() });
}

// { run(info), updated(unit, only), mergeOf(unit), writeUpdates(appSource) },
// each a promise, and issues(): what the last of them left. where:
// { workspaceDir, appDir, userData }.
function create(where, { file = path.join(__dirname, 'mod-worker.js'), idle = IDLE } = {}) {
  let worker = null, here = null, next = 1, issues = [], timer = null, last = Promise.resolve();
  const waiting = new Map();
  const settle = (id, r) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    if (r.error) return w.reject(new Error(r.error));
    issues = r.issues;
    w.resolve(r.value);
  };
  const inline = (name, args) => { const r = (here ||= serve(where))(name, args); issues = r.issues; return r.value; };
  function start() {
    const { Worker } = require('worker_threads');
    const mine = worker = new Worker(file, { workerData: where });
    mine.unref();
    mine.on('message', (r) => settle(r.id, r));
    const gone = (why) => {
      if (worker !== mine) return;
      worker = null;
      for (const w of [...waiting.values()]) w.lost(why);
      waiting.clear();
    };
    mine.on('error', (err) => gone(err));
    mine.on('exit', () => gone(new Error('The thread ended.')));
  }
  const ask = (name, args) => {
    clearTimeout(timer);
    const job = last.then(() => new Promise((resolve, reject) => {
      if (here) return resolve(inline(name, args));
      const id = next++;
      const lost = (err) => {
        console.error('The mod check has no thread of its own:', err);
        try { resolve(inline(name, args)); } catch (e) { reject(e); }
      };
      waiting.set(id, { resolve, reject, lost });
      try { if (!worker) start(); worker.ref(); worker.postMessage({ id, name, args }); } catch (err) { waiting.delete(id); lost(err); }
    }));
    last = job.then(() => {}, () => {}).then(() => {
      worker?.unref();
      clearTimeout(timer);
      timer = setTimeout(stop, idle);
      timer.unref?.();
    });
    return job;
  };
  function stop() { if (waiting.size) return; const w = worker; worker = null; w?.terminate(); }
  return {
    // The issues it found, as issues() has them.
    run: (info = {}) => ask('run', [info]).then(() => issues),
    updated: (unit, only = null) => ask('updated', [unit, only]),
    mergeOf: async (unit) => {
      const m = await ask('mergeOf', [unit]);
      // Bytes come across a thread as plain arrays of them.
      return m && { ...m, files: Object.fromEntries(Object.entries(m.files).map(([f, b]) => [f, Buffer.from(b)])) };
    },
    // What the last check found, written for the agent.
    writeUpdates: (appSource) => ask('writeUpdates', [appSource]),
    issues: () => issues,
    stop,
  };
}

module.exports = { create, serve };
