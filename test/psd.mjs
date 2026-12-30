// PSD (app/extensions/format-psd/psd-file.js): PackBits, files written then
// read back (layers, bounds, opacity, groups, masks, 16-bit, CMYK, indexed,
// .psb, ZIP), and a real Photoshop file when one is to hand.
// node test/psd.mjs

import { existsSync, readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { readPsd, writePsd, unpackBits, packBits, rgbaPlanes, mattePlanes, isPsd, isBlank } from '../app/extensions/format-psd/psd-file.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const near = (a, b, d = 1) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= d);
const hex = (s) => Uint8Array.from(s.split(' '), (x) => parseInt(x, 16));

// ---------- PackBits (Apple's Technical Note TN1023 example) ----------
{
  const plain = hex('AA AA AA 80 00 2A AA AA AA AA 80 00 2A 22 AA AA AA AA AA AA AA AA AA AA');
  const packed = hex('FE AA 02 80 00 2A FD AA 03 80 00 2A 22 F7 AA');
  const out = new Uint8Array(plain.length);
  unpackBits(packed, 0, packed.length, out, 0, out.length);
  check(same(out, plain), 'PackBits: TN1023 unpacks');
  const again = Uint8Array.from(packBits(plain));
  const back = new Uint8Array(plain.length);
  unpackBits(again, 0, again.length, back, 0, back.length);
  check(same(back, plain), 'PackBits: packs and unpacks');
  check(again.length <= packed.length, `PackBits: packs as small as TN1023 (${again.length})`);
  // Long runs and long literals, past 128.
  const long = new Uint8Array(700);
  for (let i = 0; i < 700; i++) long[i] = i < 300 ? 7 : (i * 37) & 255;
  const p = Uint8Array.from(packBits(long)), b = new Uint8Array(700);
  unpackBits(p, 0, p.length, b, 0, 700);
  check(same(b, long), 'PackBits: long runs and literals');
}

// A picture: w x h RGBA with something in every channel.
function art(w, h, seed) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = (i * 7 + seed) & 255; d[i * 4 + 1] = (i * 13 + seed * 3) & 255; d[i * 4 + 2] = (i * 5) & 255;
    d[i * 4 + 3] = i % 3 ? 255 : (i * 11) & 255;
  }
  return d;
}
const layer = (name, left, top, w, h, rgba, extra = {}) => {
  const [r, g, b, a] = rgbaPlanes(rgba, w * h);
  return { name, left, top, width: w, height: h, channels: [{ id: -1, data: a }, { id: 0, data: r }, { id: 1, data: g }, { id: 2, data: b }], ...extra };
};
// A section divider block: 'lsct' of the given type.
const lsct = (type) => { const d = new Uint8Array(12); new DataView(d.buffer).setUint32(0, type); d.set([56, 66, 73, 77, 110, 111, 114, 109], 4); return { key: 'lsct', data: d }; };

// ---------- 8-bit RGB layers, both compressions, and .psb ----------
for (const [compression, psb] of [[1, false], [0, false], [1, true]]) {
  const what = `${psb ? 'PSB' : 'PSD'} ${compression ? 'PackBits' : 'raw'}`;
  const W = 40, H = 30;
  const a = art(12, 9, 1), b = art(20, 14, 2), whole = art(W, H, 3);
  const bytes = writePsd({
    width: W, height: H, compression, psb, ppi: 144, mergedAlpha: true,
    layers: [
      layer('Bottom', 3, 4, 12, 9, a, { opacity: 128 }),
      layer('Top ✓', -5, 20, 20, 14, b, { hidden: true, blend: 'mul ' }),
    ],
    composite: mattePlanes(whole, W * H),
  });
  check(isPsd(bytes), `${what}: is a PSD`);
  const psd = await readPsd(bytes);
  check(psd.width === W && psd.height === H && psd.psb === psb && psd.ppi === 144, `${what}: header and resolution`);
  check(psd.layers.length === 2, `${what}: two layers (${psd.layers.length})`);
  const [l1, l2] = psd.layers;
  check(l1.name === 'Bottom' && l2.name === 'Top ✓', `${what}: names, Unicode included (${l1.name}, ${l2.name})`);
  check(l1.left === 3 && l1.top === 4 && l1.width === 12 && l1.height === 9, `${what}: bounds`);
  check(l2.left === -5 && l2.top === 20 && l2.width === 20 && l2.height === 14, `${what}: bounds past the canvas`);
  check(Math.abs(l1.opacity - 128 / 255) < 1e-9 && l2.opacity === 1, `${what}: opacity`);
  check(!l1.hidden && l2.hidden, `${what}: hidden`);
  check(l2.blend === 'mul ' && l1.blend === 'norm', `${what}: blend`);
  check(same(l1.rgba, a) && same(l2.rgba, b), `${what}: layer pixels`);
  // The composite is kept blended with white and taken back off: exact where
  // opaque, near elsewhere (not where alpha is tiny).
  const c = psd.composite.rgba;
  let ok = true;
  for (let i = 0; i < W * H; i++) {
    const al = whole[i * 4 + 3];
    if (c[i * 4 + 3] !== al) ok = false;
    if (al > 40) for (let k = 0; k < 3; k++) if (Math.abs(c[i * 4 + k] - whole[i * 4 + k]) > 255 / al + 1) ok = false;
  }
  check(ok, `${what}: flattened picture`);
  // Placing reads no layer pixels.
  const flat = await readPsd(bytes, { layers: false });
  check(flat.layers.length === 2 && !flat.layers[0].rgba && flat.composite, `${what}: the flattened picture alone`);
}

// ---------- groups, a layer mask, effects and kinds ----------
{
  const W = 10, H = 10, px = art(4, 4, 5);
  const mask = new Uint8Array(4 * 4).fill(0);
  for (let i = 0; i < 8; i++) mask[i] = 255;           // top half shows
  const blk = (key) => ({ key, data: new Uint8Array(4) });
  const bytes = writePsd({
    width: W, height: H, compression: 1,
    layers: [
      layer('Loose', 0, 0, 4, 4, px),
      { name: '</Layer group>', left: 0, top: 0, width: 0, height: 0, channels: [], blocks: [lsct(3)] },
      { name: '</Layer group>', left: 0, top: 0, width: 0, height: 0, channels: [], blocks: [lsct(3)] },
      { ...layer('Masked', 2, 2, 4, 4, px), mask: { top: 2, left: 2, bottom: 6, right: 6, color: 0 } },
      { name: 'Inner', left: 0, top: 0, width: 0, height: 0, channels: [], blocks: [lsct(1)], opacity: 128 },
      layer('With effects', 1, 1, 4, 4, px, { blocks: [blk('lfx2')] }),
      { name: 'Curves 1', left: 0, top: 0, width: 0, height: 0, channels: [], blocks: [blk('curv')] },
      { name: 'Outer', left: 0, top: 0, width: 0, height: 0, channels: [], blocks: [lsct(2)], hidden: true },
      layer('Words', 0, 0, 4, 4, px, { blocks: [blk('TySh')] }),
    ].map((L) => (L.name === 'Masked' ? { ...L, channels: [...L.channels, { id: -2, data: mask }] } : L)),
    composite: [0, 1, 2].map(() => new Uint8Array(W * H).fill(255)),
  });
  const psd = await readPsd(bytes);
  const by = Object.fromEntries(psd.layers.map((L) => [L.name, L]));
  check(psd.layers.map((L) => L.name).join() === 'Loose,Masked,With effects,Curves 1,Words', `groups: members in order (${psd.layers.map((L) => L.name)})`);
  check(by.Masked.path.join('/') === 'Outer/Inner' && by['With effects'].path.join('/') === 'Outer', 'groups: paths');
  check(by.Masked.hidden && by['Curves 1'].hidden && !by.Words.hidden && !by.Loose.hidden, 'groups: a hidden group hides its members');
  check(Math.abs(by.Masked.opacity - 128 / 255) < 1e-9 && by['With effects'].opacity === 1, 'groups: a group\'s opacity');
  check(by['With effects'].effects && by['Curves 1'].kind === 'adjustment' && by.Words.kind === 'type' && by.Loose.kind === 'pixel', 'kinds and effects');
  const m = by.Masked.rgba;
  check(m[3] === px[3] && m[7] === px[7] && m[8 * 4 + 3] === 0 && m[15 * 4 + 3] === 0, 'a layer mask hides the bottom half');
  check(isBlank(psd.composite), 'a white flattened picture is blank');
}

// ---------- 16-bit greyscale, layers in Lr16 ----------
{
  const W = 6, H = 5, n = W * H;
  const grey16 = new Uint8Array(n * 2), alpha16 = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { grey16[i * 2] = i * 8; grey16[i * 2 + 1] = 99; alpha16[i * 2] = 255 - i; alpha16[i * 2 + 1] = 7; }
  const bytes = writePsd({
    width: W, height: H, mode: 1, depth: 16, compression: 1, lr16: true,
    layers: [{ name: 'Deep', left: 0, top: 0, width: W, height: H, channels: [{ id: -1, data: alpha16 }, { id: 0, data: grey16 }] }],
    composite: [grey16],
  });
  const psd = await readPsd(bytes);
  check(psd.depth === 16 && psd.layers.length === 1 && psd.layers[0].name === 'Deep', '16-bit: layers found in Lr16');
  const d = psd.layers[0].rgba;
  check([...Array(n).keys()].every((i) => d[i * 4] === i * 8 && d[i * 4 + 1] === i * 8 && d[i * 4 + 3] === 255 - i), '16-bit: grey and alpha, high bytes');
  check(psd.composite.rgba[4 * 3] === 24 && psd.composite.rgba[3] === 255, '16-bit: flattened picture');
}

// ---------- CMYK, stored inverted ----------
{
  const W = 3, H = 1;
  // Paper white; full cyan; 50% black.
  const c = Uint8Array.of(255, 0, 255), m = Uint8Array.of(255, 255, 255), y = Uint8Array.of(255, 255, 255), k = Uint8Array.of(255, 255, 128);
  const bytes = writePsd({ width: W, height: H, mode: 4, compression: 1, composite: [c, m, y, k] });
  const d = (await readPsd(bytes)).composite.rgba;
  check(near([...d.slice(0, 4)], [255, 255, 255, 255]) && near([...d.slice(4, 8)], [0, 255, 255, 255]) && near([...d.slice(8, 12)], [128, 128, 128, 255]), `CMYK: converted (${[...d]})`);
}

// ---------- indexed ----------
{
  const palette = new Uint8Array(768);
  palette.set([10, 20, 30], 0); palette.set([200, 100, 50], 3 * 5);
  const bytes = writePsd({ width: 2, height: 1, mode: 2, compression: 0, palette, composite: [Uint8Array.of(0, 5)] });
  const d = (await readPsd(bytes)).composite.rgba;
  check(same([...d], [10, 20, 30, 255, 200, 100, 50, 255]), `indexed: the palette (${[...d]})`);
}

// ---------- ZIP with prediction, made by hand ----------
{
  const W = 4, H = 2, rows = [];
  const plane = (f) => Array.from({ length: W * H }, (_, i) => f(i) & 255);
  const planes = [plane((i) => i * 30), plane((i) => 255 - i * 9), plane((i) => i * i)];
  for (const p of planes) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rows.push((p[y * W + x] - (x ? p[y * W + x - 1] : 0)) & 255);
  const z = deflateSync(Uint8Array.from(rows));
  const head = new Uint8Array(26 + 12 + 2);
  const v = new DataView(head.buffer);
  head.set([56, 66, 80, 83]); v.setUint16(4, 1); v.setUint16(12, 3); v.setUint32(14, H); v.setUint32(18, W); v.setUint16(22, 8); v.setUint16(24, 3);
  v.setUint16(38, 3);
  const bytes = new Uint8Array(head.length + z.length);
  bytes.set(head); bytes.set(z, head.length);
  const d = (await readPsd(bytes)).composite.rgba;
  check([...Array(W * H).keys()].every((i) => d[i * 4] === planes[0][i] && d[i * 4 + 1] === planes[1][i] && d[i * 4 + 2] === planes[2][i]), 'ZIP with prediction');
}

// ---------- a real Photoshop file, read only ----------
const REAL = 'C:/Program Files/Adobe/Adobe Photoshop 2027/Required/Plug-ins/Generator/crema.generate/node_modules/generator-assets/test/resources/all-layer-types.psd';
if (existsSync(REAL)) {
  const psd = await readPsd(new Uint8Array(readFileSync(REAL)));
  const kinds = Object.fromEntries(psd.layers.map((L) => [L.name, L.kind]));
  check(psd.width === 1000 && psd.height === 714 && psd.ppi === 300, 'real file: size and resolution');
  check(kinds['text layer'] === 'type' && kinds['adjustment layer'] === 'adjustment' && kinds['smart object layer'] === 'smart' && kinds['shape layer'] === 'fill' && kinds.Background === 'pixel', 'real file: kinds');
  check(psd.layers.find((L) => L.name === 'pixel mask layer')?.path.join() === 'group', 'real file: a group');
  check(psd.layers.find((L) => L.name === 'effects layer')?.effects, 'real file: effects');
  check(psd.layers.find((L) => L.name === 'vector mask layer')?.vectorMask, 'real file: a vector mask');
  check(psd.composite && !isBlank(psd.composite), 'real file: the flattened picture');
} else console.log('(no real Photoshop file here: skipped)');

if (failed) { console.log(`${failed} PSD check(s) failed`); process.exit(1); }
console.log('PSD: all checks passed');
