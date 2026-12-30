// What is read aloud during a voice call, as plain text (speech.js speaks
// it). The agent's reply is Markdown, so it is made into plain sentences
// first: a code block is just "code", a link its words, and lists and
// headings lose their marks. At most a few hundred words are read; the rest
// is in the panel. No DOM, so test/voice.mjs runs it in Node.

const MAX_WORDS = 250;

export function spoken(md, maxWords = MAX_WORDS) {
  let t = String(md || '');
  t = t.replace(/```[\s\S]*?(?:```|$)/g, '\ncode.\n');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/<?https?:\/\/[^\s>)]+>?/g, 'a link');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/^\s*[-*_]{3,}\s*$/gm, '');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  t = t.replace(/^\s*>\s?/gm, '');
  t = t.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');
  t = t.replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/gm, '');
  t = t.replace(/\s*\|\s*/g, ', ');
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2');
  t = t.replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1$2').replace(/(^|\W)_(?!\s)([^_\n]+?)_(?!\w)/g, '$1$2');
  t = t.replace(/~~(.+?)~~/g, '$1');
  t = t.replace(/(\w)_(?=\w)/g, '$1 ');
  t = t.replace(/[→⟶]/g, ' to ').replace(/&/g, ' and ');
  // Each line ends as a sentence, so the voice pauses between them.
  t = t.split(/\n+/).map((l) => l.replace(/^[,\s]+|[,\s]+$/g, '')).filter((l) => /[\p{L}\p{N}]/u.test(l))
    .map((l) => (/[.!?:;]$/.test(l) ? l : `${l}.`)).join(' ');
  t = t.replace(/\s+/g, ' ').trim();
  const words = t.split(' ');
  if (words.length > maxWords) {
    const cut = words.slice(0, maxWords).join(' ');
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = end > cut.length / 2 ? cut.slice(0, end + 1) : `${cut}…`;
  }
  return t;
}

// Pieces to make one at a time: the first sentence alone, so it starts
// quickly, then sentences joined up to about max characters; a sentence
// longer than that is cut at a comma or a space.
export function sentences(text, max = 200) {
  const out = [];
  const add = (s) => {
    s = s.trim();
    if (!s) return;
    if (out.length > 1 && (out.at(-1) + ' ' + s).length <= max) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  };
  for (let s of String(text).match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || []) {
    while (s.length > max * 1.5) {
      const cut = s.slice(0, max);
      const at = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('; '), cut.lastIndexOf(' — '));
      const end = at > max / 3 ? at + 1 : Math.max(cut.lastIndexOf(' '), max / 2);
      add(s.slice(0, end));
      s = s.slice(end);
    }
    add(s);
  }
  return out.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

// The voice when the user hasn't chosen one: Jenny (Piper), else another
// English Piper voice, else Hazel, else the first English voice.
export function defaultVoice(list) {
  const en = (v) => /^en\b/i.test(v.lang);
  const piper = list.filter((v) => v.engine === 'piper');
  return piper.find((v) => /jenny/i.test(v.name)) || piper.find(en) || list.find((v) => v.engine === 'sapi' && /hazel/i.test(v.name))
    || list.find(en) || list[0] || null;
}
