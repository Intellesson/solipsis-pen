// The mini map's sums: what it shows, how large it is and where things fall on
// it. No DOM (test/mini-map.mjs).

const WIDE = 200, TALL = 340, LEAST = 64, PAD = 5;

// The artboards' box with a little round it.
export function worldOf(boards) {
  if (!boards.length) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...boards.map((b) => b.x)), y = Math.min(...boards.map((b) => b.y));
  const w = Math.max(1, Math.max(...boards.map((b) => b.x + b.width)) - x), h = Math.max(1, Math.max(...boards.map((b) => b.y + b.height)) - y);
  const m = Math.max(w, h) * 0.04;
  return { x: x - m, y: y - m, width: w + m * 2, height: h + m * 2 };
}

// The map's size in px: the artboards' shape, so a long book gets a tall one, within
// a fifth of the canvas's width and under half its height.
export function sizeOf(world, canvas) {
  const w = Math.min(WIDE, canvas.w * 0.2), h = Math.min(world.height > world.width * 1.5 ? TALL : 160, canvas.h * 0.45);
  const s = Math.min(w / world.width, h / world.height);
  return { w: Math.round(Math.max(LEAST, world.width * s)), h: Math.round(Math.max(LEAST, world.height * s)) };
}

// Document to map and back. It takes in the view's corners as well, so where you
// are is always on it.
export function frameOf(world, view, size) {
  const xs = view.map((p) => p.x), ys = view.map((p) => p.y);
  const x0 = Math.min(world.x, ...xs), y0 = Math.min(world.y, ...ys), x1 = Math.max(world.x + world.width, ...xs), y1 = Math.max(world.y + world.height, ...ys);
  const s = Math.min((size.w - PAD * 2) / (x1 - x0), (size.h - PAD * 2) / (y1 - y0));
  const ox = (size.w - (x1 - x0) * s) / 2, oy = (size.h - (y1 - y0) * s) / 2;
  return { ...size, s, to: (x, y) => ({ x: ox + (x - x0) * s, y: oy + (y - y0) * s }), from: (x, y) => ({ x: x0 + (x - ox) / s, y: y0 + (y - oy) / s }) };
}

// Where a ring goes instead of the box, when the box would be too small to see.
export function marker(pts) {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
  return r - l < 7 && b - t < 7 ? { x: (l + r) / 2, y: (t + b) / 2 } : null;
}

// Box b cut down to each of the boxes round it (null ones don't count), or null
// when nothing of it is left.
export function within(b, boxes) {
  for (const k of boxes) {
    if (!b) return null;
    if (!k) continue;
    const x = Math.max(b.x, k.x), y = Math.max(b.y, k.y), w = Math.min(b.x + b.w, k.x + k.w) - x, h = Math.min(b.y + b.h, k.y + k.h) - y;
    b = w > 0 && h > 0 ? { x, y, w, h } : null;
  }
  return b;
}
