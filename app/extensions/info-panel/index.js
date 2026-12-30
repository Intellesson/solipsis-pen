// Illustrator's Info panel (Window > Info, F8): the pointer's X and Y over
// the canvas (from the active artboard's top-left, as Properties measures),
// the selection's W and H, the distance D and angle of a drag, and the
// selection's fill and stroke as hex and CMYK. The pointer's fields are
// written straight in on each move, and only while the panel is open.

import { ed, selectionBounds, selectedObjects } from '/js/editor.js';
import { activeBoard } from '/js/doc.js';
import { toDoc } from '/js/view.js';
import { inkOf } from '/js/ink.js';
import { isOpen } from '/js/dock.js';

const ICON = '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v6M12 7.5v.5"/>';
let body = null;
let start = null;

const r = (n) => (Math.round(n * 1000) / 1000).toString();
const pt = (n) => `${r(n)} pt`;
const set = (k, text) => { const el = body?.querySelector(`[data-k="${k}"]`); if (el && el.textContent !== text) el.textContent = text; };

function mount(el) {
  body = el;
  el.classList.add('info-panel');
  el.innerHTML = `<div class="info-grid">
      <span>X:</span><span data-k="x"></span><span>W:</span><span data-k="w"></span>
      <span>Y:</span><span data-k="y"></span><span>H:</span><span data-k="h"></span>
      <span>D:</span><span data-k="d"></span><span>∠:</span><span data-k="a"></span>
    </div>
    <div class="info-colors">
      <div class="info-paint"><i data-k="fill-sw"></i><span data-k="fill"></span></div>
      <div class="info-paint"><i data-k="stroke-sw" class="stroke"></i><span data-k="stroke"></span></div>
    </div>`;
  render();
}

function paintText(p) {
  if (p === undefined) return '';
  if (!p || p === 'none') return 'None';
  if (typeof p === 'object') return 'Gradient';
  const [c, m, y, k] = inkOf(p, ed.doc).map((v) => Math.round(v * 100));
  return `${p.toUpperCase()}\nC ${c}%  M ${m}%  Y ${y}%  K ${k}%`;
}

function swatch(k, p) {
  const el = body?.querySelector(`[data-k="${k}"]`);
  if (!el) return;
  const bg = typeof p === 'string' && p !== 'none' ? p : '';
  el.style.background = bg;
  el.classList.toggle('none', p === 'none' || p === null);
  el.hidden = p === undefined;
}

function render() {
  if (!body || !isOpen('info')) return;
  const b = selectionBounds();
  set('w', b ? pt(b.w) : '');
  set('h', b ? pt(b.h) : '');
  const o = selectedObjects()[0];
  set('fill', paintText(o?.fill));
  set('stroke', paintText(o?.stroke));
  swatch('fill-sw', o?.fill);
  swatch('stroke-sw', o?.stroke);
}

function pointer(e) {
  if (!body || !isOpen('info')) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const p = toDoc(e.clientX - rect.left, e.clientY - rect.top), board = activeBoard(ed.doc);
  set('x', pt(p.x - board.x));
  set('y', pt(p.y - board.y));
  if (e.type === 'pointerdown') start = p;
  if (start && e.buttons & 1) {
    const dx = p.x - start.x, dy = p.y - start.y;
    set('d', pt(Math.hypot(dx, dy)));
    set('a', `${r(Math.round((Math.atan2(-dy, dx) * 180) / Math.PI * 10) / 10)}°`);
  }
}

export function activate(api) {
  api.css('info.css');
  api.panels.add({ id: 'info', name: 'Info', label: '&Info', icon: ICON, key: 'F8', group: 'align', mount, render });
  const canvas = document.getElementById('canvas');
  const up = () => { start = null; };
  canvas.addEventListener('pointermove', pointer);
  canvas.addEventListener('pointerdown', pointer);
  canvas.addEventListener('pointerup', up);
  api.onDispose(() => {
    canvas.removeEventListener('pointermove', pointer);
    canvas.removeEventListener('pointerdown', pointer);
    canvas.removeEventListener('pointerup', up);
    body = null;
  });
}
