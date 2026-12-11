// "Sample-like" data detection (D60), 8-bit PCM only. Per 1 KB block, in the u8 and the s8 reading (s8 =
// the byte with the top bit flipped, so both are centered on 0x80):
//   roughness  mean |x[i] - x[i-1]| / (1.6 sigma)  ~0.72 for random bytes, ~0.16 median for real audio
//   shape      mean |x - mean| / sigma               ~0.8 for audio; low for sparse data (zeros + spikes)
//   repeats    share of x[i] == x[i-1]               high for tile graphics and tables
//   mode       share of the most frequent byte        high for zero-heavy data
// Thresholds calibrated on real speech/effects resampled to 8-bit 8-22 kHz (about 80 % of non-silent
// blocks pass) against Mega Drive and Master System ROMs (1-2 isolated blocks pass). Minimal by design:
// smooth tables can still pass.

export const SOUND_BLOCK = 1024;
export const NONE = 0;
export const U8 = 1;
export const S8 = 2;
export const FORMATS = [null, 'u8', 's8'];

const MIN_SIGMA = 2;
const MIN_DISTINCT = 16;
const MAX_ROUGHNESS = 0.35;
const MIN_SHAPE = 0.6;
const MAX_REPEATS = 0.5;
const MAX_MODE = 0.25;
const MAX_OFF_CENTER = 48;
const MAX_WRAPS = 0.02;        // jumps >= 128: the reading wraps around (u8 data read as s8 or back)
const STRONG = 0.2;            // a single block counts as a region only when this smooth

function reading(data, start, end, flip) {
  const n = end - start;
  let sum = 0;
  let sum2 = 0;
  let dsum = 0;
  let repeats = 0;
  let wraps = 0;
  let prev = data[start] ^ flip;
  for (let i = start; i < end; i++) {
    const v = data[i] ^ flip;
    sum += v;
    sum2 += v * v;
    const d = v - prev;
    const ad = d < 0 ? -d : d;
    dsum += ad;
    if (ad >= 128) wraps++;
    if (d === 0 && i > start) repeats++;
    prev = v;
  }
  const mean = sum / n;
  const sigma = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  let mad = 0;
  for (let i = start; i < end; i++) {
    const d = (data[i] ^ flip) - mean;
    mad += d < 0 ? -d : d;
  }
  return {
    mean,
    sigma,
    rough: sigma > 0 ? dsum / (n - 1) / (1.6 * sigma) : 1,
    shape: sigma > 0 ? mad / n / sigma : 0,
    repeats: repeats / (n - 1),
    wraps: wraps / (n - 1),
  };
}

const passes = (r) => r.sigma >= MIN_SIGMA && r.rough < MAX_ROUGHNESS && r.shape >= MIN_SHAPE
  && r.repeats < MAX_REPEATS && r.wraps < MAX_WRAPS && Math.abs(r.mean - 128) <= MAX_OFF_CENTER;

/**
 * Classifies one block: { cls: NONE | U8 | S8, rough } (rough = roughness of the better reading).
 */
export function classifyBlock(data, start, end) {
  const n = end - start;
  if (n < 64) return { cls: NONE, rough: 1 };
  const counts = new Uint16Array(256);
  let distinct = 0;
  let mode = 0;
  for (let i = start; i < end; i++) {
    const c = ++counts[data[i]];
    if (c === 1) distinct++;
    if (c > mode) mode = c;
  }
  if (distinct < MIN_DISTINCT || mode / n > MAX_MODE) return { cls: NONE, rough: 1 };
  const u = reading(data, start, end, 0);
  const s = reading(data, start, end, 0x80);
  const okU = passes(u);
  const okS = passes(s);
  if (okU && (!okS || u.rough <= s.rough)) return { cls: U8, rough: u.rough };
  if (okS) return { cls: S8, rough: s.rough };
  return { cls: NONE, rough: Math.min(u.rough, s.rough) };
}

/**
 * Classifies blocks [fromBlock, toBlock) into cls / rough (Uint8Array / Float32Array of the block count).
 * Called in slices so a large file does not block the UI.
 */
export function classifyBlocks(data, fromBlock, toBlock, cls, rough) {
  for (let b = fromBlock; b < toBlock; b++) {
    const s = b * SOUND_BLOCK;
    const r = classifyBlock(data, s, Math.min(data.length, s + SOUND_BLOCK));
    cls[b] = r.cls;
    rough[b] = r.rough;
  }
}

export const blockCount = (length) => Math.ceil(length / SOUND_BLOCK);

/**
 * Joins classified blocks into regions [{ start, end, format }] (bytes). Neighboring sample-like blocks
 * belong to one region whatever their reading (a quiet passage may read better the other way); the format
 * is the reading of most blocks. A one-block gap is bridged; a lone block counts only when very smooth.
 */
export function soundRegions(cls, rough, length) {
  const n = cls.length;
  const out = [];
  let b = 0;
  while (b < n) {
    if (!cls[b]) {
      b++;
      continue;
    }
    const votes = [0, 0, 0];
    let e = b;
    let best = 1;
    for (;;) {
      if (e < n && cls[e]) {
        votes[cls[e]]++;
        best = Math.min(best, rough[e]);
        e++;
      } else if (e + 1 < n && cls[e + 1]) {
        e++; // bridge one block
      } else break;
    }
    if (e - b >= 2 || best < STRONG) {
      out.push({ start: b * SOUND_BLOCK, end: Math.min(length, e * SOUND_BLOCK), format: FORMATS[votes[S8] > votes[U8] ? S8 : U8] });
    }
    b = e;
  }
  return out;
}

/** Whole-buffer convenience (tests, small files). */
export function findSoundRegions(data) {
  const n = blockCount(data.length);
  const cls = new Uint8Array(n);
  const rough = new Float32Array(n);
  classifyBlocks(data, 0, n, cls, rough);
  return soundRegions(cls, rough, data.length);
}
