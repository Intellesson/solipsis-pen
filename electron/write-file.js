// Writing a file so that a crash halfway never leaves a half-written one: it
// is written beside the target and renamed over it. data is bytes, text, or
// text in pieces, one after another (an array, or an async iterable that
// makes them as they are needed). compress: gzip it on the way (Compressed
// Saving); the page unpacks it when it is opened (app/js/packed.js).
// test/packed.mjs runs this without Electron.

const fs = require('fs');
const { createGzip } = require('zlib');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

// Level 1: a 206 MB book comes to 89 MB in about 3 s; level 6 takes several
// times as long to save another 6 MB.
const LEVEL = 1;

async function writeAtomic(filePath, data, { compress = false } = {}) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  const pieces = Array.isArray(data) || data?.[Symbol.asyncIterator] ? data : [data];
  const bytes = async function* () { for await (const p of pieces) yield p instanceof Uint8Array ? p : Buffer.from(String(p), 'utf8'); };
  try {
    const out = fs.createWriteStream(tmp);
    const steps = compress ? [createGzip({ level: LEVEL, chunkSize: 1 << 20 })] : [];
    await pipeline(Readable.from(bytes(), { objectMode: true, highWaterMark: 1 }), ...steps, out);
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

module.exports = { writeAtomic };
