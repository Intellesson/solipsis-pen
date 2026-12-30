// Our documents saved compressed (gzip; electron/write-file.js writes them).
// They are opened whether or not the Compressed Saving extension is on.

const MOST = 1024 ** 3;   // a document's text can't be longer than about half this anyway

export const isPacked = (bytes) => bytes.length > 18 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 8;

// The file's bytes as they were before they were compressed; any other bytes
// come back as they are. step(done, total) is awaited as it goes, and may
// throw to stop.
export async function unpacked(bytes, step = null) {
  if (!isPacked(bytes)) return bytes;
  // The file's last four bytes say how long it was, so it goes straight into
  // place and a big book is never held twice.
  const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
  if (size > MOST) throw new Error('It is too big to open.');
  const broken = () => new Error('The file is damaged: it ends early or has been changed.');
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => { throw broken(); });
      if (done) break;
      if (at + value.length > size) throw broken();
      out.set(value, at);
      at += value.length;
      await step?.(at, size);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    throw err;
  }
  if (at !== size) throw broken();
  return out;
}
