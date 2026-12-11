// Overview of a whole file on a Hilbert curve (D114): consecutive bytes walk a curve that fills a square
// and keeps neighbors close, so a contiguous region of the file is a compact patch of the picture (not a band
// as in a linear view), and every quadrant of the square is a contiguous quarter of the data. No DOM.
//
// The square has `side` x `side` cells (a power of two, at most 512); a cell is `cellBytes` bytes of the
// window shown. Per cell: a class (fill, text, code, packed / random, other data), a normalized entropy and
// a byte category (binvis style: 0x00, 0xFF, control, printable ASCII, high bytes).

import { classifyBlock, SOUND_BLOCK, NONE } from './sound.js';

export const MAX_SIDE = 512;
export const MIN_SIDE = 64;

/** (x, y) of index d on the Hilbert curve of an n x n square (n a power of two) */
export function d2xy(n, d) {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t >> 1);
    const ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      [x, y] = [y, x];
    }
    x += s * rx;
    y += s * ry;
    t >>= 2;
  }
  return [x, y];
}

/** index on the curve of cell (x, y) */
export function xy2d(n, x, y) {
  let d = 0;
  for (let s = n >> 1; s > 0; s >>= 1) {
    const rx = (x & s) > 0 ? 1 : 0;
    const ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return d;
}

/** Square for `length` bytes: the smallest side (>= 64, <= 512) with cells of at least one byte. */
export function hilbertLayout(length) {
  let side = MIN_SIDE;
  while (side < MAX_SIDE && side * side < length) side *= 2;
  const cellBytes = Math.max(1, Math.ceil(length / (side * side)));
  const cells = Math.min(side * side, Math.ceil(length / cellBytes));
  // the first two quadrants are the left half: data that fits there is drawn as a 1:2 rectangle
  return { side, cellBytes, cells, cols: cells <= (side * side) / 2 ? side / 2 : side };
}

/** cell index -> (x, y), as two typed arrays (cached per side) */
const ORDER = new Map();
export function curve(side) {
  let c = ORDER.get(side);
  if (!c) {
    const n = side * side;
    const xs = new Uint16Array(n);
    const ys = new Uint16Array(n);
    for (let d = 0; d < n; d++) [xs[d], ys[d]] = d2xy(side, d);
    c = { xs, ys };
    ORDER.set(side, c);
  }
  return c;
}

// ---- classes ----

export const CLS_FILL = 0;    // one byte value >= 90 %
export const CLS_TEXT = 1;    // >= 85 % printable ASCII, tab, CR, LF
export const CLS_CODE = 2;    // the Code score of the chosen CPU (code map) says code
export const CLS_SOUND = 3;   // sample-like 8-bit PCM (analysis/sound.js, 1 KB blocks)
export const CLS_PACKED = 4;  // entropy >= 7.4 bits / byte over 1 KB: compressed, encrypted or random
export const CLS_DATA = 5;    // everything else (graphics, tables, ...)
export const CLASS_NAMES = Object.freeze(['fill', 'text', 'code', 'sound (8-bit PCM)', 'packed / random', 'other data']);

export const BYTE_ZERO = 0;
export const BYTE_FF = 1;
export const BYTE_LOW = 2;    // 0x01-0x1F, 0x7F
export const BYTE_ASCII = 3;  // 0x20-0x7E
export const BYTE_HIGH = 4;   // 0x80-0xFE
export const BYTE_NAMES = Object.freeze(['0x00', '0xFF', 'control', 'ASCII', 'high']);
const BYTE_CAT = Uint8Array.from({ length: 256 }, (_, v) => (v === 0 ? BYTE_ZERO : v === 255 ? BYTE_FF
  : v >= 0x20 && v < 0x7f ? BYTE_ASCII : v < 0x80 ? BYTE_LOW : BYTE_HIGH));
const PRINTABLE = Uint8Array.from({ length: 256 }, (_, v) => (v >= 0x20 && v < 0x7f) || v === 9 || v === 10 || v === 13);

/**
 * Entropy over 1 KB around a block: 256 random bytes give only ~7.17 bits (a short sample never shows all
 * values), 1 KB ~7.82. Sonic 1 over 1 KB: Nemesis art 7.5-7.7, 68000 code 5.1-6.0 (10th-90th percentile).
 */
export const PACKED_BITS = 7.4;
export const ENTROPY_WINDOW = 1024;
export const BLOCK_BYTES = 256;  // class granularity (as the code map's smallest block)

function entropyOf(data, from, to, hist) {
  hist.fill(0);
  for (let i = from; i < to; i++) hist[data[i]]++;
  const n = to - from;
  let h = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (!c) continue;
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Statistics of the blocks of `blockBytes` bytes: share of the commonest byte and of printable text, entropy
 * (bits / byte) over ENTROPY_WINDOW bytes around the block, and the 8-bit PCM class of its 1 KB sound block.
 * Computed in slices: step(maxBlocks) returns true when done.
 */
export function createBlockStats(data, blockBytes = BLOCK_BYTES) {
  const count = Math.ceil(data.length / blockBytes);
  const entropy = new Float32Array(count);
  const top = new Float32Array(count);
  const text = new Float32Array(count);
  const sound = new Uint8Array(count);
  const soundOf = new Int8Array(Math.ceil(data.length / SOUND_BLOCK)).fill(-1);
  const hist = new Uint32Array(256);
  const win = Math.min(Math.max(blockBytes, ENTROPY_WINDOW), data.length);
  let next = 0;
  const job = {
    blockBytes, count, entropy, top, text, sound, window: win, done: count === 0,
    get progress() { return count ? next / count : 1; },
    step(maxBlocks = 4096) {
      const end = Math.min(count, next + maxBlocks);
      for (let b = next; b < end; b++) {
        const from = b * blockBytes;
        const to = Math.min(data.length, from + blockBytes);
        const n = to - from;
        hist.fill(0);
        let t = 0;
        for (let i = from; i < to; i++) {
          hist[data[i]]++;
          t += PRINTABLE[data[i]];
        }
        let m = 0;
        for (let v = 0; v < 256; v++) if (hist[v] > m) m = hist[v];
        top[b] = m / n;
        text[b] = t / n;
        const w0 = Math.max(0, Math.min(from - ((win - blockBytes) >> 1), data.length - win));
        entropy[b] = entropyOf(data, w0, w0 + win, hist);
        const sb = Math.floor(from / SOUND_BLOCK);
        if (soundOf[sb] < 0) soundOf[sb] = classifyBlock(data, sb * SOUND_BLOCK, Math.min(data.length, (sb + 1) * SOUND_BLOCK)).cls === NONE ? 0 : 1;
        sound[b] = soundOf[sb];
      }
      next = end;
      job.done = next >= count;
      return job.done;
    },
  };
  return job;
}

/** class of a block from its statistics and the code map class (true = code) */
export function blockClass(stats, b, isCode) {
  if (stats.top[b] >= 0.9) return CLS_FILL;
  if (stats.text[b] >= 0.85) return CLS_TEXT;
  if (isCode) return CLS_CODE;
  if (stats.sound[b]) return CLS_SOUND;
  // data shorter than the window cannot reach 7.4 bits: compare with what its length allows
  if (stats.entropy[b] >= PACKED_BITS * Math.min(1, Math.log2(Math.max(2, stats.window)) / 10)) return CLS_PACKED;
  return CLS_DATA;
}

/**
 * Per cell of a window [start, start + length): the commonest byte category, and the entropy of its bytes
 * normalized to 0..1 (by what the number of bytes allows; cells under 64 bytes use the 64-byte span around).
 */
export function cellBytesInfo(data, start, length, layout) {
  const { cells, cellBytes } = layout;
  const cat = new Uint8Array(cells);
  const ent = new Float32Array(cells);
  const hist = new Uint32Array(256);
  const seen = new Uint8Array(256);
  const cnt = new Uint32Array(5);
  const span = Math.max(cellBytes, 64);
  for (let c = 0; c < cells; c++) {
    const from = start + c * cellBytes;
    const to = Math.min(start + length, from + cellBytes);
    cnt.fill(0);
    for (let i = from; i < to; i++) cnt[BYTE_CAT[data[i]]]++;
    let best = 0;
    for (let k = 1; k < 5; k++) if (cnt[k] > cnt[best]) best = k;
    cat[c] = best;
    // entropy over the span (centered on small cells)
    const s0 = Math.max(start, Math.min(from - ((span - cellBytes) >> 1), start + length - span));
    const s1 = Math.min(start + length, s0 + span);
    const n = s1 - s0;
    if (n <= 1) continue;
    let k = 0;
    for (let i = s0; i < s1; i++) if (hist[data[i]]++ === 0) seen[k++] = data[i];
    let h = 0;
    for (let j = 0; j < k; j++) {
      const p = hist[seen[j]] / n;
      h -= p * Math.log2(p);
      hist[seen[j]] = 0;
    }
    ent[c] = h / Math.min(8, Math.log2(n));
  }
  return { cat, ent };
}
