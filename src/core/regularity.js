// Regularity scores and diagnostics for the pipeline (stage 12b, D66). No DOM.
//
// A score says how regular the data looks for one target; higher is more regular. Scores are computed on a
// sample: the whole range when it is small, otherwise windows spread evenly over it.
//
// Ranges are [start, end, origin]: the bytes data[start..end) stand for the real offsets origin.. (origin
// defaults to start). Sampled candidates are scored on a compact copy of their windows, so the real offset
// matters for row and instruction alignment.
//
// The generic score (order-1 entropy) cannot see data-line swaps or a constant XOR: both only rename byte
// values, and no entropy changes under a renaming. Graphics, code and text scores can.

import { createPixelFormat } from './gfx/pixelformat.js';
import { decodeRows, NO_DATA } from './gfx/decode.js';
import { CPUS, cpuById } from './disasm/index.js';
import { addressBits } from './transforms.js';
import { OPFREQ } from './opfreq.js';
import { MODEL_KEYS, tableOf, walkKeyFn, walkKeyBytes, modelOf, randomLog2, keyBytesOf, argClass, argSlots, lengthOf, lowInformation } from './opmodel.js';

export const SAMPLE = Object.freeze({ whole: 256 * 1024, windows: 16, window: 16 * 1024 });
export const SMALL_SAMPLE = Object.freeze({ whole: 4 * 1024, windows: 8, window: 512 }); // exhaustive search

const SAME_SCORE = new Set(['g65816-lorom', 'g65816-hirom', 'riscv32-mcu', 'mips-psx', 'h8s', '8085', '80186', 'v30', 'upi41', 'tms9995', 'c166', 'eec8065', 'eec8065-4x64', 'eec8065-2x56', 'eec8065-2x56r', 'ppc-mpc5xx', 'ppc-gekko', 'ppc-403']);

export const TARGETS = Object.freeze([
  { id: 'generic', label: 'Generic (order-1 entropy)' },
  { id: 'gfx', label: 'Graphics (comparison layout)' },
  // only CPUs with a frequency table (D72: a local corpus was available); variants that only map addresses
  // differently score exactly like their base CPU and are left out (D95)
  ...CPUS.filter((c) => OPFREQ[tableOf(c.id)] && MODEL_KEYS[c.id] && !SAME_SCORE.has(c.id)).map((c) => ({ id: `code:${c.id}`, label: `Code: ${c.name}` })),
  { id: 'text', label: 'Text (current encoding)' },
]);
export const isTarget = (id) => TARGETS.some((t) => t.id === id);

/** Targets that do not notice data-line swaps and constant XORs. */
export const valueBlind = (target) => target === 'generic';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Sample windows of [range.start, range.end) (default: all n bytes), aligned to 64 bytes.
 * @returns {number[][]} [start, end, origin][]
 */
export function sampleRanges(n, range = null, budget = SAMPLE) {
  let a = 0;
  let b = n;
  if (range) {
    a = clamp(Math.floor(range.start), 0, n);
    b = clamp(Math.ceil(range.end), a, n);
  }
  const len = b - a;
  if (len <= 0) return [];
  if (len <= budget.whole) return [[a, b, a]];
  const w = budget.window;
  const step = (len - w) / (budget.windows - 1);
  const out = [];
  for (let k = 0; k < budget.windows; k++) {
    const s = Math.min(b - w, (a + Math.round(k * step)) & ~63);
    const start = Math.max(a, s);
    if (!out.length || start >= out[out.length - 1][1]) out.push([start, start + w, start]);
  }
  return out;
}

// ---- scorers ----

function genericScorer() {
  const joint = new Uint32Array(65536);
  const prev = new Uint32Array(256);
  return {
    id: 'generic',
    score(d, ranges) {
      joint.fill(0);
      prev.fill(0);
      let n = 0;
      for (const [a, b] of ranges) {
        for (let i = a + 1; i < b; i++) {
          joint[(d[i - 1] << 8) | d[i]]++;
          prev[d[i - 1]]++;
          n++;
        }
      }
      if (!n) return 0;
      let h = 0;
      for (let x = 0; x < 65536; x++) {
        const c = joint[x];
        if (c) h += c * Math.log2(prev[x >> 8] / c);
      }
      return 1 - h / n / 8;
    },
    format: (v) => `H₁ ${((1 - v) * 8).toFixed(3)} bits/byte`,
  };
}

function graphicsScorer(pixel, width) {
  const fmt = createPixelFormat(pixel, 0);
  const rowBits = width * fmt.bpp;
  let cur = new Uint32Array(width);
  let prev = new Uint32Array(width);
  return {
    id: 'gfx',
    score(d, ranges) {
      let eq = 0;
      let tot = 0;
      for (const [a, b, org = a] of ranges) {
        // whole rows of the real data inside the window
        const r0 = Math.ceil((org * 8) / rowBits);
        const r1 = Math.floor(((org + b - a) * 8) / rowBits);
        for (let r = r0; r < r1; r++) {
          fmt.run(d, r * rowBits - org * 8 + a * 8, width, cur, 0, 0xffffffff);
          for (let x = 1; x < width; x++) if (cur[x] === cur[x - 1]) eq++;
          tot += width - 1;
          if (r > r0) {
            for (let x = 0; x < width; x++) if (cur[x] === prev[x]) eq++;
            tot += width;
          }
          [cur, prev] = [prev, cur];
        }
      }
      return tot ? eq / tot : 0;
    },
    format: (v) => `${(v * 100).toFixed(2)}% equal neighbor pixels`,
  };
}

/**
 * Graphics in a tile layout (D67): equal neighbors in the image as the comparison draws it (tiles side by
 * side, rows of tiles one under another). Plane offsets may point far from the tile (RGN_FRAC), so the score
 * needs the whole data, not a copy of the windows: needsFull.
 * @param {{ fmt: object, lay: object }} t pixel format and tiles layout (tilelayout.js tiles())
 */
function tilesScorer({ fmt, lay }) {
  const W = lay.width;
  const H = lay.rowHeight;
  const buf = new Uint16Array(W * H);
  const lastLine = new Uint16Array(W);
  return {
    id: 'gfx',
    needsFull: true,
    score(d, ranges) {
      let eq = 0;
      let tot = 0;
      for (const [a, b] of ranges) {
        const r0 = Math.ceil((a * 8) / lay.rowBits);
        const r1 = Math.floor((b * 8) / lay.rowBits);
        let prevRow = false;
        for (let r = r0; r < r1; r++) {
          if (lay.limitBits !== undefined && r * lay.rowBits >= lay.limitBits) break;
          decodeRows(d, 0, r, 1, fmt, lay, buf);
          for (let y = 0; y < H; y++) {
            const o = y * W;
            for (let x = 1; x < W; x++) {
              const v = buf[o + x];
              if (v === NO_DATA || buf[o + x - 1] === NO_DATA) continue;
              tot++;
              if (v === buf[o + x - 1]) eq++;
            }
            const above = y > 0 ? buf.subarray(o - W, o) : prevRow ? lastLine : null;
            if (!above) continue;
            for (let x = 0; x < W; x++) {
              const v = buf[o + x];
              if (v === NO_DATA || above[x] === NO_DATA) continue;
              tot++;
              if (v === above[x]) eq++;
            }
          }
          lastLine.set(buf.subarray((H - 1) * W, H * W));
          prevRow = true;
        }
      }
      return tot ? eq / tot : 0;
    },
    format: (v) => `${(v * 100).toFixed(2)}% equal neighbor pixels (tiles)`,
  };
}

const models = new Map();

function base64Bytes(s) {
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Per walk key: instruction length (from the disassembler, lazily) and the log-likelihood ratio of the
 * opcode against random bytes, from the frequency tables (opfreq.js).
 */
function codeModel(cpu) {
  let m = models.get(cpu.id);
  if (m) return m;
  const id = cpu.id;
  const keys = MODEL_KEYS[id];
  const t = OPFREQ[tableOf(id)];
  const q = base64Bytes(t.op);
  const llr = new Float32Array(keys.walk);
  for (let w = 0; w < keys.walk; w++) llr[w] = -q[modelOf(id, w)] / 8 - randomLog2(id, w);
  const qa = base64Bytes(t.arg);
  const arg = Float32Array.from(qa, (v) => 8 - v / 8);
  const len = new Uint8Array(keys.walk);
  const skip = new Uint8Array(keys.walk);
  const buf = new Uint8Array(16);
  const fill = (key) => {
    const known = lengthOf(id, key);
    if (known !== undefined) {
      len[key] = known;
    } else {
      buf.fill(0);
      buf.set(walkKeyBytes(id, key));
      len[key] = Math.max(cpu.align, cpu.decode(buf, 0, 0).len || cpu.align);
    }
    skip[key] = keyBytesOf(id, key);
    if (slots) slots[key] = argSlots(id, key);
  };
  // CPUs whose operand bytes are not the tail of the instruction (MIPS): explicit [offset, class] lists
  const slots = argSlots(id, 0) ? new Array(keys.walk) : null;
  m = { cpu, len, skip, slots, llr, arg, keyOf: walkKeyFn(id), fill };
  models.set(id, m);
  return m;
}

/** Score per byte of a fill / sparse table block (opmodel.js lowInformation): below noise (D76). */
export const FILL_SCORE = -4;
const CODE_BLOCK = 256;

function codeScorer(cpuId) {
  const m = codeModel(cpuById(cpuId));
  const align = m.cpu.align;
  const hist = new Uint16Array(256);
  return {
    id: `code:${cpuId}`,
    score(d, ranges) {
      let sum = 0;
      let total = 0;
      for (const [a, b, org = a] of ranges) {
        let i = a + ((align - (org % align)) % align);
        // blocks of >= 256 bytes on instruction boundaries: the opcode likelihood ratio, or FILL_SCORE
        let start = i;
        let block = 0;
        const close = (end) => {
          if (end > start) sum += lowInformation(d, start, end, hist) ? FILL_SCORE * (end - start) : block;
          total += end - start;
          start = end;
          block = 0;
        };
        while (i < b) {
          const key = m.keyOf(d, i, b);
          if (!m.len[key]) m.fill(key);
          const l = m.len[key];
          block += m.llr[key];
          if (m.slots) {
            for (const [o, c] of m.slots[key]) if (i + o < b) block += m.arg[c * 256 + d[i + o]];
          } else {
            for (let j = m.skip[key]; j < l && i + j < b; j++) block += m.arg[argClass(l, j) * 256 + d[i + j]];
          }
          i += l;
          if (i - start >= CODE_BLOCK) close(Math.min(i, b));
        }
        close(Math.min(i, b));
      }
      return total ? sum / total : 0;
    },
    // log-likelihood ratio of the opcodes against random bytes, per byte (> 0: more code-like than noise);
    // fill / sparse table blocks count FILL_SCORE
    format: (v) => `${v.toFixed(3)} bits/byte opcode likelihood`,
  };
}

function charWeight(text, ok) {
  if (!ok) return 0;
  if (text === ' ' || /^\p{L}+$/u.test(text)) return 1;
  if (/^\d+$/.test(text)) return 0.7;
  return 0.4;
}

function textScorer(enc) {
  let table = null;
  if (enc?.single) {
    table = new Float32Array(256);
    for (let b = 0; b < 256; b++) table[b] = charWeight(enc.single.text[b], enc.single.ok[b] === 1);
  }
  const tok = {};
  return {
    id: 'text',
    score(d, ranges) {
      let good = 0;
      let total = 0;
      for (const [a, b] of ranges) {
        if (table) {
          for (let i = a; i < b; i++) good += table[d[i]];
          total += b - a;
          continue;
        }
        const view = d.subarray(0, b);
        for (let i = a; i < b;) {
          enc.next(view, i, tok);
          good += charWeight(tok.text, tok.ok) * tok.len;
          total += tok.len;
          i += tok.len;
        }
      }
      return total ? good / total : 0;
    },
    format: (v) => `${(v * 100).toFixed(2)}% text-like`,
  };
}

/**
 * @param {string} target TARGETS id
 * @param {{ pixel?: object, width?: number, encoding?: object, tiles?: { fmt: object, lay: object } }} opts
 *   tiles: graphics in that tile layout instead of linear rows (D67)
 * @returns {{ id: string, needsFull?: boolean, score(data: Uint8Array, ranges: number[][]): number, format(v: number): string }}
 */
/** Whether a CPU has a Code score (an opcode frequency table and a walk model); TriCore has none yet (D90). */
export const hasCodeScore = (cpuId) => Boolean(OPFREQ[tableOf(cpuId)] && MODEL_KEYS[cpuId]);

export function createScorer(target, opts = {}) {
  if (target === 'gfx' && opts.tiles) return tilesScorer(opts.tiles);
  if (target === 'gfx') return graphicsScorer(opts.pixel ?? { kind: 'packed', bpp: 4, order: 'msb' }, opts.width ?? 128);
  if (target === 'text') return textScorer(opts.encoding);
  if (target?.startsWith('code:')) return codeScorer(target.slice(5));
  return genericScorer();
}

// ---- diagnostics ----

const POPCOUNT = Uint8Array.from({ length: 256 }, (_, v) => {
  let c = 0;
  for (let x = v; x; x &= x - 1) c++;
  return c;
});

/** Up to `max` sample positions spread over the ranges. */
function positions(ranges, max) {
  const total = ranges.reduce((s, [a, b]) => s + b - a, 0);
  const stride = Math.max(1, total / max);
  const out = [];
  let carry = 0;
  for (const [a, b] of ranges) {
    for (let x = a + carry; x < b; x += stride) out.push(Math.floor(x));
    carry = 0;
  }
  return out;
}

/**
 * Address line profile: for each line Ak, the mean Hamming distance (0..1, 0.5 = unrelated) between the byte
 * at i and the byte at i ^ 2^k, over sample positions i in the ranges (partners anywhere in the data).
 * @returns {Float64Array} one value per address line of the data
 */
export function addressProfile(data, ranges, max = 65536) {
  const n = data.length;
  const lines = addressBits(Math.max(2, n));
  const out = new Float64Array(lines);
  const pos = positions(ranges, max);
  for (let k = 0; k < lines; k++) {
    const bit = 2 ** k;
    let dist = 0;
    let cnt = 0;
    for (const i of pos) {
      const j = (i ^ bit) >>> 0;
      if (j >= n) continue;
      dist += POPCOUNT[data[i] ^ data[j]];
      cnt++;
    }
    out[k] = cnt ? dist / (8 * cnt) : NaN;
  }
  return out;
}

/** 16-bit word of the pair whose high byte is at i, or -1 (pair modes as in the Data lines 16 step). */
function wordAt(data, i, pair) {
  const n = data.length;
  if (pair === 'halves') {
    const half = Math.floor(n / 2);
    return i < half ? (data[i] << 8) | data[i + half] : -1;
  }
  if (i & 1 || i + 1 >= n) return -1;
  return pair === 'be' ? (data[i] << 8) | data[i + 1] : (data[i + 1] << 8) | data[i];
}

/**
 * Data bit statistics over bytes (pair = null) or 16-bit pairs ('be' | 'le' | 'halves').
 * @returns {{ bits: number, ones: Float64Array, phi: Float64Array, agree: Float64Array, count: number }}
 *   ones[j] = P(bit j = 1); phi[j * bits + k] = correlation of bits j and k in the same unit;
 *   agree[j] = P(bit j equals bit j of the next unit)
 */
export function bitStats(data, ranges, pair = null, max = 65536) {
  const bits = pair ? 16 : 8;
  const ones = new Float64Array(bits);
  const both = new Float64Array(bits * bits);
  const agree = new Float64Array(bits);
  let count = 0;
  let pairsCount = 0;
  const unit = pair === 'halves' ? 1 : pair ? 2 : 1;
  const value = pair ? (i) => wordAt(data, i, pair) : (i) => (i < data.length ? data[i] : -1);
  for (const i0 of positions(ranges, max)) {
    const i = pair && pair !== 'halves' ? i0 & ~1 : i0;
    const v = value(i);
    if (v < 0) continue;
    count++;
    for (let j = 0; j < bits; j++) {
      if (!((v >> j) & 1)) continue;
      ones[j]++;
      for (let k = 0; k < bits; k++) if ((v >> k) & 1) both[j * bits + k]++;
    }
    const w = value(i + unit);
    if (w >= 0) {
      pairsCount++;
      const same = ~(v ^ w);
      for (let j = 0; j < bits; j++) agree[j] += (same >> j) & 1;
    }
  }
  const phi = new Float64Array(bits * bits);
  if (count) {
    for (let j = 0; j < bits; j++) ones[j] /= count;
    for (let j = 0; j < bits; j++) {
      for (let k = 0; k < bits; k++) {
        const pj = ones[j];
        const pk = ones[k];
        const den = Math.sqrt(pj * (1 - pj) * pk * (1 - pk));
        phi[j * bits + k] = den > 1e-9 ? (both[j * bits + k] / count - pj * pk) / den : 0;
      }
    }
  }
  if (pairsCount) for (let j = 0; j < bits; j++) agree[j] /= pairsCount;
  return { bits, ones, phi, agree, count };
}

const condTest = (cond) => (cond && cond.mask ? (i) => ((i & cond.mask) >>> 0) === (cond.value >>> 0) : null);

/** Most common byte per phase i % len, with its share, over positions that pass the condition. */
export function xorModes(data, ranges, len, cond = null) {
  const test = condTest(cond);
  const hist = new Uint32Array(len * 256);
  const tot = new Uint32Array(len);
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i++) {
      if (test && !test(i)) continue;
      const p = i % len;
      hist[p * 256 + data[i]]++;
      tot[p]++;
    }
  }
  const key = [];
  const share = [];
  for (let p = 0; p < len; p++) {
    let best = 0;
    for (let v = 1; v < 256; v++) if (hist[p * 256 + v] > hist[p * 256 + best]) best = v;
    key.push(best);
    share.push(tot[p] ? hist[p * 256 + best] / tot[p] : 0);
  }
  return { key, share };
}

/** For each address line Ak: the most common byte where Ak = 0 and where Ak = 1 (with shares). */
export function lineModes(data, ranges, cond = null, maxLines = 24) {
  const test = condTest(cond);
  const lines = Math.min(maxLines, addressBits(Math.max(2, data.length)));
  const hist = new Uint32Array(lines * 2 * 256);
  const tot = new Uint32Array(lines * 2);
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i++) {
      if (test && !test(i)) continue;
      const v = data[i];
      for (let k = 0; k < lines; k++) {
        const s = k * 2 + ((i >>> k) & 1);
        hist[s * 256 + v]++;
        tot[s]++;
      }
    }
  }
  const out = [];
  for (let k = 0; k < lines; k++) {
    const side = (s) => {
      let best = 0;
      for (let v = 1; v < 256; v++) if (hist[s * 256 + v] > hist[s * 256 + best]) best = v;
      return [best, tot[s] ? hist[s * 256 + best] / tot[s] : 0];
    };
    const [m0, s0] = side(k * 2);
    const [m1, s1] = side(k * 2 + 1);
    out.push({ k, m0, s0, m1, s1, n0: tot[k * 2], n1: tot[k * 2 + 1] });
  }
  return out;
}
