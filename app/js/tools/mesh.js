// Mesh tool (U). Click a filled path to turn it into a gradient mesh
// with a mesh point there in the current fill colour; each further click adds
// a point, and the lines through it. Shift-click adds one without changing
// the colours. Click a point to pick it: choosing a fill colour then colours
// that point, and it can be dragged. Alt-click a point to take its lines out.
// With an envelope made with a mesh selected (envelope.js), its mesh points
// show instead, and dragging one bends the envelope.

import { ed, changed, checkpoint, select, selectedObjects, onChange, flash } from '../editor.js';
import { findObject, isLive } from '../doc.js';
import { bounds, node } from '../geometry.js';
import { newMesh, locate, addColumn, addRow, removeLines, meshLines, pointAt, isColour } from '../mesh.js';
import { envelopeOf, guideOf, isGuide as isEnvelopeGuide, outlineD, editing, hiddenByEnvelope } from '../envelope.js';
import { movedEnough, editableObjects, selectCursor } from './common.js';
import { nearScreen, HIT } from './pathedit.js';

let picked = null;   // the mesh point picked: { id, i, j, fill }
let grab = null;
let bendAt = -1;     // the envelope mesh point picked: its index in the guide's nodes

const meshObject = () => selectedObjects().find((o) => o.mesh) || null;
const startColour = (o) => (isColour(o.fill) ? o.fill : typeof o.fill === 'object' ? o.fill.stops[0][1] : '#ffffff');

// The selected envelope made with a mesh: { g, spec, guide }, or null.
function envelopeMesh() {
  for (const o of selectedObjects()) {
    for (const g of o.groups || []) {
      const spec = envelopeOf(g);
      if (spec?.kind !== 'mesh' || editing.has(g)) continue;
      const guide = guideOf(ed.doc, g);
      if (guide && isEnvelopeGuide(guide, spec)) return { g, spec, guide };
    }
  }
  return null;
}

function show() {
  const o = ed.tool === 'mesh' ? meshObject() : null;
  const env = ed.tool === 'mesh' && !o ? envelopeMesh() : null;
  if (env) {
    if (bendAt >= env.guide.nodes.length) bendAt = -1;
    ed.ui.touch = { d: outlineD(env.spec, env.guide), grips: env.guide.nodes.slice(3).map((p, k) => ({ x: p.x, y: p.y, round: true, sel: k + 3 === bendAt })) };
    changed('overlay');
    return;
  }
  bendAt = -1;
  if (picked && (!o || o.id !== picked.id || picked.i > o.mesh.cols || picked.j > o.mesh.rows)) picked = null;
  ed.ui.touch = o && {
    d: meshLines(o.mesh),
    grips: o.mesh.pts.map((p, k) => ({ x: p.x, y: p.y, round: true, sel: !!picked && k === picked.j * (o.mesh.cols + 1) + picked.i })),
  };
  changed('overlay');
}

// Sets one point of obj's mesh. The mesh is replaced, not changed, so the
// undo history keeps the old one.
function setPoint(obj, i, j, patch) {
  const k = j * (obj.mesh.cols + 1) + i;
  obj.mesh = { ...obj.mesh, pts: obj.mesh.pts.map((p, n) => (n === k ? { ...p, ...patch } : p)) };
}

function pick(obj, i, j) {
  picked = { id: obj.id, i, j, fill: obj.fill };
}

export const meshTool = {
  cursor: selectCursor('mesh'),

  down(p) {
    grab = null;
    let obj = meshObject();
    // A mesh point of the selected envelope.
    const env = !obj && envelopeMesh();
    if (env) {
      const k = env.guide.nodes.findIndex((q, i) => i >= 3 && nearScreen(p, q.x, q.y, HIT + 1));
      if (k >= 0) {
        bendAt = k;
        grab = { start: p, from: { ...env.guide.nodes[k] }, moved: false, bend: true };
        show();
        return;
      }
    }
    // A mesh point of the selected mesh.
    const k = obj ? obj.mesh.pts.findIndex((q) => nearScreen(p, q.x, q.y, HIT + 1)) : -1;
    if (k >= 0) {
      const i = k % (obj.mesh.cols + 1), j = Math.floor(k / (obj.mesh.cols + 1));
      if (p.alt) {
        if ((i === 0 || i === obj.mesh.cols) && (j === 0 || j === obj.mesh.rows)) { flash('The corner points of a mesh stay.'); return; }
        checkpoint();
        obj.mesh = removeLines(obj.mesh, i, j);
        picked = null;
        changed();
        show();
        return;
      }
      pick(obj, i, j);
      grab = { start: p, from: { ...obj.mesh.pts[k] }, moved: false };
      show();
      return;
    }
    // Somewhere on a path: add a point there, making the path a mesh first.
    const under = p.id ? findObject(ed.doc, p.id)?.obj : null;
    const target = under && editableObjects().includes(under) ? under : null;
    if (target && hiddenByEnvelope(target)) {
      const mesh = target.groups.some((g) => envelopeOf(g)?.kind === 'mesh');
      flash(mesh ? 'Drag the envelope\u2019s mesh points to bend it.' : 'Choose Reset with Mesh to give this envelope mesh points.');
      return;
    }
    if (!target || isLive(target) || target.image || target.clip || !target.closed) {
      if (target || !obj) flash('Click a closed, filled path to make it a mesh.');
      return;
    }
    obj = target;
    checkpoint();
    if (!obj.mesh) {
      const c = startColour(obj);
      obj.mesh = newMesh(bounds(obj), c);
      obj.fill = c;
    }
    select([obj.id]);
    const at = locate(obj.mesh, p.x, p.y);
    if (!at) { changed(); show(); return; }
    // On a line already there only the line across it is added.
    const near = (v) => (v < 0.04 ? 0 : v > 0.96 ? 1 : -1);
    let i = at.i + 1, j = at.j + 1;
    if (near(at.s) < 0) obj.mesh = addColumn(obj.mesh, at.i, at.s); else i = at.i + near(at.s);
    if (near(at.t) < 0) obj.mesh = addRow(obj.mesh, at.j, at.t); else j = at.j + near(at.t);
    if (!p.shift && isColour(ed.style.fill)) setPoint(obj, i, j, { c: ed.style.fill.toLowerCase() });
    pick(obj, i, j);
    changed();
    show();
  },

  move(p) {
    if (grab?.bend) {
      const env = envelopeMesh();
      if (!env) { grab = null; return; }
      if (!grab.moved) {
        if (!movedEnough(p, grab.start)) return;
        grab.moved = true;
        checkpoint();
      }
      const n = node(grab.from.x + p.x - grab.start.x, grab.from.y + p.y - grab.start.y);
      env.guide.nodes = env.guide.nodes.map((q, i) => (i === bendAt ? n : q));
      changed();
      show();
      return;
    }
    if (!grab || !picked) return;
    const obj = findObject(ed.doc, picked.id)?.obj;
    if (!obj?.mesh) { grab = null; return; }
    if (!grab.moved) {
      if (!movedEnough(p, grab.start)) return;
      grab.moved = true;
      checkpoint();
    }
    setPoint(obj, picked.i, picked.j, { x: grab.from.x + p.x - grab.start.x, y: grab.from.y + p.y - grab.start.y });
    changed();
    show();
  },

  up() { grab = null; },
  hover() {},
  activate() { picked = null; bendAt = -1; show(); },

  deactivate() {
    picked = grab = null;
    bendAt = -1;
    ed.ui.touch = null;
    changed('overlay');
  },
};

// A fill colour chosen while a mesh point is picked colours that point; the
// overlay follows the selection and undo.
onChange((kinds) => {
  if (ed.tool !== 'mesh') return;
  const obj = picked && findObject(ed.doc, picked.id)?.obj;
  if (obj?.mesh && picked.i <= obj.mesh.cols && picked.j <= obj.mesh.rows && isColour(obj.fill) && obj.fill !== picked.fill) {
    picked.fill = obj.fill;
    if (pointAt(obj.mesh, picked.i, picked.j).c !== obj.fill.toLowerCase()) {
      setPoint(obj, picked.i, picked.j, { c: obj.fill.toLowerCase() });
      changed();
    }
  }
  if (!kinds || kinds.has('doc') || kinds.has('selection')) {
    const o = meshObject(), env = !o && envelopeMesh();
    const d = o ? meshLines(o.mesh) : env ? outlineD(env.spec, env.guide) : null;
    if ((ed.ui.touch?.d ?? null) !== d || (picked && !obj)) show();
  }
});
