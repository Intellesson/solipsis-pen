// The extension system's parts that need no window:
//  - registries: owners, shadowing, taking an owner back,
//  - manifests: what is accepted and refused (electron/extensions.js check),
//  - order: requirements first, missing ones and loops refused,
//  - scan: folders, shadowing between roots, files resolved inside a folder only,
//  - documents keep extension data: claimed keys through their cleaner,
//    unclaimed ones as plain JSON.
// Run: node test/extensions.mjs

import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registry, removeOwner, contributions, docData, tie, away, foreign, lend, unlend, setMediumSource, mediumChanged } from '../app/js/registry.js';

const require = createRequire(import.meta.url);
const ext = require('../electron/extensions.js');

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };

// ---------- extensions that belong to a medium ----------
{
  let medium = 'artboards', told = 0;
  setMediumSource(() => medium);
  const r = registry('tied things', { tied: true }), all = registry('things for every document');
  r.add('a', 1, 'core');
  tie('web-bit', 'web-layout');
  r.add('a', 2, 'web-bit'); r.add('b', 3, 'web-bit'); all.add('c', 4, 'web-bit');
  r.onChange(() => told++);
  check(r.get('a') === 1 && r.ownerOf('a') === 'core' && !r.has('b') && r.ids().join() === 'a', 'out of its medium, what it adds is gone and what it replaced is back');
  check(all.get('c') === 4 && away('web-bit') === 'web-layout' && !away('core'), 'data and drawing stay in every document');
  check(contributions('web-bit')['tied things']?.join() === 'a,b', 'it still counts as having added them');
  medium = 'web-layout'; mediumChanged(); mediumChanged();
  check(r.get('a') === 2 && r.get('b') === 3 && told === 1, 'in it, all of it is there, and listeners hear once');
  medium = 'artboards'; mediumChanged();
  // Opened from the library outside its medium: in use until given back.
  { const before = r.ids().join(); lend('other-bit', ['web-bit']); check(!away('web-bit') && foreign('web-bit') === 'web-layout' && r.ids().join() !== before, 'one lent is in use in another medium'); unlend('other-bit'); check(away('web-bit') === 'web-layout' && r.ids().join() === before, 'and goes back'); }
  removeOwner('web-bit'); tie('web-bit', '');
  check(!away('web-bit') && r.ids().join() === 'a', 'and it goes with the extension');
  const m = ext.check({ id: 'web-bit', medium: 'web-layout', category: 'Web <b>' }, 'web-bit').manifest;
  check(m.requires.join() === 'web-layout' && m.medium === 'web-layout' && m.category === 'Web b', 'a medium is needed too');
  check(ext.check({ id: 'web-bit', medium: 'Bad Id' }, 'web-bit').error && ext.check({ id: 'web-bit', medium: 'web-bit' }, 'web-bit').error, 'a bad medium');
  const cats = ext.categorised([{ id: 'web-layout', name: 'Web Layout', category: 'Medium' }, { id: 'web-bit', medium: 'web-layout', requires: ['web-layout'] }, { id: 'themes', category: 'Themes' }, { id: 'red', requires: ['themes'] }, { id: 'odd', requires: ['odd'] }]);
  check(cats.map((e) => e.category).join() === 'Medium,Web Layout,Themes,Themes,Other', 'what each is for, where it doesn\'t say');
  for (const e of ext.scan()) check(ext.categorised([e])[0].category !== 'Other', `${e.id} says what it is for`);
}

// ---------- registries ----------
{
  const r = registry('things');
  let told = 0;
  r.onChange(() => told++);
  r.add('a', 1, 'core');
  r.add('b', 2, 'core');
  r.add('a', 10, 'ext-one');                 // shadows core's a
  check(r.get('a') === 10 && r.ownerOf('a') === 'ext-one', 'a later owner shadows an earlier one');
  check(JSON.stringify(r.ids()) === '["a","b"]', 'ids keep the order they first came in');
  r.add('a', 11, 'ext-one');                 // same owner: replaced in place
  check(r.get('a') === 11, 'adding again under the same owner replaces it');
  r.add('c', 3, 'ext-one');
  check(JSON.stringify(contributions('ext-one')) === '{"things":["a","c"]}', 'contributions lists what an owner added');
  removeOwner('ext-one');
  check(r.get('a') === 1 && r.ownerOf('a') === 'core', 'taking the owner back uncovers the built-in entry');
  check(!r.has('c'), 'taking the owner back removes what only it added');
  const off = r.add('d', 4, 'ext-two');
  off();
  check(!r.has('d'), 'the function add returns takes the entry away');
  check(told === 8, `listeners hear every change (heard ${told})`);
  let threw = false;
  try { r.add('', 1); } catch { threw = true; }
  check(threw, 'an empty id is refused');
}

// ---------- manifests ----------
{
  const ok = ext.check({ id: 'my-tool', name: 'My Tool', version: '1.2.0', requires: ['other-one', 'my-tool'] }, 'my-tool');
  check(ok.manifest && ok.manifest.main === 'index.js' && ok.manifest.node === null, 'a plain manifest is accepted with defaults');
  check(ok.manifest && JSON.stringify(ok.manifest.requires) === '["other-one"]', 'an extension never requires itself');
  const refused = [
    [{ id: 'My Tool' }, 'my-tool', 'a bad id'],
    [{ id: 'my-tool' }, 'other', 'an id that is not the folder name'],
    [{ id: 'my-tool', main: '../app/js/doc.js' }, 'my-tool', 'a main module outside the folder'],
    [{ id: 'my-tool', main: 'index.html' }, 'my-tool', 'a main module that is not a script'],
    [{ id: 'my-tool', node: 'C:/Windows/x.js' }, 'my-tool', 'a Node module with a drive'],
    [{ id: 'my-tool', apiVersion: ext.API_VERSION + 1 }, 'my-tool', 'a newer extension API'],
    [{ id: 'my-tool', requires: ['Bad Id'] }, 'my-tool', 'a bad requirement'],
    [[], 'x', 'a manifest that is not an object'],
  ];
  for (const [raw, folder, what] of refused) check(ext.check(raw, folder).error, `refuses ${what}`);
}

// ---------- order ----------
{
  const list = ext.order([
    { id: 'c', requires: ['b'] }, { id: 'a', requires: [] }, { id: 'b', requires: ['a'] },
    { id: 'lonely', requires: ['missing'] },
    { id: 'x', requires: ['y'] }, { id: 'y', requires: ['x'] },
    { id: 'z', requires: ['lonely'] },
  ]);
  const at = (id) => list.findIndex((e) => e.id === id);
  check(at('a') < at('b') && at('b') < at('c'), 'requirements come first');
  check(/missing/.test(list[at('lonely')].error || ''), 'a missing requirement is an error');
  check(list[at('x')].error || list[at('y')].error, 'a loop is an error');
  check(/lonely/.test(list[at('z')].error || ''), 'requiring one that can\'t start is an error');
}

// ---------- scan and resolve ----------
{
  const root = mkdtempSync(path.join(tmpdir(), 'ext-test-'));
  const base = path.join(root, 'base'), mine = path.join(root, 'mine');
  const write = (dir, id, manifest, files = {}) => {
    mkdirSync(path.join(dir, id), { recursive: true });
    if (manifest !== null) writeFileSync(path.join(dir, id, 'extension.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
    for (const [f, t] of Object.entries(files)) writeFileSync(path.join(dir, id, f), t);
  };
  try {
    write(base, 'shapes', { id: 'shapes', name: 'Shapes', version: '1.0.0' }, { 'index.js': '' });
    write(base, 'broken', '{ not json');
    write(base, 'plain-folder', null);
    write(mine, 'shapes', { id: 'shapes', name: 'My Shapes', version: '2.0.0' }, { 'index.js': '' });
    const found = ext.scan([{ dir: base, source: 'base' }, { dir: mine, source: 'workspace' }]);
    const shapes = found.find((e) => e.id === 'shapes');
    check(shapes?.name === 'My Shapes' && shapes.source === 'workspace', 'a later root shadows an earlier one');
    check(found.find((e) => e.id === 'broken')?.error, 'an unreadable manifest is listed with its error');
    check(!found.some((e) => e.id === 'plain-folder'), 'a folder without extension.json is not an extension');
    // A shipped extension that was renamed (page-layout is print-pages now):
    // a copy under the old id takes the new one's place, and turning the old id off counts.
    write(base, 'print-pages', { id: 'print-pages', name: 'Print Pages' }, { 'index.js': '' });
    write(mine, 'page-layout', { id: 'page-layout', name: 'Page Layout' }, { 'index.js': '' });
    write(mine, 'needs-layout', { id: 'needs-layout', requires: ['page-layout'] }, { 'index.js': '' });
    const roots = [{ dir: base, source: 'base' }, { dir: mine, source: 'workspace' }];
    const renamed = ext.scan(roots);
    const copy = renamed.find((e) => e.id === 'print-pages');
    check(copy?.source === 'workspace' && !renamed.some((e) => e.id === 'page-layout'), 'a copy made under a former id takes the renamed extension\'s place');
    check(renamed.find((e) => e.id === 'needs-layout')?.requires.join() === 'print-pages' && !renamed.find((e) => e.id === 'needs-layout').error, 'requiring a former id requires the extension now');
    check(!ext.list(roots, ['page-layout']).some((e) => e.id === 'print-pages'), 'turning a former id off turns the extension off');
    check(ext.resolve('print-pages', 'index.js') === null && ext.list(roots).length && ext.resolve('print-pages', 'index.js')?.startsWith(path.join(mine, 'page-layout')), 'a renamed copy\'s files are served from its folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // resolve() works on the base folder's list: nothing outside an extension's folder.
  ext.list();
  check(ext.resolve('no-such-extension', 'index.js') === null, 'an unknown extension resolves to nothing');
}

// ---------- documents keep extension data ----------
{
  const { parseDocument, serialize, newDocument } = await import('../app/js/doc.js');
  const doc = newDocument();
  const obj = {
    id: 'o1', type: 'path', name: 'Thing', nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: true,
    ext: { 'web-frame': { breakpoints: [320, 768] }, 'claimed': { size: 5, junk: '<script>' }, 'Bad Key': 1 },
  };
  doc.layers[0].objects.push(obj);
  doc.ext = { 'web-frame': { site: 'x' } };
  const off = docData.add('claimed', (v) => (Number.isFinite(v?.size) ? { size: v.size } : undefined), 'test');
  const back = parseDocument(serialize(doc));
  const o = back.layers[0].objects.find((x) => x.name === 'Thing');
  check(JSON.stringify(o?.ext?.['web-frame']) === '{"breakpoints":[320,768]}', 'unclaimed extension data is kept as it was');
  check(JSON.stringify(o?.ext?.claimed) === '{"size":5}', 'claimed extension data goes through its cleaner');
  check(!('Bad Key' in (o?.ext || {})), 'a bad extension key is dropped');
  check(back.ext?.['web-frame']?.site === 'x', 'document-level extension data is kept');
  check(o?.nodes?.length === 3, 'an object with extension data keeps its nodes, its fallback drawing');
  off();
  docData.add('claimed', () => { throw new Error('bad cleaner'); }, 'test');
  const quiet = console.error;
  console.error = () => {};
  const again = parseDocument(serialize(doc));
  console.error = quiet;
  check(!again.layers[0].objects.find((x) => x.name === 'Thing')?.ext?.claimed, 'a cleaner that throws drops its key, not the document');
  removeOwner('test');
  // A picture used only inside document data (a symbol's art) is saved with it.
  const { assets } = await import('../app/js/doc.js');
  const lone = newDocument();
  assets.set('symbol-pic', 'data:image/png;base64,iVBORw0KGgo=');
  lone.ext = { symbols: [{ id: 's1', name: 'Star', art: [{ id: 'p1', type: 'path', nodes: [], image: { ref: 'symbol-pic', m: [10, 0, 0, 10, -5, -5] } }], looks: {} }] };
  const saved = JSON.parse(serialize(lone));
  check(saved.assets?.['symbol-pic'], 'a picture used only in a symbol\'s art is saved');
  assets.clear();
  const reread = parseDocument(JSON.stringify(saved));
  check(assets.has('symbol-pic') && reread.ext?.symbols?.[0]?.art?.[0]?.image?.ref === 'symbol-pic', 'and comes back with the document');
}

// Document Chain's description and features never say "unit": the user's
// files are called Unit 1, Unit 2…, and the word would read as one of them.
{
  const m = JSON.parse(readFileSync(new URL('../app/extensions/document-chain/extension.json', import.meta.url), 'utf8'));
  const said = [m.description, ...(m.features || [])].filter((s) => /unit/i.test(String(s)));
  check(!said.length, `Document Chain's extension.json says "unit": ${said.join(' | ')}`);
}

// Only the extension that opens and saves .ai files names Illustrator: what
// the others do is theirs (the user, 2026-12-22).
{
  const dir = new URL('../app/extensions/', import.meta.url);
  for (const id of readdirSync(dir)) {
    if (id === 'format-ai' || id.includes('.')) continue;
    const m = JSON.parse(readFileSync(new URL(`${id}/extension.json`, dir), 'utf8'));
    check(!/illustrator/i.test([m.name, m.description, ...(m.features || [])].join(' ')), `${id}'s extension.json names Illustrator`);
  }
}

// What the Extensions Library calls Core is a list of its own
// (electron/core-extensions.json), so an extension put in the app's folder
// isn't core by lying there. Shipping a new one means adding it to the list.
{
  const core = JSON.parse(readFileSync(new URL('../electron/core-extensions.json', import.meta.url), 'utf8'));
  const dir = new URL('../app/extensions/', import.meta.url);
  const shipped = readdirSync(dir).filter((id) => !id.includes('.'));
  const missing = shipped.filter((id) => !core.includes(id)), gone = core.filter((id) => !shipped.includes(id));
  check(!missing.length, `in app/extensions but not in electron/core-extensions.json: ${missing.join(', ')}`);
  check(!gone.length, `in electron/core-extensions.json but not in app/extensions: ${gone.join(', ')}`);
}

// The chain bar's names drop the words every document shares.
{
  const { shortNames } = await import('../app/extensions/document-chain/names.js');
  const same = (a, b) => JSON.stringify(shortNames(a)) === JSON.stringify(b);
  check(same(['Field Guide Cover and Contents num', 'Field Guide Unit 1 Content num'], ['Cover and Contents', 'Unit 1 Content']), 'shared words go from both ends');
  check(same(['Book 1', 'Book 2'], ['1', '2']) && same(['Alone'], ['Alone']) && same(['Same', 'Same'], ['Same', 'Same']), 'a name is never left empty');
}

console.log(failed ? `extensions: ${failed} failed` : 'extensions: all good');
process.exit(failed ? 1 : 0);
