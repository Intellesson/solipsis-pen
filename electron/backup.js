// A copy of a file as it is on disk, in an Originals folder beside it, made
// before something changes the file for good (Shrink Originals). Never over a
// file that is there: a second copy is "name 2". test/shrink.mjs runs this
// without Electron.

const fs = require('fs/promises');
const { constants } = require('fs');
const path = require('path');

const FOLDER = 'Originals';

async function backUp(file) {
  const dir = path.join(path.dirname(file), FOLDER), ext = path.extname(file), name = path.basename(file, ext);
  await fs.mkdir(dir, { recursive: true });
  for (let n = 1; n < 1000; n++) {
    const to = path.join(dir, `${name}${n > 1 ? ` ${n}` : ''}${ext}`);
    try { await fs.copyFile(file, to, constants.COPYFILE_EXCL); } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    // Only a whole copy counts.
    const [a, b] = await Promise.all([fs.stat(file), fs.stat(to)]);
    if (a.size !== b.size) { await fs.rm(to, { force: true }); throw new Error('The backup copy came out incomplete.'); }
    return to;
  }
  throw new Error(`No free name in ${dir}.`);
}

module.exports = { backUp, FOLDER };
