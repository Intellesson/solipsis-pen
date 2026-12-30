// The words of a piece of type, for the spell checker. No DOM, so
// test/text-wrap.mjs runs it in Node.

// Letters, with apostrophes inside a word ("don't"); a token holding digits or
// an underscore (a code, "B2B", "file_name") isn't a word to check, nor is a
// single letter, nor a sound written between slashes (/oa/).
const TOKEN = /[\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}]+)*/gu;

const NEAR = /[\p{L}\p{N}]/u;

// [{ from, to, word }] in order.
export function wordsIn(content) {
  const out = [];
  for (const m of String(content || '').matchAll(TOKEN)) {
    const word = m[0];
    if (/[\p{N}_]/u.test(word) || [...word].length < 2) continue;
    const s = m.input, from = m.index, to = from + word.length;
    if (s[from - 1] === '/' && s[to] === '/' && !NEAR.test(s[from - 2] || '') && !NEAR.test(s[to + 1] || '')) continue;
    out.push({ from, to, word });
  }
  return out;
}

// Every place the word stands alone in content, as { from, to }.
export function placesOf(content, word) {
  return wordsIn(content).filter((w) => w.word === word);
}
