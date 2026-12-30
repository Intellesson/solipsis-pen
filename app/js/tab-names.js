// What the document tabs say when there isn't room for whole names (tabs.js):
// names that start with the same words lose them, so what tells them apart is
// what still shows. "Field Guide Unit 5 STORY" beside "Field Guide Unit 6
// Content" is "5 STORY". Pure; test/tab-names.mjs.
export function tightNames(names) {
  const words = names.map((n) => String(n).split(/\s+/).filter(Boolean));
  const groups = new Map();
  words.forEach((w, i) => {
    const first = (w[0] || '').toLowerCase();
    if (!groups.has(first)) groups.set(first, []);
    groups.get(first).push(i);
  });
  const out = names.map(String);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const least = Math.min(...group.map((i) => words[i].length));
    let n = 0;
    while (n < least - 1 && group.every((i) => words[i][n].toLowerCase() === words[group[0]][n].toLowerCase())) n++;
    for (const i of group) out[i] = words[i].slice(n).join(' ') || names[i];
  }
  return out;
}
