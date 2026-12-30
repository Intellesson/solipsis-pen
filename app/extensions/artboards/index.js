// Artboards: the medium of a document that is in no other, and the Artboard
// tool (tool.js). Boards themselves are the core's (/js/artboards.js,
// /js/boards.js), since every document has them and exports and prints by
// them: with this off a document keeps its artboards and shows them, and only
// the tool and Medium > Artboards are gone. The Artboards panel
// is the core's too, since every medium has its own list in it.

import { modeOf, switchMode } from '/js/boards.js';
import { setTool } from '/js/tools/index.js';
import { addMedium } from '/ext/medium/index.js';
import { artboardTool, onLeaveArtboards } from './tool.js';

export function activate(api) {
  onLeaveArtboards(() => setTool('select'));
  // Its place in the toolbar is the built-in layout's (CORE_SLOTS, toolbar.js).
  api.tools.add({ id: 'artboard', name: 'Artboard Tool', shortcut: 'Shift+O', description: 'Draws, moves and resizes artboards.', features: ['Alt-drag copies one with its artwork'], icon: '<path d="M7 3v4H3M7 7h12v13H7zM15 7l4 4"/>', handlers: artboardTool });
  addMedium(api, { id: 'artboards', name: 'Artboards', icon: '<path d="M7 3v4H3M7 7h13v14H7z"/>', is: () => !modeOf(), start: () => switchMode('artboards') });
}
