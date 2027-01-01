// What the Tools Library (tools-library.js) lists: every part of the app that
// isn't an extension. The tools of the toolbar, the panels of the dock, and
// the functions in the menus and around the canvas. test/library.mjs fails
// when a tool, a panel, a command or a file of the app's is in none of them.
//
// A part: { id, kind, name, files, commands, panel, tool, icon, description,
// features, fixed }. files are where it lives, under app/, the main one first:
// changing the part is changing copies of them in the workspace. commands go
// with it when it is turned off. fixed: the app can't do without it, so it has
// no switch. A tool's name, shortcut and icon are the toolbar's, a panel's name
// and icon the dock's. No DOM here.

const T = (f) => `js/tools/${f}.js`, J = (f) => `js/${f}.js`;

// tool id: [file, description, features, more]
const TOOLS = {
  select: ['select', 'Selects, moves, scales and turns whole objects.', ['Shift adds to the selection and keeps moves straight', 'Alt-drag makes a copy', 'Double-click a group to work inside it'], { fixed: true, files: [J('hit')] }],
  direct: ['direct', 'Selects and drags single anchors, handles and segments.', ['Drag a curved segment to bend it', 'Alt parts the two handles of a smooth point', 'Double-click an anchor to make it curved or straight'], { files: [T('pathedit')] }],
  'group-select': ['more', 'Picks one object inside a group.', ['Each further click takes in the next group out', 'Shift adds, Alt takes away']],
  wand: ['more', 'Picks everything filled like what you click.', ['Shift adds, Alt takes away']],
  lasso: ['more', 'Picks the anchors inside a loop you draw.', ['Shift adds, Alt takes away']],
  pen: ['pen', 'Draws paths point by point: click for a corner, drag for a curve.', ['Click the first point to close', 'Click a line to add an anchor, an open end to carry on', 'Shift keeps to 45 degrees; Enter or Esc ends the path'], { files: [T('pathedit')] }],
  add: ['anchors', 'Adds an anchor where you click a path.', []],
  delete: ['anchors', 'Takes away the anchor you click, and the curve refits.', []],
  anchor: ['anchors', 'Turns anchors from curved to straight and back.', ['Drag from an anchor to pull out smooth handles', 'Drag a handle to move it on its own', 'Drag a segment to bend it']],
  curvature: ['curvature', 'Draws curves that flow smoothly through the points you click.', ['Alt-click or double-click makes a corner', 'Drag a point to move it, click the line to add one', 'Click the first point to close; Esc or Enter stops'], { files: [J('geometry'), T('pathedit')] }],
  type: ['type', 'Sets type: click for a line, drag for a box that wraps.', ['Click type to edit it', 'Click the edge of a path to put type in it or along it', 'Esc or Ctrl+Enter finishes'], { files: [J('type'), J('runs')] }],
  'area-type': ['type', 'Fills a shape with type.', ['Click the edge of a path']],
  'path-type': ['type', 'Runs type along a path.', ['Click the edge of a path']],
  'vertical-type': ['type', 'Sets type in columns, top to bottom.', []],
  'vertical-area-type': ['type', 'Fills a shape with type in columns.', []],
  'vertical-path-type': ['type', 'Runs upright letters along a path.', []],
  'touch-type': ['type', 'Moves, turns and stretches single letters.', []],
  line: ['shapes', 'Draws a straight line from end to end.', ['Shift keeps to 45 degrees', 'Click for exact sizes']],
  arc: ['shapes', 'Draws an arc.', []],
  spiral: ['shapes', 'Draws a spiral out from its centre.', ['Up and down arrows change the turns']],
  'rect-grid': ['shapes', 'Draws a grid of rows and columns.', ['Up and down arrows change the rows, left and right the columns']],
  'polar-grid': ['shapes', 'Draws a round grid of rings and spokes.', ['Up and down arrows change the rings, left and right the spokes']],
  rect: ['shapes', 'Draws rectangles.', ['Shift makes a square, Alt draws from the centre', 'Click for exact sizes']],
  round: ['shapes', 'Draws rectangles with rounded corners.', ['Shift makes a square, Alt draws from the centre', 'Click for exact sizes']],
  ellipse: ['shapes', 'Draws ellipses.', ['Shift makes a circle, Alt draws from the centre', 'Click for exact sizes']],
  polygon: ['shapes', 'Draws shapes with equal sides.', ['Up and down arrows change the sides', 'Shift keeps it upright', 'Click for exact sizes']],
  star: ['shapes', 'Draws stars.', ['Up and down arrows change the points', 'Shift keeps it upright', 'Click for exact sizes']],
  flare: ['extras', 'Draws a lens flare: a halo, rays and a trail of rings.', ['Drag out to size the halo', 'Click afterwards to move the end of the rings', 'Double-click the tool for its options']],
  paintbrush: ['shapes', 'Paints strokes freehand.', []],
  blob: ['brushes', 'Paints filled shapes that join up with others of the same colour.', ['[ and ] change its size']],
  shaper: ['extras', 'Turns a rough line, rectangle, ellipse, triangle or polygon into a clean one.', []],
  pencil: ['shapes', 'Draws freehand and fits a smooth curve to it.', []],
  smooth: ['brushes', 'Smooths a selected path where you drag along it.', []],
  'path-eraser': ['brushes', 'Rubs out the part of a selected path you drag along.', []],
  join: ['brushes', 'Joins two open ends where you scrub across the gap or overlap.', []],
  eraser: ['more', 'Rubs out filled shapes.', [], { files: [J('paths')] }],
  scissors: ['anchors', 'Cuts a path where you click it.', []],
  knife: ['more', 'Cuts filled shapes apart along the line you draw.', [], { files: [J('paths')] }],
  rotate: ['transform', 'Turns the selection about a point.', ['Click to place the point', 'Shift keeps to steps, Alt works on a copy', 'Alt-click for exact values']],
  reflect: ['transform', 'Mirrors the selection across a line.', ['Click to place the line', 'Alt works on a copy', 'Alt-click for exact values']],
  scale: ['transform', 'Makes the selection larger or smaller about a point.', ['Shift keeps the proportions, Alt works on a copy', 'Alt-click for exact values']],
  shear: ['transform', 'Slants the selection about a point.', ['Alt works on a copy', 'Alt-click for exact values']],
  reshape: ['brushes', 'Drags one point of a path while the rest follows, less and less further away.', ['The ends stay put']],
  width: ['width', 'Makes a stroke wider or thinner along its path.', ['Drag a width point to move it, its ends to change it', 'Alt changes one side only', 'Double-click for exact widths'], { files: [J('width')] }],
  warp: ['liquify', 'Pushes outlines along with the drag.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  twirl: ['liquify', 'Swirls outlines under the brush for as long as you hold.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  pucker: ['liquify', 'Draws outlines in to the middle of the brush.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  bloat: ['liquify', 'Swells outlines out from the middle of the brush.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  scallop: ['liquify', 'Adds small arcs with points to outlines.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  crystallize: ['liquify', 'Adds spikes to outlines.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  wrinkle: ['liquify', 'Adds ripples to outlines.', ['Alt-drag resizes the brush', 'Double-click the tool for its options']],
  free: ['free', 'Moves, scales, turns, slants and distorts the selection by its box.', ['Ctrl on a side handle slants, on a corner distorts', 'Ctrl+Alt+Shift on a corner is perspective']],
  puppet: ['puppet', 'Bends artwork by pins.', ['Click to drop pins, drag one to bend', 'Alt-click or Delete takes a pin away']],
  'shape-builder': ['builder', 'Merges and takes away the areas where shapes overlap.', ['Drag across areas to merge them', 'Alt-click or Alt-drag takes areas away']],
  'live-paint': ['livepaint', 'Fills the areas that overlapping shapes enclose.', ['Shift-click gives an edge the stroke']],
  'live-paint-select': ['livepaint', 'Picks single faces and edges of a Live Paint group.', []],
  perspective: ['perspective', 'Shows and shapes the two-point perspective grid.', ['Drag the vanishing points, the front edge and its top', '1, 2 and 3 choose the plane']],
  'perspective-select': ['perspective', 'Sets artwork on a plane of the perspective grid as you drag it.', ['1, 2 and 3 choose the plane']],
  mesh: ['mesh', 'Turns a filled path into a gradient mesh.', ['Each click adds a point in the current fill colour', 'Pick a point to colour or drag it', 'Alt-click takes a point out'], { files: [J('mesh')] }],
  gradient: ['paint', 'Sets where a gradient starts and ends.', ['Drag across the selection']],
  dimension: ['extras', 'Draws a measured line with its length.', ['Alt puts it on the other side', 'Double-click the tool for its options']],
  eyedropper: ['paint', 'Takes the look of what you click.', ['Alt-click gives it the current one', 'Changes only the letters highlighted with the Type tool']],
  measure: ['more', 'Shows the distance and angle between two points.', []],
  blend: ['more', 'Blends one object into another in steps.', ['Double-click the tool for its options'], { files: [J('blend')] }],
  'symbol-sprayer': ['symbols', 'Sprays copies of a symbol for as long as you hold.', ['[ and ] change the brush', 'Double-click the tool for its options']],
  'symbol-shifter': ['symbols', 'Drags sprayed copies along.', ['[ and ] change the brush']],
  'symbol-scruncher': ['symbols', 'Draws sprayed copies together.', ['Alt pushes them apart']],
  'symbol-sizer': ['symbols', 'Makes sprayed copies larger.', ['Alt makes them smaller']],
  'symbol-spinner': ['symbols', 'Turns sprayed copies.', ['Alt turns them the other way']],
  'symbol-stainer': ['symbols', 'Tints sprayed copies with the fill colour.', []],
  'symbol-screener': ['symbols', 'Fades sprayed copies.', ['Alt brings them back']],
  'symbol-styler': ['symbols', 'Gives sprayed copies the current fill and stroke.', []],
  ...Object.fromEntries([
    ['column-graph', 'Draws a graph with upright bars.'], ['stacked-column-graph', 'Draws a graph with upright bars stacked on each other.'],
    ['bar-graph', 'Draws a graph with bars lying down.'], ['stacked-bar-graph', 'Draws a graph with bars lying down, end to end.'],
    ['line-graph', 'Draws a graph of lines.'], ['area-graph', 'Draws a graph of filled areas.'], ['scatter-graph', 'Draws a graph of dots.'],
    ['pie-graph', 'Draws a pie chart.'], ['radar-graph', 'Draws a graph around a centre.'],
  ].map(([id, d]) => [id, ['graph', d, ['Drag out its size, then fill in the data', 'Click a graph to open its data again'], { files: [J('graphs')] }]])),
  slice: ['viewtools', 'Marks out boxes to export on their own.', ['File > Export > Slices'], { commands: ['file.export-slices'] }],
  'slice-select': ['viewtools', 'Moves, resizes and deletes slices.', []],
  hand: ['navigate', 'Moves the view.', [], { files: [J('view')] }],
  'rotate-view': ['viewtools', 'Turns the canvas, never the artwork.', ['Shift keeps to steps of 15 degrees', 'Type the angle at the bottom left', 'Esc sets it straight again'], { commands: ['view.reset-rotate'] }],
  'print-tiling': ['viewtools', 'Shows the sheets an artboard prints on, and moves them.', ['Double-click puts them back', 'View > Print Tiling'], { commands: ['view.print-tiling'] }],
  intertwine: ['puppet', 'Brings the lower of two crossing objects over the upper one where you loop.', ['Loop the same place again to swap them back']],
  zoom: ['navigate', 'Zooms in where you click.', ['Alt-click zooms out'], { files: [J('view')] }],
};

// panel id: [files, commands, description, features, more]
const PANELS = {
  color: [['color-panel', 'ink'], ['window.color'], 'Mixes the fill and stroke colours.', ['RGB, CMYK, HSB, Grayscale and hex', 'Exact ink numbers for print']],
  swatches: [['swatches'], ['window.swatches'], 'Keeps the document\'s colours at hand.', []],
  stroke: [['stroke-panel', 'strokes'], ['window.stroke'], 'Sets how lines look.', ['Weight, ends and corners', 'Dashes and arrowheads', 'Inside, outside or centred']],
  gradient: [['gradient-panel'], ['window.gradient'], 'Makes and changes gradients.', ['Linear and radial', 'Colour stops with their own opacity']],
  transparency: [['arrange-panels', 'appearance'], ['window.transparency'], 'Sets opacity and how colours blend with what is beneath.', []],
  layers: [['layers-panel', 'layer-thumbs', 'layer-order'], ['window.layers'], 'Lists the layers and what is on them.', ['Show, hide, lock and rename', 'Drag layers, groups and objects to reorder them', 'A small picture of what is in each', 'A colour for each layer, and a mark where something is selected']],
  assets: [['asset-export', 'raster'], ['window.asset-export', 'assets.add-single', 'assets.add-multiple', 'assets.export'], 'Exports pieces of artwork as files, at several sizes at once.', ['Object > Collect For Export', 'File > Export > Export Selected Assets']],
  pages: [['artboards-panel', 'artboards'], ['window.pages', 'view.prev-board', 'view.next-board'], 'Lists the artboards, or the pages in Print Pages.', []],
  align: [['arrange-panels', 'transform'], ['window.align'], 'Lines objects up and spaces them evenly.', ['Click one of the selected objects again to line the rest up with it', 'Exact spacing from that object']],
  pathfinder: [['paths', 'arrange-panels'], ['window.pathfinder', 'pathfinder.unite', 'pathfinder.minusFront', 'pathfinder.intersect', 'pathfinder.exclude', 'pathfinder.divide', 'pathfinder.trim', 'pathfinder.merge', 'pathfinder.crop', 'pathfinder.minusBack'], 'Joins, cuts and divides overlapping shapes.', ['Unite, Minus Front, Intersect, Exclude', 'Divide, Trim, Merge, Crop, Minus Back', 'Object > Pathfinder']],
  trace: [['trace-panel', 'trace', 'trace-core', 'trace-worker'], ['window.image-trace', 'trace.make', 'trace.make-expand', 'trace.release', 'trace.expand'], 'Turns a picture into shapes.', ['Stays live: change the settings at any time', 'Object > Image Trace']],
  character: [['type-panels', 'font-menu', 'fonts'], ['window.character'], 'Sets the font, size and spacing of letters.', ['The font menu shows each font in its own letters']],
  paragraph: [['type-panels'], ['window.paragraph'], 'Sets how paragraphs line up and are spaced.', []],
};

// id: [name, files, commands, description, features, icon, fixed]
const FUNCTIONS = {
  properties: ['Properties', ['properties', 'appearance', 'fields'], ['window.properties'], 'Shows what can be changed about the selection.', ['Window > Properties'], '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', true],
  backdoor: ['Agent Backdoor', ['claude', 'claude-tools', 'agent-ways', 'page-links', 'link-words', 'halt', 'page-text', 'save-file'], ['window.backdoor'], 'Lets an agent work in the document and change the app.', ['Window > Agent Backdoor'], '<path d="M4 5h16v11H10l-4.5 3.5V16H4z"/><path d="M8.5 8.5l2.5 2-2.5 2M13 12.5h3"/>'],
  'extensions-library': ['Extensions Library', ['extensions-library', 'library', 'extensions'], ['extensions.library'], 'Lists every extension.', ['Extensions > Extensions Library'], '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13v7M13 16.5h7"/>', true],
  'tools-library': ['Tools Library', ['tools-library', 'library', 'library-parts', 'library-state'], ['tools.library'], 'Lists every tool, panel and function that isn\'t an extension.', ['Extensions > Tools Library'], '<path d="M14.5 5.5a4 4 0 0 0-5 5L4 16l4 4 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-3-1-1-3z"/>', true],
  toolbar: ['Toolbar', ['toolbar', 'panels'], [], 'The tools down the left, with the fill and stroke colours.', ['Hold a tool for the others in its group'], '<rect x="7" y="3.5" width="10" height="17" rx="1"/><path d="M12 3.5v17M7 9h10M7 14.5h10"/>', true],
  dock: ['Panel Dock', ['dock', 'popup', 'review'], ['view.collapse-all'], 'The column of panel buttons on the right.', ['« collapses it to icons', 'View > Collapse All puts every panel away and brings them back'], '<rect x="3.5" y="4" width="17" height="16"/><path d="M14 4v16M16.5 8h2M16.5 12h2M16.5 16h2"/>', true],
  menus: ['Menu Bar', ['menus'], [], 'The menus along the top.', [], '<path d="M3 6h18M3 6v4h18V6"/><path d="M5 10v9h8v-9M7 13h4M7 16h4"/>', true],
  tabs: ['Document Tabs', ['tabs', 'tab-names'], ['file.close', 'file.close-all', 'window.next-document', 'window.previous-document'], 'A tab for each open document.', ['Ctrl+Tab goes round them', 'Middle-click closes one'], '<path d="M3 9h18v11H3zM3 9V5h6l1.5 4M10 5h5l1.5 4"/>', true],
  'new-document': ['New', ['commands', 'tabs'], ['file.new'], 'Starts an untitled document.', ['File > New'], '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/><path d="M12 11v6M9 14h6"/>', true],
  open: ['Open', ['commands', 'formats', 'packed'], ['file.open'], 'Opens documents.', ['File > Open'], '<path d="M3 19V6h6l2 2h8v3"/><path d="M3 19l3-8h16l-3 8z"/>', true],
  'open-recent': ['Open Recent', ['recent'], ['file.open-recent', 'file.clear-recent'], 'Finds the documents you opened last.', ['Ctrl+Alt+O'], '<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4"/><path d="M12 8v4.5l3 2"/>', true],
  save: ['Save', ['commands', 'formats'], ['file.save', 'file.save-as', 'file.save-and-close'], 'Saves the document.', ['File > Save, Save As'], '<path d="M4 4h13l3 3v13H4z"/><path d="M8 4v5h7V4M7 20v-7h10v7"/>', true],
  place: ['Place', ['commands', 'formats'], ['file.place'], 'Puts a file into the document as artwork.', ['File > Place'], '<rect x="4" y="9" width="16" height="11"/><path d="M12 3v11M8.5 10.5L12 14l3.5-3.5"/>'],
  print: ['Print', ['print', 'print-layout'], ['file.print'], 'Prints artboards.', ['Scaling, tiling and printer\'s marks', 'Presets', 'File > Print'], '<path d="M7 9V3.5h10V9M7 17H4V9h16v8h-3"/><rect x="7" y="14" width="10" height="6.5"/>'],
  undo: ['Undo and Redo', ['editor', 'history'], ['edit.undo', 'edit.redo', 'edit.undo-mine', 'edit.redo-mine', 'edit.undo-agent', 'edit.redo-agent'], 'Goes back a step, and forward again.', ['Edit > Undo, Redo', 'Undo Agent and Redo Agent for what an agent did, leaving yours'], '<path d="M9 5L4 10l5 5"/><path d="M4 10h10a5.5 5.5 0 0 1 0 11h-3"/>', true],
  clipboard: ['Cut, Copy and Paste', ['commands'], ['edit.cut', 'edit.copy', 'edit.paste', 'edit.paste-front', 'edit.paste-back', 'edit.delete'], 'Copies artwork, and pastes it, files and pictures.', ['Paste in Front and in Back keep its place', 'Edit menu'], '<rect x="8" y="8" width="12" height="13"/><path d="M16 8V3H4v13h4"/>', true],
  'select-all': ['Select All and Deselect', ['commands'], ['edit.select-all', 'edit.deselect'], 'Selects everything, or nothing.', ['Edit > Select All, Deselect'], '<rect x="4" y="4" width="16" height="16" stroke-dasharray="3 2"/><rect x="8.5" y="8.5" width="7" height="7" class="solid"/>', true],
  preferences: ['Preferences', ['prefs'], ['edit.preferences'], 'The interface\'s font, size and spacing, and the agent\'s rules.', ['Edit > Preferences'], '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2"/>', true],
  transform: ['Transform', ['transform'], ['object.transform-again', 'transform.move', 'transform.rotate', 'transform.reflect', 'transform.scale', 'transform.shear'], 'Moves, turns, mirrors, scales and slants by exact amounts.', ['Transform Again repeats the last one', 'Object > Transform'], '<rect x="4" y="11" width="9" height="9"/><path d="M8 4h12v12M20 4l-7 7M15 4h5v5"/>'],
  arrange: ['Arrange', ['structure'], ['object.front', 'object.forward', 'object.backward', 'object.back'], 'Brings objects forward and sends them back.', ['Object > Arrange'], '<rect x="4" y="4" width="10" height="10"/><rect x="10" y="10" width="10" height="10" class="solid"/>'],
  group: ['Group', ['structure'], ['object.group', 'object.ungroup', 'object.isolate'], 'Holds objects together as one.', ['Isolate Group works inside it', 'Object > Group, Ungroup'], '<rect x="3.5" y="3.5" width="17" height="17" stroke-dasharray="2 2"/><rect x="6.5" y="6.5" width="6" height="6" class="solid"/><circle cx="15" cy="15" r="3" class="solid"/>'],
  lock: ['Lock', ['commands'], ['object.lock', 'object.unlock-all'], 'Keeps objects from being picked or moved.', ['Object > Lock Selection, Unlock All'], '<rect x="5" y="11" width="14" height="9.5" rx="1"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>'],
  hide: ['Hide', ['commands'], ['object.hide', 'object.show-all'], 'Hides objects until they are shown again.', ['Object > Hide Selection, Show All'], '<path d="M3 12c4-6.5 14-6.5 18 0-4 6.5-14 6.5-18 0z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 20L20 4"/>'],
  expand: ['Expand', ['structure', 'commands'], ['object.expand'], 'Turns tracings, envelopes, repeats and blends into plain shapes.', ['Object > Expand'], '<rect x="8.5" y="8.5" width="7" height="7"/><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'],
  join: ['Join', ['paths'], ['object.join'], 'Joins the ends of open paths.', ['Object > Path > Join'], '<path d="M4 18c0-7 3-10 7-10M20 18c0-7-3-10-7-10"/><rect x="10" y="6" width="4" height="4" class="solid"/>'],
  offset: ['Offset Path', ['paths'], ['object.offset'], 'Makes a copy of a path further out or in.', ['Object > Path > Offset Path'], '<rect x="8" y="8" width="8" height="8"/><rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="2.5 2"/>'],
  'outline-stroke': ['Outline Stroke', ['paths', 'strokes', 'width'], ['object.outline-stroke'], 'Turns a line into a filled shape.', ['Object > Path > Outline Stroke'], '<path d="M4 16C7 5 13 5 20 11l-2.5 4C13 11 10 11 8 18z"/>'],
  blend: ['Blend', ['blend', 'structure'], ['object.blend-make', 'object.blend-release', 'object.blend-expand', 'object.blend-options'], 'Fills the space between objects with steps from one to the next.', ['Stays live', 'Object > Blend'], '<rect x="3" y="4" width="8" height="8" class="solid"/><circle cx="12" cy="13" r="4" class="grey"/><circle cx="17" cy="17" r="4"/>'],
  repeat: ['Repeat', ['repeat', 'structure'], ['object.repeat-radial', 'object.repeat-grid', 'object.repeat-mirror', 'object.repeat-release', 'object.repeat-expand', 'object.repeat-options'], 'Repeats artwork in a ring, a grid or a mirror.', ['Stays live', 'Object > Repeat'], '<circle cx="12" cy="5.5" r="2.5"/><circle cx="18" cy="12" r="2.5"/><circle cx="12" cy="18.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/>'],
  envelope: ['Envelope Distort', ['envelope', 'structure'], ['object.envelope-warp', 'object.envelope-mesh', 'object.envelope-top', 'object.envelope-release', 'object.envelope-expand', 'object.envelope-edit', 'object.envelope-reset-warp', 'object.envelope-reset-mesh'], 'Bends artwork to a warp, a mesh or another shape.', ['Stays live: Edit Contents changes what is inside', 'Object > Envelope Distort'], '<path d="M4 8c5-4 11-4 16 0v9c-5-4-11-4-16 0z"/><path d="M4 12.5c5-4 11-4 16 0M12 5v9"/>'],
  clip: ['Clipping Mask', ['structure'], ['object.clip', 'object.release-clip'], 'Shows artwork only inside the shape on top.', ['Object > Clipping Mask'], '<circle cx="12" cy="12" r="6" class="solid"/><rect x="4" y="4" width="16" height="16" stroke-dasharray="2 2"/>'],
  mask: ['Opacity Mask', ['structure'], ['object.mask', 'object.release-mask'], 'Fades artwork by the light and dark of the shape on top.', ['Object > Opacity Mask'], '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" class="solid"/>'],
  compound: ['Compound Path', ['structure'], ['object.compound', 'object.release-compound'], 'Makes paths one, with holes where they overlap.', ['Object > Compound Path'], '<circle cx="12" cy="12" r="8.5" class="grey"/><circle cx="12" cy="12" r="3.5" class="cut"/>'],
  outlines: ['Create Outlines', ['structure', 'type'], ['type.outlines'], 'Turns type into shapes.', ['Type > Create Outlines'], '<path d="M4 20L10 4h4l6 16h-4l-1.5-4h-5L8 20zM10.7 12.5h2.6L12 8.5z"/>'],
  'special-characters': ['Page Number Characters', ['commands', 'boards'], ['type.page-number', 'type.page-count'], 'Types a number that is always the page\'s own.', ['Type > Insert Special Character'], '<path d="M6 3h12v18H6z"/><path d="M10 8l-1 7M14.5 8l-1 7M8.5 10h7M8 13h7"/>'],
  sections: ['Numbering and Sections', ['boards'], ['pdf.section'], 'Starts page numbers again, or in another style, from any page.', ['Extensions > Print Pages'], '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 4.5l1.2-.7v4M3.8 11h2.4l-2.4 3h2.4M3.8 16.5h2.2l-1.2 1.5a1.2 1.2 0 1 1-1.2 1.5"/>'],
  zooming: ['Zoom and Fit', ['view'], ['view.zoom-in', 'view.zoom-out', 'view.fit', 'view.fit-all', 'view.actual'], 'Zooms in and out, and fits the artboards in the window.', ['View menu'], '<circle cx="10" cy="10" r="6"/><path d="M14.5 14.5l6 6M7.5 10h5M10 7.5v5"/>', true],
  outline: ['Outline View', ['render'], ['view.outline'], 'Shows artwork as thin lines.', ['View > Outline'], '<path d="M5 19L12 5l7 14z"/><path d="M8 13h8" stroke-dasharray="1.5 1.5"/>'],
  'smart-guides': ['Smart Guides', ['snap'], ['view.smart-guides'], 'Lines things up with each other as you drag.', ['View > Smart Guides'], '<rect x="4" y="5" width="6" height="6"/><rect x="14" y="5" width="6" height="6"/><path d="M2 14.5h20" stroke-dasharray="2 1.5"/><path d="M7 14.5v5M17 14.5v5"/>'],
  'page-guides': ['Page Guides', ['boards'], ['view.guides'], 'Shows the bleed and the margins of pages.', ['View > Page Guides'], '<rect x="4" y="3" width="16" height="18"/><rect x="7" y="6" width="10" height="12" stroke-dasharray="2 1.5"/>'],
  pause: ['Pause Processes', ['pause'], [], 'Holds everything going on until you resume it.', ['At the right of the menu bar', 'Stop All Processes when pausing hasn\'t helped'], '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 8.5v7M14.5 8.5v7" stroke-width="2.2"/>', true],
  loading: ['Loading Bar', ['loading', 'working'], [], 'Shows how far a long job has got.', ['Cancel stops it'], '<rect x="3" y="9" width="18" height="6" rx="3"/><rect x="3" y="9" width="11" height="6" rx="3" class="solid"/>', true],
  dialogs: ['Questions and Messages', ['dialog'], [], 'The windows that ask and tell you things.', [], '<rect x="3.5" y="5" width="17" height="13" rx="1.5"/><path d="M7 9h10M7 12h6M15 15h3"/>', true],
};

// Not parts: what the parts are built on.
export const GROUNDWORK = [
  'app', 'brand', 'doc', 'early-theme', 'house-style', 'markup', 'memory', 'modes', 'obstacles', 'ot-features', 'overlay-ink', 'plane', 'registry', 'reload', 'setting-rows', 'shades', 'tab-stops',
].map(J).concat(['common', 'cursors', 'index'].map(T));

const part = (id, kind, o) => ({ id, kind, commands: [], features: [], fixed: false, ...o });

export const PARTS = [
  ...Object.entries(TOOLS).map(([id, [file, description, features, more = {}]]) => part(`tool:${id}`, 'tool', {
    tool: id, description, features, fixed: !!more.fixed, commands: more.commands || [], files: [T(file), ...(more.files || [])],
  })),
  ...Object.entries(PANELS).map(([id, [files, commands, description, features]]) => part(`panel:${id}`, 'panel', { panel: id, commands, description, features, files: files.map(J) })),
  ...Object.entries(FUNCTIONS).map(([id, [name, files, commands, description, features, icon, fixed]]) => part(`function:${id}`, 'function', {
    name, commands, description, features, icon, fixed: !!fixed, files: files.map(J),
  })),
];
export const partOf = (id) => PARTS.find((p) => p.id === id) || null;

// Which parts are modded, from what the workspace has: replaced (the files
// under app/ it replaces) and noted (settings/parts.json: { <part id>: { files,
// fix } }, written when an agent takes a copy for a part). A replaced file that
// nobody noted a part for counts for every part that mainly lives in it.
// Returns a map: part id -> { files, fix }.
export function moddedParts(replaced = [], noted = {}, parts = PARTS) {
  const have = new Set(replaced), out = new Map(), claimed = new Set();
  for (const p of parts) {
    const n = noted[p.id];
    if (!n) continue;
    const files = (Array.isArray(n.files) ? n.files : []).filter((f) => have.has(f));
    if (!files.length) continue;
    files.forEach((f) => claimed.add(f));
    out.set(p.id, { files, fix: n.fix === true });
  }
  for (const f of have) {
    if (claimed.has(f)) continue;
    for (const p of parts) if (p.files[0] === f && !out.has(p.id)) out.set(p.id, { files: [f], fix: false });
  }
  return out;
}

// What going back to a part's original takes back: its replaced files, and the
// other modded parts that share one of them, which go back too.
export function backWith(id, modded) {
  const files = modded.get(id)?.files || [];
  return { files, others: [...modded].filter(([other, m]) => other !== id && m.files.some((f) => files.includes(f))).map(([other]) => other) };
}
