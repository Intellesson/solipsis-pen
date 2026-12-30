// Reordering in the Layers panel (app/js/layer-order.js): layers, objects and
// groups moved up, down, into groups and out of them.
import { layerBeside, moveObjects } from '../app/js/layer-order.js';

let bad = 0;
const is = (what, got, want) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) return; bad++; console.log(`FAIL ${what}\n  got  ${a}\n  want ${b}`); };

const names = (l) => l && l.map((x) => x.name).join('');
const L = ['a', 'b', 'c', 'd'].map((name) => ({ name }));
is('a layer up past the top', names(layerBeside(L, L[0], L[3], true)), 'bcda');
is('a layer down to the bottom', names(layerBeside(L, L[3], L[0], false)), 'dabc');
is('a layer above its neighbour', names(layerBeside(L, L[1], L[2], true)), 'acbd');
is('a layer where it is already', layerBeside(L, L[1], L[2], false), null);
is('a layer on itself', layerBeside(L, L[1], L[1], true), null);

const layer = (text) => ({ objects: text.split(' ').filter(Boolean).map((t) => { const [name, g] = t.split(':'); return { name, ...(g && { groups: g.split('.') }) }; }) });
const show = (l) => l.objects.map((o) => o.name + (o.groups ? `:${o.groups.join('.')}` : '')).join(' ');
const at = (l, ...n) => l.objects.filter((o) => n.includes(o.name));

let l = layer('a b c');
is('changed', moveObjects({ from: l, to: l, objs: at(l, 'a'), inner: 0, path: [], next: at(l, 'c') }), true);
is('an object to the top', show(l), 'b c a');
is('asked only', moveObjects({ from: l, to: l, objs: at(l, 'b'), inner: 0, path: [], next: at(l, 'a'), dry: true }), true);
is('still as it was', show(l), 'b c a');
is('unchanged', moveObjects({ from: l, to: l, objs: at(l, 'c'), inner: 0, path: [], next: at(l, 'a'), above: false }), false);
is('nothing moved', show(l), 'b c a');

l = layer('a b:g c:g d');
moveObjects({ from: l, to: l, objs: at(l, 'a'), inner: 0, path: ['g'], next: at(l, 'b') });
is('into a group, between its members', show(l), 'b:g a:g c:g d');
moveObjects({ from: l, to: l, objs: at(l, 'c'), inner: 1, path: [], next: at(l, 'd') });
is('out of a group', show(l), 'b:g a:g d c');
moveObjects({ from: l, to: l, objs: at(l, 'b', 'a'), inner: 0, path: [], next: at(l, 'c') });
is('a whole group keeps itself', show(l), 'd c b:g a:g');

l = layer('a:g b:g c:h.i d:h.i e:h');
moveObjects({ from: l, to: l, objs: at(l, 'c', 'd'), inner: 1, path: ['g'], next: at(l, 'a', 'b') });
is('a group from one group to another', show(l), 'a:g b:g c:g.i d:g.i e:h');
is('into itself is refused', moveObjects({ from: l, to: l, objs: at(l, 'a', 'b'), inner: 0, path: ['g'], next: at(l, 'a', 'b') }), false);

const p = layer('a b:g'), q = layer('x y');
moveObjects({ from: p, to: q, objs: at(p, 'b'), inner: 1, path: [], next: at(q, 'x'), above: false });
is('to another layer: gone from the first', show(p), 'a');
is('to another layer: there in the second', show(q), 'b x y');
moveObjects({ from: p, to: q, objs: at(p, 'a'), inner: 0, path: [] });
is('dropped on a layer goes to its top', show(q), 'b x y a');

console.log(bad ? `${bad} failed` : 'layer order: all passed');
process.exit(bad ? 1 : 0);
