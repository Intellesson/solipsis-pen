// The loading bar (loading.js) for any job that can take more than a second:
// saving, exporting, printing, rasterizing. Everything slow goes through
// working(), so nothing leaves the window looking stuck.
//
// The bar shows itself after a moment, but only if the page gets a turn, and a
// big document can hold the page from the start; for one of those it is put up
// before the work begins (its sweep keeps moving while the page is busy).

import * as loading from './loading.js';
import { ed } from './editor.js';
import { assets } from './doc.js';

// Whether the document in front is big enough for one step over all of it to
// hold the page.
const OBJECTS = 3000, POINTS = 100000, PICTURES = 16 * 1048576;
export function bigDoc() {
  let objects = 0, points = 0, bytes = 0;
  for (const l of ed.doc.layers) {
    objects += l.objects.length;
    if (objects > OBJECTS) return true;
    for (const o of l.objects) points += o.nodes?.length || 0;
  }
  if (points > POINTS) return true;
  for (const url of assets.values()) if ((bytes += url.length) > PICTURES) return true;
  return false;
}

// Runs fn() with the bar up, saying verb and name ('Saving', 'cat.svg') and
// text. Part of a job already under way, it just runs. cancel: offer Cancel;
// fn must then call loading.measure() often and undo nothing halfway, and
// loading.Cancelled comes out of here. Resolves what fn does.
export async function working(verb, name, fn, { text = 'Preparing the artwork', cancel = false, now = bigDoc() } = {}) {
  if (loading.busy()) return fn();
  loading.begin(verb, name, { cancel, text });
  try {
    if (now) await loading.show();
    return await fn();
  } finally {
    loading.end();
  }
}

// Runs fn(), which has the main process ask where a file goes and then write
// it. The bar shows once it has been chosen and the writing takes a moment.
export async function writing(verb, fn) {
  if (loading.busy()) return fn();
  loading.expect(verb, { cancel: false, text: 'Writing the file' });
  try {
    return await fn();
  } finally {
    loading.end();
  }
}
