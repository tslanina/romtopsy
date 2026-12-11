// Relations between ROMs in the style of romcmp (D85, own implementation): what is odd about each file (fill,
// fixed data bits, address lines without effect), how pairs of files relate (identical, byte-swapped, one
// inside the other plain or as an interleave lane, data lines swapped / inverted / stuck, address lines swapped /
// inverted / stuck, similar) and which files together make up another one (interleave, concatenation).
// Relations that a pipeline can undo carry a `fix`: steps for one file, or the loads of the combine region.
// No DOM.

import { variantsOf, materialize, windowText } from './variants.js';
import { identityBits, invertBits } from '../bitswap.js';
import { addressBits } from '../transforms.js';
import { dumpCheck } from './dumpcheck.js';
import { checksumFindings } from '../identify/identify.js';

const hex = (n, d = 2) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const pct = (r) => `${(Math.floor(r * 10000) / 100).toFixed(2)} %`;
// Two files are similar when the share of equal bytes is well above what their byte distributions give by
// chance (two fill-heavy files agree on most bytes without being related): (equal - chance) / (1 - chance).
const SIMILAR = 0.5;
const SAMPLE = 4096;      // positions for the address line candidates
const BIT_SAMPLE = 65536; // positions for the data line agreement

/** Deterministic sample of positions in [0, n). */
function samplePositions(n, count) {
  if (n <= count) return Uint32Array.from({ length: n }, (_, i) => i);
  const out = new Uint32Array(count);
  let x = 0x9e3779b9;
  for (let k = 0; k < count; k++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    out[k] = (x >>> 0) % n;
  }
  return out;
}

// ---- one file: the dump check (D124) ----

/** @returns {{ level: string, kind: string, text: string, ranges?: object[] }[]} */
export function selfFindings(d, rules = null) {
  return dumpCheck(d, { checksums: rules ? checksumFindings(d, rules) : [] });
}

// ---- two files ----

/** Share of equal bytes expected by chance from two histograms of na and nb bytes. */
function chanceOf(ha, hb, na, nb) {
  let s = 0;
  for (let v = 0; v < 256; v++) s += ha[v] * hb[v];
  return s / (na * nb);
}

/** Equal share above chance, 0..1. */
const excess = (eq, chance) => (chance >= 1 ? 0 : Math.max(0, (eq - chance) / (1 - chance)));
const similarText = (eq, chance) => `${pct(eq)} identical (${pct(chance)} by chance)`;

function equalBytes(a, b, n) {
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Runs of differing bytes in a[i] vs b[i] for i < n. */
function countRanges(a, b, n) {
  let r = 0;
  let inside = false;
  for (let i = 0; i < n; i++) {
    const d = a[i] !== b[i];
    if (d && !inside) r++;
    inside = d;
  }
  return r;
}

/** Data lines: B = bitswap<8>(A, list) ^ xor, from agreement on a sample, verified on all bytes. */
function dataLines(a, b, n) {
  const pos = samplePositions(n, BIT_SAMPLE);
  const S = pos.length;
  const agree = Array.from({ length: 8 }, () => new Int32Array(8)); // [B bit][A bit]
  const ones = new Int32Array(8);
  for (const p of pos) {
    const x = a[p];
    const y = b[p];
    for (let i = 0; i < 8; i++) if (x >> i & 1) ones[i]++;
    for (let j = 0; j < 8; j++) {
      const yb = y >> j & 1;
      for (let i = 0; i < 8; i++) if ((x >> i & 1) === yb) agree[j][i]++;
    }
  }
  const perm = new Array(8);
  let xor = 0;
  const used = new Set();
  for (let j = 0; j < 8; j++) {
    const cands = [];
    for (let i = 0; i < 8; i++) {
      if (ones[i] === 0 || ones[i] === S) continue; // a constant A bit says nothing
      if (agree[j][i] === S) cands.push([i, 0]);
      else if (agree[j][i] === 0) cands.push([i, 1]);
    }
    if (cands.length !== 1 || used.has(cands[0][0])) return null;
    used.add(cands[0][0]);
    perm[j] = cands[0][0];
    if (cands[0][1]) xor |= 1 << j;
  }
  const list = Array.from({ length: 8 }, (_, k) => perm[7 - k]);
  const t = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let o = 0;
    for (let j = 0; j < 8; j++) o |= (v >> perm[j] & 1) << j;
    t[v] = o ^ xor;
  }
  for (let i = 0; i < n; i++) if (t[a[i]] !== b[i]) return null;
  return { list, xor };
}

/** Address line maps tried between files of the same size. f(i) = the A offset B's byte i comes from. */
function addressCandidates(n) {
  const lines = addressBits(n);
  const out = [];
  for (let k = 0; k < lines; k++) {
    const bit = 2 ** k;
    if (bit >= n) continue;
    out.push({ kind: 'xor', k, f: (i) => i ^ bit });
    out.push({ kind: 'stuck', k, v: 0, f: (i) => (i & ~bit) >>> 0 });
    out.push({ kind: 'stuck', k, v: 1, f: (i) => (i | bit) >>> 0 });
  }
  for (let j = 0; j < lines; j++) {
    for (let k = j + 1; k < lines; k++) {
      const bj = 2 ** j;
      const bk = 2 ** k;
      if (bk >= n) continue;
      out.push({ kind: 'swap', j, k, f: (i) => (((i & bj) ? 1 : 0) !== ((i & bk) ? 1 : 0) ? (i ^ bj ^ bk) >>> 0 : i) });
    }
  }
  return out;
}

function addressLines(a, b, n, names) {
  const pos = samplePositions(n, SAMPLE);
  const found = [];
  const lines = addressBits(n);
  for (const c of addressCandidates(n)) {
    for (const [x, y, nx, ny, flip] of [[a, b, names.a, names.b, false], [b, a, names.b, names.a, true]]) {
      if (c.kind !== 'stuck' && flip) continue; // xor and swap are symmetric
      let ok = true;
      for (const p of pos) {
        const q = c.f(p);
        if (q >= n || y[p] !== x[q]) { ok = false; break; }
      }
      if (!ok) continue;
      for (let i = 0; i < n && ok; i++) {
        const q = c.f(i);
        if (q >= n || y[i] !== x[q]) ok = false;
      }
      if (!ok) continue;
      if (c.kind === 'xor') {
        found.push({ kind: 'addr', text: `${ny} = ${nx} with A${c.k} inverted${2 ** c.k * 2 >= n ? ' (halves swapped)' : ''}`,
          fix: { buffer: 'b', steps: [{ type: 'addr', on: true, cond: { mask: 0, value: 0 }, bits: identityBits(lines), xor: 2 ** c.k }] } });
      } else if (c.kind === 'swap') {
        const bits = identityBits(lines);
        bits[lines - 1 - c.j] = c.k;
        bits[lines - 1 - c.k] = c.j;
        found.push({ kind: 'addr', text: `${ny} = ${nx} with address lines A${c.j} and A${c.k} swapped`,
          fix: { buffer: 'b', steps: [{ type: 'addr', on: true, cond: { mask: 0, value: 0 }, bits, xor: 0 }] } });
      } else {
        found.push({ kind: 'addr', text: `${ny} = ${nx} with A${c.k} stuck at ${c.v} in ${ny} (half of ${nx} is missing in it)` });
      }
      if (found.length >= 4) return found;
    }
  }
  return found;
}

/** First place of b inside v (and how many there are, up to 16), or null. */
function findInside(v, b) {
  const m = b.length;
  const L = v.length;
  if (m > L || !m) return null;
  // an anchor of 8 bytes with some variety, so fill does not match everywhere
  let q = 0;
  const w = Math.min(8, m);
  for (let s = 0; s + w <= m; s++) {
    const set = new Set(b.subarray(s, s + w));
    if (set.size >= Math.min(3, w)) { q = s; break; }
  }
  const a0 = b[q];
  let first = -1;
  let count = 0;
  for (let p = q; p + (m - q) <= L; p++) {
    if (v[p] !== a0) continue;
    let ok = true;
    for (let t = 1; t < w && ok; t++) if (v[p + t] !== b[q + t]) ok = false;
    if (!ok || !equalBytes(v.subarray(p - q, p - q + m), b, m)) continue;
    if (first < 0) first = p - q;
    if (++count >= 16) break;
  }
  return first < 0 ? null : { offset: first, count };
}

/**
 * Relations of two buffers; `a` is the larger one (or the first of two of the same size).
 * @returns {{ kind: string, text: string, score: number, fix?: object, part?: object }[]}
 */
export function compareTwo(a, b, names = { a: 'A', b: 'B' }) {
  const n = a.length;
  const m = b.length;
  const rels = [];
  if (!n || !m) return rels;
  if (n === m) {
    if (equalBytes(a, b, n)) return [{ kind: 'identical', text: `${names.b} = ${names.a} (identical)`, score: 1, part: { variant: variantsOf(n)[0], offset: 0 } }];
    if (n % 2 === 0) {
      let ok = true;
      for (let i = 0; i < n && ok; i++) if (b[i] !== a[i ^ 1]) ok = false;
      if (ok) return [{ kind: 'byteswap', text: `${names.b} = ${names.a} byte-swapped (16-bit)`, score: 1, fix: { buffer: 'b', steps: [{ type: 'byteswap', on: true, group: 2 }] } }];
    }
    const hist = new Float64Array(256);
    const ha = new Float64Array(256);
    const hb = new Float64Array(256);
    for (let i = 0; i < n; i++) {
      hist[a[i] ^ b[i]]++;
      ha[a[i]]++;
      hb[b[i]]++;
    }
    let diffOr = 0;
    const diffCount = new Float64Array(8);
    for (let x = 1; x < 256; x++) {
      if (!hist[x]) continue;
      diffOr |= x;
      for (let j = 0; j < 8; j++) if (x >> j & 1) diffCount[j] += hist[x];
    }
    // data lines swapped (and maybe some inverted); inversions alone are described line by line below
    const dl = hist[0] === n ? null : dataLines(a, b, n);
    if (dl && dl.list.some((x, k) => x !== 7 - k)) {
      const steps = [];
      if (dl.xor) steps.push({ type: 'xor', on: true, cond: { mask: 0, value: 0 }, key: [dl.xor] });
      steps.push({ type: 'data8', on: true, cond: { mask: 0, value: 0 }, bits: invertBits(dl.list) });
      return [{ kind: 'data', text: `${names.b} = bitswap<8>(${names.a}, ${dl.list.join(',')})${dl.xor ? ` ^ ${hex(dl.xor)}` : ''} (data lines swapped${dl.xor ? ', some inverted' : ''})`, score: 1, fix: { buffer: 'b', steps } }];
    }
    if (diffOr !== 255) {
      // equal on some data lines: what happens on the others
      const constBit = (d, j) => {
        const v = d[0] >> j & 1;
        for (let i = 1; i < n; i++) if ((d[i] >> j & 1) !== v) return -1;
        return v;
      };
      // reported only when every differing line is explained (inverted or stuck); otherwise the files are
      // just similar
      const parts = [];
      let invMask = 0;
      for (let j = 0; j < 8 && parts; j++) {
        if (!(diffOr >> j & 1)) continue;
        if (diffCount[j] === n) { parts.push(`D${j} inverted`); invMask |= 1 << j; continue; }
        const vb = constBit(b, j);
        if (vb >= 0) { parts.push(`D${j} stuck at ${vb} in ${names.b}`); continue; }
        const va = constBit(a, j);
        if (va >= 0) { parts.push(`D${j} stuck at ${va} in ${names.a}`); continue; }
        parts.length = 0;
        break;
      }
      if (parts.length) {
        return [{ kind: 'data', text: `${names.b} = ${names.a} except: ${parts.join(', ')}`, score: hist[0] / n,
          fix: invMask === diffOr ? { buffer: 'b', steps: [{ type: 'xor', on: true, cond: { mask: 0, value: 0 }, key: [invMask] }] } : undefined }];
      }
    }
    if (hist[255] === n) {
      return [{ kind: 'data', text: `${names.b} = ${names.a} with every bit inverted (XOR 0xFF)`, score: 1, fix: { buffer: 'b', steps: [{ type: 'xor', on: true, cond: { mask: 0, value: 0 }, key: [255] }] } }];
    }
    for (const r of addressLines(a, b, n, names)) rels.push({ ...r, score: 1 });
    if (rels.length) return rels;
    const eq = hist[0] / n;
    const ch = chanceOf(ha, hb, n, n);
    const ex = excess(eq, ch);
    if (ex >= SIMILAR) rels.push({ kind: 'similar', text: `${names.b} ≈ ${names.a}: ${similarText(eq, ch)}, ${countRanges(a, b, n)} differing ranges`, score: ex });
    return rels;
  }
  // b smaller: inside a, plain or as a lane (a file of one byte value would match any fill: left out)
  if (b.every((x) => x === b[0])) return rels;
  let best = null;
  const near = m >= 256;
  const hb = new Float64Array(256);
  for (let i = 0; i < m; i++) hb[b[i]]++;
  const hw = new Float64Array(256);
  for (const v of variantsOf(n, m)) {
    if (v.length < m) continue;
    const V = materialize(a, v);
    const f = findInside(V, b);
    if (f) {
      return [{ kind: 'part', text: `${names.b} = ${names.a} [${windowText(v, f.offset, m)}]${f.count > 1 ? ` (found ${f.count >= 16 ? '16 or more' : f.count} times)` : ''}`, score: 1, part: { variant: v, offset: f.offset } }];
    }
    // nearly: the aligned window with the most equal bytes above chance
    for (let o = 0; near && o + m <= V.length; o += m) {
      let e = 0;
      hw.fill(0);
      for (let i = 0; i < m; i++) {
        const x = V[o + i];
        hw[x]++;
        if (x === b[i]) e++;
      }
      if (e / m < SIMILAR) continue;
      const ch = chanceOf(hw, hb, m, m);
      const ex = excess(e / m, ch);
      if (!best || ex > best.ex) best = { e, ch, ex, v, o };
    }
  }
  if (best && best.ex >= SIMILAR) {
    rels.push({ kind: 'similar', text: `${names.b} ≈ ${names.a} [${windowText(best.v, best.o, m)}]: ${similarText(best.e / m, best.ch)}`, score: best.ex });
  }
  return rels;
}

// ---- a set of files ----

/**
 * Job over all buffers: findings of each, relations of every pair, groups of files that make up another one.
 * @param {{ name: string, bytes: Uint8Array }[]} buffers
 * @param {object|null} rules the Identify rules, for the header checksums of the dump check
 */
export function createRelationsJob(buffers, rules = null) {
  const job = { done: false, progress: 0, self: [], pairs: [], groups: [], step };
  const tasks = [];
  buffers.forEach((_, i) => tasks.push({ self: i, w: buffers[i].bytes.length }));
  for (let i = 0; i < buffers.length; i++) {
    for (let j = i + 1; j < buffers.length; j++) tasks.push({ i, j, w: Math.max(buffers[i].bytes.length, buffers[j].bytes.length) * 2 });
  }
  const total = tasks.reduce((s, t) => s + t.w, 0) || 1;
  let k = 0;
  let work = 0;

  function runTask(t) {
    if (t.self !== undefined) {
      job.self[t.self] = selfFindings(buffers[t.self].bytes, rules);
      return;
    }
    let { i, j } = t;
    if (buffers[j].bytes.length > buffers[i].bytes.length) [i, j] = [j, i];
    const rels = compareTwo(buffers[i].bytes, buffers[j].bytes, { a: buffers[i].name, b: buffers[j].name });
    if (rels.length) job.pairs.push({ a: i, b: j, rels });
  }

  function groups() {
    for (let a = 0; a < buffers.length; a++) {
      const n = buffers[a].bytes.length;
      const parts = job.pairs.filter((p) => p.a === a && p.b !== a).flatMap((p) => p.rels.filter((r) => r.part && r.kind === 'part').map((r) => ({ b: p.b, ...r.part })));
      // interleave: every lane of one family is some file, whole
      const fams = new Map();
      for (const p of parts) {
        const v = p.variant;
        if (v.kind !== 'lanes' || p.offset !== 0 || buffers[p.b].bytes.length !== v.length) continue;
        const key = `${v.count}x${v.unit}`;
        if (!fams.has(key)) fams.set(key, { v, lanes: new Array(v.count).fill(-1) });
        const f = fams.get(key);
        if (f.lanes[v.phase] < 0) f.lanes[v.phase] = p.b;
      }
      for (const { v, lanes } of fams.values()) {
        if (lanes.some((b) => b < 0) || new Set(lanes).size !== lanes.length || lanes.length * v.length !== n) continue;
        job.groups.push({
          a, members: lanes,
          text: `${buffers[a].name} = interleave of ${lanes.map((b) => buffers[b].name).join(', ')} (${v.count} × ${v.unit} B, ${v.macro})`,
          loads: lanes.map((b, p) => ({ src: b, offset: p * v.unit, from: 0, length: 0, skip: (v.count - 1) * v.unit, group: v.unit, reverse: false })),
        });
      }
      // concatenation: plain parts that tile the file
      const plain = parts.filter((p) => p.variant.kind === 'plain').sort((x, y) => x.offset - y.offset);
      const chain = [];
      let at = 0;
      for (const p of plain) {
        if (p.offset !== at || chain.includes(p.b)) continue;
        chain.push(p.b);
        at += buffers[p.b].bytes.length;
      }
      if (chain.length >= 2 && at === n) {
        let off = 0;
        job.groups.push({
          a, members: chain,
          text: `${buffers[a].name} = ${chain.map((b) => buffers[b].name).join(' + ')}`,
          loads: chain.map((b) => {
            const l = { src: b, offset: off, from: 0, length: 0, skip: 0, group: 1, reverse: false };
            off += buffers[b].bytes.length;
            return l;
          }),
        });
      }
    }
  }

  function step(budget = 1 << 22) {
    if (job.done) return;
    const until = work + budget;
    while (k < tasks.length && work < until) {
      runTask(tasks[k]);
      work += tasks[k].w;
      k++;
    }
    if (k >= tasks.length) {
      groups();
      job.done = true;
      job.progress = 1;
    } else job.progress = work / total;
  }

  if (!buffers.length) step();
  return job;
}
