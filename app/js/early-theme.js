// The theme last in use, put on before the first paint. Themes come from
// extensions, which start only after the page has loaded, so without this
// the window first shows the app's own look and then changes. The Themes
// extension (app/extensions/themes) keeps what its theme needs under
// "<id>.theme-early" in the page's storage: its stylesheets (the
// extensions' own, under /ext/), the interface's rules in its colours (text)
// and the custom properties it set. Once the
// extensions have started, Themes takes over and this is taken away.
// A classic script, run where it stands in <head>.
(() => {
  let early;
  try { early = JSON.parse(localStorage.getItem(`${location.hostname}.theme-early`) || 'null'); } catch { return; }
  if (!early || typeof early !== 'object') return;
  const sheets = (Array.isArray(early.css) ? early.css : []).filter((href) => typeof href === 'string' && /^\/ext\/[a-z][a-z0-9-]*\/[\w./-]+\.css$/.test(href) && !href.includes('..'));
  if (typeof early.text === 'string') {
    const style = document.createElement('style');
    style.dataset.themeEarly = '';
    style.textContent = early.text;
    document.head.append(style);
  }
  // Written into the page as it is read, so the stylesheets hold the first
  // paint back until they have loaded, as the app's own does.
  for (const href of sheets) document.write(`<link rel="stylesheet" href="${href}" data-theme-early>`);
  const root = document.documentElement, names = [];
  for (const [name, value] of Object.entries(early.props && typeof early.props === 'object' ? early.props : {})) {
    if (!/^--[\w-]+$/.test(name) || typeof value !== 'string') continue;
    root.style.setProperty(name, value);
    names.push(name);
  }
  root.dataset.themeEarly = names.join(' ');
})();
