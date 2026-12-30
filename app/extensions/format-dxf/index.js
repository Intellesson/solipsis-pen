// DXF: opens and places AutoCAD drawings, and exports artboards as DXF.
//
// Opening and placing: an ASCII DXF's model space, read by dxf-file.js, as
// paths (strokes in the entity's or layer's colour, a hairline unless the
// drawing gives a lineweight; SOLID and HATCH filled), point type for TEXT
// and MTEXT, and a group per INSERT named after its block. Each DXF layer
// with artwork becomes a layer; off and frozen ones come in hidden. One
// artboard fits the drawing, in points from its units ($INSUNITS).
// Exporting: AutoCAD 2000 (AC1015) ASCII DXF of each board's artwork, a DXF
// layer per layer (hidden ones off), in the unit chosen, y up from the
// board's bottom-left. Curves go as exact SPLINEs or flattened LWPOLYLINEs,
// fills as SOLID hatches, type as its outlines, tracings as their shapes;
// pictures are left out, and the user is told.

import { readDxf, writeDxf } from './dxf-file.js';
import { newPath, groupLooks, uid, isArt, DEFAULT_STYLE } from '/js/doc.js';
import { subpaths, pointDots } from '/js/geometry.js';
import { typeStyle } from '/js/type.js';
import { exportReady, exportArt } from '/js/markup.js';
import { ask, notify } from '/js/dialog.js';
import { ed } from '/js/editor.js';
import { pagesOf, modeOf, artOf } from '/js/boards.js';
import { boardField, boardsFor, exportBoards, exporting } from '/js/formats.js';
import { expandedPaths } from '/js/trace.js';

// ---------- opening ----------

async function readDxfArt(bytes, { name }) {
  const file = String(name).split(/[\\/]/).pop();
  const art = readDxf(bytes, { name: file });
  const ids = new Map();
  const groupId = (key) => {
    if (!ids.has(key)) { const id = uid(); ids.set(key, id); groupLooks.set(id, { name: art.groups.get(key) || 'Block' }); }
    return ids.get(key);
  };
  const objectOf = (it) => {
    const style = { ...DEFAULT_STYLE, fill: it.fill, stroke: it.stroke, strokeWidth: it.strokeWidth, cap: 'round', join: 'round' };
    const o = newPath(it.nodes, it.closed, style, it.name);
    if (it.text) {
      o.text = { ...typeStyle, content: it.text.content, size: Math.max(0.1, it.text.size), align: it.text.align, leading: 0, tracking: 0, w: 0, m: it.text.m, glyphs: [] };
    }
    if (it.subs) o.subs = it.subs;
    if (it.rule) o.rule = it.rule;
    if (it.opacity != null) o.opacity = it.opacity;
    if (it.visible === false) o.visible = false;
    if (it.groups?.length) o.groups = it.groups.map(groupId);
    return o;
  };
  return {
    width: art.width, height: art.height, warnings: art.warnings,
    layers: art.layers.map((l) => ({ name: l.name, visible: l.visible, objects: l.items.map(objectOf) })),
  };
}

const sniff = (head, ext) => ext === 'dxf' || head.startsWith('AutoCAD Binary DXF')
  || /^(\s*999\r?\n[^\n]*\n)*\s*0\r?\n\s*SECTION\r?\n\s*2\r?\n\s*(HEADER|CLASSES|TABLES|BLOCKS|ENTITIES)\s*\r?\n/.test(head);

// ---------- exporting ----------

const paint = (p) => (!p || p === 'none' ? null : typeof p === 'string' ? p : p.stops?.[0]?.[1] || null);
const itemOf = (o) => ({ subpaths: subpaths(o).map((s) => ({ nodes: s.nodes, closed: s.closed })), stroke: paint(o.stroke), fill: paint(o.fill) });

async function exportDxf() {
  const v = await ask('Export as DXF', [
    ...boardField(),
    { key: 'units', label: 'Units', value: '4', options: [['4', 'Millimetres'], ['5', 'Centimetres'], ['1', 'Inches'], ['0', 'Points (Unitless)']] },
    { key: 'curves', label: 'Curves', value: 'spline', options: [['spline', 'Splines'], ['polyline', 'Polylines']] },
    { key: 'tolerance', label: 'Polyline Tolerance (pt)', value: 0.1, min: 0.001, max: 10 },
    { key: 'fills', label: 'Fills', value: 'hatch', options: [['hatch', 'Solid Hatches'], ['none', 'None']] },
  ]);
  if (!v) return;
  const doc = ed.doc;
  await exporting('dxf', () => exportReady(doc));
  const { of, pictures } = dxfFrom(doc, v);
  await exportBoards('dxf', boardsFor(v), of);
  if (pictures.size) notify(`${pictures.size === 1 ? 'A picture was' : `${pictures.size} pictures were`} left out: DXF has no place for pictures.`);
}

// of(board): an artboard as DXF text, for what else needs one (laser-own-software);
// await exportReady(doc) first. pictures: the ones left out, by id.
export function dxfFrom(doc, v = {}) {
  // As for .ai and EPS: a mode's own layout flattened to artboards (pages
  // first), and the export layers (automatic page numbers) as artwork.
  const art = exportArt(modeOf(doc)?.flatten?.(doc) || doc, doc);
  const pages = pagesOf(doc), pictures = new Set();
  const itemsOf = (o) => {
    if (o.visible === false || !isArt(o)) return [];
    if (o.trace) return expandedPaths(o).filter(Boolean).map(itemOf);
    if (o.image) { pictures.add(o.id); return []; }
    // Single points go out as the dots they show (writeDxf passes them by).
    const dots = pointDots(o);
    return o.nodes?.length ? [itemOf(o), ...(dots.length ? [{ subpaths: dots, stroke: null, fill: paint(o.stroke) }] : [])] : [];
  };
  const of = async (board) => {
    const own = art.artboards[pages.indexOf(board)] || board;
    // One board takes everything; several, each its own artwork.
    const only = pages.length > 1 ? new Set(artOf(own, art).map((o) => o.id)) : null;
    const layers = art.layers.map((l) => ({
      name: l.name, hidden: l.visible === false,
      items: l.objects.filter((o) => !only || only.has(o.id)).flatMap(itemsOf),
    }));
    return writeDxf(layers, { board: own, units: Number(v.units ?? 4), curves: v.curves || 'spline', tolerance: Math.max(0.001, v.tolerance || 0.1), hatch: v.fills === 'hatch' });
  };
  return { of, pictures };
}

export function activate(api) {
  api.formats.add({
    id: 'dxf', name: 'AutoCAD DXF', exts: ['dxf'], order: 16,
    open: { priority: 12, sniff, read: readDxfArt },
    export: { label: 'D&XF…', order: 18, run: exportDxf },
  });
}
