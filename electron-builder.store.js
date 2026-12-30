// The package for the Microsoft Store (npm run store): the same program as an
// .appx, which the Store signs itself. It is only built here; it is sent in by
// hand in Partner Center, which also gives identityName and publisher ("Product
// identity"): put them in app/brand.json as "store": { "identityName": "…",
// "publisher": "CN=…" }. Until then stand-ins do for trying it here. Its pictures
// are in build/appx.
//
// Files are kept where the ordinary app keeps them. Windows would otherwise give
// a packaged app a hidden copy of AppData, which code editors, agents and the
// Creative Suite couldn't see and which is deleted with the app. That takes
// unvirtualizedResources, which Microsoft asks a reason for when it is sent in,
// as for runFullTrust (an ordinary desktop program).

const fs = require('fs');
const path = require('path');
const base = require('./electron-builder.config');
const brand = require('./electron/brand');

const kits = 'C:/Program Files (x86)/Windows Kits/10/bin/10.0.26100.0/x64';   // knows the newer parts of the manifest
if (fs.existsSync(kits)) process.env.ELECTRON_BUILDER_WINDOWS_KITS_PATH ??= path.normalize(kits);

// The Store takes no version that starts with 0. STORE_TEST=1 builds one to try, as 1.x.
const { version } = require('./package.json'), early = version.startsWith('0.');
if (early && !process.env.STORE_TEST) throw new Error(`The Store takes no version that starts with 0 (this is ${version}). STORE_TEST=1 builds one to try here.`);

module.exports = {
  ...base,
  extraMetadata: { ...base.extraMetadata, description: brand.tagline, ...(early ? { version: version.replace(/^0/, '1') } : {}) },
  directories: { output: 'dist/store' },
  win: { ...base.win, target: [{ target: 'appx', arch: ['x64'] }] },
  appx: {
    identityName: brand.store?.identityName || `Test.${brand.name.replace(/\W/g, '')}`,
    applicationId: brand.name.replace(/\W/g, ''),
    publisher: brand.store?.publisher || 'CN=Test',
    displayName: brand.name,
    publisherDisplayName: brand.publisher,
    backgroundColor: 'transparent',
    languages: ['en-GB', 'en-US'],
    minVersion: '10.0.19041.0',
    maxVersionTested: '10.0.26100.0',
    capabilities: ['runFullTrust', 'unvirtualizedResources'],
  },
  appxManifestCreated: async (file) => {
    let s = fs.readFileSync(file, 'utf8');
    const put = (from, to) => { if (!s.includes(from)) throw new Error(`The manifest has no ${from}`); s = s.replace(from, to); };
    put('<Package\n', '<Package IgnorableNamespaces="desktop6"\n   xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"\n');
    put('</Properties>', '  <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>\n  </Properties>');
    fs.writeFileSync(file, s);
  },
};
