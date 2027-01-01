# Linux considerations

What would need doing, deciding or checking before Solipsis runs on Linux. Started 2026-12-23. Nothing here has been built, and Solipsis has never been run on Linux: this comes from reading the code. **Known** means the code says so; **To check** means it needs trying on a real Linux computer.

## Won't work as it is

### Outline Spellcheck
**Known.** The part that reads the letter shapes is built into Windows. On Linux the window opens and says there is no text reader. Finding the lettering, comparing letter shapes, the list and the marks on the page are our own code and carry over.

- Plan: Tesseract on Linux (free, offline, a licence that fits GPL-3.0), shipped inside the app. Keep Windows' reader on Windows.
- Test it with the same planted misspellings: it may read better or worse.
- Code: `electron/read-text.js`, `app/extensions/outline-spellcheck/`.

### Check Spelling and Auto Spell Check
**Known.** The words are checked by Windows. On Linux it falls back to the browser engine's checker.

- That one has to download its dictionary, which breaks the rule that extensions work offline. Until it has, it may miss every mistake and look as if all is well.
- UK or American can't be chosen: the language list disappears.
- Plan: ship UK and American dictionaries with the app and check against those. Outline Spellcheck uses the same ones, so it is one job for both.
- Code: `electron/spell.js`, `spell` in `electron/preload.js`.

### Dictation
**Known.** The program that turns speech into text (whisper) is shipped as a Windows program only. The code already looks for Linux ones by name.

- Words while still speaking come from `whisper-server`, beside `whisper-cli`: build and ship both. Without it the words come when the speech ends.
- Plan: ship the Linux build. The speech model is plain data; try the same file.
- Code: `electron/voice.js`, `extraResources` in `electron-builder.config.js`.

## Would go wrong

### Document Chain folders
**Known.** Paths are put together with `\`, which Linux doesn't treat as a folder separator.

- The place suggested when saving a chain, or exporting its PDF, would be wrong.
- A chain file saved on Windows with documents in sub-folders won't find them on Linux, since it stores `folder\file`. Storing `/` works on both.
- Code: `folderOf()` in `chain.js`, `chain-dialog.js` and `export.js`; `chain:read` and `chain:write` in `electron/main.js`.

### Files whose names differ only in capitals
**Known.** On Linux `Page.solp` and `page.solp` are two files. The app treats them as one, so with one open, the other wouldn't open.

- Code: `samePath()` in `commands.js`, `openLater()` in `tabs.js`, `keyOf()` in `chain.js`.

### Fonts
**Known.** Type starts in Arial and the interface uses Segoe UI. Neither comes with Linux.

- The interface falls back to the system's font, so spacing will shift a little.
- Documents made on Windows can open with fonts missing, and look different.
- Stand-ins for characters a font lacks are all Windows fonts, so other scripts and emoji may come out blank.
- Plan: ship a free default font or pick a Linux one (Liberation Sans has Arial's widths; Noto covers other scripts).
- Code: `FALLBACKS` in `app/js/fonts.js`, `typeStyle` in `type.js`, `--ui-font` in `styles.css`.

## Needs building

### The installer
**Known.** Only a Windows installer is set up, and `npm run dist` asks for Windows.

- To decide: AppImage (one file, runs on most systems), .deb (Ubuntu, Debian, Mint), Flatpak (the app shops). AppImage first is simplest.
- It is best built on Linux itself, or by an automatic build service.
- The icon is a Windows `.ico`; Linux needs a PNG, also for the window.
- Double-clicking a `.solp` file needs its own setup.

### Printer details
**Known.** The helper that asks a printer for its papers and margins has a Linux half that has never been compiled. Without it, printing uses standard papers and the whole sheet.

- Code: `native/printinfo.c`, `native/build.sh` (needs the CUPS headers).

## To check on a real Linux computer

- **Alt-dragging:** some desktops use Alt-drag to move windows, which would take over Alt-drag to duplicate.
- **Shortcuts:** some desktops keep Ctrl+Alt combinations for themselves.
- **The Claude API key:** it is locked with the system's password store. Some Linux setups have none, so it may be refused or kept less safely.
- **Other agent programs:** where each keeps its settings (`electron/other-agents.js`) has Linux places written down but never tried. From an AppImage the program's own path changes at every start, so what was connected would stop working.
- **Agent Backdoor:** finding Claude Code and Codex when Solipsis is started from an icon, not a terminal.
- **Starting at all:** some newer systems, Ubuntu included, block the browser engine's sandbox for apps not installed the usual way. Never answer this by turning the sandbox off.
- **Copy and paste** of files from the file manager, and pictures from other programs.
- **Fonts list:** that it shows every installed font.
- **Pinch, pen and pressure** input, and high-resolution or mixed screens.
- **Menus:** the magenta "changed" dots.
- **Pause Processes:** on Windows it is a small window lying at the far right of the menu line (`electron/menu-corner.js`, which also has Update). On Linux it's the last item on the menu line instead, with Stop All Processes before it when that is offered.
- **Burn Ward:** its window is laid exactly over ours (`electron/burn-ward.js`). Wayland doesn't let a program place its own windows, so there it may need to be drawn inside the page instead. Check too that it stays behind other programs and doesn't take the keyboard.
- **The name in the dock or taskbar:** on Windows the window says its own name and icon (`taskbarName()` in `electron/main.js`). Linux takes them from the installed `.desktop` file, matched by window class, so run from source it may say Electron.
- **Speed Diagnostic:** that the processor and memory figures (`electron/load.js`) are right.
- **Working from another window:** that Solipsis keeps drawing while covered, so agents can work.

## Smaller things

- Brush libraries: the Adobe folder is only looked for on Windows. Choosing a file still works.
- Tests that use Windows' own fonts skip themselves on Linux, so they pass without checking anything. They need a font we ship.
- EMF export was only checked with Windows' own viewer.

## Should be fine

Drawing, documents, tabs, undo, versions, extensions, and opening and exporting SVG, PNG, PDF, .ai, PSD, EPS and DXF are our own code or shared libraries with no Windows parts found. Every new feature that uses something from Windows gets added to this file.

## COM ports
- `electron/serial.js` names ports as Chromium does: `COM5` on Windows, a device such as `ttyUSB0` on Linux, where the user must also be allowed to use it (the `dialout` group on most systems).
- `electron/laser-link.js` opens the program a laser came with. On Linux most of those programs do not exist, and the file window shows every file, since programs there have no ending.
- Try listing and opening one there; it has only been run on Windows.

## Code editors
- `electron/extension-code.js` looks for VS Code and VSCodium in the usual Linux places, but it has only been run on Windows. Without one it shows the folder. Choose Editor there takes any file, since programs have no ending.

## Updates
- `electron/updater.js` only knows the Windows installer (`…Setup….exe`), and `electron/updating.js`, the window shown while it works, is drawn by Windows' PowerShell. Linux needs a package that updates itself, such as an AppImage, or the system's own package manager.
