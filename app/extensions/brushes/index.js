// Brushes, as Illustrator's: the Brushes panel (Window > Brushes, F5), brush
// strokes drawn along paths (calligraphic, scatter, art, pattern, bristle and
// image), the
// Paintbrush tool (B) drawing with the current brush, and Object > Expand
// Appearance. brushes.js holds the brushes and their drawing, brush-geometry.js
// the pure geometry, panel.js the panel and its dialogs.

import { ed, changed, checkpoint, select, drawingLayer, insertObjects, flushChanges } from '/js/editor.js';
import { newPath, findObject } from '/js/doc.js';
import { fitCurve } from '/js/paths.js';
import { BRUSH_CURSOR } from '/js/tools/common.js';
import { cleanBrush, cleanBrushes, brushMarkup, brushArt, brushesReady, applyBrush, expandAppearance, brushList, brushable, forgetDrawings, KIND_NAMES } from './brushes.js';
import { mount, render, unmountAll, panelMenu, brushOptions, newBrush, currentBrush, setCurrent } from './panel.js';
import { openLibrary, closeLibraries } from './library.js';
import { brushesFromNative, brushFor } from './ai-brushes.js';

const ICON = '<path d="M20.5 3L12 13l-2-2L19 2.5zM9.5 12c-3-.5-5.5 1.5-5.5 4 0 1.5-1 2.5-2 3 4.5 1.5 9.5 0 9.5-5z"/>';
const TOOL_ICON = '<path class="solid" d="M20.5 3L12 13l-2-2L19 2.5zM9.5 12c-3-.5-5.5 1.5-5.5 4 0 1.5-1 2.5-2 3 4.5 1.5 9.5 0 9.5-5z"/>';

// The Paintbrush: a smoothed freehand path (the Pencil's fitting), stroked
// in the stroke colour (or the fill's, or black), with the current brush.
function paintbrush() {
  let stroke = null;
  return {
    cursor: BRUSH_CURSOR,
    down(p) {
      const layer = drawingLayer();
      stroke = layer ? { layer, pts: [p] } : null;
    },
    move(p) {
      if (!stroke) return;
      stroke.pts.push(p);
      ed.ui.previewD = `M${stroke.pts.map((q) => `${q.x} ${q.y}`).join('L')}`;
      changed('overlay');
    },
    up() {
      const s = stroke;
      this.deactivate();
      if (!s || !s.pts.some((q) => Math.hypot(q.sx - s.pts[0].sx, q.sy - s.pts[0].sy) >= 3)) return;
      const nodes = fitCurve(s.pts, false, 2.5 / ed.view.zoom);
      if (nodes.length < 2) return;
      const st = ed.style, color = st.stroke !== 'none' ? st.stroke : st.fill !== 'none' ? st.fill : '#000000';
      checkpoint();
      const o = newPath(nodes, false, { ...st, fill: 'none', stroke: color, strokeWidth: st.strokeWidth > 0 ? st.strokeWidth : 1 }, 'Path');
      const b = currentBrush();
      if (b) o.ext = { brush: b };
      insertObjects(s.layer, [o]);
      select([o.id]);
      changed();
    },
    deactivate() {
      stroke = null;
      ed.ui.previewD = null;
      changed('overlay');
    },
  };
}

// An .ai's brushes (art.native from the .ai reader, see ai-brushes.js): its
// brush definitions become the document's brushes (art.ext.brushes), and a
// brushed path whose brush is among them is put back as the path with that
// brush in place of the expanded artwork Illustrator stored.
function aiBrushes(art) {
  const native = art.native;
  if (!native?.plugins?.length) return;
  const { brushes } = brushesFromNative(native);
  const cleaned = new Map();
  for (const b of brushes) { const c = cleanBrush(b); if (c) cleaned.set(b, c); }
  let kept = 0;
  for (const bp of native.brushed || []) {
    const raw = brushFor(brushes, bp.brush), brush = raw && cleaned.get(raw);
    if (!brush || !bp.objects.length || bp.path.stroke === 'none') continue;
    const layer = art.layers.find((l) => l.objects.includes(bp.objects[0]));
    if (!layer) continue;
    const gone = new Set(bp.objects), at = layer.objects.indexOf(bp.objects[0]);
    layer.objects = layer.objects.filter((o, i) => i === at || !gone.has(o));
    layer.objects[at] = Object.assign(bp.path, { ext: { ...(bp.path.ext || {}), brush } });
    kept++;
  }
  if (cleaned.size) art.ext = { ...(art.ext || {}), brushes: [...cleaned.values()] };
  return kept;
}

// The agents' way in: list the brushes, put one on paths, take it off.
function brushesTool(names) {
  return {
    name: 'brushes',
    description: 'The Brushes panel. action "list" lists the brushes (name, id, kind) and which the selected paths use; "apply" puts a brush (by name or id) on paths\' strokes, drawn at the stroke\'s weight and colour; "remove" takes brush strokes off. ids: objects by short name (o12); the selection if left out. Object > Expand Appearance (run_command object.expand-appearance) makes brushed strokes plain artwork.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'apply', 'remove'] },
        brush: { type: 'string', description: 'The brush\'s name or id (apply).' },
        ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['action'],
    },
    kind: (input) => (input.action === 'list' ? 'read' : 'edit'),
    label: (input) => (input.action === 'list' ? 'List the brushes' : input.action === 'apply' ? `Brush ${input.ids?.join(', ') || 'selection'} with ${input.brush}` : `Remove brush strokes from ${input.ids?.join(', ') || 'selection'}`),
    run({ action = 'list', brush, ids } = {}) {
      const objs = ids?.length
        ? ids.map((n) => findObject(ed.doc, names.long(String(n)))?.obj || (() => { throw new Error(`There is no ${n}.`); })())
        : [...ed.selection].map((id) => findObject(ed.doc, id)?.obj).filter(Boolean);
      if (action === 'list') {
        const lines = brushList().map((b) => `- ${b.name} (id ${b.id}, ${KIND_NAMES[b.kind]})`);
        const using = objs.filter((o) => o.ext?.brush).map((o) => `${names.short(o.id, 'o')}: ${o.ext.brush.name}`);
        return [...lines, using.length ? `Selected brushed paths: ${using.join(', ')}` : 'No selected path has a brush.'].join('\n');
      }
      const paths = objs.filter(brushable);
      if (!paths.length) throw new Error('No paths to brush: give ids of paths (not type or pictures), or select some.');
      let b = null;
      if (action === 'apply') {
        const want = String(brush || '').toLowerCase();
        b = brushList().find((x) => x.id === brush) || brushList().find((x) => x.name.toLowerCase() === want);
        if (!b) throw new Error(`There is no brush "${brush}". The brushes: ${brushList().map((x) => x.name).join(', ')}.`);
        setCurrent(b.id);
      }
      applyBrush(b, paths);
      flushChanges();
      return `${action === 'apply' ? `Brushed with ${b.name}` : 'Took the brush strokes off'}: ${paths.map((o) => names.short(o.id, 'o')).join(', ')}.`;
    },
  };
}

export function activate(api) {
  api.css('brushes.css');
  // The brush on a path and the document's own brushes, cleaned from files.
  api.doc.extend('brush', cleanBrush);
  api.doc.extend('brushes', cleanBrushes);
  api.render.object('brush', brushMarkup, { art: brushArt });
  // Image brushes go to .ai as one picture each, drawn before the export.
  api.render.ready('image-brushes', brushesReady);

  api.panels.add({ id: 'brushes', name: 'Brushes', label: '&Brushes', icon: ICON, key: 'F5', group: 'swatches', mount, render, menu: panelMenu });
  api.tools.add({ id: 'paintbrush', name: 'Paintbrush Tool', shortcut: 'B', icon: TOOL_ICON, slot: 'pencil', handlers: paintbrush() });

  api.commands.add('brushes.remove-stroke', () => applyBrush(null), { label: 'Remove Brush Stroke' });
  api.commands.add('brushes.new', () => newBrush(), { label: 'New Brush…', dialog: true });
  api.commands.add('brushes.options', () => brushOptions(), { label: 'Brush Options…', dialog: true });
  api.commands.add('brushes.open-library', () => openLibrary(), { label: 'Other Library…', dialog: true });
  // Illustrator's data (in an .ai, or an EPS that carries it).
  api.formats.onRead('ai-brushes', (art) => { if (art.native) aiBrushes(art); });
  api.commands.add('object.expand-appearance', () => expandAppearance(), { label: 'Expand Appear&ance', menu: '&Object', after: 'object.expand' });

  api.agent.tool(brushesTool(api.agent.names));
  api.onDispose(() => { unmountAll(); forgetDrawings(); closeLibraries(); });
}
