// Variables and data sets (app/extensions/variables/data.js): CSV with quotes,
// commas and line breaks, both ways; bindings to objects that are gone dropped
// when a document is read; applying a data set to plain document objects.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const V = await import(pathToFileURL(join(here, '..', 'app', 'extensions', 'variables', 'data.js')).href);
const { docData } = await import('../app/js/registry.js');
const { parseDocument, FORMAT } = await import('../app/js/doc.js');

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- CSV ----
const csv = '\uFEFFName,#Show,@Photo\r\n"Smith, Anna","true",a.png\r\n"She said ""hi""\nand left",false,"pics\\b.png"\r\n\r\nBo,0,\n';
const rows = V.parseCSV(csv);
check(rows.length === 4, `the CSV has ${rows.length} rows, not 4 (the empty line doesn't count)`);
check(same(rows[0], ['Name', '#Show', '@Photo']), 'the header, without the byte order mark');
check(rows[1][0] === 'Smith, Anna', 'a comma inside quotes stays in the field');
check(rows[2][0] === 'She said "hi"\nand left', 'doubled quotes and a line break inside quotes');
check(same(rows[3], ['Bo', '0', '']), 'a last line without a line break, with an empty last field');
check(same(V.parseCSV('a;b\n1;2'), [['a', 'b'], ['1', '2']]), 'a semicolon-separated file');
check(same(V.parseCSV('a\tb\n"x,y"\t2'), [['a', 'b'], ['x,y', '2']]), 'a tab-separated file');
const back = V.parseCSV(V.toCSV(rows));
check(same(back, rows), 'a CSV written and read again is the same');

// ---- importing ----
let n = 0;
const { variables, sets } = V.fromRows(rows, [{ id: 'old', name: 'Name', kind: 'text', obj: 't1' }], () => `v${++n}`);
check(variables.length === 3 && variables[0].id === 'old', 'a column takes the variable of its name');
check(variables[1].kind === 'visibility' && variables[1].name === 'Show', '# makes a visibility variable');
check(variables[2].kind === 'image' && variables[2].name === 'Photo', '@ makes a Linked File variable');
check(sets.length === 3 && sets[0].values.old === 'Smith, Anna' && sets[1].values.v2 === 'pics\\b.png', 'a data set per row');
check(same(V.toRows(variables, sets)[0], ['Name', '#Show', '@Photo']), 'exporting marks the columns as Illustrator does');

// ---- paths ----
check(V.resolvePath('pics\\b.png', 'C:\\Data')?.path === 'C:\\Data\\pics\\b.png', 'a relative path goes from the data file\'s folder');
check(V.resolvePath('../b.png', 'C:\\Data\\x')?.path === 'C:\\Data\\b.png', '.. goes up a folder');
check(V.resolvePath('D:/p/c.jpg', 'C:\\Data')?.path === 'D:\\p\\c.jpg', 'an absolute path stays');
check(V.resolvePath('file:///C:/My%20Pics/c.jpg')?.path === 'C:\\My Pics\\c.jpg', 'a file: URL');
check(!!V.resolvePath('https://example.com/a.png')?.url, 'a web address is told apart');
check(V.visibleOf('TRUE') === true && V.visibleOf('0') === false && V.visibleOf('maybe') === null, 'visibility values');

// ---- cleaning from a file ----
docData.add('variables', V.cleanVariables, 'variables');
docData.add('datasets', V.cleanDatasets, 'variables');
const node = (x, y) => ({ x, y, ix: x, iy: y, ox: x, oy: y });
const square = [node(0, 0), node(10, 0), node(10, 10), node(0, 10)];
const raw = {
  format: FORMAT, version: 2,
  artboards: [{ id: 'b1', name: 'A', x: 0, y: 0, width: 100, height: 100 }],
  layers: [{ id: 'L1', name: 'Layer 1', objects: [
    { id: 'p1', name: 'Box', nodes: square, closed: true, fill: '#ff0000', stroke: 'none', strokeWidth: 1 },
  ] }],
  ext: {
    variables: [
      { id: 'va', name: 'Show', kind: 'visibility', obj: 'p1' },
      { id: 'vb', name: 'Gone', kind: 'visibility', obj: 'nothere' },
      { id: 'vc', name: 'Words', kind: 'text', obj: 'p1' },
      { id: 'vd', name: 'Show', kind: 'text' },
      { id: 'bad id!', name: 'x', kind: 'text' },
      { id: 've', name: 'y', kind: 'graph' },
    ],
    datasets: { sets: [{ name: 'One', values: { va: 'false', 'bad key!': 'x', vc: 5 } }, { values: { va: 'true' } }], current: 9, folder: 'C:\\Data' },
  },
};
const doc = parseDocument(JSON.stringify(raw));
const vars = doc.ext?.variables || [];
check(vars.length === 4, `${vars.length} variables kept, not 4 (a bad id and an unknown type go)`);
check(vars.find((v) => v.id === 'va')?.obj === 'p1', 'a binding to an object there is kept');
check(vars.find((v) => v.id === 'vb') && !('obj' in vars.find((v) => v.id === 'vb')), 'a binding to an object that is gone is dropped');
check(!('obj' in (vars.find((v) => v.id === 'vc') || {})), 'a text binding to a path (not type) is dropped');
check(vars.find((v) => v.id === 'vd')?.name === 'Show 2', 'names are kept apart');
const ds = doc.ext?.datasets;
check(ds?.sets.length === 2 && ds.current === -1 && ds.folder === 'C:\\Data', 'data sets kept, a current out of range forgotten');
check(same(ds?.sets[0].values, { va: 'false', vc: '5' }), 'values are text, bad keys go');
check(ds?.sets[1].name === 'Data Set 2', 'a data set without a name gets one');

// ---- applying ----
const obj = doc.layers[0].objects[0];
const pic = { id: 'i1', name: 'Pic', nodes: square, closed: true, fill: 'none', stroke: 'none', image: { ref: 'r0', m: [100, 0, 0, 50, 10, 20] }, visible: true };
const type = { id: 't1', name: 'Type', nodes: [], closed: true, fill: '#000000', visible: true, text: { content: 'Old', family: 'Arial', size: 12, runs: [{ n: 3, size: 30, fill: '#00ff00' }] } };
const live = { layers: [{ objects: [obj, pic, type] }] };
const vlist = [
  { id: 'va', name: 'Show', kind: 'visibility', obj: 'p1' },
  { id: 'vt', name: 'Name', kind: 'text', obj: 't1' },
  { id: 'vi', name: 'Photo', kind: 'image', obj: 'i1' },
  { id: 'vx', name: 'Lost', kind: 'text', obj: 'gone' },
];
const pictures = new Map([['a.png', { ref: 'r1', w: 50, h: 50 }]]);
const r = V.applySet(live, vlist, { name: 'S', values: { va: 'false', vt: 'Smith, Anna\r\nJr', vi: 'a.png', vx: 'x' } }, pictures);
check(obj.visible === false, 'a visibility variable hides its object');
check(type.text.content === 'Smith, Anna\nJr' && r.texts.length === 1 && r.texts[0] === type, 'a text variable sets the wording');
check(type.text.size === 30 && type.fill === '#00ff00' && !type.text.runs, 'new wording takes the style of the first letter');
check(pic.image.ref === 'r1', 'a Linked File variable replaces the picture');
check(same(pic.image.m, [50, 0, 0, 50, 35, 20]), `the new picture fits inside the old frame, centred: ${JSON.stringify(pic.image.m)}`);
check(pic.nodes.length === 4 && pic.nodes[2].x === 85 && pic.nodes[2].y === 70, 'the picture\'s frame follows');
const r2 = V.applySet(live, vlist, { name: 'T', values: { va: 'yes', vi: 'missing.png' } }, pictures);
check(obj.visible === true && pic.image.ref === 'r1' && same(r2.missing, ['missing.png']), 'a picture that can\'t be read leaves the one before and is reported');
const pictures2 = new Map([['b.png', { ref: 'r2', w: 50, h: 100 }], ['c.png', { ref: 'r3', w: 100, h: 50 }]]);
V.applySet(live, vlist, { name: 'U', values: { vi: 'b.png' } }, pictures2);
V.applySet(live, vlist, { name: 'W', values: { vi: 'c.png' } }, pictures2);
check(same(pic.image.m, [100, 0, 0, 50, 10, 20]), `pictures in turn fit the first frame, not each other: ${JSON.stringify(pic.image.m)}`);
pic.image = { ...pic.image, m: [100, 0, 0, 50, 0, 0] };   // moved by the user
V.applySet(live, vlist, { name: 'X', values: { vi: 'b.png' } }, pictures2);
check(same(pic.image.m, [25, 0, 0, 50, 37.5, 0]), `a moved picture's frame is where it is now: ${JSON.stringify(pic.image.m)}`);
const cap = V.capture(live, vlist, { values: { vi: 'a.png' } });
check(cap.va === 'true' && cap.vt === 'Smith, Anna\nJr' && cap.vi === 'a.png', 'capturing reads the bound objects');

if (failures.length) {
  console.error(`variables: ${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('variables: all passed');
