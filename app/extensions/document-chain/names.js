// Short names for a chain's documents (pure; test/extensions.mjs).

// The members' names without the words they all start or end with: "Field
// Guide Unit 1 Content num" beside "Field Guide Unit 2 Content num" is
// "Unit 1 Content". A name is never left empty.
export function shortNames(names) {
  const words = names.map((n) => n.split(/\s+/).filter(Boolean));
  if (words.length < 2) return names;
  const spare = () => words.every((w) => w.length > 1);
  const same = (at) => words.every((w) => w.at(at).toLowerCase() === words[0].at(at).toLowerCase());
  while (spare() && same(0)) words.forEach((w) => w.shift());
  while (spare() && same(-1)) words.forEach((w) => w.pop());
  return words.map((w, i) => w.join(' ') || names[i]);
}
