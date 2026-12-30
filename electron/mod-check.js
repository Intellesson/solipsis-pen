// Keeping the user's mods working as the app changes under them.
//
// A mod (a unit of the workspace: an extension folder, or a file under app/
// that replaces a shipped one) leans on parts of the app as shipped: modules
// and the names it imports from them, the extension api's members, CSS
// classes, ids and custom properties, and for a fork or a replaced file the
// shipped original. What it leans on is recorded with a fingerprint of each
// part as it was when the mod was written (or last marked as updated). On
// every start, and after every change to the workspace, the parts are looked
// at again: one that is gone will break the mod, one that changed may. Those
// are told to the user's agent (the workspace's CLAUDE.md and AGENTS.md,
// .updates/ with the old and new code, and the agent tools' answers) and to
// the user (the Changes panel), until the agent or the user says the mod is
// up to date.
//
// The app's half of the bargain is app/compat.json: a module that moves
// keeps answering at its old path (main.js serves a stub made by stubFor()),
// and a name that goes is listed with what to use instead.
//
// A copy of a shipped extension, or a replaced app file, whose original
// changed can also take the update by merging (mergeOf(): the original it was
// made from, the original now and the user's, file by file and line by line),
// which the user chooses in the Changes panel beside keeping theirs or taking
// the new one (main.js modChoice()).
//
// State, outside the workspace's versions: mod-check.json in the user data
// folder ({ units: { unit: { deps: { dep: fingerprint } } }, apiKeys }), and
// mod-bases/, the texts fingerprints stand for, so the old code can be shown.
//
// No Electron here, so test/mod-check.mjs runs it in Node.

const fs = require('fs');
const path = require('path');
const { renamed } = require('./extensions');
const crypto = require('crypto');

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

// ---------- reading JavaScript ----------

const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof']);

// The source with its comments taken out (newlines kept), and where each
// top-level statement starts: a line that begins at column 0, outside any
// bracket, string or template, and doesn't carry on the one before. The
// app's modules are written that way.
function skim(src) {
  let out = '', i = 0, depth = 0, last = '', word = '';
  const n = src.length, starts = [];
  const stack = [];                  // template literals open around us: the depth each ${ began at
  const atLineStart = () => out.length === 0 || out[out.length - 1] === '\n';
  // last: the last character that isn't space; word: the identifier it ends.
  const put = (s) => {
    for (const ch of s) {
      out += ch;
      if (/\s/.test(ch)) continue;
      word = /[\w$]/.test(ch) ? (/[\w$]/.test(last) && out[out.length - 2] === last ? word + ch : ch) : '';
      last = ch;
    }
  };
  while (i < n) {
    const ch = src[i], next = src[i + 1];
    if (depth === 0 && !stack.length && atLineStart() && ch && !/[\s})\].,?:+\-*/&|=<>]/.test(ch)) starts.push(out.length);
    if (ch === '/' && next === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const body = src.slice(i, end < 0 ? n : end + 2);
      out += body.replace(/[^\n]/g, '');
      i += body.length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && src[j] !== ch && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      put(src.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === '`') { i = template(i + 1); continue; }
    if (ch === '/' && (!last || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || KEYWORDS_BEFORE_REGEX.has(word))) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') cls = true;
        else if (src[j] === ']') cls = false;
        else if (src[j] === '/' && !cls) break;
        j++;
      }
      j++;
      while (j < n && /[a-z]/i.test(src[j])) j++;
      put(src.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === ']') {
      if (ch === '}' && stack.length && stack[stack.length - 1] === depth) {
        stack.pop();
        depth--;
        put('}');
        i = template(i + 1);
        continue;
      }
      depth = Math.max(0, depth - 1);
    }
    put(ch);
    i++;
  }
  return { code: out, starts };

  // Reads a template literal from just inside its backtick (or just after a
  // ${ … } inside one); returns where to go on from.
  function template(j) {
    let s = j === i + 1 && src[i] === '`' ? '`' : '';
    while (j < n) {
      if (src[j] === '\\') { s += src.slice(j, j + 2); j += 2; continue; }
      if (src[j] === '`') { put(s + '`'); return j + 1; }
      if (src[j] === '$' && src[j + 1] === '{') {
        put(s + '${');
        depth++;
        stack.push(depth);
        return j + 2;
      }
      s += src[j];
      j++;
    }
    put(s);
    return j;
  }
}

// The top-level statements of a module: [{ text (no comments), raw (as written) }].
function statements(src) {
  const { code, starts } = skim(src);
  // Map positions in the comment-free code back to the source, line by line.
  const codeLines = [0], srcLines = [0];
  for (let k = 0; k < code.length; k++) if (code[k] === '\n') codeLines.push(k + 1);
  for (let k = 0; k < src.length; k++) if (src[k] === '\n') srcLines.push(k + 1);
  const lineOf = (pos) => { let lo = 0, hi = codeLines.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (codeLines[mid] <= pos) lo = mid; else hi = mid - 1; } return lo; };
  return starts.map((s, k) => {
    const e = k + 1 < starts.length ? starts[k + 1] : code.length;
    const a = lineOf(s), b = k + 1 < starts.length ? lineOf(e) : srcLines.length;
    // The comment lines before the next statement are its, not this one's.
    const raw = src.slice(srcLines[a], b < srcLines.length ? srcLines[b] : src.length).split('\n');
    while (raw.length > 1 && /^\s*(\/\/.*)?\r?$/.test(raw[raw.length - 1])) raw.pop();
    return { text: code.slice(s, e), raw: raw.join('\n').replace(/\s+$/, '') };
  });
}

const squash = (s) => s.replace(/\s+/g, ' ').trim();

// A module's exports: Map name -> { text, raw } for what it declares, or
// { from, name } for what it passes on from another module; '*' entries
// (export * from) are listed in `all`.
function exportsOf(src) {
  const names = new Map(), all = [];
  const stmts = statements(src);
  const local = new Map();   // declared names -> statement
  for (const st of stmts) {
    const t = st.text;
    let m;
    if ((m = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(t))) local.set(m[1], st);
    else if ((m = /^(?:export\s+)?class\s+([\w$]+)/.exec(t))) local.set(m[1], st);
    else if (/^(?:export\s+)?(?:const|let|var)\s/.test(t)) {
      for (const d of declared(t.replace(/^(?:export\s+)?(?:const|let|var)\s+/, ''))) local.set(d, st);
    }
  }
  for (const st of stmts) {
    const t = st.text;
    let m;
    if (!t.startsWith('export')) continue;
    if ((m = /^export\s+default\b/.exec(t))) { names.set('default', { text: squash(t), raw: st.raw }); continue; }
    if ((m = /^export\s+\*\s+from\s+['"]([^'"]+)['"]/.exec(t))) { all.push(m[1]); continue; }
    if ((m = /^export\s+\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/.exec(t))) { names.set(m[1], { from: m[2], name: '*' }); continue; }
    if ((m = /^export\s*\{([^}]*)\}\s*(?:from\s+['"]([^'"]+)['"])?/.exec(t))) {
      for (const part of m[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        const [orig, as = orig] = part.split(/\s+as\s+/).map((x) => x.trim());
        if (m[2]) names.set(as, { from: m[2], name: orig });
        else { const d = local.get(orig); names.set(as, d ? { text: squash(d.text), raw: d.raw } : { text: '', raw: '' }); }
      }
      continue;
    }
    if ((m = /^export\s+(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(t)) || (m = /^export\s+class\s+([\w$]+)/.exec(t))) {
      names.set(m[1], { text: squash(t), raw: st.raw });
      continue;
    }
    if (/^export\s+(?:const|let|var)\s/.test(t)) {
      for (const d of declared(t.replace(/^export\s+(?:const|let|var)\s+/, ''))) names.set(d, { text: squash(t), raw: st.raw });
    }
  }
  return { names, all };
}

// The names a const/let/var statement declares (top level of its declarators).
function declared(rest) {
  const out = [];
  let depth = 0, at = 0;
  const parts = [];
  for (let k = 0; k < rest.length; k++) {
    const ch = rest[k];
    if ('{(['.includes(ch)) depth++;
    else if ('})]'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) { parts.push(rest.slice(at, k)); at = k + 1; }
    else if (ch === ';' && depth === 0) break;
  }
  parts.push(rest.slice(at));
  for (const p of parts) {
    const lhs = p.split('=')[0].trim();
    if (/^[\w$]+$/.test(lhs)) out.push(lhs);
    else if (/^[{[]/.test(lhs)) for (const x of lhs.slice(1, -1).split(',')) { const nm = x.split(':').pop().split('=')[0].trim().replace(/^\.\.\./, ''); if (/^[\w$]+$/.test(nm)) out.push(nm); }
  }
  return out;
}

// What a mod's module takes from elsewhere: [{ spec, names: [..] | null }]
// (null: the whole module, as a dynamic import that can't be followed), and
// the api members it uses.
function importsOf(src) {
  const { code } = skim(src);
  const out = [];
  const re = /\bimport\s+([\w$*{][^;]*?)\s+from\s*(['"])([^'"]+)\2/g;
  let m;
  while ((m = re.exec(code))) {
    const clause = m[1], names = [];
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) for (const p of brace[1].split(',').map((x) => x.trim()).filter(Boolean)) names.push(p.split(/\s+as\s+/)[0].trim());
    const def = /^([\w$]+)\s*(,|$)/.exec(clause.trim());
    if (def) names.push('default');
    const ns = /\*\s+as\s+([\w$]+)/.exec(clause);
    if (ns) {
      const used = new Set();
      const use = new RegExp(`\\b${ns[1].replace(/\$/g, '\\$')}\\.([\\w$]+)`, 'g');
      let u;
      while ((u = use.exec(code))) used.add(u[1]);
      names.push(...used);
    }
    out.push({ spec: m[3], names });
  }
  const ex = /\bexport\s*(?:\*|\{([^}]*)\})\s*from\s*(['"])([^'"]+)\2/g;
  while ((m = ex.exec(code))) out.push({ spec: m[3], names: m[1] ? m[1].split(',').map((p) => p.trim().split(/\s+as\s+/)[0]).filter(Boolean) : null });
  const dyn = /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
  while ((m = dyn.exec(code))) {
    // const { a, b } = await import('x') names what it takes; otherwise the whole module.
    const before = code.slice(Math.max(0, m.index - 200), m.index);
    const take = /\{([^{}]*)\}\s*=\s*(?:await\s*)?$/.exec(before);
    out.push({ spec: m[2], names: take ? take[1].split(',').map((p) => p.split(':')[0].trim()).filter((x) => /^[\w$]+$/.test(x)) : null });
  }
  // The api: the parameter activate() is given (api unless named otherwise).
  const act = /\bactivate\s*(?:=\s*(?:async\s*)?)?\(\s*([\w$]+)/.exec(code) || /\bactivate\s*\(\s*([\w$]+)/.exec(code);
  const apiName = act ? act[1] : 'api';
  const api = new Set();
  const use = new RegExp(`\\b${apiName.replace(/\$/g, '\\$')}\\.([\\w$]+)(?:\\.([\\w$]+))?`, 'g');
  while ((m = use.exec(code))) api.add(m[2] && /^[a-z]/.test(m[2]) && GROUPED.has(m[1]) ? `${m[1]}.${m[2]}` : m[1]);
  // Elements it finds in the app's page.
  const css = new Set();
  const sel = /\b(?:querySelector(?:All)?|closest|matches)\s*\(\s*(['"`])([^'"`]+)\1/g;
  while ((m = sel.exec(code))) for (const nm of selectorNames(m[2])) css.add(nm);
  const byId = /\b(?:getElementById|\$)\s*\(\s*(['"])([\w-]+)\1\s*\)/g;
  while ((m = byId.exec(code))) css.add(`#${m[2]}`);
  return { imports: out, api: [...api], css: [...css] };
}
// The api's members that hold others (api.tools.add); the rest are used whole.
const GROUPED = new Set(['tools', 'commands', 'menus', 'formats', 'panels', 'properties', 'doc', 'render', 'agent', 'editor']);

// ---------- reading CSS ----------

// Class names, ids and custom properties a selector list names.
function selectorNames(sel) {
  const out = [];
  const s = sel.replace(/\[[^\]]*\]/g, ' ').replace(/(['"]).*?\1/g, ' ');
  let m;
  const re = /(?:^|[^\w-])([.#])(-?[_a-zA-Z][\w-]*)/g;
  while ((m = re.exec(s))) out.push(`${m[1]}${m[2]}`);
  return out;
}

// What a stylesheet leans on: the classes and ids its selectors name, the
// custom properties it reads (var(--x)) and those it sets that the app reads
// (a theme setting --accent).
function cssUses(src) {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*(['"]?)[\s\S]*?\1\s*\)/g, 'url()');
  const out = new Set();
  let depth = 0, at = 0;
  const atRule = [];     // depths at which an at-rule's block is open
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === '{') {
      const prelude = text.slice(at, k).trim();
      const insideRule = depth > 0 && !atRule.includes(depth);
      if (prelude.startsWith('@')) atRule.push(depth + 1);
      else if (!insideRule) for (const nm of selectorNames(prelude)) out.add(nm);
      depth++;
      at = k + 1;
    } else if (ch === '}') {
      const body = text.slice(at, k);
      declarations(body);
      if (atRule[atRule.length - 1] === depth) atRule.pop();
      depth = Math.max(0, depth - 1);
      at = k + 1;
    } else if (ch === ';' && depth > 0 && !atRule.includes(depth)) {
      declarations(text.slice(at, k));
      at = k + 1;
    }
  }
  return [...out];
  function declarations(body) {
    let m;
    const reads = /var\(\s*(--[\w-]+)/g;
    while ((m = reads.exec(body))) out.add(m[1]);
    const sets = /(?:^|[;{\s])(--[\w-]+)\s*:/g;
    while ((m = sets.exec(body))) out.add(m[1]);
  }
}

// ---------- the app as shipped ----------

// Where a module a mod imports lives in the shipped app, or null when it
// isn't the app's (the mod's own files, another mod's).
function shippedFile(spec, appDir, shippedIds) {
  let m;
  if ((m = /^\/(js|vendor)\/(.+)$/.exec(spec))) return path.join(appDir, m[1], m[2]);
  if ((m = /^\/ext\/([a-z][a-z0-9-]{1,40})\/(.+)$/.exec(spec)) && shippedIds.has(m[1])) return path.join(appDir, 'extensions', m[1], m[2]);
  return null;
}

function readCompat(appDir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(appDir, 'compat.json'), 'utf8'));
    return { moved: c.moved && typeof c.moved === 'object' ? c.moved : {}, removed: Array.isArray(c.removed) ? c.removed : [] };
  } catch { return { moved: {}, removed: [] }; }
}

// A forwarding module for a moved one: every name it had, from where it is
// now (the first of the new places that has it). null when spec didn't move.
function stubFor(spec, appDir) {
  const { moved } = readCompat(appDir);
  const to = moved[spec];
  if (!to) return null;
  const targets = [].concat(to.to || to);
  const take = to.names ? new Set(to.names) : null;
  const shippedIds = new Set(fs.readdirSync(path.join(appDir, 'extensions')).filter((d) => isDir(path.join(appDir, 'extensions', d))));
  const seen = new Set(), lines = [`// ${spec} moved; kept so what imports it still works (app/compat.json).`];
  for (const t of targets) {
    const file = shippedFile(t, appDir, shippedIds);
    const src = file && readText(file);
    if (!src) continue;
    const { names, all } = exportsOf(src);
    const list = [...names.keys()].filter((nm) => !seen.has(nm) && (!take || take.has(nm)));
    list.forEach((nm) => seen.add(nm));
    if (list.length) lines.push(`export { ${list.map((nm) => (nm === 'default' ? 'default' : nm)).join(', ')} } from ${JSON.stringify(t)};`);
    if (all.length && !take) lines.push(`export * from ${JSON.stringify(t)};`);
  }
  return lines.join('\n') + '\n';
}

// Looks things up in the shipped app, reading each file once per check.
function shipped(appDir) {
  const cache = new Map();
  const shippedIds = new Set(isDir(path.join(appDir, 'extensions')) ? fs.readdirSync(path.join(appDir, 'extensions')).filter((d) => isDir(path.join(appDir, 'extensions', d))) : []);
  const compat = readCompat(appDir);
  let words = null;
  const moduleOf = (spec) => {
    if (cache.has(spec)) return cache.get(spec);
    let file = shippedFile(spec, appDir, shippedIds), mod = null;
    const src = file && readText(file);
    if (src != null) mod = { file, src, ...exportsOf(src) };
    else if (compat.moved[spec]) mod = { moved: [].concat(compat.moved[spec].to || compat.moved[spec]) };
    cache.set(spec, mod);
    return mod;
  };
  // An export's text, following re-exports and moves: { text, raw } or null.
  const exportText = (spec, name, depth = 0) => {
    if (depth > 8) return null;
    const mod = moduleOf(spec);
    if (!mod) return null;
    if (mod.moved) {
      for (const t of mod.moved) { const r = exportText(t, name, depth + 1); if (r) return r; }
      return null;
    }
    const e = mod.names.get(name);
    if (e?.from) return e.name === '*' ? { text: `* from ${e.from}`, raw: '' } : exportText(resolveSpec(e.from, spec), e.name, depth + 1);
    if (e) return e;
    for (const a of mod.all) { const r = exportText(resolveSpec(a, spec), name, depth + 1); if (r) return r; }
    return null;
  };
  // Every word in the app's markup, styles and scripts: what a class, an id
  // or a custom property must be among to still mean anything.
  const hasWord = (w) => {
    if (!words) {
      words = new Set();
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) { if (e.name !== 'vendor') walk(f); }
          else if (/\.(js|css|html)$/.test(e.name)) for (const m of readText(f).matchAll(/-{0,2}[A-Za-z_][\w-]*/g)) words.add(m[0]);
        }
      };
      walk(appDir);
    }
    return words.has(w);
  };
  return { appDir, shippedIds, compat, moduleOf, exportText, hasWord };
}

// A relative specifier inside a shipped module, as the page would serve it.
function resolveSpec(spec, from) {
  if (!spec.startsWith('.')) return spec;
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
}

// ---------- a mod's dependencies ----------

const listFiles = (d, rel = '') => {
  const out = [];
  for (const e of fs.readdirSync(path.join(d, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(d, r));
    else out.push(r);
  }
  return out;
};

// The workspace's units: extension folders and replaced app files.
function unitsOf(workspaceDir) {
  const out = [];
  const ext = path.join(workspaceDir, 'extensions');
  if (isDir(ext)) for (const id of fs.readdirSync(ext)) if (isDir(path.join(ext, id))) out.push(`extensions/${id}`);
  const app = path.join(workspaceDir, 'app');
  if (isDir(app)) for (const f of listFiles(app)) out.push(`app/${f}`);
  return out.sort();
}

// dep keys: 'export:/js/x.js#name', 'module:/js/x.js', 'api:tools.add',
// 'css:.tool' / 'css:#toolbar' / 'css:--accent', 'fork:<id>', 'file:<path>'.
function depsOf(unit, workspaceDir, app) {
  const deps = new Set();
  const full = path.join(workspaceDir, unit);
  let own = null;
  const fromJs = (src) => {
    const { imports, api, css } = importsOf(src);
    for (const { spec, names } of imports) {
      if (own && spec.startsWith(`/ext/${own}/`)) continue;
      if (!app.moduleOf(spec) && !shippedFile(spec, app.appDir, app.shippedIds) && !app.compat.moved[spec]) continue;
      if (!names) deps.add(`module:${spec}`);
      else for (const nm of names) deps.add(`export:${spec}#${nm}`);
      if (names && !names.length) deps.add(`module:${spec}`);
    }
    for (const a of api) deps.add(`api:${a}`);
    for (const c of css) deps.add(`css:${c}`);
  };
  const ext = /^extensions\/([^/]+)$/.exec(unit);
  own = ext?.[1] || null;
  if (ext) {
    if (app.shippedIds.has(renamed(ext[1]))) deps.add(`fork:${ext[1]}`);
    for (const f of listFiles(full)) {
      const src = /\.(m?js|css)$/.test(f) ? readText(path.join(full, f)) : null;
      if (src == null) continue;
      if (f.endsWith('.css')) for (const c of cssUses(src)) deps.add(`css:${c}`);
      else fromJs(src);
    }
  } else {
    const rel = unit.slice('app/'.length);
    if (isFile(path.join(app.appDir, rel))) deps.add(`file:${rel}`);
    const src = /\.(m?js|css)$/.test(rel) ? readText(full) : null;
    if (src != null && !isFile(path.join(app.appDir, rel))) {
      if (rel.endsWith('.css')) for (const c of cssUses(src)) deps.add(`css:${c}`);
      else fromJs(src);
    }
  }
  return [...deps].sort();
}

// What a dependency is in the app now: { fp, text, files } (fp null: gone).
function lookAt(dep, app, apiKeys) {
  let m;
  if ((m = /^export:(.+)#(.+)$/.exec(dep))) {
    const r = app.exportText(m[1], m[2]);
    return r ? { fp: hash(r.text), text: r.raw || r.text } : { fp: null };
  }
  if ((m = /^module:(.+)$/.exec(dep))) {
    const mod = app.moduleOf(m[1]);
    if (!mod) return { fp: null };
    if (mod.moved) return { fp: hash(`moved ${mod.moved.join(' ')}`), text: '' };
    return { fp: hash(squash(skim(mod.src).code)), text: mod.src };
  }
  if ((m = /^api:(.+)$/.exec(dep))) {
    if (!apiKeys) return null;     // not known yet: left as it was
    return { fp: apiKeys.includes(m[1]) ? 'there' : null };
  }
  if ((m = /^css:(.+)$/.exec(dep))) return { fp: app.hasWord(m[1].replace(/^[.#]/, '')) ? 'there' : null };
  if ((m = /^fork:(.+)$/.exec(dep))) {
    // A copy made under a shipped extension's former id is measured from it under its id now.
    const d = path.join(app.appDir, 'extensions', renamed(m[1]));
    if (!isDir(d)) return { fp: null };
    const files = {};
    for (const f of listFiles(d)) files[f] = fs.readFileSync(path.join(d, f));
    return { fp: hash(Object.keys(files).sort().map((f) => `${f}\0${hash(files[f])}`).join('\n')), files };
  }
  if ((m = /^file:(.+)$/.exec(dep))) {
    const f = path.join(app.appDir, m[1]);
    const data = isFile(f) ? fs.readFileSync(f) : null;
    return data ? { fp: hash(data), files: { [path.basename(m[1])]: data } } : { fp: null };
  }
  return null;
}

// ---------- merging the app's update into a copy ----------
// A copy of a shipped extension, or a replaced app file, has three versions
// once the app's original changes under it: the original it was made from
// (kept in mod-bases/), the original now, and the user's. Merging carries the
// app's changes into the user's copy and keeps theirs. File by file: a file
// only one side changed takes that side's; one both changed is merged line by
// line (diff3); what can't be merged is a conflict, for an agent to settle.

const diff3Merge = require('diff3');
const splitLines = (s) => (s.match(/^.*(\r?\n|$)/gm) || []).filter(Boolean);
const decoder = new TextDecoder('utf-8', { fatal: true });
const textOf = (buf) => { if (buf.includes(0)) return null; try { return decoder.decode(buf); } catch { return null; } };
const same = (a, b) => (a == null ? b == null : b != null && Buffer.compare(a, b) === 0);

// Two texts' changes from one original: { clean, text } (conflicts marked).
function mergeText(original, mine, theirs) {
  const out = [];
  let clean = true;
  const side = (lines) => { const t = lines.join(''); return t && !t.endsWith('\n') ? `${t}\n` : t; };
  for (const part of diff3Merge(splitLines(mine), splitLines(original), splitLines(theirs))) {
    if (part.ok) { out.push(...part.ok); continue; }
    clean = false;
    out.push('<<<<<<< yours\n', side(part.conflict.a), '||||||| the original\n', side(part.conflict.o), '=======\n', side(part.conflict.b), ">>>>>>> the app's update\n");
  }
  return { clean, text: out.join('') };
}

// Three sets of files ({ path: Buffer }, a missing path is a file that isn't
// there): { files: every file of the result, conflicts: [{ file, why }],
// marked: { file: text with its conflicts marked } }. Where a file conflicts,
// the result holds the user's.
function mergeFiles(original, mine, theirs) {
  const files = {}, conflicts = [], marked = {};
  for (const f of [...new Set([...Object.keys(original), ...Object.keys(mine), ...Object.keys(theirs)])].sort()) {
    const o = original[f], m = mine[f], t = theirs[f];
    let take = m;
    if (same(m, t) || same(o, t)) take = m;
    else if (same(o, m)) take = t;
    else if (o && m && t) {
      const [to, tm, tt] = [textOf(o), textOf(m), textOf(t)];
      if (to == null || tm == null || tt == null) conflicts.push({ file: f, why: 'changed on both sides, and not text' });
      else {
        const r = mergeText(to, tm, tt);
        if (r.clean) take = Buffer.from(r.text);
        else { conflicts.push({ file: f, why: 'changed on both sides in the same places' }); marked[f] = r.text; }
      }
    } else conflicts.push({ file: f, why: !m ? 'taken out of yours, changed by the update' : !t ? 'taken out by the update, changed in yours' : 'added on both sides, differently' });
    if (take) files[f] = take;
  }
  return { files, conflicts, marked };
}

const readFiles = (d) => Object.fromEntries(listFiles(d).map((f) => [f, fs.readFileSync(path.join(d, f))]));

// ---------- the check ----------

function create({ workspaceDir, appDir, userData }) {
  const stateFile = path.join(userData, 'mod-check.json');
  const bases = path.join(userData, 'mod-bases');
  const readState = () => { try { const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return s && typeof s === 'object' && s.units ? s : { units: {} }; } catch { return { units: {} }; } };
  const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 1));
  // The text (or files) a fingerprint stands for, kept so the old code can be shown later.
  const keep = (fp, now) => {
    if (!fp || fp === 'there' || !now) return;
    const at = path.join(bases, fp);
    if (fs.existsSync(at)) return;
    if (now.files) {
      for (const [f, data] of Object.entries(now.files)) { fs.mkdirSync(path.dirname(path.join(at, f)), { recursive: true }); fs.writeFileSync(path.join(at, f), data); }
    } else if (now.text != null) {
      fs.mkdirSync(bases, { recursive: true });
      fs.writeFileSync(at, now.text);
    }
  };
  const kept = (fp) => {
    const at = path.join(bases, fp || '-');
    return isFile(at) ? { text: readText(at) } : isDir(at) ? { dir: at } : null;
  };

  let issues = [];

  // A copy's own files, as the original's are keyed (a replaced file by its name).
  const mineOf = (unit) => {
    const full = path.join(workspaceDir, unit);
    if (unit.startsWith('extensions/')) return isDir(full) ? readFiles(full) : {};
    return isFile(full) ? { [path.basename(unit)]: fs.readFileSync(full) } : {};
  };
  // The update merged into a copy, from the original it was made from (was,
  // a fingerprint) to the original now (theirs, its files); null when that
  // first original wasn't kept.
  const mergeFrom = (unit, was, theirs) => {
    const old = kept(was);
    if (!old?.dir || !theirs) return null;
    const mine = mineOf(unit);
    return { ...mergeFiles(readFiles(old.dir), mine, theirs), mine: hash(Object.keys(mine).sort().map((f) => `${f}\0${hash(mine[f])}`).join('\n')) };
  };

  // Looks at every mod. failed: [{ id, error }] from the page (extensions
  // that didn't start); apiKeys: the api's members, once the page has said.
  function run({ failed = [], apiKeys } = {}) {
    const state = readState();
    if (apiKeys) state.apiKeys = apiKeys;
    const app = shipped(appDir);
    const units = unitsOf(workspaceDir);
    const next = { units: {}, apiKeys: state.apiKeys || null };
    const found = [];
    for (const unit of units) {
      const prev = state.units[unit]?.deps || null;
      const deps = {};
      const problems = [];
      for (const dep of depsOf(unit, workspaceDir, app)) {
        const now = lookAt(dep, app, next.apiKeys);
        if (!now) { if (prev && dep in prev) deps[dep] = prev[dep]; continue; }
        // A part the mod has only just come to use: written against the app as it is.
        if (!prev || !(dep in prev)) { deps[dep] = now.fp; keep(now.fp, now); continue; }
        deps[dep] = prev[dep];
        if (prev[dep] === now.fp || prev[dep] == null) continue;
        const p = { dep, change: now.fp == null ? 'gone' : 'changed', was: prev[dep], now: now.fp, nowText: now.text, nowFiles: now.files };
        // A copy whose original changed: whether the update would merge in by itself.
        if (/^(fork|file):/.test(dep) && now.files) {
          const m = mergeFrom(unit, prev[dep], now.files);
          p.merge = m && { clean: !m.conflicts.length, conflicts: m.conflicts, mine: m.mine };
        }
        problems.push(p);
      }
      const ext = /^extensions\/(.+)$/.exec(unit);
      const fail = ext && failed.find((f) => f.id === ext[1]);
      if (fail) problems.push({ dep: null, change: 'failed', error: fail.error });
      for (const r of app.compat.removed) {
        if (r && typeof r.name === 'string' && r.name in deps && !problems.some((p) => p.dep === r.name)) problems.push({ dep: r.name, change: 'going', note: String(r.note || ''), until: String(r.until || '') });
      }
      next.units[unit] = { deps };
      if (problems.length) found.push({ unit, problems });
    }
    writeState(next);
    issues = found;
    return found;
  }

  // The agent (or the user) has brought a mod up to date: what it leans on
  // is taken as it is now. only: just these parts (a copy kept as it is takes
  // the new original, and is still told about the rest).
  function updated(unit, only = null) {
    const state = readState();
    if (!state.units[unit]) return false;
    const app = shipped(appDir);
    const was = state.units[unit].deps, deps = {};
    for (const dep of depsOf(unit, workspaceDir, app)) {
      if (only && !only.includes(dep) && dep in was) { deps[dep] = was[dep]; continue; }
      const now = lookAt(dep, app, state.apiKeys);
      if (!now) { deps[dep] = was[dep] ?? null; continue; }
      deps[dep] = now.fp;
      keep(now.fp, now);
    }
    state.units[unit] = { deps };
    writeState(state);
    issues = issues
      .map((i) => (i.unit === unit ? { ...i, problems: only ? i.problems.filter((p) => !only.includes(p.dep)) : [] } : i))
      .filter((i) => i.problems.length);
    return true;
  }

  // A copy whose original the update changed: the update merged into it
  // ({ dep, files, conflicts, marked }), or null when it isn't such a copy or
  // the original it was made from wasn't kept.
  function mergeOf(unit) {
    const state = readState();
    const deps = state.units[unit]?.deps || {};
    const dep = Object.keys(deps).find((d) => /^(fork|file):/.test(d));
    if (!dep || !deps[dep]) return null;
    const now = lookAt(dep, shipped(appDir), state.apiKeys);
    if (!now?.fp || now.fp === deps[dep]) return null;
    const m = mergeFrom(unit, deps[dep], now.files);
    return m && { dep, ...m };
  }

  return { run, updated, mergeOf, issues: () => issues, kept, stateFile };
}

// ---------- telling the agent ----------

const what = (dep) => {
  let m;
  if ((m = /^export:(.+)#(.+)$/.exec(dep))) return `\`${m[2]}\` from \`${m[1]}\``;
  if ((m = /^module:(.+)$/.exec(dep))) return `the module \`${m[1]}\``;
  if ((m = /^api:(.+)$/.exec(dep))) return `\`api.${m[1]}\``;
  if ((m = /^css:(.+)$/.exec(dep))) return m[1].startsWith('--') ? `the custom property \`${m[1]}\`` : `\`${m[1]}\` in the app's page`;
  if ((m = /^fork:(.+)$/.exec(dep))) return `the shipped ${m[1]} extension it is a copy of`;
  if ((m = /^file:(.+)$/.exec(dep))) return `the shipped \`${m[1]}\` it replaces`;
  return dep;
};
const unitName = (unit) => (unit.startsWith('extensions/') ? `the ${unit.slice(11)} extension` : `\`${unit}\``);
const slug = (unit) => unit.replace(/[^\w.-]+/g, '_');

// One line per problem.
function sentence(p) {
  if (p.change === 'failed') return `it failed to start: ${p.error}`;
  if (p.change === 'going') return `it uses ${what(p.dep)}, which is going${p.until ? ` in ${p.until}` : ''}${p.note ? `: ${p.note}` : ''}`;
  if (p.change === 'gone') return `it uses ${what(p.dep)}, which the app no longer has`;
  return /^(fork|file):/.test(p.dep) ? `${what(p.dep)} has changed since it was made` : `${what(p.dep)}, which it uses, has changed`;
}

// The section of the guide for agents (workspace-guide.js), or ''.
function guideSection(issues) {
  if (!issues.length) return '';
  const lines = ['## Mods that need updating', '', 'The app has changed under these since they were written. A part that is gone will break the mod; one that changed may. The old and new code of each part are in `.updates/`. Bring each mod up to date (or check that it still works), then call the `extensions` tool with `action: "updated"` and its id (or the replaced file\'s path), so the user stops being told.', '', 'For a copy of a shipped extension or a replaced file whose original changed, the `extensions` tool\'s `merge` action carries the app\'s update into it, keeping the user\'s changes, when nothing conflicts. When something does, `.updates/` has the merge done as far as it goes with the conflicts marked. Never pick a winner quietly: show the user both versions of each conflict and let them choose, or suggest one that has both and wait for their yes. Then settle it in the mod and say it is updated.', ''];
  for (const { unit, problems } of issues) {
    lines.push(`- ${unitName(unit)} (\`.updates/${slug(unit)}.md\`):`);
    for (const p of problems) {
      const m = p.merge;
      lines.push(`  - ${sentence(p)}${!m ? '' : m.clean ? ' (it merges cleanly)' : ` (${m.conflicts.length} file${m.conflicts.length === 1 ? '' : 's'} conflict${m.conflicts.length === 1 ? 's' : ''})`}`);
    }
  }
  return lines.join('\n') + '\n';
}

// .updates/<unit>.md for each mod, with the old and new code (and for a
// fork or a replaced file, the old original's files beside it).
function writeUpdates(workspaceDir, check, issues, appSource) {
  const dir = path.join(workspaceDir, '.updates');
  fs.rmSync(dir, { recursive: true, force: true });
  if (!issues.length) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const { unit, problems } of issues) {
    const out = [`# ${unitName(unit)}`, ''];
    for (const p of problems) {
      out.push(`## ${sentence(p)[0].toUpperCase()}${sentence(p).slice(1)}`, '');
      if (!p.dep || p.change === 'failed' || p.change === 'going') continue;
      const old = p.was ? check.kept(p.was) : null;
      if (/^(fork|file):/.test(p.dep)) {
        const name = p.dep.replace(/^(fork|file):/, '');
        const oldDir = path.join(dir, `${slug(unit)}.original`);
        if (old?.dir) fs.cpSync(old.dir, oldDir, { recursive: true });
        else if (old?.text != null) { fs.mkdirSync(oldDir, { recursive: true }); fs.writeFileSync(path.join(oldDir, path.basename(name)), old.text); }
        out.push(`- The original it was made from: ${old ? `\`.updates/${slug(unit)}.original/\`` : 'not kept'}`,
          `- The original now: \`${path.join(appSource, p.dep.startsWith('fork:') ? `extensions/${renamed(name)}` : name)}\``,
          `- The mod: \`${unit}\``, '');
        const m = check.mergeOf?.(unit);
        if (m && !m.conflicts.length) out.push('It merges cleanly: the `extensions` tool\'s `merge` action carries the update into the mod.', '');
        else if (m) {
          // The merge as far as it goes, with the conflicts marked, to finish by hand.
          const into = path.join(dir, `${slug(unit)}.merged`);
          for (const [f, data] of Object.entries({ ...m.files, ...m.marked })) {
            fs.mkdirSync(path.dirname(path.join(into, f)), { recursive: true });
            fs.writeFileSync(path.join(into, f), data);
          }
          out.push(`Merging by itself leaves conflicts. \`.updates/${slug(unit)}.merged/\` has the merge done as far as it goes, each conflict marked \`<<<<<<< yours\`, \`||||||| the original\`, \`=======\`, \`>>>>>>> the app's update\`:`, '',
            ...m.conflicts.map((c) => `- \`${c.file}\`: ${c.why}`), '',
            'Show the user both versions of each one and let them choose, or suggest one that has both and wait for their yes; then put the result in the mod.', '');
        } else out.push('Carry the app\'s changes between the two originals over into the mod, keeping what the mod changed.', '');
      } else if (p.change === 'changed') {
        if (old?.text != null) out.push('Before:', '', '```js', old.text.trimEnd(), '```', '');
        if (p.nowText) out.push('Now:', '', '```js', String(p.nowText).trimEnd(), '```', '');
      }
    }
    fs.writeFileSync(path.join(dir, `${slug(unit)}.md`), out.join('\n'));
  }
}

module.exports = { create, guideSection, writeUpdates, sentence, unitName, stubFor, shipped, exportsOf, importsOf, cssUses, statements, skim, readCompat, mergeText, mergeFiles };
