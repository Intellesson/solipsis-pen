// Kill Overspill: whose artwork is whose, and where it may show.
import { overspill, homesOf, areaWithout } from '../app/extensions/kill-overspill/overspill.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };

const boards = [{ id: 'p2', x: 0, y: 0, width: 100, height: 100 }, { id: 'p3', x: 100, y: 0, width: 100, height: 100 }, { id: 'p4', x: 220, y: 0, width: 100, height: 100 }];
const obj = (id, x, y, w, h, more) => ({ id, visible: true, nodes: [1], b: { x, y, w, h }, fill: '#ff0000', stroke: 'none', ...more });
const box = (objs) => {
  const bs = objs.map((o) => o.b), x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};
const run = (items, more = {}) => overspill([items], boards, { box, ...more });
const fade = { fill: { stops: [[0, '#ffffff', 1], [1, '#ffffff', 0]] } };
// Whether the even-odd area d holds a point.
const shows = (d, x, y) => [...d.matchAll(/M(\S+) (\S+?)(?:H(\S+?)V(\S+?)H|h(\S+?)v(\S+?)h)/g)]
  .filter(([, a, b, X, Y, w, h]) => x > +a && x < (X ? +X : +a + +w) && y > +b && y < (Y ? +Y : +b + +h)).length % 2 === 1;

const glow = obj('glow', 80, 10, 100, 50, fade);
let m = run([glow]);
check(m.size === 1 && !shows(m.get('glow'), 90, 30) && shows(m.get('glow'), 110, 30) && shows(m.get('glow'), 210, 30), 'a fade on page 3 is kept off page 2');
check(run([obj('a', 110, 10, 50, 50), obj('b', 10, 10, 50, 50)]).size === 0, 'what stays on its page is left alone');
check(run([obj('bg', 0, 0, 200, 100)]).size === 0, 'a background filling two pages stays on both');
check(run([obj('band', 10, 20, 185, 40)]).size === 0, 'a banner across facing pages stays on both');
check(run([obj('hill', 60, 20, 100, 40)]).size === 1, 'what only sticks out onto the next page doesn\'t');
check(run([obj('band', 10, 20, 185, 40, fade)]).size === 1, 'nor does a fade');
const stacked = [{ id: 'top', x: 0, y: 0, width: 100, height: 100 }, { id: 'foot', x: 0, y: 110, width: 100, height: 100 }];
check(homesOf({ x: 0, y: 20, w: 100, h: 110 }, stacked).length === 1, 'nor what hangs down onto the page below');
// Pages and artwork it isn't used on, and what the tags are told.
const cut = [];
check(run([glow], { open: ['p2'] }).size === 0 && run([glow], { open: ['p2'], sheet: ['p2'], area: { x: -9, y: -9, width: 118, height: 118 } }).size === 0, 'a page it isn\'t used on shows everything');
check(run([glow], { free: () => true }).size === 0, 'nor is artwork it isn\'t used on cut');
run([glow], { note: (c) => cut.push(c) });
check(cut.length === 1 && cut[0].off[0].id === 'p2' && cut[0].homes[0].id === 'p3' && cut[0].objs[0] === glow, 'a cut is told of, with the page it is on');
check(run([obj('bg', 0, 0, 205, 100, fade)]).size === 1, 'a fade that big doesn\'t');

// Exports: page 2 leaves the fade out altogether, bleed too; page 3 needs no clip.
const area = (b, bleed = 9) => ({ x: b.x - bleed, y: b.y - bleed, width: b.width + bleed * 2, height: b.height + bleed * 2 });
check(run([glow], { sheet: ['p2'], area: area(boards[0]) }).get('glow') === null, 'page 2 is exported without it');
check(run([glow], { sheet: ['p3'], area: area(boards[1]) }).size === 0, 'page 3 keeps its bleed');
check(!shows(run([glow], { sheet: ['p2', 'p3'], area: area({ ...boards[0], width: 200 }) }).get('glow'), 90, 30), 'on a spread it is kept off the facing page');
check(run([obj('c', 190, 10, 25, 20)], { sheet: ['p4'], area: area(boards[2]) }).get('c') === null, 'nothing of page 3 is in page 4\'s bleed');

// Groups.
const g = (id, items) => ({ group: id, items });
m = run([g('g1', [obj('x', 95, 10, 20, 20), obj('y', 120, 10, 60, 60)])]);
check(m.size === 1 && m.has('g1'), 'a group that sticks out is clipped as one');
m = run([g('all', [obj('x', 10, 10, 50, 50), glow, obj('z', 230, 10, 50, 50)])]);
check(m.size === 1 && m.has('glow'), 'a group spanning pages is taken member by member');
check(run([g('blend', [obj('x', 10, 10, 50, 50), glow])], { whole: () => true }).has('blend'), 'a blend is kept whole');
check(run([{ ...glow, visible: false }, { ...glow, id: 'k', clip: true }]).size === 0, 'hidden objects and clipping paths are left alone');

const crop = { ...obj('crop', 5, 5, 190, 90), clip: true };
const cropped = (objs) => (objs.some((o) => o.id === 'crop') ? crop.b : box(objs));
m = run([g('c', [crop, obj('pic', -300, 0, 390, 100), obj('n', 110, 10, 50, 50)])], { box: cropped });
check(m.size === 0, 'what a clipping path hides doesn\'t count');
const hill = obj('hill', 60, 20, 60, 40);
check(run([g('s', [crop, hill, obj('n', 10, 10, 20, 20)])], { box: cropped }).size === 0, 'a scene clipped to both pages isn\'t cut between them');
check(run([g('s', [hill, obj('n', 10, 10, 180, 20)])]).has('hill'), 'without a clip it is');

// Artboards that overlap: art on the small one stays on the large one too.
const nested = [{ id: 'big', x: 0, y: 0, width: 300, height: 300 }, { id: 'small', x: 50, y: 50, width: 50, height: 50 }];
check(homesOf({ x: 60, y: 60, w: 20, h: 20 }, nested).length === 2, 'an artboard inside another');
const d = areaWithout([{ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 0, width: 100, height: 100 }], [{ x: 140, y: 0, width: 50, height: 50 }]);
check(!shows(d, 75, 40) && !shows(d, 20, 40) && !shows(d, 130, 40) && shows(d, 145, 20) && !shows(d, 145, 70), 'overlapping artboards leave no gaps');
check(run([obj('s', 105, 10, 50, 50)], { reach: () => 20 }).has('s'), 'a shadow that reaches over the edge counts');

if (failed) process.exit(1);
console.log('overspill: ok');
