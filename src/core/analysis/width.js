// Width hint (D60): rows of an image repeat with the row length, so the mean byte difference
// D(L) = mean |b[i] - b[i + L]| has local minima at L = bytes per row and its multiples. The profile is
// computed in a window from the current offset; candidates are prominent minima that are not multiples of
// a comparable shorter one, converted to pixels with the pixel format.

export const WIDTH_WINDOW = 16384; // bytes from the offset
export const MAX_LAG = 4096;       // bytes per row
const SAMPLES = 1024;              // positions sampled per lag (~15 ms for the whole profile)
const NEAR = 4;                    // neighbors on each side for the prominence
const MIN_PROMINENCE = 0.15;

/**
 * @returns {Float32Array} D[L] for L = 0..MAX_LAG (NaN where it cannot be computed)
 */
export function lagProfile(data, start, maxLag = MAX_LAG, window = WIDTH_WINDOW) {
  const prof = new Float32Array(maxLag + 1).fill(Number.NaN);
  const end = Math.min(data.length, start + window);
  const n = end - start;
  const maxL = Math.min(maxLag, n >> 1);
  for (let L = 1; L <= maxL; L++) {
    const span = n - L;
    const step = Math.max(1, Math.floor(span / SAMPLES));
    let sum = 0;
    let cnt = 0;
    for (let i = start, e = start + span; i < e; i += step) {
      const d = data[i] - data[i + L];
      sum += d < 0 ? -d : d;
      cnt++;
    }
    prof[L] = sum / cnt;
  }
  return prof;
}

/** Prominence of the minimum at L: how much lower D(L) is than its neighbors (0..1). */
export function prominence(prof, L) {
  let s = 0;
  let k = 0;
  for (let d = 1; d <= NEAR; d++) {
    for (const j of [L - d, L + d]) {
      if (j >= 1 && j < prof.length && Number.isFinite(prof[j])) {
        s += prof[j];
        k++;
      }
    }
  }
  if (!k) return 0;
  const avg = s / k;
  return avg > 0 ? Math.max(0, (avg - prof[L]) / avg) : 0;
}

/**
 * Row lengths in bytes that look like the image width: [{ lag, score }], best first.
 */
export function rowCandidates(prof, count = 5) {
  const minima = [];
  for (let L = 2; L < prof.length - 1; L++) {
    const d = prof[L];
    if (!Number.isFinite(d) || !Number.isFinite(prof[L + 1])) continue;
    if (d <= prof[L - 1] && d <= prof[L + 1]) {
      const score = prominence(prof, L);
      if (score >= MIN_PROMINENCE) minima.push({ lag: L, score });
    }
  }
  minima.sort((a, b) => b.score - a.score || a.lag - b.lag);
  // far weaker minima next to a clear one are noise
  const floor = minima.length ? 0.35 * minima[0].score : 0;
  while (minima.length && minima[minima.length - 1].score < floor) minima.pop();
  // a multiple of a shorter minimum that is nearly as strong is the same width (2 rows side by side)
  const out = [];
  for (const m of minima) {
    const base = minima.find((f) => f.lag < m.lag && m.lag % f.lag === 0 && f.score >= 0.7 * m.score);
    if (base) continue;
    out.push(m);
    if (out.length >= count) break;
  }
  return out;
}

/**
 * Width in pixels of a row of `lag` bytes, or 0 when it is not a whole number of pixels.
 * @param {number} bitsPerPixel packed bpp, planes for planar, color bits for direct
 */
export function lagToWidth(lag, bitsPerPixel) {
  const bits = lag * 8;
  return bits % bitsPerPixel === 0 ? bits / bitsPerPixel : 0;
}

/** Width candidates for a pixel format: [{ width, lag, score }]. */
export function widthCandidates(data, start, bitsPerPixel, maxWidth, count = 5) {
  const prof = lagProfile(data, start);
  const rows = rowCandidates(prof, count * 2);
  const out = [];
  for (const r of rows) {
    const width = lagToWidth(r.lag, bitsPerPixel);
    if (width > 0 && width <= maxWidth && !out.some((o) => o.width === width)) out.push({ width, ...r });
    if (out.length >= count) break;
  }
  return { prof, candidates: out };
}
