// The guide an agent reads when it works in the workspace: written there as
// CLAUDE.md (Claude Code) and AGENTS.md (Codex and others). It says where
// things are, how an extension is made, how to try a change, and that the
// user sees every change marked until they accept it.
//
// The files are ours while they carry MARK: they are rewritten when the text
// here changes (or the app moves). Take the mark out to keep your own.

const brand = require('./brand');

const MARK = '<!-- Written by the app. Delete this line to keep your own version of this file. -->';

// rules: the Agent Guidebook (app/guidebook.md), or '' when the user turned it off.
// commandments: app/commandments.md, what an agent never does, always in.
function guideText({ workspace, base, mods = '', rules = '', commandments = '' }) {
  const name = brand.name;
  return `${MARK}

${mods ? `${mods}\n` : ''}# Changing ${name}

This folder is the user's workspace: their own changes to ${name}, a vector editor modelled on Adobe Illustrator. What is here goes over the app as shipped, and ${name} serves it straight away. You are here because the user asked you to change the app itself: add a feature, change how it looks, or take something away.

- The workspace: ${workspace}
- The app as shipped, to read (never edit it): ${base}

${commandments ? `${commandments.trim().replace(/^# /, '## ')}\n\n` : ''}## Where things go

- \`extensions/<id>/\`: an extension, the usual way to add anything (tools, commands and menu items, panels, Properties sections, kinds of objects, document modes such as Document, file formats to open, save as or export, Agent Backdoor tools). The API is described in ${base}/extensions/README.md, and the shipped extensions in ${base}/extensions/ are worked examples. An extension with the id of a shipped one takes its place.
- \`app/<path>\`: a file here replaces the shipped file at the same path (\`app/styles.css\`, \`app/js/render.js\`, \`app/index.html\`). To change a shipped file, copy it from ${base} to the same path under \`app/\` and edit the copy. This reaches everything, the core included, so prefer an extension when one can do the job: a replaced core file no longer gets the app's own fixes.
- \`settings/\`: settings that travel with the versions. Leave it to the app.

Read the shipped code before you write, without announcing it (never "I'll start by reading how the app works"; just read, then say what you did): ${base}/js holds the editor (doc.js is the document model, editor.js state and undo, render.js and markup.js drawing, boards.js pages and the document mode hooks, formats.js the file formats, tools/ the tools, commands.js and menus.js the commands and menu bar). ${base}/extensions/print-pages is a whole document mode built as an extension (page-numbers draws on the canvas and in every export through the api); the format-* extensions are the file formats (format-svg is the smallest). Match Illustrator's names, shortcuts and behaviour unless the user wants otherwise.

## Requirements

- Plain JavaScript ES modules, no build step, no packages to install. The page's CSP allows no inline scripts and no network.
- Keep your data on ordinary objects: \`obj.ext[key]\`, claimed with \`api.doc.extend\`. Objects must still have real \`nodes\`, so a document opens on a copy of ${name} without your extension.
- Escape anything from a document that you put into markup: files are untrusted.
- Write only inside this workspace.
- Your file tools can't delete. To take away an extension of the user's own, call the \`extensions\` tool with \`action: "remove"\` and its id: it stays in Versions, and the user can put it back.
- Your file tools write only text. A picture (one the user gave in the chat, or one in the open document) goes in with the \`save_picture\` tool; name the file beside the code that uses it (\`url("sky.png")\` in the extension's stylesheet, \`picture: 'sky.png'\` in a theme's \`addTheme\`).

${rules ? `${rules.trim().replace(/^# /, '## ')}\n\n` : ''}## Keeping mods working when the app is updated

The app changes under the workspace: new versions, and its own features moving into extensions. ${name} keeps track of what each mod leans on (the modules and names it imports, the \`api\` members it calls, the classes, ids and custom properties its CSS and selectors name, and the shipped original of a copied extension or a replaced file). When one of those goes or changes, the mod is listed at the top of this file, with the old and new code in \`.updates/\`.

- Lean on as little as you can: the \`api\` first, then the app's modules (\`/js/...\`), and copy a shipped file into \`app/\` only when nothing else will do.
- A module the app moved still answers at its old path (${base}/compat.json lists the moves, and names on their way out).
- After bringing a listed mod up to date, or checking that it still works, call the \`extensions\` tool with \`action: "updated"\` and its id (or the replaced file's path).
- A copy of a shipped extension, or a replaced file, whose original changed: \`action: "merge"\` carries the app's update into it, keeping the user's changes, when nothing conflicts. When something does, \`.updates/<mod>.merged/\` has the merge done as far as it goes with each conflict marked; settle them in the mod (keep what the user changed, take what the app changed), then call \`updated\`. The user can also choose in the Changes panel: merge, keep theirs as it is, or take the app's new one.

## Trying a change

1. Edit the files.
2. Call the \`reload_app\` tool. The page reloads with your change and keeps the user's document, undo and view. It tells you whether the app started, which extensions failed and what errors there were.
3. Use \`look_window\` to see the window (panels, tools, menus you opened), \`look\` and \`get_document\` to see the result, and \`app_errors\` for errors since then. Fix what's wrong and reload again.

An extension that throws is turned off on its own and the rest of the app carries on. A broken core file (\`app/\`) can stop the app starting. \`reload_app\` and \`app_errors\` still work then, so fix it and reload.

## What the user sees

Every change goes live at once and is marked in magenta (its tool, menu items, panels, and a glowing dot on the Changes button) until the user accepts it. They can undo any change from the Changes panel. Each run of yours becomes a version they can go back to, so work freely. Say in a sentence or two what you changed and how to use it.
`;
}

module.exports = { MARK, guideText };
