// The computer's serial (COM) ports, for whatever in the page talks to a
// machine. Chromium asks which port a page may have as requestPort() is called;
// the page has said which first (serial:want), by the name the user knows it by
// (COM5). Nobody having said, none is given: never just the first there is.

const NAME = /^[\w./ -]{1,100}$/;
// A Bluetooth device by its address: not a COM port, though Chromium lists it too.
const ADDRESS = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
const plain = (v) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 120);

// allowed(url): whether a page is ours.
function serial({ session, ipcMain, allowed, powerSaveBlocker }) {
  const wanted = new Map(), listing = new Map();   // by the page's id

  session.on('select-serial-port', (e, ports, wc, callback) => {
    e.preventDefault();
    const id = wc?.id, list = listing.get(id);
    if (list) { listing.delete(id); list(ports); callback(''); return; }
    const name = wanted.get(id);
    wanted.delete(id);
    callback(allowed(wc?.getURL?.() || '') && name ? ports.find((p) => p.portName === name)?.portId || '' : '');
  });

  // [{ name: 'COM5', label: 'USB-SERIAL CH340', usb }], USB ones first.
  ipcMain.handle('serial:list', async (e) => {
    const wc = e.sender;
    if (!allowed(wc.getURL()) || listing.has(wc.id)) return [];
    const ports = await new Promise((done) => {
      const timer = setTimeout(() => { listing.delete(wc.id); done([]); }, 4000);
      listing.set(wc.id, (p) => { clearTimeout(timer); done(p); });
      // As if pressed: the list only comes with the question.
      wc.executeJavaScript('navigator.serial.requestPort().then(() => 0, () => 0)', true).catch(() => {});
    });
    return ports.map((p) => ({ name: plain(p.portName), label: plain(p.displayName), usb: !!p.vendorId })).filter((p) => p.name && !ADDRESS.test(p.name))
      .sort((a, b) => b.usb - a.usb || a.name.localeCompare(b.name, undefined, { numeric: true }));
  });
  // The port the next requestPort() is to get.
  ipcMain.handle('serial:want', (e, name) => {
    if (!allowed(e.sender.getURL()) || typeof name !== 'string' || !NAME.test(name)) return false;
    wanted.set(e.sender.id, name);
    return true;
  });
  // While a machine is at work the computer doesn't go to sleep.
  let awake = null;
  const rest = () => { if (awake !== null && powerSaveBlocker.isStarted(awake)) powerSaveBlocker.stop(awake); awake = null; };
  ipcMain.handle('serial:awake', (e, on) => {
    if (!allowed(e.sender.getURL())) return false;
    rest();
    if (on === true) { awake = powerSaveBlocker.start('prevent-app-suspension'); e.sender.once('destroyed', rest); }
    return true;
  });
  return { working: () => awake !== null };
}

module.exports = { serial };
