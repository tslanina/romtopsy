// Checksum finder (D156): which algorithm over which range of the data gives a value — typed in, or a word stored in
// the data (a header field). Sums of bytes / 16-bit words / 32-bit words and XORs come from prefix sums, so every
// range costs O(1); each also negated, inverted (~) and in the Game Boy header form −(sum + n). CRC-16 / CRC-32
// variants, Adler-32 and Fletcher-16 run over a few ranges only. Ranges: starts and ends where headers, banks and
// the field itself put them; a range that holds the field is also tried without the field's bytes (a checksum
// rarely covers itself). Every hit comes with the number of hits chance alone would give for its width.
// The automatic mode takes every aligned 16- and 32-bit word of the first 1 KB and the last 256 bytes as a stored
// value in both byte orders. No DOM; a job in slices.

const ADD_ALGOS = [ // [id, name, width (bits of the result), unit (bytes per element), be]
  ['sum8', 'sum of bytes', 8, 1, false],
  ['sum16', 'sum of bytes', 16, 1, false],
  ['sum32', 'sum of bytes', 32, 1, false],
  ['wsum16le', 'sum of 16-bit words LE', 16, 2, false],
  ['wsum16be', 'sum of 16-bit words BE', 16, 2, true],
  ['wsum32le', 'sum of 16-bit words LE', 32, 2, false],
  ['wsum32be', 'sum of 16-bit words BE', 32, 2, true],
  ['dsum32le', 'sum of 32-bit words LE', 32, 4, false],
  ['dsum32be', 'sum of 32-bit words BE', 32, 4, true],
];
const XOR_ALGOS = [
  ['xor8', 'XOR of bytes', 8, 1, false],
  ['xor16le', 'XOR of 16-bit words LE', 16, 2, false],
  ['xor16be', 'XOR of 16-bit words BE', 16, 2, true],
  ['xor32le', 'XOR of 32-bit words LE', 32, 4, false],
  ['xor32be', 'XOR of 32-bit words BE', 32, 4, true],
];
// forms of a sum / XOR as stored: the value, −value, ~value, −(value + number of bytes) (the Game Boy header)
const FORMS = [['', ''], ['neg', '−'], ['not', '~'], ['gb', '−(… + n)']];

const MASK = { 8: 0xff, 16: 0xffff, 32: 0xffffffff };
const u = (v, w) => (w === 32 ? v >>> 0 : v & MASK[w]);

// ---- CRCs (table driven, any width / polynomial / reflection) ----

const CRC_DEFS = [ // [id, name, width, poly, init, refin/refout, xorout]
  ['crc16arc', 'CRC-16/ARC', 16, 0x8005, 0, true, 0],
  ['crc16ccitt', 'CRC-16/CCITT-FALSE', 16, 0x1021, 0xffff, false, 0],
  ['crc16xmodem', 'CRC-16/XMODEM', 16, 0x1021, 0, false, 0],
  ['crc16kermit', 'CRC-16/KERMIT', 16, 0x1021, 0, true, 0],
  ['crc16modbus', 'CRC-16/MODBUS', 16, 0x8005, 0xffff, true, 0],
  ['crc16x25', 'CRC-16/X-25', 16, 0x1021, 0xffff, true, 0xffff],
  ['crc32', 'CRC-32', 32, 0x04c11db7, 0xffffffff, true, 0xffffffff],
  ['crc32bzip2', 'CRC-32/BZIP2', 32, 0x04c11db7, 0xffffffff, false, 0xffffffff],
  ['crc32mpeg2', 'CRC-32/MPEG-2', 32, 0x04c11db7, 0xffffffff, false, 0],
];
const reflect = (v, bits) => {
  let r = 0;
  for (let i = 0; i < bits; i++) if (v & (1 << i)) r |= 1 << (bits - 1 - i);
  return r >>> 0;
};
const crcTables = new Map();
function crcTable(def) {
  let t = crcTables.get(def[0]);
  if (t) return t;
  const [, , w, poly, , ref] = def;
  t = new Uint32Array(256);
  for (let b = 0; b < 256; b++) {
    if (ref) {
      let c = b;
      const rp = reflect(poly, w);
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ rp : c >>> 1;
      t[b] = c >>> 0;
    } else {
      let c = (b << (w - 8)) >>> 0;
      const top = w === 32 ? 0x80000000 : 1 << (w - 1);
      for (let k = 0; k < 8; k++) c = u(c & top ? (c << 1) ^ poly : c << 1, w);
      t[b] = c;
    }
  }
  crcTables.set(def[0], t);
  return t;
}
/** CRC of data[from, to) without data[skipA, skipB). */
export function crcOf(id, data, from, to, skipA = -1, skipB = -1) {
  const def = CRC_DEFS.find((d) => d[0] === id);
  const [, , w, , init, ref, xorout] = def;
  const t = crcTable(def);
  let c = init >>> 0;
  for (let i = from; i < to; i++) {
    if (i === skipA) { i = skipB - 1; continue; }
    const b = data[i];
    if (ref) c = (t[(c ^ b) & 0xff] ^ (c >>> 8)) >>> 0;
    else c = u((c << 8) ^ t[((c >>> (w - 8)) ^ b) & 0xff], w);
  }
  return u(c ^ xorout, w);
}
function adler32(data, from, to, skipA, skipB) {
  let a = 1;
  let b = 0;
  for (let i = from; i < to; i++) {
    if (i === skipA) { i = skipB - 1; continue; }
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}
function fletcher16(data, from, to, skipA, skipB) {
  let a = 0;
  let b = 0;
  for (let i = from; i < to; i++) {
    if (i === skipA) { i = skipB - 1; continue; }
    a = (a + data[i]) % 255;
    b = (b + a) % 255;
  }
  return (b << 8) | a;
}
const OTHER = [...CRC_DEFS.map((d) => [d[0], d[1], d[2], (data, f, t, a, b) => crcOf(d[0], data, f, t, a, b)]),
  ['adler32', 'Adler-32', 32, adler32], ['fletcher16', 'Fletcher-16', 16, fletcher16]];

/** Every algorithm: { id, name, width }. */
export const ALGORITHMS = Object.freeze([...ADD_ALGOS, ...XOR_ALGOS].flatMap(([id, name, w]) => FORMS.map(([f]) => ({ id: f ? `${id}-${f}` : id, name, width: w, form: f })))
  .concat(OTHER.map(([id, name, w]) => ({ id, name, width: w, form: '' }))));

// ---- prefix sums ----

function prefixes(data) {
  const n = data.length;
  const p = {
    b: new Uint32Array(n + 1), // bytes
    x: new Uint8Array(n + 1),
    wle: new Uint32Array((n >> 1) + 1), wbe: new Uint32Array((n >> 1) + 1), // 16-bit words at even offsets
    xle: new Uint16Array((n >> 1) + 1), xbe: new Uint16Array((n >> 1) + 1),
    dle: new Uint32Array((n >> 2) + 1), dbe: new Uint32Array((n >> 2) + 1), // 32-bit words at offsets 4k
    yle: new Uint32Array((n >> 2) + 1), ybe: new Uint32Array((n >> 2) + 1),
  };
  for (let i = 0; i < n; i++) { p.b[i + 1] = (p.b[i] + data[i]) >>> 0; p.x[i + 1] = p.x[i] ^ data[i]; }
  for (let k = 0; 2 * k + 1 < n; k++) {
    const le = data[2 * k] | (data[2 * k + 1] << 8);
    const be = (data[2 * k] << 8) | data[2 * k + 1];
    p.wle[k + 1] = (p.wle[k] + le) >>> 0;
    p.wbe[k + 1] = (p.wbe[k] + be) >>> 0;
    p.xle[k + 1] = p.xle[k] ^ le;
    p.xbe[k + 1] = p.xbe[k] ^ be;
  }
  for (let k = 0; 4 * k + 3 < n; k++) {
    const o = 4 * k;
    const le = (data[o] | (data[o + 1] << 8) | (data[o + 2] << 16) | (data[o + 3] << 24)) >>> 0;
    const be = ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3]) >>> 0;
    p.dle[k + 1] = (p.dle[k] + le) >>> 0;
    p.dbe[k + 1] = (p.dbe[k] + be) >>> 0;
    p.yle[k + 1] = (p.yle[k] ^ le) >>> 0;
    p.ybe[k + 1] = (p.ybe[k] ^ be) >>> 0;
  }
  return p;
}

/** The raw sum / XOR of [a, b) for an algorithm row, or null when the range does not fit its unit. */
function rawValue(p, row, xor, a, b) {
  const [, , w, unit, be] = row;
  if (a > b || (b - a) % unit || a % unit) return null;
  if (unit === 1) return xor ? p.x[b] ^ p.x[a] : u(p.b[b] - p.b[a], w);
  if (unit === 2) {
    const ka = a >> 1;
    const kb = b >> 1;
    if (xor) return be ? p.xbe[kb] ^ p.xbe[ka] : p.xle[kb] ^ p.xle[ka];
    return u((be ? p.wbe[kb] - p.wbe[ka] : p.wle[kb] - p.wle[ka]), w);
  }
  const ka = a >> 2;
  const kb = b >> 2;
  if (xor) return (be ? p.ybe[kb] ^ p.ybe[ka] : p.yle[kb] ^ p.yle[ka]) >>> 0;
  return (be ? p.dbe[kb] - p.dbe[ka] : p.dle[kb] - p.dle[ka]) >>> 0;
}

/** The value as stored in a form: '', 'neg', 'not', 'gb' (n = number of bytes). */
function formed(v, form, w, n) {
  if (form === 'neg') return u(-v, w);
  if (form === 'not') return u(~v, w);
  if (form === 'gb') return u(-v - n, w);
  return v;
}

// ---- ranges ----

const STARTS = [0, 0x10, 0x20, 0x40, 0x80, 0x100, 0x134, 0x150, 0x180, 0x200, 0x400, 0x800, 0x1000, 0x2000, 0x4000, 0x8000, 0x10000];

/**
 * Starts and ends to try for data of n bytes and a field [f, f + fw) (f < 0: none). natural: only ranges that end
 * at the end of the data or at the field (the automatic mode: fewer tests, fewer hits by chance).
 */
export function candidateRanges(n, f = -1, fw = 0, natural = false) {
  const starts = new Set(STARTS.filter((s) => s < n));
  const ends = new Set([n]);
  if (!natural) for (let p = 0x100; p < n; p *= 2) ends.add(p);
  if (f >= 0) {
    starts.add(f + fw);
    ends.add(f);
    for (const s of [0x100, 0x134, 0x150]) if (s < f) starts.add(s);
  }
  const out = [];
  for (const s of starts) for (const e of ends) if (e - s >= 4) out.push([s, e]);
  return out;
}

// ---- the search ----

/**
 * A search job. targets: [{ value, width, at?, be? }] — a typed value (at undefined) or the value stored at `at`
 * (width bits, byte order be). opts.auto: the targets are every aligned 16 / 32-bit word of the header areas (both
 * orders). step(budgetMs) -> done. result: { hits: [{ algo, name, form, width, start, end, skip: [a, b] | null,
 * value, target }], tests: { 8, 16, 32 }, chance: { 8, 16, 32 } } — tests = comparisons made, chance = the hits
 * expected from chance alone.
 */
export function createChecksumJob(data, targets, opts = {}) {
  const n = data.length;
  const job = { done: false, progress: 0, result: null };
  const p = prefixes(data);
  const hits = [];
  const tests = { 8: 0, 16: 0, 32: 0 };
  // targets by width: value -> [targets]
  const byWidth = { 8: new Map(), 16: new Map(), 32: new Map() };
  for (const t of targets) {
    const m = byWidth[t.width];
    if (!m) continue;
    const v = u(t.value, t.width);
    if (!m.has(v)) m.set(v, []);
    m.get(v).push(t);
  }
  const count = (w) => [...byWidth[w].values()].reduce((s, l) => s + l.length, 0);
  const nTargets = { 8: count(8), 16: count(16), 32: count(32) };
  // ranges: one shared set (no field), and per stored target the ranges around its field
  const fields = targets.filter((t) => t.at !== undefined);
  const fieldsByWidth = { 8: fields.filter((t) => t.width === 8), 16: fields.filter((t) => t.width === 16), 32: fields.filter((t) => t.width === 32) };
  const natural = !!opts.auto;
  const plain = candidateRanges(n, -1, 0, natural);
  const work = [];
  // additive / XOR over the shared ranges (every target at once), then the ranges of each field
  work.push({ kind: 'add', ranges: plain, targets: null });
  for (const t of fields) work.push({ kind: 'add', ranges: candidateRanges(n, t.at, t.width / 8, natural).filter(([s, e]) => !plain.some(([a, b]) => a === s && b === e)), targets: [t] });
  // the other algorithms: the whole data and from 0x100 / 0x200, without and around the field of a single target
  // (a CRC stored in the last bytes covers what is before it)
  const otherRanges = [[0, n], [0x100, n], [0x200, n], [0, n - 2], [0, n - 4]].filter(([s, e]) => s < e - 4);
  const single = fields.length === 1 ? fields[0] : null;
  if (!opts.auto || n <= 1 << 20) {
    for (const [id, name, w, fn] of OTHER) {
      if (!nTargets[w]) continue;
      for (const [s, e] of otherRanges) work.push({ kind: 'other', id, name, w, fn, s, e });
      if (single && single.width === w) {
        const f = single.at;
        const fe = f + w / 8;
        for (const [s, e] of [[0, f], [fe, n], ...otherRanges.filter(([s0]) => s0 <= f)]) {
          if (e - s >= 4) work.push({ kind: 'other', id, name, w, fn, s, e, skip: s <= f && e >= fe ? [f, fe] : null });
        }
      }
    }
  }
  let wi = 0;

  function runAdd(item) {
    const rows = [...ADD_ALGOS.map((r) => [r, false]), ...XOR_ALGOS.map((r) => [r, true])];
    for (const [row, xor] of rows) {
      const w = row[2];
      const only = item.targets ? item.targets.filter((t) => t.width === w) : null;
      const tcount = only ? only.length : nTargets[w];
      if (!tcount) continue;
      // the stored targets of this width: each may also be summed without its own bytes
      const own = (only ?? fieldsByWidth[w]);
      for (const [s, e] of item.ranges) {
        const v0 = rawValue(p, row, xor, s, e);
        if (v0 === null) continue;
        // the range as it is: every target of this width (or the item's own)
        const variants = [[v0, null, e - s, only]];
        // without the field's bytes, when the field lies inside the range (aligned to the unit): that target only
        for (const t of own) {
          const f = t.at;
          const fe = f + t.width / 8;
          if (f >= s && fe <= e && f % row[3] === 0 && (fe - f) % row[3] === 0) {
            const vf = rawValue(p, row, xor, f, fe);
            if (vf !== null) variants.push([xor ? v0 ^ vf : u(v0 - vf, w), [f, fe], e - s - (fe - f), [t]]);
          }
        }
        for (const [v, skip, len, allowed] of variants) {
          for (const [form, sym] of FORMS) {
            const val = formed(v, form, w, len);
            tests[w] += allowed ? allowed.length : tcount;
            const list = byWidth[w].get(val);
            if (!list) continue;
            for (const t of list) {
              if (allowed && !allowed.includes(t)) continue;
              hits.push({ algo: form ? `${row[0]}-${form}` : row[0], name: row[1], form: sym, width: w, start: s, end: e, skip, value: val, target: t });
            }
          }
        }
      }
    }
  }

  function runOther(item) {
    const skip = item.skip ?? null;
    const v = item.fn(data, item.s, item.e, skip ? skip[0] : -1, skip ? skip[1] : -1);
    tests[item.w] += single && item.skip !== undefined ? 1 : nTargets[item.w];
    const list = byWidth[item.w].get(v);
    if (!list) return;
    for (const t of list) {
      if (item.skip !== undefined && t !== single) continue;
      hits.push({ algo: item.id, name: item.name, form: '', width: item.w, start: item.s, end: item.e, skip, value: v, target: t });
    }
  }

  job.step = (budgetMs = 12) => {
    const t0 = performance.now();
    while (wi < work.length && performance.now() - t0 < budgetMs) {
      const item = work[wi++];
      if (item.kind === 'add') runAdd(item); else runOther(item);
    }
    job.progress = work.length ? wi / work.length : 1;
    if (wi >= work.length) finish();
    return job.done;
  };

  function finish() {
    const key = (h) => `${h.algo}/${h.start}/${h.end}/${h.skip?.join('-')}/${h.target.at}/${h.target.be}`;
    const seen = new Set();
    let uniq = hits.filter((h) => !seen.has(key(h)) && seen.add(key(h)));
    // degenerate: one algorithm over one range equal to several stored values (XOR of equal words, sums of
    // fill) — none of them is a checksum
    const tkey = (t) => (t.at === undefined ? `v${t.value}` : `${t.at}/${t.be}`);
    const perRange = new Map();
    for (const h of uniq) {
      const k = `${h.algo}/${h.start}/${h.end}/${h.skip ? 's' : ''}`;
      if (!perRange.has(k)) perRange.set(k, new Set());
      perRange.get(k).add(tkey(h.target));
    }
    uniq = uniq.filter((h) => perRange.get(`${h.algo}/${h.start}/${h.end}/${h.skip ? 's' : ''}`).size < 3);
    // shadows: the same value over a longer range that only adds zeros (they sum to nothing) — the longest one stays
    const zeros = (a, b) => a >= b || p.b[b] === p.b[a];
    const groups = new Map();
    for (const h of uniq) {
      const k = `${h.algo}/${tkey(h.target)}/${h.skip ? 's' : ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(h);
    }
    const shadow = new Set();
    for (const list of groups.values()) {
      list.sort((a, b) => (b.end - b.start) - (a.end - a.start));
      for (let i = 1; i < list.length; i++) {
        const h = list[i];
        if (list.slice(0, i).some((l) => !shadow.has(l) && l.start <= h.start && l.end >= h.end && zeros(l.start, h.start) && zeros(h.end, l.end))) shadow.add(h);
      }
    }
    uniq = uniq.filter((h) => !shadow.has(h));
    // the automatic mode: ranges of 256 bytes and more (short ones over a header are mostly chance)
    if (natural) uniq = uniq.filter((h) => h.end - h.start >= 256);
    // the most natural first: the range ends at the end of the data or at the field, skips the field or starts
    // right after it, starts at 0; then the widest value, plain forms, the longest ranges
    for (const h of uniq) {
      const f = h.target.at;
      const fe = f === undefined ? -1 : f + h.target.width / 8;
      h.score = (h.end === n || h.end === f ? 2 : 0) + (h.skip || h.start === fe ? 2 : 0) + (h.start === 0 ? 1 : 0);
    }
    uniq.sort((a, b) => b.score - a.score || b.width - a.width || (a.form ? 1 : 0) - (b.form ? 1 : 0) || (b.end - b.start) - (a.end - a.start));
    const chance = { 8: tests[8] / 256, 16: tests[16] / 65536, 32: tests[32] / 4294967296 };
    job.result = { hits: uniq.slice(0, 500), more: Math.max(0, uniq.length - 500), tests, chance };
    job.done = true;
  }

  return job;
}

/** Targets of the automatic mode: aligned 16-bit and 32-bit words of the first 1 KB and the last 256 bytes. */
export function headerTargets(data) {
  const out = [];
  const n = data.length;
  const add = (at) => {
    for (const w of [16, 32]) {
      const bytes = w / 8;
      if (at % bytes || at + bytes > n) continue;
      for (const be of [false, true]) {
        let v = 0;
        for (let k = 0; k < bytes; k++) v = v * 256 + data[at + (be ? k : bytes - 1 - k)];
        if (v === 0 || v === MASK[w]) continue; // fill says nothing
        out.push({ value: v, width: w, at, be });
      }
    }
  };
  for (let a = 0; a < Math.min(n, 0x400); a += 2) add(a);
  for (let a = Math.max(0x400, n - 0x100) & ~1; a < n; a += 2) add(a);
  return out;
}

/** The value stored at `at` (width bits, be) as a target. */
export function storedTarget(data, at, width, be) {
  const bytes = width / 8;
  if (at < 0 || at + bytes > data.length) return null;
  let v = 0;
  for (let k = 0; k < bytes; k++) v = v * 256 + data[at + (be ? k : bytes - 1 - k)];
  return { value: v >>> 0, width, at, be };
}
