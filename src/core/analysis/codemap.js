// Code map (D81): the data cut into blocks, per block the Code score of one CPU (regularity.js, with the fill
// rule of D76), smoothed over the neighbors, and a class: fill, not code, weak code, code. Computed in slices
// (a job) so a view can draw it while it grows; cached per data buffer and CPU. No DOM.

import { createScorer, FILL_SCORE } from '../regularity.js';
import { cpuById } from '../disasm/index.js';
import { walkKeyFn, lengthOf } from '../opmodel.js';

export const MAP_MAX_BLOCKS = 16384;
export const MAP_MIN_BLOCK = 256;
export const CODE_FILL = 0;
export const CODE_NO = 1;
export const CODE_WEAK = 2;
export const CODE_YES = 3;

/** smoothed score thresholds (bits per byte; see the calibration in tests/codemap.test.js) */
export const WEAK_AT = 0;    // noise of every model is below -0.85, other ISAs' compiled code below -0.4
export const CODE_AT = 0.5;  // GBA Thumb code: median 0.65; compiled A64 / T32, V810, Hyperstone: 1.6-1.8
const SMOOTH = 2; // blocks on each side
/**
 * A block whose most common instruction (all its bytes) is at least this share of the instructions is
 * repetitive (tables of words with a constant half, unrolled data): code there is only "weak". Compiled code:
 * 99th percentile 0.18-0.35; the V810 tables of Mayjinsen at 0x60000: 0.48.
 */
export const REPEAT_AT = 0.4;

/** share of the most common instruction in d[from, to) */
function repetition(cpu, keyOf, d, from, to) {
  const counts = new Map();
  let n = 0;
  let top = 0;
  for (let i = from + ((cpu.align - (from % cpu.align)) % cpu.align); i < to;) {
    let l = lengthOf(cpu.id, keyOf(d, i, to));
    if (l === undefined) l = Math.max(cpu.align, cpu.decode(d, i, 0).len || cpu.align);
    let h = 0x811c9dc5;
    for (let j = 0; j < l && i + j < to; j++) h = Math.imul(h ^ d[i + j], 16777619);
    const c = (counts.get(h) ?? 0) + 1;
    counts.set(h, c);
    if (c > top) top = c;
    n++;
    i += l;
  }
  return n ? top / n : 0;
}

/** Block size for a data length: at least 256 bytes, a multiple of the CPU alignment, at most 16384 blocks. */
export function blockBytesFor(length, align = 1) {
  let b = Math.max(MAP_MIN_BLOCK, Math.ceil(length / MAP_MAX_BLOCKS));
  if (b % align) b += align - (b % align);
  return b;
}

/**
 * A code map job: step(maxBlocks) scores more blocks and returns true when done.
 * map: { cpu, blockBytes, count, done, raw: Float32Array (block score, NaN = not yet), score (smoothed),
 *        cls: Uint8Array }
 */
export function createCodeMapJob(data, cpuId) {
  const cpu = cpuById(cpuId);
  const scorer = createScorer(`code:${cpu.id}`);
  const blockBytes = blockBytesFor(data.length, cpu.align);
  const count = Math.ceil(data.length / blockBytes);
  const raw = new Float32Array(count).fill(NaN);
  const score = new Float32Array(count).fill(NaN);
  const cls = new Uint8Array(count).fill(CODE_NO);
  const repeat = new Float32Array(count); // share of the most common instruction (code-like blocks only)
  const keyOf = walkKeyFn(cpu.id);
  const map = { cpu: cpu.id, blockBytes, count, done: count === 0, raw, score, cls, repeat };
  let next = 0;
  let classified = 0; // blocks whose smoothed score is final

  const classify = (upTo) => {
    for (let b = classified; b < upTo; b++) {
      let sum = 0;
      let n = 0;
      for (let k = Math.max(0, b - SMOOTH); k <= Math.min(count - 1, b + SMOOTH); k++) {
        // fill blocks do not pull their code neighbors down (code next to padding stays code)
        if (raw[k] > FILL_SCORE) { sum += raw[k]; n++; }
      }
      const s = raw[b] <= FILL_SCORE ? FILL_SCORE : (n ? sum / n : raw[b]);
      score[b] = s;
      cls[b] = raw[b] <= FILL_SCORE ? CODE_FILL : s >= CODE_AT ? CODE_YES : s >= WEAK_AT ? CODE_WEAK : CODE_NO;
      if (cls[b] === CODE_YES && repeat[b] >= REPEAT_AT) cls[b] = CODE_WEAK;
    }
    classified = Math.max(classified, upTo);
  };

  return {
    map,
    step(maxBlocks = 512) {
      const end = Math.min(count, next + maxBlocks);
      for (let b = next; b < end; b++) {
        const start = b * blockBytes;
        const end2 = Math.min(data.length, start + blockBytes);
        raw[b] = scorer.score(data, [[start, end2]]);
        if (raw[b] > WEAK_AT) repeat[b] = repetition(cpu, keyOf, data, start, end2);
      }
      next = end;
      classify(next === count ? count : Math.max(0, next - SMOOTH));
      map.done = next === count;
      return map.done;
    },
    get progress() { return count ? next / count : 1; },
  };
}

const cache = new WeakMap(); // data -> Map(cpu -> job)

/** The (possibly unfinished) job for a data buffer and CPU, shared by every caller. */
export function codeMapJob(data, cpuId) {
  let perCpu = cache.get(data);
  if (!perCpu) { perCpu = new Map(); cache.set(data, perCpu); }
  let job = perCpu.get(cpuId);
  if (!job) { job = createCodeMapJob(data, cpuId); perCpu.set(cpuId, job); }
  return job;
}

/** The whole map at once. */
export function computeCodeMap(data, cpuId) {
  const job = createCodeMapJob(data, cpuId);
  while (!job.step(4096));
  return job.map;
}

const isCode = (c) => c === CODE_YES;

/**
 * Offset of the start of the next (dir = 1) or previous (dir = -1) code region from `offset`, or -1. A region
 * starts at a code block whose previous block is not code. Only classified blocks are searched.
 */
export function findCodeRegion(map, offset, dir) {
  const { blockBytes, count, cls } = map;
  const here = Math.min(count - 1, Math.floor(offset / blockBytes));
  const start = (b) => isCode(cls[b]) && (b === 0 || !isCode(cls[b - 1]));
  if (dir > 0) {
    for (let b = here + 1; b < count; b++) if (!Number.isNaN(map.score[b]) && start(b)) return b * blockBytes;
    return -1;
  }
  // backwards: the start of the region we are in (if past its start), else the previous region
  for (let b = here; b >= 0; b--) {
    if (!Number.isNaN(map.score[b]) && start(b) && b * blockBytes < offset) return b * blockBytes;
  }
  return -1;
}

/** Summary of a block range for the view: [cls of the majority, mean smoothed score]. */
export function rangeSummary(map, b0, b1) {
  const counts = [0, 0, 0, 0];
  let sum = 0;
  let n = 0;
  for (let b = b0; b < b1 && b < map.count; b++) {
    if (Number.isNaN(map.score[b])) continue;
    counts[map.cls[b]]++;
    if (map.cls[b] !== CODE_FILL) { sum += map.score[b]; n++; }
  }
  if (!n && !counts[CODE_FILL]) return null;
  // any code in the range wins over the rest (a pixel should not hide a small code region)
  const cls = counts[CODE_YES] ? CODE_YES : counts[CODE_WEAK] ? CODE_WEAK : counts[CODE_NO] >= counts[CODE_FILL] ? CODE_NO : CODE_FILL;
  return [cls, n ? sum / n : FILL_SCORE];
}
