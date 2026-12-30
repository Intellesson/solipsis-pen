// Puts a package into the official extension library, once it has been read and
// approved: node tools/library-add.js <package> <the library's own checkout>
// writes the package into this app's folder there and its entry in library.json
// (the package's first extension is what it is listed as). It refuses what the
// scan is sure is harmful, what is core and what doesn't say who made it. Nothing is committed or pushed.

const fs = require('fs');
const path = require('path');
const brand = require('../electron/brand');
const { read, hashOf } = require('../electron/ext-package');
const { scan } = require('../electron/ext-check');
const { cleanEntry } = require('../electron/ext-library');
const core = new Set(require('../electron/core-extensions.json'));

const TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function add(file, repo) {
  const bytes = fs.readFileSync(file), { from, extensions } = read(bytes), [main, ...others] = extensions, m = main.manifest;
  if (from) throw new Error(`It was made for ${from}, not ${brand.name}.`);
  if (!String(m.author || '').trim()) throw new Error('It doesn\'t say who made it (author in extension.json).');
  const isCore = extensions.find((e) => core.has(e.id));
  if (isCore) throw new Error(`${isCore.id} is a core extension.`);
  const found = scan(extensions, { sharing: true }), danger = found.filter((f) => f.level === 'danger');
  if (danger.length) throw new Error(`Not taken: ${danger.map((f) => `${f.file}: ${f.what}`).join('; ')}`);
  const icon = main.files.find((f) => f.path === m.icon) || main.files.find((f) => f.path === 'icon.svg');
  const entry = cleanEntry({
    id: main.id, name: m.name, version: m.version, author: m.author, description: m.description, category: m.category, features: m.features,
    icon: icon && icon.bytes.length < 100000 ? `data:${TYPES[path.extname(icon.path).slice(1).toLowerCase()]};base64,${icon.bytes.toString('base64')}` : '',
    with: others.map((e) => e.id), file: `${main.id}.${brand.packExt}`, size: bytes.length, sha256: hashOf(bytes),
  });
  if (!entry) throw new Error('Its name, version (1.2.3) or size won\'t do for the library.');
  const dir = path.join(repo, brand.library.folder), list = path.join(dir, 'library.json');
  fs.mkdirSync(dir, { recursive: true });
  const all = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, 'utf8')) : { format: 'extension-library', version: 1, extensions: [] };
  all.extensions = [...all.extensions.filter((e) => e.id !== entry.id), entry].sort((a, b) => (a.id < b.id ? -1 : 1));
  fs.writeFileSync(path.join(dir, entry.file), bytes);
  fs.writeFileSync(list, `${JSON.stringify(all, null, 2)}\n`);
  return { entry, found };
}

module.exports = { add };
if (require.main === module) {
  const [, , file, repo] = process.argv;
  try {
    if (!file || !repo) throw new Error('node tools/library-add.js <package> <the library\'s checkout>');
    const { entry, found } = add(file, repo);
    console.log(`${entry.name} ${entry.version} is in the library.`);
    for (const f of found) console.log(`  ${f.level}: ${f.file || ''} ${f.what}`);
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
