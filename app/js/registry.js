// Registries: everything a feature adds to the app goes in through one of
// these, tagged with its owner: 'core' for what the app adds itself, an
// extension's id otherwise (extensions.js). Taking an owner away takes back
// everything it added, as when an extension fails or is turned off.
//
// An id may be added by more than one owner: the latest shadows the earlier
// ones and taking it away uncovers them again, so an extension can replace a
// built-in tool or command and leave it as it was when it goes. Adding again
// under the same owner replaces that owner's entry in place.
//
// An extension may belong to one medium (its manifest's medium; tie()): what it
// adds to the registries made with { tied: true } is as good as gone while the
// document in front is in another, and what it shadowed shows again.
//
// Listeners run straight after each change; anything that redraws on a change
// batches it itself. No DOM here, so test/extensions.mjs runs it in Node.

const registries = [];

const ties = new Map();   // extension id -> the medium's extension id
export const extensionNames = new Map();   // extension id -> its name (extensions.js)
let mediumOf = () => 'artboards', lastMedium = 'artboards';
export const tie = (id, medium) => { if (medium) ties.set(id, medium); else ties.delete(id); };
// The extension whose medium the document in front is in ('artboards' for none; boards.js).
export const mediumNow = () => mediumOf();
export const setMediumSource = (fn) => { mediumOf = fn; };
// Extensions in use outside their medium all the same, since the user opened
// one from the Extensions Library: id -> it and what it needs. For one with no
// panel to close (passing) only until the document's medium changes.
const lent = new Map();
export const isLent = (owner) => [...lent.values()].some((l) => l.ids.has(owner));
export function lend(id, needs = [], { passing = false } = {}) { lent.set(id, { ids: new Set([id, ...needs]), passing }); retellAll(); }
export function unlend(id) { if (lent.delete(id)) retellAll(); }
// The medium an owner belongs to, while the document is in another; else null.
// away() is that but for what is lent.
export const foreign = (owner) => { const m = ties.get(owner); return m && m !== mediumOf() ? m : null; };
export const away = (owner) => (lent.size && isLent(owner) ? null : foreign(owner));
const retellAll = () => { for (const reg of registries) reg.retell(); };
// After a change to the document in front: what follows the medium is drawn again.
export function mediumChanged() {
  const now = mediumOf();
  if (now === lastMedium) return;
  lastMedium = now;
  for (const [id, l] of lent) if (l.passing) lent.delete(id);
  if (ties.size) retellAll();
}

export function registry(kind, { tied = false } = {}) {
  const items = new Map();   // id -> [{ value, owner }], the last one wins
  const order = new Map();   // id -> when it was first added, for a stable order
  const listeners = new Set();
  let counter = 0;
  const tell = () => { for (const fn of [...listeners]) fn(); };
  // The entry in use for an id: the latest whose owner isn't away.
  const top = (id) => { const s = items.get(id); return !s ? undefined : tied && ties.size ? s.findLast((e) => !away(e.owner)) : s[s.length - 1]; };

  const reg = {
    kind,
    // Adds value under id for owner. Returns a function that takes it away.
    add(id, value, owner = 'core') {
      if (typeof id !== 'string' || !id) throw new Error(`${kind}: every entry needs an id`);
      const stack = items.get(id) || [];
      const at = stack.findIndex((e) => e.owner === owner);
      if (at >= 0) stack[at] = { value, owner };
      else stack.push({ value, owner });
      items.set(id, stack);
      if (!order.has(id)) order.set(id, counter++);
      tell();
      return () => reg.remove(id, owner);
    },
    // Takes away owner's entry for id (any owner's if none is given).
    remove(id, owner) {
      const stack = items.get(id);
      if (!stack) return;
      const left = owner ? stack.filter((e) => e.owner !== owner) : [];
      if (left.length === stack.length) return;
      if (left.length) items.set(id, left);
      else { items.delete(id); order.delete(id); }
      tell();
    },
    // Takes away everything owner added. Returns how many entries went.
    removeOwner(owner) {
      let gone = 0;
      for (const [id, stack] of [...items]) {
        const left = stack.filter((e) => e.owner !== owner);
        if (left.length === stack.length) continue;
        gone += stack.length - left.length;
        if (left.length) items.set(id, left);
        else { items.delete(id); order.delete(id); }
      }
      if (gone) tell();
      return gone;
    },
    has: (id) => !!top(id),
    get: (id) => top(id)?.value,
    ownerOf: (id) => top(id)?.owner,
    // Who has added an id, in use or not.
    allOwners: (id) => (items.get(id) || []).map((e) => e.owner),
    retell() { if (tied) tell(); },
    // [id, value] for the winning entry of each id, in the order ids first came.
    entries: () => [...items.keys()].filter((id) => top(id)).sort((a, b) => order.get(a) - order.get(b)).map((id) => [id, reg.get(id)]),
    ids: () => reg.entries().map(([id]) => id),
    added: (owner) => [...items.keys()].filter((id) => { const s = items.get(id); return s[s.length - 1].owner === owner; }),
    values: () => reg.entries().map(([, v]) => v),
    owners: () => new Set([...items.values()].flatMap((s) => s.map((e) => e.owner))),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  registries.push(reg);
  return reg;
}

// Takes away everything owner added, in every registry.
export function removeOwner(owner) {
  let gone = 0;
  for (const reg of registries) gone += reg.removeOwner(owner);
  return gone;
}

// What each owner has added, for the Extensions panel and the agents.
export function contributions(owner) {
  const out = {};
  for (const reg of registries) {
    const ids = reg.added(owner);
    if (ids.length) out[reg.kind] = ids;
  }
  return out;
}

// ---------- the app's registries ----------

// Menu commands: id -> { run(), label? }. commands.js adds the built-in ones.
export const commands = registry('commands', { tied: true });
// [label, id] of the commands offering themselves for the selection now
// (commands.add's offer()), for the right-click menu and Quick Actions. The
// label loses its menu mnemonic.
export const offeredCommands = () => commands.entries()
  .filter(([, c]) => { try { return !!c?.offer?.(); } catch { return false; } })
  .map(([id, c]) => [String(c.label || id).replace(/&(&?)/g, '$1'), id]);
// [label, id, whether it can run now] of the commands that put themselves in
// a panel's menu (commands.add's panel: 'pages' is the Artboards panel, and
// the Pages panel in its place).
export const panelCommands = (panel) => commands.entries()
  .filter(([, c]) => Array.isArray(c?.panels) && c.panels.includes(panel))
  .map(([id, c]) => {
    let on = true;
    try { on = typeof c.enabled === 'function' ? !!c.enabled() : true; } catch { on = false; }
    return [String(c.label || id).replace(/&(&?)/g, '$1'), id, on];
  });
// Tools: id -> { name, shortcut, icon, handlers?, slot? }. handlers is the
// down/move/up/hover/key/deactivate object (tools/index.js); a tool without
// one is shown dimmed as not built yet. slot: the id of a tool whose toolbar
// group it joins; without one it gets a slot of its own at the end.
export const tools = registry('tools', { tied: true });
// Menu items: id -> { path: 'Object/Repeat', label, command, accelerator?,
// before?, after?, separator?, checked?(), enabled?() } (menus.js).
export const menuItems = registry('menu items', { tied: true });
// Dock panels: id -> { name, icon, key?, group?, mount(body), render?(), menu?() } (dock.js).
export const panels = registry('panels', { tied: true });
// Properties panel sections: id -> { title, when(kind), mount(body), render?() } (properties.js).
export const sections = registry('sections', { tied: true });
// Live data on objects, group looks and the document, kept under `ext`:
// key -> clean(value) returning the value to keep, or undefined to drop it (doc.js).
export const docData = registry('document data');
// Drawing: key -> (obj, ctx) => SVG markup, for objects carrying obj.ext[key] (markup.js).
export const objectRenderers = registry('object renderers');
// The same objects as plain artwork: key -> (obj) => [plain objects] or null, for
// what can't take the renderer's markup (.ai, Expand Appearance; markup.js extensionArt()).
export const objectArts = registry('object art');
// Wrapping: key -> { wrap?(target, ctx), shape?(obj), lost?(target) } for objects carrying
// obj.ext[key] and groups whose look carries looks[g].ext[key], drawn as usual but
// wrapped (markup.js): wrap gives { defs, attrs } (a filter, a mask) for a <g> around
// the markup, or null; shape(obj) gives the object with other outlines (drawn,
// never stored); lost(target) names what formats taking objects (.ai) can't carry.
export const objectWrappers = registry('object wrappers');
// Overlay drawing: id -> () => SVG markup in screen space, over the artwork (render.js).
export const overlays = registry('overlays', { tied: true });
// Canvas layers: id -> { items(), pickable?(), live?(), marks?(), gesture? }:
// artwork of an extension's own drawn over the document on the canvas, which
// the Selection tool can pick and hands its gestures to (render.js, tools/select.js).
export const canvasLayers = registry('canvas layers', { tied: true });
// Export layers: id -> { name, draw(doc, board), art?(art, doc) }: markup over
// a board's artwork in every export, in a group of its own, and the same as
// plain artwork for formats that take objects (markup.js). under: true puts it
// beneath the artwork (and leaves it out of artwork exported on its own).
export const exportLayers = registry('export layers');
// Waiting before an export: id -> async (doc) => …, everything an export
// draws made ready (fonts in, tracings done). markup.exportReady() awaits them.
export const readyHooks = registry('ready hooks');
// Agent Backdoor tools: name -> { description, input_schema, kind, run(input), label?(input) } (claude-tools.js).
export const agentTools = registry('agent tools');
// What agents must know about the document in front as they work: id -> fn(brief) -> words, or '' (claude-tools.js).
export const agentNotes = registry('agent notes');
// Document modes (the Medium menu): id -> the hooks of a mode a document can be in, beyond plain
// artboards, such as Document (boards.js lists them).
export const modes = registry('document modes');
// File formats: id -> what the app can open, place, save as and export in it
// (formats.js lists the parts).
export const formats = registry('formats');
// After a format reads a file: id -> async (art, { format, name, purpose }) => …,
// which may add to what was read before it becomes a document or placed
// artwork, such as art.ext (the document's extension data) (formats.js).
export const readHooks = registry('read hooks');
// While a file is being opened: id -> { start?(opening), pressure?(opening),
// document?(doc, opening) } (formats.js openHook()). opening is { name, size,
// maxPpi }: maxPpi, once set, is the most pixels to the inch readers keep.
export const openHooks = registry('open hooks');
// Moving with their objects: key -> (value, m) => the value of obj.ext[key]
// after the object is transformed by the matrix m (geometry.js transformObject),
// for extension data that has a place on the canvas (a pattern's tiles).
export const objectTransforms = registry('object transforms');
// More swatches in the Swatches panel (swatches.js): id -> { items() =>
// [{ name, thumb (a CSS background), picked? }], apply(i), edit?(i) (a double-click) }.
export const swatchKinds = registry('swatch kinds', { tied: true });
// What pushes type aside: id -> (obj) => [obstacle] in obj's text space
// (obstacles.js), asked whenever area or boxed type is set (type.js).
export const textObstacles = registry('text obstacles');
// Where artwork may show: id -> { clips(doc, board) => Map(object or group id ->
// path data of the area it shows in, even-odd, or null for not at all),
// lost?(doc) => names of what .ai's native data leaves out }. board is what an
// export draws (board.sheet or board.id say which artboards it is), null for
// the canvas (markup.js artClipsOf()).
export const artClips = registry('art clips');
// Marks on the document tabs (tabs.js): id -> (list) => Map(tab id ->
// { icon?, text?, title? }), list being documentList(). icon is SVG markup,
// text a few characters beside it, title a line of the tab's tooltip.
export const tabMarks = registry('tab marks');
