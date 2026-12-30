# Vecta to-do

What VectorCraft 0.26 has that Vecta lacks, from the comparison of 2026-12-20, with the size of
each job.

Sizes, measured against things already built in Vecta:

- **S**: about Rotate View or the Flare tool
- **M**: about the Width tool or the Asset Export panel
- **L**: about Image Trace
- **XL**: about Page Layout mode as a whole, or the .ai reader

Suggested order: 1, 2, 3, 6, 8a, 8b, 4, 5, 7, the rest of 8.

## 1. Curvature tool steadiness (S): done 2026-12-20

Moving one anchor 1 pt moved Vecta's path up to 2.96 pt; VectorCraft's moves at most 1.15 pt.
It was no jump but a steep, smooth response: fitting handle lengths to a nearly zero curvature is
ill-conditioned. The fit's slack in `curveLengths()` went from 0.01 to 0.03 of the chord: the
worst nudge is now 1.85 pt, a long segment turning with its end, which is geometry rather than
the fit. The match to Illustrator is unchanged (0.59 pt average; VectorCraft 1.45 pt). The nudge
limit in `test/curvature.mjs` went from 4 pt to 2.2 pt.

## 2. Repeat: radial, grid, mirror (S–M): done 2026-12-20, except on-canvas handles

Object > Repeat > Radial, Grid, Mirror, Release, Expand and Repeat Options…; Object > Expand
expands a repeat too. Live: editing the source updates the copies. `repeat.js` holds it: a group
whose look has `repeat: { kind, … }`, an unpainted "Repeat Guide" path as its first member
(centre, axis or grid steps, so transforms carry it), and the copies drawn at render time as the
source's markup under an SVG transform. Clicking a copy picks the repeat; `.ai` gets the copies
as real paths. Tried in the app: make, release, expand, undo/redo, outline mode, SVG and .ai
export, save and reopen, bad values in a file, the options dialog.

- Still to do: on-canvas handles for count, radius and spacing (Illustrator's widgets), drawn
  with `ed.ui.touch`. Until then, Repeat Options… changes them.

## 3. Envelope Distort: warp, mesh, top object (M): done 2026-12-20

Object > Envelope Distort > Make with Warp… (Alt+Shift+Ctrl+W, live preview), Make with Mesh…
(Alt+Ctrl+M), Make with Top Object (Alt+Ctrl+C), Release, Expand (Object > Expand too), Edit
Contents, Reset with Warp…, Reset with Mesh…. `envelope.js` holds it; the contents stay as they
were and are drawn distorted, type stays live (outlined on Expand and in `.ai`). The Mesh tool
drags an envelope's mesh points. Guides of repeats and envelopes no longer count as art
(`isArt`), so painting a selected repeat or envelope paints its contents, not the guide.
`test/envelope.mjs` checks the mappings. Tried in the app: all commands, undo, preview and
Cancel, the Mesh tool, live type in a top-object envelope, SVG and .ai export, save and reopen.

Left for later:
- The warp formulas are written from Illustrator's style names and pictures, not measured
  against Illustrator. Comparing them needs Illustrator with nothing unsaved open.
- Direct Selection can't move envelope mesh points or a top-object outline yet (the Mesh tool
  can move mesh points). For a top object: Release, edit, Make again.
- Envelope Options (fidelity, distort gradients/patterns) isn't there: gradients and pictures
  only get the distortion's local straight-line part, strokes keep their width.
- A repeat or blend inside an envelope bends its source, but its copies or steps are made from
  the bent source rather than bent themselves.

## 4. Brushes: art, pattern, scatter, bristle (L): done 2026-12-21, except Bristle

The shipped extension `app/extensions/brushes`. Window > Brushes (F5): [Basic] and a default set
(two calligraphic, two art, two scatter, two pattern) plus the document's own; click puts a brush
on the selected paths' strokes, double-click or the footer opens Brush Options…, New Brush… makes
one from selected artwork, Duplicate, Delete, Remove Brush Stroke, and a pattern brush's tiles
from the selection (panel menu). Calligraphic (angle, roundness, size, a filled outline), Art
(bent along the path, stretched or in proportion, width %, flip along/across), Scatter (size,
spacing, scatter and rotation, fixed or random from a seed, relative to path or page), Pattern
(side, outer/inner corner, start and end tiles; stretch or add space to fit). Colorization None or
Tints. Everything scales with the stroke weight. The Paintbrush (B) draws a smoothed path with the
current brush. Object > Expand Appearance makes brush strokes plain artwork (a group named after
the path). SVG, PNG, PDF and print draw them through the same renderer; `.ai` gets them expanded.
Agents: the `brushes` tool. Without the extension a brushed path is its ordinary stroke and keeps
its brush. Tried in the app: every default brush, the panel, Brush Options, the Paintbrush, Expand
Appearance and undo, .ai native data, the extension off, the agent tool, render time while dragging.
`test/brushes.mjs` checks the geometry.

Brush libraries and Illustrator's brushes (2026-12-21): Open Brush Library > Other Library… (our
documents and .ai, a floating library panel), and an opened .ai's brushes go into the document, its
brushed paths kept as brushed paths. Read from Illustrator's own libraries: all 25 shipped files
convert (bristle and image brushes left out). Not verified against Illustrator: scatter "rotation
relative to" (taken from the first number), pattern tile order (side, inner, outer, end, start, read
from the artwork) and corner tile orientation (turned half round), art brush direction (ignored),
whether stretch flag 0 means Scale Proportionately, colorization kinds beyond None/Tints.

Left for later:
- Bristle brush; image brushes; clipping inside brush art; Window > Brush Libraries menu listing
  Illustrator's libraries; brushes from placed .ai files into the Brushes panel; a test fixture
  excerpt from a real library file (test/brushes.mjs covers guides and proportional only).
- Illustrator's other options: Art brush "Stretch Between Guides" and overlap, Pattern "Auto-
  Between/Slice/Centered" corners made for you (here a missing corner tile bends the side tiles
  round), Calligraphic angle/roundness/size variation (random, pressure), Colorization Tints and
  Shades and Hue Shift, the Paintbrush's options (fidelity, Edit Selected Paths), brush libraries.
- Brush Options asks nothing when paths use the brush: they all change (Illustrator asks Apply to
  Strokes or Leave Strokes).
- Selection bounds ignore how far a brush stroke reaches beyond the path.
- Not compared against Illustrator's drawing of the same brushes.

## 5. Variables and data merge (M): done 2026-12-21, except Graph Data

The shipped extension `app/extensions/variables`. Window > Variables as Illustrator's: Text
String, Visibility and Linked File variables; Make Dynamic (type or picture), Make Visibility
Dynamic, Unbind, New, Delete and Variable Options; data sets captured, updated, renamed, deleted
and stepped through with the arrows, each change one undo step; Select Bound Object(s). Import
Data Sets reads a CSV (header row = variable names, `@` a picture column, `#` visibility) or
Illustrator's XML; Export Data Sets as CSV; Export Data Sets… writes a PNG or PDF per data set,
or one PDF of them all, named by number, data set name or a text variable. `doc.ext.variables`
and `doc.ext.datasets`, replaced and never mutated; bindings to objects that are gone are
dropped on load. Agents have the `variables` tool. `test/variables.mjs`. Tried in Solipsis: a
3-row CSV with text, visibility and pictures (relative paths), stepping, undo/redo, reload, PNG
and PDF batch export, CSV export, the agent tool, save and reopen.

Left for later:
- Graph Data variables (bound to a graph's data).
- Linked File values that are web addresses aren't fetched (the page's CSP allows none).
- A replaced picture is fitted in proportion into its frame; Illustrator's placement options
  (keep the transform, fill, file dimensions) aren't offered.
- Illustrator's XML import is written from its format, not tried on a file Illustrator wrote;
  there is no XML export (Export Variable Library).
- The data set menu isn't an editable combo box: Rename Data Set… is in the panel menu.

## 6. Printing (M): done 2026-12-20

File > Print… (Ctrl+P) as Illustrator's dialog:
- printer, copies, collate and reverse order;
- all artboards, a range, or Ignore Artboards (all the artwork as one); skip blank artboards;
- media size (Letter, Legal, Tabloid, A3 to A5, B4, B5, custom), auto-rotate, visible or all layers;
- placement by reference point plus X/Y; Do Not Scale, Fit to Page, Custom Scale, or Tile Full
  Pages with overlap;
- trim marks, registration marks, colour bars and page information; bleed (a page layout's own
  or typed); colour or greyscale;
- print presets, a live preview you can drag the artwork in, Done (keep the settings without
  printing), and System Dialog… for the driver's own settings.

The Print Tiling tool and View > Print Tiling show the sheets on the active artboard; dragging
moves them. `print-layout.js` (pure, `test/print.mjs`) and `print.js`. The default paper follows
the system's region (A4 here; Letter in the US and Canada).

Tried in the app: the dialog and preview, presets, Done and Cancel, the tool and its undo, save
and reopen, a page layout with page numbers, and a real two-artboard print to the "Adobe PDF"
printer (both pages right, marks, bleed clip, landscape turned).

Found and fixed on the way: several sheets in one HTML page shared ids, so every sheet used the
first sheet's clip. Export PDF had the same bug: with crop marks on, pages after the first came
out blank.

Then the printer's own papers and margins, from a C helper (`native/printinfo.c`, GDI on
Windows, CUPS elsewhere): the Media Size list is the printer's, layout keeps to where it can
print, Tile Imageable Areas is there, and the preview and canvas show the printable area dashed.
Checked against the Canon here (A4: 9.6 pt sides, 8.4 top, 14.28 bottom), from the dev app and
from the packaged one (`npm run dist` puts it in `resources/native`). Not yet seen on paper.

Not done:
- The CUPS half of `printinfo.c` is written but hasn't been compiled: it needs a Linux machine
  (Omarchy) with the CUPS headers.
- Separations and Illustrator's Output and Graphics panels: the printer gets composite RGB.
- System Dialog… hasn't been clicked through, as it opens Windows' own dialog.

## 7. Appearance panel, Graphic Styles and live effects (XL)

The biggest change on this list: it changes how every object is stored. Vecta has one `fill` and
one `stroke` per object, read in about 40 files: `markup.js`, `export-ai.js`, `import-ai.js`,
`ink.js`, `strokes.js`, `width.js`, the type runs, `pdf-export.js`, swatches, panels,
`claude-tools.js` and more. Vecta has no Effect menu at all yet.

Build it in stages, each usable on its own:

1. Several fills and strokes per object, each with its own opacity and blending. Keep `fill` and
   `stroke` as the top items so old files and old code keep working while the rest moves over.
2. The Appearance panel.
3. Graphic Styles: saved appearances, small once stage 1 exists.
4. Live effects one by one, most used first: Drop Shadow, Gaussian Blur, Outer and Inner Glow,
   Feather, Offset Path, Roughen, Zig Zag, Transform. SVG filters draw some of them; others need
   geometry.
5. `.ai` export writes them expanded until Illustrator's native effect data is worked out.

## 8. More file formats

Each is its own job, cheapest first.

- **8a. EPS (S–M): done 2026-12-21.** The shipped extension `format-eps`. An EPS Illustrator made opens
  from its native data through `import-ai.js`; any other opens as its preview (TIFF in the DOS EPS
  header, or EPSI), sized to its `%%BoundingBox`. File > Export > EPS writes the native data with an
  EPSF-3.0 header, the artboard as bounding box, and a TIFF preview. Still open: a real PostScript
  drawing in the file (printers and other programs draw only the preview), and EPS from Illustrator
  itself, which hasn't been tried.
- **8b. PSD (S, then M): done 2026-12-21.** The shipped extension `format-psd`, with its own reader
  and writer. Open brings each pixel layer in as a picture in a layer of its own (groups as
  "Group / Layer", opacity, blend mode, hidden layers hidden, layer masks applied); type, smart object
  and shape layers come in as their pixels, and what can't be drawn (adjustment layers, effects,
  vector masks, clipping masks) is named, with Photoshop's flattened picture as a hidden layer on
  top. Place brings the flattened picture. File > Export > PSD writes each layer as a Photoshop
  layer at the artboard's size, plus the flattened picture. Still open: a PSD Solipsis wrote hasn't
  been opened in Photoshop; effects, adjustments, vector masks and clipping aren't drawn live; type
  layers aren't live type; CMYK is converted without a colour profile; a document's layers aren't
  exported as Photoshop groups.
- **8c. DXF (M): done 2026-12-21.** The shipped extension `format-dxf`, with its own reader and
  writer. Open and Place read ASCII DXF: the units, layers (colours, off and frozen as hidden),
  lines, polylines with bulges, circles, arcs, ellipses, splines (exact up to degree 3), type as
  point type, solids, hatches, blocks with inserts and arrays (a group each) and dimensions, in
  points with one artboard fitting the drawing. File > Export > DXF writes AutoCAD 2000 DXF: a
  layer per layer, curves as exact splines or flattened polylines, fills as solid hatches, true
  colour with the nearest ACI, type as outlines; pictures are left out with a message. Still open:
  binary DXF; a DXF Solipsis wrote hasn't been opened in AutoCAD or another CAD program; type comes
  in as Arial whatever its style says, and goes out as outlines, never TEXT; linetypes (dashes),
  lineweights on export, 3D extrusions other than straight up or down, and patterned hatches
  (filled see-through) aren't drawn; repeats and envelopes export as their source; no real
  drawing from another program has been tried, since none was on the machine.
- **8d. EMF/WMF (M).** A record parser for Windows metafiles.
- **8e. DWG (L).** Binary and proprietary. The usual library (LibreDWG) is C, so it would need
  WebAssembly.
- **8f. CorelDRAW (L–XL).** Undocumented. libcdr (MPL, C++) could go to WebAssembly.
- **8g. Affinity (XL).** Undocumented binary, and it changes between Affinity versions.

## Not compared yet

- Image Trace against VectorCraft: started on 2026-12-20, not finished.
- Opening a real Illustrator file in both apps, the one test that would settle the `.ai`
  question.
