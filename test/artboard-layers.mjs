// Artboard Layers: which layers and artwork each artboard lists, and where
// artwork goes that leaves the artboard its layer was made for.
import { sectionsOf, astray, layerOn, nameFor, cleanHomes, OFF } from '../app/extensions/artboard-layers/split.js';

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error('FAIL', what); } };
const layer = (id, objects = [], more) => ({ id, name: id, visible: true, locked: false, objects: objects.map((o) => ({ id: o })), ...more });
const boards = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
// on: { board: 'a c' }, the objects on each; what isn't named is on none.
const place = (doc, on) => ({ by: new Map(boards.map((b) => [b.id, doc.layers.flatMap((l) => l.objects.filter((o) => on[b.id]?.split(' ').includes(o.id)).map((o) => ({ layer: l, objs: [o] })))])) });
const said = (list) => list.map((s) => `${s.id}: ${s.parts.map((p) => `${p.layer.id}(${p.objects.map((o) => o.id)}${p.whole ? '' : '…'})`).join(' ')}`).join(' | ');

const doc = { layers: [layer('back', ['a', 'b']), layer('front', ['c', 'd']), layer('new'), layer('mine')], artboards: boards };
const on = place(doc, { b1: 'a c', b2: 'b' });
check(said(sectionsOf(doc, boards, on, { mine: 'b3' }, 'b2')) === `b1: back(a…) front(c…) | b2: back(b…) new() | b3: mine() | ${OFF}: front(d…)`, said(sectionsOf(doc, boards, on, { mine: 'b3' }, 'b2')));
check(said(sectionsOf(doc, [boards[1]], on, {}, 'b2')) === `b2: back(b…) new() mine() | ${OFF}: front(d…)`, 'artwork on boards that do not show is left out');
check(doc.layers[0].objects.length === 2, 'the document is left alone');

check(astray(on, {}).length === 0, 'a layer that is no artboard\'s own goes anywhere');
const gone = astray(on, { back: 'b1' });
check(gone.length === 1 && gone[0].board === 'b2' && gone[0].unit.objs[0].id === 'b', 'what has left its layer\'s artboard');

const two = { layers: [layer('x', ['a']), layer('y'), layer('z', [], { locked: true })] }, parts = [{ layer: two.layers[0] }];
check(layerOn(two, 'b1', { y: 'b1', z: 'b1' }, parts, null).id === 'y', 'the top layer of its own that can be drawn on');
check(layerOn(two, 'b1', { y: 'b1' }, parts, 'x').id === 'x', 'the one last used, though');
check(layerOn(two, 'b1', { x: 'b2' }, parts, null) === null, 'never another artboard\'s');
check(nameFor([]) === 'Layer 1' && nameFor([{ layer: { name: 'Layer 2' } }]) === 'Layer 3', 'names');
check(JSON.stringify(cleanHomes({ homes: { x: 'b1', gone: 'b1', y: 'nowhere' } }, { ...two, artboards: boards })) === '{"homes":{"x":"b1"}}' && cleanHomes({ homes: 5 }, two) === undefined, 'cleaned');

if (failed) { console.error(`artboard-layers: ${failed} failed`); process.exit(1); }
console.log('artboard-layers: all good');
