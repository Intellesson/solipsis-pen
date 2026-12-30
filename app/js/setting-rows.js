// Settings an extension only has to list: the app draws them, labelled and
// alike, keeps them and puts them back. api.settings() and api.controls() in
// extensions.js. The same file in all the apps.
//
// A field: { key, label, kind: 'range' | 'number' | 'color' | 'select' |
// 'check', value (what it starts as), min, max, step, options: [[value,
// name], …], title (its tooltip), scale (what a value is multiplied by to be
// shown: 100 for a fraction as a percentage), when() (shown while it says yes) }.

import { checkpoint } from './editor.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Rows for values kept anywhere: read(key) gives one; write(key, value) takes
// one, as it is dragged too. doc: true makes each change to the document one
// undo step. reset: what the Reset button does.
export function controls(host, fields, { read, write, doc = false, reset = null }) {
  const box = document.createElement('div');
  box.className = 'set-rows';
  box.innerHTML = fields.map((f) => {
    const t = f.title ? ` title="${esc(f.title)}"` : '', at = `data-c="${esc(f.key)}"`, lim = `min="${f.min ?? 0}" max="${f.max ?? 100}" step="${f.step ?? 1}"`;
    if (f.kind === 'check') return `<label class="set-check"${t}><input type="checkbox" ${at}> ${esc(f.label)}</label>`;
    if (f.kind === 'range') return `<div class="set-row"${t}><span>${esc(f.label)}</span><input type="range" ${at} ${lim} aria-label="${esc(f.label)}"><input type="number" data-n="${esc(f.key)}" ${lim} aria-label="${esc(f.label)}"></div>`;
    if (f.kind === 'select') return `<label class="set-row"${t}><span>${esc(f.label)}</span><select ${at}>${f.options.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select></label>`;
    if (f.kind === 'color') return `<label class="set-row"${t}><span>${esc(f.label)}</span><input type="color" ${at}></label>`;
    return `<label class="set-row"${t}><span>${esc(f.label)}</span><input type="number" ${at} ${lim}></label>`;
  }).join('') + (reset ? '<button type="button" class="small set-reset">Reset</button>' : '');
  host.append(box);
  let open = false;
  const put = (f, el, live) => {
    let v = f.kind === 'check' ? el.checked : f.kind === 'select' || f.kind === 'color' ? el.value : Number(el.value);
    if (typeof v === 'number') {
      if (el.value === '' || !Number.isFinite(v)) return;
      v = Math.min(f.max ?? 100, Math.max(f.min ?? 0, v)) / (f.scale || 1);
    }
    if (read(f.key) === v) { if (!live) open = false; return; }
    if (doc && !open) { checkpoint(); open = true; }
    write(f.key, v);
    if (!live) open = false;
  };
  const by = new Map(fields.map((f) => [String(f.key), f]));
  const of = (el) => by.get(el.dataset.c || el.dataset.n);
  box.addEventListener('input', (e) => { const f = of(e.target); if (f && (e.target.type === 'range' || e.target.type === 'color')) { put(f, e.target, true); render(); } });
  box.addEventListener('change', (e) => { const f = of(e.target); if (f) { put(f, e.target, false); open = false; render(true); } });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.type === 'number') e.target.blur(); });
  box.querySelector('.set-reset')?.addEventListener('click', () => { reset(); render(true); });
  function render(all = false) {
    for (const f of fields) for (const el of box.querySelectorAll('[data-c], [data-n]')) {
      if (of(el) !== f) continue;
      const v = read(f.key), row = el.closest('.set-row, .set-check');
      row.hidden = f.when ? !f.when() : false;
      if (f.kind === 'check') el.checked = !!v;
      else if (v !== undefined && v !== null && (all || document.activeElement !== el || el.type === 'range')) el.value = typeof v === 'number' ? +(v * (f.scale || 1)).toFixed(2) : v;
    }
  }
  render(true);
  return { render, el: box };
}

// The kept values that still fit their fields, the rest as they start.
export function fitting(fields, kept) {
  const out = {};
  for (const f of fields) {
    const v = kept?.[f.key], lo = (f.min ?? 0) / (f.scale || 1), hi = (f.max ?? 100) / (f.scale || 1);
    const ok = f.kind === 'check' ? typeof v === 'boolean' : f.kind === 'select' ? f.options.some(([o]) => o === v) : f.kind === 'color' ? /^#[0-9a-f]{6}$/i.test(v) : Number.isFinite(v) && v >= lo && v <= hi;
    out[f.key] = ok ? v : f.value;
  }
  return out;
}

// Settings the user keeps between sessions: { values, mount(host), reset() }.
// values is live; changed(key, values) runs after each change.
export function settings(store, fields, changed = () => {}) {
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(store)); } catch { /* as they start */ }
  const values = fitting(fields, kept), shown = new Set();
  const save = () => { try { localStorage.setItem(store, JSON.stringify(values)); } catch { /* full: for this session only */ } };
  const reset = () => { Object.assign(values, fitting(fields, null)); save(); for (const s of shown) s.render(true); changed(null, values); };
  return {
    values, reset,
    mount(host) {
      const rows = controls(host, fields, { read: (k) => values[k], write: (k, v) => { values[k] = v; save(); for (const s of shown) if (s !== rows) s.render(true); changed(k, values); }, reset });
      shown.add(rows);
      return rows;
    },
  };
}
