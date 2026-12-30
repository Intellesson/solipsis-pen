// The menu bar, as data. The page owns it and the main process builds the
// native menu from it (electron/menu.js): every item sends its command id back
// to the page (commands.js). The built-in items are below, with Illustrator's
// shortcuts; extensions add theirs through the menu items registry
// (registry.js) with a path such as 'Object/Repeat', and their panels appear in
// the Window menu. Sent again whenever the menu would come out different.
//
// An item is { label, id, accelerator?, type?, checked?, enabled? }, a
// { type: 'separator' }, a { label, submenu }, { role: 'quit' }, or
// { special: 'open-recent' }, which the main process fills with the recent files.

import { menuItems, panels as panelRegistry, formats as formatRegistry, commands as commandRegistry } from './registry.js';
import { ed } from './editor.js';
import { openPanels, allCollapsed } from './dock.js';
import { pendingOf } from './review.js';
import { modeOf } from './boards.js';
import { exportFormats } from './formats.js';
import { documentList } from './tabs.js';
import { commandOff, partOfCommand, onOff, agentOff } from './library-state.js';

const sep = { type: 'separator' };

// The built-in menus. open: the dock panels that are open; mode: the
// document's mode (boards.js), which may call the Artboards panel otherwise.
function coreMenu({ open, mode }) {
  const item = (label, id, accelerator) => ({ label, id, ...(accelerator && { accelerator }) });
  // A panel in the Window menu: ticked while it is open; choosing it opens or closes it.
  const panel = (label, name, id, accelerator) => ({ ...item(label, id, accelerator), type: 'checkbox', checked: open.includes(name) });
  return [
    {
      label: '&File',
      submenu: [
        item('&New', 'file.new', 'CmdOrCtrl+N'),
        item('&Open…', 'file.open', 'CmdOrCtrl+O'),
        { label: 'Open &Recent', special: 'open-recent' },
        sep,
        item('&Close', 'file.close', 'CmdOrCtrl+W'),
        item('Close A&ll', 'file.close-all', 'CmdOrCtrl+Alt+W'),
        sep,
        item('&Save', 'file.save', 'CmdOrCtrl+S'),
        item('Save &As…', 'file.save-as', 'CmdOrCtrl+Shift+S'),
        sep,
        item('&Place…', 'file.place', 'CmdOrCtrl+Shift+P'),
        {
          label: '&Export',
          // The formats' own items (formats.js) go first.
          submenu: [
            ...exports(),
            item('Export Selected &Assets…', 'assets.export'),
            item('S&lices…', 'file.export-slices'),
          ],
        },
        sep,
        item('&Print…', 'file.print', 'CmdOrCtrl+P'),
        sep,
        { role: 'quit', label: 'E&xit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        item('&Undo', 'edit.undo', 'CmdOrCtrl+Z'),
        item('&Redo', 'edit.redo', 'CmdOrCtrl+Shift+Z'),
        ...(agentOff() ? [] : [item('Undo A&gent', 'edit.undo-agent'), item('Redo Agen&t', 'edit.redo-agent')]),
        sep,
        item('Cu&t', 'edit.cut', 'CmdOrCtrl+X'),
        item('&Copy', 'edit.copy', 'CmdOrCtrl+C'),
        item('&Paste', 'edit.paste', 'CmdOrCtrl+V'),
        item('Paste in &Front', 'edit.paste-front', 'CmdOrCtrl+F'),
        item('Paste in &Back', 'edit.paste-back', 'CmdOrCtrl+B'),
        // No accelerator: the renderer handles Delete/Backspace, so the keys
        // still edit text in fields.
        item('&Delete', 'edit.delete'),
        sep,
        item('Select &All', 'edit.select-all', 'CmdOrCtrl+A'),
        item('Dese&lect', 'edit.deselect', 'CmdOrCtrl+Shift+A'),
        sep,
        // Illustrator's Edit > Preferences > General is Ctrl+K too.
        item('Pre&ferences…', 'edit.preferences', 'CmdOrCtrl+K'),
      ],
    },
    {
      label: '&Object',
      submenu: [
        {
          label: '&Transform',
          submenu: [
            item('&Transform Again', 'object.transform-again', 'CmdOrCtrl+D'),
            sep,
            item('&Move…', 'transform.move', 'CmdOrCtrl+Shift+M'),
            item('&Rotate…', 'transform.rotate'),
            item('R&eflect…', 'transform.reflect'),
            item('&Scale…', 'transform.scale'),
            item('S&hear…', 'transform.shear'),
          ],
        },
        {
          label: '&Arrange',
          submenu: [
            item('Bring to &Front', 'object.front', 'CmdOrCtrl+Shift+]'),
            item('Bring For&ward', 'object.forward', 'CmdOrCtrl+]'),
            item('Send Bac&kward', 'object.backward', 'CmdOrCtrl+['),
            item('Send to &Back', 'object.back', 'CmdOrCtrl+Shift+['),
          ],
        },
        sep,
        item('&Group', 'object.group', 'CmdOrCtrl+G'),
        item('U&ngroup', 'object.ungroup', 'CmdOrCtrl+Shift+G'),
        item('&Isolate Group', 'object.isolate'),
        sep,
        item('&Lock Selection', 'object.lock', 'CmdOrCtrl+2'),
        item('&Unlock All', 'object.unlock-all', 'CmdOrCtrl+Alt+2'),
        item('&Hide Selection', 'object.hide', 'CmdOrCtrl+3'),
        item('&Show All', 'object.show-all', 'CmdOrCtrl+Alt+3'),
        sep,
        item('&Expand', 'object.expand'),
        sep,
        {
          label: '&Path',
          submenu: [
            item('&Join', 'object.join', 'CmdOrCtrl+J'),
            item('Outline &Stroke', 'object.outline-stroke'),
            item('&Offset Path…', 'object.offset'),
          ],
        },
        {
          label: 'Path&finder',
          submenu: [
            item('&Unite', 'pathfinder.unite'),
            item('Minus &Front', 'pathfinder.minusFront'),
            item('&Intersect', 'pathfinder.intersect'),
            item('&Exclude', 'pathfinder.exclude'),
            sep,
            item('&Divide', 'pathfinder.divide'),
            item('&Trim', 'pathfinder.trim'),
            item('&Merge', 'pathfinder.merge'),
            item('&Crop', 'pathfinder.crop'),
            item('Minus &Back', 'pathfinder.minusBack'),
          ],
        },
        {
          label: 'Re&peat',
          submenu: [
            item('&Radial', 'object.repeat-radial'),
            item('&Grid', 'object.repeat-grid'),
            item('&Mirror', 'object.repeat-mirror'),
            sep,
            item('R&elease', 'object.repeat-release'),
            item('E&xpand', 'object.repeat-expand'),
            sep,
            item('Repeat &Options…', 'object.repeat-options'),
          ],
        },
        {
          label: '&Blend',
          submenu: [
            item('&Make', 'object.blend-make', 'CmdOrCtrl+Alt+B'),
            item('&Release', 'object.blend-release', 'CmdOrCtrl+Alt+Shift+B'),
            item('E&xpand', 'object.blend-expand'),
            sep,
            item('Blend &Options…', 'object.blend-options'),
          ],
        },
        {
          label: '&Envelope Distort',
          submenu: [
            item('Make with &Warp…', 'object.envelope-warp', 'CmdOrCtrl+Alt+Shift+W'),
            item('Make with &Mesh…', 'object.envelope-mesh', 'CmdOrCtrl+Alt+M'),
            item('Make with &Top Object', 'object.envelope-top', 'CmdOrCtrl+Alt+C'),
            sep,
            item('&Release', 'object.envelope-release'),
            item('E&xpand', 'object.envelope-expand'),
            sep,
            item('Edit &Contents', 'object.envelope-edit'),
            item('Reset with W&arp…', 'object.envelope-reset-warp'),
            item('Reset with M&esh…', 'object.envelope-reset-mesh'),
          ],
        },
        {
          label: 'Image &Trace',
          submenu: [
            item('&Make', 'trace.make'),
            item('Make and &Expand', 'trace.make-expand'),
            item('&Release', 'trace.release'),
            item('E&xpand', 'trace.expand'),
          ],
        },
        {
          label: 'Collect For E&xport',
          submenu: [
            item('As &Single Asset', 'assets.add-single'),
            item('As &Multiple Assets', 'assets.add-multiple'),
          ],
        },
        {
          label: '&Clipping Mask',
          submenu: [
            item('&Make', 'object.clip', 'CmdOrCtrl+7'),
            item('&Release', 'object.release-clip', 'CmdOrCtrl+Alt+7'),
          ],
        },
        {
          label: 'Opacit&y Mask',
          submenu: [
            item('&Make', 'object.mask'),
            item('&Release', 'object.release-mask'),
          ],
        },
        {
          label: 'C&ompound Path',
          submenu: [
            item('&Make', 'object.compound', 'CmdOrCtrl+8'),
            item('&Release', 'object.release-compound', 'CmdOrCtrl+Alt+Shift+8'),
          ],
        },
      ],
    },
    {
      label: '&Type',
      submenu: [
        item('Create &Outlines', 'type.outlines', 'CmdOrCtrl+Shift+O'),
        sep,
        {
          label: '&Insert Special Character',
          submenu: [
            item('Current &Page Number', 'type.page-number', 'CmdOrCtrl+Alt+Shift+N'),
            item('&Number of Pages', 'type.page-count'),
          ],
        },
      ],
    },
    {
      label: '&View',
      submenu: [
        item('&Outline', 'view.outline', 'CmdOrCtrl+Y'),
        item('&Smart Guides', 'view.smart-guides', 'CmdOrCtrl+U'),
        // Ctrl+; is Illustrator's Show/Hide Guides (the rulers-guides extension).
        item('Page &Guides', 'view.guides'),
        item('Print &Tiling', 'view.print-tiling'),
        sep,
        item('Zoom &In', 'view.zoom-in', 'CmdOrCtrl+='),
        item('Zoom O&ut', 'view.zoom-out', 'CmdOrCtrl+-'),
        item('&Fit Artboard in Window', 'view.fit', 'CmdOrCtrl+0'),
        item('Fit A&ll in Window', 'view.fit-all', 'CmdOrCtrl+Alt+0'),
        item('Reset &Rotate View', 'view.reset-rotate', 'CmdOrCtrl+Shift+1'),
        item('&Actual Size', 'view.actual', 'CmdOrCtrl+1'),
        sep,
        item(allCollapsed() ? 'E&xpand All' : '&Collapse All', 'view.collapse-all'),
      ],
    },
    {
      label: '&Window',
      submenu: [
        item('Agent &Backdoor', 'window.backdoor', 'CmdOrCtrl+Shift+L'),
        sep,
        // The dock's panels, as Illustrator lists them, with its shortcuts.
        panel('&Align', 'align', 'window.align', 'Shift+F7'),
        panel(mode?.panel?.label || 'A&rtboards', 'pages', 'window.pages', 'F12'),
        panel('Asset E&xport', 'assets', 'window.asset-export'),
        panel('C&haracter', 'character', 'window.character', 'CmdOrCtrl+T'),
        panel('&Color', 'color', 'window.color', 'F6'),
        panel('Gra&dient', 'gradient', 'window.gradient', 'CmdOrCtrl+F9'),
        panel('&Image Trace', 'trace', 'window.image-trace'),
        panel('&Layers', 'layers', 'window.layers', 'F7'),
        panel('Paragra&ph', 'paragraph', 'window.paragraph', 'CmdOrCtrl+Alt+T'),
        panel('Pathfi&nder', 'pathfinder', 'window.pathfinder', 'CmdOrCtrl+Shift+F9'),
        panel('Pr&operties', 'properties', 'window.properties'),
        panel('&Stroke', 'stroke', 'window.stroke', 'CmdOrCtrl+F10'),
        panel('S&watches', 'swatches', 'window.swatches'),
        panel('&Transparency', 'transparency', 'window.transparency', 'CmdOrCtrl+Shift+F10'),
      ],
    },
  ];
}

// File > Export's items from the formats (formats.js), then a separator.
function exports() {
  const list = exportFormats().map((f) => ({
    label: String(f.export.label), id: `file.export-${f.id}`, ext: formatRegistry.ownerOf(f.id),
    ...(pendingOf(formatRegistry.ownerOf(f.id)) && { pending: true }),
    ...(f.export.accelerator && { accelerator: String(f.export.accelerator) }),
  }));
  return list.length ? [...list, sep] : [];
}

// A label without its & shortcut markers, for matching a path to a menu.
const plain = (label) => String(label).replace(/&&/g, '\0').replace(/&/g, '').replace(/\0/g, '&').replace(/…$/, '').trim().toLowerCase();

// Puts an extension's item where its path says, making the submenus it names:
// after the item whose id is it.at (a new top-level menu: the menu so
// labelled), if there is one, first with it.first, else at the end (a new
// top-level menu goes before Window). An item with
// it.top goes at the very top of its menu, above everything else there.
let tops = [];
function place(tree, id, it, owner) {
  const parts = String(it.path || '').split('/').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || !it.label) return;
  let list = tree;
  for (const part of parts) {
    let menu = list.find((x) => x.submenu && plain(x.label) === plain(part));
    if (!menu) {
      menu = { label: part, submenu: [] };
      // At the top level, at names the menu it goes after ('Type').
      const afterAt = it.at ? list.findIndex((x) => x.id === it.at || (list === tree && x.submenu && plain(x.label) === plain(it.at))) : -1;
      const windowAt = list === tree ? list.findIndex((x) => plain(x.label) === 'window') : -1;
      if (afterAt >= 0) list.splice(afterAt + 1, 0, menu);
      else if (it.first && list !== tree) list.unshift(menu);
      else if (windowAt >= 0) list.splice(windowAt, 0, menu);
      else list.push(menu);
    }
    list = menu.submenu;
  }
  const entry = { label: String(it.label), id: String(it.command || id), ext: owner };
  // An item for a command that has gone with its extension isn't shown.
  if (!commandRegistry.has(entry.id)) return;
  if (pendingOf(owner)) entry.pending = true;
  if (it.accelerator) entry.accelerator = String(it.accelerator);
  if (typeof it.checked === 'function') { entry.type = 'checkbox'; entry.checked = !!safely(it.checked); }
  if (typeof it.enabled === 'function') entry.enabled = !!safely(it.enabled, true);
  if (it.top) tops.push([list, entry]);
  const add = it.separator ? [sep, entry] : [entry];
  const ref = it.after || it.before;
  const at = ref ? list.findIndex((x) => x.id === ref) : -1;
  if (at >= 0) list.splice(it.after ? at + 1 : at, 0, ...add);
  else list.push(...add);
}
const safely = (fn, otherwise = false) => { try { return fn(); } catch { return otherwise; } };

// Puts entry among the panels of list, in alphabetical order from index first.
function alphabetically(list, entry, first) {
  let at = first < 0 ? list.length : first;
  while (at < list.length && (list[at].type === 'checkbox' || list[at].submenu) && plain(list[at].label) < plain(entry.label)) at++;
  list.splice(at, 0, entry);
}

// The whole menu bar as it is now.
export function menuTree() {
  const open = openPanels(), mode = ed.doc ? modeOf() : null;
  const tree = coreMenu({ open, mode });
  // Panels from extensions, among the built-in ones in the Window menu, in
  // the same alphabetical order.
  const windowMenu = tree.find((x) => plain(x.label) === 'window')?.submenu;
  const extra = panelRegistry.entries().filter(([id]) => panelRegistry.ownerOf(id) !== 'core');
  if (windowMenu) {
    const first = windowMenu.findIndex((x) => x.type === 'checkbox');
    for (const [id, p] of extra) {
      const owner = panelRegistry.ownerOf(id);
      const entry = { label: String(p.label || p.name || id), id: `window.${id}`, type: 'checkbox', checked: open.includes(id), ext: owner, ...(pendingOf(owner) && { pending: true }), ...(p.key && { accelerator: String(p.key) }) };
      // window: a submenu to go in ('Type' for Window > Type).
      let list = windowMenu;
      if (p.window) {
        list = windowMenu.find((x) => x.submenu && plain(x.label) === plain(p.window))?.submenu;
        if (!list) { list = []; alphabetically(windowMenu, { label: String(p.window), submenu: list }, first); }
      }
      alphabetically(list, entry, list === windowMenu ? first : 0);
    }
  }
  tops = [];
  for (const [id, it] of menuItems.entries()) place(tree, id, it, menuItems.ownerOf(id));
  // Items asked to be at the top of their menu go there, with a line under them.
  for (const [list, entry] of tops.reverse()) {
    list.splice(list.indexOf(entry), 1);
    list.unshift(entry);
    if (list[1] && list[1].type !== 'separator' && !tops.some(([, t]) => t === list[1])) list.splice(1, 0, sep);
  }
  // The open documents (tabs.js) at the foot of the Window menu, the one in
  // front ticked, as Illustrator lists them.
  windowMenu?.push(sep, ...documentList().map((d) => ({
    label: `${d.name.replace(/&/g, '&&')}${d.dirty ? '*' : ''}`, id: `window.doc:${d.id}`, type: 'checkbox', checked: d.active,
  })));
  return withoutOff(tree);
}

// The menus without what is off in the Tools Library, nor submenus and lines
// left with nothing in them; a built-in item changed for review gets its mark.
function withoutOff(list) {
  const kept = [];
  for (const x of list) {
    if (x.id && commandOff(x.id)) continue;
    if (x.submenu) {
      x.submenu = withoutOff(x.submenu);
      if (!x.submenu.length) continue;
    }
    if (x.type === 'separator' && (!kept.length || kept.at(-1).type === 'separator')) continue;
    if (x.id && !x.pending && partOfCommand(x.id) && pendingOf(partOfCommand(x.id).id)) x.pending = true;
    kept.push(x);
  }
  if (kept.at(-1)?.type === 'separator') kept.pop();
  return kept;
}

// Where a command is in the menus, in words ('Object > Path > Join'), or ''.
export function menuPath(id) {
  const words = (label) => String(label).replace(/&&/g, '\0').replace(/&/g, '').replace(/\0/g, '&');
  const look = (list, at) => {
    for (const x of list) {
      const here = [...at, words(x.label || '')];
      if (x.id === id) return here.join(' > ');
      const found = x.submenu && look(x.submenu, here);
      if (found) return found;
    }
    return '';
  };
  return look(menuTree(), []);
}

// Whether any item's tick or availability is worked out as the document
// changes, so the menu must be checked after each change.
export const menuFollowsDocument = () => menuItems.values().some((it) => typeof it.checked === 'function' || typeof it.enabled === 'function');

let last = '', queued = false;
// Sends the menu to the main process if it came out different. Batched, so a
// run of changes sends it once.
export function refreshMenu() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    const tree = menuTree();
    const key = JSON.stringify(tree);
    if (key === last) return;
    last = key;
    window.bridge?.setMenu?.(tree);
  });
}
onOff(refreshMenu);
menuItems.onChange(refreshMenu);
panelRegistry.onChange(refreshMenu);
formatRegistry.onChange(refreshMenu);
commandRegistry.onChange(refreshMenu);
