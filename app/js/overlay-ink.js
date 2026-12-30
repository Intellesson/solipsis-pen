// Draws the overlay (outlines, handles, guides, previews) on a canvas element
// instead of as SVG, for big drawings. Any change to an SVG on the page has
// the browser sort all the artwork into layers again, about 80 ms a frame in
// a book of 20,000 objects; a canvas of its own costs nothing of the kind.
//
// The overlay's SVG is still made (render.js) and stays the source: it is
// hidden, and its elements are drawn here with the styles the stylesheet gives
// them, so themes and extensions' overlays look the same. What this can't draw
// (the blinking caret, an element it doesn't know) has the SVG shown as usual.

import { ed } from './editor.js';

const svg = document.getElementById('overlays');
let canvas = null, ink = null, on = false;
let width = 0, height = 0;

function make() {
  canvas = document.createElement('canvas');
  canvas.id = 'overlay-ink';
  svg.after(canvas);
  ink = canvas.getContext('2d');
  // The size is told, not asked: asking on each frame has the page laid out.
  const size = () => { width = canvas.clientWidth; height = canvas.clientHeight; };
  size();
  new ResizeObserver(() => { size(); if (on) paint(); }).observe(canvas);
}

const TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'g']);
const num = (el, name) => parseFloat(el.getAttribute(name)) || 0;
const px = (v) => parseFloat(v) || 0;

// Path data is long for a big selection, so what was made of it is kept.
let made = new Map(), used = new Map();
function shapeOf(el, tag) {
  if (tag === 'path') {
    const d = el.getAttribute('d') || '';
    const p = used.get(d) || made.get(d) || new Path2D(d);
    used.set(d, p);
    return p;
  }
  const p = new Path2D();
  if (tag === 'rect') p.rect(num(el, 'x'), num(el, 'y'), num(el, 'width'), num(el, 'height'));
  else if (tag === 'circle') p.arc(num(el, 'cx'), num(el, 'cy'), num(el, 'r'), 0, Math.PI * 2);
  else if (tag === 'ellipse') p.ellipse(num(el, 'cx'), num(el, 'cy'), num(el, 'rx'), num(el, 'ry'), 0, 0, Math.PI * 2);
  else if (tag === 'line') { p.moveTo(num(el, 'x1'), num(el, 'y1')); p.lineTo(num(el, 'x2'), num(el, 'y2')); }
  else {
    const n = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
    for (let i = 0; i + 1 < n.length; i += 2) p.lineTo(n[i], n[i + 1]);
    if (tag === 'polygon') p.closePath();
  }
  return p;
}

// The styles that matter, read once per kind of element in a drawing. Null
// for one that can't be drawn here.
function styleOf(el, tag) {
  const s = getComputedStyle(el);
  if (s.animationName !== 'none' || s.mixBlendMode !== 'normal' || s.clipPath !== 'none' || s.maskImage !== 'none') return null;
  if (/url\(/.test(s.fill + s.stroke + s.filter) || s.markerEnd !== 'none' || s.markerStart !== 'none') return null;
  if (tag === 'g' && (s.opacity !== '1' || s.filter !== 'none')) return null;
  return {
    hidden: s.visibility === 'hidden', opacity: +s.opacity, filter: s.filter,
    fill: s.fill === 'none' ? null : s.fill, fillOpacity: +s.fillOpacity, rule: s.fillRule,
    stroke: s.stroke === 'none' ? null : s.stroke, strokeOpacity: +s.strokeOpacity, width: px(s.strokeWidth),
    dash: s.strokeDasharray === 'none' ? [] : s.strokeDasharray.split(/[\s,]+/).map(px), offset: px(s.strokeDashoffset),
    cap: s.strokeLinecap, join: s.strokeLinejoin, miter: +s.strokeMiterlimit || 4,
    still: s.vectorEffect === 'non-scaling-stroke',
    font: `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`, spacing: s.letterSpacing,
    anchor: { middle: 'center', end: 'right' }[s.textAnchor] || 'left',
  };
}

// The elements to draw, each with its style and matrix, or null if something
// among them can't be drawn here.
function gather(root, m, styles, out) {
  for (const el of root.children) {
    const tag = el.localName;
    if (!TAGS.has(tag) || (tag !== 'g' && el.children.length)) return null;
    // Attributes that set a style make an element a kind of its own.
    const key = `${tag}|${root.id}|${[...el.attributes].filter((a) => /^(class|style|fill|stroke|opacity|font|text-|vector|pointer|visib|filter|clip|mask|marker|id)/.test(a.name)).map((a) => `${a.name}=${a.value}`).join('|')}`;
    let s = styles.get(key);
    if (s === undefined) styles.set(key, s = styleOf(el, tag));
    if (!s) return null;
    const own = el.hasAttribute('transform') ? el.transform.baseVal.consolidate()?.matrix : null;
    const at = own ? m.multiply(new DOMMatrix([own.a, own.b, own.c, own.d, own.e, own.f])) : m;
    if (tag === 'g') { if (!gather(el, at, styles, out)) return null; } else if (!s.hidden) out.push({ el, tag, s, m: at });
  }
  return out;
}

function paint() {
  const k = window.devicePixelRatio || 1, v = ed.view;
  const screen = new DOMMatrix([k, 0, 0, k, 0, 0]);
  const view = screen.translate(v.x, v.y).scale(v.zoom).rotate(((v.angle || 0) * 180) / Math.PI);
  const styles = new Map(), list = [];
  const ok = gather(document.getElementById('overlay-view'), view, styles, list) && gather(document.getElementById('overlay'), screen, styles, list);
  if (!ok) return false;
  const w = Math.round(width * k), h = Math.round(height * k);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ink.setTransform(1, 0, 0, 1, 0, 0);
  ink.clearRect(0, 0, w, h);
  used = new Map();
  for (const { el, tag, s, m } of list) {
    ink.filter = s.filter;
    if (tag === 'text') {
      if (!s.fill) continue;
      ink.setTransform(m);
      ink.font = s.font;
      ink.letterSpacing = s.spacing === 'normal' ? '0px' : s.spacing;
      ink.textAlign = s.anchor;
      ink.fillStyle = s.fill;
      ink.globalAlpha = s.opacity * s.fillOpacity;
      ink.fillText(el.textContent, num(el, 'x'), num(el, 'y'));
      continue;
    }
    const shape = shapeOf(el, tag);
    if (s.fill && tag !== 'line') {
      ink.setTransform(m);
      ink.fillStyle = s.fill;
      ink.globalAlpha = s.opacity * s.fillOpacity;
      ink.fill(shape, s.rule);
    }
    if (!s.stroke || !(s.width > 0)) continue;
    ink.strokeStyle = s.stroke;
    ink.globalAlpha = s.opacity * s.strokeOpacity;
    ink.lineWidth = s.width;
    ink.setLineDash(s.dash);
    ink.lineDashOffset = s.offset;
    ink.lineCap = s.cap;
    ink.lineJoin = s.join;
    ink.miterLimit = s.miter;
    if (s.still) {
      // The same width at any zoom: the shape is moved, not the pen.
      const p = new Path2D();
      p.addPath(shape, screen.inverse().multiply(m));
      ink.setTransform(screen);
      ink.stroke(p);
    } else {
      ink.setTransform(m);
      ink.stroke(shape);
    }
  }
  made = used;
  return true;
}

// After the overlay's SVG has been made. big: whether the drawing is big
// enough for this to be worth it.
export function inkOverlay(big) {
  if (!big && !on) return;
  if (big && !canvas) make();
  const now = big && paint();
  if (now === on) return;
  on = now;
  svg.style.display = on ? 'none' : '';
  canvas.style.display = on ? '' : 'none';
}
