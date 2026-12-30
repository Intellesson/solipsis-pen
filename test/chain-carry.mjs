// What a page takes along to another document of a chain
// (app/extensions/document-chain/carry.js): node test/chain-carry.mjs
import assert from 'node:assert/strict';
import { defsOf, refsOf, colourStandIns, recolourCarried, bringDefs, numberStylesOf, bringNumberStyles, partThreads, freshThreads, backedBy, sheetFor } from '../app/extensions/document-chain/carry.js';

let n = 0;
const newId = () => `new${++n}`;
const pattern = (id, hex = '#112233', w = 10) => ({ id, name: 'Dots', kind: 'grid', w, h: 10, hex, art: [{ id: 'a', fill: '#ff0000', stroke: 'none', nodes: [] }] });

// A source with everything artwork can name.
const source = () => ({
  ext: {
    patterns: [pattern('p1'), pattern('unused')],
    symbols: [{ id: 's1', name: 'Star', art: [{ id: 'x', fill: '#112233', ext: { pattern: { id: 'p1', hex: '#112233' } }, image: { ref: 'pic-symbol' } }], looks: {} }],
    'char-styles': [{ id: 'c1', name: 'Loud', fill: '#00ff00' }, { id: 'c2', name: 'Quiet' }],
    'para-styles': [{ id: 'q1', name: 'Body' }],
  },
  pageNumbers: { on: true, styles: [{ id: 'd', name: 'Default', color: '#000000' }, { id: 'n1', name: 'Story', color: '#ffffff' }] },
});
const art = () => [
  { id: 'o1', fill: '#112233', stroke: 'none', ext: { pattern: { id: 'p1', hex: '#112233' } } },
  { id: 'o2', fill: 'none', stroke: 'none', groups: ['g1'], ext: { symbol: { m: [1, 0, 0, 1, 0, 0] } } },
  { id: 'o3', fill: 'none', stroke: 'none', ext: { brush: { kind: 'image', ref: 'pic-brush' } } },
  { id: 'o4', fill: '#000000', stroke: 'none', text: { content: 'ab', cs: 'c1', ps: 'q1', runs: [{ n: 1, cs: 'c2' }] } },
  { id: 'o5', fill: 'none', stroke: 'none', image: { ref: 'pic-own' } },
];
const looks = () => new Map([['g1', { name: 'Star', ext: { symbol: { id: 's1' } } }]]);

// Everything named is found, through a symbol's art too; nothing else is.
{
  const defs = defsOf(source(), art(), looks());
  assert.deepEqual(Object.fromEntries(Object.entries(defs).map(([k, l]) => [k, l.map((d) => d.id)])), { symbols: ['s1'], patterns: ['p1'], 'char-styles': ['c1', 'c2'], 'para-styles': ['q1'] });
  assert.deepEqual([...refsOf(art(), looks(), defs)].sort(), ['pic-brush', 'pic-own', 'pic-symbol']);
  const viaSymbol = defsOf(source(), [art()[1]], looks());
  assert.deepEqual(viaSymbol.patterns.map((d) => d.id), ['p1'], 'a pattern only a symbol uses');
}
// Into an empty document: under their own ids, once however often.
{
  const doc = {};
  for (let k = 0; k < 2; k++) {
    const o = art(), l = looks();
    bringDefs(doc, o, l, defsOf(source(), o, l), newId);
    assert.equal(o[0].ext.pattern.id, 'p1');
    assert.deepEqual(o[1].groups, ['g1']);
  }
  assert.deepEqual(Object.values(doc.ext).map((l) => l.length).sort(), [1, 1, 1, 2]);
}
// Ids that mean something else there: new ids, the artwork and the symbol's
// art naming them, what was there left alone.
{
  const doc = { ext: { patterns: [pattern('p1', '#112233', 99)], symbols: [{ id: 's1', name: 'Other', art: [], looks: {} }], 'char-styles': [{ id: 'c1', name: 'Other' }], other: [1] } };
  const was = structuredClone(doc.ext), o = art(), l = looks(), src = source();
  bringDefs(doc, o, l, defsOf(src, o, l), newId);
  assert.equal(doc.ext.patterns[0].w, 99);
  assert.deepEqual(doc.ext.symbols[0], was.symbols[0]);
  assert.deepEqual(doc.ext.other, [1]);
  const p = doc.ext.patterns[1], s = doc.ext.symbols[1];
  assert.notEqual(p.id, 'p1');
  assert.equal(o[0].ext.pattern.id, p.id);
  assert.equal(s.art[0].ext.pattern.id, p.id, 'the symbol\'s art follows its pattern');
  assert.notEqual(o[1].groups[0], 'g1');
  assert.equal(l.get(o[1].groups[0]).ext.symbol.id, s.id);
  assert.equal(l.get('g1').ext.symbol.id, 's1', 'a look is never changed under its own id');
  assert.equal(o[3].text.cs, doc.ext['char-styles'].find((c) => c.name === 'Loud').id);
  assert.equal(o[3].text.runs[0].cs, 'c2');
  assert.deepEqual(src, source(), 'the source is left alone');
}
// The same thing under another id there is used.
{
  const doc = { ext: { patterns: [pattern('twin')] } }, o = [art()[0]];
  bringDefs(doc, o, new Map(), defsOf(source(), o, new Map()), newId);
  assert.equal(o[0].ext.pattern.id, 'twin');
  assert.equal(doc.ext.patterns.length, 1);
}
// Colours the inks changed change in extension data and definitions too.
{
  const o = art(), l = looks(), defs = defsOf(source(), o, l);
  const stand = colourStandIns(o, l, defs, []);
  for (const s of stand) if (s.was === '#112233') s.fill = '#112234';
  const r = recolourCarried(stand, o, l, defs, []);
  assert.equal(o[0].ext.pattern.hex, '#112234');
  assert.equal(r.defs.patterns[0].hex, '#112234');
  assert.equal(r.defs.symbols[0].art[0].fill, '#112234');
  assert.equal(r.defs['char-styles'][0].fill, '#00ff00');
}
// Page number styles: only those named, and none into a document without.
{
  const styles = numberStylesOf(source(), [{ number: { style: 'n1' } }, { number: { hidden: true } }, {}]);
  assert.deepEqual(styles.map((s) => s.id), ['n1']);
  assert.equal(bringNumberStyles({}, styles, newId).size, 0);
  const doc = { pageNumbers: { on: true, styles: [{ id: 'n1', name: 'Mine', color: '#123456' }] } };
  const ids = bringNumberStyles(doc, styles, newId);
  assert.equal(doc.pageNumbers.styles.length, 2);
  assert.equal(ids.get('n1'), doc.pageNumbers.styles[1].id);
  assert.notEqual(ids.get('n1'), 'n1');
}
// Threads parted by a move: neither side takes the other's wording.
{
  const frame = (i, id = 't') => ({ id: `f${i}`, ext: { thread: { id, i } } });
  const stay = [frame(0), frame(2), frame(0, 'whole')], go = [frame(1)];
  partThreads(stay, go, newId);
  assert.notEqual(stay[0].ext.thread.id, 't');
  assert.equal(stay[0].ext.thread.id, stay[1].ext.thread.id);
  assert.equal(stay[2].ext.thread.id, 'whole');
  freshThreads(go, newId);
  assert.notEqual(go[0].ext.thread.id, 't');
}
// A sheet behind several pages: each takes its own piece, with a little bleed.
{
  const at = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
  const rect = (x, y, w, h, more) => ({ id: 's', fill: '#ffffff', stroke: 'none', closed: true, nodes: [at(x, y + h), at(x + w, y + h), at(x + w, y), at(x, y)], ...more });
  const boards = [0, 1, 2].map((k) => ({ id: k, x: k * 120, y: 0, width: 100, height: 50 }));
  const sheet = rect(-30, -20, 400, 90), before = JSON.stringify(sheet);
  assert.deepEqual(backedBy(sheet, boards).map((b) => b.id), [0, 1, 2]);
  assert.deepEqual(backedBy(rect(-5, -5, 110, 60), boards), [], 'a page\'s own background');
  assert.deepEqual(backedBy(rect(-30, 0, 400, 20), boards), [], 'a band across pages');
  for (const more of [{ stroke: '#000000' }, { fill: 'none' }, { groups: ['g'] }, { clip: true }, { fill: { kind: 'linear' } }, { ext: { wrap: {} } }]) assert.deepEqual(backedBy(rect(-30, -20, 400, 90, more), boards), []);
  const piece = sheetFor(sheet, boards[1]);
  assert.deepEqual(piece.nodes.map((q) => [q.x, q.y]), [[111.5, 58.5], [228.5, 58.5], [228.5, -8.5], [111.5, -8.5]]);
  assert.ok(piece.nodes.every((q) => q.ix === q.x && q.oy === q.y));
  assert.equal(JSON.stringify(sheet), before);
}
console.log('chain-carry: all good');
