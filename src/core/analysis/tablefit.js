// Tables by their values (D165): which function a table holds — a sine (any number of periods and phase), a
// geometric progression (note tables: a semitone, 2^(1/12), per element), square / cube roots, powers, logarithms,
// exponentials, reciprocals, arctangent… — fitted to the values of a table the Tables page found. The models are
// those of the author's romfit tool: the function of x = i / (n − 1) on the index, then the best affine map of it
// onto the values (least squares). A fit counts when it explains the values to within their rounding and much
// better than a straight line. No DOM.

const TAU = 2 * Math.PI;

// [family, label, g(x) on 0…1, simplicity rank (lower wins a near tie)]
const MONO = [];
{
  const add = (fam, label, g, rank) => MONO.push({ fam, label, g, rank });
  add('sqrt', '√x', (x) => Math.sqrt(x), 2);
  add('sqrt', '√(1−x)', (x) => Math.sqrt(1 - x), 2);
  add('pow', 'x²', (x) => x * x, 2);
  add('pow', '(1−x)²', (x) => (1 - x) ** 2, 2);
  add('pow', 'x³', (x) => x ** 3, 3);
  add('pow', '(1−x)³', (x) => (1 - x) ** 3, 3);
  add('pow', 'x^1.5', (x) => x ** 1.5, 4);
  add('pow', '∛x', (x) => Math.cbrt(x), 3);
  add('pow', '∛(1−x)', (x) => Math.cbrt(1 - x), 3);
  for (const k of [1, 3, 7, 15, 31, 63, 255]) {
    add('log', `log(1+${k}x)`, (x) => Math.log1p(k * x), 3);
    add('log', `log(1+${k}(1−x))`, (x) => Math.log1p(k * (1 - x)), 3);
  }
  for (const k of [1, 3, 7, 15]) {
    add('recip', `1/(1+${k}x)`, (x) => 1 / (1 + k * x), 3);
    add('recip', `1/(1+${k}(1−x))`, (x) => 1 / (1 + k * (1 - x)), 3);
    add('rsqrt', `1/√(1+${k}x)`, (x) => 1 / Math.sqrt(1 + k * x), 4);
    add('rsqrt', `1/√(1+${k}(1−x))`, (x) => 1 / Math.sqrt(1 + k * (1 - x)), 4);
  }
  for (const k of [2, 4, 8, 16]) add('gauss', `exp(−${k}(x−½)²)`, (x) => Math.exp(-k * (x - 0.5) ** 2), 4);
  add('atan', 'atan(x)', (x) => Math.atan(x), 3);
  add('atan', 'atan(4x)', (x) => Math.atan(4 * x), 3);
  add('atan', 'atan(4(1−x))', (x) => Math.atan(4 * (1 - x)), 3);
  add('asin', 'asin(x)', (x) => Math.asin(x), 3);
  add('asin', 'acos(x)', (x) => Math.acos(x), 3);
  add('tan', 'tan(πx/4)', (x) => Math.tan((Math.PI / 4) * x), 3);
  add('tan', 'tan(1.4x)', (x) => Math.tan(1.4 * x), 4);
}

const LABEL = { linear: 'linear', sine: 'sine', geo: 'geometric', notes: 'notes', sqrt: 'root', pow: 'power', log: 'log',
  recip: '1/x', rsqrt: '1/√x', gauss: 'bell', atan: 'atan', asin: 'asin', tan: 'tan' };

/** Least squares v ≈ a + b·g: { a, b, sse }. */
function affine(v, g) {
  const n = v.length;
  let sg = 0, sv = 0;
  for (let i = 0; i < n; i++) { sg += g[i]; sv += v[i]; }
  const mg = sg / n, mv = sv / n;
  let sgg = 0, sgv = 0;
  for (let i = 0; i < n; i++) { const d = g[i] - mg; sgg += d * d; sgv += d * (v[i] - mv); }
  if (!(sgg > 1e-12)) return null;
  const b = sgv / sgg;
  const a = mv - b * mg;
  let sse = 0;
  for (let i = 0; i < n; i++) { const e = v[i] - a - b * g[i]; sse += e * e; }
  return { a, b, sse };
}

/** v ≈ c + p·sin(w i) + q·cos(w i) at the frequency f (periods over n elements): { c, p, q, sse }. */
function sineAt(v, f) {
  const n = v.length;
  const w = (TAU * f) / n;
  // the normal equations of the three columns 1, sin, cos (they are not orthogonal for a fraction of a period)
  let s1 = 0, ss = 0, sc = 0, sss = 0, scc = 0, ssc = 0, sv = 0, svs = 0, svc = 0;
  for (let i = 0; i < n; i++) {
    const s = Math.sin(w * i), c = Math.cos(w * i), y = v[i];
    s1++; ss += s; sc += c; sss += s * s; scc += c * c; ssc += s * c; sv += y; svs += y * s; svc += y * c;
  }
  const M = [[s1, ss, sc], [ss, sss, ssc], [sc, ssc, scc]];
  const r = [sv, svs, svc];
  const x = solve3(M, r);
  if (!x) return null;
  const [c0, p, q] = x;
  let sse = 0;
  for (let i = 0; i < n; i++) { const e = v[i] - c0 - p * Math.sin(w * i) - q * Math.cos(w * i); sse += e * e; }
  return { c: c0, p, q, sse };
}

function solve3(M, r) {
  const a = M.map((row, i) => [...row, r[i]]);
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let k = col + 1; k < 3; k++) if (Math.abs(a[k][col]) > Math.abs(a[piv][col])) piv = k;
    if (Math.abs(a[piv][col]) < 1e-9) return null;
    [a[col], a[piv]] = [a[piv], a[col]];
    for (let k = 0; k < 3; k++) {
      if (k === col) continue;
      const m = a[k][col] / a[col][col];
      for (let j = col; j < 4; j++) a[k][j] -= m * a[col][j];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

const num = (x, d = 3) => {
  if (!Number.isFinite(x)) return String(x);
  const r = Number(x.toPrecision(d + 2));
  return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : String(Number(r.toFixed(Math.max(0, d - Math.floor(Math.log10(Math.abs(r) || 1)) - 1))));
};
const signed = (x) => (x < 0 ? ` − ${num(-x)}` : ` + ${num(x)}`);

/**
 * The function a table's values follow, or null: { family, label (short, for the list), text (the formula),
 * r2, maxErr (largest difference, in the values' units), fit: Float64Array (the function at each fitted element),
 * from / count (the elements fitted: a count with no bound in the code often takes a byte of what follows, so
 * up to two elements at either end may be left out), signed (true: the values fit read as signed, the type the
 * code gave was unsigned) }.
 * values: numbers (at least 8, at most 4096 are looked at); step: the size of one unit of the values (1 for
 * integers: the rounding the fit may miss by); bits: the size of an unsigned integer element (8, 16, 32) to try
 * it as signed too, 0 for others.
 */
export function fitTable(values, { step = 1, bits = 0 } = {}) {
  const vals = values.slice(0, 4096);
  const trims = [[0, 0], [0, 1], [1, 0], [1, 1], [0, 2], [2, 0]];
  const tryAll = (v, signed) => {
    for (const [a, b] of trims) {
      const n = v.length - a - b;
      if (n < 8 || (a + b && a + b > n * 0.1)) continue;
      lastR2 = -Infinity;
      const f = fitOnce(v.slice(a, v.length - b), step);
      if (f) return { ...f, from: a, count: n, signed };
      // the ends are worth leaving out only when the whole nearly fits: one stray value (the next table's first
      // byte) costs a curve some R², noise is nowhere near
      if (!a && !b && lastR2 < 0.5) return null;
    }
    return null;
  };
  const plain = tryAll(vals, false);
  if (plain) return plain;
  const fm = fmNotes(vals);
  if (fm) return fm;
  if (!bits) return null;
  const top = 2 ** bits;
  if (!vals.some((x) => x >= top / 2)) return null; // nothing changes read as signed
  return tryAll(vals.map((x) => (x >= top / 2 ? x - top : x)), true);
}

// D171: FM synthesis chips take a note as an F-number and an octave block: OPN (YM2612, YM2203, YM2608) 11 bits
// of F-number with the block above, OPL (YM3812, YMF262) 10 bits, OPLL (YM2413, MSX-MUSIC) 9 bits
const FM = [[11, 'OPN (YM2612 / YM2203 / YM2608)'], [10, 'OPL (YM3812 / YMF262)'], [9, 'OPLL (YM2413)']];

/**
 * A note table of an FM chip: the values as block × F-number (frequency = F-number · 2^block) a semitone apart —
 * several blocks, or the plain numbers would have fitted. The fit is given in the values' own terms (each with
 * its block) so that it overlays them. null when no layout fits.
 */
function fmNotes(vals) {
  const v = vals.slice(0, 4096);
  if (v.length < 12 || v.some((x) => !Number.isInteger(x) || x < 0 || x > 0xffff)) return null;
  for (const [fbits, chip] of FM) {
    for (const extra of [0, 1]) { // a key-on bit between block and F-number (OPL: bit 13 above the block, ignored)
      const mask = (1 << fbits) - 1;
      const blocks = v.map((x) => (x >> fbits) & 7);
      if (new Set(blocks).size < 2) continue;
      if (v.some((x) => x >> (fbits + 3 + extra) && !extra)) continue; // bits above the block: another layout
      const fnum = v.map((x) => x & mask);
      if (fnum.some((x) => x < (1 << (fbits - 3)))) continue; // F-numbers this small are not notes
      const freq = fnum.map((x, i) => x * 2 ** blocks[i]);
      const f = fitOnce(freq, 2 ** Math.max(...blocks)); // the rounding of the F-number, in the highest block
      if (!f || f.family !== 'notes') continue;
      const fit = Float64Array.from(f.fit, (y, i) => blocks[i] * 2 ** fbits + y / 2 ** blocks[i]);
      let maxErr = 0;
      for (let i = 0; i < v.length; i++) maxErr = Math.max(maxErr, Math.abs(v[i] - fit[i]));
      if (maxErr > 1.5) continue; // within the rounding of the F-numbers
      return { ...f, maxErr, label: 'FM notes', family: 'notes',
        text: `${chip} F-numbers with the octave in bits ${fbits}–${fbits + 2}: ${f.text.replace(/^.*? — /, '')}`, fit, from: 0, count: v.length, signed: false };
    }
  }
  return null;
}

let lastR2 = -Infinity; // the R² of the best model of the last fitOnce that did not fit

function fitOnce(values, step) {
  const v = Float64Array.from(values.slice(0, 4096));
  const n = v.length;
  if (n < 8 || v.some((x) => !Number.isFinite(x))) return null;
  let lo = Infinity, hi = -Infinity;
  for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
  const range = hi - lo;
  if (!(range > 0) || new Set(v).size < 5) return null;
  let mean = 0;
  for (const x of v) mean += x;
  mean /= n;
  let sst = 0;
  for (const x of v) sst += (x - mean) ** 2;
  const xs = Float64Array.from({ length: n }, (_, i) => i / (n - 1));

  const cands = [];
  // a straight line: the baseline every curve has to beat
  const lin = affine(v, xs);
  if (lin) cands.push({ family: 'linear', rank: 0, sse: lin.sse, eval: (i) => lin.a + lin.b * xs[i],
    text: () => `${num(lin.a)}${signed(lin.b / (n - 1))}·i` });
  // a geometric progression: the logarithms on a line (all values of one sign)
  if (lo > 0 || hi < 0) {
    const sg = hi < 0 ? -1 : 1;
    const lv = v.map((x) => Math.log(sg * x));
    const g = affine(lv, xs);
    if (g) {
      // the line of the logarithms weighs the small values too much (their rounding): the ratio refined on the
      // values themselves, v0 by least squares for each ratio
      const fitAt = (lr) => {
        let sxy = 0, sxx = 0;
        for (let i = 0; i < n; i++) { const p = Math.exp(lr * i); sxy += v[i] * p; sxx += p * p; }
        const a0 = sxx > 0 ? sxy / sxx : 0;
        let e = 0;
        for (let i = 0; i < n; i++) e += (v[i] - a0 * Math.exp(lr * i)) ** 2;
        return { a0, e };
      };
      const lr0 = g.b / (n - 1);
      let a = lr0 - Math.abs(lr0) * 0.1, b = lr0 + Math.abs(lr0) * 0.1;
      for (let k = 0; k < 50; k++) {
        const m1 = b - (b - a) * 0.618, m2 = a + (b - a) * 0.618;
        if (fitAt(m1).e < fitAt(m2).e) b = m2; else a = m1;
      }
      const lr = (a + b) / 2;
      const { a0: v0, e: sse } = fitAt(lr);
      const ratio = Math.exp(lr);
      const ev = (i) => v0 * ratio ** i;
      const semis = (12 * Math.log(ratio)) / Math.LN2;
      const notes = Math.abs(Math.abs(semis) - 1) < 0.01;
      const two = Math.abs(Math.abs(semis) - 12) < 0.01;
      const few = !notes && !two && Math.abs(semis) < 12 && Math.abs(semis - Math.round(semis)) < 0.02 && Math.round(semis) !== 0;
      cands.push({ family: notes ? 'notes' : 'geo', rank: 1, sse, eval: ev,
        text: () => `${num(v0, 4)} · ${two ? (semis > 0 ? '2' : '½') : num(ratio, 5)}^i${notes ? ` — a semitone ${semis > 0 ? 'up' : 'down'} per element (2^(1/12)): a note table`
          : two ? ' — powers of two (bit masks, shifts, octaves)' : few ? ` — ${Math.round(Math.abs(semis))} semitones per element` : ''}` });
    }
  }
  // the curves of romfit
  for (const m of MONO) {
    const g = Float64Array.from(xs, (x) => m.g(x));
    if (g.some((x) => !Number.isFinite(x))) continue;
    const f = affine(v, g);
    if (!f) continue;
    cands.push({ family: m.fam, rank: m.rank, sse: f.sse, eval: (i) => f.a + f.b * g[i],
      text: () => `${num(f.a)}${signed(f.b)}·${m.label.replace(/\(x\)/g, `(i/${n - 1})`).replace(/x/g, `(i/${n - 1})`)}` });
  }
  // c / (i + d): reciprocal tables (65536 / (i + 1), dividers); d searched on a log scale
  {
    let bestR = null;
    for (let ld = Math.log(0.25); ld <= Math.log(n * 8); ld += 0.05) {
      const d = Math.exp(ld);
      const g = Float64Array.from({ length: n }, (_, i) => 1 / (i + d));
      const f = affine(v, g);
      if (f && (!bestR || f.sse < bestR.f.sse)) bestR = { d, g, f };
    }
    if (bestR) {
      const at = (d) => affine(v, Float64Array.from({ length: n }, (_, i) => 1 / (i + d)));
      let a = Math.log(bestR.d) - 0.05, b = Math.log(bestR.d) + 0.05;
      for (let k = 0; k < 40; k++) {
        const m1 = b - (b - a) * 0.618, m2 = a + (b - a) * 0.618;
        if ((at(Math.exp(m1))?.sse ?? Infinity) < (at(Math.exp(m2))?.sse ?? Infinity)) b = m2; else a = m1;
      }
      const d = Math.exp((a + b) / 2);
      const g = Float64Array.from({ length: n }, (_, i) => 1 / (i + d));
      const f = affine(v, g) ?? bestR.f;
      cands.push({ family: 'recip', rank: 2, sse: f.sse, eval: (i) => f.a + f.b * g[i], text: () => `${Math.abs(f.a) > Math.abs(f.b) * 1e-4 ? `${num(f.a)} + ` : ''}${num(f.b, 4)} / (i + ${num(d)})` });
    }
  }
  // a sine of any frequency and phase: coarse frequencies (quarter periods up to n/8 periods), then refined
  let bestF = null;
  const fmax = Math.min(n / 4, 64);
  for (let f = 0.25; f <= fmax + 1e-9; f += f < 4 ? 0.25 : 0.5) {
    const s = sineAt(v, f);
    if (s && (!bestF || s.sse < bestF.s.sse)) bestF = { f, s };
  }
  if (bestF) {
    let a = Math.max(0.25, bestF.f - 0.25), b = bestF.f + 0.25;
    for (let k = 0; k < 40; k++) { // golden section on the frequency
      const m1 = b - (b - a) * 0.618, m2 = a + (b - a) * 0.618;
      if ((sineAt(v, m1)?.sse ?? Infinity) < (sineAt(v, m2)?.sse ?? Infinity)) b = m2; else a = m1;
    }
    let f = (a + b) / 2;
    // a round number of quarter periods, or of periods over a round count, when it fits as well
    const round = Math.round(f * 4) / 4;
    const sr = sineAt(v, round);
    const sf = sineAt(v, f);
    if (sr && sf && sr.sse <= sf.sse * 1.05 + step * step * n * 0.01) f = round;
    const s = sineAt(v, f);
    // less than a period that is not a round fraction of one: a piece of a sine bends like any smooth curve
    // (atan, a root) — not evidence of a sine
    if (s && (f >= 1 || Math.abs(f * 4 - Math.round(f * 4)) < 1e-6)) {
      const w = (TAU * f) / n;
      const amp = Math.hypot(s.p, s.q);
      const phase = Math.atan2(s.q, s.p); // p sin + q cos = amp sin(w i + phase)
      const deg = ((phase * 180) / Math.PI + 360) % 360;
      cands.push({ family: 'sine', rank: 1, sse: s.sse, eval: (i) => s.c + s.p * Math.sin(w * i) + s.q * Math.cos(w * i),
        text: () => `${num(amp, 4)}·sin(2π·${num(f, 4)}·i/${n}${Math.abs(deg) < 0.5 || Math.abs(deg - 360) < 0.5 ? '' : ` + ${num(deg, 3)}°`})${Math.abs(s.c) > amp * 1e-3 ? signed(s.c) : ''} — ${periods(f, n)}` });
    }
  }

  // the best: the smallest error; a simpler model within 10 % of it wins
  cands.sort((x, y) => x.sse - y.sse);
  const top = cands[0];
  if (!top) return null;
  let best = top;
  for (const c of cands) if (c.sse <= top.sse * 1.1 + 1e-9 && c.rank < best.rank) best = c;
  // a curve has to be much better than a straight line
  const line = cands.find((c) => c.family === 'linear');
  if (best.family !== 'linear' && line && best.sse * 5 > line.sse) best = line;
  const fit = Float64Array.from({ length: n }, (_, i) => best.eval(i));
  let maxErr = 0;
  for (let i = 0; i < n; i++) maxErr = Math.max(maxErr, Math.abs(v[i] - fit[i]));
  const r2 = 1 - best.sse / sst;
  // within the rounding of the values (or 1 % of their range)
  const tol = Math.max(step * 1.01, range * 0.01);
  if (maxErr > tol * 1.5 || r2 < 0.995) { lastR2 = r2; return null; }
  // a straight line only counts when its step is not whole (a constant step is the class "ascending")
  if (best.family === 'linear') {
    const stepI = Math.abs(lin.b / (n - 1));
    if (Math.abs(stepI - Math.round(stepI)) < 0.02) return null;
  }
  return { family: best.family, label: LABEL[best.family], text: best.text(), r2, maxErr, fit };
}

function periods(f, n) {
  const q = Math.round(f * 4);
  if (Math.abs(f * 4 - q) < 1e-6) {
    const words = { 1: 'a quarter period', 2: 'half a period', 3: 'three quarters of a period', 4: 'one period', 5: 'a period and a quarter (sine and cosine in one table)' };
    if (words[q]) return `${words[q]} in ${n} elements`;
    return `${num(f, 4)} periods in ${n} elements`;
  }
  return `a period every ${num(n / f, 4)} elements`;
}
