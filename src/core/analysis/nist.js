// Statistical tests for randomness from NIST SP 800-22 rev. 1a (D190): frequency (monobit), frequency within
// a block, runs, the longest run of ones in a block, cumulative sums (forward), approximate entropy and the
// discrete Fourier transform (spectral) test — on the bits of the data, most significant bit of each byte first.
// A p-value of at least 0.01 passes. Random data fails one test in a hundred by chance; code, text, tables
// and packed streams with headers fail some or all of them.

import { job, POP } from './stats.js';

export const NIST_ALPHA = 0.01;
export const NIST_MAX_BYTES = 1 << 20; // the bits of the first 1 MB

// ---- special functions ----

/** ln Γ(x), Lanczos (g = 7). */
export function lnGamma(x) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let s = c[0];
  for (let i = 1; i < 9; i++) s += c[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(s);
}

/** The regularized upper incomplete gamma function Q(a, x) (NIST's igamc): a series below a + 1, a continued fraction above. */
export function igamc(a, x) {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - lnGamma(a));
  if (x < a + 1) {
    let ap = a;
    let del = 1 / a;
    let sum = del;
    for (let n = 0; n < 10000; n++) {
      ap++;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-16) break;
    }
    return Math.max(0, 1 - sum * front);
  }
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 10000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  return Math.min(1, front * h);
}

export const erfc = (x) => (x >= 0 ? igamc(0.5, x * x) : 2 - igamc(0.5, x * x));
const Phi = (z) => 0.5 * erfc(-z / Math.SQRT2);

// ---- FFT ----

/** In-place radix-2 FFT of re / im (length a power of two). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

// ---- the tests ----

export const NIST_TESTS = Object.freeze([
  ['frequency', 'Frequency (monobit)', 'As many 1s as 0s'],
  ['block', 'Frequency within a block', 'As many 1s as 0s in each block of 128 bits'],
  ['runs', 'Runs', 'Runs of equal bits as long and as many as chance gives (skipped when the monobit share is far off)'],
  ['longest', 'Longest run of ones in a block', 'The longest run of 1s in each block (8, 128 or 10 000 bits) as chance gives'],
  ['cusum', 'Cumulative sums', 'The running sum of ±1 does not wander off: no part of the data has too many 1s or 0s'],
  ['apen', 'Approximate entropy', 'Every pattern of m and m + 1 bits as common as chance gives'],
  ['dft', 'Spectral (DFT)', 'No periodic patterns: the peaks of the Fourier transform of the bits as chance gives'],
]);

/**
 * The tests on the bits of `bytes` (at most NIST_MAX_BYTES of them).
 * @returns job → { bits, results: [{ id, name, what, p (null: not run), note }] }
 */
export function nistJob(bytes) {
  return job(function* nist() {
    const B = bytes.length > NIST_MAX_BYTES ? bytes.subarray(0, NIST_MAX_BYTES) : bytes;
    const n = B.length * 8;
    const bit = (i) => (B[i >> 3] >> (7 - (i & 7))) & 1;
    const res = {};
    const skip = (id, note) => { res[id] = { p: null, note }; };
    if (n < 100) {
      for (const [id] of NIST_TESTS) skip(id, 'needs 100 bits or more');
      return pack(n, res);
    }
    // frequency
    let ones = 0;
    for (let i = 0; i < B.length; i++) ones += POP[B[i]];
    const S = 2 * ones - n;
    res.frequency = { p: erfc(Math.abs(S) / Math.sqrt(n) / Math.SQRT2), note: `${((ones / n) * 100).toFixed(3)} % ones` };
    yield 0.05;
    // frequency within a block (M = 128 bits = 16 bytes)
    const M = 128;
    const N = Math.floor(n / M);
    let chi = 0;
    for (let k = 0; k < N; k++) {
      let o = 0;
      for (let j = k * 16; j < k * 16 + 16; j++) o += POP[B[j]];
      chi += (o / M - 0.5) ** 2;
    }
    chi *= 4 * M;
    res.block = N ? { p: igamc(N / 2, chi / 2), note: `${N} blocks, χ² ${chi.toFixed(1)}` } : { p: null, note: 'too short' };
    yield 0.1;
    // runs
    const pi = ones / n;
    if (Math.abs(pi - 0.5) >= 2 / Math.sqrt(n)) res.runs = { p: 0, note: 'not run: the monobit share is too far from ½' };
    else {
      let V = 1;
      for (let i = 1; i < n; i++) if (bit(i) !== bit(i - 1)) V++;
      res.runs = { p: erfc(Math.abs(V - 2 * n * pi * (1 - pi)) / (2 * Math.sqrt(2 * n) * pi * (1 - pi))), note: `${V} runs` };
    }
    yield 0.3;
    // the longest run of ones in a block
    if (n < 128) skip('longest', 'needs 128 bits or more');
    else {
      const [m, lo, probs] = n < 6272 ? [8, 1, [0.2148, 0.3672, 0.2305, 0.1875]]
        : n < 750000 ? [128, 4, [0.1174, 0.2430, 0.2493, 0.1752, 0.1027, 0.1124]]
          : [10000, 10, [0.0882, 0.2092, 0.2483, 0.1933, 0.1208, 0.0675, 0.0727]];
      const K = probs.length - 1;
      const nb = Math.floor(n / m);
      const v = new Array(K + 1).fill(0);
      for (let k = 0; k < nb; k++) {
        let run = 0;
        let best = 0;
        for (let i = k * m; i < (k + 1) * m; i++) {
          if (bit(i)) { run++; if (run > best) best = run; } else run = 0;
        }
        v[Math.max(0, Math.min(K, best - lo))]++;
      }
      let x = 0;
      for (let i = 0; i <= K; i++) x += (v[i] - nb * probs[i]) ** 2 / (nb * probs[i]);
      res.longest = { p: igamc(K / 2, x / 2), note: `${nb} blocks of ${m} bits` };
    }
    yield 0.45;
    // cumulative sums, forward
    let s = 0;
    let z = 0;
    for (let i = 0; i < n; i++) { s += bit(i) ? 1 : -1; if (Math.abs(s) > z) z = Math.abs(s); }
    {
      const sq = Math.sqrt(n);
      let sum1 = 0;
      for (let k = Math.trunc((-n / z + 1) / 4); k <= Math.trunc((n / z - 1) / 4); k++) sum1 += Phi(((4 * k + 1) * z) / sq) - Phi(((4 * k - 1) * z) / sq);
      let sum2 = 0;
      for (let k = Math.trunc((-n / z - 3) / 4); k <= Math.trunc((n / z - 1) / 4); k++) sum2 += Phi(((4 * k + 3) * z) / sq) - Phi(((4 * k + 1) * z) / sq);
      res.cusum = { p: Math.max(0, Math.min(1, 1 - sum1 + sum2)), note: `the sum strays up to ${z}` };
    }
    yield 0.6;
    // approximate entropy
    const m = Math.max(2, Math.min(10, Math.floor(Math.log2(n)) - 6));
    const phi = (mm) => {
      const counts = new Uint32Array(1 << mm);
      let w = 0;
      for (let i = 0; i < mm - 1; i++) w = (w << 1) | bit(i);
      const mask = (1 << mm) - 1;
      for (let i = 0; i < n; i++) {
        w = ((w << 1) | bit((i + mm - 1) % n)) & mask;
        counts[w]++;
      }
      let sum = 0;
      for (const c of counts) if (c) sum += (c / n) * Math.log(c / n);
      return sum;
    };
    const apen = phi(m) - phi(m + 1);
    res.apen = { p: igamc(2 ** (m - 1), n * (Math.LN2 - apen)), note: `m = ${m}, ApEn ${apen.toFixed(6)}` };
    yield 0.8;
    // spectral: the largest power of two of the bits, at most 2^20
    let L = 1;
    while (L * 2 <= Math.min(n, 1 << 20)) L *= 2;
    if (L < 1000) skip('dft', 'needs 1000 bits or more');
    else {
      const re = new Float64Array(L);
      const im = new Float64Array(L);
      for (let i = 0; i < L; i++) re[i] = bit(i) ? 1 : -1;
      fft(re, im);
      const T = Math.sqrt(Math.log(1 / 0.05) * L);
      let N1 = 0;
      for (let k = 0; k < L / 2; k++) if (Math.hypot(re[k], im[k]) < T) N1++;
      const N0 = (0.95 * L) / 2;
      const d = (N1 - N0) / Math.sqrt((L * 0.95 * 0.05) / 4);
      res.dft = { p: erfc(Math.abs(d) / Math.SQRT2), note: `${L} bits; ${N1} of ${L / 2} peaks below the 95 % bound` };
    }
    return pack(n, res);
  });
}

function pack(n, res) {
  return { bits: n, results: NIST_TESTS.map(([id, name, what]) => ({ id, name, what, p: res[id]?.p ?? null, note: res[id]?.note ?? '' })) };
}
