// Statistics of a byte range (D188), for the Stats page: what kind of data it is when nothing else says so.
//  - summary: entropy, χ² against uniform bytes (and its p-value), mean / spread, serial correlation, Monte
//    Carlo π, index of coincidence, entropy of the deltas, entropy of a byte given the one before (a Markov
//    chain of order 1), the share of 1 bits per bit position, DFA (the Hurst exponent: 0.5 for random bytes,
//    more for natural data), and what random bytes of the same count give for the numbers that depend on it;
//  - along the data: entropy, delta entropy and mean in a sliding window;
//  - scales: the entropy of blocks of 32 B … 1 MB along the data, against random data of the same block size;
//  - periodicity: bytes equal (or the bit distance) at a lag of 1 … K bytes, its peaks, and the XOR key that a
//    period gives if the data is XORed with a repeating key;
//  - byte pairs: the 256 × 256 counts of (byte, the byte `lag` further on);
//  - compressed size: deflate of the browser (CompressionStream; the data stays in it).
// Every part is a job run in slices: step(ms) does work for at most about `ms`, then progress / done / result.

const LN2 = Math.LN2;

// ---- jobs ----

/**
 * A job from a generator that yields its progress (0..1) now and then and returns its result.
 * @returns {{ done: boolean, progress: number, result: any, step(ms?: number): void, finish(): any }}
 */
export function job(gen) {
  const it = gen();
  const j = {
    done: false,
    progress: 0,
    result: null,
    step(ms = 12) {
      if (j.done) return;
      const t0 = performance.now();
      do {
        const r = it.next();
        if (r.done) { j.done = true; j.progress = 1; j.result = r.value; return; }
        if (typeof r.value === 'number') j.progress = r.value;
      } while (performance.now() - t0 < ms);
    },
    finish() {
      while (!j.done) j.step(1e9);
      return j.result;
    },
  };
  return j;
}

const CHUNK = 1 << 16; // bytes between yields

// ---- helpers ----

/** c · log2(c) for c = 0 … n (grown on demand): entropy of counts as log2(w) - Σ clog[c] / w. */
let clog = new Float64Array(0);
function clogTo(n) {
  if (clog.length > n) return clog;
  const t = new Float64Array(Math.max(n + 1, clog.length * 2, 4096));
  for (let c = 1; c < t.length; c++) t[c] = c * Math.log2(c);
  clog = t;
  return t;
}

/** Entropy in bits of a histogram with `total` counts. */
export function entropyOf(counts, total) {
  if (total <= 0) return 0;
  let s = 0;
  for (let i = 0; i < counts.length; i++) {
    const c = counts[i];
    if (c) s += c * Math.log2(c);
  }
  return Math.max(0, Math.log2(total) - s / total);
}

/** Popcount of a byte. */
export const POP = Uint8Array.from({ length: 256 }, (_, v) => { let c = 0; for (let x = v; x; x >>= 1) c += x & 1; return c; });

/** A small deterministic PRNG (xorshift32): the same random bytes on every run. */
export function randomBytes(n, seed = 0x9e3779b9) {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** Upper tail of the standard normal, P(Z ≥ z). */
function normalTail(z) {
  if (z < 0) return 1 - normalTail(-z);
  if (z > 38) return 0;
  // Abramowitz & Stegun 26.2.17 (7.5e-8 absolute); in the far tail, where that is all error, Laplace's continued fraction
  if (z > 6) {
    let f = 0;
    for (let k = 40; k >= 1; k--) f = k / (z + f);
    return Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) / (z + f);
  }
  const t = 1 / (1 + 0.2316419 * z);
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * poly;
}

/**
 * P(χ² ≥ x) with `df` degrees of freedom (Wilson–Hilferty: the cube root of χ² / df is nearly normal; good to
 * a few % of the p-value for df = 255).
 */
export function chiSquareP(x, df) {
  if (x <= 0) return 1;
  const v = 2 / (9 * df);
  const z = (Math.cbrt(x / df) - (1 - v)) / Math.sqrt(v);
  return normalTail(z);
}

// ---- what random bytes give ----

const randCache = new Map();
/**
 * Mean entropy (bits / byte) of `w` random bytes: short samples never show all 256 values, so a block of 256
 * random bytes has only about 7.2 bits. Measured on random data up to 4 KB, the Miller–Madow bias above.
 */
export function randomEntropy(w) {
  w = Math.max(1, Math.floor(w));
  if (w > 4096) return 8 - 255 / (2 * w * LN2);
  let h = randCache.get(w);
  if (h !== undefined) return h;
  const reps = Math.max(8, Math.ceil(65536 / w));
  const r = randomBytes(w * reps, 0x2545f491 + w);
  const counts = new Uint32Array(256);
  let sum = 0;
  for (let k = 0; k < reps; k++) {
    counts.fill(0);
    for (let i = k * w; i < (k + 1) * w; i++) counts[r[i]]++;
    sum += entropyOf(counts, w);
  }
  h = sum / reps;
  randCache.set(w, h);
  return h;
}

/** Entropy of a byte given the one before (bits) from the pair counts: H(pair) - H(first). */
function condEntropy(pairs, total) {
  if (total <= 0) return 0;
  const first = new Float64Array(256);
  let s = 0;
  for (let a = 0; a < 256; a++) {
    let row = 0;
    for (let b = 0; b < 256; b++) {
      const c = pairs[a * 256 + b];
      if (c) { s += c * Math.log2(c); row += c; }
    }
    first[a] = row;
  }
  const hPair = Math.log2(total) - s / total;
  return hPair - entropyOf(first, total);
}

const condCache = new Map();
/** What random bytes give for the conditional entropy with `n` pairs (65536 cells: strongly biased below 1 MB). */
export function randomCondEntropy(n) {
  const m = Math.min(Math.max(2, n), 1 << 22);
  const key = Math.round(Math.log2(m) * 8);
  let h = condCache.get(key);
  if (h !== undefined) return h;
  const r = randomBytes(m + 1, 0x51ed270b);
  const pairs = new Uint32Array(65536);
  for (let i = 0; i < m; i++) pairs[(r[i] << 8) | r[i + 1]]++;
  h = condEntropy(pairs, m);
  if (n > m) h = Math.min(8, h + 65535 / (2 * m * LN2) - 65535 / (2 * n * LN2)); // the rest of the bias, Miller–Madow
  condCache.set(key, h);
  return h;
}

// ---- fill ----

export const FILL_RUN = 64; // a run of one byte value this long is fill (erased flash, padding), not data

/**
 * The runs of one byte value of at least `minRun` bytes in [a, b): fill. 0xFF inside code or a table is data,
 * so it is the runs that are left out, not a value.
 * @returns {{ mask: Uint8Array | null (1 = fill, index i - a), kept: Uint8Array | null (the other bytes, in
 *   order), runs, bytes, top: [value, bytes] (the commonest fill value) }}
 */
export function fillRuns(data, a, b, minRun = FILL_RUN) {
  const n = Math.max(0, b - a);
  const mask = new Uint8Array(n);
  const byValue = new Float64Array(256);
  let runs = 0;
  let bytes = 0;
  for (let i = a; i < b;) {
    const v = data[i];
    let j = i + 1;
    while (j < b && data[j] === v) j++;
    if (j - i >= minRun) {
      mask.fill(1, i - a, j - a);
      runs++;
      bytes += j - i;
      byValue[v] += j - i;
    }
    i = j;
  }
  if (!bytes) return { mask: null, kept: null, runs: 0, bytes: 0, top: null };
  const kept = new Uint8Array(n - bytes);
  for (let x = 0, k = 0; x < n; x++) if (!mask[x]) kept[k++] = data[a + x];
  let top = 0;
  for (let v = 1; v < 256; v++) if (byValue[v] > byValue[top]) top = v;
  return { mask, kept, runs, bytes, top: [top, byValue[top]] };
}

// ---- summary ----

/**
 * The numbers of the bytes [a, b) of `data`.
 * @returns job whose result is {
 *   n, hist: Uint32Array(256), unique, min, max, mean, sd, top: [byte, share], zero, ff, printable,
 *   entropy, chi2, chiP, serial, pi, piError, ioc, deltaEntropy, condEntropy, bits: number[8] (share of 1s, bit 0 first),
 *   dfa: { alpha, scales: number[], fluct: number[] } | null,
 *   random: { entropy, condEntropy, sd, chi2: 255 }
 * }
 */
export function summaryJob(data, a = 0, b = data.length) {
  return job(function* summary() {
    const n = Math.max(0, b - a);
    const hist = new Uint32Array(256);
    const dhist = new Uint32Array(256);
    const pairs = new Uint32Array(65536);
    const bitsOn = new Float64Array(8);
    let sum = 0;
    let sum2 = 0;
    let t1 = 0; // Σ x[i] x[i+1], circular (ent's serial correlation)
    // Monte Carlo π: 6 bytes are a point (two 24-bit coordinates) in a square; the share inside the quarter circle
    const R = 256 ** 3 - 1;
    let mIn = 0;
    let mAll = 0;
    let prev = n ? data[a] : 0;
    for (let s = a; s < b; s += CHUNK) {
      const e = Math.min(b, s + CHUNK);
      for (let i = s; i < e; i++) {
        const x = data[i];
        hist[x]++;
        sum += x;
        sum2 += x * x;
        if (i > a) {
          dhist[(x - prev) & 255]++;
          pairs[(prev << 8) | x]++;
          t1 += prev * x;
        }
        prev = x;
      }
      yield ((e - a) / Math.max(1, n)) * 0.5;
    }
    for (let i = a; i + 6 <= b; i += 6) {
      const x = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      const y = (data[i + 3] << 16) | (data[i + 4] << 8) | data[i + 5];
      mAll++;
      if (x * x + y * y <= R * R) mIn++;
    }
    if (n > 1) t1 += data[b - 1] * data[a];
    for (let v = 0; v < 256; v++) {
      if (!hist[v]) continue;
      for (let k = 0; k < 8; k++) if (v & (1 << k)) bitsOn[k] += hist[v];
    }
    let unique = 0;
    let min = -1;
    let max = -1;
    let top = 0;
    let printable = 0;
    let ioc = 0;
    let chi2 = 0;
    const exp = n / 256;
    for (let v = 0; v < 256; v++) {
      const c = hist[v];
      chi2 += exp ? ((c - exp) ** 2) / exp : 0;
      if (!c) continue;
      unique++;
      if (min < 0) min = v;
      max = v;
      if (c > hist[top]) top = v;
      if ((v >= 0x20 && v < 0x7f) || v === 9 || v === 10 || v === 13) printable += c;
      ioc += c * (c - 1);
    }
    const mean = n ? sum / n : 0;
    const sd = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0;
    const serialDen = n * sum2 - sum * sum;
    const pi = mAll ? (4 * mIn) / mAll : 0;
    const out = {
      n, hist, unique, min, max, mean, sd,
      top: [top, n ? hist[top] / n : 0], zero: n ? hist[0] / n : 0, ff: n ? hist[255] / n : 0, printable: n ? printable / n : 0,
      entropy: entropyOf(hist, n),
      chi2, chiP: n ? chiSquareP(chi2, 255) : 1,
      serial: n > 1 && serialDen > 0 ? (n * t1 - sum * sum) / serialDen : 0,
      pi, piError: mAll ? Math.abs(pi - Math.PI) / Math.PI : 0,
      ioc: n > 1 ? ioc / (n * (n - 1)) : 0,
      deltaEntropy: entropyOf(dhist, Math.max(0, n - 1)),
      condEntropy: n > 1 ? condEntropy(pairs, n - 1) : 0,
      bits: Array.from(bitsOn, (c) => (n ? c / n : 0)),
      dfa: null,
      random: { entropy: randomEntropy(n), condEntropy: randomCondEntropy(n - 1), sd: Math.sqrt((256 * 256 - 1) / 12), chi2: 255 },
    };
    const d = yield* dfaGen(data, a, b, mean, (p) => 0.5 + p * 0.5);
    out.dfa = d;
    return out;
  });
}

// ---- DFA (the Hurst exponent) ----

export const DFA_MIN = 16;
export const DFA_MAX = 1 << 16;

/**
 * Detrended fluctuation analysis of the bytes as a series: the profile (running sum of x - mean) cut into
 * segments of s bytes, a line fitted to each, F(s) the RMS of what is left; α is the slope of log F against
 * log s. 0.5: no memory (random, encrypted, packed); above: correlated over long distances (natural data:
 * sound, pictures, tables); 1: 1/f noise; 1.5: a random walk. Null for fewer than 4 · DFA_MIN bytes.
 */
function* dfaGen(data, a, b, mean, prog) {
  const n = b - a;
  const scales = [];
  for (let s = DFA_MIN; s <= Math.min(DFA_MAX, Math.floor(n / 4)); s *= 2) scales.push(s);
  if (scales.length < 2) return null;
  const fluct = [];
  let done = 0;
  const work = scales.length * n;
  for (const s of scales) {
    const m = Math.floor(n / s);
    // Σt and Σt² for t = 0 … s-1
    const st = (s * (s - 1)) / 2;
    const stt = ((s - 1) * s * (2 * s - 1)) / 6;
    const den = stt - (st * st) / s;
    let total = 0;
    let since = 0;
    for (let g = 0; g < m; g++) {
      // the profile from the start of the segment: a line fit does not see the offset, and the sums stay small
      let y = 0;
      let sy = 0;
      let syy = 0;
      let sty = 0;
      const base = a + g * s;
      for (let t = 0; t < s; t++) {
        y += data[base + t] - mean;
        sy += y;
        syy += y * y;
        sty += t * y;
      }
      const cov = sty - (st * sy) / s;
      const res = syy - (sy * sy) / s - (cov * cov) / den;
      total += Math.max(0, res) / s;
      done += s;
      since += s;
      if (since > CHUNK * 4) { since = 0; yield prog(done / work); }
    }
    fluct.push(Math.sqrt(total / m));
    done += n - m * s;
    yield prog(done / work);
  }
  const xs = scales.map((s) => Math.log(s));
  const ys = fluct.map((f) => Math.log(Math.max(f, 1e-12)));
  const k = xs.length;
  const mx = xs.reduce((p, v) => p + v, 0) / k;
  const my = ys.reduce((p, v) => p + v, 0) / k;
  let num = 0;
  let dd = 0;
  for (let i = 0; i < k; i++) { num += (xs[i] - mx) * (ys[i] - my); dd += (xs[i] - mx) ** 2; }
  return { alpha: dd ? num / dd : 0.5, scales, fluct };
}

// ---- verdict ----

/**
 * A guess at the kind of data from the summary (and the compressed size, a share of n, if known): { kind,
 * text, why }. kind: tiny | fill | random | packed | text | smooth | structured.
 */
export function verdict(s, ratio = null) {
  const f = (v, d = 2) => v.toFixed(d);
  if (s.n < 64) return { kind: 'tiny', text: 'Too few bytes to tell', why: `${s.n} bytes` };
  if (s.unique <= 2 || s.top[1] > 0.9) {
    return { kind: 'fill', text: 'Fill, nearly constant', why: `0x${s.top[0].toString(16).toUpperCase().padStart(2, '0')} is ${f(s.top[1] * 100, 1)} % of the bytes` };
  }
  // what random bytes of this count give, less a margin that grows as short samples spread more
  const nearRandom = s.entropy >= s.random.entropy - Math.max(0.01, (8 - s.random.entropy) * 0.5);
  const packedLike = s.entropy >= Math.min(7.5, s.random.entropy - 0.3);
  const noGain = ratio === null || ratio >= 0.97;
  if (nearRandom && s.chiP > 0.001 && s.chiP < 0.999 && noGain && Math.abs(s.serial) < 0.05 && (!s.dfa || s.dfa.alpha < 0.65)) {
    return { kind: 'random', text: 'Random-like: encrypted, random, or packed very well',
      why: `entropy ${f(s.entropy, 3)} (random: ${f(s.random.entropy, 3)}), χ² ${f(s.chi2, 0)} (p ${f(s.chiP, 3)}), serial ${f(s.serial, 4)}${ratio !== null ? `, deflate ${f(ratio * 100, 1)} %` : ''}: no structure found` };
  }
  if (packedLike && noGain) {
    return { kind: 'packed', text: 'Packed (compressed): nearly random, but not quite',
      why: `entropy ${f(s.entropy, 3)}${ratio !== null ? `, deflate ${f(ratio * 100, 1)} %` : ''}, but χ² ${f(s.chi2, 0)} (p ${s.chiP < 1e-4 ? '< 0.0001' : f(s.chiP, 4)}): the bytes are not evenly spread` };
  }
  if (s.printable > 0.85) return { kind: 'text', text: 'Text', why: `${f(s.printable * 100, 1)} % printable ASCII, IoC ${f(s.ioc * 256, 1)} × random` };
  if (s.deltaEntropy < s.entropy - 0.75) {
    return { kind: 'smooth', text: 'Smooth data: samples, tables, gradients, heights',
      why: `the deltas (${f(s.deltaEntropy)} bits) are much more predictable than the bytes (${f(s.entropy)} bits): neighbors are close${s.dfa ? `; DFA α ${f(s.dfa.alpha)}` : ''}` };
  }
  return { kind: 'structured', text: 'Structured data or code',
    why: `entropy ${f(s.entropy)} bits, a byte after a byte ${f(s.condEntropy)} bits${ratio !== null ? `, deflate ${f(ratio * 100, 1)} %` : ''}` };
}

// ---- along the data ----

/** A window of about n / 256 bytes (a power of two, 256 B … 64 KB, at most n). */
export function autoWindow(n) {
  let w = 256;
  while (w < 65536 && w * 256 < n) w *= 2;
  return Math.max(1, Math.min(w, n));
}

/**
 * Entropy, delta entropy and mean of the windows [p, p + win) for p = a, a + step, … (the last ending at most
 * at b; one window of the whole range when win > b - a). Overlapping windows slide (add the new bytes,
 * remove the old ones), so the cost does not grow with the window.
 * @returns job → { win, step, pos: Float64Array, ent: Float32Array, dent: Float32Array, mean: Float32Array, random }
 */
export function seriesJob(data, a, b, win, step) {
  return job(function* series() {
    const n = b - a;
    win = Math.max(2, Math.min(win, n));
    step = Math.max(1, step);
    const count = n >= win ? Math.floor((n - win) / step) + 1 : 0;
    const pos = new Float64Array(count);
    const ent = new Float32Array(count);
    const dent = new Float32Array(count);
    const mean = new Float32Array(count);
    const cl = clogTo(win);
    const h = new Uint32Array(256);
    const dh = new Uint32Array(256);
    let S = 0; // Σ clog[h[v]]
    let D = 0;
    let sum = 0;
    const add = (v) => { S += cl[h[v] + 1] - cl[h[v]]; h[v]++; };
    const del = (v) => { S += cl[h[v] - 1] - cl[h[v]]; h[v]--; };
    const dAdd = (v) => { D += cl[dh[v] + 1] - cl[dh[v]]; dh[v]++; };
    const dDel = (v) => { D += cl[dh[v] - 1] - cl[dh[v]]; dh[v]--; };
    const fill = (p) => { // a window from nothing
      h.fill(0); dh.fill(0); S = 0; D = 0; sum = 0;
      for (let i = p; i < p + win; i++) {
        add(data[i]);
        sum += data[i];
        if (i > p) dAdd((data[i] - data[i - 1]) & 255);
      }
    };
    let work = 0;
    for (let k = 0; k < count; k++) {
      const p = a + k * step;
      if (k === 0 || step >= win) { fill(p); work += win; } else {
        const q = p - step; // the window before
        for (let i = q; i < p; i++) {
          del(data[i]);
          sum -= data[i];
          dDel((data[i + 1] - data[i]) & 255);
        }
        for (let i = q + win; i < p + win; i++) {
          add(data[i]);
          sum += data[i];
          dAdd((data[i] - data[i - 1]) & 255);
        }
        work += 2 * step;
      }
      pos[k] = p;
      ent[k] = Math.log2(win) - S / win;
      dent[k] = Math.log2(win - 1) - D / (win - 1);
      mean[k] = sum / win;
      if (work > CHUNK) { work = 0; yield k / count; }
    }
    return { win, step, pos, ent, dent, mean, random: randomEntropy(win) };
  });
}

// ---- words and columns (D189) ----

/**
 * The entropy of each column of the data cut in rows of `w` bytes (offset mod w, from offset 0 of the data),
 * for each width: columns that change less than the others are the high bytes of words, the opcodes of
 * fixed-length instructions, the fields of records. Fill (a mask from fillRuns) is left out.
 * @returns job → { widths: [{ w, ent: number[], n: number[] }], guess: wordGuess(…) }
 */
export function columnsJob(data, a, b, widths, mask = null) {
  return job(function* columns() {
    const out = [];
    const total = widths.length * Math.max(1, b - a);
    let done = 0;
    for (const w of widths) {
      const counts = new Uint32Array(w * 256);
      const tot = new Float64Array(w);
      for (let s = a; s < b; s += CHUNK) {
        const e = Math.min(b, s + CHUNK);
        let c = s % w;
        for (let i = s; i < e; i++) {
          if (!mask || !mask[i - a]) { counts[c * 256 + data[i]]++; tot[c]++; }
          if (++c === w) c = 0;
        }
        done += e - s;
        yield done / total;
      }
      out.push({ w, ent: Array.from({ length: w }, (_, c) => entropyOf(counts.subarray(c * 256, c * 256 + 256), tot[c])), n: Array.from(tot) });
    }
    return { widths: out, guess: wordGuess(out) };
  });
}

/**
 * Word size and byte order from the column entropies: 16-bit when the even and odd bytes differ, 32-bit when
 * the 4 columns are not the 2 repeated, 64-bit likewise; then the column that changes least is the most
 * significant byte: the last one for little-endian, the first for big-endian (else a field of a record).
 * @returns {{ w: 0|2|4|8, order: ''|'le'|'be'|'field', lo: number, gap: number, text: string }}
 */
export function wordGuess(cols) {
  const get = (w) => cols.find((c) => c.w === w)?.ent;
  const spread = (e) => Math.max(...e) - Math.min(...e);
  const unlikeHalves = (e) => { const h = e.length / 2; let d = 0; for (let c = 0; c < h; c++) d = Math.max(d, Math.abs(e[c] - e[c + h])); return d; };
  let w = 0;
  const e2 = get(2);
  const e4 = get(4);
  const e8 = get(8);
  if (e2 && spread(e2) >= 0.15) w = 2;
  if (e4 && spread(e4) >= 0.15 && unlikeHalves(e4) >= 0.15) w = 4;
  if (w === 4 && e8 && unlikeHalves(e8) >= 0.3) w = 8;
  if (!w) return { w: 0, order: '', lo: -1, gap: 0, text: 'No word structure: the bytes at even and odd offsets, and in each of 4 and 8, look alike (byte data, text, packed, or not aligned).' };
  const e = get(w);
  let lo = 0;
  for (let c = 1; c < w; c++) if (e[c] < e[lo]) lo = c;
  const others = e.filter((_, c) => c !== lo);
  const gap = Math.min(...others) - e[lo];
  const order = lo === w - 1 ? 'le' : lo === 0 ? 'be' : 'field';
  // a column a little below the others is noise (a few KB of data, mixed content), a field of a record needs more
  if (gap < 0.15 || (order === 'field' && gap < 0.4)) {
    return { w: 0, order: '', lo: -1, gap, text: `No clear word structure: offset ${lo} of every ${w} changes a little less than the others (${e[lo].toFixed(2)} bits against ${Math.min(...others).toFixed(2)}–${Math.max(...others).toFixed(2)}), too little to tell.` };
  }
  const range = `${Math.min(...others).toFixed(1)}–${Math.max(...others).toFixed(1)}`;
  const what = order === 'le' ? `${w * 8}-bit little-endian words (or other groups of ${w} bytes)` : order === 'be' ? `${w * 8}-bit big-endian words (or other groups of ${w} bytes)` : `rows of ${w} bytes with a field at offset ${lo}`;
  return { w, order, lo, gap, text: `Offset ${lo} of every ${w} changes least (${e[lo].toFixed(2)} bits; the others ${range}): ${what}${gap < 0.3 ? ' — a weak difference' : ''}.` };
}

// ---- regions (D189) ----

export const REGION_KINDS = Object.freeze(['fill', 'text', 'smooth', 'packed', 'structured']);
export const REGION_LABELS = Object.freeze({ fill: 'fill', text: 'text', smooth: 'smooth data', packed: 'packed / random', structured: 'structured (code, tables, graphics…)' });
const MAX_REGIONS = 300;

/** Blocks of about n / 1024 bytes (a power of two, 256 B … 64 KB). */
export function autoBlock(n) {
  let s = 256;
  while (s < 65536 && s * 1024 < n) s *= 2;
  return Math.max(16, Math.min(s, n));
}

/**
 * The data cut into regions of one kind: blocks of `blk` bytes classed by their entropy, delta entropy,
 * printable share and commonest byte (fill, text, smooth data, packed / random, structured), runs of a class
 * merged, short runs taken into their neighbors (longer runs when there would be more than MAX_REGIONS).
 * @returns job → { blk, regions: [{ start, end, kind, entropy }] }
 */
export function regionsJob(data, a, b, blk) {
  return job(function* regions() {
    const n = b - a;
    blk = Math.max(16, Math.min(blk, n));
    const count = Math.ceil(n / blk);
    const kinds = new Uint8Array(count);
    const cl = clogTo(blk);
    const h = new Uint32Array(256);
    const dh = new Uint32Array(256);
    let work = 0;
    for (let k = 0; k < count; k++) {
      const p = a + k * blk;
      const e = Math.min(b, p + blk);
      const len = e - p;
      let S = 0;
      let D = 0;
      let pr = 0;
      let top = 0;
      for (let i = p; i < e; i++) {
        const x = data[i];
        S += cl[h[x] + 1] - cl[h[x]];
        if (++h[x] > top) top = h[x];
        if ((x >= 0x20 && x < 0x7f) || x === 9 || x === 10 || x === 13) pr++;
        if (i > p) { const d = (x - data[i - 1]) & 255; D += cl[dh[d] + 1] - cl[dh[d]]; dh[d]++; }
      }
      for (let i = p; i < e; i++) { h[data[i]] = 0; if (i > p) dh[(data[i] - data[i - 1]) & 255] = 0; }
      const ent = Math.log2(len) - S / len;
      const dent = len > 1 ? Math.log2(len - 1) - D / (len - 1) : 0;
      let kind;
      if (top / len >= 0.9) kind = 0;
      else if (len >= 64 && ent >= randomEntropy(len) - 0.2) kind = 3;
      else if (pr / len >= 0.85 && ent < 6.5) kind = 1;
      else if (dent < ent - 1) kind = 2;
      else kind = 4;
      kinds[k] = kind;
      work += len;
      if (work > CHUNK * 4) { work = 0; yield (k / count) * 0.8; }
    }
    // runs, then short runs into their neighbors
    let runs = [];
    for (let k = 0; k < count; k++) {
      const last = runs[runs.length - 1];
      if (last && last.kind === kinds[k]) last.to = k + 1; else runs.push({ kind: kinds[k], from: k, to: k + 1 });
    }
    const merge = () => {
      const out = [];
      for (const r of runs) {
        const last = out[out.length - 1];
        if (last && last.kind === r.kind) last.to = r.to; else out.push({ ...r });
      }
      runs = out;
    };
    for (let minLen = 2; minLen <= count; minLen *= 2) {
      for (let changed = true; changed;) {
        changed = false;
        for (let i = 0; i < runs.length; i++) {
          const r = runs[i];
          if (r.to - r.from >= minLen || runs.length < 2) continue;
          const L = runs[i - 1];
          const R = runs[i + 1];
          const into = L && R && L.kind === R.kind ? L : !R || (L && L.to - L.from >= R.to - R.from) ? L : R;
          if (into && into.kind !== r.kind) { r.kind = into.kind; changed = true; }
        }
        merge();
      }
      if (runs.length <= MAX_REGIONS) break;
    }
    // the entropy of each region over its bytes
    const out = [];
    const hist = new Uint32Array(256);
    for (const r of runs) {
      const start = a + r.from * blk;
      const end = Math.min(b, a + r.to * blk);
      hist.fill(0);
      for (let i = start; i < end; i++) hist[data[i]]++;
      out.push({ start, end, kind: REGION_KINDS[r.kind], entropy: Math.max(0, entropyOf(hist, end - start)) });
      work += end - start;
      if (work > CHUNK * 8) { work = 0; yield 0.8 + (0.2 * (end - a)) / n; }
    }
    return { blk, regions: out };
  });
}

// ---- scales ----

export const SCALE_MIN = 32;
export const SCALE_MAX = 1 << 20;

/**
 * Entropy at many scales: for block sizes s = 32 B … 1 MB (powers of two, at most b - a), the entropy of each
 * block of s bytes along [a, b), shown in `cols` columns (a column is the mean of the blocks that start in
 * it, or the block under it), divided by what random blocks of s bytes give (1: as random as random data).
 * @returns job → { scales: number[], cols, v: Float32Array (scales × cols, row 0 = the smallest scale) }
 */
export function scalesJob(data, a, b, cols = 512) {
  return job(function* scalesGen() {
    const n = b - a;
    const scales = [];
    for (let s = SCALE_MIN; s <= Math.min(SCALE_MAX, n); s *= 2) scales.push(s);
    cols = Math.max(1, Math.min(cols, n));
    const v = new Float32Array(scales.length * cols);
    const h = new Uint32Array(256);
    let work = 0;
    let done = 0;
    const total = scales.length * n;
    for (let r = 0; r < scales.length; r++) {
      const s = scales[r];
      const cl = clogTo(s);
      const rnd = randomEntropy(s);
      const blocks = Math.floor(n / s);
      const sums = new Float64Array(cols);
      const cnt = new Uint32Array(cols);
      const ents = new Float32Array(blocks);
      for (let k = 0; k < blocks; k++) {
        const p = a + k * s;
        let S = 0;
        for (let i = p; i < p + s; i++) { const x = data[i]; S += cl[h[x] + 1] - cl[h[x]]; h[x]++; }
        for (let i = p; i < p + s; i++) h[data[i]] = 0;
        const e = (Math.log2(s) - S / s) / rnd;
        ents[k] = e;
        const c = Math.floor(((k * s) / n) * cols);
        sums[c] += e;
        cnt[c]++;
        work += s;
        if (work > CHUNK * 4) { done += work; work = 0; yield done / total; }
      }
      for (let c = 0; c < cols; c++) {
        let val;
        if (cnt[c]) val = sums[c] / cnt[c];
        else {
          const k = Math.floor((((c + 0.5) / cols) * n) / s);
          val = k < blocks ? ents[k] : NaN; // the tail shorter than a block: none
        }
        v[r * cols + c] = val;
      }
      done += work + (n - blocks * s);
      work = 0;
      yield done / total;
    }
    return { scales, cols, v, n };
  });
}

// ---- periodicity ----

export const LAG_BUDGET = 3e8; // byte comparisons at most: above, the positions compared are a sample

/**
 * For each lag k = 1 … maxLag, over positions i in [a, b - maxLag): measure 'eq' = the share of bytes equal to
 * the byte k further on, or 'bits' = the mean share of bits that differ. A period (record width, tile size,
 * the length of a repeating XOR key) shows as a peak of 'eq' / a dip of 'bits' at it and its multiples.
 * Positions are all, or a fixed random sample of them when there would be more than LAG_BUDGET comparisons.
 * With a fill mask (fillRuns; index i - a), a comparison with a fill byte on either side is left out.
 * @returns job → { measure, maxLag, v: Float64Array (index = lag; 0 unused), base (what independent bytes of
 *   these counts give), sampled, peaks: [{ lag, score }] }
 */
export function lagJob(data, a, b, maxLag, measure = 'eq', mask = null) {
  return job(function* lags() {
    const n = b - a;
    maxLag = Math.max(1, Math.min(maxLag, n - 1));
    const span = n - maxLag;
    const acc = new Float64Array(maxLag + 1);
    if (span <= 0) return { measure, maxLag, v: acc, base: 0, sampled: false, peaks: [] };
    const hist = new Float64Array(256);
    let m = 0;
    for (let i = a; i < b; i++) if (!mask || !mask[i - a]) { hist[data[i]]++; m++; }
    let base = 0;
    if (measure === 'eq') {
      for (let v = 0; v < 256; v++) base += (hist[v] / Math.max(1, m)) ** 2;
    } else {
      for (let k = 0; k < 8; k++) {
        let on = 0;
        for (let v = 0; v < 256; v++) if (v & (1 << k)) on += hist[v];
        const p = on / Math.max(1, m);
        base += (2 * p * (1 - p)) / 8;
      }
    }
    if (mask) return yield* maskedLags(data, a, span, maxLag, measure, mask, base);
    const samples = Math.min(span, Math.max(1024, Math.floor(LAG_BUDGET / maxLag)));
    const sampled = samples < span;
    const at = sampled ? sortedSample(span, samples) : null;
    let work = 0;
    for (let s = 0; s < samples; s++) {
      const i = a + (at ? at[s] : s);
      const x = data[i];
      if (measure === 'eq') {
        for (let k = 1; k <= maxLag; k++) if (data[i + k] === x) acc[k]++;
      } else {
        for (let k = 1; k <= maxLag; k++) acc[k] += POP[data[i + k] ^ x];
      }
      work += maxLag;
      if (work > CHUNK * 16) { work = 0; yield s / samples; }
    }
    const v = new Float64Array(maxLag + 1);
    for (let k = 1; k <= maxLag; k++) v[k] = measure === 'eq' ? acc[k] / samples : acc[k] / (8 * samples);
    return { measure, maxLag, v, base, sampled, samples, peaks: lagPeaks(v, base, measure) };
  });
}

/** lagJob with a fill mask: per lag, the comparisons whose both bytes are data. */
function* maskedLags(data, a, span, maxLag, measure, mask, base) {
  const acc = new Float64Array(maxLag + 1);
  const cnt = new Float64Array(maxLag + 1);
  const samples = Math.min(span, Math.max(1024, Math.floor(LAG_BUDGET / maxLag)));
  const sampled = samples < span;
  const at = sampled ? sortedSample(span, samples) : null;
  let used = 0;
  let work = 0;
  for (let s = 0; s < samples; s++) {
    const r = at ? at[s] : s;
    if (mask[r]) continue;
    used++;
    const i = a + r;
    const x = data[i];
    for (let k = 1; k <= maxLag; k++) {
      if (mask[r + k]) continue;
      cnt[k]++;
      if (measure === 'eq') { if (data[i + k] === x) acc[k]++; } else acc[k] += POP[data[i + k] ^ x];
    }
    work += maxLag;
    if (work > CHUNK * 16) { work = 0; yield s / samples; }
  }
  const v = new Float64Array(maxLag + 1);
  for (let k = 1; k <= maxLag; k++) v[k] = cnt[k] ? (measure === 'eq' ? acc[k] / cnt[k] : acc[k] / (8 * cnt[k])) : base;
  return { measure, maxLag, v, base, sampled, samples: used, peaks: lagPeaks(v, base, measure) };
}

/** `m` distinct positions in [0, span), sorted (a fixed PRNG: the same every run). */
function sortedSample(span, m) {
  const out = new Uint32Array(m);
  let x = 0x6d2b79f5;
  for (let i = 0; i < m; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    out[i] = Math.floor((x / 4294967296) * span);
  }
  return out.sort();
}

/**
 * The lags that stand out: local extremes (maxima of 'eq', minima of 'bits') above the noise (a robust
 * spread of the values around their median), strongest first; each with the lags it is a multiple of
 * dropped when the smaller one is nearly as strong (the period, not its multiples).
 */
export function lagPeaks(v, base, measure, max = 8) {
  const K = v.length - 1;
  if (K < 2) return [];
  const sign = measure === 'eq' ? 1 : -1;
  const vals = Array.from(v.subarray(1));
  const sorted = [...vals].sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length / 2)];
  const mad = [...vals.map((x) => Math.abs(x - med))].sort((x, y) => x - y)[Math.floor(vals.length / 2)] || 1e-9;
  const floor = Math.max(6 * 1.4826 * mad, Math.abs(base) * 0.05, 1e-6);
  const out = [];
  for (let k = 1; k <= K; k++) {
    const x = sign * (v[k] - med);
    if (x < floor) continue;
    if (k > 1 && sign * v[k - 1] > sign * v[k]) continue;
    if (k < K && sign * v[k + 1] > sign * v[k]) continue;
    out.push({ lag: k, score: x / (1.4826 * mad) });
  }
  out.sort((p, q) => q.score - p.score || p.lag - q.lag);
  // the period rather than its multiples: a lag whose divisor is in the list with at least half its score goes
  const kept = [];
  for (const p of out) {
    if (out.some((q) => q.lag < p.lag && p.lag % q.lag === 0 && q.score >= p.score * 0.5)) continue;
    kept.push(p);
    if (kept.length >= max) break;
  }
  return kept;
}

/**
 * The repeating XOR key of length `k` that turns the commonest byte of each column (offset mod k, from offset
 * 0 of the data, as the Pipeline's XOR step counts) into `plain`; `share`: how much of its column that byte
 * is (near 1: the guess is safe). With a fill mask (index i - a), fill bytes are not counted.
 */
export function xorKey(data, a, b, k, plain = 0, mask = null) {
  const counts = new Uint32Array(k * 256);
  for (let i = a; i < b; i++) if (!mask || !mask[i - a]) counts[(i % k) * 256 + data[i]]++;
  const key = new Array(k);
  let share = 0;
  for (let j = 0; j < k; j++) {
    let best = 0;
    let tot = 0;
    for (let v = 0; v < 256; v++) {
      const c = counts[j * 256 + v];
      tot += c;
      if (c > counts[j * 256 + best]) best = v;
    }
    key[j] = best ^ plain;
    share += tot ? counts[j * 256 + best] / tot : 0;
  }
  return { key, share: share / k };
}

// ---- byte pairs ----

/**
 * Counts of (data[i], data[i + lag]) for i in [a, b - lag): a Markov matrix of order 1 (lag 1) or the pairs a
 * record width apart. Text fills the ASCII square, code a few rows and columns, sound and tables the
 * diagonal, random data all of it evenly.
 * @returns job → { lag, total, counts: Uint32Array(65536) (index first * 256 + second), max, cond (bits of the
 *   second byte given the first), random (what random pairs of this count give) }
 */
export function pairsJob(data, a, b, lag = 1) {
  return job(function* pairs() {
    const counts = new Uint32Array(65536);
    const end = b - lag;
    for (let s = a; s < end; s += CHUNK) {
      const e = Math.min(end, s + CHUNK);
      for (let i = s; i < e; i++) counts[(data[i] << 8) | data[i + lag]]++;
      yield (e - a) / Math.max(1, end - a);
    }
    const total = Math.max(0, end - a);
    let max = 0;
    for (let i = 0; i < 65536; i++) if (counts[i] > max) max = counts[i];
    return { lag, total, counts, max, cond: condEntropy(counts, total), random: randomCondEntropy(total) };
  });
}

// ---- compressed size ----

/** Size of the bytes after deflate (raw, level of the browser), or null where there is no CompressionStream. */
export async function deflatedSize(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const reader = stream.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
  }
  return size;
}

/**
 * Normalized compression distance of two byte arrays (Cilibrasi & Vitányi): (C(xy) - min(C(x), C(y))) /
 * max(C(x), C(y)), deflate as C. About 0: one is the other (or holds it); about 1: nothing in common.
 * Deflate looks back 32 KB only, so for larger inputs it is measured on matching slices (see ncdSlices).
 */
export async function ncd(x, y) {
  const both = new Uint8Array(x.length + y.length);
  both.set(x, 0);
  both.set(y, x.length);
  const [cx, cy, cxy] = await Promise.all([deflatedSize(x), deflatedSize(y), deflatedSize(both)]);
  if (cx === null) return null;
  return (cxy - Math.min(cx, cy)) / Math.max(cx, cy, 1);
}

export const NCD_SLICE = 16384; // deflate's window is 32 KB: x and y side by side must fit in it

/**
 * NCD of two files measured on `count` slices at the same places (deflate cannot see further back than 32 KB,
 * so whole files of more than 16 KB would always look unrelated): the same offsets while both files reach
 * them (versions of one program), else the same relative places. The slices are summed, not averaged: a slice
 * of fill deflates to a few bytes, and its ratio would be all overhead.
 */
export async function ncdSlices(x, y, count = 16) {
  if (x.length <= NCD_SLICE && y.length <= NCD_SLICE) return ncd(x, y);
  const common = Math.min(x.length, y.length);
  let num = 0;
  let den = 0;
  for (let k = 0; k < count; k++) {
    const at = (len) => Math.floor(((len - Math.min(NCD_SLICE, len)) * k) / Math.max(1, count - 1));
    const [sx, sy] = common >= NCD_SLICE * 4 ? [at(common), at(common)] : [at(x.length), at(y.length)];
    const a = x.subarray(sx, sx + NCD_SLICE);
    const b = y.subarray(sy, sy + NCD_SLICE);
    const both = new Uint8Array(a.length + b.length);
    both.set(a, 0);
    both.set(b, a.length);
    const [ca, cb, cab] = await Promise.all([deflatedSize(a), deflatedSize(b), deflatedSize(both)]);
    if (ca === null) return null;
    num += cab - Math.min(ca, cb);
    den += Math.max(ca, cb, 1);
  }
  return num / den;
}
