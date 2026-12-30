// The agents' save_file: runs a command that saves or exports, says beforehand
// where the file goes (electron/save-place.js) and fills in the forms on the way
// as asked, since a save window needs a person. Questions are left to the user.

const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim();
const labelOf = (el) => { const l = el.closest('label'); if (!l) return el.name || ''; const c = l.cloneNode(true); for (const x of c.querySelectorAll('select, input')) x.remove(); return c.textContent; };

// Fills a form's fields from options ({ label: value }), marking the used ones.
function fill(dlg, options, used) {
  for (const [want, v] of Object.entries(options)) {
    const all = [...dlg.querySelectorAll('select, input')].filter((x) => !x.closest('[hidden]'));
    const el = all.find((x) => words(labelOf(x)) === words(want) || x.name === want);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = v === true || /^(true|yes|on)$/i.test(v);
    else if (el.tagName === 'SELECT') {
      const o = [...el.options].find((x) => words(x.textContent) === words(v) || x.value === String(v));
      if (!o) throw new Error(`${want} can be: ${[...el.options].map((x) => x.textContent).join(', ')}.`);
      el.value = o.value;
    } else el.value = String(v);
    used.add(want);
    for (const kind of ['input', 'change']) el.dispatchEvent(new Event(kind, { bubbles: true }));
  }
}

// run(): does the command. Resolves { file, said } once it is done: what the app's
// messages said on the way. Throws if nothing was saved.
export async function saveFile({ file, options = {}, run }) {
  const to = await window.bridge.saveTo(file);
  if (to.why) throw new Error(to.why);
  const seen = new Set(document.querySelectorAll('dialog[open]')), used = new Set(), said = [];
  let wrong = null;
  const look = () => {
    for (const dlg of document.querySelectorAll('dialog[open]')) {
      if (seen.has(dlg)) continue;
      const go = dlg.querySelector('button.default'), buttons = dlg.querySelectorAll('button');
      if (!go) continue;
      seen.add(dlg);
      if (dlg.classList.contains('message')) {
        // Told, not asked: passed on. "Show in Folder" beside OK is the same.
        if (buttons.length === 1 || [...buttons].some((b) => b.textContent === 'Show in Folder')) { said.push(dlg.innerText.replace(/\s*\n\s*(OK|Show in Folder)(?=\n|$)/g, '').trim()); go.click(); }
        continue;
      }
      if (!dlg.querySelector('form')) continue;
      try { fill(dlg, options, used); go.click(); } catch (err) { wrong = err; dlg.close(); }
    }
  };
  const timer = setInterval(look, 60);
  let made;
  try { await run(); } finally { clearInterval(timer); ({ made } = await window.bridge.saveTo('')); }
  if (wrong) throw wrong;
  if (!made) throw new Error(`Nothing was saved.${said.length ? ` The app said: ${said.join(' ')}` : ''}`);
  const over = Object.keys(options).filter((k) => !used.has(k));
  if (over.length) said.push(`There was no setting called ${over.join(', ')}; the rest were as the app had them.`);
  return { file: to.file, said };
}
