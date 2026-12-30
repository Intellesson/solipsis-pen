// Projects: the files last opened, as a list or on tiles, and the program's name as on its title
// card. The same file in all the apps; what a file is and has is the app's to say.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// The last words of the name are in the colours of bismuth, set here and not in the
// stylesheet, so no theme recolours them.
const BISMUTH = 'linear-gradient(90deg, #f2c35b, #e65a8c 24%, #8f5cf0 48%, #4a7cf0 64%, #35c6d4 82%, #7fd88f)';
const PEARL = 'linear-gradient(135deg, #fafbff 0%, #ece6f2 30%, #f4eef1 55%, #e7edf5 80%, #f6f4f8 100%)';
export function brandPart(name, logo) {
  const [first, ...rest] = name.split(' '), b = el('b', '', rest.join(' ')), brand = el('div', 'nd-brand'), mark = el('img'), word = el('div', '', first);
  mark.src = logo;
  mark.alt = '';
  b.style.backgroundImage = BISMUTH;
  word.append(b);
  brand.append(mark, word);
  return brand;
}

export function ago(time) {
  if (!time) return '';
  const min = Math.floor((Date.now() - time) / 60000), hours = Math.floor(min / 60), days = Math.floor(hours / 24);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (hours < 24) return `${hours} hr ago`;
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// A list or tiles; the choice is the user's.
const VIEW = 'projects-view';
const viewNow = () => { try { return localStorage.getItem(VIEW) === 'tiles' ? 'tiles' : 'list'; } catch { return 'list'; } };
const ICONS = {
  tiles: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/></svg>',
  list: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5h12M2 8h12M2 12.5h12"/></svg>',
};

let files = [];              // the files last opened, as they were found last
const counts = new Map();    // what each has, once asked: 'path|when opened' to '12 pages'
const keyOf = (file) => `${file.path}|${file.opened}`;
const plain = (file) => file.name.replace(/\.[^.]+$/, '');

// list(): [{ path, name, dir, opened, missing }], newest first. count(file): what it has,
// in words, or ''; asked one after another for as long as here() says the page is up.
// kind(file): a tag for one that isn't the app's own. open(path), browse(), remove(path).
export function projectsPart({ list, count, kind, open, browse, remove, here }) {
  const part = el('section', 'nd-projects'), head = el('div', 'nd-projects-head'), grid = el('div', 'nd-grid');
  const find = el('input', 'nd-find'), other = el('button', 'nd-open', 'Open…');
  find.type = 'text';
  find.placeholder = 'Search projects…';
  find.spellcheck = false;
  other.type = 'button';
  other.addEventListener('click', browse);
  const views = el('div', 'nd-view');
  views.setAttribute('role', 'group');
  views.setAttribute('aria-label', 'View');
  const show = (view) => {
    grid.classList.toggle('list', view === 'list');
    for (const b of views.children) { b.classList.toggle('active', b.dataset.view === view); b.setAttribute('aria-pressed', String(b.dataset.view === view)); }
  };
  for (const [view, name] of [['tiles', 'Tiles'], ['list', 'List']]) {
    const b = el('button');
    b.type = 'button';
    b.dataset.view = view;
    b.title = name;
    b.setAttribute('aria-label', name);
    b.innerHTML = ICONS[view];
    b.addEventListener('click', () => { try { localStorage.setItem(VIEW, view); } catch { /* for this session */ } show(view); });
    views.append(b);
  }
  show(viewNow());
  head.append(el('h1', '', 'Projects'), views, find, other);
  part.append(head, grid);

  const card = (file) => {
    const c = el('button', `nd-project${file.missing ? ' missing' : ''}`);
    c.type = 'button';
    c.title = file.path;
    const top = el('span', 'nd-project-top'), names = el('span', 'nd-project-names'), foot = el('span', 'nd-project-foot'), tag = kind(file);
    names.append(el('strong', '', plain(file)), el('span', 'nd-project-dir', file.dir.split(/[\\/]/).pop()));
    const badge = el('span', 'nd-badge', (plain(file).match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase());
    Object.assign(badge.style, { background: PEARL, color: '#17131f' });
    top.append(badge, names);
    if (tag) top.append(el('span', 'nd-kind', tag));
    foot.append(el('b', '', counts.get(keyOf(file)) || ''), el('span', '', file.missing ? 'not found' : ago(file.opened)));
    const drop = el('button', 'nd-remove', 'Remove'), wrap = el('div', 'nd-project-wrap');
    drop.type = 'button';
    drop.title = 'Remove from Projects (the file is kept)';
    drop.addEventListener('click', async () => {
      await remove(file.path);
      files = files.filter((f) => f !== file);
      draw();
    });
    c.append(top, foot);
    c.addEventListener('click', () => open(file.path));
    wrap.dataset.key = keyOf(file);
    wrap.append(c, drop);
    return wrap;
  };
  const draw = () => {
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = files.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
    grid.replaceChildren(...shown.map(card));
    if (!shown.length) grid.append(el('p', 'nd-none', files.length ? 'No matching projects.' : 'No projects yet.'));
  };
  const countAll = async () => {
    for (const file of files) {
      if (!here()) return;
      const key = keyOf(file);
      if (file.missing || counts.has(key)) continue;
      counts.set(key, await Promise.resolve(count(file)).catch(() => '') || '');
      const at = [...grid.children].find((c) => c.dataset.key === key);
      if (at) at.querySelector('b').textContent = counts.get(key);
    }
  };
  find.addEventListener('input', draw);
  find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); grid.querySelector('.nd-project')?.click(); } });
  draw();
  list().then((all) => { if (here()) { files = all; draw(); countAll(); } }, () => {});
  return part;
}
