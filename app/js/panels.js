// The UI around the canvas: the toolbar and its colour well, the
// Properties panel (properties.js) and the panels in the dock (dock.js).
// renderPanels() runs after every change and draws only what is showing;
// each field skips itself while it has focus, so typing is never overwritten.

import { ed, changed, checkpoint } from './editor.js';
import { bindToolbar, renderToolbar } from './toolbar.js';
import { bindModes, renderModes } from './modes.js';
import {
  currentStyle, paintSwatch, flat, setStyle, defaultColors, swapColors, noneColor, solidColor, gradientColor, toggleWell,
} from './appearance.js';
import { plainHex } from './ink.js';
import { bindAssets, renderAssets } from './asset-export.js';
import { panelCommands } from './registry.js';
import { run } from './commands.js';
import { bindLayers, renderLayers, addLayer, deleteLayer, colorLayer } from './layers-panel.js';
import { mountColor, colorMenu } from './color-panel.js';
import { mountSwatches, swatchMenu } from './swatches.js';
import { mountStroke } from './stroke-panel.js';
import { mountGradient } from './gradient-panel.js';
import { mountAlign, mountPathfinder, mountTransparency } from './arrange-panels.js';
import { mountCharacter, mountParagraph } from './type-panels.js';
import { bindProperties, renderProperties } from './properties.js';
import { bindDock, refreshDock, isOpen, onPanel, setPanelMenu, showMenus, showForType } from './dock.js';
import { onBeginType } from './tools/type.js';
import { NAME } from './brand.js';

export { toggleWell, swapColors, defaultColors, noneColor, solidColor, gradientColor };

const $ = (id) => document.getElementById(id);

// Colour inputs fire 'input' continuously while the picker is open; the
// whole drag is one undo step.
function bindLiveColor(el, key) {
  let live = false;
  el.addEventListener('input', () => {
    if (!live && ed.selection.size) checkpoint();
    live = true;
    setStyle({ [key()]: plainHex(el.value, ed.doc) });
  });
  el.addEventListener('change', () => { live = false; });
}

// The dock's panels that are built here: name -> render(style).
const docked = {};

function mountDocked() {
  const body = (name) => document.querySelector(`.dock-panel[data-panel="${name}"] .dp-body`);
  docked.color = mountColor(body('color'), { primary: true });
  docked.swatches = mountSwatches(body('swatches'));
  docked.stroke = mountStroke(body('stroke'), { primary: true });
  docked.gradient = mountGradient(body('gradient'));
  docked.transparency = mountTransparency(body('transparency'), { primary: true });
  docked.align = mountAlign(body('align'));
  docked.pathfinder = mountPathfinder(body('pathfinder'));
  docked.character = mountCharacter(body('character'));
  docked.paragraph = mountParagraph(body('paragraph'));
  docked.layers = () => renderLayers();
  setPanelMenu('color', colorMenu);
  setPanelMenu('swatches', swatchMenu);
  setPanelMenu('layers', () => [['New Layer', addLayer], ['Delete Layer', ed.doc.layers.length > 1 ? deleteLayer : null], ['Layer Color…', colorLayer], ...panelCommands('layers').map(([label, id, on]) => [label, on ? () => run(id) : null])]);
  showMenus();
  // A panel that opens catches up at once.
  onPanel((name, on) => {
    if (!on) return;
    if (name === 'layers') renderLayers(true);
    else docked[name]?.(currentStyle());
  });
}

export function bindPanels() {
  bindToolbar();
  bindModes();

  // Colour well: click picks fill or stroke, double-click edits it.
  const picker = $('well-picker');
  for (const which of ['fill', 'stroke']) {
    const el = $(`well-${which}`);
    el.addEventListener('click', () => { ed.well = which; changed('style'); });
    el.addEventListener('dblclick', () => {
      ed.well = which;
      const c = flat(currentStyle()[which]);
      picker.value = c === 'none' ? '#000000' : c;
      picker.showPicker();
    });
  }
  bindLiveColor(picker, () => ed.well);
  $('well-default').addEventListener('click', defaultColors);
  $('well-swap').addEventListener('click', swapColors);
  $('well-none').addEventListener('click', noneColor);
  $('well-solid').addEventListener('click', solidColor);
  $('well-gradient').addEventListener('click', gradientColor);

  bindDock();
  onBeginType(showForType);
  bindProperties();
  mountDocked();
  bindLayers();
  bindAssets();
}

export function renderPanels() {
  renderToolbar();
  renderModes();

  const s = currentStyle();
  paintSwatch($('well-fill'), s.fill);
  paintSwatch($('well-stroke'), s.stroke);
  $('well-fill').classList.toggle('active', ed.well === 'fill');
  $('well-stroke').classList.toggle('active', ed.well === 'stroke');

  renderProperties(s);
  for (const [name, render] of Object.entries(docked)) if (isOpen(name)) render(s);
  renderAssets();
  refreshDock();

  const name = ed.filePath ? ed.filePath.split(/[\\/]/).pop() : ed.docName;
  document.title = `${name}${ed.dirty ? ' *' : ''} - ${NAME}`;
}
