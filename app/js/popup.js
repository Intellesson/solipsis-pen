// A small pop-up menu, for buttons and right-clicks in panels.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// items: [label, fn] or null for a line, or [label, null, items] for a
// submenu; { label, run, disabled, items } says the same. A label starting with
// a tick is on.
export function popup(x, y, items) {
  for (const old of document.querySelectorAll('.flyout.menu')) old.remove();
  const menus = [];
  const place = (el, px, py, beside = null) => {
    document.body.append(el);
    const r = el.getBoundingClientRect();
    // A submenu opens to the right of its row, or to the left if there is no room.
    if (beside && px + r.width > window.innerWidth - 4) px = beside.left - r.width;
    el.style.left = `${Math.max(4, Math.min(px, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(py, window.innerHeight - r.height - 4))}px`;
  };
  const build = (list, depth) => {
    const el = document.createElement('div');
    el.className = `flyout menu${depth ? ' sub' : ''}`;
    menus[depth] = el;
    for (const given of list) {
      if (!given) { el.append(document.createElement('hr')); continue; }
      const it = Array.isArray(given) ? given : [given.label, given.disabled ? null : given.run, given.items];
      const row = document.createElement('button');
      row.className = 'flyout-row';
      row.innerHTML = `<span>${esc(it[0])}</span>${it[2] ? '<kbd>▸</kbd>' : ''}`;
      if (it[2]) {
        row.setAttribute('aria-haspopup', 'menu');
        const openSub = () => {
          for (const m of menus.splice(depth + 1)) m?.remove();
          const r = row.getBoundingClientRect();
          place(build(it[2], depth + 1), r.right - 2, r.top - 4, r);
        };
        row.addEventListener('click', openSub);
        row.addEventListener('pointerenter', openSub);
      } else {
        row.disabled = !it[1];
        row.addEventListener('pointerenter', () => { for (const m of menus.splice(depth + 1)) m?.remove(); });
        row.addEventListener('click', () => { close(); it[1](); });
      }
      el.append(row);
    }
    return el;
  };
  const close = () => {
    for (const m of menus) m?.remove();
    window.removeEventListener('pointerdown', away, true);
    window.removeEventListener('keydown', key, true);
  };
  const away = (e) => { if (!menus.some((m) => m?.contains(e.target))) close(); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  place(build(items, 0), x, y);
  setTimeout(() => {
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key, true);
  });
}
