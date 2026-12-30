// The mini map (View > Mini Map): the whole drawing in the canvas's bottom left
// corner, with a box round the part in view. Unlike the Navigator panel it is
// always there, so it has to cost nearly nothing: the drawing is made into one
// small picture (atlas) once the document has been still for a moment, and
// moving about only draws that picture and the box again. Minimised, it is a
// button in the same corner and does no work.
//
// The map takes in the view too, so the box is never off it. A drawing of many
// objects or heavy pictures is mapped as a coloured block for each object
// (bigger than BUSY or HEAVY), since drawing it whole would hold the page.
//
// What the canvas hides is hidden here too: artwork off the pages (the mode's
// clip(), as for Hide Page Overflow) and what extensions keep off a board
// (artClipsOf(), as for Kill Overspill; toSVG() sees to that by itself). A
// block goes no further than the clipping paths it is in.

import { ed, changed } from '/js/editor.js';
import { assets } from '/js/doc.js';
import { boardsShown, modeOf } from '/js/boards.js';
import { bounds } from '/js/geometry.js';
import { toSVG, artClipsOf } from '/js/markup.js';
import { svgImage } from '/js/raster.js';
import { toDoc, toScreen, viewCenter, zoomTo } from '/js/view.js';
import { planeBox } from '/js/plane.js';
import { whenHome } from '/js/tabs.js';
import { ID } from '/js/brand.js';
import { worldOf, sizeOf, frameOf, marker, within } from './map.js';

const STORE = `${ID}.mini-map`;
const BUSY = 1500, HEAVY = 3e6;   // objects, and characters of pictures
const ICONS = {
  small: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  map: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1"/><rect class="mm-here" x="4" y="7" width="5" height="4"/></svg>',
};
const QUIET = 700;                // ms without a change before it is drawn again

export function activate(api) {
  api.css('mini-map.css');
  const stage = document.getElementById('stage'), box = document.createElement('div'), canvas = document.createElement('canvas');
  box.className = 'mini-map';
  canvas.title = 'Mini Map';
  const fold = Object.assign(document.createElement('button'), { type: 'button' });
  box.append(canvas, fold);
  stage.append(box);

  let shown = localStorage.getItem(STORE) !== 'off', small = localStorage.getItem(STORE) === 'small', timer = 0, turn = 0, frame = 0, gone = false;
  let atlas = null;   // { doc, world, canvas }: the drawing as last mapped
  let held = null;    // the frame while the map is being dragged on, so it keeps still

  const canvasSize = () => { const r = document.getElementById('canvas').getBoundingClientRect(); return { w: r.width, h: r.height }; };
  // The view's corners in the document.
  const corners = () => { const { w, h } = canvasSize(); return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => toDoc(x, y)); };

  // ---------- the picture ----------

  function heavy(doc) {
    let objects = 0, size = 0;
    const seen = new Set();
    for (const l of doc.layers) {
      if ((objects += l.objects.length) > BUSY) return true;
      for (const o of l.objects) {
        const ref = o.image?.ref;
        if (ref && !seen.has(ref)) { seen.add(ref); if ((size += assets.get(ref)?.length || 0) > HEAVY) return true; }
      }
    }
    return false;
  }
  // The boxes of the clipping paths, by the group each clips.
  function clipBoxes(objects) {
    const out = new Map();
    for (const o of objects) { const id = o.clip && o.visible !== false && o.groups?.at(-1); if (id && !out.has(id)) out.set(id, bounds(o)); }
    return out;
  }
  function blocks(c, doc, world, s) {
    const only = artClipsOf(doc, world), areas = new Map();
    const areaOf = (d) => { if (!areas.has(d)) { const p = new Path2D(); p.addPath(new Path2D(d), new DOMMatrix([s, 0, 0, s, -world.x * s, -world.y * s])); areas.set(d, p); } return areas.get(d); };
    for (const l of doc.layers) {
      if (l.visible === false) continue;
      const masks = clipBoxes(l.objects);
      for (const o of l.objects) {
        if (o.visible === false || o.clip || o.mask) continue;
        const paint = o.image ? '#8d99a6' : o.text ? '#777777' : [o.fill, o.stroke].find((v) => typeof v === 'string' && v !== 'none') || (o.fill && o.fill !== 'none' ? '#8d99a6' : null), b = paint && within(bounds(o), (o.groups || []).map((id) => masks.get(id)));
        if (!b || b.x > world.x + world.width || b.y > world.y + world.height || b.x + b.w < world.x || b.y + b.h < world.y) continue;
        const cuts = only?.size ? [...(o.groups || []), o.id].filter((id) => only.has(id)).map((id) => only.get(id)) : [];
        if (cuts.includes(null)) continue;
        if (cuts.length) { c.save(); for (const d of cuts) c.clip(areaOf(d), 'evenodd'); }
        c.globalAlpha = Math.min(1, o.opacity ?? 1) * (o.text ? 0.45 : 0.8);
        c.fillStyle = paint;
        c.fillRect((b.x - world.x) * s, (b.y - world.y) * s, Math.max(0.5, b.w * s), Math.max(0.5, b.h * s));
        if (cuts.length) c.restore();
      }
    }
    c.globalAlpha = 1;
  }
  async function make() {
    timer = 0;
    const mine = ++turn;
    await whenHome();   // an agent may have its own document in for a moment
    if (gone || !shown || small || mine !== turn || !ed.doc) return;
    const doc = ed.doc, boards = boardsShown().filter(Boolean), world = worldOf(boards), { w, h } = sizeOf(world, canvasSize());
    const s = Math.min(w / world.width, h / world.height) * 2 * Math.max(1, devicePixelRatio || 1);
    const pic = document.createElement('canvas');
    pic.width = Math.max(1, Math.round(world.width * s));
    pic.height = Math.max(1, Math.round(world.height * s));
    const c = pic.getContext('2d');
    c.fillStyle = '#fff';
    for (const b of boards) c.fillRect((b.x - world.x) * s, (b.y - world.y) * s, b.width * s, b.height * s);
    const side = modeOf(doc)?.clip?.();
    if (side) {
      c.beginPath();
      for (const [x, y, bw, bh] of side.rects || [[side.x, world.y, side.width, world.height]]) c.rect((x - world.x) * s, (y - world.y) * s, bw * s, bh * s);
      c.clip();
    }
    if (heavy(doc)) blocks(c, doc, world, s);
    else {
      try {
        const img = await svgImage(toSVG(doc, { board: world, size: `width="${pic.width}" height="${pic.height}"` }));
        if (gone || mine !== turn) return;
        c.drawImage(img, 0, 0, pic.width, pic.height);
      } catch (err) { console.error('Mini Map:', err); blocks(c, doc, world, s); }
    }
    atlas = { doc, world, canvas: pic };
    draw();
  }
  const soon = (ms = QUIET) => { clearTimeout(timer); timer = 0; if (shown && !small) timer = setTimeout(make, ms); };

  // ---------- the map ----------

  function frameNow() {
    const boards = boardsShown().filter(Boolean), world = worldOf(boards), size = sizeOf(world, canvasSize());
    return held || frameOf(world, corners(), size);
  }
  function draw() {
    frame = 0;
    const { w: sw, h: sh } = canvasSize();
    box.hidden = !shown || !ed.doc || sw < 420 || sh < 300;
    box.classList.toggle('small', small);
    if (fold.title !== (small ? 'Show Mini Map' : 'Minimise')) { fold.title = small ? 'Show Mini Map' : 'Minimise'; fold.innerHTML = small ? ICONS.map : ICONS.small; }
    if (small) box.style.width = box.style.height = '';
    if (box.hidden || small) return;
    const f = frameNow(), k = Math.max(1, devicePixelRatio || 1), W = Math.round(f.w * k), H = Math.round(f.h * k);
    box.style.width = `${f.w}px`;
    box.style.height = `${f.h}px`;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const c = canvas.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, f.w, f.h);
    if (atlas?.doc === ed.doc) {
      const p = f.to(atlas.world.x, atlas.world.y);
      c.drawImage(atlas.canvas, p.x, p.y, atlas.world.width * f.s, atlas.world.height * f.s);
    } else {
      c.fillStyle = '#fff';
      for (const b of boardsShown().filter(Boolean)) { const p = f.to(b.x, b.y); c.fillRect(p.x, p.y, b.width * f.s, b.height * f.s); }
    }
    // Beyond the edge of the canvas is dark here too.
    const e = planeBox();
    if (e) {
      const p = f.to(e.x, e.y);
      c.beginPath(); c.rect(0, 0, f.w, f.h); c.rect(p.x, p.y, e.width * f.s, e.height * f.s);
      c.fillStyle = 'rgba(0, 0, 0, 0.45)'; c.fill('evenodd');
    }
    const pts = corners().map((p) => f.to(p.x, p.y)), dot = marker(pts);
    c.beginPath();
    if (dot) c.arc(dot.x, dot.y, 4, 0, Math.PI * 2);
    else { pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); }
    c.fillStyle = 'rgba(255, 60, 60, 0.12)';
    c.fill();
    // Edged in white, so it shows on red artwork as well.
    c.lineWidth = 3.5; c.strokeStyle = 'rgba(255, 255, 255, 0.75)'; c.stroke();
    c.lineWidth = 1.75; c.strokeStyle = '#e33333'; c.stroke();
  }
  // Drawn with the canvas, and never while an agent has its own document in.
  const redraw = () => { frame ||= requestAnimationFrame(() => { whenHome().then(() => { if (!gone) draw(); }); }); };

  // ---------- going places ----------

  function centreOn(p) {
    const { w, h } = canvasSize();
    ed.view.x = ed.view.y = 0;
    const s = toScreen(p.x, p.y);
    ed.view.x = w / 2 - s.x;
    ed.view.y = h / 2 - s.y;
    changed('view');
  }
  box.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (e.button !== 0 || small || fold.contains(e.target)) return;
    e.preventDefault();
    const f = frameNow(), r = canvas.getBoundingClientRect(), at = (ev) => f.from(ev.clientX - r.left, ev.clientY - r.top), p0 = at(e);
    const v = corners(), xs = v.map((p) => p.x), ys = v.map((p) => p.y);
    const inside = p0.x >= Math.min(...xs) && p0.x <= Math.max(...xs) && p0.y >= Math.min(...ys) && p0.y <= Math.max(...ys);
    held = f;
    if (!inside) centreOn(p0);
    const c0 = viewCenter();
    try { box.setPointerCapture(e.pointerId); } catch { /* a pointer the page made */ }
    const move = (ev) => { const p = at(ev); centreOn({ x: c0.x + p.x - p0.x, y: c0.y + p.y - p0.y }); };
    const up = () => { held = null; box.removeEventListener('pointermove', move); for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) box.removeEventListener(t, up); redraw(); };
    box.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) box.addEventListener(t, up);
  });
  box.addEventListener('wheel', (e) => { e.preventDefault(); e.stopPropagation(); zoomTo(ed.view.zoom * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.002)); }, { passive: false });

  // ---------- keeping up ----------

  api.onChange((kinds) => {
    if (!shown || small) return;
    redraw();
    if (kinds.has('doc') || atlas?.doc !== ed.doc) soon();
  });
  const sized = new ResizeObserver(redraw);
  sized.observe(stage);
  function set(on, little) {
    shown = on;
    small = little;
    localStorage.setItem(STORE, !on ? 'off' : little ? 'small' : 'on');
    if (on && !little) soon(0); else { clearTimeout(timer); atlas = null; }
    redraw();
  }
  fold.addEventListener('click', () => { fold.blur(); set(true, !small); });
  api.commands.add('view.mini-map', () => set(!shown, false), { label: '&Mini Map', menu: 'View', checked: () => shown });
  soon();
  redraw();
  api.onDispose(() => { gone = true; clearTimeout(timer); cancelAnimationFrame(frame); sized.disconnect(); box.remove(); });
}
