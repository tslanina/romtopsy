// Byte pattern search (D41, D42, D62): hex patterns with ?? wildcards, text patterns through an encoding,
// relative search; forward / backward, with wrap-around.
//
// A pattern is { length, single: Int16Array, sets: (Uint8Array|null)[], test?: (data, i) => boolean }:
// per position the one allowed byte (single[k] >= 0), or a 256-entry table of allowed bytes (sets[k]),
// or any byte (single[k] = -1, sets[k] = null). A pattern with `test` (relative search) matches through it.

/** @param {(Uint8Array|null)[]} allowed per position: 256 flags, or null = any byte */
function fromAllowed(allowed) {
  const single = new Int16Array(allowed.length).fill(-1);
  const sets = new Array(allowed.length).fill(null);
  allowed.forEach((a, k) => {
    if (!a) return;
    let count = 0;
    let last = -1;
    for (let b = 0; b < 256; b++) {
      if (a[b]) {
        count++;
        last = b;
      }
    }
    if (count === 1) single[k] = last;
    else if (count < 256) sets[k] = a;
  });
  return { length: allowed.length, single, sets };
}

/**
 * "A9 ?? 8D", "A9??8D", "0xA9 0x8D", "? 00": two hex digits or ?/?? per byte.
 * @returns {object|null} pattern, null when invalid or empty
 */
export function parseHexPattern(text) {
  const allowed = [];
  const one = (b) => {
    const a = new Uint8Array(256);
    a[b] = 1;
    return a;
  };
  for (let t of String(text).trim().split(/[\s,]+/)) {
    if (!t) continue;
    t = t.replace(/^0x/i, '');
    if (t === '?' || t === '??') {
      allowed.push(null);
      continue;
    }
    if (!/^(?:[0-9a-f]{2}|\?\?)+$/i.test(t)) return null;
    for (let i = 0; i < t.length; i += 2) {
      const pair = t.slice(i, i + 2);
      allowed.push(pair === '??' ? null : one(Number.parseInt(pair, 16)));
    }
  }
  return allowed.length ? fromAllowed(allowed) : null;
}

/**
 * Text pattern through an encoding. Each piece of the text is encoded by the longest substring the encoding
 * has (table entries can hold several characters); without matchCase the lower and upper case forms are
 * allowed too, at every byte position. Text the encoding cannot produce makes the pattern invalid.
 * @param {string} text
 * @param {{ encode(s: string): Uint8Array[]|null, maxTextLen: number }} enc
 * @param {boolean} matchCase
 */
export function textPattern(text, enc, matchCase) {
  const chars = [...String(text)];
  const allowed = [];
  let j = 0;
  while (j < chars.length) {
    let done = false;
    for (let L = Math.min(enc.maxTextLen ?? 1, chars.length - j); L >= 1 && !done; L--) {
      const s = chars.slice(j, j + L).join('');
      const exact = enc.encode(s);
      let alts = exact ? [...exact] : [];
      if (!matchCase) {
        for (const v of new Set([s.toLowerCase(), s.toUpperCase()])) {
          if (v !== s) alts.push(...(enc.encode(v) ?? []));
        }
      }
      if (!alts.length) continue;
      const len = alts[0].length;
      alts = alts.filter((a) => a.length === len);
      for (let k = 0; k < len; k++) {
        const a = new Uint8Array(256);
        for (const alt of alts) a[alt[k]] = 1;
        allowed.push(a);
      }
      j += L;
      done = true;
    }
    if (!done) return null;
  }
  return allowed.length ? fromAllowed(allowed) : null;
}

// ---- relative search (D62) ----

export const REL_UNITS = Object.freeze(['u8', 'u16le', 'u16be']);
export const REL_MIN_LETTERS = 4;

const READERS = {
  u8: (d, i) => d[i],
  u16le: (d, i) => d[i] | (d[i + 1] << 8),
  u16be: (d, i) => (d[i] << 8) | d[i + 1],
};

/**
 * Relative search: letters of the query keep their distances in the data (an unknown table where the
 * alphabet is contiguous). Upper and lower case are two alphabets with independent bases; other characters
 * match any value. Each base must leave room for the whole alphabet (A..Z within 0..max).
 * @param {string} query
 * @param {'u8'|'u16le'|'u16be'} unit
 * @returns {object|null} pattern with test(); null when the query has fewer than REL_MIN_LETTERS letters or
 *          no two different letters of one case
 */
export function relativePattern(query, unit = 'u8') {
  const read = READERS[unit];
  if (!read) return null;
  const size = unit === 'u8' ? 1 : 2;
  const max = size === 1 ? 0xff : 0xffff;
  const chars = [...String(query)];
  const letters = [];
  const others = [];
  chars.forEach((c, k) => {
    if (c >= 'A' && c <= 'Z') letters.push({ k, lower: false, v: c.charCodeAt(0) - 0x41 });
    else if (c >= 'a' && c <= 'z') letters.push({ k, lower: true, v: c.charCodeAt(0) - 0x61 });
    else others.push({ k, char: c });
  });
  if (letters.length < REL_MIN_LETTERS) return null;
  const distinct = (lower) => new Set(letters.filter((l) => l.lower === lower).map((l) => l.v)).size;
  if (distinct(false) < 2 && distinct(true) < 2) return null;
  const ks = Int32Array.from(letters, (l) => l.k * size);
  const vs = Int32Array.from(letters, (l) => l.v);
  const lw = Uint8Array.from(letters, (l) => (l.lower ? 1 : 0));
  const n = letters.length;
  function bases(data, i) {
    let upper = -1;
    let lower = -1;
    for (let m = 0; m < n; m++) {
      const x = read(data, i + ks[m]);
      const b = lw[m] ? lower : upper;
      if (b < 0) {
        const nb = x - vs[m];
        if (nb < 0 || nb + 25 > max) return null;
        if (lw[m]) lower = nb;
        else upper = nb;
      } else if (x !== b + vs[m]) {
        return null;
      }
    }
    return { upper, lower };
  }
  return {
    length: chars.length * size,
    single: new Int16Array(0),
    sets: [],
    unit,
    test: (data, i) => bases(data, i) !== null,
    /** Bases and the values under the other characters at a match. */
    hit(data, i) {
      const b = bases(data, i);
      if (!b) return null;
      return {
        upper: b.upper >= 0 ? b.upper : null,
        lower: b.lower >= 0 ? b.lower : null,
        others: others.map(({ k, char }) => ({ char, value: read(data, i + k * size) })),
      };
    },
  };
}

// ---- pointers to a place (D142) ----

export const PTR_SIZES = Object.freeze([2, 3, 4]);
export const PTR_ALIGNS = Object.freeze([1, 2, 4]);
export const BANK_SIZE = 0x4000; // the 16 KB window of Game Boy, MSX and NES cartridges

/** "1A2B", "0x1A2B", "$1A2B", "1A2B-1A40", "1A2B..1A40" -> { lo, hi } (offsets, inclusive), or null. */
export function parseRange(text) {
  const t = String(text).trim();
  if (!t) return null;
  const parts = t.split(/\s*(?:-|\.\.)\s*/);
  if (parts.length > 2) return null;
  const nums = parts.map((s) => {
    const h = s.replace(/^(0x|\$)/i, '');
    return /^[0-9a-f]+$/i.test(h) ? Number.parseInt(h, 16) : NaN;
  });
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  return { lo, hi };
}

/**
 * Pointers to the offsets lo..hi: a `size`-byte value in `endian` order at an offset divisible by `align`, equal
 * to base + offset (CPU address). banked: a 16-bit pointer through a 16 KB bank window at `base` — the value is
 * base + offset % 0x4000 (any bank), or the offset itself when it is in the first 16 KB (bank 0 of a Game Boy).
 */
export function pointerPattern({ lo, hi, size = 2, endian = 'le', align = 1, base = 0, banked = false }) {
  const read = size === 2 ? (endian === 'le' ? (d, i) => d[i] | (d[i + 1] << 8) : (d, i) => (d[i] << 8) | d[i + 1])
    : size === 3 ? (endian === 'le' ? (d, i) => d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) : (d, i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2])
      : endian === 'le' ? (d, i) => (d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0
        : (d, i) => ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
  const mask = size === 4 ? 0xffffffff : 2 ** (size * 8) - 1;
  let test;
  if (banked) {
    const all = hi - lo + 1 >= BANK_SIZE;
    const a = lo % BANK_SIZE;
    const b = hi % BANK_SIZE;
    const inLocal = (x) => all || (a <= b ? x >= a && x <= b : x >= a || x <= b);
    test = (d, i) => {
      if (i % align) return false;
      const v = read(d, i);
      if (v >= base && v < base + BANK_SIZE && inLocal(v - base)) return true;
      return v < BANK_SIZE && v >= lo && v <= hi; // bank 0 at 0x0000
    };
  } else {
    const vlo = base + lo;
    const vhi = base + hi;
    if (vlo > mask) return null; // the place cannot be addressed with this size
    test = (d, i) => {
      if (i % align) return false;
      const v = read(d, i);
      return v >= vlo && v <= vhi;
    };
  }
  return { length: size, single: new Int16Array(0), sets: [], test, pointer: true };
}

/** Number of matches in the whole data, stopping at `limit`. */
export function countMatches(data, p, limit = 100000) {
  let n = 0;
  for (let i = findForward(data, p, 0); i >= 0 && n < limit; i = findForward(data, p, i + 1)) n++;
  return n;
}

// ---- matching ----

function matchAt(data, p, i) {
  if (p.test) return p.test(data, i);
  const { single, sets } = p;
  for (let k = 0; k < p.length; k++) {
    const b = data[i + k];
    const s = single[k];
    if (s >= 0) {
      if (b !== s) return false;
    } else {
      const t = sets[k];
      if (t && !t[b]) return false;
    }
  }
  return true;
}

// A position with one allowed byte, usable with indexOf.
function anchorOf(p) {
  if (p.test) return -1;
  for (let k = 0; k < p.length; k++) if (p.single[k] >= 0) return k;
  return -1;
}

/** First match at i, from <= i, i + length <= to. -1 if none. */
export function findForward(data, p, from, to = data.length) {
  const len = p.length;
  const last = Math.min(to, data.length) - len;
  let i = Math.max(0, from);
  const a = anchorOf(p);
  if (a < 0) {
    for (; i <= last; i++) if (matchAt(data, p, i)) return i;
    return -1;
  }
  const ab = p.single[a];
  while (i <= last) {
    const j = data.indexOf(ab, i + a);
    if (j < 0) return -1;
    const s = j - a;
    if (s > last) return -1;
    if (matchAt(data, p, s)) return s;
    i = s + 1;
  }
  return -1;
}

/** Last match at i, low <= i <= from. -1 if none. */
export function findBackward(data, p, from, low = 0) {
  const len = p.length;
  let i = Math.min(from, data.length - len);
  const a = anchorOf(p);
  if (a < 0) {
    for (; i >= low; i--) if (matchAt(data, p, i)) return i;
    return -1;
  }
  const ab = p.single[a];
  while (i >= low) {
    const j = data.lastIndexOf(ab, i + a);
    if (j < 0) return -1;
    const s = j - a;
    if (s < low) return -1;
    if (matchAt(data, p, s)) return s;
    i = s - 1;
  }
  return -1;
}

/**
 * Search with wrap-around (D42): forward from `start` to the end, then from 0 to before `start`;
 * backward from `start` down to 0, then from the end down to after `start`.
 * @returns {{ index: number, wrapped: boolean }} index -1 when there is no match at all
 */
export function find(data, p, start, dir) {
  const len = p.length;
  if (dir >= 0) {
    const s = Math.max(0, start);
    const r = findForward(data, p, s);
    if (r >= 0) return { index: r, wrapped: false };
    const w = findForward(data, p, 0, Math.min(data.length, s - 1 + len));
    return { index: w, wrapped: w >= 0 };
  }
  const s = Math.min(start, data.length - len);
  const r = s >= 0 ? findBackward(data, p, s) : -1;
  if (r >= 0) return { index: r, wrapped: false };
  const w = findBackward(data, p, data.length - len, Math.max(0, s + 1));
  return { index: w, wrapped: w >= 0 };
}
