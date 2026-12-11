// Candidates for the selected pipeline element (stage 12b, D66). No DOM.
//
// A candidate replaces the selected step with a list of steps (usually one; an XOR split on an address line
// gives two), or the combine region with another region. The evaluator scores a candidate on the data the
// comparison's "after" pane shows: the output of that step (compare = step) or the pipeline result
// (compare = all).
//
// Searches are generators: every evaluation yields { done, total } so the UI can run them in time slices and
// cancel them; the return value is the candidate list, best first.

import { buildPipeline } from './pipeline.js';
import { sampleRanges, SAMPLE, SMALL_SAMPLE, xorModes, lineModes } from './regularity.js';
import { bitswapFunction, bitswapTable, formatBitswap } from './bitswap.js';
import { COMBINE_PRESETS, presetLoads, addressBits } from './transforms.js';

const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
const keyText = (key) => key.map(hex2).join(' ');

/** Same position in the pipeline. */
export const sameWhere = (a, b) => a.kind === b.kind && (a.kind === 'combine'
  || (a.index === b.index && (a.kind !== 'source' || a.source === b.source)));

/** Spec with the element at `where` replaced (a list of steps, or a region for the combine). */
export function replaceIn(spec, where, replacement) {
  if (where.kind === 'combine') return { ...spec, combine: replacement };
  const swap = (list) => [...list.slice(0, where.index), ...replacement, ...list.slice(where.index + 1)];
  if (where.kind === 'common') return { ...spec, common: swap(spec.common) };
  return { ...spec, perSource: spec.perSource.map((l, s) => (s === where.source ? swap(l) : l)) };
}

const condTest = (cond) => (cond && cond.mask ? (i) => ((i & cond.mask) >>> 0) === (cond.value >>> 0) : null);
const POINTWISE = new Set(['data8', 'xor']);
const SAMPLED = new Set(['data8', 'data16', 'addr', 'xor']);

/** Output byte i of a pointwise step, from input byte v. */
function pointwise(step) {
  const test = condTest(step.cond);
  if (!step.on) return (i, v) => v;
  if (step.type === 'data8') {
    const t = bitswapTable(step.bits);
    return test ? (i, v) => (test(i) ? t[v] : v) : (i, v) => t[v];
  }
  const key = Uint8Array.from(step.key);
  const k = key.length;
  return test ? (i, v) => (test(i) ? v ^ key[i % k] : v) : (i, v) => v ^ key[i % k];
}

/**
 * Output of size-preserving steps on the sample windows only (same values as applyStep on the whole input).
 * @param {object[]} steps one step of any SAMPLED type, or several pointwise ones (data8, xor)
 * @param {Uint8Array} input the input of the first step
 * @param {number[][]} ranges windows [start, end] in the output
 * @returns {{ data: Uint8Array, ranges: number[][] }} the windows one after another, ranges [start, end, origin]
 */
export function sampleApply(steps, input, ranges) {
  const total = ranges.reduce((s, [a, b]) => s + b - a, 0);
  const out = new Uint8Array(total);
  const local = [];
  const n = input.length;
  const first = steps[0];
  let o = 0;
  for (const [a, b] of ranges) {
    const start = o;
    if (!first.on || POINTWISE.has(first.type)) {
      const f = pointwise(first);
      for (let i = a; i < b; i++) out[o++] = f(i, input[i]);
    } else if (first.type === 'addr') {
      const f = bitswapFunction(first.bits);
      const test = condTest(first.cond);
      const x = first.xor >>> 0;
      for (let i = a; i < b; i++) {
        if (test && !test(i)) {
          out[o++] = input[i];
          continue;
        }
        const j = (f(i) ^ x) >>> 0;
        out[o++] = j < n ? input[j] : 0;
      }
    } else if (first.type === 'data16') {
      const t = bitswapTable(first.bits);
      const test = condTest(first.cond);
      const half = Math.floor(n / 2);
      const pairs = Math.floor(n / 2);
      for (let i = a; i < b; i++) {
        let hi;
        let lo;
        if (first.pair === 'halves') {
          if (i < half) [hi, lo] = [i, i + half];
          else if (i - half < half) [hi, lo] = [i - half, i];
          else hi = -1;
        } else {
          const k = i >> 1;
          if (k >= pairs) hi = -1;
          else if (first.pair === 'be') [hi, lo] = [2 * k, 2 * k + 1];
          else [hi, lo] = [2 * k + 1, 2 * k];
        }
        if (hi < 0 || (test && !test(Math.min(hi, lo)))) {
          out[o++] = input[i];
          continue;
        }
        const w = t[(input[hi] << 8) | input[lo]];
        out[o++] = i === hi ? w >> 8 : w & 255;
      }
    } else {
      throw new RangeError(`sampleApply: ${first.type} is not sampled`);
    }
    for (const st of steps.slice(1)) {
      const f = pointwise(st);
      for (let i = a, p = start; i < b; i++, p++) out[p] = f(i, out[p]);
    }
    local.push([start, o, a]);
  }
  return { data: out, ranges: local };
}

const canSample = (list) => list.length >= 1 && (list.length === 1 ? SAMPLED.has(list[0].type) || !list[0].on
  : list.every((s) => POINTWISE.has(s.type) || !s.on));

/**
 * @param {{ sources: Uint8Array[], pipe: object, where: object, mode: 'step'|'all', scorer: object,
 *           range?: { start: number, end: number }|null, budget?: object }} o
 * @returns {{ evaluate(replacement: object[]|object): number, baseline: number, io: object|null }}
 */
export function createEvaluator({ sources, pipe, where, mode, scorer, range = null, budget = SAMPLE }) {
  const io = pipe.steps.find((s) => sameWhere(s.where, where)) ?? null;
  // a scorer that reads far from its windows (tile planes at RGN_FRAC) needs the whole data
  const fast = !scorer.needsFull && mode === 'step' && where.kind !== 'combine' && io && io.input.length === io.output.length;

  function evaluate(replacement) {
    if (fast && Array.isArray(replacement) && canSample(replacement)) {
      const s = sampleApply(replacement, io.input, sampleRanges(io.input.length, range, budget));
      return scorer.score(s.data, s.ranges);
    }
    const p = buildPipeline(sources, replaceIn(pipe.spec, where, replacement), pipe);
    let out;
    if (mode === 'all') out = p.data;
    else {
      const last = where.kind === 'combine' ? where : { ...where, index: where.index + replacement.length - 1 };
      out = p.steps.find((s) => sameWhere(s.where, last))?.output ?? p.data;
    }
    return scorer.score(out, sampleRanges(out.length, range, budget));
  }

  let current;
  if (where.kind === 'combine') current = pipe.spec.combine;
  else if (where.kind === 'common') current = [pipe.spec.common[where.index]];
  else current = [pipe.spec.perSource[where.source][where.index]];
  return { evaluate, baseline: evaluate(current), io };
}

// ---- line permutations ----

/** Lines of a bits list by output line number (bits is msb first). */
const swapLines = (bits, a, b) => {
  const n = bits.length;
  const out = bits.slice();
  [out[n - 1 - a], out[n - 1 - b]] = [out[n - 1 - b], out[n - 1 - a]];
  return out;
};

const prefixOf = (step) => (step.type === 'addr' ? 'A' : 'D');

function linePairs(n, lo, hi) {
  const l = Math.max(0, Math.min(lo, n - 1));
  const h = Math.max(l, Math.min(hi, n - 1));
  const out = [];
  for (let a = l; a <= h; a++) for (let b = a + 1; b <= h; b++) out.push([a, b]);
  return out;
}

const top = (list, count = 10) => list.sort((x, y) => y.score - x.score).slice(0, count);

/** Every swap of two lines in [lo, hi] (output line numbers). */
export function* searchSwaps(step, evaluate, lo = 0, hi = 99) {
  const pairs = linePairs(step.bits.length, lo, hi);
  const p = prefixOf(step);
  const out = [];
  for (let k = 0; k < pairs.length; k++) {
    const [a, b] = pairs[k];
    const cand = { ...step, bits: swapLines(step.bits, a, b) };
    out.push({ label: `${p}${a} ↔ ${p}${b}`, steps: [cand], score: evaluate([cand]) });
    yield { done: k + 1, total: pairs.length };
  }
  return top(out);
}

/** Hill climbing: apply the best swap while it improves the score. Returns the states on the way, best first. */
export function* climb(step, evaluate, lo = 0, hi = 99, baseline = null, maxRounds = 48) {
  const pairs = linePairs(step.bits.length, lo, hi);
  const p = prefixOf(step);
  let cur = step;
  let curScore = baseline ?? evaluate([step]);
  const moves = [];
  const path = [];
  for (let round = 0; round < maxRounds && pairs.length; round++) {
    let best = null;
    for (let k = 0; k < pairs.length; k++) {
      const [a, b] = pairs[k];
      const cand = { ...cur, bits: swapLines(cur.bits, a, b) };
      const s = evaluate([cand]);
      if (!best || s > best.score) best = { score: s, step: cand, move: `${p}${a}↔${p}${b}` };
      yield { done: round * pairs.length + k + 1, total: (round + 2) * pairs.length, round };
    }
    if (!best || best.score <= curScore + 1e-9) break;
    cur = best.step;
    curScore = best.score;
    moves.push(best.move);
    path.push({ label: `climb ${moves.length}: ${moves.join(', ')}`, steps: [cur], score: curScore });
  }
  return path.reverse().slice(0, 10);
}

/** All 40320 permutations of the 8 data lines; scored on a small sample, the best re-scored on the full one. */
export function* exhaustive8(step, evaluateSmall, evaluate, keep = 24) {
  const perm = [7, 6, 5, 4, 3, 2, 1, 0];
  const c = new Array(8).fill(0);
  const best = [];
  let worst = -Infinity;
  let done = 0;
  const TOTAL = 40320;
  const consider = () => {
    const cand = { ...step, bits: perm.slice() };
    const s = evaluateSmall([cand]);
    if (best.length < keep || s > worst) {
      best.push({ score: s, step: cand });
      best.sort((x, y) => y.score - x.score);
      if (best.length > keep) best.length = keep;
      worst = best[best.length - 1].score;
    }
    done++;
  };
  consider();
  yield { done, total: TOTAL };
  // Heap's algorithm
  let i = 0;
  while (i < 8) {
    if (c[i] < i) {
      const j = i % 2 === 0 ? 0 : c[i];
      [perm[j], perm[i]] = [perm[i], perm[j]];
      consider();
      if (done % 64 === 0) yield { done, total: TOTAL + keep };
      c[i]++;
      i = 0;
    } else {
      c[i] = 0;
      i++;
    }
  }
  const out = [];
  for (const b of best) {
    out.push({ label: formatBitswap(b.step.bits), steps: [b.step], score: evaluate([b.step]) });
    yield { done: TOTAL + out.length, total: TOTAL + keep };
  }
  return top(out);
}

// ---- XOR keys ----

/** Shortest period of a key. */
function minimalKey(key) {
  for (let p = 1; p < key.length; p++) {
    if (key.length % p) continue;
    if (key.every((v, i) => v === key[i % p])) return key.slice(0, p);
  }
  return key;
}

/**
 * XOR candidates from the most common byte per phase, assuming that byte is a 00 or FF fill; and splits
 * on one address line (two conditional steps) when the most common byte differs between its halves.
 * @param {object} step the selected XOR step (its condition is kept)
 * @param {Uint8Array} input its input
 * @param {number[][]} ranges sample windows of the input
 */
export function xorCandidates(step, input, ranges, maxLen = 16) {
  const seen = new Set();
  const out = [];
  const add = (label, steps) => {
    const k = JSON.stringify(steps.map((s) => [s.key, s.cond]));
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ label, steps });
  };
  const cond = step.cond ?? { mask: 0, value: 0 };
  for (let len = 1; len <= maxLen; len++) {
    const { key } = xorModes(input, ranges, len, cond);
    for (const fill of [0x00, 0xff]) {
      const k = minimalKey(key.map((v) => v ^ fill));
      add(`key ${keyText(k)} · fill ${hex2(fill)}`, [{ ...step, on: true, key: k }]);
    }
  }
  // D157: longer keys, at the periods where the bytes of each phase are as uneven as plain data
  for (const { period } of keyPeriods(input, ranges, 256, cond).filter((x) => x.period > maxLen)) {
    const { key } = xorModes(input, ranges, period, cond);
    for (const fill of [0x00, 0xff]) {
      const k = minimalKey(key.map((v) => v ^ fill));
      add(`key of ${period} bytes ${keyText(k.slice(0, 6))}${k.length > 6 ? '…' : ''} · fill ${hex2(fill)}`, [{ ...step, on: true, key: k }]);
    }
  }
  for (const m of lineModes(input, ranges, cond, Math.min(24, addressBits(Math.max(2, input.length))))) {
    const bit = 2 ** m.k;
    if (cond.mask & bit || m.m0 === m.m1 || !m.n0 || !m.n1) continue;
    for (const fill of [0x00, 0xff]) {
      const k0 = m.m0 ^ fill;
      const k1 = m.m1 ^ fill;
      add(`A${m.k}=0: ${hex2(k0)}, A${m.k}=1: ${hex2(k1)} · fill ${hex2(fill)}`, [
        { ...step, on: true, key: [k0], cond: { mask: (cond.mask | bit) >>> 0, value: cond.value >>> 0 } },
        { ...step, on: true, key: [k1], cond: { mask: (cond.mask | bit) >>> 0, value: (cond.value | bit) >>> 0 } },
      ]);
    }
  }
  return out;
}

/**
 * D157: the periods of a repeating XOR key, by the index of coincidence: the chance that two bytes of the same
 * phase (i % p) are equal. With the right period every phase is plain data XOR one constant, as uneven as the
 * plain data; with a wrong one the phases mix several keys and flatten. Returns up to `max` periods (2..maxP)
 * whose index clearly beats the one of period 1, the smallest of a period and its multiples first:
 * [{ period, ic, base }].
 */
export function keyPeriods(input, ranges, maxP = 256, cond = null, max = 4) {
  const test = cond && cond.mask ? (i) => ((i & cond.mask) >>> 0) === (cond.value >>> 0) : null;
  let total = 0;
  for (const [a, b] of ranges) total += b - a;
  const ic = (p) => {
    const hist = new Uint32Array(p * 256);
    for (const [a, b] of ranges) for (let i = a; i < b; i++) if (!test || test(i)) hist[(i % p) * 256 + input[i]]++;
    let same = 0;
    let pairs = 0;
    for (let ph = 0; ph < p; ph++) {
      let n = 0;
      for (let v = 0; v < 256; v++) { const c = hist[ph * 256 + v]; same += c * (c - 1); n += c; }
      pairs += n * (n - 1);
    }
    return pairs ? same / pairs : 0;
  };
  const base = ic(1);
  const top = Math.min(maxP, Math.floor(total / 32)); // 32 bytes a phase at least
  const list = [];
  for (let p = 2; p <= top; p++) list.push({ period: p, ic: ic(p), base });
  const good = list.filter((x) => x.ic > base * 1.3 + 0.002).sort((a, b) => b.ic - a.ic);
  const out = [];
  for (const x of good) {
    if (out.length >= max) break;
    // a multiple of a period already taken that is not clearly better is that period again
    if (out.some((o) => x.period % o.period === 0 && x.ic < o.ic * 1.15)) continue;
    // a divisor well above chance is the real period: a multiple's phases are subsets of its phases, and the
    // structure of the plain data itself (lines, records) can make them even more uneven
    const divs = good.filter((d) => d.period < x.period && x.period % d.period === 0 && d.ic >= x.ic * 0.6);
    const pick = divs.length ? divs.reduce((a, b) => (b.period < a.period ? b : a)) : x;
    if (!out.some((o) => o.period === pick.period)) out.push(pick);
  }
  return out;
}

/**
 * D157: XOR keys from a known text (its bytes): every place where the data XOR the text is a key repeating with a
 * period shorter than the text, so the text itself checks it (period p needs the text to be at least p + 2 bytes
 * long). Each key found once per place; the keys found at most places first. [{ label, steps, count }]
 */
export function knownTextCandidates(step, input, text, maxOut = 24) {
  const L = text.length;
  const out = new Map(); // key text -> { key, count, at }
  if (L < 3) return [];
  const k = new Uint8Array(L);
  for (let i = 0; i + L <= input.length; i++) {
    for (let j = 0; j < L; j++) k[j] = input[i + j] ^ text[j];
    for (let p = 1; p <= L - 2; p++) {
      let ok = true;
      for (let j = 0; j + p < L; j++) if (k[j] !== k[j + p]) { ok = false; break; }
      if (!ok) continue;
      // the key aligned to the data: key[(i + j) % p] = k[j]
      const key = new Array(p);
      for (let j = 0; j < p; j++) key[(i + j) % p] = k[j];
      const mk = minimalKey(key);
      if (mk.length === 1 && mk[0] === 0) break; // the text is there as it is: no key
      const id = mk.join(',');
      const e = out.get(id);
      if (e) e.count++; else out.set(id, { key: mk, count: 1, at: i });
      break; // the shortest period at this place
    }
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.key.length - b.key.length).slice(0, maxOut).map((e) => ({
    label: `key ${keyText(e.key.slice(0, 8))}${e.key.length > 8 ? '…' : ''} · the text at ${e.count} place${e.count === 1 ? '' : 's'} (first 0x${e.at.toString(16).toUpperCase()})`,
    steps: [{ ...step, on: true, key: e.key }],
    count: e.count,
  }));
}

/** Scores a fixed candidate list. */
export function* scoreList(list, evaluate) {
  const out = [];
  for (let k = 0; k < list.length; k++) {
    const c = list[k];
    out.push({ ...c, score: evaluate(c.region ?? c.steps) });
    yield { done: k + 1, total: list.length };
  }
  return top(out);
}

/**
 * The combine presets for these file sizes, except the current loads. Interleaves need whole groups of
 * files; others would leave gaps of fill bytes, which look regular to every score.
 */
export function combineCandidates(region, sizes) {
  const cur = JSON.stringify(region.loads);
  return COMBINE_PRESETS.filter((p) => !p.n || (sizes.length >= p.n && sizes.length % p.n === 0)).map((p) => ({
    label: p.label,
    region: { type: 'region', size: 0, fill: 0, loads: presetLoads(p.id, sizes) },
  })).filter((c) => JSON.stringify(c.region.loads) !== cur);
}

export { SMALL_SAMPLE };
