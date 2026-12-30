// The Open Recent picker: a search box over the recently opened
// files, worked like VS Code's. Type to filter, arrows to move, Enter to open,
// Ctrl+Enter (or Ctrl+click) to open in a new window. pickRecent() resolves
// { path, newWindow, missing } or null; the list itself is kept by the main
// process (electron/recent.js).
//
// Open Chain uses it for its own files (pickRecent's options): filter(file)
// says which of the recent files to list, extra lists more before them ({ name,
// dir, remove() }, resolved as { file }), search is the box's words, and
// browse the button that goes to the system's open window ({ browse: true }).

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

// ---------- matching ----------

const isBreak = (ch) => ch === undefined || /[\s\\/._\-()[\]]/.test(ch);

// Finds one search word in text. Resolves { score, at } with the matched
// character positions, or null. A whole run of letters beats scattered ones,
// and a match at the start of a word beats one in the middle. Unless loose,
// only a whole run counts.
function matchWord(word, text, loose) {
  const low = text.toLowerCase();
  let from = low.indexOf(word);
  if (from >= 0) {
    // Prefer an occurrence that starts a word.
    for (let i = from; i >= 0; i = low.indexOf(word, i + 1)) {
      if (isBreak(text[i - 1])) { from = i; break; }
    }
    const at = Array.from(word, (_c, i) => from + i);
    return { score: 100 + word.length * 10 + (isBreak(text[from - 1]) ? 40 : 0) - Math.min(from, 30), at };
  }
  if (!loose) return null;
  // Letters in order with gaps: find the last one, then walk back so the
  // match is as tight as it can be.
  let i = 0;
  for (const ch of word) {
    i = low.indexOf(ch, i);
    if (i < 0) return null;
    i++;
  }
  const at = [];
  let j = i - 1;
  for (let w = word.length - 1; w >= 0; w--) {
    j = low.lastIndexOf(word[w], j);
    at.unshift(j);
    j--;
  }
  let score = 20;
  at.forEach((p, k) => {
    if (isBreak(text[p - 1])) score += 12;
    if (k && p === at[k - 1] + 1) score += 8;
  });
  return { score: score - (at[at.length - 1] - at[0] - word.length), at };
}

// Every word of the query must be in the name or the folder. Scattered
// letters only count in the name: a long folder path would match anything.
// Resolves { score, name: [positions], dir: [positions] } or null.
function matchFile(query, file) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = { score: 0, name: [], dir: [] };
  for (const word of words) {
    const inName = matchWord(word, file.name, true), inDir = matchWord(word, file.dir, false);
    if (!inName && !inDir) return null;
    // A match in the name counts for more than one in the folder.
    if (inName && (!inDir || inName.score * 2 >= inDir.score)) {
      found.score += inName.score * 2;
      found.name.push(...inName.at);
    } else {
      found.score += inDir.score;
      found.dir.push(...inDir.at);
    }
  }
  return found;
}

// Text with the matched characters marked.
function marked(text, at) {
  const hit = new Set(at), parts = [];
  for (let i = 0; i < text.length;) {
    const on = hit.has(i);
    let j = i;
    while (j < text.length && hit.has(j) === on) j++;
    parts.push(on ? el('mark', '', text.slice(i, j)) : text.slice(i, j));
    i = j;
  }
  return parts;
}

function ago(time) {
  if (!time) return '';
  const min = Math.floor((Date.now() - time) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// ---------- the picker ----------

let open = null;

export function pickRecent(opts = {}) {
  if (open) return open;
  open = show(opts).finally(() => { open = null; });
  return open;
}

async function show({ filter = null, extra = [], search = 'Search recent files', browse = '' } = {}) {
  let files = await window.bridge.recentFiles();
  if (filter) files = files.filter(filter);
  files = [...extra, ...files];
  return new Promise((resolve) => {
    const dlg = el('dialog', 'picker');
    const input = el('input');
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = search;
    input.setAttribute('aria-label', search);
    const list = el('div', 'picker-list');
    list.setAttribute('role', 'listbox');
    const hint = el('div', 'picker-hint');
    if (browse) {
      const button = el('button', 'picker-browse', browse);
      button.type = 'button';
      button.addEventListener('click', () => { result = { browse: true }; dlg.close(); });
      hint.append(button);
    } else hint.append(el('span', '', 'Enter to open'), el('span', '', 'Ctrl+Enter for a new window'), el('span', '', 'Esc to close'));
    dlg.append(input, list, hint);

    let shown = [], active = 0, result = null;

    const setActive = (i, scroll) => {
      if (!shown.length) return;
      active = (i + shown.length) % shown.length;
      [...list.children].forEach((row, k) => {
        row.classList.toggle('active', k === active);
        row.setAttribute('aria-selected', k === active);
      });
      if (scroll) list.children[active].scrollIntoView({ block: 'nearest' });
    };

    const choose = (file, newWindow) => {
      result = { path: file.path, newWindow: newWindow && !browse, missing: file.missing, file };
      dlg.close();
    };

    const draw = () => {
      const query = input.value.trim();
      shown = files.map((file, order) => ({ file, order, hit: matchFile(query, file) })).filter((r) => r.hit);
      // Without a search the newest is first; with one, the best match.
      if (query) shown.sort((a, b) => b.hit.score - a.hit.score || a.order - b.order);
      list.replaceChildren(...shown.map(({ file, hit }, i) => {
        const row = el('div', `picker-row${file.missing ? ' missing' : ''}`);
        row.setAttribute('role', 'option');
        row.title = file.path || file.name;
        const name = el('span', 'picker-name'), dir = el('span', 'picker-dir');
        name.append(...marked(file.name, hit.name));
        dir.append(...marked(file.dir, hit.dir));
        const drop = el('button', 'picker-remove', '×');
        drop.type = 'button';
        drop.tabIndex = -1;
        drop.title = 'Remove from Recently Opened';
        drop.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (file.remove) { if (!(await file.remove())) { input.focus(); return; } } else await window.bridge.removeRecent(file.path);
          files = files.filter((f) => f !== file);
          draw();
          setActive(Math.min(i, shown.length - 1), true);
          input.focus();
        });
        row.append(name, dir, el('span', 'picker-when', file.missing ? 'not found' : ago(file.opened)), drop);
        row.addEventListener('mousemove', () => { if (active !== i) setActive(i, false); });
        row.addEventListener('click', (e) => choose(file, e.ctrlKey || e.metaKey));
        return row;
      }));
      if (!shown.length) list.append(el('div', 'picker-empty', files.length ? 'No matching files' : 'No recent files yet. Files you open or save appear here.'));
      setActive(0, true);
    };

    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => {
      const page = Math.max(1, Math.floor(list.clientHeight / (list.firstElementChild?.offsetHeight || 26)) - 1);
      const moves = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: Math.min(active + page, shown.length - 1), PageUp: Math.max(active - page, 0) };
      if (e.key in moves) {
        e.preventDefault();
        setActive(moves[e.key], true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (shown[active]) choose(shown[active].file, e.ctrlKey || e.metaKey);
      }
    });
    // A click on the dimmed page around the picker closes it.
    dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });

    document.body.append(dlg);
    dlg.showModal();
    draw();
    input.focus();
  });
}
