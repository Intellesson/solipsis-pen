// The program's name lives in app/brand.json only. This checks that:
//  - the page's rules (app/js/brand.js) and the main process's
//    (electron/brand.js) derive the same things from it,
//  - the main process knows an .ai we wrote (text form) by the current mark,
//    and stops knowing it once the native data changes,
//  - no code names the program, its ids or extensions outside brand.json (the
//    docs may).
// The last check looks for the name, each id and extension as whole words, matching case,
// so a name that is an ordinary word would need it narrowed.
// Run: node test/brand.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as page from '../app/js/brand.js';

const require = createRequire(import.meta.url);
const main = require('../electron/brand.js');
const { isOwnAi } = require('../electron/ai-container.js');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };

// ---------- both sides agree ----------
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check(page.NAME === main.name, 'name');
check(page.ID === main.id && same(page.IDS, main.ids), 'ids');
check(page.EXT === main.ext && same(page.EXTS, main.exts), 'extensions');
check(page.DOC_TYPE === main.docType, 'document type name');
check(page.CHAIN_EXT === main.chainExt, 'chain extension');
check(page.PACK_EXT === main.packExt, 'package extension');
check(page.MARK === main.mark && same(page.MARKS, main.marks), '.ai marks');
check(page.MCP === main.mcp, 'MCP server name');

// ---------- an .ai we wrote, text form ----------
const sha = (b) => createHash('sha256').update(b).digest();
const native = Buffer.from('%!PS-Adobe-3.0\r\n%%Creator: Adobe Illustrator(R) 24.0\r\n%%EOF\r\n', 'latin1');
const hash = sha(sha(native)).toString('hex');
const own = Buffer.from(`%${main.mark}_Document: ${hash}\r\n%AAAA\r\n%${main.mark}_End\r\n`, 'latin1');
check(isOwnAi(Buffer.concat([native, own])), 'an .ai with our mark is ours');
const changed = Buffer.from(native.toString('latin1').replace('24.0', '25.0'), 'latin1');
check(!isOwnAi(Buffer.concat([changed, own])), 'an .ai saved over since is not ours');

// ---------- an .ai we wrote, PDF form ----------
const { wrap } = require('../electron/ai-container.js');
const { PDFDocument } = require('pdf-lib');
const blank = await PDFDocument.create();
blank.addPage([100, 100]);
const pdf = await wrap({ form: 'pdf', pdf: await blank.save(), blocks: [native], hash, own: { json: new Uint8Array([120, 156, 3, 0, 0, 0, 0, 1]), pictures: [] } });
check(pdf.includes(`/${main.mark}Hash`), 'the PDF form carries our mark');
check(isOwnAi(pdf), 'a PDF-form .ai with our mark is ours');

// ---------- nothing else names the program ----------
const SKIP = new Set(['node_modules', 'dist', '.git', 'vendor']);
const FILES = /\.(js|mjs|cjs|json|html|css)$/;
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (FILES.test(name)) files.push(p);
  }
};
for (const d of ['app', 'electron', 'test']) walk(path.join(root, d));
files.push(path.join(root, 'package.json'), path.join(root, 'electron-builder.config.js'));
const brandFile = path.join(root, 'app', 'brand.json');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = [main.name, ...main.ids, ...main.marks, ...main.exts, main.chainExt, main.packExt];
const named = new RegExp(`\\b(${[...new Set(words)].map(escape).join('|')})\\b`);
for (const f of files) {
  if (f === brandFile) continue;
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    const m = named.exec(line);
    if (m) check(false, `${path.relative(root, f)}:${i + 1} names the program ("${m[1]}"): use brand.js / electron/brand.js`);
  });
}

console.log(failed ? `${failed} failed` : `brand: all good (${files.length} files checked)`);
process.exit(failed ? 1 : 0);
