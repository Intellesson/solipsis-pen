// The voice call button's menu (right-click, or the triangle in its corner):
// the voices (Piper's only: Windows' just stand in when there are none), the
// speed, and Preview, which says a short sentence as chosen. Picking a voice
// or a speed says it too. Drawn as the prompt box's other menus (the model's,
// the mode's).

import { voices, getChoice, setChoice, currentVoice, SPEEDS } from './speech.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const speedName = (s) => `${s}×`;

let languages = null;
function language(code) {
  try {
    languages ||= new Intl.DisplayNames(['en'], { type: 'language' });
    return languages.of(code) || code;
  } catch { return code; }
}

// preview(text): says text, as the call would.
export function voiceMenu(button, { preview }) {
  const el = document.createElement('div');
  el.className = 'claude-menu voice-menu';
  el.hidden = true;
  (button.closest('.claude-foot') || document.body).append(el);

  async function render() {
    const list = (await voices()).filter((v) => v.engine === 'piper');
    const cur = await currentVoice();
    const { speed } = getChoice();
    el.innerHTML = `${list.length ? `<div class="claude-menu-head"><span>Voice</span></div>${list.map((v) => `<button data-voice="${esc(v.id)}" class="${v.id === cur?.id ? 'active' : ''}"><span><b>${esc(v.name)}</b><small>${esc(language(v.lang))}</small></span><i>✓</i></button>`).join('')}` : ''}
      <div class="claude-menu-head"><span>Speed</span></div>
      <div class="claude-efforts">${SPEEDS.map((s) => `<button data-speed="${s}" class="${s === speed ? 'active' : ''}">${speedName(s)}</button>`).join('')}</div>
      <button data-preview><span><b>Preview</b></span></button>`;
  }

  async function say() {
    const v = await currentVoice();
    preview(v ? `Hi, I'm ${v.name.replace(/\s*\(.*\)$/, '').split(' ')[0]}. This is how fast I talk.` : 'This is how fast I talk.');
  }

  el.addEventListener('click', (e) => {
    const v = e.target.closest('[data-voice]'), s = e.target.closest('[data-speed]'), p = e.target.closest('[data-preview]');
    if (v) setChoice({ voice: v.dataset.voice });
    else if (s) setChoice({ speed: Number(s.dataset.speed) });
    else if (!p) return;
    render();
    say();
  });
  const outside = (e) => { if (!el.hidden && !el.contains(e.target) && !button.contains(e.target)) close(); };
  document.addEventListener('pointerdown', outside);

  function open() {
    // One menu at a time in the prompt box.
    for (const m of el.parentElement.querySelectorAll('.claude-menu')) m.hidden = m !== el;
    el.hidden = false;
    render();
  }
  function close() { el.hidden = true; }

  return {
    isOpen: () => !el.hidden,
    toggle: () => (el.hidden ? open() : close()),
    close,
    dispose() {
      document.removeEventListener('pointerdown', outside);
      el.remove();
    },
  };
}
