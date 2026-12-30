// Which separate lines were one paragraph (app/extensions/text-boxes/lines.js).
import { readsOn, paragraphOf, alignmentOf, leadingOf } from '../app/extensions/text-boxes/lines.js';

let bad = 0;
const ok = (name, yes) => { if (!yes) { bad++; console.log(`FAIL ${name}`); } };
const line = (content, left, right, y, size = 40) => ({ content, left, right, y, size });

ok('a trailing space reads on', readsOn('Dedicated to Bernard, ', 'Who, in his folly, '));
ok('a small letter reads on', readsOn('Poppy is an adventurous', 'pillow-girl who likes to'));
ok('single words are a list', !readsOn('apple ', 'backpack '));
ok('a new sentence without a space is another thing', !readsOn('Page one', 'Page two'));

const para = [
  line('Dedicated to Bernard, ', 763, 1129, 100), line('who, in his folly, ', 807, 1082, 148),
  line('taught his baby to ', 797, 1096, 196), line('read.', 906, 985, 244),
];
for (const l of para) ok(`the paragraph from "${l.content.trim()}"`, paragraphOf(l, para).map((x) => x.y).join() === '100,148,196,244');
ok('it is centred', alignmentOf(para).align === 'center' && alignmentOf(para).kept.length === 4);
ok('automatic leading', leadingOf(para) === 0);
ok('its own leading', Math.abs(leadingOf(para.map((l, i) => ({ ...l, y: i * 60 }))) - 60) < 1e-9);

// The first line typed into since: it stays put on the left and runs on.
const typed = [line('Dedicated to Bernard and Louise, ', 763, 1325, 100), line('who, in their folly, ', 807, 1116, 148), line('taught their baby to ', 796, 1129, 196), line('read.', 906, 988, 244)];
const al = alignmentOf(typed);
ok('the line typed into is the odd one out', al.align === 'center' && al.kept.length === 3 && !al.kept.includes(typed[0]));

const left = [line('One two three ', 10, 200, 0), line('four five ', 10, 150, 48), line('six.', 10, 60, 96)];
ok('left wins a tie', alignmentOf(left).align === 'left');
ok('right', alignmentOf([line('One two three ', 10, 200, 0), line('four five ', 60, 200, 48), line('six.', 150, 200, 96)]).align === 'right');

const words = [line('a', 0, 20, 0), line('apple', 0, 90, 48), line('backpack', 0, 140, 96), line('banana', 0, 120, 144)];
ok('a word list stays apart', words.every((w) => paragraphOf(w, words).length === 1));
ok('another size stops it', paragraphOf(left[0], [left[0], { ...left[1], size: 30 }, left[2]]).length === 1);
ok('uneven spacing stops it', paragraphOf(left[0], [left[0], left[1], { ...left[2], y: 130 }]).length === 2);
ok('two pieces on a row stop it', paragraphOf(left[0], [left[0], left[1], line('beside it', 160, 260, 48)]).length === 1);

console.log(bad ? `text-boxes: ${bad} failed` : 'text-boxes: all good');
process.exit(bad ? 1 : 0);
