// EPS (app/extensions/format-eps/eps-file.js): the DOS EPS header, the
// header comments, Illustrator's native data inside, the previews (TIFF and
// EPSI) and the file we write.
// node test/eps.mjs

import { isDosEps, epsParts, epsInfo, nativeData, epsiPreview, decodeTiff, encodeTiff, asEps, wrapEps, findText } from '../app/extensions/format-eps/eps-file.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const text = (b) => String.fromCharCode(...b);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// A small TIFF, made by hand: { width, height, spp, bps, comp, photo, data, le, map, predictor }.
function tiff({ width, height, spp = 3, bps = 8, comp = 1, photo = 2, data, le = true, map, predictor }) {
  const tags = [[256, 4, [width]], [257, 4, [height]], [258, 3, Array(spp).fill(bps)], [259, 3, [comp]], [262, 3, [photo]],
    [273, 4, [0]], [277, 3, [spp]], [278, 4, [height]], [279, 4, [data.length]]];
  if (predictor) tags.push([317, 3, [predictor]]);
  if (map) tags.push([320, 3, map]);
  tags.sort((a, b) => a[0] - b[0]);
  const ifd = 8, extraAt = ifd + 2 + tags.length * 12 + 4;
  const extras = [];
  let extraLen = 0;
  for (const [, type, vals] of tags) { const n = vals.length * (type === 3 ? 2 : 4); if (n > 4) { extras.push(extraLen); extraLen += n; } else extras.push(-1); }
  const dataAt = extraAt + extraLen;
  const out = new Uint8Array(dataAt + data.length), v = new DataView(out.buffer);
  out.set(le ? [0x49, 0x49] : [0x4d, 0x4d]);
  v.setUint16(2, 42, le); v.setUint32(4, ifd, le); v.setUint16(ifd, tags.length, le);
  tags.forEach(([t, type, vals], i) => {
    const e = ifd + 2 + i * 12;
    if (t === 273) vals = [dataAt];
    v.setUint16(e, t, le); v.setUint16(e + 2, type, le); v.setUint32(e + 4, vals.length, le);
    const at = extras[i] < 0 ? e + 8 : extraAt + extras[i];
    if (extras[i] >= 0) v.setUint32(e + 8, at, le);
    vals.forEach((x, k) => (type === 3 ? v.setUint16(at + 2 * k, x, le) : v.setUint32(at + 4 * k, x, le)));
  });
  out.set(data, dataAt);
  return out;
}
const px = (pic, x, y) => [...pic.rgba.subarray((y * pic.width + x) * 4, (y * pic.width + x) * 4 + 4)];

// The TIFF we write reads back, laid on white.
{
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0, 10, 20, 30, 255, 0, 0, 0, 128]);
  const t = encodeTiff(rgba, 3, 2);
  const pic = await decodeTiff(t);
  check(pic.width === 3 && pic.height === 2, 'own TIFF: size');
  check(same(px(pic, 0, 0), [255, 0, 0, 255]) && same(px(pic, 2, 0), [0, 0, 255, 255]), 'own TIFF: colours');
  check(same(px(pic, 0, 1), [255, 255, 255, 255]), 'own TIFF: transparent becomes white');
  check(same(px(pic, 2, 1), [127, 127, 127, 255]), 'own TIFF: half see-through black becomes grey');
}

// Other TIFFs: big-endian, grey, palette, PackBits, LZW, Deflate, predictor.
{
  const rgb = await decodeTiff(tiff({ width: 2, height: 1, data: Uint8Array.of(1, 2, 3, 4, 5, 6), le: false }));
  check(same(px(rgb, 1, 0), [4, 5, 6, 255]), 'big-endian RGB');
  const grey = await decodeTiff(tiff({ width: 8, height: 1, spp: 1, bps: 1, photo: 0, data: Uint8Array.of(0b10000001) }));
  check(px(grey, 0, 0)[0] === 0 && px(grey, 1, 0)[0] === 255 && px(grey, 7, 0)[0] === 0, '1-bit white-is-zero');
  const map = [...Array(16)].map((_, i) => i * 4096).concat(Array(16).fill(0), Array(16).fill(65535));
  const pal = await decodeTiff(tiff({ width: 2, height: 1, spp: 1, bps: 4, photo: 3, data: Uint8Array.of(0x0f), map }));
  check(same(px(pal, 1, 0), [240, 0, 255, 255]), '4-bit palette');
  const packed = await decodeTiff(tiff({ width: 4, height: 1, spp: 1, photo: 1, comp: 32773, data: Uint8Array.of(0xfd, 9, 1, 7) }));
  check(packed.rgba[0] === 9 && packed.rgba[12] === 9, 'PackBits run');
  // LZW for AAAAB: clear, A, (AA, not yet in the table), A, B, end; 9 bits each.
  const codes = [256, 65, 258, 65, 66, 257];
  let bits = '';
  for (const c of codes) bits += c.toString(2).padStart(9, '0');
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const lzwData = Uint8Array.from(bits.match(/.{8}/g), (b) => parseInt(b, 2));
  const lzw = await decodeTiff(tiff({ width: 5, height: 1, spp: 1, photo: 1, comp: 5, data: lzwData }));
  check([0, 1, 2, 3, 4].map((x) => px(lzw, x, 0)[0]).join() === '65,65,65,65,66', 'LZW with a code not yet in the table');
  const raw = Uint8Array.of(10, 20, 30, 5, 5, 5);   // differences: 10 20 30, then 15 25 35
  const zipped = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const zip = await decodeTiff(tiff({ width: 2, height: 1, comp: 8, predictor: 2, data: zipped }));
  check(same(px(zip, 1, 0), [15, 25, 35, 255]), 'Deflate with the horizontal predictor');
  let threw = false;
  try { await decodeTiff(bytes('GIF89a')); } catch { threw = true; }
  check(threw, 'not a TIFF throws');
}

// What we write: EPSF header, the board as bounding box, the DOS header.
const native = bytes([
  '%!PS-Adobe-3.0 ', '%%Creator: Adobe Illustrator(R) 24.0', '%%Title: (x.eps)',
  '%%BoundingBox: 10 -60 50 -20', '%%HiResBoundingBox: 10.2 -59.5 49.5 -20.1', '%AI5_FileFormat 14.0', '%%EndComments',
  '%%BeginProlog', '%%EndProlog', '%%Trailer', '%%EOF', '',
].join('\r\n'));
{
  const ps = asEps(native, [0, -792, 612, 0]);
  const t = text(ps);
  check(t.startsWith('%!PS-Adobe-3.0 EPSF-3.0\r\n'), 'asEps: EPSF first line');
  check(t.includes('\r\n%%BoundingBox: 0 -792 612 0\r\n') && t.includes('\r\n%%HiResBoundingBox: 0 -792 612 0\r\n'), 'asEps: the board as the bounding boxes');
  check(!t.includes('10 -60 50 -20'), 'asEps: the artwork box is gone');
  check(t.endsWith('%%EndComments\r\n%%BeginProlog\r\n%%EndProlog\r\n%%Trailer\r\n%%EOF\r\n'), 'asEps: the rest as it was');
  const info = epsInfo(ps);
  check(same(info.box, [0, -792, 612, 0]) && info.creator.startsWith('Adobe Illustrator'), 'epsInfo reads it back');
  const nd = nativeData(ps);
  check(nd && !nd.sure && nd.bytes === ps, 'Illustrator data: the whole file');

  const preview = encodeTiff(new Uint8ClampedArray(4 * 4).fill(255), 2, 2);
  const file = wrapEps(ps, preview);
  check(isDosEps(file) && !isDosEps(ps), 'DOS EPS magic');
  const parts = epsParts(file);
  check(same(parts.ps, ps) && same(parts.tiff, preview) && parts.wmf === null, 'DOS EPS: PostScript and TIFF found again');
  check(new DataView(file.buffer).getUint16(28, true) === 0xffff, 'DOS EPS: no checksum');
  check(wrapEps(ps, null) === ps, 'no preview: the PostScript alone');
  const broken = file.slice(0, 40);
  check(epsParts(broken).ps === null, 'DOS EPS: a header pointing past the end');
}

// Illustrator 9 and later: the native data after the drawing.
{
  const inner = '%!PS-Adobe-3.0\r\n%%Creator: Adobe Illustrator(R) 24.0\r\n%AI12_CompressedData\r\nxyz\r\n';
  const ps = bytes(`%!PS-Adobe-3.1 EPSF-3.0\r\n%%Creator: Adobe Illustrator(R) 24.0\r\n%%BoundingBox: 0 0 100 50\r\n%%EndComments\r\nsome drawing\r\n%AI9_PrivateDataBegin\r\n${inner}%AI9_PrivateDataEnd\r\n%%EOF\r\n`);
  const nd = nativeData(ps);
  check(nd?.sure && text(nd.bytes) === inner, 'private data found between its marks');
  check(same(epsInfo(ps).box, [0, 0, 100, 50]), 'whole-number bounding box');
  const odd = nativeData(bytes('%!PS-Adobe-3.0 EPSF-3.0\n%AI9_PrivateDataBegin\n%%Creator: Adobe Illustrator\n'));
  check(text(odd.bytes).startsWith('%!PS\r\n%%Creator'), 'private data without %!PS gets it');
  check(nativeData(bytes('%!PS-Adobe-3.0 EPSF-3.0\n%%Creator: Ghostscript\n%%EndComments\n')) === null, 'no Illustrator data');
  check(findText(bytes('abcabd'), 'abd') === 3 && findText(bytes('abc'), 'abd') === -1, 'findText');
}

// Bounding box (atend), and EPSI previews.
{
  const ps = bytes('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: (atend)\n%%BeginPreview: 10 2 1 2\n% 80C0\n% 0040\n%%EndPreview\n%%EndComments\nshowpage\n%%Trailer\n%%BoundingBox: 5 5 25 15\n%%EOF\n');
  check(same(epsInfo(ps).box, [5, 5, 25, 15]), '(atend) bounding box');
  const pic = epsiPreview(ps);
  check(pic && pic.width === 10 && pic.height === 2, 'EPSI size');
  check(px(pic, 0, 0)[0] === 0 && px(pic, 1, 0)[0] === 255 && px(pic, 8, 0)[0] === 0 && px(pic, 9, 0)[0] === 0, 'EPSI 1-bit row one (1 is black)');
  check(px(pic, 0, 1)[0] === 255 && px(pic, 9, 1)[0] === 0, 'EPSI 1-bit row two');
  const grey = epsiPreview(bytes('%!PS-Adobe-3.0 EPSF-3.0\n%%BeginPreview: 2 1 8 1\n%00FF\n%%EndPreview\n'));
  check(px(grey, 0, 0)[0] === 255 && px(grey, 1, 0)[0] === 0, 'EPSI 8-bit');
  check(epsiPreview(bytes('%!PS-Adobe-3.0 EPSF-3.0\n%%EndComments\n')) === null, 'no preview');
  check(epsInfo(bytes('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 0 0\n')).box === null, 'an empty box is none');
}

if (failed) {
  console.log(`${failed} EPS check(s) failed`);
  process.exit(1);
}
console.log('EPS: all checks passed');
