// What mods can lean on doesn't go away by accident. test/fixtures/surface.json
// records every module of the app and the names it exports, as a mod imports
// them (/js/editor.js, /ext/format-pdf/import-pdf.js). Each must still be
// there: in its module, passed on from another, or where app/compat.json says
// the module moved. A name may only go once compat.json lists it as removed,
// which tells the mods that use it in time (electron/mod-check.js).
//
// node test/surface.mjs --record adds what is new to the record (run it when
// you add modules or exports; it never drops what is recorded).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const mc = require('../electron/mod-check.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..', 'app');
const fixture = path.join(here, 'fixtures', 'surface.json');

// The app's modules now, by the path a mod imports them at.
function current() {
  const out = {};
  const walk = (dir, served) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, `${served}/${e.name}`);
      else if (e.name.endsWith('.js')) out[`${served}/${e.name}`] = [...mc.exportsOf(fs.readFileSync(f, 'utf8')).names.keys()].sort();
    }
  };
  walk(path.join(appDir, 'js'), '/js');
  for (const id of fs.readdirSync(path.join(appDir, 'extensions'))) {
    const d = path.join(appDir, 'extensions', id);
    if (fs.statSync(d).isDirectory()) walk(d, `/ext/${id}`);
  }
  return out;
}

const recorded = fs.existsSync(fixture) ? JSON.parse(fs.readFileSync(fixture, 'utf8')) : {};
const app = mc.shipped(appDir);
const removed = new Set(app.compat.removed.map((r) => r?.name));
let failed = 0;
const fail = (what) => { failed++; console.error(`FAIL: ${what}`); };

for (const [from, to] of Object.entries(app.compat.moved)) {
  for (const t of [].concat(to.to || to)) if (!app.moduleOf(t) || app.moduleOf(t).moved) fail(`compat.json moves ${from} to ${t}, which isn't there`);
}
for (const [spec, names] of Object.entries(recorded)) {
  for (const name of names) {
    if (removed.has(`export:${spec}#${name}`)) continue;
    if (!app.exportText(spec, name)) fail(`${name} from ${spec} is gone. Mods may import it: keep it (or pass it on from where it went), list the module's move in app/compat.json, or list the name there as removed, with what to use instead.`);
  }
}

if (process.argv.includes('--record')) {
  const now = current();
  const next = {};
  for (const spec of [...new Set([...Object.keys(recorded), ...Object.keys(now)])].sort()) {
    const names = new Set([...(recorded[spec] || []).filter((n) => app.exportText(spec, n)), ...(now[spec] || [])]);
    if (names.size) next[spec] = [...names].sort();
  }
  fs.mkdirSync(path.dirname(fixture), { recursive: true });
  fs.writeFileSync(fixture, `${JSON.stringify(next, null, 1)}\n`);
  console.log(`surface: recorded ${Object.values(next).reduce((n, l) => n + l.length, 0)} names in ${Object.keys(next).length} modules`);
} else {
  const now = current();
  const unrecorded = Object.entries(now).reduce((n, [spec, names]) => n + names.filter((x) => !(recorded[spec] || []).includes(x)).length, 0);
  if (failed) { console.error(`surface: ${failed} failed`); process.exit(1); }
  console.log(`surface: all good${unrecorded ? ` (${unrecorded} new names not recorded yet: node test/surface.mjs --record)` : ''}`);
}
