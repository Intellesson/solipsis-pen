// Build settings for electron-builder (npm run pack / npm run dist), here
// rather than in package.json so the program's name comes from app/brand.json.
// The appId follows the id: a new id installs as a new program beside the old.

const brand = require('./electron/brand');

module.exports = {
  appId: brand.appId,
  productName: brand.name,
  copyright: `Copyright (C) 2026 ${brand.publisher}`,
  // What the packaged package.json says, so Electron's defaults agree.
  extraMetadata: { name: brand.id, productName: brand.name },
  directories: { output: 'dist' },
  files: ['electron/**/*', 'app/**/*', 'build/icon.ico', 'package.json'],
  // The page's files stay plain files too, so an agent changing the app can
  // read the shipped source (agent runs are given app.asar.unpacked/app).
  asarUnpack: ['app/**/*'],
  // The printer helper (native/printinfo.c), beside the app's resources. Build
  // it first with npm run native; without it, printing still works, but with
  // the standard papers and no printable area.
  // Speech to text for voice calls (electron/voice.js): whisper.cpp's
  // whisper-cli and whisper-server (words while still speaking) and the libraries they load. The model
  // is downloaded into the user data folder when the user asks.
  // Text to speech (electron/speak.js): Piper, its libraries and espeak-ng's
  // data, and the voices in native/piper/voices/ (more can go in voices/ in
  // the user data folder).
  extraResources: [
    { from: 'LICENSE', to: 'LICENSE.txt' },
    { from: 'NOTICES.txt', to: 'NOTICES.txt' },
    { from: 'native/build', to: 'native', filter: ['printinfo', 'printinfo.exe'] },
    { from: 'native/whisper/bin/Release', to: 'whisper', filter: ['whisper-cli.exe', 'whisper-server.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-*.dll'] },
    { from: 'native/piper/piper', to: 'piper', filter: ['piper.exe', '*.dll', 'libtashkeel_model.ort', 'espeak-ng-data/**/*'] },
    { from: 'native/piper/voices', to: 'piper-voices', filter: ['*.onnx', '*.onnx.json'] },
  ],
  // Documents under a former id's extension still open with a double-click.
  fileAssociations: [...brand.exts.map((ext) => ({ ext, name: brand.docType, role: 'Editor' })), { ext: brand.packExt, name: `${brand.name} Extension Package`, role: 'Viewer' }],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // The program's icon (16 to 256 px), also the window's (main.js).
    icon: 'build/icon.ico',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: brand.name,
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
  },
};
