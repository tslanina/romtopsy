// Similarity inside the data (D190).
//  - self-similarity: the data cut into up to 256 blocks; for every two blocks the share of the 8-byte sequences
//    they have in common (a Jaccard estimate by one-permutation MinHash: 64 bins of the hashed sequences, the
//    smallest in each), a dot plot. Copies, repeated banks and moved data show as lines off the diagonal, even
//    when the copy is shifted inside the block (then over two neighbor blocks, each about a third);
//  - exact repeats at any shift (anchored windows and a rolling hash): the list of copies;
//  - like an example: blocks of the size of the selection along the whole data, ranked by how alike their
//    byte and delta distributions are to the selection's (Jensen–Shannon divergence), and the selection against
//    the rest of the data (JS divergence, two-sample χ²).

import { job } from './stats.js';
import { igamc } from './nist.js';

const BINS = 64;
const SHINGLE = 8; // bytes of a sequence (a multiple of 4)
const EMPTY = 0xffffffff;

const mix = (x) => {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
};

/**
 * @returns job → { count, blk, sim: Float32Array (count × count), fill: Uint8Array (1: a block of one value),
 *   copies: [{ a, b, len, sim }] (a range of bytes and where it is again, strongest first) }
 */
export function selfSimJob(data, a, b, maxBlocks = 256) {
  return job(function* selfSim() {
    const n = b - a;
    const count = Math.max(0, Math.min(maxBlocks, Math.floor(n / 64)));
    const blk = count ? Math.floor(n / count) : 0;
    const sig = new Uint32Array(count * BINS).fill(EMPTY);
    const fill = new Uint8Array(count);
    const cnt = new Uint32Array(256);
    let work = 0;
    for (let k = 0; k < count; k++) {
      const p = a + k * blk;
      const e = p + blk;
      cnt.fill(0);
      let top = 0;
      for (let i = p; i < e; i++) if (++cnt[data[i]] > top) top = cnt[data[i]];
      fill[k] = top >= 0.9 * blk ? 1 : 0;
      const base = k * BINS;
      for (let i = p; i + SHINGLE <= e; i++) {
        // a sequence of SHINGLE bytes: short ones are shared by any two blocks of the same kind of data (tiles of
        // few colors, code of one compiler), long ones only by copies
        let h = 0x9e3779b9;
        for (let q = i; q < i + SHINGLE; q += 4) h = mix(h ^ ((data[q] | (data[q + 1] << 8) | (data[q + 2] << 16) | (data[q + 3] << 24)) >>> 0));
        const bin = base + (h >>> 26);
        const v = h & 0x3ffffff;
        if (v < sig[bin]) sig[bin] = v;
      }
      work += blk;
      if (work > 1 << 18) { work = 0; yield (k / count) * 0.8; }
    }
    const sim = new Float32Array(count * count);
    for (let i = 0; i < count; i++) {
      sim[i * count + i] = 1;
      for (let j = i + 1; j < count; j++) {
        let both = 0;
        let same = 0;
        for (let t = 0; t < BINS; t++) {
          const x = sig[i * BINS + t];
          const y = sig[j * BINS + t];
          if (x === EMPTY && y === EMPTY) continue;
          both++;
          if (x === y) same++;
        }
        const s = both ? same / both : 0;
        sim[i * count + j] = s;
        sim[j * count + i] = s;
      }
    }
    return { count, blk, sim, fill };
  });
}

// ---- exact repeats ----

const RW = 64; // bytes of a window
const RA = 64; // anchors every this many bytes

/** Bytes a copy needs to be listed: about n / 1024, 256 B … 4 KB. */
export const repeatMin = (n) => Math.max(256, Math.min(4096, Math.floor(n / 1024)));

/**
 * Parts of [a, b) that occur again elsewhere, at any shift: windows of RW bytes at every RA-th offset are the
 * anchors (windows of fewer than 12 distinct values left out: fill, sparse tables); a rolling hash finds them
 * again at every later offset, and each match is extended both ways. Overlapping matches (periodic data) do
 * not count.
 * @returns job → [{ src, dst, len }] (the copy at dst repeats src), longest first
 */
export function repeatsJob(data, a, b, minLen = repeatMin(b - a)) {
  return job(function* repeats() {
    const P = 0x01000193;
    let PW = 1;
    for (let k = 0; k < RW - 1; k++) PW = Math.imul(PW, P);
    const hashAt = (s) => { let h = 0; for (let k = 0; k < RW; k++) h = (Math.imul(h, P) + data[s + k]) | 0; return h; };
    const seen = new Uint8Array(256);
    const varied = (s) => {
      seen.fill(0);
      let d = 0;
      for (let k = 0; k < RW; k++) if (!seen[data[s + k]]++) d++;
      return d >= 12;
    };
    const anchors = new Map();
    const bits = new Uint8Array(1 << 21);
    for (let s = a; s + RW <= b; s += RA) {
      if (!varied(s)) continue;
      const h = hashAt(s);
      if (!anchors.has(h)) { anchors.set(h, s); bits[(h >>> 3) & 0x1fffff] |= 1 << (h & 7); }
      if (((s - a) & 0xfffff) === 0) yield ((s - a) / (b - a)) * 0.2;
    }
    const out = [];
    let i = a;
    let h = i + RW <= b ? hashAt(i) : 0;
    let last = i;
    while (i + RW <= b) {
      if (bits[(h >>> 3) & 0x1fffff] & (1 << (h & 7))) {
        const s = anchors.get(h);
        if (s !== undefined && s < i) {
          let k = 0;
          while (k < RW && data[s + k] === data[i + k]) k++;
          if (k === RW) {
            let s0 = s;
            let i0 = i;
            while (s0 > a && data[s0 - 1] === data[i0 - 1]) { s0--; i0--; }
            let len = i - i0 + RW;
            while (i0 + len < b && data[s0 + len] === data[i0 + len]) len++;
            if (len >= minLen && i0 - s0 >= len) {
              out.push({ src: s0, dst: i0, len });
              i = i0 + len;
              if (i + RW <= b) h = hashAt(i);
              continue;
            }
          }
        }
      }
      if (i + RW >= b) break;
      h = (Math.imul(h - Math.imul(data[i], PW), P) + data[i + RW]) | 0;
      i++;
      if (i - last > 1 << 18) { last = i; yield 0.2 + (0.8 * (i - a)) / (b - a); }
    }
    out.sort((x, y) => y.len - x.len);
    return out.slice(0, 200);
  });
}

// ---- like an example ----

/** Jensen–Shannon divergence (bits, 0 … 1) of two count arrays with totals ta, tb. */
export function jsDivergence(p, ta, q, tb) {
  if (!ta || !tb) return 1;
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const x = p[i] / ta;
    const y = q[i] / tb;
    const m = (x + y) / 2;
    if (x) s += x * Math.log2(x / m);
    if (y) s += y * Math.log2(y / m);
  }
  return Math.max(0, Math.min(1, s / 2));
}

/** Two-sample χ² of two histograms: are they drawn from one distribution? → { chi2, df, p } */
export function twoSampleChi2(p, ta, q, tb) {
  const k1 = Math.sqrt(tb / ta);
  const k2 = Math.sqrt(ta / tb);
  let chi2 = 0;
  let df = -1;
  for (let i = 0; i < p.length; i++) {
    if (!p[i] && !q[i]) continue;
    chi2 += (k1 * p[i] - k2 * q[i]) ** 2 / (p[i] + q[i]);
    df++;
  }
  return { chi2, df: Math.max(1, df), p: igamc(Math.max(1, df) / 2, chi2 / 2) };
}

const histOf = (data, s, e) => {
  const h = new Float64Array(256);
  const d = new Float64Array(256);
  for (let i = s; i < e; i++) { h[data[i]]++; if (i > s) d[(data[i] - data[i - 1]) & 255]++; }
  return { h, d, n: e - s };
};

/**
 * Blocks of the example's size (64 B … 64 KB) every half block along [0, data.length), each with its distance
 * to the example: the mean of the JS divergences of the byte counts and of the delta counts (0: alike).
 * @returns job → { len, step, pos: Float64Array, dist: Float32Array, best: [{ start, end, dist }] (not
 *   overlapping each other or the example), vsRest: { js, chi2 } }
 */
export function similarJob(data, ex0, ex1) {
  return job(function* similar() {
    const n = data.length;
    const ex = histOf(data, ex0, ex1);
    // the example against the rest of the data
    const all = histOf(data, 0, n);
    const restH = all.h.map((v, i) => v - ex.h[i]);
    const restN = n - ex.n;
    const vsRest = restN > 0 ? { js: jsDivergence(ex.h, ex.n, restH, restN), chi2: twoSampleChi2(ex.h, ex.n, restH, restN) } : null;
    yield 0.05;
    const len = Math.max(64, Math.min(65536, ex1 - ex0, n));
    const step = Math.max(1, len >> 1);
    const count = n >= len ? Math.floor((n - len) / step) + 1 : 0;
    const pos = new Float64Array(count);
    const dist = new Float32Array(count);
    const h = new Float64Array(256);
    const d = new Float64Array(256);
    let work = 0;
    for (let k = 0; k < count; k++) {
      const p = k * step;
      h.fill(0);
      d.fill(0);
      for (let i = p; i < p + len; i++) { h[data[i]]++; if (i > p) d[(data[i] - data[i - 1]) & 255]++; }
      pos[k] = p;
      dist[k] = (jsDivergence(ex.h, ex.n, h, len) + jsDivergence(ex.d, Math.max(1, ex.n - 1), d, len - 1)) / 2;
      work += len;
      if (work > 1 << 18) { work = 0; yield 0.05 + (0.95 * k) / count; }
    }
    // the best blocks that overlap neither each other nor the example
    const order = [...dist.keys()].sort((x, y) => dist[x] - dist[y]);
    const best = [];
    for (const k of order) {
      const s = pos[k];
      const e = s + len;
      if (s < ex1 && e > ex0) continue;
      if (best.some((q) => s < q.end && e > q.start)) continue;
      best.push({ start: s, end: e, dist: dist[k] });
      if (best.length >= 20) break;
    }
    return { len, step, pos, dist, best, vsRest };
  });
}
