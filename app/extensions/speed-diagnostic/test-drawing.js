// Test Drawing: the time a mouse move takes with everything shown, then with
// one kind of artwork hidden at a time, so the slow kind shows itself. Hiding
// is a stylesheet put on for a moment; the document isn't touched.

import { middle } from './diagnose.js';

const PARTS = [
  ['effects', '#content [filter], #content [mask], #content [style*="mix-blend-mode"], #content [style*="filter"]'],
  ['pictures', '#content image'],
  ['gradients and patterns', '#content [fill^="url("], #content [stroke^="url("]'],
  ['clipped artwork', '#content [clip-path]'],
  ['parent pages', '#parents > *'],
  ['page numbers', '#canvas-layers > *'],
  ['outlines and guides', '#overlays, #overlay-ink'],
  ['any artwork', '#content'],
];
const FRAMES = 10, MOST = 800, SETTLE = 4, SETTLING = 600;
const frame = () => new Promise((r) => requestAnimationFrame(r));

// The middle time between frames while the mouse is made to sweep the canvas.
async function time(canvas) {
  const b = canvas.getBoundingClientRect(), list = [], t0 = performance.now();
  await frame();
  let last = await frame(), from = 0;
  // The first frames after something is hidden or shown again draw it all anew; they don't count.
  for (let i = 0; ; i++) {
    const settled = i >= SETTLE || (i > 0 && performance.now() - t0 > SETTLING);
    if (settled && !from) from = performance.now();
    if (from && (list.length >= FRAMES || performance.now() - from > MOST)) break;
    const x = b.left + b.width * (0.3 + (0.4 * (i % FRAMES)) / FRAMES), y = b.top + b.height * (0.35 + 0.3 * ((i * 0.37) % 1));
    const el = document.elementFromPoint(x, y);
    (el && canvas.contains(el) ? el : canvas).dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: 'mouse' }));
    const now = await frame();
    if (from) list.push(now - last);
    last = now;
  }
  return Math.round(middle(list));
}

export async function testDrawing() {
  const canvas = document.getElementById('canvas'), sheet = document.createElement('style');
  document.head.append(sheet);
  try {
    let all = await time(canvas);
    const parts = [];
    for (const [name, sel] of PARTS) {
      if (!document.querySelector(sel)) continue;
      sheet.textContent = `${sel} { display: none !important; }`;
      parts.push({ name, ms: await time(canvas) });
      sheet.textContent = '';
    }
    all = Math.round((all + await time(canvas)) / 2);
    // Worth naming: a quarter off, and more than a hair.
    for (const p of parts) p.saves = all - p.ms > Math.max(8, all * 0.25);
    return { all, parts };
  } finally {
    sheet.remove();
  }
}
