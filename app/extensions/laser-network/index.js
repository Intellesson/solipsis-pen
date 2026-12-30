// Network Laser: a port that is an address on the user's own network. The
// main process opens it (electron/laser-link.js), after asking the user.

import { addPort } from '/ext/laser-connection/index.js';
import { addMachineField, machineNow } from '/ext/lasercutting/index.js';

export function activate(api) {
  addMachineField(api, { key: 'address', label: 'Network Address', value: '', text: true, title: 'Such as 192.168.1.50' });
  addMachineField(api, { key: 'netPort', label: 'Network Port', value: 23, min: 1, max: 65535, step: 1, title: '23 for most GRBL boards on Wi-Fi' });
  addMachineField(api, { key: 'netKind', label: 'Network Kind', value: 'tcp', options: [['tcp', 'TCP'], ['udp', 'UDP']] });
  addMachineField(api, { key: 'netFrom', label: 'Answers To Port', value: 0, min: 0, max: 65535, step: 1, title: 'UDP only: 0 for any' });
  addPort(api, {
    id: 'network', name: 'Network',
    async open({ hear, closed }) {
      const m = machineNow();
      if (!m.address) throw new Error(`Type ${m.name}'s network address in Window > Laser.`);
      if (!window.bridge?.laser) throw new Error('The network can\'t be reached from here.');
      const link = await window.bridge.laser.open({ host: m.address.trim(), port: m.netPort, kind: m.netKind, from: m.netFrom }, (b) => { let t = ''; for (const c of b) t += String.fromCharCode(c); hear(t); }, closed);
      return { write: (text) => link.write(Uint8Array.from(text, (c) => c.charCodeAt(0) & 255)), close: () => link.close() };
    },
  });
}
