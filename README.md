# Solipsis Pen

A desktop vector illustration editor (Electron). Its shortcuts and tool behaviour follow Adobe Illustrator.

The name (formerly Vecta) is set in `app/brand.json` and read from there everywhere else, so it can change again (see Naming in CLAUDE.md).

```
npm install
npm start
```

## What works now
| Tool | Key | Notes |
|---|---|---|
| Selection | V | Click/Shift-click/marquee. Drag to move (Shift constrains, Alt-drag duplicates). Handles scale (Shift proportional, Alt from centre). Drag just outside a corner to rotate (Shift snaps to 45°). Groups act as one; double-click a group to work inside it, Esc to leave. Double-click type to edit it |
| Direct Selection | A | Select and drag anchors and handles; smooth points stay smooth unless Alt is held. Click a segment to select it; drag a curved segment to bend it, a straight one to move it. Double-click an anchor to make it curved or straight. Delete removes anchors (the curve refits) or cuts out a selected segment |
| Pen | P | Click for a corner, drag for a curve (Alt-drag moves only the outgoing handle). Click the first point to close; click or drag the last point to reset its handle. Enter or Esc to finish. Over a selected path: click its outline to add an anchor, an anchor to delete it, an open end to continue it; Alt over an anchor or handle converts it. Hold Ctrl for Direct Selection |
| Curvature | Shift+~ | Click points and the path flows smoothly through them; Alt-click or double-click makes a corner. Click the first point to close, Esc or Enter to stop. On a selected path: drag points to reshape, click the outline to add a point, double-click a point to toggle smooth/corner, Delete removes a point, and clicking an open end continues the path. Ctrl-click selects |
| Add / Delete Anchor Point | + / − | Add keeps the shape; delete refits the curve to keep it close |
| Anchor Point | Shift+C | Click an anchor to make it curved or straight, drag from it to pull out smooth handles, drag a handle to move it on its own, drag a segment to bend it |
| Scissors | C | Click an outline or anchor to cut the path there |
| Type | T | Click for point type, drag a box for area type. Select letters to give them their own colour, font, size or tracking. Esc finishes |
| Line / Rectangle / Rounded Rectangle / Ellipse / Polygon / Star | \ / M / – / L / – / – | Shift for straight, square or circle, Alt for from-centre. Click to type exact sizes. Up/Down arrows change sides or points while dragging |
| Pencil | N | Draws freehand and fits a smooth curve |
| Rotate / Reflect / Scale / Shear | R / O / S / – | Click to set the origin, drag to transform (Shift constrains, Alt copies). Double-click the tool, or Object > Transform, for exact values |
| Gradient | G | Drag across the selection to place its gradient |
| Eyedropper | I | Click to copy a look onto the selection, Alt-click to give the selection's look away |
| Artboard | Shift+O | Drag an artboard to move it with its artwork (Alt copies), drag handles to resize, drag on empty canvas to add one, Delete removes it |
| Hand / Zoom | H (or hold Space) / Z | Wheel scrolls, Ctrl/Alt+wheel zooms |

- **Colour:** X switches between fill and stroke, Shift+X swaps them, D resets to defaults, / sets None, `,` a flat colour, `.` a gradient. Double-click a swatch to pick a colour.
- **Edit:** undo/redo (Ctrl+Z, Ctrl+Shift+Z), cut/copy/paste, Paste in Front/Back (Ctrl+F/B), arrow-key nudge (Shift for 10px).
- **Object:** arrange (Ctrl+[ ] and Ctrl+Shift+[ ]), group (Ctrl+G, Ctrl+Shift+G), Transform Again (Ctrl+D), join (Ctrl+J), Outline Stroke, Offset Path, Pathfinder, clipping mask (Ctrl+7), opacity mask, compound path (Ctrl+8), lock/unlock all (Ctrl+2, Ctrl+Alt+2), hide/show all (Ctrl+3, Ctrl+Alt+3).
- **Type:** Create Outlines (Ctrl+Shift+O). Any installed font, variable ones included.
- **View:** Outline (Ctrl+Y), Smart Guides (Ctrl+U), fit artboard (Ctrl+0), fit all (Ctrl+Alt+0), 100% (Ctrl+1), previous/next artboard (Shift+Page Up/Down).
- **Panels:** Properties (position, artboards, fill, stroke, gradient, type, align, Pathfinder). Layers (groups, rename by double-click, visibility, lock).

## Files
- **Saves** `.solp` (JSON; `.vecta` files from before the rename still open), and Adobe Illustrator `.ai` through Save As.
- **Opens and places** `.ai`, SVG, PDF, PNG, JPEG, GIF and WebP. Files also open through "Open with" in Explorer, each in a window of its own.
- **Exports** SVG, PNG and PDF, for one artboard or all of them.

Illustrator files are read from Illustrator's own data inside the `.ai`, so layers, groups, masks, live type, artboards and artwork off the artboards come back. It never writes over an `.ai` it didn't make, so the originals stay as they are. What doesn't come back:

- Gradient meshes are left out.
- Live effects and appearances with several fills or strokes open as the plain shapes they were expanded to.
- Symbols, brushes and patterns open as ordinary artwork.
- Type with tabs, stretched letters or uneven line spacing opens as one piece of type per line and style, and type on a path as separate pieces.
- A font that isn't installed is replaced. Install it and open the file again.
- Ink (CMYK) colours become screen colours.
- Guides are skipped.

## Licence
GNU General Public License, version 3 or later (`LICENSE`). The parts by other people are in `NOTICES.txt`.
