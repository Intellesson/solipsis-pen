// What a search finds, best first. Pure (test/search.mjs).
// An item: { kind: 'tool' | 'panel' | 'menu', name, path, words }, words being
// what else it is known by (its description, what it does).

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\u2026.]+$/, '');
const parts = (s) => plain(s).split(/[^a-z0-9]+/).filter(Boolean);
// British and American spellings find each other.
const same = (t) => t.replace(/colour/g, 'color').replace(/centre/g, 'center').replace(/grey/g, 'gray').replace(/is(e|ing|ation)\b/g, 'iz$1');
const KINDS = { tool: 3, panel: 2, menu: 1 };

export function score(item, query) {
  const q = same(plain(query).trim()), tokens = parts(q);
  if (!tokens.length) return 0;
  const name = same(plain(item.name)), words = parts(name), path = parts(same(plain(item.path))), more = parts(same(plain(item.words)));
  let sum = name === q ? 200 : name.startsWith(q) ? 90 : name.includes(q) ? 40 : 0;
  for (const t of tokens) {
    if (words.includes(t)) sum += 60;
    else if (words.some((w) => w.startsWith(t))) sum += 45;
    else if (t.length > 1 && name.includes(t)) sum += 25;
    else if (path.some((w) => w.startsWith(t))) sum += 15;
    else if (t.length > 2 && more.some((w) => w.startsWith(t))) sum += 8;
    else return 0;
  }
  return sum + KINDS[item.kind] - Math.min(name.length, 60) / 100;
}

// Everything whose name or place matches; what only its description matches fills
// the list up to a few.
export function find(items, query, most = 40, few = 8) {
  const got = items.map((item) => ({ item, s: score(item, query), named: score({ ...item, words: '' }, query) > 0 })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.item.name.localeCompare(b.item.name));
  const named = got.filter((x) => x.named).slice(0, most);
  return [...named, ...got.filter((x) => !x.named).slice(0, Math.max(0, few - named.length))].map((x) => x.item);
}
