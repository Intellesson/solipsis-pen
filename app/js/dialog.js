// Small in-app dialogs, in place of the system's boxes. ask() shows a form and
// resolves its values plus { button }, the button pressed, or null if
// cancelled. A field is { key, label, value, min, max, step } for a number,
// has options: [[value, label], ...] for a menu, text: true for words, color: true
// for a colour ('#rrggbb'), range: true
// for a slider (min, max, step) or check: true for a checkbox (value true/false).
// preview(values) runs on every change; a string it returns replaces the note. choose(), confirm() and
// notify() are messages with buttons, as alert() and confirm() were. The main
// process asks its questions through choose() too (answerMain()).

const notice = document.getElementById('notice');
document.getElementById('notice-close').addEventListener('click', () => { notice.hidden = true; });

// Shows a list in the corner of the canvas until it is closed, or takes it
// away if the list is empty.
export function tell(title, lines) {
  notice.hidden = !lines.length;
  notice.querySelector('h2').textContent = title;
  notice.querySelector('ul').replaceChildren(...lines.map((l) => Object.assign(document.createElement('li'), { textContent: l })));
}

// preview, if given, gets the values (as resolved, without button) whenever
// a field changes, for a live preview; the caller puts things back on Cancel.
// For the Actions panel: listeners hear every ask() answered (title, values
// or null if cancelled), and replay() queues answers the next ask() calls take
// in turn: { values } answers without showing, { values, show: true } shows
// the dialog with those values filled in.
const askListeners = new Set();
export function onAsk(fn) { askListeners.add(fn); return () => askListeners.delete(fn); }
let replays = [];
export function replay(list) { replays = Array.isArray(list) ? list.slice() : []; }

// waits: work under way asks this, not the user's own command, so pausing takes
// it away (as Cancel, pause.js).
export function ask(title, fields, buttons = ['OK'], note = '', preview = null, { waits = false } = {}) {
  const given = replays.shift();
  if (given?.values) {
    const known = (f) => Object.hasOwn(given.values, f.key) && typeof given.values[f.key] === typeof (f.check ? true : f.options || f.text || f.color ? '' : 0);
    if (!given.show) {
      const out = {};
      for (const f of fields) out[f.key] = known(f) ? given.values[f.key] : f.value;
      out.button = buttons.includes(given.values.button) ? given.values.button : buttons[0];
      return Promise.resolve(out);
    }
    fields = fields.map((f) => (known(f) ? { ...f, value: given.values[f.key] } : f));
  }
  return new Promise((done) => {
    const resolve = (v) => { for (const heard of askListeners) heard(title, v); done(v); };
    const dlg = document.createElement('dialog');
    if (waits) dlg.dataset.waits = '';
    const form = document.createElement('form');
    form.method = 'dialog';
    const h = document.createElement('h2');
    h.textContent = title;
    form.append(h);
    let noteEl = null;
    if (note) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = note;
      form.append(p);
      noteEl = p;
    }
    const inputs = fields.map((f) => {
      const label = document.createElement('label');
      const input = document.createElement(f.options ? 'select' : 'input');
      if (f.check) {
        input.type = 'checkbox';
        input.checked = !!f.value;
        input.style.justifySelf = 'start';
      } else if (f.options) {
        for (const [value, text] of f.options) input.add(new Option(text, value, false, value === f.value));
      } else if (f.color) {
        input.type = 'color';
        input.value = /^#[0-9a-f]{6}$/i.test(f.value) ? f.value : '#000000';
      } else if (f.text) {
        input.type = 'text';
        input.value = f.value ?? '';
        input.maxLength = f.max ?? 200;
      } else {
        input.type = f.range ? 'range' : 'number';
        input.step = f.step ?? (f.range ? 1 : 'any');
        for (const k of ['min', 'max']) if (f[k] !== undefined) input[k] = f[k];
        input.value = f.value;
        input.required = true;
      }
      label.append(f.label, input);
      form.append(label);
      return input;
    });
    const row = document.createElement('div');
    row.className = 'buttons';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dlg.close());
    row.append(cancel, ...[...buttons].reverse().map((text) => {
      const b = document.createElement('button');
      b.value = text;
      b.textContent = text;
      if (text === buttons[0]) b.className = 'default';
      return b;
    }));
    form.append(row);
    dlg.append(form);
    document.body.append(dlg);

    // Enter presses the first button, not whichever comes first on screen.
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
        e.preventDefault();
        form.requestSubmit(row.querySelector('.default'));
      }
    });
    const values = (out = {}) => {
      fields.forEach((f, i) => { out[f.key] = f.check ? inputs[i].checked : f.options || f.text || f.color ? inputs[i].value : Number(inputs[i].value); });
      return out;
    };
    if (preview) {
      form.addEventListener('input', () => {
        if (!inputs.every((i) => i.checkValidity())) return;
        const said = preview(values());
        if (typeof said === 'string' && noteEl) noteEl.textContent = said;
      });
    }
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (!dlg.returnValue) { resolve(null); return; }
      resolve(values({ button: dlg.returnValue }));
    });
    dlg.showModal();
    inputs[0]?.focus();
    inputs[0]?.select?.();
  });
}

// A message with buttons: resolves the index of the one pressed, or cancelId
// for Escape. The default button is on the right and has the focus, so Enter
// presses it. detail is a paragraph under the message (line breaks kept).
export function choose(message, { detail = '', buttons = ['OK'], defaultId = 0, cancelId = buttons.length - 1 } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'message';
    const h = document.createElement('h2');
    h.textContent = message;
    dlg.append(h);
    if (detail) dlg.append(Object.assign(document.createElement('p'), { className: 'detail', textContent: detail }));
    const row = document.createElement('div');
    row.className = 'buttons';
    let answer = cancelId;
    // As the app's other dialogs: Cancel then the default on the right, any
    // other choice (Don't Save) apart on the left.
    const others = buttons.map((text, i) => i).filter((i) => i !== defaultId && i !== cancelId);
    const order = [...others, ...(cancelId !== defaultId && buttons[cancelId] != null ? [cancelId] : []), defaultId];
    const made = order.map((i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = buttons[i];
      if (i === defaultId) b.className = 'default';
      b.addEventListener('click', () => { answer = i; dlg.close(); });
      return b;
    });
    row.append(...made.slice(0, others.length));
    if (others.length) row.append(Object.assign(document.createElement('span'), { className: 'grow' }));
    row.append(...made.slice(others.length));
    dlg.append(row);
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(answer);
    });
    dlg.showModal();
    made[made.length - 1].focus();
  });
}

// OK and Cancel: resolves true for OK.
export async function confirm(message, { detail = '', ok = 'OK', cancel = 'Cancel' } = {}) {
  return (await choose(message, { detail, buttons: [ok, cancel], defaultId: 0, cancelId: 1 })) === 0;
}

// A message to read, with OK. A first line ending in a colon is the heading
// and the rest its detail ("Could not save:\nreason").
export function notify(text, detail = '') {
  const t = String(text);
  const at = t.indexOf('\n');
  const [message, rest] = !detail && at > 0 ? [t.slice(0, at).replace(/:$/, '.'), t.slice(at + 1).trim()] : [t, detail];
  return choose(message, { detail: rest, buttons: ['OK'], defaultId: 0, cancelId: 0 });
}

// Questions from the main process (electron/main.js askUser): it hears at
// once that the page took the question, then the answer. A question it marks
// close is the unsaved-changes one, which closing() answers: true to close.
export function answerMain(closing) {
  window.bridge?.onAsk?.(async (id, q) => {
    window.bridge.took(id);
    let n;
    if (q.close) n = (await closing()) ? 1 : 2;
    else n = await choose(String(q.message || ''), { detail: String(q.detail || ''), buttons: (q.buttons || ['OK']).map(String), defaultId: q.defaultId ?? 0, cancelId: q.cancelId ?? 0 });
    window.bridge.answer(id, n);
  });
}
