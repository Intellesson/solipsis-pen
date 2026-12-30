// What the built-in tools, panels and menu items are for, from the Tools
// Library's catalogue: { tool, panel, command } maps of id -> { words, icon }.
import { PARTS } from '/js/library-parts.js';

export const known = { tool: new Map(), panel: new Map(), command: new Map() };
for (const p of PARTS) {
  const it = { words: [p.name, p.description, ...p.features].filter(Boolean).join(' '), icon: p.icon };
  if (p.kind === 'tool') known.tool.set(p.tool, it);
  if (p.kind === 'panel') known.panel.set(p.panel, it);
  for (const c of p.commands) if (!known.command.has(c)) known.command.set(c, it);
}
