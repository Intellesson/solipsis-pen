// Extension packages: one or more of the user's extensions in a single file
// (brand.packExt) to share. Gzipped JSON, so nothing in it is a path or a
// program until it has been looked at here:
//
//   { format, version: 1, extensions: [{ id, files: [{ path, text | data }] }] }
//
// text is a text file as it is, data any other in base64. No electron here
// (test/ext-package.mjs). A package comes from anywhere, so unpack() takes only
// what an extension can be made of: known kinds of file, plain relative names,
// a manifest that passes extensions.check(). Refused outright: a Node module
// (it would run outside the page's limits), programs and WebAssembly (nobody
// can read them), and files agents take orders from (CLAUDE.md, AGENTS.md).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const brand = require('./brand');
const { check, renamed } = require('./extensions');

const FORMAT = `${brand.id}-extensions`;
const MAX_FILE = 64 * 1048576, MAX_OPEN = 128 * 1048576, MAX_FILES = 1000, MAX_EXTENSIONS = 100;
const TEXT = new Set(['js', 'mjs', 'json', 'css', 'svg', 'html', 'md', 'txt', 'csv']);
const starts = (...bytes) => (b) => bytes.every((v, i) => b[i] === v);
const ascii = (at, s) => (b) => b.toString('latin1', at, at + s.length) === s;
const BINARY = {
  png: starts(0x89, 0x50, 0x4e, 0x47), jpg: starts(0xff, 0xd8, 0xff), jpeg: starts(0xff, 0xd8, 0xff),
  gif: ascii(0, 'GIF8'), webp: ascii(8, 'WEBP'), woff: ascii(0, 'wOFF'), woff2: ascii(0, 'wOF2'),
  ttf: starts(0, 1, 0, 0), otf: ascii(0, 'OTTO'), wav: ascii(0, 'RIFF'), ogg: ascii(0, 'OggS'),
  mp3: (b) => ascii(0, 'ID3')(b) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
};
const NAME = /^[A-Za-z0-9_-][\w.-]*(\/[A-Za-z0-9_-][\w.-]*){0,8}$/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const ORDERS = /^(claude|agents|gemini)(\.\w+)?\.md$/i;
const kindOf = (p) => path.posix.extname(p).slice(1).toLowerCase();

const fail = (message) => { throw Object.assign(new Error(message), { plain: true }); };

// Why a file can't go in a package, or null.
function refused(name, bytes) {
  if (name.length > 200 || !NAME.test(name) || name.split('/').some((s) => RESERVED.test(s) || s.endsWith('.'))) return 'its name isn\'t allowed';
  if (name.split('/').some((s) => ORDERS.test(s))) return 'it gives instructions to agents';
  const kind = kindOf(name);
  if (TEXT.has(kind)) {
    if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) return 'it isn\'t plain text, though its name says so';
    return null;
  }
  if (!Object.hasOwn(BINARY, kind)) return `files of its kind (${kind || 'none'}) aren't allowed`;
  return BINARY[kind](bytes) ? null : 'it isn\'t what its name says';
}

// An extension's files, checked: { id, manifest, files: [{ path, bytes }] }.
function checked(id, files) {
  const seen = new Set();
  for (const f of files) {
    const low = f.path.toLowerCase();
    if (seen.has(low)) fail(`${id}: ${f.path} is there twice.`);
    seen.add(low);
  }
  const raw = files.find((f) => f.path === 'extension.json');
  if (!raw) fail(`${id} has no extension.json.`);
  let json;
  try { json = JSON.parse(raw.bytes.toString('utf8')); } catch { fail(`${id}: its extension.json can't be read.`); }
  const { manifest, error } = check(json, id);
  if (error) fail(`${id}: ${error}.`);
  if (manifest.node) fail(`${manifest.name} brings a part that runs outside the app's page, which can't be shared.`);
  if (!files.some((f) => f.path === manifest.main)) fail(`${manifest.name}: its main file, ${manifest.main}, is missing.`);
  return { id, manifest, files };
}

// Reads extensions from their folders: [{ id, dir }]. Resolves { extensions,
// left: [files that don't go, with why] }. Hidden files are passed over.
function collect(list) {
  const left = [];
  if (list.length > MAX_EXTENSIONS) fail('That is too many extensions for one package.');
  const extensions = list.map(({ id, dir }) => {
    const files = [];
    const walk = (at, rel) => {
      for (const e of fs.readdirSync(at, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const name = rel ? `${rel}/${e.name}` : e.name, full = path.join(at, e.name);
        if (e.isDirectory()) { walk(full, name); continue; }
        if (!e.isFile()) { left.push(`${id}/${name}: it is a link`); continue; }
        const bytes = fs.readFileSync(full), why = refused(name, bytes);
        if (why) left.push(`${id}/${name}: ${why}`); else files.push({ path: name, bytes });
      }
    };
    walk(dir, '');
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    return checked(id, files);
  });
  return { extensions, left };
}

function pack(extensions) {
  const json = JSON.stringify({
    format: FORMAT, app: brand.name, version: 1,
    extensions: extensions.map((e) => ({ id: e.id, files: e.files.map((f) => (TEXT.has(kindOf(f.path)) ? { path: f.path, text: f.bytes.toString('utf8') } : { path: f.path, data: f.bytes.toString('base64') })) })),
  });
  if (json.length > MAX_OPEN) fail('That is too much for one package.');
  const bytes = zlib.gzipSync(json, { level: 9 });
  if (bytes.length > MAX_FILE) fail('That is too much for one package.');
  return bytes;
}

// { from, extensions } in a package's bytes: from is '' for one made for this
// app, else the name of the app of the suite it was made for (they share the
// file's extension, and one may work in another). Throws, in words for the user, on
// anything that isn't exactly what pack() makes.
function read(bytes) {
  if (bytes.length > MAX_FILE) fail('The package is too large.');
  let v;
  try { v = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: MAX_OPEN }).toString('utf8')); } catch { fail('The file is damaged, or it isn\'t an extension package.'); }
  if (!/^[a-z][a-z0-9-]*-extensions$/.test(v?.format) || !Array.isArray(v.extensions) || !v.extensions.length) fail('This isn\'t an extension package.');
  if (v.version !== 1) fail('The package was made by a newer version of the app.');
  if (v.extensions.length > MAX_EXTENSIONS) fail('The package holds too many extensions.');
  const from = v.format === FORMAT ? '' : typeof v.app === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} .-]{0,39}$/u.test(v.app) && v.app !== brand.name ? v.app : 'another app';
  const ids = new Set();
  let count = 0;
  const one = (e) => {
    const id = e?.id;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{1,40}$/.test(id) || !Array.isArray(e.files)) fail('The package is damaged.');
    if (ids.has(renamed(id))) fail(`The package holds ${id} twice.`);
    ids.add(renamed(id));
    count += e.files.length;
    if (count > MAX_FILES) fail('The package holds too many files.');
    return checked(id, e.files.map((f) => {
      const text = typeof f?.text === 'string';
      if (typeof f?.path !== 'string' || (!text && typeof f.data !== 'string')) fail('The package is damaged.');
      const data = Buffer.from(text ? f.text : f.data, text ? 'utf8' : 'base64'), why = refused(f.path, data);
      if (why) fail(`The package can't be used: ${id}/${f.path.slice(0, 80)}, ${why}.`);
      return { path: f.path, bytes: data };
    }));
  };
  try { return { from, extensions: v.extensions.map(one) }; } catch (err) {
    if (from && err.plain) fail(`This package was made for ${from} and can't be used in ${brand.name}. ${err.message}`);
    throw err;
  }
}
const unpack = (bytes) => read(bytes).extensions;

const hashOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const isText = (p) => TEXT.has(kindOf(p));

module.exports = { FORMAT, collect, pack, read, unpack, refused, hashOf, isText };
