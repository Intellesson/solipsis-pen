// Text on the page that can be highlighted (the Agent Backdoor's chat, a
// notice): while some is, Copy and Select All are for it, not for the artwork,
// from the keys, the Edit menu and its own right-click menu. A press anywhere
// else lets go of it, so the next Copy is the artwork's again.

const HOLDERS = '#claude-log, #claude-connect, #notice';

const elementOf = (n) => (n?.nodeType === 1 ? n : n?.parentElement) || null;
const readable = (el) => !!el && /^(text|all)$/.test(getComputedStyle(el).userSelect);
const isField = (el) => !!el?.closest?.('input, textarea, select, [contenteditable]');

let pressed = null;   // the text last pressed on, for Select All

const highlighted = () => {
  const s = getSelection();
  return !!s && !s.isCollapsed && !!String(s).trim() && readable(elementOf(s.anchorNode));
};

function selectAll(holder) {
  const r = document.createRange(), s = getSelection();
  r.selectNodeContents(holder);
  s.removeAllRanges();
  s.addRange(r);
}

// Does an Edit command on the page's text, if it is what the user is on.
// Returns whether it was.
export function onPageText(id) {
  if (id === 'edit.select-all' && pressed?.isConnected) { selectAll(pressed); return true; }
  if (id !== 'edit.copy' && id !== 'edit.cut') return false;
  if (!highlighted()) return false;
  document.execCommand('copy');
  return true;
}

// Whether a key press is Ctrl+C, or the Ctrl before it, for highlighted text.
// Those go before what else takes keys (type being edited, an agent's call, a
// file loading), which would leave the text uncopied.
export function pageTextKey(e) {
  if (e.type !== 'keydown' || e.altKey || e.shiftKey || isField(document.activeElement) || !highlighted()) return false;
  return e.key === 'Control' || e.key === 'Meta' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c');
}

document.addEventListener('pointerdown', (e) => {
  const el = elementOf(e.target);
  if (el?.closest('.flyout.menu')) return;
  pressed = readable(el) && !isField(el) ? el.closest(HOLDERS) : null;
  if (!pressed && !el?.closest('#claude') && highlighted()) getSelection().removeAllRanges();
}, true);

document.addEventListener('contextmenu', (e) => {
  const el = elementOf(e.target), holder = el?.closest(HOLDERS);
  if (!holder || isField(el) || !readable(el)) return;
  e.preventDefault();
  import('./popup.js').then(({ popup }) => popup(e.clientX, e.clientY, [
    ['Copy', highlighted() ? () => onPageText('edit.copy') : null],
    ['Select All', () => selectAll(holder)],
  ]));
});
