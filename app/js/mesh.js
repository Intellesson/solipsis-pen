// Gradient meshes. obj.mesh is a grid of coloured points laid over a
// path: { cols, rows, pts } with (cols + 1) * (rows + 1) points { x, y, c },
// row by row, in document coordinates. Colour runs smoothly from point to
// point and the path cuts the result to shape. SVG has no mesh gradient, so
// meshMarkup() paints the mesh as a small picture. The lines between mesh
// points are straight (Illustrator's can be curved).

const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const hex = (v) => `#${v.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`;
const mixColour = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
const between = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, c: mixColour(a.c, b.c, t) });

export const isColour = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
export const pointAt = (m, i, j) => m.pts[j * (m.cols + 1) + i];

// A mesh of one cell over box b, all in one colour.
export function newMesh(b, c) {
  const at = (x, y) => ({ x, y, c });
  return { cols: 1, rows: 1, pts: [at(b.x, b.y), at(b.x + b.w, b.y), at(b.x, b.y + b.h), at(b.x + b.w, b.y + b.h)] };
}

// The cell that (x, y) is in and where in it: { i, j, s, t }, or null.
export function locate(m, x, y) {
  for (let j = 0; j < m.rows; j++) {
    for (let i = 0; i < m.cols; i++) {
      const A = pointAt(m, i, j), B = pointAt(m, i + 1, j), C = pointAt(m, i + 1, j + 1), D = pointAt(m, i, j + 1);
      let s = 0.5, t = 0.5;
      for (let k = 0; k < 12; k++) {
        const px = (1 - s) * (1 - t) * A.x + s * (1 - t) * B.x + s * t * C.x + (1 - s) * t * D.x - x;
        const py = (1 - s) * (1 - t) * A.y + s * (1 - t) * B.y + s * t * C.y + (1 - s) * t * D.y - y;
        const sx = (1 - t) * (B.x - A.x) + t * (C.x - D.x), sy = (1 - t) * (B.y - A.y) + t * (C.y - D.y);
        const tx = (1 - s) * (D.x - A.x) + s * (C.x - B.x), ty = (1 - s) * (D.y - A.y) + s * (C.y - B.y);
        const det = sx * ty - sy * tx;
        if (Math.abs(det) < 1e-12) break;
        s -= (px * ty - py * tx) / det;
        t -= (sx * py - sy * px) / det;
      }
      if (s >= -1e-6 && s <= 1 + 1e-6 && t >= -1e-6 && t <= 1 + 1e-6) return { i, j, s: Math.min(1, Math.max(0, s)), t: Math.min(1, Math.max(0, t)) };
    }
  }
  return null;
}

// A new mesh with a line of points added s of the way across column i.
export function addColumn(m, i, s) {
  const pts = [];
  for (let j = 0; j <= m.rows; j++) {
    const row = Array.from({ length: m.cols + 1 }, (_, k) => pointAt(m, k, j));
    row.splice(i + 1, 0, between(row[i], row[i + 1], s));
    pts.push(...row);
  }
  return { cols: m.cols + 1, rows: m.rows, pts };
}

// ...and t of the way down row j.
export function addRow(m, j, t) {
  const w = m.cols + 1, pts = m.pts.slice(0, (j + 1) * w);
  for (let i = 0; i <= m.cols; i++) pts.push(between(pointAt(m, i, j), pointAt(m, i, j + 1), t));
  pts.push(...m.pts.slice((j + 1) * w));
  return { cols: m.cols, rows: m.rows + 1, pts };
}

// A new mesh without column i or row j of points (neither may be an edge).
export function removeLines(m, i, j) {
  let { cols, rows } = m, pts = m.pts.map((p) => ({ ...p }));
  if (i > 0 && i < cols) { pts = pts.filter((_, k) => k % (cols + 1) !== i); cols--; }
  if (j > 0 && j < rows) { pts = pts.filter((_, k) => Math.floor(k / (cols + 1)) !== j); rows--; }
  return { cols, rows, pts };
}

// The mesh lines as path data, for the overlay.
export function meshLines(m) {
  let d = '';
  for (let j = 0; j <= m.rows; j++) d += `M${Array.from({ length: m.cols + 1 }, (_, i) => { const p = pointAt(m, i, j); return `${p.x} ${p.y}`; }).join('L')}`;
  for (let i = 0; i <= m.cols; i++) d += `M${Array.from({ length: m.rows + 1 }, (_, j) => { const p = pointAt(m, i, j); return `${p.x} ${p.y}`; }).join('L')}`;
  return d;
}

const n3 = (v) => String(Math.round(v * 100) / 100);

// A mesh painted as a small picture: { url, x, y, w, h }. Meshes are replaced
// rather than changed, so one picture per mesh object is enough.
const pictures = new WeakMap();
const SIZE = 256;   // pixels along the longer side; the colours are smooth, so it scales up well

function picture(m) {
  if (pictures.has(m)) return pictures.get(m);
  const xs = m.pts.map((p) => p.x), ys = m.pts.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x || 1, h = Math.max(...ys) - y || 1;
  const W = Math.max(2, Math.round((SIZE * w) / Math.max(w, h))), H = Math.max(2, Math.round((SIZE * h) / Math.max(w, h)));
  const data = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < m.rows; j++) {
    for (let i = 0; i < m.cols; i++) {
      const A = pointAt(m, i, j), B = pointAt(m, i + 1, j), C = pointAt(m, i + 1, j + 1), D = pointAt(m, i, j + 1);
      const cA = rgb(A.c), cB = rgb(B.c), cC = rgb(C.c), cD = rgb(D.c);
      // Enough steps each way that no pixel inside the cell is missed.
      const far = (p, q) => Math.max(Math.abs(p.x - q.x) * (W / w), Math.abs(p.y - q.y) * (H / h));
      const nu = Math.ceil(Math.max(far(A, B), far(D, C)) * 2) + 1, nv = Math.ceil(Math.max(far(A, D), far(B, C)) * 2) + 1;
      for (let v = 0; v <= nv; v++) {
        const t = v / nv;
        for (let u = 0; u <= nu; u++) {
          const s2 = u / nu, a = (1 - s2) * (1 - t), b = s2 * (1 - t), c = s2 * t, d = (1 - s2) * t;
          const px = Math.min(W - 1, Math.max(0, Math.floor(((a * A.x + b * B.x + c * C.x + d * D.x - x) / w) * W)));
          const py = Math.min(H - 1, Math.max(0, Math.floor(((a * A.y + b * B.y + c * C.y + d * D.y - y) / h) * H)));
          const k = (py * W + px) * 4;
          data[k] = a * cA[0] + b * cB[0] + c * cC[0] + d * cD[0];
          data[k + 1] = a * cA[1] + b * cB[1] + c * cC[1] + d * cD[1];
          data[k + 2] = a * cA[2] + b * cB[2] + c * cC[2] + d * cD[2];
          data[k + 3] = 255;
        }
      }
    }
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  canvas.getContext('2d').putImageData(new ImageData(data, W, H), 0, 0);
  const made = { url: canvas.toDataURL('image/png'), x, y, w, h };
  pictures.set(m, made);
  return made;
}

// The mesh as SVG: its picture, stretched over the mesh and cut to the path
// d, on top of the path in its plain fill colour (for wherever the mesh
// doesn't reach). Like Illustrator's, a mesh leaves an SVG or PDF as a picture.
export function meshMarkup(obj, d) {
  const id = `mesh-${obj.id}`, rule = obj.rule ? ` fill-rule="${obj.rule}"` : '';
  const base = isColour(obj.fill) ? `<path d="${d}" fill="${obj.fill}"${rule}/>` : '';
  const p = picture(obj.mesh);
  return `<defs><clipPath id="${id}"><path d="${d}"${obj.rule ? ` clip-rule="${obj.rule}"` : ''}/></clipPath></defs>${base}<g clip-path="url(#${id})"><image href="${p.url}" x="${n3(p.x)}" y="${n3(p.y)}" width="${n3(p.w)}" height="${n3(p.h)}" preserveAspectRatio="none"/></g>`;
}
