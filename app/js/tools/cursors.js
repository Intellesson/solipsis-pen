// The pointer's shapes, one for each tool that has its own in Illustrator:
// the pens, type, eyedropper, knife, scissors, brushes and so on. The tools
// that draw shapes keep the crosshair. All are drawn here on a 24 x 24 grid,
// black with a white edge so they show on any colour. No DOM.

const url = (inner, hx, hy, fallback) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">${inner}</svg>`)}") ${hx} ${hy}, ${fallback}`;

// Markup drawn twice: a wide white line under a thin black one.
function svgCursor(markup, hx, hy, fallback = 'crosshair') {
  const layer = (stroke, w) => `<g fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round">${markup}</g>`;
  return url(layer('#fff', 3) + layer('#000', 1.2), hx, hy, fallback);
}

// ---------- pens ----------

// The nib (tip at the hotspot) plus a mark for what a click will do: '*' start
// a path, '+' add anchor, '-' delete anchor, 'o' close the path, '/' continue
// the path, 'move' (a hollow square) drag the anchor under it, '~' the
// Curvature tool's own.
const PEN_MARKS = {
  '': '',
  '*': '<path d="M19 2.2v5.6M16.6 3.6l4.8 2.8M21.4 3.6l-4.8 2.8"/>',
  move: '<rect x="16" y="2.5" width="5" height="5"/>',
  '~': '<path d="M15 7.5c1.5-5 4.5 1 7-4"/>',
  '+': '<path d="M16 5h6M19 2v6"/>',
  '-': '<path d="M16 5h6"/>',
  'o': '<circle cx="19" cy="5" r="2.5"/>',
  '/': '<path d="M16.5 7.5l5-5"/>',
};
export const penCursor = (mark = '') => svgCursor(
  `<path d="M12 3l5.5 9.5L14.5 19h-5l-3-6.5zM12 3v8.5" transform="rotate(-45 12 12)"/>${PEN_MARKS[mark]}`, 6, 6,
);
export const ANCHOR_CURSOR = svgCursor('<path d="M4 16L10 4l6 12"/>', 10, 4);

// ---------- arrows ----------

// White (Direct Selection and its kin) or black (Selection), with a mark at the
// lower right: 'hollow' over an anchor or a selected path, which a drag moves;
// 'solid' over an unselected one; the others say which tool it is.
const ARROW_MARKS = {
  '': '',
  hollow: '<rect x="14.5" y="15.5" width="5" height="5" fill="#fff"/>',
  solid: '<rect x="14.5" y="15.5" width="5" height="5" fill="#000"/>',
  '+': '<path d="M18 14.5v7M14.5 18h7"/>',
  '-': '<path d="M14.5 18h7"/>',
  T: '<path d="M14.5 16.5V15h7v1.5M18 15v6.5M16.7 21.5h2.6"/>',
  '~': '<path d="M14 19c1.5-3.5 3-3.5 4 0s2.5 3.5 4 0"/>',
  curve: '<path d="M14.5 21.5c.5-6.5 6.5-6.5 7-1.5"/>',
  mesh: '<rect x="14.5" y="14.5" width="7" height="7" fill="#fff"/><path d="M14.5 18h7M18 14.5v7"/>',
  plane: '<path d="M14.5 15.5l7-2v9l-7-2zM14.5 18h7" fill="#fff"/>',
  paint: '<path d="M18 14l4 4-4 4-4-4z" fill="#fff"/><path d="M14 18h8l-4 4z" fill="#000"/>',
  blade: '<path d="M14 22l6-8.5 2 2c-2 3-5 5.5-8 6.5z" fill="#fff"/>',
};
const arrow = (fill, edge, mark) => {
  const m = ARROW_MARKS[mark], halo = m ? `<g fill="none" stroke-linejoin="round" stroke-linecap="round"><g stroke="#fff" stroke-width="3">${m}</g><g stroke="#000" stroke-width="1.2">${m}</g></g>` : '';
  return url(`<path d="M3.5 2.5v14.5l3.6-3.4 2.6 6 2.4-1-2.6-5.9h5z" fill="${fill}" stroke="${edge}" stroke-linejoin="round"/>${halo}`, 3, 2, 'default');
};
export const directCursor = (mark = '') => arrow('#fff', '#000', mark);
export const selectCursor = (mark = '') => arrow('#000', '#fff', mark);

// The arrowhead of something being moved, turned or scaled, and the pair of
// them (black over white) for a drag that will copy.
const HEAD = 'M3 3l13.5 6-5.8 1.7L9 16.5z';
export const MOVE_CURSOR = url(`<path d="${HEAD}" fill="#000" stroke="#fff" stroke-linejoin="round"/>`, 3, 3, 'default');
export const COPY_CURSOR = url(`<path d="${HEAD}" transform="translate(5.5 5.5)" fill="#fff" stroke="#000" stroke-linejoin="round"/><path d="${HEAD}" fill="#000" stroke="#fff" stroke-linejoin="round"/>`, 3, 3, 'copy');

// ---------- things held by their tip ----------

// The Eyedropper; the bulb is filled, as on its button.
export const DROPPER_CURSOR = svgCursor(
  '<path d="M3 21l1-4 8.5-8.5 3 3L7 20z" fill="#fff"/><path d="M11 6.5l6.5 6.5 1.2-1.2-1.6-1.6 3.1-3.1a2.3 2.3 0 0 0-3.3-3.3l-3.1 3.1-1.6-1.6z" fill="#000"/>', 3, 21,
);

// The Pencil, and with a mark the tools that go along a line like it.
const PENCIL_MARKS = {
  '': '',
  smooth: '<path d="M13.5 20.5c1.2-3.5 3-3.5 4 0s2.8 3.5 4 0"/>',
  erase: '<path d="M14.5 20h7"/>',
  shape: '<circle cx="18" cy="18.5" r="3.3"/>',
  join: '<path d="M13.5 21.5c3 0 4-1 4.5-3s1.5-3 4-3"/><circle cx="18" cy="18.5" r="1" fill="#000"/>',
};
export const pencilCursor = (mark = '') => svgCursor(
  `<path d="M3 21l1.2-4.8L15.2 5.2l3.6 3.6L7.8 19.8z" fill="#fff"/><path d="M13 7.4l3.6 3.6"/><path d="M3 21l.8-3 2.2 2.2z" fill="#000"/>${PENCIL_MARKS[mark]}`, 3, 21,
);
export const BRUSH_CURSOR = svgCursor(
  '<path d="M20.5 2.5L10.2 11.5l2.3 2.3L21.5 3.5z" fill="#fff"/><path d="M3 21c1.5-1 1.4-2.5 1.8-4 .7-2.7 3.7-3.6 5.5-1.8s1 4.7-1.6 5.5C6.8 21.3 5 21.3 3 21z" fill="#000"/>', 3, 21,
);
const BLADE = '<path d="M3 21L14 8.5l3 3C13 16.5 8.5 19.5 3 21z" fill="#fff"/><path d="M14 8.5l5-5.5 2.8 2.8L17 11.5z" fill="#000"/>';
export const KNIFE_CURSOR = svgCursor(BLADE, 3, 21);
export const SLICE_CURSOR = svgCursor(`${BLADE}<rect x="15" y="15.5" width="7" height="6" stroke-dasharray="2 2"/>`, 3, 21);
export const SCISSORS_CURSOR = svgCursor(
  '<path d="M3 5.5L17 14M5.5 3L14 17"/><circle cx="19" cy="15" r="2.5"/><circle cx="15" cy="19" r="2.5"/>', 4, 4,
);
export const WAND_CURSOR = svgCursor(
  '<path d="M6 1.5v2.3M1.5 6h2.3M9.2 2.8L7.8 4.2M2.8 9.2l1.4-1.4"/><path d="M6.5 8L8 6.5 21.5 20 20 21.5z" fill="#000"/>', 6, 6,
);
export const LASSO_CURSOR = svgCursor(
  '<ellipse cx="13" cy="8" rx="8" ry="5"/><path d="M7.5 11.8c-2.5.8-2.8 3.2-.7 3.7s1.7 3-2.8 5.5"/>', 4, 21,
);
export const BUCKET_CURSOR = svgCursor(
  '<path d="M12.5 4l8 8-7.5 7.5-8-8z" fill="#fff"/><path d="M5 11.5l15.5.500-7.5 7.5z" fill="#000"/><path d="M9.5 7V4a2 2 0 0 1 4 0"/><path d="M3.5 14.5c1.4 2 2 3.2 2 4.3a2 2 0 0 1-4 0c0-1.1.6-2.3 2-4.3z" fill="#000"/>', 3, 21,
);
export const PIN_CURSOR = svgCursor(
  '<path d="M9 10v10.5"/><circle cx="9" cy="6.5" r="4" fill="#000"/><path d="M18 13v7M14.5 16.5h7"/>', 9, 20,
);

// ---------- type ----------

// The I-beam: alone over type, in a dotted box where a click starts new type,
// in a circle where it fills a shape, on a wave where it runs along a path.
const BEAM = '<path d="M9 4.5c1.6 0 2.6.5 3 1.5.4-1 1.4-1.5 3-1.5M9 19.5c1.6 0 2.6-.5 3-1.5.4 1 1.4 1.5 3 1.5M12 6v12M10 14.5h4"/>';
const TYPE_ROUND = {
  '': '',
  new: '<path d="M4 2h16v20H4z" stroke-dasharray="1.5 3"/>',
  area: '<path d="M6 3.5C2.5 8 2.5 16 6 20.5M18 3.5c3.5 4.5 3.5 12.5 0 17" stroke-dasharray="1.5 3"/>',
  path: '<path d="M2 17c3-4 6.5-4 10 0s7 4 10 0"/>',
};
export const typeCursor = (kind = '', vertical = false) => svgCursor(
  `${TYPE_ROUND[kind]}${vertical ? `<g transform="rotate(90 12 12)">${BEAM}</g>` : BEAM}`, 12, 12, vertical ? 'vertical-text' : 'text',
);

// ---------- crosshairs with a mark ----------

const CROSS = '<path d="M8 1.5v4.5M8 10v4.5M1.5 8H6M10 8h4.5M8 8h.01"/>';
const CROSS_MARKS = {
  gradient: '<rect x="13" y="15.5" width="9" height="6" fill="#fff"/><path d="M13 15.5h4.5v6H13z" fill="#000"/>',
  measure: '<rect x="12.5" y="16" width="9.5" height="5" fill="#fff"/><path d="M15 16v2M17.3 16v2.5M19.6 16v2"/>',
  dimension: '<path d="M13 15.5v6M22 15.5v6M13 18.5h9"/>',
  blend: '<rect x="12.5" y="13.5" width="5" height="5" fill="#000"/><circle cx="19" cy="19" r="2.8" fill="#fff"/>',
  spray: '<rect x="14" y="16" width="6.5" height="6.5" rx="1" fill="#fff"/><path d="M15.5 16v-2.2h3.5V16M12.5 13h.01M11.5 15.5h.01"/>',
  flare: '<path d="M18 14v8M14 18h8M15.2 15.2l5.6 5.6M20.8 15.2l-5.6 5.6"/>',
  graph: '<path d="M14 22v-4M17.5 22v-7.5M21 22v-5.5"/>',
  board: '<rect x="14" y="14" width="7" height="8" fill="#fff"/>',
};
export const crossCursor = (mark) => svgCursor(`${CROSS}${CROSS_MARKS[mark]}`, 8, 8);

// ---------- a brush as large as it paints ----------

// A circle d pixels across round a small cross. A cursor may be at most 128
// pixels a side; past that it is the cross alone, and the tool shows its size
// on the canvas (ed.ui.ring). Returns { cursor, whole }.
export const LARGEST = 120;
export function circleCursor(d) {
  const r = Math.max(1.5, Math.round(d) / 2), whole = r * 2 <= LARGEST, s = whole ? Math.max(12, Math.ceil(r * 2 + 4)) : 12, c = s / 2;
  const layer = (stroke, w) => `<g fill="none" stroke="${stroke}" stroke-width="${w}">${whole ? `<circle cx="${c}" cy="${c}" r="${r}"/>` : ''}${r > 5 || !whole ? `<path d="M${c - 3} ${c}h6M${c} ${c - 3}v6"/>` : ''}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}">${layer('#fff', 2.6)}${layer('#000', 1)}</svg>`;
  return { cursor: `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.floor(c)} ${Math.floor(c)}, crosshair`, whole };
}
