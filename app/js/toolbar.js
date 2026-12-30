// The Tools panel, laid out as Illustrator's Advanced toolbar: two
// columns of slots, each showing one tool of its group. Press and hold a slot,
// or right-click it, for the rest of the group; Alt-click steps through it.
// Tools not built yet keep their places, dimmed.
//
// The built-in tools go in the tools registry from here, with their names,
// shortcuts and icons; an extension's tools join a group (`slot`) or get a
// slot of their own at the end, and the toolbar is redrawn when they come or go.

import { ed, flash, onChange, canUndo, canRedo } from './editor.js';
import { tools, builtinTools, setTool } from './tools/index.js';
import { tools as toolRegistry } from './registry.js';
import { NAME, ID } from './brand.js';
import { mark, pendingOf, onReview } from './review.js';
import { toolOff, onOff, agentOff } from './library-state.js';

// name, shortcut, icon (inner SVG on a 24 x 24 grid; class "solid" fills).
const ARROW = 'M6 3l12 10-5.5.7 3.3 6.4-2.5 1.2-3.3-6.6L6 18.5z';
const T = 'M5.5 8V4.5h13V8M12 4.5v15M9 19.5h6';
const PEN = 'M12 3l5.5 9.5L14.5 19h-5l-3-6.5zM12 3v8.5';
const PENCIL = 'M4 20l1-4.5L16 4.5 19.5 8 8.5 19zM14 6.5l3.5 3.5';
const BARS = 'M4 4v16h16M7 17V11M10.5 17V7M14 17v-4M17.5 17V9';
const SPRAY = '<rect x="9" y="9" width="8" height="11" rx="1"/><path d="M11 9V7h4v2M15 5.5h2"/><circle cx="13" cy="14.5" r="2"/><path d="M4 6h.1M6 4h.1M6 8h.1M4 10h.1"/>';
const small = (s) => `<g transform="translate(9 9) scale(.55)">${s}</g>`;
const withArrow = (s) => `${s}<path class="solid" d="M3 3l7 5.5-3 .5 1.8 3.7-1.5.7L5.5 9.7 3 12z"/>`;

const CORE = {
  select: ['Selection Tool', 'V', `<path d="${ARROW}"/>`],
  direct: ['Direct Selection Tool', 'A', `<path class="solid" d="${ARROW}"/>`],
  'group-select': ['Group Selection Tool', '', `<path class="solid" d="${ARROW}"/><path d="M17 3v6M14 6h6"/>`],
  wand: ['Magic Wand Tool', 'Y', '<path d="M4 20L14.5 9.5"/><path d="M14 3v3M12.5 4.5h3M19.5 8v3M18 9.5h3M18.5 2.5v2M17.5 3.5h2M9 6v2M8 7h2"/>'],
  lasso: ['Lasso Tool', 'Q', '<path d="M9 14c-4-.5-6-3-4.5-5.5S11 4 15 5.5s3 5-1 6.5-6 .5-5 2.5 1.5 4 4 5"/><path class="solid" d="M13 11l7 5.5-3 .5 1.8 3.7-1.5.7-1.8-3.7L13 20z"/>'],
  pen: ['Pen Tool', 'P', '<path class="solid" d="M12 2.5l6 10-3.5 6.5h-5L6 12.5z"/><circle cx="12" cy="12.5" r="1.5" class="cut"/><path d="M12 3v8M9.5 21.5h5" class="cut"/>'],
  add: ['Add Anchor Point Tool', '+', '<path d="M10 3l5.5 9.5L12.5 19h-5l-3-6.5zM10 3v8.5"/><path d="M17 5h6M20 2v6"/>'],
  delete: ['Delete Anchor Point Tool', '-', '<path d="M10 3l5.5 9.5L12.5 19h-5l-3-6.5zM10 3v8.5"/><path d="M17 5h6"/>'],
  anchor: ['Anchor Point Tool', 'Shift+C', '<path d="M4 20L12 6l8 14"/><rect x="10.5" y="4.5" width="3" height="3" class="solid"/>'],
  curvature: ['Curvature Tool', 'Shift+~', '<path class="solid" d="M14 2.5l5 8.5-3 5.5h-4L9 11z"/><circle cx="14" cy="10.5" r="1.2" class="cut"/><path d="M14 3v6.5" class="cut"/><path d="M2.5 21c3-1 3.5-7 7.5-6.5"/>'],
  type: ['Type Tool', 'T', `<path d="${T}" stroke-width="2.4"/>`],
  'area-type': ['Area Type Tool', '', `<rect x="3" y="3" width="18" height="18"/><path d="M8 9V7.5h8V9M12 7.5V17M10.5 17h3"/>`],
  'path-type': ['Type on a Path Tool', '', '<path d="M8 6V4.5h8V6M12 4.5V13M10.5 13h3"/><path d="M3 20c5-5 13-5 18 0"/>'],
  'vertical-type': ['Vertical Type Tool', '', '<path d="M7 6h10M12 6v13M17 3v2M7 3v2"/><path d="M15 15l-3 4-3-4"/>'],
  'vertical-area-type': ['Vertical Area Type Tool', '', '<rect x="3" y="3" width="18" height="18"/><path d="M8 8h8M12 8v9"/>'],
  'vertical-path-type': ['Vertical Type on a Path Tool', '', '<path d="M8 4h8M12 4v9"/><path d="M3 20c5-5 13-5 18 0"/>'],
  'touch-type': ['Touch Type Tool', 'Shift+T', `<path d="${T}"/><rect x="14" y="13" width="7" height="8" stroke-dasharray="2 1.5"/>`],
  line: ['Line Segment Tool', '\\', '<path d="M5 19L19 5"/>'],
  arc: ['Arc Tool', '', '<path d="M5 19C5 11 11 5 19 5"/>'],
  spiral: ['Spiral Tool', '', '<path d="M12 12.5a1.5 1.5 0 0 1 1.5-1.5 3 3 0 0 1 3 3 4.5 4.5 0 0 1-4.5 4.5A6 6 0 0 1 6 12.5 7.5 7.5 0 0 1 13.5 5"/>'],
  'rect-grid': ['Rectangular Grid Tool', '', '<rect x="4" y="4" width="16" height="16"/><path d="M4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16"/>'],
  'polar-grid': ['Polar Grid Tool', '', '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 3.5v17M3.5 12h17"/>'],
  rect: ['Rectangle Tool', 'M', '<rect x="4" y="5.5" width="16" height="13" class="grey"/>'],
  round: ['Rounded Rectangle Tool', '', '<rect x="4" y="5.5" width="16" height="13" rx="4" class="grey"/>'],
  ellipse: ['Ellipse Tool', 'L', '<ellipse cx="12" cy="12" rx="8.5" ry="6.5" class="grey"/>'],
  polygon: ['Polygon Tool', '', '<path d="M8 5h8l4 7-4 7H8l-4-7z" class="grey"/>'],
  star: ['Star Tool', '', '<path d="M12 3.5l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z" class="grey"/>'],
  flare: ['Flare Tool', '', '<circle cx="12" cy="12" r="3"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.5 5.5l2.8 2.8M15.7 15.7l2.8 2.8M5.5 18.5l2.8-2.8M15.7 8.3l2.8-2.8"/>'],
  paintbrush: ['Paintbrush Tool', 'B', '<path class="solid" d="M20.5 3L12 13l-2-2L19 2.5zM9.5 12c-3-.5-5.5 1.5-5.5 4 0 1.5-1 2.5-2 3 4.5 1.5 9.5 0 9.5-5z"/>'],
  blob: ['Blob Brush Tool', 'Shift+B', '<path d="M20 3.5L11.5 13l-1.5-1.5L18.5 3zM10 11.5c-3-.5-5 1.5-5 4 0 1.5-1 2.5-2 3 4 1.5 8.5 0 8.5-5.5z"/><path d="M14 18c2-1 5-1 6 1s-4 3-6 1z" class="solid"/>'],
  shaper: ['Shaper Tool', 'Shift+N', '<circle cx="9" cy="10" r="5.5"/><path d="M8 21l1-3.5L19.5 7 22 9.5 11.5 20z"/>'],
  pencil: ['Pencil Tool', 'N', `<path d="${PENCIL}"/>`],
  smooth: ['Smooth Tool', '', `<path d="${PENCIL}"/><path d="M14 21c1.5-2 3-2 4 0s2.5 2 4 0"/>`],
  'path-eraser': ['Path Eraser Tool', '', `<path d="${PENCIL}"/><path d="M15 21h7"/>`],
  join: ['Join Tool', '', '<path d="M4 8h7c3 0 4 2 4 5v8M20 8h-4"/>'],
  eraser: ['Eraser Tool', 'Shift+E', '<path class="solid" d="M12.5 6l7 7-4.5 4.5-7-7z"/><path d="M8 10.5l7 7-2 2H8.5l-5-4.5z"/>'],
  scissors: ['Scissors Tool', 'C', '<circle cx="7" cy="18" r="2.5"/><circle cx="17" cy="18" r="2.5"/><path d="M8.5 16L16 4M15.5 16L8 4"/>'],
  knife: ['Knife', '', '<path d="M4 20L17 5l3 2.5-11 10.5z"/>'],
  rotate: ['Rotate Tool', 'R', '<path d="M6 8a7.5 7.5 0 1 1-1.5 5M6 3.5V8h4.5"/>'],
  reflect: ['Reflect Tool', 'O', '<path d="M12 3v18M9.5 7v10H3zM14.5 7v10H21z"/>'],
  scale: ['Scale Tool', 'S', '<rect x="4" y="11" width="9" height="9"/><path d="M8 4h12v12M20 4l-7 7M15 4h5v5"/>'],
  shear: ['Shear Tool', '', '<path d="M8 6h13l-5 12H3z"/>'],
  reshape: ['Reshape Tool', '', `${withArrow('')}<path d="M8 20c3-8 9-8 13-3"/>`],
  width: ['Width Tool', 'Shift+W', '<path d="M3 18c4-9 6 1 9-6s5-4 9-8"/><circle cx="11.5" cy="13" r="1.5" class="solid"/><path d="M8.5 16l6-6"/>'],
  warp: ['Warp Tool', 'Shift+R', '<path d="M3 16c4 0 5-6 9-6s5 6 9 6"/><circle cx="12" cy="7" r="3"/>'],
  twirl: ['Twirl Tool', '', '<path d="M12 12a2 2 0 1 1 2 2 4 4 0 0 1-4-4 6 6 0 0 1 6-6"/><path d="M4 20l4-4"/>'],
  pucker: ['Pucker Tool', '', '<path d="M4 4c5 5 11 5 16 0M4 20c5-5 11-5 16 0M4 4c5 5 5 11 0 16M20 4c-5 5-5 11 0 16"/>'],
  bloat: ['Bloat Tool', '', '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/>'],
  scallop: ['Scallop Tool', '', '<path d="M4 12c2-3 2 3 4 0s2 3 4 0 2 3 4 0 2 3 4 0"/>'],
  crystallize: ['Crystallize Tool', '', '<path d="M12 3l2 6 6-2-4 5 4 5-6-2-2 6-2-6-6 2 4-5-4-5 6 2z"/>'],
  wrinkle: ['Wrinkle Tool', '', '<path d="M3 9l3-3 3 3 3-3 3 3 3-3 3 3M3 16l3-3 3 3 3-3 3 3 3-3 3 3"/>'],
  free: ['Free Transform Tool', 'E', `${withArrow('')}<path d="M8 8h12v12H8z" stroke-dasharray="2 2"/><rect x="18.5" y="18.5" width="3" height="3" class="solid"/><rect x="18.5" y="6.5" width="3" height="3" class="solid"/>`],
  puppet: ['Puppet Warp Tool', '', '<path d="M4 18c3-3 4-9 8-9s4 6 8 3"/><circle cx="8" cy="12.5" r="1.5" class="solid"/><circle cx="16" cy="11" r="1.5" class="solid"/>'],
  'shape-builder': ['Shape Builder Tool', 'Shift+M', '<circle cx="9" cy="10" r="6"/><path d="M5.5 10h.1M8 10h.1M10.5 10h.1"/><path class="solid" d="M12 12l9 4-3.5 1 2 3.5-1.5.8-2-3.5L14 20z"/>'],
  'live-paint': ['Live Paint Bucket', 'K', '<path d="M5 11l7-7 7 7-7 7z"/><path d="M19 11c1 2 2 3.5 2 5a2 2 0 0 1-4 0c0-1.5 1-3 2-5z" class="solid"/>'],
  'live-paint-select': ['Live Paint Selection Tool', 'Shift+L', withArrow('<path d="M10 14l5-5 5 5-5 5z"/>')],
  perspective: ['Perspective Grid Tool', 'Shift+P', '<path d="M4 3v18l16-5V8zM4 9l16 1.5M4 15l16-1.5M10 5v14M15 6.5v11"/>'],
  'perspective-select': ['Perspective Selection Tool', 'Shift+V', withArrow('<path d="M10 9v12l10-4V12zM15 10.5v8.5"/>')],
  mesh: ['Mesh Tool', 'U', '<rect x="4" y="4" width="16" height="16"/><path d="M4 11c5-3 11 3 16 0M11 4c-3 5 3 11 0 16M4 16c4-2 8 1 10 4"/>'],
  gradient: ['Gradient Tool', 'G', '<defs><linearGradient id="tool-ramp"><stop offset="0" stop-color="#333"/><stop offset="1" stop-color="#ddd"/></linearGradient></defs><rect x="3.5" y="5" width="17" height="14" fill="url(#tool-ramp)"/>'],
  dimension: ['Dimension Tool', '', '<path d="M5 18L18 5M3 16l4 4M16 3l4 4"/><path d="M9.5 15.5l-2-2 3-3 2 2z" class="solid"/>'],
  eyedropper: ['Eyedropper Tool', 'I', '<path d="M4 20l1-4 8-8 3 3-8 8z"/><path class="solid" d="M11.5 6.5l6 6 1-1-1.5-1.5 3-3a2.2 2.2 0 0 0-3-3l-3 3L13.5 5.5z"/>'],
  measure: ['Measure Tool', '', '<path d="M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2"/>'],
  blend: ['Blend Tool', 'W', '<rect x="3" y="4" width="8" height="8" class="solid"/><circle cx="12" cy="13" r="4" class="grey"/><circle cx="17" cy="17" r="4"/>'],
  'symbol-sprayer': ['Symbol Sprayer Tool', 'Shift+S', SPRAY],
  'symbol-shifter': ['Symbol Shifter Tool', '', `${small(SPRAY)}<path d="M3 6h7M7 3l3 3-3 3"/>`],
  'symbol-scruncher': ['Symbol Scruncher Tool', '', `${small(SPRAY)}<path d="M3 3l6 6M9 4v5H4"/>`],
  'symbol-sizer': ['Symbol Sizer Tool', '', `${small(SPRAY)}<rect x="3" y="3" width="7" height="7"/>`],
  'symbol-spinner': ['Symbol Spinner Tool', '', `${small(SPRAY)}<path d="M4 8a4 4 0 1 1 3 3M4 4v4h4"/>`],
  'symbol-stainer': ['Symbol Stainer Tool', '', `${small(SPRAY)}<path d="M6 3c2 3 3 4 3 5.5a3 3 0 0 1-6 0C3 7 4 6 6 3z"/>`],
  'symbol-screener': ['Symbol Screener Tool', '', `${small(SPRAY)}<rect x="3" y="3" width="7" height="7" stroke-dasharray="1.5 1.5"/>`],
  'symbol-styler': ['Symbol Styler Tool', '', `${small(SPRAY)}<circle cx="6" cy="6" r="3.5" class="solid"/>`],
  'column-graph': ['Column Graph Tool', 'J', `<path d="${BARS}" stroke-width="2.2"/>`],
  'stacked-column-graph': ['Stacked Column Graph Tool', '', '<path d="M4 4v16h16M8 17V8M13 17V5M18 17v-6M6.5 12h3M11.5 10h3M16.5 14h3"/>'],
  'bar-graph': ['Bar Graph Tool', '', '<path d="M4 4v16h16M4 8h9M4 12h13M4 16h6"/>'],
  'stacked-bar-graph': ['Stacked Bar Graph Tool', '', '<path d="M4 4v16h16M4 8h12M4 13h15M9 6.5v3M12 11.5v3"/>'],
  'line-graph': ['Line Graph Tool', '', '<path d="M4 4v16h16M6 16l4-6 4 3 5-7"/>'],
  'area-graph': ['Area Graph Tool', '', '<path d="M4 4v16h16"/><path d="M5 19v-3l4-6 4 3 6-7v13z" class="solid"/>'],
  'scatter-graph': ['Scatter Graph Tool', '', '<path d="M4 4v16h16M7 15h.1M10 10h.1M13 13h.1M16 7h.1M18 11h.1"/>'],
  'pie-graph': ['Pie Graph Tool', '', '<circle cx="12" cy="12" r="8"/><path d="M12 12V4M12 12l6 5"/>'],
  'radar-graph': ['Radar Graph Tool', '', '<path d="M12 3l8.5 6-3.2 10H6.7L3.5 9zM12 3v9l8.5-3M12 12l5.3 7M12 12l-5.3 7M12 12L3.5 9"/>'],
  slice: ['Slice Tool', 'Shift+K', '<path d="M6 20L17 4l1.5 7L9 19z"/><path d="M6 20l3-1"/>'],
  'slice-select': ['Slice Selection Tool', '', withArrow('<path d="M11 20l8-12 1 5-7 6z"/>')],
  hand: ['Hand Tool', 'H', '<path class="solid" d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v8c0 4-2.5 7-6 7-3 0-4.5-2-6-5l-1.4-2.9a1.4 1.4 0 0 1 2.4-1.4z"/>'],
  'rotate-view': ['Rotate View Tool', 'Shift+H', '<rect x="7" y="7" width="10" height="10" transform="rotate(-15 12 12)"/><path d="M4 9a8.5 8.5 0 0 1 14-4.5M18 2v3h-3"/>'],
  'print-tiling': ['Print Tiling Tool', '', '<rect x="3" y="5" width="10" height="13"/><rect x="11" y="7" width="10" height="13" stroke-dasharray="2 1.5"/>'],
  intertwine: ['Intertwine Tool', '', '<path d="M6 3A12 12 0 0 1 6 21"/><rect x="10.06" y="10.2" width="10.5" height="3.6" transform="rotate(-18 -1.94 12)" class="solid"/><rect x="10.06" y="10.2" width="7" height="3.6" transform="rotate(18 -1.94 12)" class="solid"/>'],
  zoom: ['Zoom Tool', 'Z', '<circle cx="10" cy="10" r="6"/><path d="M14.5 14.5L20.5 20.5" stroke-width="2.6"/>'],
};

for (const [id, [name, shortcut, icon]] of Object.entries(CORE)) {
  toolRegistry.add(id, { name, shortcut, icon, handlers: builtinTools[id] }, 'core');
}

// id -> [name, shortcut, icon] for every registered tool.
export const TOOLS = {};
const syncMeta = () => {
  for (const id of Object.keys(TOOLS)) delete TOOLS[id];
  for (const [id, t] of toolRegistry.entries()) TOOLS[id] = [String(t.name || id), String(t.shortcut || ''), String(t.icon || '')];
};
syncMeta();
toolRegistry.onChange(syncMeta);

// The tool a single-key shortcut picks ('P', 'Shift+C'), if any.
export function toolForShortcut(combo) {
  for (const [id, t] of Object.entries(TOOLS)) if (t[1] && t[1] === combo && !toolOff(id)) return id;
  return null;
}

// The Advanced toolbar, slot by slot, in reading order across two columns.
const CORE_SLOTS = [
  ['select'], ['direct', 'group-select'],
  ['wand'], ['lasso'],
  ['pen', 'add', 'delete', 'anchor'], ['curvature'],
  ['type', 'area-type', 'path-type', 'vertical-type', 'vertical-area-type', 'vertical-path-type', 'touch-type'],
  ['line', 'arc', 'spiral', 'rect-grid', 'polar-grid'],
  ['rect', 'round', 'ellipse', 'polygon', 'star', 'flare'], ['paintbrush', 'blob'],
  ['shaper', 'pencil', 'smooth', 'path-eraser', 'join'], ['eraser', 'scissors', 'knife'],
  ['rotate', 'reflect'], ['scale', 'shear', 'reshape'],
  ['width', 'warp', 'twirl', 'pucker', 'bloat', 'scallop', 'crystallize', 'wrinkle'], ['free', 'puppet'],
  ['shape-builder', 'live-paint', 'live-paint-select'], ['perspective', 'perspective-select'],
  ['mesh'], ['gradient'],
  ['dimension'], ['eyedropper', 'measure'],
  ['blend'],
  ['symbol-sprayer', 'symbol-shifter', 'symbol-scruncher', 'symbol-sizer', 'symbol-spinner', 'symbol-stainer', 'symbol-screener', 'symbol-styler'],
  ['column-graph', 'stacked-column-graph', 'bar-graph', 'stacked-bar-graph', 'line-graph', 'area-graph', 'scatter-graph', 'pie-graph', 'radar-graph'],
  ['artboard'],
  ['slice', 'slice-select'], ['hand', 'rotate-view', 'print-tiling'],
  ['intertwine'], ['zoom'],
];

// The slots as they are now: the built-in layout without tools that went, then
// each other tool in the group of its `slot` tool, or in a slot of its own.
// Tools turned off in the Tools Library are left out.
export function slots() {
  const have = new Set(toolRegistry.ids());
  const groups = CORE_SLOTS.map((g) => g.filter((id) => have.has(id)));
  const placed = new Set(CORE_SLOTS.flat());
  for (const [id, t] of toolRegistry.entries()) {
    if (placed.has(id)) continue;
    placed.add(id);
    const g = t.slot && groups.find((x) => x.includes(t.slot));
    if (g) g.push(id);
    else groups.push([id]);
  }
  return groups.map((g) => g.filter((id) => !toolOff(id))).filter((g) => g.length);
}
// Who answers for a tool's changes waiting for review: its extension, or for a
// built-in one its part in the Tools Library (review.js).
const answerFor = (id) => { const o = toolRegistry.ownerOf(id); return o === 'core' ? `tool:${id}` : o; };
let SLOTS = slots();

export const isBuilt = (id) => !!tools[id];
const label = (id) => `${TOOLS[id][0]}${TOOLS[id][1] ? ` (${TOOLS[id][1]})` : ''}${isBuilt(id) ? '' : ` - not in ${NAME} yet`}`;
export const icon = (id) => `<svg viewBox="0 0 24 24">${TOOLS[id][2]}</svg>`;

// Picks a tool, or says it isn't there yet. Returns whether it was picked.
export function chooseTool(id) {
  if (!TOOLS[id]) return false;
  if (toolOff(id)) { flash(`${TOOLS[id][0]} is off in the Tools Library.`); return false; }
  if (!isBuilt(id)) {
    flash(`The ${TOOLS[id][0]} isn't in ${NAME} yet.`);
    return false;
  }
  setTool(id);
  return true;
}

// Which tool each slot shows: the last one used, kept between sessions. At
// first it is the group's first tool, or its first working one.
const SAVED = `${ID}.toolbar`;
const saved = (() => { try { return JSON.parse(localStorage.getItem(SAVED)) || {}; } catch { return {}; } })();
let shown = SLOTS.map((group, i) => (group.includes(saved.shown?.[i]) ? saved.shown[i] : group.find(isBuilt) || group[0]));
const save = () => localStorage.setItem(SAVED, JSON.stringify({ shown, single: document.body.classList.contains('one-column') }));

const $ = (id) => document.getElementById(id);
const buttons = [];
let flyout = null;

function closeFlyout() {
  flyout?.remove();
  flyout = null;
}

// A list of tools beside `anchor`; picking one shows it in slot i (if given).
function openFlyout(anchor, ids, slot = null) {
  closeFlyout();
  flyout = document.createElement('div');
  flyout.className = 'flyout';
  for (const id of ids) {
    const row = document.createElement('button');
    row.className = `flyout-row${isBuilt(id) ? '' : ' soon'}${id === ed.tool ? ' current' : ''}`;
    row.innerHTML = `${icon(id)}<span>${TOOLS[id][0]}</span><kbd>${TOOLS[id][1]}</kbd>`;
    mark(row, answerFor(id));
    if (!isBuilt(id)) row.title = `Not in ${NAME} yet`;
    row.addEventListener('click', () => {
      closeFlyout();
      if (chooseTool(id) && slot !== null) show(slot, id);
    });
    flyout.append(row);
  }
  document.body.append(flyout);
  const r = anchor.getBoundingClientRect(), h = flyout.offsetHeight;
  flyout.style.left = `${r.right + 2}px`;
  flyout.style.top = `${Math.max(4, Math.min(r.top, innerHeight - h - 4))}px`;
}

function show(i, id) {
  shown[i] = id;
  const b = buttons[i];
  b.innerHTML = icon(id);
  b.title = label(id);
  b.classList.toggle('soon', !isBuilt(id));
  // Marked while a tool of its group is a change waiting for review (review.js).
  const owners = (SLOTS[i] || []).map(answerFor);
  mark(b, owners.find((o) => pendingOf(o)) || null);
  save();
}

// One button per slot. Run again whenever tools come or go: each group keeps
// the tool it was showing, if that tool is still in it.
function drawSlots() {
  const box = $('tool-slots');
  const before = shown;
  SLOTS = slots();
  shown = SLOTS.map((group) => group.find((id) => before.includes(id)) || group.find(isBuilt) || group[0]);
  box.replaceChildren();
  buttons.length = 0;
  SLOTS.forEach((group, i) => {
    const b = document.createElement('button');
    b.className = `tool${group.length > 1 ? ' group' : ''}`;
    box.append(b);
    buttons.push(b);
    show(i, shown[i]);
    let hold = 0, held = false;
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      held = false;
      if (group.length > 1) hold = setTimeout(() => { held = true; openFlyout(b, group, i); }, 350);
    });
    b.addEventListener('pointerup', () => clearTimeout(hold));
    b.addEventListener('pointerleave', () => clearTimeout(hold));
    b.addEventListener('click', (e) => {
      if (held) return;
      let id = shown[i];
      // Alt-click moves on to the next tool of the group.
      if (e.altKey && group.length > 1) {
        const at = group.indexOf(id);
        id = [...group.slice(at + 1), ...group.slice(0, at + 1)].find(isBuilt) || id;
      }
      if (chooseTool(id)) show(i, id);
    });
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (group.length > 1) openFlyout(b, group, i);
    });
    // Double-click opens the tool's options, where it has any.
    b.addEventListener('dblclick', () => tools[shown[i]]?.options?.());
  });
  renderToolbar();
}

let redraw = false;
export function bindToolbar() {
  drawSlots();
  onReview(() => SLOTS.forEach((_, i) => buttons[i] && show(i, shown[i])));
  const again = () => {
    if (redraw) return;
    redraw = true;
    queueMicrotask(() => { redraw = false; closeFlyout(); drawSlots(); });
  };
  toolRegistry.onChange(() => { if (!toolRegistry.has(ed.tool)) setTool('select'); again(); });
  onOff(() => { if (toolOff(ed.tool)) setTool('select'); again(); });
  if (toolOff(ed.tool)) setTool('select');
  // Undo and Redo, the user's own and the agent's (its once it has done something here).
  const keys = [...$('undo-row').children];
  const renderUndo = () => {
    for (const b of keys) {
      const by = b.classList.contains('agent') ? 'agent' : 'user';
      const can = b.dataset.run.startsWith('edit.undo') ? canUndo(by) : canRedo(by);
      if (b.disabled === can) b.disabled = !can;
      if (by === 'agent') b.hidden = agentOff() || !(canUndo(by) || canRedo(by));
    }
  };
  for (const b of keys) b.addEventListener('click', () => import('./commands.js').then((m) => m.run(b.dataset.run)));
  onChange(renderUndo);
  onOff(renderUndo);
  renderUndo();
  // Edit Toolbar: every tool, in toolbar order.
  $('tool-all').innerHTML = '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.6" class="solid"/><circle cx="12" cy="12" r="1.6" class="solid"/><circle cx="18" cy="12" r="1.6" class="solid"/></svg>';
  $('tool-all').addEventListener('click', (e) => openFlyout(e.currentTarget, slots().flat()));
  $('tool-collapse').addEventListener('click', () => {
    document.body.classList.toggle('one-column');
    save();
  });
  if (saved.single) document.body.classList.add('one-column');
  document.addEventListener('pointerdown', (e) => { if (flyout && !flyout.contains(e.target)) closeFlyout(); }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFlyout(); });
  window.addEventListener('blur', closeFlyout);
}

// Marks the slot of the current tool, showing that tool in it.
export function renderToolbar() {
  const current = ed.tool;
  SLOTS.forEach((group, i) => {
    if (!buttons[i]) return;
    const has = group.includes(current);
    if (has && shown[i] !== current) show(i, current);
    buttons[i].classList.toggle('active', has);
  });
}
