// Shape Laser Settings: a Properties section for obj.ext['laser-shape'], which
// the medium reads when it makes a job.

import { isArt } from '/js/doc.js';
import { cutFields, SHAPE, make, form } from '/ext/lasercutting/index.js';

const KEYS = ['speed', 'power', 'passes'];

export function activate(api) {
  const { checkpoint, changed, selectedObjects } = api.editor, chosen = () => selectedObjects().filter(isArt);
  let ui = null;
  api.properties.add({
    id: 'laser-shape', title: 'Laser', when: (kind, objs) => kind !== 'none' && kind !== 'artboard' && !!objs?.some(isArt),
    mount(el) {
      const host = make('div');
      el.append(host);
      ui = form(host, (key, v) => {
        checkpoint();
        for (const o of chosen()) {
          const { [key]: _, ...own } = o.ext?.[SHAPE] || {}, { [SHAPE]: __, ...ext } = o.ext || {};
          if (v !== null) own[key] = v;
          if (Object.keys(own).length) ext[SHAPE] = own;
          if (Object.keys(ext).length) o.ext = ext; else delete o.ext;
        }
        changed();
      });
    },
    render() {
      const list = chosen().map((o) => o.ext?.[SHAPE] || {});
      ui?.draw(KEYS.map((k) => cutFields.get(k)).filter(Boolean), (k) => ({ value: list.length && list.every((v) => v[k] === list[0][k]) ? list[0][k] : undefined, own: list.some((v) => k in v) }));
    },
  });
}
