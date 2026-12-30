// The Preflight panel (in the dock): what would go wrong in
// print, and how big the PDF will be. It looks again a moment after every
// change while it is showing.
//
// The checks: pictures with too little detail for their size (and those that
// will be scaled down), artwork that reaches the edge of the page but not the
// bleed, type too near the edge, hairline strokes, type that doesn't fit its
// shape, empty pages, and artwork left off the pages. Click a finding to go
// to the page and select what it is about.
//
// The sizes are real: each page is printed on its own with the export
// settings (pdf-export.js) and weighed, then the document as a whole, which
// is smaller than the sum where pages share pictures. Results are kept by
// what the page looks like, so only pages that changed are printed again.

import { gate } from '/js/halt.js';
import { ed, select } from '/js/editor.js';
import { isEditable, findObject, eachObject, PDF_QUALITY } from '/js/doc.js';
import { bounds } from '/js/geometry.js';
import { drawsPicture } from '/js/trace.js';
import { exportReady } from '/js/markup.js';
import { layoutOf } from '/js/type.js';
import { isOpen, onPanel } from '/js/dock.js';
import { pagesOf, parentsOf, placement, labels, boardTitle, isLeft, printable, goTo } from '/js/boards.js';
import {
  settingsOf, setSettings, factsOf, ppiOf, lightSheets, preparedFor, sheetKey, measure, sizeText, PRESETS, QUALITY_NAMES, exportPdfDialog,
} from '/ext/format-pdf/pdf-export.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const SAFE = 8.5;     // type nearer the edge than this (3 mm) may be trimmed
const HAIRLINE = 0.25;
const EPS = 0.3;
const round = (v) => Math.round(v * 10) / 10;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- the checks ----------

// Resolves [{ level: 'error' | 'warn' | 'info', board, text, ids }], in page order.
export async function inspect(doc = ed.doc) {
  const s = settingsOf(doc), out = [], place = placement(doc), bleed = doc.pdf?.bleed || 0;
  const add = (level, board, text, ids = []) => out.push({ level, board, text, ids });
  const pages = pagesOf(doc);
  if (new Set(pages.map((p) => `${round(p.width)}x${round(p.height)}`)).size > 1) add('info', null, 'The pages are not all the same size.');
  if (s.colour === 'cmyk') {
    const pics = [...eachObject(doc)].filter(([o, l]) => o.image && o.visible && l.visible).map(([o]) => o.id);
    if (pics.length) add('info', null, `${plural(pics.length, 'picture stays', 'pictures stay')} RGB in the CMYK PDF.`, pics);
  }
  if (doc.pdf) {
    const strays = place.strays.filter((u) => printable(u.b, doc) && u.layer.visible);
    if (strays.length) add('warn', null, `${plural(strays.length, 'object is', 'objects are')} off the pages, and won't be in the PDF.`, strays.flatMap((u) => u.objs.map((o) => o.id)));
  }
  for (const board of [...pages, ...(doc.pdf ? parentsOf(doc) : [])]) {
    const units = (place.by.get(board.id) || []).filter((u) => u.layer.visible);
    if (!units.length && !board.parent && !board.uses) add('info', board, 'The page is empty.');
    const L = board.x, T = board.y, R = L + board.width, B = T + board.height;
    const spine = doc.pdf?.facing && !board.parent ? (isLeft(doc, board) ? 'right' : 'left') : null;
    const short = [], edge = [];
    for (const u of units) {
      // How far past each edge the unit runs, where it reaches that edge at all.
      const b = u.b, past = { left: L - b.x, right: b.x + b.w - R, top: T - b.y, bottom: b.y + b.h - B };
      const across = { left: b.y + b.h > T && b.y < B, right: b.y + b.h > T && b.y < B, top: b.x + b.w > L && b.x < R, bottom: b.x + b.w > L && b.x < R };
      const reached = Object.keys(past).filter((k) => k !== spine && across[k] && past[k] >= -EPS);
      if (reached.length && !bleed) edge.push(u);
      else if (reached.some((k) => past[k] < bleed - EPS)) short.push(u);
      for (const o of u.objs) {
        if (!o.visible) continue;
        if (o.image && drawsPicture(o)) {
          try {
            const f = await factsOf(o.image.ref), m = o.image.m, ppi = Math.round(ppiOf(f, { w: Math.hypot(m[0], m[1]), h: Math.hypot(m[2], m[3]) }));
            if (ppi < 72) add('error', board, `A picture is only ${ppi} ppi at this size. It will look blocky.`, [o.id]);
            else if (ppi < Math.min(150, s.ppi)) add('warn', board, `A picture is ${ppi} ppi at this size. Print wants 150 or more.`, [o.id]);
            else if (s.downsample && ppi > s.above) add('info', board, `A picture is ${ppi} ppi. It goes into the PDF at ${s.ppi}.`, [o.id]);
          } catch {
            add('error', board, 'A picture cannot be read.', [o.id]);
          }
        }
        if (!o.clip && !o.mask && o.stroke !== 'none' && o.strokeWidth > 0 && o.strokeWidth < HAIRLINE) add('warn', board, `A ${Math.round(o.strokeWidth * 100) / 100} pt stroke is a hairline, and may not print.`, [o.id]);
        if (o.text) {
          const l = (o.text.area || o.text.h) && layoutOf(o), cut = l ? o.text.content.trimEnd().length - Math.max(0, ...l.lines.map((x) => x.end)) : 0;
          if (cut > 0) add('warn', board, `Type doesn't fit its box: ${plural(cut, 'character is', 'characters are')} cut off.`, [o.id]);
          const t = bounds(o);
          const gap = t ? Math.min(t.x - L, R - t.x - t.w, t.y - T, B - t.y - t.h) : SAFE;
          if (gap >= 0 && gap < SAFE - 0.05) add('warn', board, `Type is ${round(gap)} pt from the edge of the page. Keep ${SAFE} pt (3 mm) clear.`, [o.id]);
        }
      }
    }
    const ids = (list) => list.flatMap((u) => u.objs.map((o) => o.id));
    if (short.length) add('warn', board, `${plural(short.length, 'object reaches', 'objects reach')} the edge of the page but not the bleed (${round(bleed)} pt).`, ids(short));
    if (edge.length) add('info', board, `${plural(edge.length, 'object runs', 'objects run')} to the edge of the page, and the document has no bleed.`, ids(edge));
  }
  return out;
}

// ---------- the panel ----------

const weighed = new Map();   // sheet key -> bytes
let timer = 0, run = 0, found = [];

function showIssues(doc) {
  const names = labels(doc), n = (level) => found.filter((i) => i.level === level).length;
  const errors = n('error'), warns = n('warn');
  $('pf-status').className = errors ? 'error' : warns ? 'warn' : 'ok';
  $('pf-status').textContent = errors || warns
    ? [errors && plural(errors, 'error'), warns && plural(warns, 'warning')].filter(Boolean).join(', ')
    : 'No problems found';
  $('pf-issues').innerHTML = found.map((i, k) => `<li class="${i.level}" data-issue="${k}"><b>${i.board ? esc(boardTitle(doc, i.board, names)) : 'Document'}</b> ${esc(i.text)}</li>`).join('');
}

function showSizes(rows, total) {
  const most = Math.max(1, ...rows.map((r) => r.bytes || 0));
  $('pf-pages').innerHTML = rows.map((r) => `<div class="pf-row" data-board="${r.board.id}"><span>${esc(r.name)}</span><i><u style="width:${r.bytes ? Math.max(2, Math.round((r.bytes / most) * 100)) : 0}%"></u></i><span>${r.bytes ? sizeText(r.bytes) : '…'}</span></div>`).join('');
  $('pf-total').textContent = total ? sizeText(total) : 'measuring…';
  if (total) stale(false);
}

// Sizes on show that may no longer be right are dimmed until they are.
const stale = (on) => {
  $('preflight-panel').classList.toggle('stale', on);
  $('pf-busy').hidden = !on;
};

async function look(mine) {
  const doc = ed.doc, s = settingsOf(doc);
  // Sizes are measured with the tracings drawn, as the PDF will have them.
  await exportReady(doc);
  if (mine !== run) return;
  found = await inspect(doc);
  if (mine !== run) return;
  showIssues(doc);
  // Each page on its own, then all of them together.
  const names = labels(doc), sheets = lightSheets(doc, { ...s, spreads: false }), pics = await preparedFor(doc, sheets, s);
  if (mine !== run) return;
  const rows = sheets.map((sh) => ({ board: sh.pages[0], name: doc.pdf ? names.get(sh.pages[0].id) : String(doc.artboards.indexOf(sh.pages[0]) + 1), key: sheetKey(sh, pics) }));
  for (const r of rows) r.bytes = weighed.get(r.key) || 0;
  const all = `all:${rows.map((r) => r.key).join('|')}`;
  showSizes(rows, weighed.get(all));
  for (const [i, r] of rows.entries()) {
    if (r.bytes) continue;
    await gate();
    if (mine !== run) return;
    r.bytes = await measure([sheets[i]], pics);
    if (mine !== run) return;
    weighed.set(r.key, r.bytes);
    showSizes(rows, 0);
  }
  if (!weighed.has(all)) {
    const bytes = rows.length === 1 ? rows[0].bytes : await measure(sheets, pics);
    if (mine !== run) return;
    weighed.set(all, bytes);
  }
  if (weighed.size > 2000) for (const k of [...weighed.keys()].slice(0, 1000)) weighed.delete(k);
  showSizes(rows, weighed.get(all));
}

function showSettings() {
  const s = settingsOf();
  if (document.activeElement !== $('pf-ppi')) $('pf-ppi').value = s.ppi;
  $('pf-preset').value = PRESETS[s.preset] ? s.preset : 'custom';
  $('pf-down').checked = s.downsample;
  $('pf-ppi').disabled = !s.downsample;
  $('pf-quality').value = s.quality;
  $('pf-note').textContent = `Colour is ${s.colour === 'cmyk' ? 'CMYK' : 'RGB'}.${ed.doc.pdf ? ` Bleed ${round(ed.doc.pdf.bleed)} pt.` : ''}`;
}

export function renderPreflight(kinds) {
  if (!isOpen('preflight')) return;
  showSettings();
  if (kinds && !kinds.has('doc') && !kinds.has('style')) return;
  clearTimeout(timer);
  const mine = ++run;
  stale(true);
  timer = setTimeout(() => look(mine).catch((err) => {
    console.error(err);
    if (mine !== run) return;
    $('pf-total').textContent = '';
    stale(false);
  }), kinds ? 600 : 0);
}

const BODY = `<div id="preflight-panel">
  <div id="pf-status"></div>
  <div id="pf-busy" class="busy-bar" hidden></div>
  <ul id="pf-issues"></ul>
  <div id="pf-sizes">
    <div class="pf-row pf-total"><span>File size</span><span id="pf-total"></span></div>
    <div id="pf-pages"></div>
  </div>
  <div id="pf-settings">
    <div class="prop-row"><span>Preset</span><select id="pf-preset" aria-label="PDF preset"></select></div>
    <div class="prop-row"><label class="check" title="Make pictures with more detail than this smaller"><input type="checkbox" id="pf-down"> Downsample to</label><input type="number" id="pf-ppi" min="20" max="2400" step="1"><span class="unit">ppi</span></div>
    <div class="prop-row"><span>Quality</span><select id="pf-quality" aria-label="Picture quality"></select></div>
  </div>
  <div class="asset-foot"><span id="pf-note">Colour is RGB.</span><button class="small" id="pf-export">Export PDF…</button></div>
</div>`;

// The dock tells every panel opening or closing; this hears it once, however
// often the panel is made.
let listening = false;

// Builds the panel in its flyout (dock.js).
export function mount(body) {
  body.innerHTML = BODY;
  if (!listening) {
    listening = true;
    onPanel((name, on) => { if (name !== 'preflight') return; if (on) renderPreflight(null); else run++; });
  }
  $('pf-preset').innerHTML = `${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join('')}<option value="custom">Custom</option>`;
  $('pf-quality').innerHTML = PDF_QUALITY.map((q) => `<option value="${q}">${QUALITY_NAMES[q]}</option>`).join('');
  $('pf-preset').addEventListener('change', (e) => { if (PRESETS[e.target.value]) setSettings({ preset: e.target.value }); });
  $('pf-down').addEventListener('change', (e) => setSettings({ downsample: e.target.checked }));
  $('pf-ppi').addEventListener('change', (e) => {
    const ppi = Math.min(2400, Math.max(20, Math.round(Number(e.target.value) || 300)));
    setSettings({ ppi, above: Math.round(ppi * 1.5) });
  });
  $('pf-ppi').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('pf-quality').addEventListener('change', (e) => setSettings({ quality: e.target.value }));
  $('pf-export').addEventListener('click', () => exportPdfDialog());
  $('pf-issues').addEventListener('click', (e) => {
    const issue = found[e.target.closest('[data-issue]')?.dataset.issue];
    if (!issue) return;
    const board = issue.board && ed.doc.artboards.find((b) => b.id === issue.board.id);
    if (board) goTo(board);
    select(issue.ids.filter((id) => { const f = findObject(ed.doc, id); return f && isEditable(f.obj, f.layer); }));
  });
  $('pf-pages').addEventListener('click', (e) => {
    const board = ed.doc.artboards.find((b) => b.id === e.target.closest('[data-board]')?.dataset.board);
    if (board) goTo(board);
  });
}
