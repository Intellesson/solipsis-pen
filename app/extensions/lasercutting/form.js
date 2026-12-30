// Settings as a form, for any panel of this medium: one control per field
// (library.js says what a field is).

const make = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

// The control for a field. set(value) hears what is typed or chosen.
export function control(f, set) {
  let el;
  if (f.check) {
    el = make('input', { type: 'checkbox' });
    el.addEventListener('change', () => set(el.checked));
  } else if (f.options) {
    el = make('select');
    for (const [v, t] of f.options) el.add(new Option(t, v));
    el.addEventListener('change', () => { set(el.value); });
  } else if (f.lines) {
    el = make('textarea', { rows: 3, spellcheck: false });
    el.addEventListener('change', () => set(el.value));
  } else {
    el = make('input', { type: f.text ? 'text' : 'number', spellcheck: false });
    if (!f.text) { el.step = f.step ?? 'any'; for (const k of ['min', 'max']) if (f[k] !== undefined) el[k] = f[k]; }
    el.addEventListener('change', () => set(f.text ? el.value : el.value === '' ? null : Number(el.value)));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  }
  el.dataset.k = f.key;
  if (f.title) el.title = f.title;
  el.setAttribute('aria-label', f.label);
  return el;
}

// Puts a value in a control, unless it is being typed in. undefined: several.
export function show(el, f, v) {
  if (f.check) { el.checked = v === true; el.indeterminate = v === undefined; return; }
  if (document.activeElement === el && !f.options) return;
  if (f.options) { el.value = v ?? ''; if (v === undefined) el.selectedIndex = -1; return; }
  el.value = v ?? '';
  el.placeholder = v === undefined ? '—' : '';
}

// A form in host: draw(list, get) lays it out again when the fields change.
// get(key) gives { value, own }; own: typed here rather than taken from elsewhere.
export function form(host, set) {
  host.classList.add('lz-form');
  let key = '', rows = [];
  return {
    draw(list, get) {
      const now = JSON.stringify(list.map((f) => [f.key, f.label, f.unit, f.options]));
      if (now !== key) {
        key = now;
        rows = list.map((f) => {
          const el = control(f, (v) => set(f.key, v, f));
          const row = make('label', { className: `lz-field${f.lines ? ' lz-wide' : ''}${f.check ? ' lz-check' : ''}` }, make('span', { textContent: f.label, title: f.title || '' }), el);
          if (f.unit) row.append(make('em', { textContent: f.unit }));
          return { f, el, row };
        });
        host.replaceChildren(...rows.map((r) => r.row));
      }
      for (const { f, el, row } of rows) { const { value, own } = get(f.key) || {}; show(el, f, value); row.classList.toggle('lz-own', !!own); }
    },
  };
}

export { make };
