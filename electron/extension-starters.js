// What New Extension starts with here (extension-code.js): kinds, what each does
// and its code. People learn from these, so they are short, use only the api and
// the app's own exports, and work as they are (test/extension-code.mjs).

// Names go into the code as strings; & marks a menu's shortcut letter.
const q = (s) => JSON.stringify(s).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
const label = (s) => q(s.replace(/&/g, '&&').replace(/\//g, '-'));

const CODE = {
  command: (id, name) => `import { insertObjects, drawingLayer, select } from '/js/editor.js';
import { newPath } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { viewCenter } from '/js/view.js';

export function activate(api) {
  const { ed, checkpoint, changed } = api.editor;

  // Draws a square in the middle of what is in view.
  function run() {
    const layer = drawingLayer();
    if (!layer) return;               // it is locked or hidden
    const { x, y } = viewCenter();

    checkpoint();                     // before any change, so it can be undone
    const square = newPath(rectNodes(x - 50, y - 50, 100, 100), true, ed.style, 'Square');
    insertObjects(layer, [square]);
    select([square.id]);
    changed();                        // after it, so it is drawn
  }

  api.commands.add(${q(`${id}.run`)}, run, { label: ${label(name)}, menu: 'E&xtensions' });
}
`,
  tool: (id, name) => `import { insertObjects, drawingLayer, select } from '/js/editor.js';
import { newPath } from '/js/doc.js';
import { ellipseNodes } from '/js/geometry.js';

export function activate(api) {
  const { ed, checkpoint, changed } = api.editor;
  let start = null;

  api.tools.add({
    id: ${q(id)},
    name: ${q(name)},
    icon: '<circle cx="12" cy="12" r="7"/>',
    handlers: {
      cursor: 'crosshair',
      // p.x and p.y are where the pointer is on the canvas, in points.
      down(p) { start = { x: p.x, y: p.y }; },
      move() {},
      // Draws a circle as large as the drag, or a small one for a click.
      up(p) {
        const layer = start && drawingLayer();
        if (!layer) return;
        const r = Math.hypot(p.x - start.x, p.y - start.y) || 10;

        checkpoint();                 // before any change, so it can be undone
        const circle = newPath(ellipseNodes(start.x, start.y, r, r), true, ed.style, 'Circle');
        insertObjects(layer, [circle]);
        select([circle.id]);
        changed();                    // after it, so it is drawn
        start = null;
      },
    },
  });
}
`,
  panel: (id, name) => `import { insertObjects, drawingLayer, select } from '/js/editor.js';
import { newPath } from '/js/doc.js';
import { rectNodes } from '/js/geometry.js';
import { viewCenter } from '/js/view.js';

export function activate(api) {
  const { ed, checkpoint, changed } = api.editor;

  // Settings only have to be listed: they are drawn and remembered for you.
  // Read one with settings.values.size.
  const settings = api.settings([
    { key: 'size', label: 'Size', kind: 'range', value: 100, min: 10, max: 500 },
    { key: 'color', label: 'Color', kind: 'color', value: '#5b8cff' },
  ]);

  function draw() {
    const layer = drawingLayer();
    if (!layer) return;               // it is locked or hidden
    const { x, y } = viewCenter(), { size, color } = settings.values;

    checkpoint();                     // before any change, so it can be undone
    const square = newPath(rectNodes(x - size / 2, y - size / 2, size, size), true, { ...ed.style, fill: color }, 'Square');
    insertObjects(layer, [square]);
    select([square.id]);
    changed();                        // after it, so it is drawn
  }

  api.panels.add({
    id: ${q(id)},
    name: ${q(name)},
    label: ${label(name)},
    icon: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    mount(body) {
      settings.mount(body);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Draw Square';
      button.addEventListener('click', draw);
      body.append(button);
    },
  });
}
`,
  theme: (id, name) => `import { addTheme } from '/ext/themes/index.js';

export function activate(api) {
  // Four colours are enough: the rest is worked out from them.
  addTheme(api, {
    id: ${q(id)},
    name: ${q(name)},
    colors: { background: '#1d2430', text: '#e6ebf2', accent: '#ff9f5a', canvas: '#11161f' },
  });
}
`,
};
const ABOUT = {
  command: 'Draws a square in the middle of the view.', tool: 'Drag to draw a circle.',
  panel: 'A panel with settings that draws a square.', theme: 'A theme.',
};

const KINDS = [['command', 'Menu Command'], ['tool', 'Tool'], ['panel', 'Panel'], ['theme', 'Theme']];
// kind -> what its manifest has besides the usual.
const MORE = { theme: { category: 'Themes', requires: ['themes'] } };

module.exports = { KINDS, ABOUT, CODE, MORE };
