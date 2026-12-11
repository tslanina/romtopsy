// Records (D155): an array of structures in the data — a start, a stride (bytes per record), a count and fields
// at offsets inside the record, each with a type (the element types of the Tables page, core/tabletypes.js, plus
// text of a fixed length in the current encoding and raw bytes). The guesses: the stride from how often a byte
// equals the byte one stride further, the fields from the columns of the records. Exports: a C struct, assembler
// data directives, CSV. No DOM.

import { TYPES, elemSize, sanitizeSpec, readElem, formatValue } from './tabletypes.js';

export const MAX_STRIDE = 65536;
export const MAX_COUNT = 1 << 20;
export const MAX_FIELDS = 256;
export const MAX_DEFS = 64;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

/** Field types: the table element types (but lo / hi and offsets, which need a whole table) + text + bytes. */
export const FIELD_TYPES = Object.freeze([...TYPES.filter(([id]) => id !== 'lohi' && id !== 'rel'), ['str', 'text'], ['bytes', 'bytes']]);
const FIELD_IDS = new Set(FIELD_TYPES.map(([id]) => id));

/** The size in bytes of a field (an array field: n elements, D168). */
export const fieldSize = (f) => (f.type === 'str' || f.type === 'bytes' ? f.len : elemSize(f) * (f.n ?? 1));
/** The number of elements of a field: n for an array field (D168), else 1. */
export const fieldCount = (f) => (f.type === 'str' || f.type === 'bytes' ? 1 : f.n ?? 1);
export const MAX_ARRAY = 4096;

/** A field from saved params, or null. */
export function sanitizeField(f) {
  if (!f || typeof f !== 'object' || !FIELD_IDS.has(f.type)) return null;
  const off = Number.isInteger(f.off) && f.off >= 0 && f.off < MAX_STRIDE ? f.off : null;
  if (off === null) return null;
  const name = typeof f.name === 'string' && NAME_RE.test(f.name) ? f.name : `f${off.toString(16).toUpperCase().padStart(2, '0')}`;
  if (f.type === 'str' || f.type === 'bytes') {
    const len = Number.isInteger(f.len) && f.len >= 1 && f.len <= 4096 ? f.len : 1;
    return { name, off, type: f.type, len };
  }
  const s = sanitizeSpec(f);
  if (!s) return null;
  // D168: an array of n elements of the type (n > 1 only)
  const n = Number.isInteger(f.n) && f.n > 1 && f.n <= MAX_ARRAY ? f.n : 0;
  return n ? { name, off, ...s, n } : { name, off, ...s };
}

/** A record definition from saved params, or null. */
export function sanitizeDef(d) {
  if (!d || typeof d !== 'object') return null;
  const name = typeof d.name === 'string' && NAME_RE.test(d.name) ? d.name : 'record';
  const start = Number.isInteger(d.start) && d.start >= 0 && d.start < 2 ** 32 ? d.start : 0;
  const stride = Number.isInteger(d.stride) && d.stride >= 1 && d.stride <= MAX_STRIDE ? d.stride : 16;
  const count = Number.isInteger(d.count) && d.count >= 1 && d.count <= MAX_COUNT ? d.count : 16;
  const fields = (Array.isArray(d.fields) ? d.fields : []).map(sanitizeField).filter(Boolean).slice(0, MAX_FIELDS)
    .sort((a, b) => a.off - b.off);
  return { name, start, stride, count, fields };
}

/** A new definition at `start`: one field of raw bytes over the whole record. */
export const newDef = (name, start, stride, count) => ({ name, start, stride, count, fields: [{ name: 'data', off: 0, type: 'bytes', len: stride }] });

const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');

/**
 * Field f of the record at offset `rec`: { text, value (number | string | null), raw: bytes } or null past the
 * data. enc: the text encoding (core/encodings.js interface) for text fields.
 */
export function readField(data, rec, f, enc) {
  const at = rec + f.off;
  const size = fieldSize(f);
  if (at < 0 || at + size > data.length) return null;
  const raw = data.subarray(at, at + size);
  if (f.type === 'bytes') return { text: [...raw].map(hex2).join(' '), value: null, raw };
  if (f.type === 'str') {
    let s = '';
    if (enc) {
      const out = { len: 1, text: '', ok: true };
      for (let i = 0; i < raw.length;) {
        enc.next(raw, i, out);
        s += out.ok ? out.text : '·';
        i += Math.max(1, out.len);
      }
    } else for (const b of raw) s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·';
    return { text: s, value: s, raw };
  }
  if (fieldCount(f) > 1) { // D168: the elements, comma-separated; value: the list
    const w = elemSize(f);
    const vals = [];
    const texts = [];
    const int = Object.hasOwn(INT_W, f.type);
    for (let i = 0; i < f.n; i++) {
      const e = readElem(data, at, i, f, w);
      if (!e) return null;
      vals.push(e.value);
      // integers short (a list of "1 (0x0001)" is hard to read): decimal, unsigned from 256 on in hex
      texts.push(int ? (e.value < 256 || f.type.startsWith('s') ? String(e.value) : `0x${e.value.toString(16).toUpperCase()}`) : formatValue(e, f));
    }
    return { text: texts.join(', '), value: vals, raw, texts };
  }
  const e = readElem(data, at, 0, f, size);
  return e ? { text: formatValue(e, f), value: e.value, raw } : null;
}

// ---- guesses ----

/**
 * Strides that repeat in data[start, start + len): for each stride the share of bytes equal to the byte one
 * stride further. Returns { best, list: [{ stride, match }] (the highest first), base: the share two random bytes
 * of this data are equal } or null when the data is too uniform (fill) or too short.
 */
export function guessStride(data, start, len, maxStride = 512) {
  const m = strideMatches(data, start, len, maxStride);
  if (!m) return null;
  const { list, base } = m;
  if (!list.length) return null;
  const max = Math.max(...list.map((x) => x.match));
  if (max <= base * 1.15 + 0.02) return { best: null, list: [], base }; // nothing repeats more than chance
  const best = pickStride(list, base);
  list.sort((a, b) => b.match - a.match);
  return { best, list: list.slice(0, 8), base };
}

/**
 * The stride of a strideMatches list: the smallest one close to the best match (its multiples match as well, its
 * fractions do not); then a divisor of it that repeats well above chance on its own (D163: records that alternate,
 * x = 0, 1, 0, 1 in `coords`, match best every two records).
 */
function pickStride(list, base) {
  const max = Math.max(...list.map((x) => x.match));
  let best = list.find((x) => x.match >= max - (max - base) * 0.12).stride;
  const at = (s) => list[s - 2]?.match ?? 0;
  // again from the divisor taken (48 → 16 → 8: x of coords repeats every 2 records, y every 6)
  for (let again = true; again;) {
    again = false;
    for (let d = 3; d <= best / 2; d++) { // not 2: 16-bit words repeat their high bytes in any data of words
      if (best % d) continue;
      if (at(d) >= Math.max(base * 1.5, base + (at(best) - base) * 0.5)) { best = d; again = true; break; }
    }
  }
  return best;
}

/**
 * For each stride 2…maxStride (at most a third of the bytes) the share of the bytes of data[start, start + len)
 * equal to the byte one stride further, the most common byte (fill) left out: { list: [{ stride, match }] in
 * stride order, base: the share for two random bytes, fill } or null (too short, or all fill).
 */
export function strideMatches(data, start, len, maxStride = 512) {
  const end = Math.min(data.length, start + len);
  const n = end - start;
  if (n < 16) return null;
  const hist = new Float64Array(256);
  for (let i = start; i < end; i++) hist[data[i]]++;
  // the most common byte (fill, zeros between the values) does not count: sparse records would match any stride
  let fill = 0;
  for (let b = 1; b < 256; b++) if (hist[b] > hist[fill]) fill = b;
  const rest = n - hist[fill];
  if (rest < 16 || hist[fill] / n > 0.97) return null;
  let base = 0;
  for (let b = 0; b < 256; b++) if (b !== fill) base += (hist[b] / rest) ** 2;
  const top = Math.min(maxStride, Math.floor(n / 3));
  const list = [];
  for (let s = 2; s <= top; s++) {
    let eq = 0;
    let all = 0;
    for (let i = start; i + s < end; i++) {
      const v = data[i];
      if (v === fill) continue;
      all++;
      if (v === data[i + s]) eq++;
    }
    list.push({ stride: s, match: all ? eq / all : 0 });
  }
  return { list, base, fill };
}

/**
 * D163: the stride of a table whose fields reach past the stride the code gives (the index is scaled somewhere
 * the search does not see: `tabspecial`, pairs of u16 read with a stride of 2): the multiple of `unit` of at
 * least `min` bytes that repeats best in the data, or `min` when nothing does.
 */
export function strideFromData(data, start, len, unit, min) {
  const m = strideMatches(data, start, Math.max(len, min * 4), Math.max(min * 8, 64));
  if (!m) return min;
  const ok = m.list.filter((x) => x.stride >= min && x.stride % unit === 0);
  if (!ok.length) return min;
  const max = Math.max(...ok.map((x) => x.match));
  if (max <= m.base * 1.15 + 0.02) return min;
  // as pickStride: the smallest near the best, then a divisor that repeats well on its own
  let best = ok.find((x) => x.match >= max - (max - m.base) * 0.12);
  for (let again = true; again;) {
    again = false;
    for (const x of ok) {
      if (x.stride >= best.stride) break;
      if (best.stride % x.stride === 0 && x.match >= Math.max(m.base * 1.5, m.base + (best.match - m.base) * 0.5)) { best = x; again = true; break; }
    }
  }
  return best.stride;
}

// ---- candidates (D163) ----

const SCAN_WINDOW = 512;     // bytes per window of the data scan
const SCAN_STEP = 256;
const SCAN_MAX_STRIDE = 128; // records up to this long (a third of a window)
const MAX_CANDIDATES = 300;
const CODE_BIT = 2;          // flow flags: a byte of a traced instruction (analysis/flow.js F_CODE)

/** The fields of a guess that hold values (not constant padding). */
const valueFields = (fields) => fields.filter((f) => !(f.type === 'bytes' && f.name.startsWith('pad'))).length;

/**
 * How unlike each other the columns of the records are, 0…1: records mix columns that hardly change (a type, a
 * flag, the high byte of a coordinate) with ones that do; pictures, sound and tile maps have columns alike.
 */
function columnContrast(data, start, stride, count) {
  const n = Math.min(count, 256);
  const share = [];
  for (let c = 0; c < stride; c++) {
    const seen = new Set();
    for (let r = 0; r < n; r++) seen.add(data[start + r * stride + c]);
    share.push((seen.size - 1) / Math.max(1, Math.min(n, 256) - 1));
  }
  const mean = share.reduce((a, b) => a + b, 0) / stride;
  return Math.min(1, 2 * Math.sqrt(share.reduce((a, b) => a + (b - mean) ** 2, 0) / stride));
}

/** A data region where the bytes repeat every `s`: where the repetition starts and ends, around [a, b). */
function regionExtent(data, a, b, s, fill, thr) {
  const lo = Math.max(0, a - SCAN_STEP);
  const hi = Math.min(data.length - s, b + SCAN_STEP);
  // matches in a sliding block of four records (fill left out: zero padding repeats everywhere); one record is
  // too short: a chance match in the noise around would pass
  const blk = Math.max(4 * s, 32);
  if (hi - lo < blk + s) return null;
  const eq = new Uint8Array(hi - lo);
  const val = new Uint8Array(hi - lo);
  for (let i = lo; i < hi; i++) {
    if (data[i] === fill && data[i + s] === fill) continue;
    val[i - lo] = 1;
    if (data[i] === data[i + s]) eq[i - lo] = 1;
  }
  let e = 0;
  let v = 0;
  let first = -1;
  let last = -1;
  for (let i = 0; i < hi - lo; i++) {
    e += eq[i];
    v += val[i];
    if (i >= blk) { e -= eq[i - blk]; v -= val[i - blk]; }
    if (i < blk - 1) continue;
    const at = lo + i - blk + 1; // the block [at, at + blk)
    if (v >= blk / 4 && e / v >= thr) { if (first < 0) first = at; last = at; } else if (first >= 0 && at > b) break;
  }
  if (first < 0) return null;
  // the block passes once about half of it is in the records: they start up to half a block later
  return { start: first + (blk >> 1), end: Math.min(data.length, last + (blk >> 1) + s), span: blk >> 1 };
}

/**
 * How alike the records at a and b (stride s) are: the share of equal bytes, equal zeros counting a quarter
 * (zeros are structure, the high bytes of small numbers, but also the padding around the records).
 */
function recordSim(data, a, b, s) {
  if (a < 0 || b < 0 || a + s > data.length || b + s > data.length) return 0;
  let eq = 0;
  for (let k = 0; k < s; k++) if (data[a + k] === data[b + k]) eq += data[a + k] ? 1 : 0.25;
  return eq / s;
}

/**
 * Where an array of records of stride s near [from, to) starts and how many records it has: the start (aligned
 * as its fields would be) where a record is like the next one and unlike the bytes before it; then records
 * while each is like one of the two before it. starts: the starts to try (default: `from` ± span, one record).
 */
export function refineRecords(data, from, to, s, starts = null, span = s) {
  const align = s % 4 === 0 ? 4 : s % 2 === 0 ? 2 : 1;
  const n0 = Math.max(2, Math.floor((to - from) / s));
  let mu = 0;
  for (let r = 0; r + 1 < n0; r++) mu += recordSim(data, from + r * s, from + (r + 1) * s, s);
  mu /= Math.max(1, n0 - 1);
  const tries = starts ?? [];
  if (!starts) for (let st = Math.ceil((from - span) / align) * align; st <= from + span; st += align) if (st >= 0) tries.push(st);
  let start = -1;
  let best = -Infinity;
  for (const st of tries) {
    // like the next records, and the record before it unlike them (two of each: one pair is too noisy)
    const inside = (recordSim(data, st, st + s, s) + recordSim(data, st + s, st + 2 * s, s)) / 2;
    const before = st >= s ? (recordSim(data, st - s, st, s) + recordSim(data, st - s, st + s, s)) / 2 : 0;
    const v = inside - before;
    // given starts: the first (where the code reads) unless another is clearly better
    if (starts && start >= 0 ? v > best + 0.1 && v >= 0.15 : v > best + 1e-9) { best = v; start = st; }
  }
  if (start < 0) return null;
  const limit = Math.max(to + s, start + 2 * s);
  let count = 1;
  for (let r = 1; start + (r + 1) * s <= Math.min(data.length, limit); r++) {
    const at = start + r * s;
    const like = Math.max(recordSim(data, at, at - s, s), r >= 2 ? recordSim(data, at, at - 2 * s, s) : 0);
    if (like < mu / 3) break;
    count = r + 1;
  }
  return { start, count };
}

/**
 * D163 / D167: a table the code reads as records (fields, or elements further apart than they are wide) as an
 * array of records: { start, stride, count, note }. The stride is the code's, or from the data when the fields
 * reach past it (the index scaled where the search does not see); the start may be a little before the first
 * field the code reads (a field never read by index); the count is the code's (records unlike each other would
 * end a count from the data early). t: a table of analysis/tables.js ({ off, width, stride, count, fields }).
 */
export function tableRecords(data, t) {
  const w = t.width;
  const len = t.count * t.stride;
  const lastField = t.fields ? t.fields[t.fields.length - 1] + w : w;
  let stride = Math.max(t.stride, w);
  let note = '';
  if (lastField > stride) {
    const min = Math.ceil(lastField / t.stride) * t.stride;
    stride = strideFromData(data, t.off, len, t.stride, min);
    note = 'stride from the data';
  }
  const starts = [];
  const align = stride % 4 === 0 ? 4 : stride % 2 === 0 ? 2 : 1;
  for (let st = t.off; st > t.off - stride && st >= 0; st -= align) starts.push(st);
  const ref = refineRecords(data, t.off, t.off + len, stride, starts); // t.off first: it wins a tie
  const start = ref ? ref.start : t.off;
  const count = note ? Math.floor(len / stride) : t.count;
  if (start !== t.off) note = [note, `starts ${t.off - start} bytes before the first field read`].filter(Boolean).join('; ');
  return { start, stride, count, note };
}

/**
 * D163: places in the data that look like arrays of records, for the Records page. opts.tables: the tables the
 * code reads (analysis/tables.js): the ones it reads as records (fields, or elements further apart than their
 * size) are candidates as they are; a table read element by element is one when its data repeats every few
 * elements. opts.code: the flow flags, so the scan skips the traced code. The rest of the data is scanned in
 * windows for a stride that repeats more than chance and columns unlike each other.
 * A job: step(windows) → true when done; progress (0…1); result: [{ start, stride, count, score, from: 'code' |
 * 'data', table (its offset) }], code first, then by score.
 */
export function recordCandidatesJob(data, { tables = [], code = null } = {}) {
  const out = [];
  const taken = []; // [start, end) of the candidates so far
  const overlaps = (a, b) => taken.some(([x, y]) => a < y && b > x);
  const add = (c) => { out.push(c); taken.push([c.start, c.start + c.stride * c.count]); };

  // ---- the tables the code reads ----
  for (const t of tables) {
    if (t.part || t.pair || t.kind === 'text' || t.count < 2) continue;
    const w = t.width;
    const len = t.count * t.stride;
    if (t.fields || t.stride > w) {
      const rec = tableRecords(data, t);
      if (rec.count < 2) continue;
      add({ ...rec, score: 2 + t.refs.length / 100, from: 'code', table: t.off });
      continue;
    }
    // read element by element: records when the data repeats every k elements much more than every element —
    // only with a count from the code (one up to what follows runs over other data: blokspeed, u32, over coords)
    if (len < 8 * w || t.weak) continue;
    const m = strideMatches(data, t.off, len, Math.min(SCAN_MAX_STRIDE, Math.floor(len / 3)));
    if (!m) continue;
    const at = (s) => m.list[s - 2]?.match ?? 0;
    let best = null;
    for (const x of m.list) if (x.stride > w && x.stride % w === 0 && (!best || x.match > best.match + 0.02)) best = x;
    if (!best || best.match < m.base * 1.5 + 0.15 || best.match < at(w) + 0.15) continue;
    add({ start: t.off, stride: best.stride, count: Math.floor(len / best.stride), score: 1 + best.match, from: 'code', table: t.off, note: `read as ${w}-byte elements; the data repeats every ${best.stride / w}` });
  }

  // ---- the data scan ----
  const wins = []; // { at, s, match, base, fill } of the windows with a stride
  let pos = 0;
  const job = {
    done: false,
    progress: 0,
    result: out,
    step(budget = 64) {
      for (let k = 0; k < budget && pos + 64 <= data.length; k++, pos += SCAN_STEP) {
        if (code) {
          let inCode = 0;
          const end = Math.min(data.length, pos + SCAN_WINDOW);
          for (let i = pos; i < end; i += 4) if (code[i] & CODE_BIT) inCode++;
          if (inCode * 4 > (end - pos) / 4) continue; // a quarter in traced code
        }
        const m = strideMatches(data, pos, SCAN_WINDOW, SCAN_MAX_STRIDE);
        if (!m || !m.list.length) continue;
        const max = Math.max(...m.list.map((x) => x.match));
        if (max < m.base * 1.5 + 0.12) continue;
        const s = pickStride(m.list, m.base);
        if (s < 3) continue; // words, not records
        wins.push({ at: pos, s, match: m.list[s - 2].match, base: m.base, fill: m.fill });
      }
      this.progress = Math.min(1, pos / Math.max(1, data.length));
      if (pos + 64 <= data.length) return false;
      finish();
      this.done = true;
      this.progress = 1;
      return true;
    },
  };

  function finish() {
    const found = [];
    for (let i = 0; i < wins.length;) {
      let j = i;
      while (j + 1 < wins.length && wins[j + 1].s === wins[i].s && wins[j + 1].at - wins[j].at <= SCAN_STEP) j++;
      const group = wins.slice(i, j + 1);
      i = j + 1;
      let s = group[0].s;
      let match = group.reduce((a, g) => a + g.match, 0) / group.length;
      let base = group.reduce((a, g) => a + g.base, 0) / group.length;
      const a0 = group[0].at;
      const b0 = group[group.length - 1].at + SCAN_WINDOW;
      let ext = regionExtent(data, a0, b0, s, group[0].fill, (match + base) / 2);
      if (!ext) continue;
      // the stride again over the region alone (a window mixes it with what is around it)
      const m = strideMatches(data, ext.start, ext.end - ext.start, Math.min(SCAN_MAX_STRIDE, s));
      if (m?.list.length && Math.max(...m.list.map((x) => x.match)) >= m.base * 1.5 + 0.12) {
        const s2 = pickStride(m.list, m.base);
        if (s2 >= 3 && s2 < s && s % s2 === 0) {
          const e2 = regionExtent(data, a0, b0, s2, m.fill, (m.list[s2 - 2].match + m.base) / 2);
          if (e2) { s = s2; ext = e2; match = m.list[s2 - 2].match; base = m.base; }
        }
      }
      const ref = refineRecords(data, ext.start, ext.end, s, null, Math.max(s, ext.span));
      if (!ref) continue;
      const { start, count } = ref;
      if (count < 6 || count * s < 48) continue;
      const contrast = columnContrast(data, start, s, count);
      if (contrast < 0.25) continue; // columns alike: a picture, a sound, a tile map
      if (valueFields(guessFields(data, start, s, Math.min(count, 1024))) < 2) continue; // one value repeated: an array
      found.push({ start, stride: s, count, score: (match - base) * contrast * Math.log2(count) * Math.min(1, (count * s) / 256)
        * (s >= 64 && (s & (s - 1)) === 0 ? 0.5 : 1), from: 'data' }); // 64, 128: the rows of a picture, more often
    }
    found.sort((a, b) => b.score - a.score);
    for (const c of found) {
      if (out.length >= MAX_CANDIDATES) break;
      // a candidate before it (from the code, or scoring higher) inside: the records end where it starts — shifted
      // so that they end there exactly (the start found from the data alone is ambiguous by a field or two)
      const s = c.stride;
      const end = c.start + c.count * s;
      const hit = taken.filter(([x, y]) => x < end && y > c.start).sort((p, q) => p[0] - q[0])[0];
      let { start, count } = c;
      if (hit) {
        if (hit[0] <= start) continue;
        const d = (hit[0] - start) % s;
        if (d && d <= s / 2) start += d;
        count = Math.floor((hit[0] - start) / s);
      }
      if (count >= 6) add({ ...c, start, count });
    }
    out.sort((a, b) => (a.from === b.from ? b.score - a.score : a.from === 'code' ? -1 : 1));
  }

  return job;
}

/**
 * Fields from the columns of `count` records: runs of printable text (3+ columns), 16-bit words where the high
 * byte changes much less than the low one (aligned, in the CPU's byte order), signed bytes around zero, constant
 * runs of 4+ bytes as raw bytes, bytes otherwise.
 */
export function guessFields(data, start, stride, count, be = false) {
  const n = Math.max(1, Math.min(count, Math.floor((data.length - start) / stride)));
  const col = (c) => {
    const v = new Uint8Array(n);
    for (let r = 0; r < n; r++) v[r] = data[start + r * stride + c] ?? 0;
    return v;
  };
  const cols = Array.from({ length: stride }, (_, c) => col(c));
  const distinct = cols.map((v) => new Set(v).size);
  const printable = cols.map((v) => v.every((b) => (b >= 0x20 && b < 0x7f) || b === 0) && v.some((b) => b !== 0));
  const letters = cols.map((v) => v.some((b) => (b | 0x20) >= 0x61 && (b | 0x20) <= 0x7a));
  const fields = [];
  const name = (p, off) => `${p}${off.toString(16).toUpperCase().padStart(2, '0')}`;
  const textLen = (c) => { // a run of printable columns with letters in it
    let t = c;
    let any = false;
    while (t < stride && printable[t]) { any ||= letters[t]; t++; }
    return any ? t - c : 0;
  };
  // a whole number of `bytes` at column c in each record (in the CPU's byte order)
  const valueAt = (c, r, bytes) => {
    let v = 0;
    for (let k = 0; k < bytes; k++) v = v * 256 + cols[c + (be ? k : bytes - 1 - k)][r];
    return v;
  };
  /**
   * D160: a 16-bit number sign- or zero-extended to `bytes` (the usual int / short fields of C: -1, 0, 32, 0x8000)
   * in every record, and not the same in all: 's' / 'u', else null.
   */
  const extended = (c, bytes) => {
    if (c % bytes || c + bytes > stride || stride % bytes) return null;
    const lowBytes = bytes === 4 ? 2 : 1;
    let neg = false;
    let first = null;
    let varied = false;
    let some = false;
    for (let r = 0; r < n; r++) {
      const v = valueAt(c, r, bytes);
      const top = 2 ** (8 * bytes);
      const s = v >= top / 2 ? v - top : v;
      const low = 2 ** (8 * lowBytes);
      if (!(s >= -low / 2 && s < low)) return null; // not a small number in a wide field
      if (s < 0) neg = true;
      if (s) some = true;
      if (first === null) first = s; else if (s !== first) varied = true;
    }
    if (varied) return neg ? 's' : 'u';
    // D168: a 16-bit word of one small value in every record (few records: a row of a grid) is still a word
    return bytes === 2 && some ? (neg ? 's' : 'u') : null;
  };
  for (let c = 0; c < stride;) {
    // text
    const tl = textLen(c);
    if (tl >= 3) { fields.push({ name: name('text', c), off: c, type: 'str', len: tl }); c += tl; continue; }
    // a 32-bit field holding small numbers (an int of C: 16, -4, 0x4000)
    const e32 = extended(c, 4);
    if (e32) { fields.push({ name: name('d', c), off: c, type: `${e32}32`, endian: be ? 'be' : 'le' }); c += 4; continue; }
    // constant run (up to where text starts)
    let k = c;
    while (k < stride && distinct[k] === 1 && textLen(k) < 3) k++;
    if (k - c >= 4) { fields.push({ name: name('pad', c), off: c, type: 'bytes', len: k - c }); c = k; continue; }
    // a word holding a small signed number (dx = -1, 0, 1)
    const e16 = extended(c, 2);
    if (e16) { fields.push({ name: name('w', c), off: c, type: `${e16}16`, endian: be ? 'be' : 'le' }); c += 2; continue; }
    // a word
    if (c % 2 === 0 && c + 1 < stride) {
      const lo = be ? c + 1 : c;
      const hi = be ? c : c + 1;
      if (distinct[lo] >= 6 && distinct[hi] < distinct[lo] && distinct[hi] <= Math.max(2, distinct[lo] / 4)) {
        const signed = cols[hi].some((b) => b === 0xff) && cols[hi].some((b) => b === 0) && cols[hi].every((b) => b === 0 || b === 0xff);
        fields.push({ name: name('w', c), off: c, type: signed ? 's16' : 'u16', endian: be ? 'be' : 'le' });
        c += 2;
        continue;
      }
    }
    const v = cols[c];
    const small = v.every((b) => b < 0x40 || b >= 0xc0);
    const signed = small && v.some((b) => b >= 0xc0) && v.some((b) => b > 0 && b < 0x40);
    fields.push({ name: name('b', c), off: c, type: signed ? 's8' : 'u8', endian: 'le' });
    c++;
  }
  return arraysOf(fields, data, start, stride, n);
}

const INT_W = { u8: 1, s8: 1, u16: 2, s16: 2, u32: 4, s32: 4 };

/**
 * D168: three or more fields in a row of one size whose columns hold values alike (the same kind of thing: a row of
 * a grid, directions to choose from) as one array field; fields of different meanings (x, y; an attribute and a
 * size) keep apart, their values differ.
 */
function arraysOf(fields, data, start, stride, n) {
  const value = (f, r) => {
    const w = INT_W[f.type];
    let v = 0;
    for (let k = 0; k < w; k++) v = v * 256 + data[start + r * stride + f.off + (f.endian === 'be' ? k : w - 1 - k)];
    return f.type.startsWith('s') && v >= 2 ** (8 * w - 1) ? v - 2 ** (8 * w) : v;
  };
  const cols = fields.map((f) => (INT_W[f.type] ? Array.from({ length: n }, (_, r) => value(f, r)) : null));
  // a column like the run so far: most of its values seen in the run already, and their ranges overlapping
  // (a pair of columns alone is too few values to tell: a row of directions split in two)
  const alike = (run, b) => {
    const sb = new Set(b);
    let seen = 0;
    for (const x of sb) if (run.set.has(x)) seen++;
    const bMin = Math.min(...b);
    const bMax = Math.max(...b);
    const lo = Math.max(run.min, bMin);
    const hi = Math.min(run.max, bMax);
    const span = Math.max(run.max, bMax) - Math.min(run.min, bMin) || 1;
    return seen / sb.size >= 0.5 && (hi - lo) / span >= 0.25; // coords: y 12…18 in x 0…29 is 0.2
  };
  const grow = (run, b) => { for (const x of b) run.set.add(x); run.min = Math.min(run.min, ...b); run.max = Math.max(run.max, ...b); };
  const out = [];
  for (let i = 0; i < fields.length;) {
    const f = fields[i];
    let j = i + 1;
    if (cols[i]) {
      const run = { set: new Set(cols[i]), min: Math.min(...cols[i]), max: Math.max(...cols[i]) };
      while (j < fields.length && cols[j] && INT_W[fields[j].type] === INT_W[f.type] && fields[j].endian === f.endian
        && fields[j].off === fields[j - 1].off + INT_W[f.type] && alike(run, cols[j])) { grow(run, cols[j]); j++; }
    }
    if (j - i >= 3) {
      const signed = fields.slice(i, j).some((x) => x.type.startsWith('s'));
      const w = INT_W[f.type];
      out.push({ name: `a${f.off.toString(16).toUpperCase().padStart(2, '0')}`, off: f.off, type: `${signed ? 's' : 'u'}${w * 8}`, endian: f.endian, n: j - i });
      i = j;
    } else { out.push(f); i++; }
  }
  return out;
}

// ---- the code that reads the fields (D168) ----

/**
 * The reads of the traced code in the records of a layout: the tables of the Tables search (analysis/tables.js,
 * the fields of a record read by separate code included) that start inside the records and step by the stride (or
 * a multiple of it). { byField: [[{ from, width, signed, float, at (offset in the record), elem (index in an array
 * field) }]] per field, outside: reads of bytes no field covers, other: reads of the records with another step
 * (an element at a time: { from, width, stride }) }.
 */
export function fieldReaders(def, tables) {
  const byField = def.fields.map(() => []);
  const outside = [];
  const other = [];
  const end = def.start + def.count * def.stride;
  const seen = new Set();
  for (const t of tables) {
    if (t.off < def.start || t.off >= end) continue;
    const at = (t.off - def.start) % def.stride;
    for (const r of t.refs) {
      const key = `${r.from}/${t.off}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const step = r.stride ?? t.stride;
      if (step % def.stride) { if (other.length < 64) other.push({ from: r.from, width: r.width, stride: step }); continue; }
      const read = { from: r.from, width: r.width, signed: !!r.signed, float: !!r.float, at };
      const i = def.fields.findIndex((f) => at >= f.off && at < f.off + fieldSize(f));
      if (i < 0) { outside.push(read); continue; }
      const f = def.fields[i];
      if (fieldCount(f) > 1) read.elem = Math.floor((at - f.off) / elemSize(f));
      byField[i].push(read);
    }
  }
  for (const list of byField) list.sort((a, b) => a.from - b.from);
  return { byField, outside, other };
}

/**
 * The type the reads of a field suggest when it differs from the field's: all of them as wide as its elements and
 * one of them signed (ldrsh, ldsb, ext.w) where the field is unsigned: 's16' …, else null. (An unsigned read says
 * little: code often loads a halfword without sign and uses it as signed.)
 */
export function typeFromReads(f, reads) {
  if (!reads.length || !INT_W[f.type] || f.type.startsWith('s')) return null;
  const w = elemSize(f);
  if (!reads.every((r) => r.width === w && !r.float)) return null;
  return reads.some((r) => r.signed) ? `s${w * 8}` : null;
}

// ---- exports ----

const C_INT = { u8: 'uint8_t', s8: 'int8_t', u16: 'uint16_t', s16: 'int16_t', u32: 'uint32_t', s32: 'int32_t', f32: 'float', f64: 'double' };

/**
 * The members of the C struct of a definition, in order: { field } or { pad: [off, len] } for the bytes no field
 * covers; a field that overlaps the one before is { skip: field }.
 */
function cMembers(def) {
  const out = [];
  let pos = 0;
  for (const f of def.fields) {
    if (f.off < pos) { out.push({ skip: f }); continue; }
    if (f.off > pos) out.push({ pad: [pos, f.off - pos] });
    out.push({ field: f });
    pos = f.off + fieldSize(f);
  }
  if (pos < def.stride) out.push({ pad: [pos, def.stride - pos] });
  return out;
}
const padName = (off) => `pad_${off.toString(16).toUpperCase().padStart(2, '0')}`;
/** The C type name of a definition (D161): name_t. */
export const cTypeName = (def) => `${def.name}_t`;

/** The definition as a C struct: fields in order, gaps as padding, the byte order and fixed point in comments. */
export function cStruct(def, cpuBe = false) {
  const out = [`/* ${def.stride} bytes per record, ${def.count} records */`, `typedef struct {`];
  for (const m of cMembers(def)) {
    if (m.skip) { out.push(`    /* ${m.skip.name} at +0x${m.skip.off.toString(16).toUpperCase()} overlaps the field before */`); continue; }
    if (m.pad) { out.push(`    uint8_t ${padName(m.pad[0])}[${m.pad[1]}];`); continue; }
    const f = m.field;
    const size = fieldSize(f);
    const notes = [];
    let decl;
    const arr = fieldCount(f) > 1 ? `[${f.n}]` : ''; // D168
    const esize = elemSize(f);
    if (f.type === 'str') decl = `char ${f.name}[${f.len}];`;
    else if (f.type === 'bytes' || f.type === 'hex') decl = `uint8_t ${f.name}[${size}];`;
    else if (f.type === 'fixed' || f.type === 'ptr' || f.type === 'bcd') {
      const bits = esize * 8;
      decl = `${f.type === 'fixed' && f.signed ? 'int' : 'uint'}${bits}_t ${f.name}${arr};`;
      notes.push(f.type === 'fixed' ? `fixed ${f.signed ? 's' : 'u'}${bits - f.frac}.${f.frac}` : f.type === 'ptr' ? 'address' : 'BCD');
    } else decl = `${C_INT[f.type]} ${f.name}${arr};`;
    if (esize > 1 && f.type !== 'str' && f.type !== 'bytes' && f.type !== 'hex' && (f.endian === 'be') !== cpuBe) notes.push(f.endian === 'be' ? 'big-endian' : 'little-endian');
    out.push(`    ${decl}${notes.length ? ` /* ${notes.join(', ')} */` : ''}`);
  }
  out.push(`} ${cTypeName(def)};`);
  return out.join('\n');
}

const hexC = (v, digits) => `0x${v.toString(16).toUpperCase().padStart(digits, '0')}`;
/** A C string literal of the bytes (printable ASCII as it is, the rest as octal escapes). */
function cString(raw) {
  let s = '"';
  for (const b of raw) {
    if (b === 0x22 || b === 0x5c) s += `\\${String.fromCharCode(b)}`;
    else if (b >= 0x20 && b < 0x7f) s += String.fromCharCode(b);
    else s += `\\${b.toString(8).padStart(3, '0')}`;
  }
  return `${s}"`;
}
/** The elements of an array field as C values (D168). */
function cElems(data, rec, f, enc) {
  const w = elemSize(f);
  const one = { ...f, n: undefined };
  return Array.from({ length: f.n }, (_, i) => cValue(data, rec, { ...one, off: f.off + i * w }, enc));
}

/** One field of a record as a C initializer value (an array field: { … }). */
function cValue(data, rec, f, enc) {
  const size = fieldSize(f);
  const at = rec + f.off;
  if (at < 0 || at + size > data.length) return '0';
  const raw = data.subarray(at, at + size);
  if (f.type === 'str') return cString(raw);
  if (f.type === 'bytes' || f.type === 'hex') return `{ ${[...raw].map((b) => hexC(b, 2)).join(', ')} }`;
  if (fieldCount(f) > 1) return `{ ${cElems(data, rec, f, enc).join(', ')} }`;
  const e = readField(data, rec, f, enc);
  if (f.type === 'f32' || f.type === 'f64') {
    if (!Number.isFinite(e.value)) return `0 /* ${e.value} */`;
    const t = String(e.value);
    return f.type === 'f32' ? `${t.includes('.') || t.includes('e') ? t : `${t}.0`}f` : (t.includes('.') || t.includes('e') ? t : `${t}.0`);
  }
  // the integer as stored (fixed point, addresses and BCD too: their meaning is in the struct's comments)
  let u = 0;
  for (let k = 0; k < Math.min(size, 4); k++) u = u * 256 + raw[f.endian === 'be' ? k : size - 1 - k];
  const signed = f.type === 's8' || f.type === 's16' || f.type === 's32' || (f.type === 'fixed' && f.signed);
  if (signed) {
    const bits = size * 8;
    const s = bits >= 32 ? u | 0 : (u << (32 - bits)) >> (32 - bits);
    return String(s);
  }
  if (f.type === 'ptr' || f.type === 'bcd' || f.type === 'fixed') return hexC(u, size * 2);
  return u < 256 ? String(u) : hexC(u, u > 0xffff ? size * 2 : 4);
}

/**
 * D161: the records as C source: the struct, then `const name_t name[count] = { { … }, … };`, one record a line
 * (its index and offset in a comment). { head: lines, rows: [{ r, text, lines }], tail: lines } with at most `max`
 * rows: text is the record on one line, lines the record a field a line (D167); offsetText(o) writes the offset of
 * a record.
 */
export function cSource(def, data, enc, { cpuBe = false, max = MAX_COUNT, offsetText = (o) => hexC(o, 1) } = {}) {
  const members = cMembers(def).filter((m) => !m.skip);
  const n = Math.min(def.count, max);
  const rows = [];
  const names = members.map((m) => (m.pad ? padName(m.pad[0]) : m.field.name));
  const width = Math.max(0, ...names.map((x) => x.length));
  for (let r = 0; r < n; r++) {
    const rec = def.start + r * def.stride;
    if (rec >= data.length) break;
    const vals = members.map((m) => (m.pad ? `{ ${[...data.subarray(rec + m.pad[0], rec + m.pad[0] + m.pad[1])].map((b) => hexC(b, 2)).join(', ')} }` : cValue(data, rec, m.field, enc)));
    // D167: also a field a line, with designated initializers (C99) and the meaning of stored numbers in comments
    const lines = [`    {   // [${r}] ${offsetText(rec)}`];
    const deep = [lines[0]]; // D168: and the arrays an element a line
    members.forEach((m, i) => {
      const f = m.field;
      let note = '';
      if (f && fieldCount(f) === 1 && (f.type === 'fixed' || f.type === 'bcd' || f.type === 'ptr')) note = readField(data, rec, f, enc)?.text ?? '';
      const line = `        .${names[i].padEnd(width)} = ${vals[i]},`;
      lines.push(note && note !== vals[i] ? `${line}  // ${note}` : line);
      if (f && fieldCount(f) > 1) {
        const r1 = readField(data, rec, f, enc);
        const el = cElems(data, rec, f, enc);
        const tw = Math.max(...el.map((x) => x.length));
        deep.push(`        .${names[i].padEnd(width)} = {`);
        el.forEach((x, k) => {
          const t = r1?.texts?.[k];
          const extra = (f.type === 'fixed' || f.type === 'bcd' || f.type === 'ptr') && t && t !== x ? `, ${t}` : '';
          deep.push(`            ${`${x},`.padEnd(tw + 1)}  // [${k}]${extra}`);
        });
        deep.push('        },');
      } else deep.push(lines[lines.length - 1]);
    });
    lines.push('    },');
    deep.push('    },');
    rows.push({ r, text: `    { ${vals.join(', ')} },  // [${r}] ${offsetText(rec)}`, lines, deep });
  }
  return {
    head: [...cStruct(def, cpuBe).split('\n'), '', `const ${cTypeName(def)} ${def.name}[${def.count}] = {`],
    rows,
    tail: [...(def.count > rows.length ? [`    /* … ${def.count - rows.length} more */`] : []), '};'],
  };
}

// data directives per CPU family: [1, 2, 4 bytes]
const DIRECTIVES = [
  [/^(68000)$/, ['dc.b', 'dc.w', 'dc.l']],
  [/^(arm|thumb|a64|mips|riscv|sh|tricore|v810|e132xs)/, ['.byte', '.hword', '.word']],
  [/./, ['db', 'dw', 'dd']],
];

/**
 * The records as assembler data: a label, then per record a comment line and one directive per field (whole
 * values in the CPU's byte order; other orders, text, raw bytes and gaps as bytes).
 */
export function asmSource(def, data, { cpuId, cpuBe, max = 4096 }) {
  const dirs = DIRECTIVES.find(([re]) => re.test(cpuId))[1];
  const hx = (v, d) => `0x${v.toString(16).toUpperCase().padStart(d, '0')}`;
  const out = [`${def.name}:`];
  const bytesLine = (at, len) => {
    const b = [...data.subarray(at, at + len)].map((x) => hx(x, 2));
    for (let i = 0; i < b.length; i += 16) out.push(`    ${dirs[0]} ${b.slice(i, i + 16).join(',')}`);
  };
  const n = Math.min(def.count, max);
  for (let r = 0; r < n; r++) {
    const rec = def.start + r * def.stride;
    if (rec + def.stride > data.length) break;
    out.push(`; [${r}]`);
    let pos = 0;
    for (const f of def.fields) {
      if (f.off < pos) continue;
      if (f.off > pos) bytesLine(rec + pos, f.off - pos);
      const size = fieldSize(f);
      const es = elemSize(f); // D168: an array field: one directive of its elements
      const whole = [1, 2, 4].includes(es) && !['str', 'bytes', 'hex'].includes(f.type) && (es === 1 || (f.endian === 'be') === cpuBe);
      if (whole) {
        const vs = [];
        for (let i = 0; i < fieldCount(f); i++) {
          let v = 0;
          for (let k = 0; k < es; k++) v = v * 256 + data[rec + f.off + i * es + (cpuBe ? k : es - 1 - k)];
          vs.push(hx(v, es * 2));
        }
        out.push(`    ${dirs[es === 1 ? 0 : es === 2 ? 1 : 2]} ${vs.join(',')} ; ${f.name}`);
      } else {
        const before = out.length;
        bytesLine(rec + f.off, size);
        out[before] += ` ; ${f.name}`;
      }
      pos = f.off + size;
    }
    if (pos < def.stride) bytesLine(rec + pos, def.stride - pos);
  }
  if (def.count > n) out.push(`; … ${def.count - n} more records`);
  return out.join('\n');
}

/** The records as CSV: index, offset, then each field (numbers plain, text quoted, bytes as hex). */
export function csv(def, data, enc, { offsetText = (o) => `0x${o.toString(16).toUpperCase()}`, max = MAX_COUNT } = {}) {
  const q = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  // D168: an array field is a column per element (name_0, name_1, …)
  const cols = def.fields.flatMap((f) => (fieldCount(f) > 1 ? Array.from({ length: f.n }, (_, i) => ({ f, i, name: `${f.name}_${i}` })) : [{ f, i: -1, name: f.name }]));
  const out = [['index', 'offset', ...cols.map((c) => c.name)].join(',')];
  const n = Math.min(def.count, max);
  for (let r = 0; r < n; r++) {
    const rec = def.start + r * def.stride;
    if (rec >= data.length) break;
    const cache = new Map();
    const cells = cols.map(({ f, i }) => {
      if (!cache.has(f)) cache.set(f, readField(data, rec, f, enc));
      const v = cache.get(f);
      if (!v) return '';
      if (i >= 0) return f.type === 'ptr' ? q(v.texts[i]) : String(v.value[i]);
      if (typeof v.value === 'number' && f.type !== 'ptr') return String(v.value);
      return q(v.text);
    });
    out.push([r, offsetText(rec), ...cells].join(','));
  }
  return out.join('\n');
}
