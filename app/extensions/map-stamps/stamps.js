// The stamps themselves, drawn on a square of 100 units centred on 0, 0
// (y down). Pure: each is { id, name, group, size (squares across), parts },
// a part being [path data, fill, line, line width]. Battle map things are
// seen from above, the signs of a travel map from the side.

const r1 = (v) => +v.toFixed(1);
const R = (x, y, w, h, r = 0) => (r ? `M${x + r} ${y}h${w - r * 2}a${r} ${r} 0 0 1 ${r} ${r}v${h - r * 2}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - r * 2)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - r * 2)}a${r} ${r} 0 0 1 ${r} ${-r}Z` : `M${x} ${y}h${w}v${h}h${-w}Z`);
const E = (x, y, a, b = a) => `M${x - a} ${y}a${a} ${b} 0 1 0 ${a * 2} 0a${a} ${b} 0 1 0 ${-a * 2} 0Z`;
const P = (...p) => { let d = ''; for (let i = 0; i < p.length; i += 2) d += `${i ? 'L' : 'M'}${p[i]} ${p[i + 1]}`; return `${d}Z`; };
// Lines, each from one place to another.
const L = (...p) => { let d = ''; for (let i = 0; i < p.length; i += 2) d += `${i % 4 ? 'L' : 'M'}${p[i]} ${p[i + 1]}`; return d; };
const star = (n, a, b, turn = 0, x = 0, y = 0) => P(...Array.from({ length: n * 2 }, (_, i) => { const g = (i / n) * Math.PI + turn, q = i % 2 ? b : a; return [r1(x + Math.sin(g) * q), r1(y - Math.cos(g) * q)]; }).flat());
const lobes = (n, a, b, x = 0, y = 0, turn = 0) => {
  let d = '';
  for (let i = 0; i <= n; i++) { const g = (i / n) * Math.PI * 2 + turn, px = r1(x + Math.cos(g) * a), py = r1(y + Math.sin(g) * a); if (!i) { d = `M${px} ${py}`; continue; } const h = g - Math.PI / n; d += `Q${r1(x + Math.cos(h) * b)} ${r1(y + Math.sin(h) * b)} ${px} ${py}`; }
  return `${d}Z`;
};
const ring = (n, a, make) => Array.from({ length: n }, (_, i) => { const g = (i / n) * Math.PI * 2; return make(r1(Math.cos(g) * a), r1(Math.sin(g) * a), g); }).join('');

const INK = '#2b2118', WOOD = '#9a6b3f', DARK = '#6b4526', PALE = '#c79a63', STONE = '#a7a096', SHADE = '#7d766c', LIGHT = '#d0c9bd', IRON = '#5a6068', RED = '#a8382f', GOLD = '#e0b04a', LEAF = '#6f9a45', DEEP = '#48702f', WATER = '#6fa8c0', CLOTH = '#e8dcc0';
const list = [];
let group = '';
const S = (id, name, size, ...parts) => list.push({ id, name, group, size, parts });

group = 'Nature';
S('tree', 'Tree', 2, [lobes(9, 40, 54), LEAF, INK, 3], [lobes(7, 24, 34, -6, -7, 0.4), '#86b356'], [E(0, 0, 5), DARK, INK, 2]);
S('autumn-tree', 'Autumn Tree', 2, [lobes(9, 40, 54, 0, 0, 0.3), '#c9782f', INK, 3], [lobes(7, 24, 34, -6, -7), '#e09a45'], [E(0, 0, 5), DARK, INK, 2]);
S('pine', 'Pine Tree', 2, [star(9, 46, 28), DEEP, INK, 3], [star(9, 32, 18, 0.35), '#5b8740', INK, 1.5], [star(9, 17, 9), '#74a050', INK, 1.5]);
S('dead-tree', 'Dead Tree', 2, ['M0 0L-14 -24L-34 -32M-14 -24L-10 -44M0 0L26 -20L30 -42M26 -20L44 -18M0 0L22 24L20 44M22 24L42 26M0 0L-22 18L-44 14M-22 18L-26 42', 'none', INK, 9], ['M0 0L-14 -24L-34 -32M-14 -24L-10 -44M0 0L26 -20L30 -42M26 -20L44 -18M0 0L22 24L20 44M22 24L42 26M0 0L-22 18L-44 14M-22 18L-26 42', 'none', '#8a7560', 5], [E(0, 0, 10), '#8a7560', INK, 2.5]);
S('bush', 'Bush', 1, [lobes(7, 30, 45), LEAF, INK, 4], [lobes(5, 14, 24, -4, -5), '#8dba5d']);
S('flowers', 'Flowers', 1, [ring(5, 26, (x, y) => E(x, y, 9)), '#d56a8c', INK, 2.5], [E(0, 0, 10), '#e6c14f', INK, 2.5], [ring(5, 26, (x, y) => E(x, y, 3)), '#f4e08a']);
S('rock', 'Rock', 1, [P(-36, 8, -26, -22, 2, -34, 28, -20, 38, 10, 20, 30, -18, 32), STONE, INK, 4], [P(-26, -22, 2, -34, 28, -20, 8, -6, -14, -4), LIGHT], [L(8, -6, 20, 30, 8, -6, 28, -20), 'none', SHADE, 2.5]);
S('boulders', 'Boulders', 2, [P(-44, 10, -34, -18, -8, -26, 10, -8, 4, 18, -26, 26), STONE, INK, 3], [P(-34, -18, -8, -26, -4, -12, -22, -6), LIGHT], [P(4, 4, 18, -18, 40, -10, 42, 14, 22, 24), '#989187', INK, 3], [P(-8, 26, 4, 18, 18, 26, 14, 40, -4, 40), LIGHT, INK, 3]);
S('log', 'Log', 2, [R(-44, -12, 82, 24, 4), WOOD, INK, 3], [L(-36, -4, 24, -4, -30, 5, 14, 5), 'none', DARK, 2], [E(38, 0, 7, 12), PALE, INK, 3], [E(38, 0, 3, 6), 'none', DARK, 1.5]);
S('stump', 'Stump', 1, [star(7, 36, 28), DARK, INK, 3], [E(0, 0, 24), PALE, INK, 3], [E(0, 0, 15), 'none', DARK, 2], [E(1, 0, 6), 'none', DARK, 2]);
S('mushrooms', 'Mushrooms', 1, [E(-14, -8, 20), RED, INK, 3], [E(18, 14, 14), RED, INK, 3], [E(-20, -14, 4) + E(-8, -4, 5) + E(-8, -18, 3) + E(14, 10, 3) + E(22, 18, 3), CLOTH]);

group = 'Furniture';
S('table', 'Table', 2, [R(-46, -24, 92, 48, 3), WOOD, INK, 3], [L(-46, -8, 46, -8, -46, 8, 46, 8), 'none', DARK, 2]);
S('round-table', 'Round Table', 1, [E(0, 0, 40), WOOD, INK, 4], [E(0, 0, 32), 'none', DARK, 2.5], [L(-30, -11, 30, -11, -32, 6, 32, 6), 'none', DARK, 2]);
S('feast', 'Laid Table', 3, [R(-48, -16, 96, 32, 2), WOOD, INK, 2], [R(-46, -7, 92, 14), RED], [E(-34, -11, 3.5) + E(-12, -11, 3.5) + E(12, -11, 3.5) + E(34, -11, 3.5) + E(-34, 11, 3.5) + E(-12, 11, 3.5) + E(12, 11, 3.5) + E(34, 11, 3.5), CLOTH, INK, 1], [E(0, 0, 6, 4), GOLD, INK, 1]);
S('chair', 'Chair', 1, [R(-22, -18, 44, 42, 4), WOOD, INK, 4], [R(-24, -28, 48, 12, 4), DARK, INK, 4]);
S('bench', 'Bench', 2, [R(-46, -10, 92, 20, 3), WOOD, INK, 3], [L(-46, 0, 46, 0), 'none', DARK, 2]);
S('throne', 'Throne', 1, [R(-32, -30, 64, 64, 4), STONE, INK, 4], [R(-22, -14, 44, 42, 4), RED, INK, 3], [R(-34, -38, 68, 18, 4), GOLD, INK, 3], [E(0, -29, 5), RED, INK, 2]);
S('bed', 'Bed', 2, [R(-26, -46, 52, 92, 4), DARK, INK, 3], [R(-22, -40, 44, 82, 3), CLOTH, INK, 2], [R(-18, -37, 36, 17, 5), '#ffffff', INK, 2], [R(-22, -12, 44, 54, 2), '#5d7fa3', INK, 2], [R(-22, -12, 44, 9), '#86a4c2', INK, 2]);
S('bookshelf', 'Bookshelf', 2, [R(-48, -14, 96, 28, 2), DARK, INK, 3], [R(-44, -9, 9, 20) + R(-20, -9, 7, 20) + R(6, -9, 10, 20) + R(31, -9, 7, 20), RED, INK, 1.5], [R(-34, -9, 7, 20) + R(-12, -9, 10, 20) + R(17, -9, 6, 20) + R(38, -9, 6, 20), '#4a6f8f', INK, 1.5], [R(-27, -9, 6, 20) + R(-1, -9, 6, 20) + R(24, -9, 6, 20), GOLD, INK, 1.5]);
S('rug', 'Rug', 3, [R(-46, -30, 92, 60), RED, INK, 2], [R(-41, -25, 82, 50), 'none', GOLD, 2.5], [P(0, -18, 28, 0, 0, 18, -28, 0), '#7a2620', GOLD, 2], [P(0, -8, 12, 0, 0, 8, -12, 0), GOLD]);
S('fireplace', 'Fireplace', 2, [R(-46, -24, 92, 44, 2), STONE, INK, 3], [R(-28, -14, 56, 34), '#38302b', INK, 2.5], [star(6, 17, 9, 0, 0, 4), '#e2662a'], [star(6, 9, 5, 0.4, 0, 5), '#ffd15c']);
S('barrel', 'Barrel', 1, [E(0, 0, 32), WOOD, INK, 4], [E(0, 0, 24), PALE, DARK, 3], [L(-22, -9, 22, -9, -23, 8, 23, 8), 'none', DARK, 2], [E(8, -1, 3.5), INK]);
S('barrels', 'Barrels', 2, ...[[-20, -14], [20, -12], [0, 20]].flatMap(([x, y]) => [[E(x, y, 19), WOOD, INK, 2.5], [E(x, y, 14), PALE, DARK, 2], [L(x - 13, y - 4, x + 13, y - 4, x - 13, y + 5, x + 13, y + 5), 'none', DARK, 1.3]]));
S('crate', 'Crate', 1, [R(-34, -34, 68, 68, 2), PALE, INK, 4], [R(-26, -26, 52, 52), WOOD, DARK, 3], [P(-26, -20, -20, -26, 26, 20, 20, 26), PALE, DARK, 2.5]);
S('sacks', 'Sacks', 1, [lobes(6, 19, 26, -14, -8), '#c8b083', INK, 3], [lobes(6, 17, 23, 16, 12, 0.4), '#b89e6e', INK, 3], [E(-14, -8, 5) + E(16, 12, 5), '#8e774b', INK, 2]);
S('chest', 'Chest', 1, [R(-34, -24, 68, 48, 4), WOOD, INK, 4], [L(-34, -4, 34, -4), 'none', INK, 3], [R(-26, -24, 8, 48) + R(18, -24, 8, 48), GOLD, INK, 2], [R(-7, -9, 14, 14, 2), GOLD, INK, 2.5]);
S('cauldron', 'Cauldron', 1, [E(0, 0, 34), '#3a3f45', INK, 4], [E(0, 0, 25), '#6fae4e', INK, 3], [E(-8, -6, 5) + E(9, 4, 6) + E(-3, 11, 3), '#a6db7d']);
S('anvil', 'Anvil', 1, [E(0, 0, 30), DARK, INK, 3], ['M-40 -8L-14 -12H28V12H-14Z', IRON, INK, 3], [R(8, -8, 14, 16), '#7b828b', INK, 2]);

group = 'Dungeon';
S('pillar', 'Pillar', 1, [R(-34, -34, 68, 68, 3), SHADE, INK, 4], [E(0, 0, 28), LIGHT, INK, 3.5], [E(0, 0, 19), STONE, SHADE, 2.5]);
S('statue', 'Statue', 1, [R(-38, -38, 76, 76, 3), STONE, INK, 4], [E(0, 2, 28, 16), LIGHT, INK, 3], [E(0, -2, 11), '#e5dfd4', INK, 3], [L(22, 10, 32, -28), 'none', INK, 5]);
S('altar', 'Altar', 2, [R(-46, -26, 92, 52, 2), STONE, INK, 3], [R(-14, -26, 28, 52), RED, INK, 2], [E(0, 0, 9), GOLD, INK, 2], [E(-34, -14, 4) + E(-34, 14, 4) + E(34, -14, 4) + E(34, 14, 4), '#ffd873', INK, 1.5]);
S('stairs', 'Stairs', 2, [R(-34, -46, 68, 92), SHADE, INK, 3], ...[0, 1, 2, 3, 4, 5].map((i) => [R(-34, -46 + i * 15.3, 68, 15.3), ['#e0dacf', '#cbc4b8', '#b5aea2', '#9d968b', '#857e74', '#6c665d'][i], INK, 2]));
S('spiral-stairs', 'Spiral Stairs', 2, [E(0, 0, 44), STONE, INK, 3], [ring(12, 1, (x, y) => `M${r1(x * 11)} ${r1(y * 11)}L${r1(x * 44)} ${r1(y * 44)}`), 'none', INK, 2], [E(0, 0, 11), '#4a443d', INK, 2.5]);
S('ladder', 'Ladder', 1, [L(-16, -44, -16, 44, 16, -44, 16, 44), 'none', INK, 9], [L(-16, -44, -16, 44, 16, -44, 16, 44), 'none', WOOD, 5], [L(-16, -30, 16, -30, -16, -10, 16, -10, -16, 10, 16, 10, -16, 30, 16, 30), 'none', PALE, 5]);
S('trapdoor', 'Trapdoor', 1, [R(-38, -38, 76, 76), DARK, INK, 4], [R(-31, -31, 62, 62), WOOD, INK, 2.5], [L(-10, -31, -10, 31, 10, -31, 10, 31), 'none', DARK, 3], [E(0, 18, 7), 'none', IRON, 4]);
S('pit', 'Pit', 1, [P(-42, -34, -10, -42, 36, -38, 42, 4, 34, 40, -14, 42, -40, 30), '#5d544b', INK, 4], [P(-32, -24, -8, -31, 26, -28, 31, 4, 25, 29, -10, 31, -29, 22), '#1d1917']);
S('spikes', 'Spike Trap', 1, [R(-40, -40, 80, 80), SHADE, INK, 4], [[-20, 0, 20].flatMap((x) => [-20, 0, 20].map((y) => P(x - 7, y + 8, x, y - 11, x + 7, y + 8))).join(''), '#d5dade', INK, 2]);
S('coffin', 'Coffin', 2, [P(-14, -46, 14, -46, 24, -20, 14, 46, -14, 46, -24, -20), WOOD, INK, 3], [P(-9, -39, 9, -39, 17, -19, 9, 39, -9, 39, -17, -19), PALE, DARK, 2], [L(0, -28, 0, 6, -9, -16, 9, -16), 'none', DARK, 4]);
S('bones', 'Bones', 1, ['M-12 0L30 24M-10 22L28 -2', 'none', INK, 10], ['M-12 0L30 24M-10 22L28 -2', 'none', '#eee6d4', 6], [E(-14, -14, 18, 17), '#eee6d4', INK, 3], [R(-21, -2, 14, 10, 2), '#eee6d4', INK, 2.5], [E(-20, -14, 4.5) + E(-8, -14, 4.5), INK]);
S('web', 'Spider Web', 1, [ring(8, 1, (x, y) => `M0 0L${r1(x * 46)} ${r1(y * 46)}`), 'none', '#e9e9e9', 2], [[16, 28, 40].map((q) => ring(8, 1, (x, y, g) => `M${r1(x * q)} ${r1(y * q)}Q${r1(Math.cos(g + Math.PI / 8) * q * 0.8)} ${r1(Math.sin(g + Math.PI / 8) * q * 0.8)} ${r1(Math.cos(g + Math.PI / 4) * q)} ${r1(Math.sin(g + Math.PI / 4) * q)}`)).join(''), 'none', '#e9e9e9', 1.6]);
S('torch', 'Torch', 1, [E(0, 0, 30), '#ffb347'], [L(0, 34, 0, 4), 'none', INK, 11], [L(0, 34, 0, 4), 'none', WOOD, 6], ['M0 -30C18 -10 14 8 0 8C-14 8 -18 -10 0 -30Z', '#e2562a', INK, 2.5], ['M0 -14C8 -4 6 4 0 4C-6 4 -8 -4 0 -14Z', '#ffe08a']);
S('sarcophagus', 'Tomb', 2, [R(-28, -46, 56, 92, 3), SHADE, INK, 3], [R(-20, -38, 40, 76, 3), LIGHT, INK, 2.5], [E(0, -22, 9), STONE, INK, 2], [P(-11, -10, 11, -10, 7, 32, -7, 32), STONE, INK, 2]);
S('magic-circle', 'Magic Circle', 3, [E(0, 0, 45), 'none', '#8a5bd6', 3], [E(0, 0, 38), 'none', '#8a5bd6', 1.5], [star(5, 38, 14.5), 'none', '#8a5bd6', 2], [E(0, 0, 10), 'none', '#8a5bd6', 1.5]);

// Tiles fill their square, its ground first (tiles.js). F: with a right way up.
// ground: what it is, so its versions count as one floor; W: solid, a wall of it.
const T = (id, name, ground, ...parts) => { S(id, name, 1, ...parts); Object.assign(list.at(-1), { category: 'floor', tile: true, ground }); }, F = (...a) => { T(...a); list.at(-1).fixed = true; };
const W = (...a) => { T(...a); list.at(-1).category = 'wall'; }, WF = (...a) => { F(...a); list.at(-1).category = 'wall'; };
const D = (...a) => { S(...a); list.at(-1).category = 'detail'; }, O = (...a) => { S(...a); list.at(-1).category = 'overhead'; };
// The edge of a ground: its color and its rim, no more (map-edges draws it).
const G = (ground, name, fill, line, width = 4) => { S(`${ground}-edge`, `${name} Edge`, 1, [lobes(9, 38, 50), fill, line, width]); Object.assign(list.at(-1), { category: 'edge', ground }); };
const ALL = R(-50, -50, 100, 100);
group = 'Floor Tiles';
T('stone-floor', 'Stone Floor', 'stone', [ALL, '#7a736a'], [R(-48.5, -48.5, 47, 47) + R(1.5, 1.5, 47, 47), STONE], [R(1.5, -48.5, 47, 47) + R(-48.5, 1.5, 47, 47), '#b1aaa0'], [L(-40, -42, -22, -42, 12, 44, 30, 44, 10, -12, 18, -20, -36, 34, -30, 40), 'none', '#8f887e', 1.5]);
T('cracked-floor', 'Cracked Floor', 'stone', [ALL, '#7a736a'], [R(-48.5, -48.5, 47, 47) + R(1.5, 1.5, 47, 47), '#a0998f'], [R(1.5, -48.5, 47, 47) + R(-48.5, 1.5, 47, 47), '#aba49a'], ['M-48 -14L-30 -8L-18 -22L-4 -10L8 -18L20 2L14 16L26 28L22 48M20 2L38 -6L48 0M-18 -22L-24 -40', 'none', '#5a534b', 2]);
T('flagstones', 'Flagstones', 'stone', [ALL, '#6f685f'], [P(-48, -48, -12, -48, -16, -18, -48, -14) + P(18, -20, 48, -24, 48, 16, 22, 12) + P(-20, 14, 18, 16, 14, 48, -24, 48), STONE], [P(-8, -48, 48, -48, 48, -28, 16, -24, -12, -20) + P(-48, -10, -14, -14, 14, -18, 18, 12, -48, 10) + P(-48, 14, -24, 14, -28, 48, -48, 48) + P(22, 16, 48, 20, 48, 48, 18, 48), '#b4ada2']);
T('marble-floor', 'Marble Floor', 'marble', [ALL, '#e4dfd6'], [R(-50, -50, 50, 50) + R(0, 0, 50, 50), '#5f6670'], [L(-44, -10, -20, -30, 8, 40, 34, 14), 'none', '#7d8590', 1.5], [L(10, -8, 40, -34, -40, 40, -16, 22), 'none', '#c9c2b6', 1.5]);
F('wood-floor', 'Wood Floor', 'wood', [ALL, WOOD], [R(-50, -25, 100, 25) + R(-50, 25, 100, 25), '#a47648'], [L(-50, -25, 50, -25, -50, 0, 50, 0, -50, 25, 50, 25, -12, -50, -12, -25, 26, -25, 26, 0, -30, 0, -30, 25, 10, 25, 10, 50), 'none', DARK, 2], [L(-40, -38, -22, -38, -4, -12, 14, -12, -14, 12, 8, 12, 20, 38, 40, 38), 'none', '#875c35', 1.5]);
T('cave-floor', 'Cave Floor', 'cave', [ALL, '#857666'], [lobes(7, 20, 27, -20, -18) + lobes(6, 15, 21, 24, 22, 0.5), '#8f8070'], [E(26, -24, 4) + E(-10, 30, 3) + E(34, -14, 2.5) + E(-34, 16, 2.5), '#9f9181', '#665849', 1.2], ['M-36 -30L-24 -20L-28 -8M14 10L26 18L36 14', 'none', '#6d5f51', 1.8]);
T('dirt', 'Dirt', 'dirt', [ALL, '#8a6a48'], [lobes(7, 19, 27, 16, -16) + lobes(6, 14, 20, -24, 22, 0.4), '#94744f'], [E(-24, -26, 3) + E(-4, 8, 2.5) + E(32, 26, 3.5) + E(-36, -2, 2) + E(6, 36, 2), '#6f5338']);
T('sand', 'Sand', 'sand', [ALL, '#d8c08a'], ['M-40 -24Q-24 -32 -8 -24T24 -24M-20 6Q-6 -2 10 6T40 6M-38 34Q-24 26 -10 34T18 34', 'none', '#c5aa72', 2], [E(30, -38, 1.8) + E(-32, -6, 1.8) + E(36, 30, 1.8), '#b59a64']);
T('grass', 'Grass', 'grass', [ALL, '#7fa255'], [lobes(7, 18, 26, -18, 16) + lobes(6, 14, 20, 24, -22, 0.5), '#88ab5c'], ['M-34 -20l-3 -9M-34 -20l0 -11M-34 -20l4 -8M10 -4l-3 -9M10 -4l0 -11M10 -4l4 -8M30 30l-3 -9M30 30l0 -11M30 30l4 -8M-14 38l-3 -9M-14 38l0 -11M-14 38l4 -8', 'none', '#5d8038', 2]);
T('water-tile', 'Water', 'water', [ALL, WATER], ['M-40 -28Q-32 -36 -24 -28T-8 -28M8 -6Q16 -14 24 -6T40 -6M-34 20Q-26 12 -18 20T-2 20M10 38Q18 30 26 38T42 38', 'none', '#8fc0d3', 2.5]);
T('ice', 'Ice', 'ice', [ALL, '#c3dfe8'], [P(-36, -40, 10, -30, -6, 4, -40, -6) + P(12, 10, 40, 4, 34, 38, 4, 32), '#d6ebf2'], [L(-30, 24, -8, 12, 20, -40, 34, -18, -20, -20, -8, -28), 'none', '#f2fafc', 2]);
T('lava', 'Lava', 'lava', [ALL, '#d9521f'], [lobes(7, 19, 28, -16, -14) + lobes(6, 14, 21, 24, 24, 0.5), '#ee7a26'], [lobes(5, 9, 14, -16, -14) + E(24, 24, 8) + E(30, -28, 5) + E(-30, 30, 4), '#ffc24d']);
T('chasm', 'Chasm', 'chasm', [ALL, '#1b1715'], ['M-38 -20L-22 -28M12 -34L30 -26M-28 26L-8 34M18 14L36 8', 'none', '#2b2521', 2.5]);
T('cobbles', 'Cobbles', 'cobbles', [ALL, '#6a645c'], [ring(4, 34, (x, y) => E(x, y, 13)) + E(-24, -24, 11) + E(24, 24, 11) + E(24, -24, 10) + E(-24, 24, 10), '#969086'], [E(0, 0, 14) + E(-43, -43, 7) + E(43, 43, 7) + E(43, -43, 7) + E(-43, 43, 7), '#a39c91']);
T('gravel', 'Gravel', 'gravel', [ALL, '#9a9184'], [E(-34, -30, 5, 4) + E(-10, -38, 4) + E(20, -28, 6, 4) + E(38, -6, 4) + E(-24, 0, 5, 4) + E(6, 4, 6, 5) + E(-38, 28, 4) + E(-8, 34, 6, 4) + E(26, 32, 5), '#847b6e'], [E(-22, -18, 4) + E(4, -16, 4, 3) + E(32, 14, 5, 4) + E(-18, 18, 4) + E(12, 22, 3) + E(40, -36, 3), '#b3aa9c']);
T('mud', 'Mud', 'mud', [ALL, '#5f4a35'], [lobes(7, 19, 27, 14, 16) + lobes(6, 13, 19, -26, -20, 0.4), '#6b543d'], [E(16, 14, 12, 7) + E(-24, -20, 8, 5), '#7d674f'], ['M-40 22L-24 30M8 -36L24 -28', 'none', '#4a3928', 2.5]);
T('farmland', 'Ploughed Field', 'farmland', [ALL, '#7a5a3a'], [R(-50, -42, 100, 9) + R(-50, -17, 100, 9) + R(-50, 8, 100, 9) + R(-50, 33, 100, 9), '#634729'], [ring(4, 30, (x, y) => E(x, y, 2.5)), '#7fa255']);
list.at(-1).fixed = true;
T('snow', 'Snow', 'snow', [ALL, '#edf2f5'], [lobes(7, 18, 26, -16, 14) + lobes(6, 13, 19, 24, -22, 0.5), '#f8fbfc'], ['M-38 -26Q-26 -34 -14 -26M10 30Q22 22 36 30', 'none', '#cfdbe2', 2]);
T('swamp', 'Swamp', 'swamp', [ALL, '#5d6b3f'], [lobes(7, 20, 28, 8, 10), '#4b6157'], ['M-4 6Q4 0 12 6M6 18Q14 12 22 18', 'none', '#7d968a', 2], ['M-34 -18l-3 -12M-34 -18l0 -15M-34 -18l5 -11M34 -30l-3 -10M34 -30l3 -11M-32 38l-3 -11M-32 38l3 -12', 'none', '#87995a', 2.2]);
T('deep-water', 'Deep Water', 'deep-water', [ALL, '#3f6f8c'], ['M-40 -24Q-30 -34 -20 -24T0 -24M4 6Q14 -4 24 6T44 6M-36 34Q-26 24 -16 34T4 34', 'none', '#5a8ba6', 2.5]);
T('acid', 'Acid', 'acid', [ALL, '#86b833'], [lobes(7, 17, 25, -14, 12) + lobes(6, 12, 18, 24, -20, 0.5), '#9fce45'], [E(-14, 10, 6) + E(22, -20, 5) + E(28, 28, 4) + E(-32, -28, 3.5), '#c9ea7a', '#6d9a26', 1.5]);
T('metal-floor', 'Metal Plates', 'metal', [ALL, '#4a5057'], [R(-48, -48, 96, 96), '#6b737c'], [L(-30, -20, -14, -36, 14, -20, 30, -36, -30, 36, -14, 20, 14, 36, 30, 20, -8, -8, 8, 8), 'none', '#87909a', 4], [E(-42, -42, 2.5) + E(42, -42, 2.5) + E(-42, 42, 2.5) + E(42, 42, 2.5), '#3a4047']);
T('red-carpet', 'Red Carpet', 'carpet', [ALL, '#8f2f2a'], [P(0, -30, 30, 0, 0, 30, -30, 0), '#a33c34'], [P(0, -14, 14, 0, 0, 14, -14, 0) + 'M-50 -50h12L-50 -38ZM50 -50v12L38 -50ZM50 50h-12L50 38ZM-50 50v-12L-38 50Z', GOLD]);
T('mosaic', 'Mosaic', 'mosaic', [ALL, '#d8cdb4'], [R(-46, -46, 28, 28) + R(18, -46, 28, 28) + R(-46, 18, 28, 28) + R(18, 18, 28, 28), '#4f7f8c'], [R(-14, -46, 28, 28) + R(-46, -14, 28, 28) + R(18, -14, 28, 28) + R(-14, 18, 28, 28), '#c07a4a'], [P(0, -14, 14, 0, 0, 14, -14, 0), '#7a3b34']);

group = 'Wall Tiles';
W('rock-tile', 'Solid Rock', 'rock', [ALL, '#3d352f'], [P(-44, -30, -18, -44, 4, -30, -8, -6, -36, -8) + P(10, 4, 34, -6, 44, 18, 26, 40, 4, 28), '#4a413a'], ['M-40 24L-22 12L-6 26M20 -36L36 -24M-8 -6L10 4', 'none', '#2a2420', 2.5]);
WF('brick-tile', 'Brick Wall', 'brick', [ALL, '#4d4640'], [R(-49, -48, 47, 22) + R(1, -48, 47, 22) + R(-49, 2, 47, 22) + R(1, 2, 47, 22), '#8b8378'], [R(-49, -23, 22, 22) + R(-24, -23, 47, 22) + R(26, -23, 23, 22) + R(-49, 27, 22, 21) + R(-24, 27, 47, 21) + R(26, 27, 23, 21), '#7d756b']);
WF('sandstone-wall', 'Sandstone Wall', 'sandstone', [ALL, '#8d7446'], [R(-49, -48, 64, 30) + R(17, -48, 32, 30) + R(-49, -15, 30, 30) + R(-17, -15, 66, 30) + R(-49, 18, 64, 30) + R(17, 18, 32, 30), '#c2a468'], [L(-40, -38, -20, -38, 0, -4, 24, -4, -30, 30, -8, 30), 'none', '#ad8f56', 2]);
WF('wood-wall', 'Log Wall', 'log-wall', [ALL, '#4a2f1a'], [R(-50, -48, 100, 21) + R(-50, -23, 100, 21) + R(-50, 2, 100, 21) + R(-50, 27, 100, 21), '#7b5230'], [L(-42, -38, -10, -38, 6, -13, 40, -13, -36, 13, 0, 13, 14, 38, 42, 38), 'none', '#5f3e22', 2.5]);
W('ice-wall', 'Ice Wall', 'ice-wall', [ALL, '#7fb0c4'], [P(-50, -50, -6, -50, -20, -8, -50, 6) + P(4, -46, 50, -50, 50, -4, 18, 8) + P(-40, 14, -8, 0, 12, 50, -44, 50), '#a5cedd'], [L(-34, -34, -22, -20, 24, -30, 36, -14, -22, 24, -12, 40), 'none', '#dff1f7', 2.5]);
W('hedge-tile', 'Hedge', 'hedge', [ALL, '#35552a'], [lobes(8, 17, 25, -22, -20) + lobes(8, 16, 24, 22, 20, 0.3) + lobes(7, 12, 18, 26, -26), '#446b34'], [lobes(6, 8, 13, -24, -22) + lobes(6, 7, 12, 20, 18) + lobes(6, 7, 12, -24, 26), '#58843f']);
W('obsidian', 'Obsidian', 'obsidian', [ALL, '#201b29'], [P(-46, -40, -10, -46, 0, -10, -34, 0) + P(8, -4, 40, -30, 46, 20, 16, 34) + P(-36, 14, -4, 10, 0, 44, -30, 46), '#322a40'], [L(-38, -34, -16, -38, 14, 0, 34, -18, -28, 20, -10, 18), 'none', '#6a5a86', 2]);

group = 'Floor Details';
D('cracks', 'Cracks', 1, ['M-40 -30L-18 -14L-8 10L14 18L36 40M-18 -14L4 -30L10 -42M-8 10L-30 30M14 18L34 6', 'none', INK, 2.5]);
D('rubble', 'Rubble', 1, [P(-36, -10, -20, -26, -4, -14, -12, 2, -30, 4) + P(4, 10, 22, 0, 34, 14, 24, 30, 8, 26), STONE, INK, 2.5], [P(10, -28, 24, -34, 30, -20, 18, -14) + P(-24, 18, -10, 14, -6, 30, -20, 34), SHADE, INK, 2.5]);
D('puddle', 'Puddle', 1, [lobes(8, 30, 42), WATER, '#4f8299', 2], ['M-18 -8Q-8 -16 2 -8M0 14Q10 6 20 14', 'none', '#b5d8e5', 2.5]);
D('blood', 'Blood Stain', 1, [lobes(9, 22, 36, 0, 0, 0.3) + E(34, -28, 4) + E(-34, 30, 5) + E(38, 18, 3), '#7d1f1c']);
D('moss', 'Moss', 1, [lobes(8, 20, 30, -10, 6) + lobes(6, 9, 14, 26, -24), '#6f8a45'], [E(-16, 0, 4) + E(-2, 14, 5) + E(24, -24, 3), '#8aa65a']);
D('fallen-leaves', 'Fallen Leaves', 1, [E(-28, -20, 8, 5) + E(8, -32, 7, 4) + E(26, 10, 8, 5), '#c0762e'], [E(-8, 4, 8, 4) + E(-32, 26, 7, 4) + E(14, 34, 8, 5), '#a34f2a']);
D('scorch', 'Scorch Mark', 2, [star(9, 46, 26, 0.2), '#3a332d'], [star(8, 28, 16), '#1f1a17']);
D('footprints', 'Footprints', 1, [E(-14, 26, 5, 9) + E(12, 8, 5, 9) + E(-12, -10, 5, 9) + E(14, -30, 5, 9), '#5b4a39']);
D('grate', 'Floor Grate', 1, [R(-40, -40, 80, 80), '#1d1916', IRON, 7], [L(-20, -38, -20, 38, 0, -38, 0, 38, 20, -38, 20, 38), 'none', IRON, 6]);
D('stepping-stones', 'Stepping Stones', 2, [lobes(6, 9, 13, -34, 10) + lobes(6, 10, 14, -4, -8, 0.4) + lobes(6, 9, 13, 30, 8, 0.8), STONE, INK, 1.8]);
D('rails', 'Mine Rails', 1, [R(-46, -30, 10, 60) + R(-21, -30, 10, 60) + R(4, -30, 10, 60) + R(29, -30, 10, 60), DARK, INK, 1.5], [L(-50, -18, 50, -18, -50, 18, 50, 18), 'none', IRON, 6]);

group = 'Overhead';
O('canopy', 'Tree Canopy', 4, [lobes(11, 38, 50), DEEP, INK, 1], [lobes(8, 15, 22, -12, -12) + lobes(7, 9, 14, 20, 14), LEAF]);
O('awning', 'Awning', 2, [R(-48, -30, 96, 60), CLOTH, INK, 2], [R(-48, -30, 16, 60) + R(-16, -30, 16, 60) + R(16, -30, 16, 60), RED, INK, 1]);
O('chandelier', 'Chandelier', 2, [ring(8, 36, (x, y) => `M0 0L${x} ${y}`), 'none', IRON, 3], [E(0, 0, 8) + ring(8, 36, (x, y) => E(x, y, 5)), GOLD, INK, 1.5]);
O('cloud', 'Mist', 4, [lobes(9, 34, 48), '#e6ebee']);
O('beam', 'Roof Beam', 4, [R(-50, -5, 100, 10), WOOD, INK, 1], [L(-40, 0, -12, 0, 6, 0, 38, 0), 'none', DARK, 0.8]);

group = 'Bubble Edges';
G('stone', 'Stone', '#8f887e', '#4d463f'); G('cave', 'Cave', '#75675a', '#40362d'); G('dirt', 'Dirt', '#7d5f40', '#4f3a25'); G('mud', 'Mud', '#54412e', '#35281b');
G('gravel', 'Gravel', '#8a8174', '#5b5449'); G('sand', 'Sand', '#ccb27a', '#9c8350'); G('grass', 'Grass', '#739750', '#476130'); G('swamp', 'Swamp', '#55623a', '#343e23');
G('snow', 'Snow', '#dfe8ee', '#a9bcc8'); G('ice', 'Ice', '#aed3df', '#6f9fb1'); G('water', 'Water', '#8fc0d3', '#4f8299'); G('deep-water', 'Deep Water', '#5a8ba6', '#2c5068');
G('lava', 'Lava', '#a8381a', '#33170f', 6); G('acid', 'Acid', '#6f9c2b', '#3d5a15'); G('chasm', 'Chasm', '#2f2824', '#0f0c0b', 5); G('rock', 'Rock', '#3d352f', '#1f1a16');

group = 'Outdoors';
S('campfire', 'Campfire', 1, [ring(8, 34, (x, y) => E(x, y, 9)), STONE, INK, 3], [L(-20, 14, 20, -14, -20, -14, 20, 14), 'none', INK, 11], [L(-20, 14, 20, -14, -20, -14, 20, 14), 'none', WOOD, 6], [star(7, 21, 11), '#e2662a', INK, 2], [star(6, 11, 6, 0.3), '#ffd15c']);
S('tent', 'Tent', 2, [R(-42, -34, 84, 68), CLOTH, INK, 3], [R(-42, 0, 84, 34), '#cbbd9b'], [L(-46, 0, 46, 0), 'none', INK, 4], [P(42, 0, 42, 22, 26, 0, 42, -22), '#5b4a38', INK, 2]);
S('cart', 'Cart', 2, [R(-30, -40, 52, 9, 3) + R(-30, 31, 52, 9, 3), DARK, INK, 2.5], [R(-38, -28, 66, 56, 2), WOOD, INK, 3], [L(-38, -10, 28, -10, -38, 10, 28, 10), 'none', DARK, 2], [L(28, -15, 48, -15, 28, 15, 48, 15), 'none', INK, 5]);
S('boat', 'Rowing Boat', 3, ['M-46 0C-34 -24 14 -24 46 0C14 24 -34 24 -46 0Z', WOOD, INK, 2.5], ['M-37 0C-28 -15 12 -15 34 0C12 15 -28 15 -37 0Z', DARK, INK, 1.5], [R(-18, -14, 6, 28) + R(6, -12, 6, 24), PALE, INK, 1.5], [L(-6, -12, -14, -36, -6, 12, -14, 36), 'none', PALE, 3]);
S('well', 'Well', 1, [E(0, 0, 40), STONE, INK, 4], [ring(10, 1, (x, y) => `M${r1(x * 27)} ${r1(y * 27)}L${r1(x * 40)} ${r1(y * 40)}`), 'none', SHADE, 3], [E(0, 0, 27), '#33505e', INK, 3.5], [L(-44, 0, 44, 0), 'none', INK, 8], [L(-44, 0, 44, 0), 'none', WOOD, 4]);
S('fountain', 'Fountain', 3, [E(0, 0, 45), STONE, INK, 2], [E(0, 0, 37), WATER, INK, 2], [E(0, 0, 27), 'none', '#d6eaf2', 1.5], [E(0, 0, 13), STONE, INK, 2], [E(0, 0, 8), '#a9d3e4', INK, 1.5]);
S('stall', 'Market Stall', 2, [R(-44, -30, 88, 60), CLOTH, INK, 3], [[-44, -14.7, 14.7].map((x) => R(x, -30, 14.7, 60)).join(''), RED], [R(-44, -30, 88, 60), 'none', INK, 3]);
S('grave', 'Gravestone', 1, [R(-22, -8, 44, 44, 3), '#7d6950', INK, 3], ['M-24 -8V-26A24 16 0 0 1 24 -26V-8Z', LIGHT, INK, 3.5], [L(0, -34, 0, -14, -8, -27, 8, -27), 'none', SHADE, 4]);
S('house', 'House Roof', 5, [R(-46, -34, 92, 68), RED, INK, 1.5], [R(-46, 0, 92, 34), '#862a23'], [[-34, -22, -10, 2, 14, 26, 38].map((x) => L(x, -34, x, 34)).join(''), 'none', '#6d211b', 0.8], [L(-47, 0, 47, 0), 'none', INK, 2.5], [R(20, -24, 12, 12), STONE, INK, 1.5], [E(26, -18, 3), INK]);
S('hut', 'Thatched Hut', 3, [E(0, 0, 44), '#c9a75a', INK, 2], [ring(20, 1, (x, y) => `M${r1(x * 12)} ${r1(y * 12)}L${r1(x * 43)} ${r1(y * 43)}`), 'none', '#8f7030', 1.5], [E(0, 0, 11), '#a98940', INK, 2]);
S('bridge', 'Bridge', 3, [R(-48, -18, 96, 36), WOOD, INK, 2], [[-36, -24, -12, 0, 12, 24, 36].map((x) => L(x, -18, x, 18)).join(''), 'none', DARK, 1.5], [R(-48, -21, 96, 5) + R(-48, 16, 96, 5), DARK, INK, 1.5]);

group = 'Travel Map';
S('mountain', 'Mountain', 2, [P(-46, 34, -14, -34, 2, -12, 14, -26, 46, 34), '#cfc4ae', INK, 3], [P(-14, -34, 2, -12, 10, 34, -4, 34, -8, 2), '#8f836d'], [P(14, -26, 46, 34, 24, 34, 18, 4), '#8f836d'], [P(-14, -34, -24, -13, -16, -16, -10, -9, -5, -21), '#ffffff', INK, 2]);
S('volcano', 'Volcano', 2, [P(-46, 36, -14, -20, 14, -20, 46, 36), '#8f7f70', INK, 3], ['M-14 -20H14L8 4L2 -6L-4 12Z', '#e2562a', INK, 2], ['M-4 -24C-20 -34 2 -40 -6 -48C16 -46 18 -32 6 -24Z', '#b9b2aa', INK, 2.5]);
S('hill', 'Hill', 2, ['M-46 22C-30 -22 6 -30 22 -4C32 -14 44 0 46 22Z', '#b9c27c', INK, 3], [L(20, -4, 12, 8, 4, 0, -4, 10), 'none', INK, 2]);
S('wood', 'Wood', 2, ...[[-24, 10], [22, 12], [0, -2], [-8, 24], [12, 28]].flatMap(([x, y]) => [[L(x, y, x, y + 16), 'none', INK, 4], [lobes(6, 13, 18, x, y - 4), LEAF, INK, 2.5]]));
S('village', 'Village', 1, [P(-40, 4, -22, -14, -4, 4), RED, INK, 3], [R(-35, 4, 26, 22), CLOTH, INK, 3], [P(4, 14, 22, -6, 42, 14), RED, INK, 3], [R(10, 14, 26, 20), CLOTH, INK, 3], [R(-26, 13, 8, 13) + R(19, 22, 8, 12), DARK]);
S('town', 'Town', 2, [P(-44, 6, -32, -8, -20, 6) + P(20, 6, 32, -8, 44, 6) + P(-16, 14, -4, 2, 8, 14), RED, INK, 2.5], [R(-41, 6, 18, 20) + R(23, 6, 18, 20) + R(-13, 14, 18, 18), CLOTH, INK, 2.5], [R(-3, -20, 16, 34), LIGHT, INK, 2.5], [P(-6, -20, 5, -42, 16, -20), '#4a6f8f', INK, 2.5]);
S('city', 'City', 2, [R(-14, -16, 28, 40), LIGHT, INK, 2.5], [P(-17, -16, 0, -44, 17, -16), '#4a6f8f', INK, 2.5], [R(-34, -2, 16, 28) + R(18, -2, 16, 28), LIGHT, INK, 2.5], [P(-37, -2, -26, -22, -15, -2) + P(15, -2, 26, -22, 37, -2), RED, INK, 2.5], ['M-46 34V10H-38V16H-30V10H-22V16H-14V10H-6V16H6V10H14V16H22V10H30V16H38V10H46V34Z', STONE, INK, 2.5], ['M-8 34V28A8 8 0 0 1 8 28V34Z', DARK, INK, 2]);
S('castle', 'Castle', 2, [R(-22, -14, 44, 44), LIGHT, INK, 3], ['M-42 30V-26H-36V-20H-30V-26H-24V-20H-18V30Z', STONE, INK, 3], ['M18 30V-26H24V-20H30V-26H36V-20H42V30Z', STONE, INK, 3], ['M-9 30V16A9 9 0 0 1 9 16V30Z', DARK, INK, 2.5], [L(0, -14, 0, -44), 'none', INK, 3], [P(0, -44, 18, -38, 0, -31), RED, INK, 2]);
S('tower', 'Tower', 1, [P(-16, 38, -13, -18, 13, -18, 16, 38), LIGHT, INK, 4], ['M-20 -18V-36H-11V-29H-4V-36H4V-29H11V-36H20V-18Z', STONE, INK, 4], [R(-4, -6, 8, 14, 3) + R(-6, 24, 12, 14), INK]);
S('ruins', 'Ruins', 2, ['M-40 30V-18L-32 -24L-26 -12V30Z', LIGHT, INK, 3], ['M-12 30V-30H-22V-38H30V-30H20V-8L10 -12L8 -30H0V30Z', STONE, INK, 3], [P(16, 30, 20, 16, 34, 14, 40, 30), LIGHT, INK, 3]);
S('temple', 'Temple', 2, [P(-44, -10, 0, -36, 44, -10), LIGHT, INK, 3], [[-32, -12, 8, 28].map((x) => R(x - 3, -10, 10, 36)).join(''), CLOTH, INK, 2.5], [R(-44, 26, 88, 9), STONE, INK, 3]);
S('cave', 'Cave', 1, ['M-44 32C-40 -18 -10 -38 8 -32C34 -26 42 4 44 32Z', STONE, INK, 4], ['M-20 32C-20 4 -8 -8 2 -8C14 -8 22 8 22 32Z', '#241f1c', INK, 3]);
S('port', 'Port', 1, [E(0, -30, 9), 'none', INK, 7], ['M0 -20V34M-18 -8H18M-32 8C-30 28 -14 36 0 36C14 36 30 28 32 8', 'none', INK, 8], [P(-40, 14, -32, -2, -22, 12) + P(40, 14, 32, -2, 22, 12), INK]);
S('camp', 'Camp', 1, [P(-40, 28, 0, -34, 40, 28), CLOTH, INK, 4], [P(-12, 28, 0, -8, 12, 28), DARK, INK, 3], [L(0, -34, -6, -44, 0, -34, 6, -44), 'none', INK, 4]);
S('signpost', 'Signpost', 1, [L(0, -40, 0, 42), 'none', INK, 11], [L(0, -40, 0, 42), 'none', WOOD, 6], [P(-8, -34, 28, -34, 40, -24, 28, -14, -8, -14), PALE, INK, 3.5], [P(8, -8, -26, -8, -38, 1, -26, 10, 8, 10), PALE, INK, 3.5]);
S('battle', 'Battlefield', 1, [L(-30, -34, 26, 26, 30, -34, -26, 26), 'none', INK, 11], [L(-30, -34, 26, 26, 30, -34, -26, 26), 'none', '#d5dade', 6], [L(12, 28, 30, 12, -12, 28, -30, 12), 'none', GOLD, 7], [L(26, 26, 36, 38, -26, 26, -36, 38), 'none', DARK, 8]);
S('treasure', 'X Marks the Spot', 1, ['M-30 -30L30 30M30 -30L-30 30', 'none', '#5e1c17', 17], ['M-30 -30L30 30M30 -30L-30 30', 'none', RED, 11]);
S('sea-serpent', 'Sea Serpent', 2, ['M-40 18C-40 -14 -18 -14 -18 18Z', LEAF, INK, 3], ['M-8 18C-8 -8 10 -8 10 18Z', LEAF, INK, 3], ['M20 18C20 -4 14 -34 32 -36C44 -36 48 -28 46 -24L34 -20C32 -10 34 4 34 18Z', LEAF, INK, 3], [E(35, -29, 2.5), INK], ['M-48 20Q-40 14 -32 20T-16 20T0 20T16 20T32 20T48 20', 'none', '#3a718c', 3.5]);
S('ship', 'Ship', 2, ['M-38 14H40L28 34H-26Z', WOOD, INK, 3], [L(0, 14, 0, -42), 'none', INK, 4], ['M-3 -36C-28 -30 -30 -8 -26 6H-3Z', CLOTH, INK, 3], ['M4 -34C20 -26 28 -8 30 6H4Z', CLOTH, INK, 3], [P(0, -46, 14, -42, 0, -38), RED, INK, 2]);
S('compass', 'Compass Rose', 3, [E(0, 4, 30), 'none', INK, 1.5], [star(4, 24, 7, Math.PI / 4, 0, 4), STONE, INK, 1.2], [star(4, 38, 7, 0, 0, 4), CLOTH, INK, 1.5], [P(0, -34, 5, -1, 0, 4) + P(38, 4, 5, 9, 0, 4) + P(0, 42, -5, 9, 0, 4) + P(-38, 4, -5, -1, 0, 4), INK], ['M-4 -38V-48L4 -38V-48', 'none', INK, 1.8]);

export const STAMPS = list;
export const GROUPS = [...new Set(list.map((s) => s.group))];
export const stampOf = (id) => STAMPS.find((s) => s.id === id) || null;

// Laid flat on the floor, under what stands on it; everything else stands.
for (const s of list) s.category ||= ['rug', 'stairs', 'spiral-stairs', 'trapdoor', 'pit', 'spikes', 'magic-circle', 'bridge'].includes(s.id) ? 'detail' : 'object';

// A tint of a colour towards another, keeping how light it is.
export function tinted(hex, tint, by) {
  if (!tint || !(by > 0) || !/^#[0-9a-f]{6}$/i.test(hex) || hex === INK) return hex;
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), t = [1, 3, 5].map((i) => parseInt(tint.slice(i, i + 2), 16));
  const light = (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11) / 150;
  return `#${c.map((v, i) => Math.round(Math.min(255, v + (Math.min(255, t[i] * light) - v) * by)).toString(16).padStart(2, '0')).join('')}`;
}
