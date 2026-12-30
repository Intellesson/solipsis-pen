// The built-in tools' handlers. The tools
// themselves live in the tools registry (registry.js): toolbar.js adds
// the built-in ones with their names and icons, extensions add theirs, and
// `tools` here is kept to the handlers of whatever is registered.

import { ed, changed } from '../editor.js';
import { tools as toolRegistry } from '../registry.js';
import { selectTool } from './select.js';
import { directTool } from './direct.js';
import { penTool } from './pen.js';
import { curvatureTool } from './curvature.js';
import { anchorTool, addAnchorTool, deleteAnchorTool, scissorsTool } from './anchors.js';
import {
  rectTool, roundRectTool, ellipseTool, polygonTool, starTool, lineTool, pencilTool, paintbrushTool,
  arcTool, spiralTool, rectGridTool, polarGridTool,
} from './shapes.js';
import {
  typeTool, areaTypeTool, pathTypeTool, verticalTypeTool, verticalAreaTypeTool, verticalPathTypeTool, touchTypeTool,
  onLeaveType, onEnterType,
} from './type.js';
import { rotateTool, reflectTool, scaleTool, shearTool } from './transform.js';
import { gradientTool, eyedropperTool } from './paint.js';
import { groupSelectTool, magicWandTool, lassoTool, eraserTool, knifeTool, blendTool, measureTool } from './more.js';
import { widthTool } from './width.js';
import { freeTool } from './free.js';
import { shapeBuilderTool } from './builder.js';
import { blobTool, smoothTool, pathEraserTool, joinTool, reshapeTool } from './brushes.js';
import { warpTool, twirlTool, puckerTool, bloatTool, scallopTool, crystallizeTool, wrinkleTool } from './liquify.js';
import { livePaintTool, livePaintSelectTool } from './livepaint.js';
import { flareTool, shaperTool, dimensionTool } from './extras.js';
import { graphTools } from './graph.js';
import { symbolTools } from './symbols.js';
import { puppetTool, intertwineTool } from './puppet.js';
import { rotateViewTool, sliceTool, sliceSelectTool, printTilingTool } from './viewtools.js';
import { meshTool } from './mesh.js';
import { perspectiveTool, perspectiveSelectTool } from './perspective.js';
import { handTool, zoomTool } from './navigate.js';

export const builtinTools = {
  select: selectTool,
  direct: directTool,
  'group-select': groupSelectTool,
  wand: magicWandTool,
  lasso: lassoTool,
  paintbrush: paintbrushTool,
  arc: arcTool,
  spiral: spiralTool,
  'rect-grid': rectGridTool,
  'polar-grid': polarGridTool,
  eraser: eraserTool,
  knife: knifeTool,
  blend: blendTool,
  width: widthTool,
  free: freeTool,
  'shape-builder': shapeBuilderTool,
  blob: blobTool,
  smooth: smoothTool,
  'path-eraser': pathEraserTool,
  join: joinTool,
  reshape: reshapeTool,
  'live-paint': livePaintTool,
  flare: flareTool,
  shaper: shaperTool,
  dimension: dimensionTool,
  ...graphTools,
  ...symbolTools,
  puppet: puppetTool,
  intertwine: intertwineTool,
  'rotate-view': rotateViewTool,
  mesh: meshTool,
  perspective: perspectiveTool,
  'perspective-select': perspectiveSelectTool,
  slice: sliceTool,
  'slice-select': sliceSelectTool,
  'print-tiling': printTilingTool,
  'live-paint-select': livePaintSelectTool,
  warp: warpTool,
  twirl: twirlTool,
  pucker: puckerTool,
  bloat: bloatTool,
  scallop: scallopTool,
  crystallize: crystallizeTool,
  wrinkle: wrinkleTool,
  measure: measureTool,
  pen: penTool,
  curvature: curvatureTool,
  add: addAnchorTool,
  delete: deleteAnchorTool,
  anchor: anchorTool,
  scissors: scissorsTool,
  type: typeTool,
  'area-type': areaTypeTool,
  'path-type': pathTypeTool,
  'vertical-type': verticalTypeTool,
  'vertical-area-type': verticalAreaTypeTool,
  'vertical-path-type': verticalPathTypeTool,
  'touch-type': touchTypeTool,
  line: lineTool,
  rect: rectTool,
  round: roundRectTool,
  ellipse: ellipseTool,
  polygon: polygonTool,
  star: starTool,
  pencil: pencilTool,
  rotate: rotateTool,
  reflect: reflectTool,
  scale: scaleTool,
  shear: shearTool,
  gradient: gradientTool,
  eyedropper: eyedropperTool,
  hand: handTool,
  zoom: zoomTool,
};

// id -> handlers, for every registered tool that has them.
export const tools = {};
toolRegistry.onChange(() => {
  for (const id of Object.keys(tools)) delete tools[id];
  for (const [id, t] of toolRegistry.entries()) if (t.handlers) tools[id] = t.handlers;
  // The tool in hand went (its extension was turned off): back to Selection.
  if (!tools[ed.tool] && tools.select) {
    ed.tool = 'select';
    ed.ui.temp = null;
    ed.ui.cursor = tools.select.cursor;
    changed('tool');
  }
});

const ANCHOR_TOOLS = new Set(['direct', 'add', 'delete', 'anchor']);

// Tools that Ctrl turns into Direct Selection while it is held, as in Illustrator.
export const CTRL_DIRECT = new Set(['pen', 'curvature', 'add', 'delete', 'anchor']);

export function setTool(name) {
  if (!tools[name] || name === ed.tool) return;
  tools[ed.tool]?.deactivate?.(name);
  ed.tool = name;
  ed.ui.hoverId = null;
  ed.ui.temp = null;
  ed.ui.cursor = tools[name].cursor;
  // Anchors stay picked only between the anchor-editing tools.
  if (!ANCHOR_TOOLS.has(name)) {
    ed.anchors.clear();
    ed.ui.segment = null;
  }
  tools[name].activate?.();
  changed('tool');
}

onLeaveType(() => setTool('select'));
onEnterType(() => { if (!/type$/.test(ed.tool) || ed.tool === 'touch-type') setTool('type'); });
