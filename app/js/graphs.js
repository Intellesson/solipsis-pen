// Graphs. buildGraph() turns a table of cells into the paths and
// labels of a graph inside a box; the nine graph tools (tools/graph.js) call
// it. The table is laid out as in Illustrator's Graph Data window: each
// column is a series, named in the first row (the legend), and each row a
// category, named in the first column. A pie graph draws one pie per row; a
// scatter graph reads its columns in pairs, y then x.
// A graph is an ordinary group. Its look (groupLooks) keeps `graph`:
// { kind, data }, so the data can be opened again and the graph redrawn; the
// first member is an unpainted frame that marks where the plot area is now.

import { newPath, DEFAULT_STYLE } from './doc.js';
import { node, rectNodes } from './geometry.js';
import { typeStyle } from './type.js';

export const FRAME = 'Graph Frame';

const isNumber = (s) => s.trim() !== '' && Number.isFinite(Number(s.replace(/,/g, '.')));
const toNumber = (s) => (isNumber(s) ? Number(s.replace(/,/g, '.')) : 0);

// Text from the data window to rows of cells. Tabs, semicolons or commas
// separate the cells, so a table pasted from a spreadsheet works as it is.
export function parseCells(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '');
  const by = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(';')) ? ';' : ',';
  return lines.slice(0, 200).map((l) => l.split(by).slice(0, 50).map((c) => c.trim().replace(/^"(.*)"$/, '$1').slice(0, 100)));
}
export const cellsToText = (cells) => cells.map((r) => r.join('\t')).join('\n');

// The table split into names and numbers: { series, labels, values[row][series] }.
function table(cells) {
  const width = Math.max(1, ...cells.map((r) => r.length));
  const rows = cells.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
  const head = rows.length > 1 && rows[0].slice(1).every((c) => !isNumber(c)) && rows[0].some((c) => c !== '') && !isNumber(rows[0][0]);
  const body = head ? rows.slice(1) : rows;
  const side = width > 1 && body.every((r) => !isNumber(r[0]));
  const from = side ? 1 : 0;
  return {
    series: head ? rows[0].slice(from) : Array.from({ length: width - from }, () => ''),
    labels: body.map((r) => (side ? r[0] : '')),
    values: body.map((r) => r.slice(from).map(toNumber)),
  };
}

// A round step for an axis from lo to hi with about five divisions.
function axis(lo, hi) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / 5, power = 10 ** Math.floor(Math.log10(raw)), f = raw / power;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
  const from = Math.floor(lo / step) * step, to = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = from; v <= to + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return { from, to, ticks, text: (v) => String(Math.round(v * 1e6) / 1e6) };
}

// Greys from black to light, one per series, as Illustrator starts a graph.
const grey = (i, n) => {
  const v = Math.round((n > 1 ? i / (n - 1) : 0) * 0.82 * 255).toString(16).padStart(2, '0');
  return `#${v}${v}${v}`;
};

// A circular arc from angle a0 to a1 (clockwise on screen) as path nodes.
function arcNodes(cx, cy, r, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2))), step = (a1 - a0) / n;
  const k = (4 / 3) * Math.tan(step / 4) * r;
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + step * i, x = cx + r * Math.cos(a), y = cy + r * Math.sin(a), tx = -Math.sin(a) * k, ty = Math.cos(a) * k;
    return { x, y, ix: i ? x - tx : x, iy: i ? y - ty : y, ox: i < n ? x + tx : x, oy: i < n ? y + ty : y };
  });
}

// The objects of a graph, back to front. Labels are live type whose outlines
// still have to be made (type.js relayout).
export function buildGraph(kind, box, cells) {
  const { series, labels, values } = table(cells);
  const rows = values.length, count = series.length;
  const { x, y, w, h } = box, right = x + w, bottom = y + h;
  const size = Math.max(6, Math.min(12, Math.min(w, h) / 18));
  const line = { ...DEFAULT_STYLE, fill: 'none', stroke: '#000000', strokeWidth: 1 };
  const out = [];
  const path = (name, nodes, closed, style) => { const o = newPath(nodes, closed, style, name); out.push(o); return o; };
  const fillOf = (i, n = count) => ({ ...DEFAULT_STYLE, fill: grey(i, n), stroke: '#000000', strokeWidth: 1 });
  const stroke = (name, a, b) => path(name, [node(a[0], a[1]), node(b[0], b[1])], false, line);
  const label = (content, tx, ty, align) => {
    if (content === '') return;
    const o = newPath([], true, { ...DEFAULT_STYLE, fill: '#000000', stroke: 'none' }, content.slice(0, 40));
    o.text = { content, family: typeStyle.family, style: typeStyle.style, size, leading: 0, tracking: 0, align, w: 0, m: [1, 0, 0, 1, tx, ty], glyphs: [] };
    out.push(o);
  };
  const legend = (names, n = names.length) => {
    names.forEach((name, i) => {
      if (name === '') return;
      const ly = y + i * size * 1.8;
      path('Legend', rectNodes(right + size * 1.5, ly, size * 1.6, size), true, fillOf(i, n));
      label(name, right + size * 3.6, ly + size * 0.85, 'left');
    });
  };
  path(FRAME, rectNodes(x, y, w, h), true, { ...DEFAULT_STYLE, fill: 'none', stroke: 'none' });
  if (!rows || !count) return out;

  const sums = values.map((r) => r.reduce((s, v) => s + Math.max(0, v), 0));
  const all = values.flat();

  if (kind === 'pie') {
    // One pie per row, side by side; each pie's wedges are its row's cells.
    const r = Math.min(w / rows, h) / 2 * 0.92;
    values.forEach((row, k) => {
      const cx = x + (w / rows) * (k + 0.5), cy = y + h / 2, total = sums[k] || 1;
      let a = -Math.PI / 2;
      row.forEach((v, i) => {
        if (v <= 0) return;
        const to = a + (v / total) * Math.PI * 2;
        if (v >= total) path('Wedge', arcNodes(cx, cy, r, a, to).slice(0, -1), true, fillOf(i));
        else path('Wedge', [node(cx, cy), ...arcNodes(cx, cy, r, a, to)], true, fillOf(i));
        a = to;
      });
      label(labels[k], cx, cy + r + size * 1.5, 'center');
    });
    legend(series);
    return out;
  }

  if (kind === 'radar') {
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2;
    const ax = axis(Math.min(0, ...all), Math.max(...all));
    const at = (k, v) => {
      const a = -Math.PI / 2 + (k / rows) * Math.PI * 2, d = ((v - ax.from) / (ax.to - ax.from)) * r;
      return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
    };
    for (let k = 0; k < rows; k++) {
      stroke('Axis', [cx, cy], at(k, ax.to));
      const [lx, ly] = at(k, ax.to + (ax.to - ax.from) * 0.1);
      label(labels[k], lx, ly + size * 0.35, Math.abs(lx - cx) < 1 ? 'center' : lx > cx ? 'left' : 'right');
      for (const v of ax.ticks.slice(1)) {
        const [tx, ty] = at(k, v), a = -Math.PI / 2 + (k / rows) * Math.PI * 2;
        stroke('Tick', [tx - Math.sin(a) * 3, ty + Math.cos(a) * 3], [tx + Math.sin(a) * 3, ty - Math.cos(a) * 3]);
      }
    }
    for (const v of ax.ticks) label(ax.text(v), cx - size * 0.6, at(0, v)[1] + size * 0.35, 'right');
    for (let i = 0; i < count; i++) {
      path('Series', values.map((row, k) => node(...at(k, row[i]))), true, { ...line, stroke: grey(i, count), strokeWidth: 1.5 });
      values.forEach((row, k) => { const [px, py] = at(k, row[i]); path('Marker', rectNodes(px - 2.5, py - 2.5, 5, 5), true, { ...DEFAULT_STYLE, fill: grey(i, count), stroke: 'none' }); });
    }
    legend(series);
    return out;
  }

  if (kind === 'scatter') {
    // Columns in pairs: y, then x.
    const pairs = [];
    for (let i = 0; i + 1 < count; i += 2) pairs.push({ name: series[i], pts: values.map((r) => [r[i + 1], r[i]]) });
    if (!pairs.length) pairs.push({ name: series[0], pts: values.map((r, k) => [k + 1, r[0]]) });
    const xs = pairs.flatMap((p) => p.pts.map((q) => q[0])), ys = pairs.flatMap((p) => p.pts.map((q) => q[1]));
    const ax = axis(Math.min(0, ...xs), Math.max(...xs)), ay = axis(Math.min(0, ...ys), Math.max(...ys));
    const px = (v) => x + ((v - ax.from) / (ax.to - ax.from)) * w, py = (v) => bottom - ((v - ay.from) / (ay.to - ay.from)) * h;
    stroke('Axis', [x, y], [x, bottom]);
    stroke('Axis', [x, bottom], [right, bottom]);
    for (const v of ay.ticks) { stroke('Tick', [x - 4, py(v)], [x, py(v)]); label(ay.text(v), x - 7, py(v) + size * 0.35, 'right'); }
    for (const v of ax.ticks) { stroke('Tick', [px(v), bottom], [px(v), bottom + 4]); label(ax.text(v), px(v), bottom + 6 + size, 'center'); }
    pairs.forEach((p, i) => {
      path('Series', p.pts.map(([vx, vy]) => node(px(vx), py(vy))), false, { ...line, stroke: grey(i, pairs.length) });
      for (const [vx, vy] of p.pts) path('Marker', rectNodes(px(vx) - 2.5, py(vy) - 2.5, 5, 5), true, { ...DEFAULT_STYLE, fill: grey(i, pairs.length), stroke: 'none' });
    });
    legend(pairs.map((p) => p.name));
    return out;
  }

  // The rest share a value axis and a category axis.
  const stacked = kind === 'stacked-column' || kind === 'stacked-bar' || kind === 'area';
  const across = kind === 'bar' || kind === 'stacked-bar';   // values run left to right
  const ax = axis(Math.min(0, ...all), stacked ? Math.max(...sums) : Math.max(...all));
  const share = (v) => (v - ax.from) / (ax.to - ax.from);
  const vy = (v) => bottom - share(v) * h, vx = (v) => x + share(v) * w;
  stroke('Axis', [x, y], [x, bottom]);
  stroke('Axis', [x, bottom], [right, bottom]);
  for (const v of ax.ticks) {
    if (across) { stroke('Tick', [vx(v), bottom], [vx(v), bottom + 4]); label(ax.text(v), vx(v), bottom + 6 + size, 'center'); }
    else { stroke('Tick', [x - 4, vy(v)], [x, vy(v)]); label(ax.text(v), x - 7, vy(v) + size * 0.35, 'right'); }
  }
  const slot = (across ? h : w) / rows;
  // Where category k sits along its axis: the middle of its slot, or for an
  // area graph evenly from edge to edge.
  const middle = (k) => (kind === 'area' ? (rows > 1 ? (k / (rows - 1)) * w : w / 2) : slot * (k + 0.5));
  labels.forEach((name, k) => {
    if (across) label(name, x - 7, y + middle(k) + size * 0.35, 'right');
    else label(name, x + middle(k), bottom + 6 + size, 'center');
  });

  if (kind === 'line') {
    for (let i = 0; i < count; i++) {
      path('Series', values.map((row, k) => node(x + middle(k), vy(row[i]))), false, { ...line, stroke: grey(i, count), strokeWidth: 1.5 });
      values.forEach((row, k) => path('Marker', rectNodes(x + middle(k) - 2.5, vy(row[i]) - 2.5, 5, 5), true, { ...DEFAULT_STYLE, fill: grey(i, count), stroke: 'none' }));
    }
  } else if (kind === 'area') {
    const base = values.map(() => 0);
    for (let i = 0; i < count; i++) {
      const top = values.map((row, k) => base[k] + Math.max(0, row[i]));
      const nodes = [...top.map((v, k) => node(x + middle(k), vy(v))), ...base.map((v, k) => node(x + middle(k), vy(v))).reverse()];
      path('Series', nodes, true, fillOf(i));
      top.forEach((v, k) => { base[k] = v; });
    }
  } else {
    // Columns and bars: a cluster per category, 90% of its slot wide.
    const cluster = slot * 0.9, each = stacked ? cluster : cluster / count;
    values.forEach((row, k) => {
      let base = 0;
      row.forEach((v, i) => {
        const from = stacked ? base : 0, to = stacked ? base + Math.max(0, v) : v;
        if (stacked) base = to;
        const at = slot * k + (slot - cluster) / 2 + (stacked ? 0 : each * i);
        if (to === from) return;
        if (across) path('Bar', rectNodes(Math.min(vx(from), vx(to)), y + at, Math.abs(vx(to) - vx(from)), each), true, fillOf(i));
        else path('Column', rectNodes(x + at, Math.min(vy(from), vy(to)), each, Math.abs(vy(to) - vy(from))), true, fillOf(i));
      });
    });
  }
  legend(series);
  return out;
}

export const SAMPLE = [['', 'This year', 'Last year'], ['Spring', '12', '9'], ['Summer', '18', '14'], ['Autumn', '15', '16'], ['Winter', '7', '10']];
