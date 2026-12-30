// Shadows and glows that are pictures. Artwork from other programs brings its
// drop shadows expanded: a group holding a see-through picture of one colour,
// bigger than the artwork, behind it. The picture is part of the group, but
// what the user sees is a shape with a shadow, so the selection's box and
// handles fit the shape (editor.js selectionBounds) and a click on the shadow
// goes to what lies under it (hit.js), as for a live effect. In isolation of
// its group, or selected on its own (the Layers panel), it is a picture like
// any other.
//
// Which pictures these are is told from the artwork, nothing being stored:
// where the picture lies, then its pixels, read once a picture when first
// asked about. Until they are, a picture that multiplies is taken for one.

import { assets, findObject } from './doc.js';
import { bounds, unionBounds } from './geometry.js';

const SMALL = 48;              // px a side the pictures are looked at in
const known = new Map();       // picture ref -> true, false, or null while it is being read
let tell = () => {};
export const onShades = (fn) => { tell = fn; };

// Whether pixels (RGBA, side px square) are a shadow's: one colour, clear at
// the edges, and never clear throughout.
export function shadePixels(rgba, side) {
  const lo = [255, 255, 255], hi = [0, 0, 0];
  let edge = 0, clear = 0, seen = 0;
  for (let i = 0; i < side * side; i++) {
    const a = rgba[i * 4 + 3], x = i % side, y = (i - x) / side;
    if (!x || !y || x === side - 1 || y === side - 1) { edge++; if (a < 26) clear++; }
    if (a < 40) continue;
    seen++;
    for (let k = 0; k < 3; k++) { const v = rgba[i * 4 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  }
  return seen > 0 && clear >= edge * 0.8 && hi.every((v, k) => v - lo[k] <= 14);
}

async function read(ref) {
  known.set(ref, null);
  let yes = false;
  try {
    const m = /^data:([^;,]+);base64,/.exec(assets.get(ref) || '');
    if (m && m[1] !== 'image/jpeg') {
      const data = assets.get(ref).slice(m[0].length);
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: m[1] }), { resizeWidth: SMALL, resizeHeight: SMALL, resizeQuality: 'medium' });
      const g = new OffscreenCanvas(SMALL, SMALL).getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      bmp.close();
      yes = shadePixels(g.getImageData(0, 0, SMALL, SMALL).data, SMALL);
    }
  } catch (err) { console.error(err); }
  known.set(ref, yes);
  tell();
}

function isShadePicture(o) {
  const ref = o.image.ref, hit = known.get(ref);
  if (hit === undefined && assets.has(ref) && typeof createImageBitmap === 'function') read(ref);
  return known.get(ref) ?? o.blend === 'multiply';
}

// Whether o lies as a shadow does behind the artwork over it in its own
// group: reaching past it, and behind at least most of it.
export function liesBehind(o, over) {
  const p = o.nodes.length && bounds(o), b = p && unionBounds(over.map(bounds));
  if (!b || !b.w || !b.h) return false;
  const w = Math.min(p.x + p.w, b.x + b.w) - Math.max(p.x, b.x), h = Math.min(p.y + p.h, b.y + b.h) - Math.max(p.y, b.y);
  if (w < b.w * 0.6 || h < b.h * 0.6) return false;
  return p.x < b.x || p.y < b.y || p.x + p.w > b.x + b.w || p.y + p.h > b.y + b.h;
}

const could = (o) => !!(o.image && o.groups?.length && !o.clip && !o.mask && !o.trace);
const over = (o, list, from) => {
  const g = o.groups[o.groups.length - 1], out = [];
  for (let i = from + 1; i < list.length && list[i].groups?.includes(g); i++) if (list[i].visible !== false && !list[i].mask && list[i].nodes.length) out.push(list[i]);
  return out;
};

// Whether o, in the document, is a shadow of the artwork over it.
export function isShade(doc, o) {
  if (!could(o)) return false;
  const f = findObject(doc, o.id);
  if (!f) return false;
  const art = over(o, f.layer.objects, f.index).filter((q) => !could(q) || q.image.ref !== o.image.ref);
  return art.length > 0 && liesBehind(o, art) && isShadePicture(o);
}

// objs, in stacking order, without the shadows whose artwork is among them.
export function withoutShades(objs) {
  if (objs.length < 2 || !objs.some(could)) return objs;
  const out = objs.filter((o, i) => {
    if (!could(o)) return true;
    const art = over(o, objs, i);
    return !(art.length && liesBehind(o, art) && isShadePicture(o));
  });
  return out.length ? out : objs;
}

// What a marquee caught, without the shadows whose artwork it didn't.
export function withoutLoneShades(doc, objs) {
  if (!objs.some(could)) return objs;
  const caught = new Set(objs);
  return objs.filter((o) => {
    if (!isShade(doc, o)) return true;
    const f = findObject(doc, o.id);
    return over(o, f.layer.objects, f.index).some((q) => caught.has(q));
  });
}
