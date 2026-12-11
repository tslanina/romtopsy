// Data map for the minimap (D38): the data cut into up to MAX_BLOCKS equal blocks; per block the
// byte entropy and a class. Independent of the view settings, computed once per data buffer.

export const MAX_BLOCKS = 4096;
const MIN_BLOCK_BYTES = 16;

export const BLOCK_FILL = 0;   // >= 90 % one of 0x00 / 0xFF
export const BLOCK_TEXT = 1;   // >= 85 % printable ASCII, tab, CR, LF
export const BLOCK_OTHER = 2;

const PRINTABLE = new Uint8Array(256);
for (let b = 0x20; b < 0x7f; b++) PRINTABLE[b] = 1;
PRINTABLE[9] = PRINTABLE[10] = PRINTABLE[13] = 1;

// -p log2 p for counts 0..max, filled lazily per block size
let plogp = new Float64Array(0);
let plogpSize = 0;

/**
 * @param {Uint8Array} data
 * @returns {{ blockBytes: number, count: number, entropy: Float32Array, cls: Uint8Array }}
 *          entropy normalized to 0..1 (bits per byte / 8)
 */
export function computeDataMap(data) {
  const n = data.length;
  const blockBytes = Math.max(MIN_BLOCK_BYTES, Math.ceil(n / MAX_BLOCKS));
  const count = Math.ceil(n / blockBytes);
  const entropy = new Float32Array(count);
  const cls = new Uint8Array(count);
  if (plogpSize !== blockBytes) {
    plogp = new Float64Array(blockBytes + 1);
    for (let c = 1; c <= blockBytes; c++) {
      const p = c / blockBytes;
      plogp[c] = -p * Math.log2(p);
    }
    plogpSize = blockBytes;
  }
  const hist = new Uint32Array(256);
  for (let b = 0; b < count; b++) {
    const start = b * blockBytes;
    const end = Math.min(n, start + blockBytes);
    hist.fill(0);
    for (let i = start; i < end; i++) hist[data[i]]++;
    const len = end - start;
    let h = 0;
    let printable = 0;
    if (len === blockBytes) {
      for (let v = 0; v < 256; v++) {
        const c = hist[v];
        if (c) {
          h += plogp[c];
          printable += PRINTABLE[v] * c;
        }
      }
    } else {
      for (let v = 0; v < 256; v++) {
        const c = hist[v];
        if (c) {
          const p = c / len;
          h -= p * Math.log2(p);
          printable += PRINTABLE[v] * c;
        }
      }
    }
    entropy[b] = h / 8;
    cls[b] = Math.max(hist[0], hist[255]) >= 0.9 * len ? BLOCK_FILL : printable >= 0.85 * len ? BLOCK_TEXT : BLOCK_OTHER;
  }
  return { blockBytes, count, entropy, cls };
}

const cache = new WeakMap();

/** computeDataMap with a cache per data buffer. */
export function dataMap(data) {
  let m = cache.get(data);
  if (!m) {
    m = computeDataMap(data);
    cache.set(data, m);
  }
  return m;
}
