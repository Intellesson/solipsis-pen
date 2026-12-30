# Extensions

Each folder here is an extension that ships with the app. An extension is a folder holding `extension.json` and a module that exports `activate(api)`.

```json
{ "id": "dot-tool", "name": "Dot Tool", "version": "1.0.0", "description": "Click to drop a dot.", "apiVersion": 1, "main": "index.js" }
```

The `id` is the folder's name: lowercase letters, digits and dashes, starting with a letter. `requires` lists the ids of extensions that must start first. `"agent": true` is for one that works only through an agent: its card in the Extensions Library says Agent Exclusive.

```js
// index.js
export function activate(api) {
  const { ed, checkpoint, changed } = api.editor;
  api.tools.add({
    id: 'dot', name: 'Dot Tool', shortcut: 'Shift+J', slot: 'pen',
    icon: '<circle cx="12" cy="12" r="4"/>',
    handlers: { cursor: 'crosshair', down(p) { /* p.x, p.y in document units */ }, move() {}, up() {} },
  });
  api.commands.add('dot.reset', () => { /* … */ }, { label: 'Reset Dots', menu: 'Object/Dots' });
}
```

What `api` offers:

- **`tools.add`**: adds a tool. Give it a `slot` (a tool id) to join that tool's group on the toolbar.
- **`commands.add`**: adds a command. A `menu` path puts it in the menu bar. It takes `accelerator`, `before` and `after` (command ids), `separator`, `checked()` and `enabled()`, and `dialog: true` for a command that opens a dialog (agents are told so). `offer()`: while it returns true, the command is offered for the selection, first in the canvas's right-click menu and in Properties' Quick Actions, under its label. `panel: 'pages'` puts it in the Artboards panel's right-click menu and the Pages panel's menu, greyed while `enabled()` says no.
- **`menus.add`**: puts any command, the app's own included, in the menu bar: `{ path, label, command, accelerator, separator, at, first }`. `at` is the id of the item a submenu the path makes goes after; `first` puts that submenu first in its menu.
- **`panels.add`**: adds a dock panel: `{ id, name, label, icon, key, group, fill, mount(body), render() }`. `label` is its Window menu entry, with `&` before the shortcut letter (`'Pre&flight'`); the Window menu lists panels alphabetically; `window: 'Type'` lists it in that submenu of Window instead (`type-styles`). `fill` gives the body no padding and the flyout a list's height, for a panel that lays itself out (`preflight`).
- **`formats.add`**: a file format: `{ id, name, exts, order, open, place, save, export }`. `open: { priority, sniff(head, ext), read(bytes, ctx), own(bytes), instead(path) }` reads it for File > Open and Place (the formats whose `sniff` says yes are tried highest `priority` first; `read` resolves `{ width, height, layers, warnings }` or null to let the next try). `export: { label, accelerator, order, run() }` is an item in File > Export. `save: { write(path, { title }) }` is offered by Save As, for kinds the main process can write (only `.ai` for now). The parts are listed at the top of `/js/formats.js`, which also has `boardField`, `boardsFor` and `exportBoards` for exporting each artboard. `format-svg` is the smallest worked example.
- **`formats.onOpen(id, hook)`**: takes part in opening a file. `before(opening)` and `opened(opening)`, once it is drawn, are for what the user opens; `start`, `pressure` and `document` are for every reading, a tab loaded again too.
- **`settings(fields, changed)`**: settings the app draws and remembers: `[{ key, label, kind: 'range' | 'number' | 'color' | 'select' | 'check', value, min, max, step, options }]`. `mount(body)` puts them in a panel, `values.<key>` reads one. The fields are listed at the top of `/js/setting-rows.js`.
- **`properties.add`**: adds a Properties section: `{ id, title, when(kind, objects), mount(body), render() }`.
- **`doc.extend(key, clean)`**: claims your data on objects (`obj.ext[key]`), on group looks, or on the document (`doc.ext[key]`).
- **`doc.mode(def)`**: a mode a document can be in beyond plain artboards, as Print Pages is (the interface calls modes media: the Medium menu): `{ id, name, is(doc), … }`. The hooks (which boards the canvas shows, where they go after each change, what they are called, what is drawn under each, its own Artboards panel, how it saves as .ai, `offer.start()` into it and `release()` back to artboards) are listed at the top of `/js/boards.js`. Modes are a library: each mode is listed by name in the Medium menu beside Artboards, and picking one converts the document through those two hooks. Nothing may assume there is only one mode. `print-pages` is the worked example.
- **`render.object(key, fn)`**: draws objects that carry your data. `render.overlay(id, fn)` draws over the canvas.
- **`render.layer(def)`**: a layer of your own over the artwork on the canvas, in `<g id="<id>">`: `{ id, items() -> [{ key, html }], live?(), pickable?(), marks?() -> [{ cls, x, y, w, h }], gesture? }`. `items` is document-space markup, redrawn when the document or its style changes (every frame while `live()` says so). An element with `data-pick="<key>"` can be picked by the Selection tool, which hands the press to `gesture`: `{ down(p, dbl), move(p), up(p), key(e), drop() }`, with `p.pick` as `{ layer, key }`. `page-numbers` is the worked example.
- **`render.exportLayer(def)`**: markup over each board's artwork in every export (SVG, PNG, PDF, print, the page thumbnails), in a group named after it: `{ id, name, draw(doc, board), art?(art, doc) }`. `art` gives the same as plain objects, for formats that take objects (.ai). A spread's board lists its pages in `board.sheet`; a box that is no board (an asset) has no `id`. `under: true` puts it beneath the artwork instead (`solid-background`); artwork exported on its own (assets, Rasterize) goes without it.
- **`render.ready(id, fn)`**: something every export waits for first, `async (doc) => …` (fonts loading). Exports call `exportReady(doc)` from `/js/markup.js`, which waits for all of them (the tracings too).
- **`agent.note(id, fn)`**: what an agent has to keep to in the document it works in (a style the user chose, say). `fn(brief)` gives the words, `''` for nothing. They go with every prompt and `get_document`, an agent's first change waits until it has read them, and the brief ones follow each thing it makes.
- **`agent.tool(def)`**: adds a tool to the Agent Backdoor. Agents running elsewhere see it too, over MCP. `agent.names` has what the built-in tools name things by: `short(id, 'b')`, `long('b3')`, `board('b3' or a page number)`, `boards()` (the boards as `get_document` lists them).
- **`css(file)`, `url(file)`, `onChange(fn)`, `onDispose(fn)`, and `editor` (`ed`, `checkpoint`, `changed`, `selectedObjects`)**: helpers for styles, your own files, reacting to changes, and the editor's state.

Everything an extension adds is taken back when it is turned off or fails to start. An extension may also import any of the app's modules directly, for example `import { ed } from '/js/editor.js'`.

Keep your data on ordinary objects. An object with `ext` data still needs real `nodes`, which is what shows on a copy of the app without your extension. Escape anything from `ext` that you put into markup, because files are untrusted.

## In the Extensions Library

Extensions > Extensions Library shows every extension as a card. Give yours what the card shows: `description` (one line), `features` (a few short phrases on what it does and where to find it) and `icon` (`icon.svg` in its folder is used by default: a 48x48 viewBox, light strokes, no background; it is shown in an `<img>`, so `currentColor` doesn't work).

## Libraries

Anything there can be more of (themes, brush sets, templates) is a library: one extension holds the library (its menu, the choosing, the hook the entries use), and each entry is a small extension that requires it and adds itself, so each can be shared, turned off and removed alone. `themes` is the first: a theme has `"requires": ["themes"]` and calls `addTheme(api, { id, name, colors })` (four colours are enough; `css` and `apply` for more) from `/ext/themes/index.js`, and it shows in Extensions > Themes, one in use at a time.

## The Agent Guidebook

`app/guidebook.md` is the house rules agents get for changing the app (every change an extension, libraries, names, Illustrator's places). It goes into the workspace's CLAUDE.md and AGENTS.md unless the user turns it off (Edit > Preferences > Advanced), and a workspace's own `app/guidebook.md` replaces it.

## Staying working when the app changes

The app keeps track of what each extension in the user's workspace leans on: the modules and names it imports, the `api` members it calls, the classes, ids and custom properties its CSS and selectors name, and for a copy of a shipped extension or a replaced file, the original (`electron/mod-check.js`). When an update takes one of those away or changes it, the user's agent is told (the workspace's `CLAUDE.md`, with the old and new code in `.updates/`) and so is the user (the Changes panel), until the extension is marked as updated (the `extensions` agent tool's `updated` action, or Mark as Updated).

The app's side: a module that moves keeps answering at its old path, and a name only goes after being listed in `app/compat.json` (the mods that use it are told first). `test/surface.mjs` holds the app to that.

A copy of a shipped extension, or a replaced file, whose original the app changed can take the update by merging: the app compares the original it was made from, the original now and the copy, and carries the app's changes in while keeping the copy's. The user chooses in the Changes panel (Merge, Keep Mine, Take New); an agent has the `extensions` tool's `merge` action. Where both changed the same lines, the merge with the conflicts marked is in `.updates/` for an agent to finish.

So lean on the `api` first and the app's modules second. Copy a shipped file only when nothing else will do.
