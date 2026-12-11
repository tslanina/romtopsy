// Find maps in data (D214): calibration curves and tables of engine controllers and the like, from the data alone.
// (The tables come from the code that points at them: maps-eec.js for Ford EEC. A search of the bytes alone for 2D
// tables — a split of each stretch into smooth tables and loose bytes — found about a third of A9L's exactly, and
// smooth neighbours ran together: not kept.)
//
// Curves of (x, y) pairs (Ford EEC "functions"): pairs of bytes or words, x falling from the largest value of its
// type (0xFF / 0xFFFF, or 0x7F / 0x7FFF signed) to the smallest (0 / 0x80 / 0x8000), repeated at the end; the y
// values beside them. The curve ends where x rises again (the next structure starts).
//
// The cost of a table: how smooth its values are — neighbours in a row and in a column close against the spread of
// the values (random bytes: about 1.3, A9L's tables 0.1-0.5), plus a penalty for a jump between two rows (two tables
// back to back).

// words first: a word curve starting FF FF also reads as a byte curve of the pair (FF, FF)
const TYPES = [
  { size: 2, signed: false, max: 0xffff, min: 0 },
  { size: 2, signed: true, max: 0x7fff, min: -0x8000 },
  { size: 1, signed: false, max: 0xff, min: 0 },
  { size: 1, signed: true, max: 0x7f, min: -0x80 },
];
const MIN_FALLS = 3; // x steps down at least this often
const MAX_POINTS = 32; // longer falling runs are tables, not functions (A9L's longest function has 18 points)

function reader(data, size, signed, be) {
  if (size === 1) return signed ? (o) => (data[o] << 24) >> 24 : (o) => data[o];
  return be
    ? (signed ? (o) => ((data[o] << 24) >> 16) | data[o + 1] : (o) => (data[o] << 8) | data[o + 1])
    : (signed ? (o) => ((data[o + 1] << 24) >> 16) | data[o] : (o) => (data[o + 1] << 8) | data[o]);
}

/**
 * Curves of (x, y) pairs: [{ kind: 'pairs', off, size, signed, be, points, xs, ys }]. skip(o): offsets known not to
 * start a curve (code the analysis traced).
 */
export function findPairCurves(data, { be = false, from = 0, to = data.length, skip = null } = {}) {
  const out = [];
  const taken = new Uint8Array(data.length);
  // words at even offsets first (an extra FF before FF FF would shift a curve by a byte), then at odd ones, then bytes
  const passes = [[0, TYPES[0]], [0, TYPES[1]], [1, TYPES[0]], [1, TYPES[1]], [-1, TYPES[2]], [-1, TYPES[3]]];
  for (const [parity, t] of passes) {
    const rd = reader(data, t.size, t.signed, be);
    const pair = 2 * t.size;
    const inc = parity < 0 ? 1 : 2;
    const s0 = parity < 0 ? from : from + ((parity - from) & 1);
    for (let o = s0; o + 2 * pair <= to; o += inc) {
      if (taken[o] || skip?.(o) || rd(o) !== t.max) continue;
      const xs = [t.max];
      let falls = 0;
      let p = o + pair;
      for (; p + pair <= to && xs.length < MAX_POINTS; p += pair) {
        const x = rd(p);
        if (x > xs[xs.length - 1]) break;
        if (x < xs[xs.length - 1]) falls++;
        xs.push(x);
        if (x === t.min && xs.length > 1) {
          // the smallest value may repeat to the end of the curve
          while (p + 2 * pair <= to && rd(p + pair) === t.min && xs.length < MAX_POINTS) { p += pair; xs.push(t.min); }
          p += pair;
          break;
        }
      }
      if (xs[xs.length - 1] !== t.min || xs.length >= MAX_POINTS) continue;
      // a constant function: straight from the largest x to the smallest, which then repeats (0xFFFF 0 0 0 ...)
      if (falls < MIN_FALLS && !(falls >= 1 && xs.length >= 3 && xs[xs.length - 2] === t.min)) continue;
      if (taken.subarray(o, p).some(Boolean)) continue; // over a curve found already
      const ys = xs.map((_, i) => rd(o + i * pair + t.size));
      out.push({ kind: 'pairs', off: o, size: t.size, signed: t.signed, be, points: xs.length, xs, ys });
      taken.fill(1, o, p);
    }
  }
  return out.sort((a, b) => a.off - b.off);
}

// ---- the cost of a 2D table of bytes ----

const GRID_JUMP = 0.5; // weight of the largest step between two rows (two tables back to back)
const MAX_COLS = 32;

/** Prefix sums over data[a, b) read as unsigned / signed bytes, for rows of W values. */
function gridSums(data, a, b, signed, W) {
  const n = b - a;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = signed ? (data[a + i] << 24) >> 24 : data[a + i];
  const s1 = new Float64Array(n + 1);
  const s2 = new Float64Array(n + 1);
  const hs = new Float64Array(n + 1); // |v[i] - v[i - 1]|
  const vs = new Float64Array(n + 1); // |v[i] - v[i - W]|
  for (let i = 0; i < n; i++) {
    s1[i + 1] = s1[i] + v[i];
    s2[i + 1] = s2[i] + v[i] * v[i];
    hs[i + 1] = hs[i] + (i ? Math.abs(v[i] - v[i - 1]) : 0);
    vs[i + 1] = vs[i] + (i >= W ? Math.abs(v[i] - v[i - W]) : 0);
  }
  return { v, s1, s2, hs, vs };
}

/**
 * The cost of one table of bytes (rows × cols at off): (the mean difference of neighbours in a row + in a column) /
 * (2 · standard deviation), plus GRID_JUMP × how far the largest step between two rows goes past the standard
 * deviation. Lower is smoother; Infinity for a single value (or nearly).
 */
export function gridCostAt(data, off, cols, rows, signed = false) {
  if (cols < 2 || cols > MAX_COLS || rows < 2 || off + cols * rows > data.length) return Infinity;
  const W = cols;
  const n = W * rows;
  const g = gridSums(data, off, off + n, signed, W);
  const mean = g.s1[n] / n;
  const sd = Math.sqrt(Math.max(0, g.s2[n] / n - mean * mean));
  if (sd < 0.5) return Infinity;
  let wrap = 0; // steps from the end of a row to the start of the next are not neighbours
  let jump = 0; // the largest mean step between two rows
  for (let r = 1; r < rows; r++) {
    const i = r * W;
    wrap += Math.abs(g.v[i] - g.v[i - 1]);
    jump = Math.max(jump, (g.vs[i + W] - g.vs[i]) / W);
  }
  const h = (g.hs[n] - g.hs[1] - wrap) / (n - rows);
  const vert = (g.vs[n] - g.vs[W]) / (n - W);
  return (h + vert) / (2 * sd) + GRID_JUMP * Math.max(0, jump / sd - 1);
}
