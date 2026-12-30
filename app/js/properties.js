// The Properties panel, as Illustrator's: a line naming what is
// selected, then the sections that suit it (Transform, Appearance, Character,
// Paragraph, Align, Pathfinder, Image Trace), then Quick Actions, the
// commands Illustrator offers for it. With nothing selected it shows the
// Document section; with the Artboard tool, the artboard's own settings.
//
// X and Y report the chosen reference point of the selection's bounds
// (counted from the active artboard), and typed values move or resize about
// it. The Fill and Stroke swatches open a flyout of Swatches and Color Mixer;
// the words Stroke and Opacity open the Stroke and Transparency panels.

import { ed, changed, checkpoint, selectedObjects, selectionBounds, selectedUnits } from './editor.js';
import { activeBoard, groupLooks } from './doc.js';
import { isFrame, frameHeight, resizeFrame } from './type.js';
import { transformNow, translate, scaleAbout, rotateAbout } from './geometry.js';
import { chooseTool } from './toolbar.js';
import { addBoard, duplicateBoard, deleteBoard, stepBoard, activateBoard } from './artboards.js';
import { fitArtboard } from './view.js';
import { boardsShown, boardTitle, labels, modeOf } from './boards.js';
import { popup } from './popup.js';
import { run } from './commands.js';
import { currentStyle, paintSwatch } from './appearance.js';
import { mountColor } from './color-panel.js';
import { mountSwatches } from './swatches.js';
import { mountStroke, bindWeight } from './stroke-panel.js';
import { mountAlign, mountPathfinder, mountTransparency, bindOpacity, opacitySlider } from './arrange-panels.js';
import { mountCharacter, mountParagraph } from './type-panels.js';
import { referencePoint, setReferencePoint } from './dock.js';
import { $, setField, bindNumber, round, icon16, showing } from './fields.js';
import { commandOff, panelOff, toolOff } from './library-state.js';
import { sections, tools as toolRegistry, commands as commandRegistry, offeredCommands } from './registry.js';
import { mark, onReview } from './review.js';

// ---------- what is selected ----------

const KIND_NAMES = {
  none: 'No Selection', path: 'Path', compound: 'Compound Path', group: 'Group', clip: 'Clip Group', type: 'Type',
  image: 'Image', tracing: 'Image Tracing', mesh: 'Mesh', mixed: 'Mixed Objects', artboard: 'Artboard',
};

const objKind = (o) => (o.text ? 'type' : o.image ? (o.trace ? 'tracing' : 'image') : o.mesh ? 'mesh' : o.subs?.length > 1 ? 'compound' : 'path');

// { kind, count, label }: what the Properties panel is about.
export function selectionKind() {
  if (ed.tool === 'artboard') return { kind: 'artboard', count: 1, label: modeOf()?.boardWord || 'Artboard' };
  const objs = selectedObjects();
  if (!objs.length) return { kind: 'none', count: 0, label: KIND_NAMES.none };
  // Anchors picked with Direct Selection (or another anchor tool).
  const anchors = [...ed.anchors.values()].reduce((n, s) => n + s.size, 0);
  if (anchors && ed.tool !== 'select') return { kind: 'path', anchors, count: objs.length, label: anchors === 1 ? 'Anchor Point' : 'Anchor Points' };
  const { groups, objs: loose } = selectedUnits(), kinds = new Set();
  for (const g of groups) {
    const clip = objs.some((o) => o.clip && o.groups?.[o.groups.length - 1] === g);
    kinds.add(clip ? 'clip' : 'group');
  }
  for (const o of loose) kinds.add(objKind(o));
  const count = groups.length + loose.length, kind = kinds.size === 1 ? [...kinds][0] : 'mixed';
  const look = groups.length === 1 && !loose.length && groupLooks.get(groups[0])?.name;
  return { kind, count, label: kind === 'group' && look && count === 1 ? look : KIND_NAMES[kind] };
}

// ---------- the reference point and Transform ----------

let linked = false;   // W and H keep their proportion

const refOffset = () => { const i = referencePoint(); return [(i % 3) / 2, Math.floor(i / 3) / 2]; };
const refOf = (b) => { const [fx, fy] = refOffset(); return [b.x + b.w * fx, b.y + b.h * fy]; };

function transformSelection(fn) {
  checkpoint();
  for (const o of selectedObjects()) transformNow(o, fn);
  changed();
}

// A lone text box takes the size itself: its letters keep theirs.
function resizeSelection(fn, tall) {
  const [o, more] = selectedObjects();
  if (more || !isFrame(o)) { transformSelection(fn); return; }
  const from = o.text, height = frameHeight(o);
  checkpoint();
  if (!resizeFrame(o, from, height, fn, tall)) transformNow(o, fn);
  changed();
}

function setBounds(key, v) {
  const b = selectionBounds();
  if (!b) return;
  const board = activeBoard(ed.doc), [rx, ry] = refOf(b);
  if (key === 'x') return transformSelection(translate(v + board.x - rx, 0));
  if (key === 'y') return transformSelection(translate(0, v + board.y - ry));
  if (key === 'w') {
    if (!b.w || v <= 0) return;
    const k = v / b.w;
    return resizeSelection(scaleAbout(rx, ry, k, linked ? k : 1), linked);
  }
  if (!b.h || v <= 0) return;
  const k = v / b.h;
  resizeSelection(scaleAbout(rx, ry, linked ? k : 1, k), true);
}

// Rotates by the typed angle (counter-clockwise, as Illustrator) about the reference point.
function rotateBy(degrees) {
  const b = selectionBounds();
  if (!b || !degrees) return;
  transformSelection(rotateAbout(...refOf(b), (-degrees * Math.PI) / 180));
}

function flip(h) {
  const b = selectionBounds();
  if (b) transformSelection(scaleAbout(...refOf(b), h ? -1 : 1, h ? 1 : -1));
}

const ANGLES = [180, 135, 90, 45, 0, -45, -90, -135, -180];

function bindTransform() {
  $('p-ref').innerHTML = Array.from({ length: 9 }, (_, i) => `<button data-ref="${i}" title="Reference point"></button>`).join('');
  $('p-ref').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ref]');
    if (b) { setReferencePoint(Number(b.dataset.ref)); changed('selection'); }
  });
  for (const k of ['x', 'y', 'w', 'h']) bindNumber(`p-${k}`, (v) => setBounds(k, v));
  $('p-link').addEventListener('click', () => { linked = !linked; changed('selection'); });
  bindNumber('p-rot', rotateBy);
  $('p-rot-drop').addEventListener('click', (e) => {
    const r = $('p-rot').getBoundingClientRect();
    void e;
    popup(r.left, r.bottom + 2, ANGLES.map((a) => [`${a}°`, () => rotateBy(a)]));
  });
  $('p-flip-h').addEventListener('click', () => flip(true));
  $('p-flip-v').addEventListener('click', () => flip(false));
  $('p-tf-more').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    popup(r.left, r.bottom + 2, [
      ['Move…', () => run('transform.move')], ['Rotate…', () => run('transform.rotate')], ['Reflect…', () => run('transform.reflect')],
      ['Scale…', () => run('transform.scale')], ['Shear…', () => run('transform.shear')], null, ['Transform Again', () => run('object.transform-again')],
    ]);
  });
}

function renderTransform(b) {
  const board = activeBoard(ed.doc), [rx, ry] = refOf(b);
  setField($('p-x'), round(rx - board.x));
  setField($('p-y'), round(ry - board.y));
  setField($('p-w'), round(b.w));
  setField($('p-h'), round(b.h));
  setField($('p-rot'), '0°');
  for (const btn of $('p-ref').children) btn.classList.toggle('active', Number(btn.dataset.ref) === referencePoint());
  $('p-link').classList.toggle('active', linked);
  $('p-link').title = linked ? 'Constrain Width and Height Proportions: on' : 'Constrain Width and Height Proportions';
}

// ---------- flyouts from the panel ----------
// One at a time. It closes on a click outside it, on Esc, or when its button
// is pressed again, and is drawn again after each change while open.

let pop = null;   // { el, anchor, render }

export function closePopover() {
  if (!pop) return;
  pop.el.remove();
  window.removeEventListener('pointerdown', pop.away, true);
  window.removeEventListener('keydown', pop.key, true);
  pop = null;
}

function openPopover(anchor, cls, build) {
  const again = pop?.anchor === anchor;
  closePopover();
  if (again) return;
  const el = document.createElement('div');
  el.className = `popover ${cls}`;
  document.body.append(el);
  const away = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target) && !e.target.closest?.('.flyout.menu')) closePopover(); };
  const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.flyout.menu')) { e.stopPropagation(); closePopover(); } };
  pop = { el, anchor, away, key, render: build(el) };
  pop.render?.(currentStyle());
  placePopover();
  setTimeout(() => {
    if (pop?.el !== el) return;
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key, true);
  });
}

// Below its button, inside the Properties panel's width where it fits, and inside the window.
function placePopover() {
  if (!pop) return;
  const a = pop.anchor.getBoundingClientRect(), p = $('panels').getBoundingClientRect(), r = pop.el.getBoundingClientRect();
  const left = Math.max(4, Math.min(p.right - r.width - 8, a.left - 4, window.innerWidth - r.width - 4));
  let top = a.bottom + 4;
  if (top + r.height > window.innerHeight - 4) top = Math.max(4, a.top - r.height - 4 > 4 ? a.top - r.height - 4 : window.innerHeight - r.height - 4);
  pop.el.style.left = `${left}px`;
  pop.el.style.top = `${top}px`;
}

export function renderPopover(s) {
  if (!pop) return;
  if (!pop.anchor.isConnected || !showing(pop.anchor)) { closePopover(); return; }
  pop.render?.(s);
  placePopover();
}

let paintTab = 'swatches';   // the Fill/Stroke flyout's last tab

// The Fill or Stroke flyout: Swatches and Color Mixer, for that paint.
function paintPopover(which) {
  ed.well = which;
  changed('style');
  openPopover($(`p-${which}`), 'paint-pop', (el) => {
    el.innerHTML = `<div class="pp-tabs">
      <button data-pt="swatches" title="Swatches">${icon16('<rect x="2" y="3" width="12" height="10"/><path d="M2 8h12M6 3v10M10 3v10"/>')}</button>
      <button data-pt="mixer" title="Color Mixer">${icon16('<path d="M2 5h12M2 11h12"/><path d="M5 3.5v3M10.5 9.5v3" stroke-width="2.4"/>')}</button>
      <span class="pp-name">${which === 'fill' ? 'Fill' : 'Stroke'}</span></div><div class="pp-body"></div>`;
    const body = el.querySelector('.pp-body');
    let render = null;
    const show = (tab) => {
      paintTab = tab;
      for (const b of el.querySelectorAll('[data-pt]')) b.classList.toggle('active', b.dataset.pt === tab);
      body.replaceChildren();
      const root = document.createElement('div');
      body.append(root);
      render = tab === 'swatches' ? mountSwatches(root, { footer: true }) : mountColor(root, { proxy: false });
      render(currentStyle());
      placePopover();
    };
    for (const b of el.querySelectorAll('[data-pt]')) b.addEventListener('click', () => show(b.dataset.pt));
    show(paintTab);
    return (s) => { ed.well = which; render?.(s); };
  });
}

function strokePopover() {
  openPopover($('p-stroke-link'), 'panel-pop', (el) => {
    el.innerHTML = '<div class="pop-title">Stroke</div><div class="pop-body"></div>';
    return mountStroke(el.querySelector('.pop-body'));
  });
}

function transparencyPopover() {
  openPopover($('p-op-link'), 'panel-pop', (el) => {
    el.innerHTML = '<div class="pop-title">Transparency</div><div class="pop-body"></div>';
    return mountTransparency(el.querySelector('.pop-body'));
  });
}

// ---------- Appearance ----------

function bindAppearance() {
  $('p-fill').addEventListener('click', () => paintPopover('fill'));
  $('p-stroke').addEventListener('click', () => paintPopover('stroke'));
  $('p-stroke-link').addEventListener('click', strokePopover);
  $('p-op-link').addEventListener('click', transparencyPopover);
  bindWeight($('p-sw'), $('p-sw-up'), $('p-sw-down'), $('p-sw-drop'));
  bindOpacity($('p-op'));
  $('p-op-slider').addEventListener('click', (e) => opacitySlider(e.currentTarget));
}

function renderAppearance(s) {
  paintSwatch($('p-fill'), s.fill);
  paintSwatch($('p-stroke'), s.stroke);
  $('p-fill').classList.toggle('active', ed.well === 'fill');
  $('p-stroke').classList.toggle('active', ed.well === 'stroke');
  setField($('p-sw'), `${round(s.strokeWidth)} pt`);
  setField($('p-op'), `${Math.round(s.opacity * 100)}%`);
  const none = !ed.selection.size;
  $('p-op').disabled = $('p-op-slider').disabled = $('p-op-link').disabled = none;
}

// ---------- artboards ----------

function setArtboard(key, v) {
  const board = activeBoard(ed.doc);
  if (board[key] === v || (/width|height/.test(key) && !(v >= 1)) || v === '') return;
  checkpoint();
  activeBoard(ed.doc)[key] = v;
  changed();
}

const goBoard = (fn) => { fn(); fitArtboard(); };

function bindArtboards() {
  bindNumber('p-ax', (v) => setArtboard('x', v));
  bindNumber('p-ay', (v) => setArtboard('y', v));
  bindNumber('p-aw', (v) => setArtboard('width', v));
  bindNumber('p-ah', (v) => setArtboard('height', v));
  $('p-aname').addEventListener('change', (e) => { setArtboard('name', e.target.value.trim()); changed('selection'); });
  $('p-aname').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('ab-new').addEventListener('click', () => addBoard());
  $('ab-copy').addEventListener('click', duplicateBoard);
  $('ab-delete').addEventListener('click', deleteBoard);
  // The status bar's chooser, and the Document section's.
  for (const [prev, next, pick] of [['board-prev', 'board-next', 'board-pick'], ['pd-prev', 'pd-next', 'pd-board']]) {
    $(prev).addEventListener('click', () => goBoard(() => stepBoard(-1)));
    $(next).addEventListener('click', () => goBoard(() => stepBoard(1)));
    $(pick).addEventListener('change', (e) => { goBoard(() => activateBoard(e.target.value)); e.target.blur(); });
  }
  $('pd-edit').addEventListener('click', () => chooseTool('artboard'));
  $('pd-smart').addEventListener('click', () => { run('view.smart-guides'); changed('selection'); });
  $('pd-guides').addEventListener('click', () => run('view.guides'));
}

function renderArtboards() {
  const artboards = boardsShown(), board = activeBoard(ed.doc), mode = modeOf();
  $('status-boards').hidden = artboards.length < 2;
  $('ab-delete').disabled = artboards.length < 2;
  // A page layout's pages go by their numbers, and lay themselves out.
  const names = mode ? labels() : null, titles = artboards.map((b) => boardTitle(ed.doc, b, names));
  const key = artboards.map((b, i) => b.id + titles[i]).join('|');
  for (const pick of [$('board-pick'), $('pd-board')]) {
    if (pick.dataset.key !== key) {
      pick.replaceChildren(...artboards.map((b, i) => new Option(titles[i], b.id)));
      pick.dataset.key = key;
    }
    pick.value = board.id;
  }
  const placed = !!mode?.placesBoards;
  $('artboard-group').querySelector('h3').textContent = mode?.boardKind?.(board) || 'Artboards';
  $('p-aname').closest('.prop-row').hidden = placed;
  $('p-ax').disabled = $('p-ay').disabled = placed;
  setField($('p-aname'), board.name);
  setField($('p-ax'), round(board.x));
  setField($('p-ay'), round(board.y));
  setField($('p-aw'), round(board.width));
  setField($('p-ah'), round(board.height));
  $('pd-board-label').textContent = `${mode?.boardWord || 'Artboard'}:`;
  $('pd-edit').hidden = placed || !toolRegistry.has('artboard') || toolOff('artboard');
  $('pd-smart').classList.toggle('active', ed.snap !== false);
  $('pd-guides').hidden = !mode?.guides;
  $('pd-guides').classList.toggle('active', ed.guides !== false);
}

// ---------- Quick Actions ----------

const arrangeMenu = (btn) => {
  const r = btn.getBoundingClientRect();
  popup(r.left, r.bottom + 2, [
    ['Bring to Front', () => run('object.front')], ['Bring Forward', () => run('object.forward')],
    ['Send Backward', () => run('object.backward')], ['Send to Back', () => run('object.back')],
  ]);
};

// [label, command id or function(button)]; a third item true makes it span both columns.
function quickActions(sel) {
  if (sel.kind === 'artboard') return builtInActions(sel);
  // Commands an extension offers for the selection now come first.
  return [...offeredCommands().map(([label, id]) => [label, id, true]), ...builtInActions(sel)];
}
function builtInActions({ kind, count }) {
  const arrange = ['Arrange', arrangeMenu];
  if (kind === 'artboard') return [['New', () => addBoard()], ['Duplicate', duplicateBoard], ['Exit', () => chooseTool('select')]];
  // A document mode may offer its own, before Preferences.
  if (kind === 'none') return [...(modeOf()?.quickActions || []), ['Preferences', 'edit.preferences']];
  if (count > 1) return [['Group', 'object.group'], arrange];
  return {
    path: [['Offset Path', 'object.offset'], arrange],
    mesh: [arrange],
    compound: [['Release', 'object.release-compound'], arrange],
    group: [['Ungroup', 'object.ungroup'], ['Isolate Group', 'object.isolate'], arrange],
    clip: [['Release Mask', 'object.release-clip'], ['Isolate Group', 'object.isolate'], arrange],
    type: [['Create Outlines', 'type.outlines'], arrange],
    image: [arrange],
    tracing: [['Expand', 'trace.expand'], arrange],
    mixed: [['Group', 'object.group'], arrange],
  }[kind] || [arrange];
}

let quickKey = '';
function renderQuick(sel) {
  // A command that has gone with its extension isn't offered.
  const list = quickActions(sel).filter(([, act]) => typeof act !== 'string' || (commandRegistry.has(act) && !commandOff(act)));
  const key = JSON.stringify([list.map(([label]) => label), sel.kind]);
  if (key === quickKey) return;
  quickKey = key;
  const box = $('quick-actions');
  const wide = list.filter(([, , span]) => span).length;
  box.replaceChildren(...list.map(([label, act, span], i) => {
    const b = document.createElement('button');
    b.className = 'small';
    b.textContent = label;
    b.dataset.quick = label;
    // An odd one out at the end takes the whole row.
    if (span || (i === list.length - 1 && (list.length - wide) % 2)) b.classList.add('span');
    b.addEventListener('click', () => (typeof act === 'string' ? run(act) : act(b)));
    return b;
  }));
}

// ---------- the panel ----------

let renderCharacter, renderParagraph, renderAlign, renderPathfinder;

export function bindProperties() {
  bindTransform();
  bindAppearance();
  bindArtboards();
  renderCharacter = mountCharacter($('ps-character'), { primary: true });
  renderParagraph = mountParagraph($('ps-paragraph'));
  renderAlign = mountAlign($('ps-align'), { compact: true });
  renderPathfinder = mountPathfinder($('ps-pathfinder'), { compact: true });
  syncSections();
  onReview(() => { for (const [id, el] of sectionEls) mark(el, sections.ownerOf(id)); });
  sections.onChange(() => queueMicrotask(() => { syncSections(); changed('selection'); }));
  // "…" under Align and Pathfinder shows their other buttons, as in Illustrator.
  for (const b of document.querySelectorAll('#panels [data-more]')) {
    b.addEventListener('click', () => {
      const more = $(b.dataset.more).querySelector('[data-k="more"]');
      more.hidden = !more.hidden;
      b.classList.toggle('open', !more.hidden);
    });
  }
}

// ---------- sections from extensions ----------
// Each is { title, when(kind, objects), mount(body), render?(kind, objects) }
// in the sections registry, shown above Quick Actions while when() says so.

const sectionEls = new Map();   // id -> the section element
const sectionEsc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function syncSections() {
  for (const [id, el] of sectionEls) if (!sections.has(id)) { el.remove(); sectionEls.delete(id); }
  for (const [id, sec] of sections.entries()) {
    if (sectionEls.has(id)) continue;
    const el = document.createElement('div');
    el.className = 'psec';
    el.dataset.section = id;
    el.hidden = true;
    el.innerHTML = `<h3>${sectionEsc(sec.title || id)}</h3><div class="psec-body"></div>`;
    $('quick-group').before(el);
    sectionEls.set(id, el);
    mark(el, sections.ownerOf(id));
    try { sec.mount?.(el.querySelector('.psec-body')); } catch (err) { console.error(`The ${id} section failed to start:`, err); }
  }
}
function renderSections(kind, objs) {
  for (const [id, el] of sectionEls) {
    const sec = sections.get(id);
    let show = false;
    try { show = !!sec.when?.(kind, objs); } catch { show = false; }
    el.hidden = !show;
    if (show) { try { sec.render?.(kind, objs); } catch (err) { console.error(`The ${id} section failed to draw:`, err); } }
  }
}

const DRAWING = /^(select|direct|group-select|wand|lasso|artboard|hand|zoom|rotate-view|slice|slice-select|print-tiling)$/;

export function renderProperties(s) {
  const sel = selectionKind(), b = selectionBounds(), objs = selectedObjects();
  $('props-kind').textContent = sel.label;
  const artboardTool = sel.kind === 'artboard', none = sel.kind === 'none';
  const typing = !artboardTool && (objs.some((o) => o.text) || /type$/.test(ed.tool));
  $('artboard-group').hidden = !(artboardTool || (none && modeOf()));
  $('document-group').hidden = !none;
  $('transform-group').hidden = !b || artboardTool;
  $('appearance-group').hidden = artboardTool || (none && DRAWING.test(ed.tool) && !typing);
  $('type-group').hidden = $('para-group').hidden = !typing;
  $('arrange-group').hidden = !objs.length || artboardTool || panelOff('align');
  $('pathfinder-group').hidden = objs.length < 2 || artboardTool || panelOff('pathfinder');
  if (b && !artboardTool) renderTransform(b);
  if (!$('appearance-group').hidden) renderAppearance(s);
  if (typing) { renderCharacter(); renderParagraph(); }
  if (!$('arrange-group').hidden) renderAlign();
  if (!$('pathfinder-group').hidden) renderPathfinder();
  renderArtboards();
  renderSections(sel.kind, objs);
  renderQuick(sel);
  renderPopover(s);
}
