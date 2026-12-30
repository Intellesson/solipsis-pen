// How large the canvas is. No DOM (test/canvas-edges.mjs).
//
// doc.ext['canvas-edges'] = { size }: the canvas's side in points, BASE unless
// it was expanded. More of it lies right of and below the first artboard, where
// new ones go. Artboards a document mode puts in place (pages) have an even
// space round them instead, since their run is as long as the book.

export const BASE = 16384, MOST = BASE * 8;
const ROOM = 2000;

export const cleanSize = (v) => {
  const size = [2, 4, 8].map((n) => BASE * n).find((n) => n === v?.size);
  return size ? { size } : undefined;
};
export const next = (size) => (size < MOST ? size * 2 : null);

export const around = (list) => {
  const l = list.filter((b) => b && [b.x, b.y, b.width, b.height].every(Number.isFinite));
  if (!l.length) return null;
  const x = Math.min(...l.map((b) => b.x)), y = Math.min(...l.map((b) => b.y));
  return { x, y, width: Math.max(...l.map((b) => b.x + b.width)) - x, height: Math.max(...l.map((b) => b.y + b.height)) - y };
};

export function canvasBox(size, boards, laidOut) {
  const has = around(boards);
  if (laidOut && has) {
    const m = (ROOM * size) / BASE;
    return { x: has.x - m, y: has.y - m, width: has.width + m * 2, height: has.height + m * 2 };
  }
  return around([{ x: -size / 4, y: -size / 4, width: size, height: size }, has]);
}
