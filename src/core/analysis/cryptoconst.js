// Constants of crypto, hash, checksum and compression algorithms in the data (D189), as findcrypt / signsrch
// look for them: the tables (AES S-boxes and T-tables, CRC tables, SHA / MD5 round constants, Blowfish's π,
// DES tables, inflate's tables) as bytes and as 16 / 32 / 64-bit words of either byte order, and the constants
// code loads as immediates (MD5 / SHA-1 initial values, SHA-1 / RIPEMD round constants, the TEA delta).
// The tables are computed from their definitions (GF(2^8), roots of primes, the digits of π, the CRC
// polynomials), not typed in.

import { job } from './stats.js';

// ---- the tables, from their definitions ----

const rotl8 = (x, s) => ((x << s) | (x >>> (8 - s))) & 0xff;
const xtime = (x) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
function gmul(a, b) {
  let r = 0;
  for (; b; b >>= 1, a = xtime(a)) if (b & 1) r ^= a;
  return r;
}

/** The AES S-box: the inverse in GF(2^8) (p · 3, q / 3 walk every non-zero element), then the affine map. */
export function aesSbox() {
  const s = new Uint8Array(256);
  let p = 1;
  let q = 1;
  do {
    p = p ^ xtime(p);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    s[p] = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63;
  } while (p !== 1);
  s[0] = 0x63;
  return s;
}

/** A table-driven CRC's table: 256 entries of `width` bits (int32 arithmetic, unsigned at the end). */
export function crcTable(width, poly, reflected) {
  const mask = width === 32 ? -1 : (1 << width) - 1;
  const top = width === 32 ? 0x80000000 | 0 : 1 << (width - 1);
  return Array.from({ length: 256 }, (_, n) => {
    let c;
    if (reflected) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ poly : c >>> 1;
    } else {
      c = n << (width - 8);
      for (let k = 0; k < 8; k++) c = (c & top ? (c << 1) ^ poly : c << 1) & mask;
    }
    return (c & mask) >>> 0;
  });
}

export const PRIMES = (() => {
  const out = [];
  for (let n = 2; out.length < 80; n++) if (out.every((p) => n % p)) out.push(n);
  return out;
})();
function iroot(n, k) { // floor(n ^ (1/k)) for a BigInt n
  // Newton from above (the float guess raised past its 53-bit error) falls straight to the floor
  let x = BigInt(Math.floor(Number(n) ** (1 / k) * (1 + 1e-9))) + 2n;
  const K = BigInt(k);
  for (;;) {
    const y = ((K - 1n) * x + n / x ** (K - 1n)) / K;
    if (y >= x) break;
    x = y;
  }
  while (x ** K > n) x--;
  while ((x + 1n) ** K <= n) x++;
  return x;
}
/** The first 64 bits of the fraction of the k-th root of p. */
export const frac64 = (p, k) => iroot(BigInt(p) << BigInt(64 * k), k) & ((1n << 64n) - 1n);

/** Hex digits of π after the point, as 32-bit words (Machin's formula in fixed point). */
export function piWords(count) {
  const bits = BigInt(32 * (count + 2));
  const one = 1n << bits;
  const atanInv = (x) => {
    const X = BigInt(x);
    let term = one / X;
    let sum = term;
    const x2 = X * X;
    for (let k = 1n; term; k++) {
      term /= x2;
      sum += (k & 1n ? -term : term) / (2n * k + 1n);
    }
    return sum;
  };
  const pi = 16n * atanInv(5) - 4n * atanInv(239);
  const frac = pi - 3n * one;
  return Array.from({ length: count }, (_, i) => Number((frac >> (bits - 32n * BigInt(i + 1))) & 0xffffffffn));
}

// ---- serialized forms ----

const bytesOf = (values, size, le) => {
  const out = new Uint8Array(values.length * size);
  values.forEach((v, i) => {
    let x = BigInt(v);
    for (let k = 0; k < size; k++) {
      const b = Number((x >> BigInt(8 * k)) & 0xffn);
      out[i * size + (le ? k : size - 1 - k)] = b;
    }
  });
  return out;
};
/** Forms of a table of `size`-byte values: bytes, or words little- and big-endian. */
function forms(values, size) {
  if (size === 1) return [{ form: 'bytes', bytes: Uint8Array.from(values) }];
  return [{ form: `${size * 8}-bit LE`, bytes: bytesOf(values, size, true) }, { form: `${size * 8}-bit BE`, bytes: bytesOf(values, size, false) }];
}
/** Forms of small numbers stored as bytes, 16-bit or 32-bit words. */
const smallForms = (values) => [...forms(values, 1), ...forms(values, 2), ...forms(values, 4)];

// ---- the signatures ----

const MIN_TABLE = 16; // bytes of a table that must match

let SIGS = null;
/**
 * @returns {{ tables: { algo, what, form, bytes: Uint8Array, min, entry, skip }[], consts: { algo, set, what, values: number[], need }[] }}
 *   skip: bytes of the table before the pattern (a CRC table's entry 0 is zero and not searched)
 */
export function signatures() {
  if (SIGS) return SIGS;
  const tables = [];
  const add = (algo, what, list, opts = {}) => {
    for (const f of list) tables.push({ algo, what, form: f.form, bytes: f.bytes, min: Math.min(f.bytes.length, opts.min ?? MIN_TABLE), skip: opts.skip ? opts.skip(f) : 0 });
  };
  // AES
  const S = aesSbox();
  const Si = new Uint8Array(256);
  for (let i = 0; i < 256; i++) Si[S[i]] = i;
  add('AES', 'S-box', forms([...S], 1), { min: 32 });
  add('AES', 'inverse S-box', forms([...Si], 1), { min: 32 });
  const rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
  // small numbers as words are common: tables of them must match whole
  add('AES', 'Rcon', [...forms(rcon, 1), ...forms(rcon, 4), ...forms(rcon.map((x) => x * 2 ** 24), 4)], { min: Infinity });
  const te = [...S].map((s) => ((xtime(s) << 24) | (s << 16) | (s << 8) | (xtime(s) ^ s)) >>> 0);
  const td = [...Si].map((s) => ((gmul(s, 14) << 24) | (gmul(s, 9) << 16) | (gmul(s, 13) << 8) | gmul(s, 11)) >>> 0);
  const rot = (v, r) => ((v >>> (8 * r)) | (v << (32 - 8 * r))) >>> 0;
  for (let r = 0; r < 4; r++) {
    add('AES', `T-table Te${r}`, forms(te.map((v) => rot(v, r)), 4), { min: 32 });
    add('AES', `T-table Td${r}`, forms(td.map((v) => rot(v, r)), 4), { min: 32 });
  }
  // CRC tables: entry 0 is zero, so the search starts at entry 1
  const crcs = [
    ['CRC-32', 'table (0xEDB88320, zip / Ethernet)', 32, 0xedb88320, true],
    ['CRC-32', 'table (0x04C11DB7, MSB first: MPEG-2, bzip2)', 32, 0x04c11db7, false],
    ['CRC-32C', 'table (0x82F63B78, Castagnoli: iSCSI, ext4)', 32, 0x82f63b78, true],
    ['CRC-16', 'table (0x1021, CCITT / XMODEM)', 16, 0x1021, false],
    ['CRC-16', 'table (0x8408, CCITT reflected: X.25, Kermit)', 16, 0x8408, true],
    ['CRC-16', 'table (0x8005, MSB first: BUYPASS)', 16, 0x8005, false],
    ['CRC-16', 'table (0xA001, IBM / ARC / Modbus)', 16, 0xa001, true],
    ['CRC-8', 'table (0x07, SMBus)', 8, 0x07, false],
    ['CRC-8', 'table (0x31, Dallas / Maxim 1-Wire, reflected 0x8C)', 8, 0x8c, true],
  ];
  for (const [algo, what, w, poly, refl] of crcs) {
    const t = crcTable(w, poly, refl).slice(1);
    add(algo, what, forms(t, w / 8), { min: Math.max(16, w / 2), skip: () => w / 8 });
    if (w === 16) add(algo, what, forms(t, 4), { min: 32, skip: () => 4 }); // a 16-bit CRC in an int table
  }
  // SHA-2
  const k256 = PRIMES.slice(0, 64).map((p) => Number(frac64(p, 3) >> 32n));
  const h256 = PRIMES.slice(0, 8).map((p) => Number(frac64(p, 2) >> 32n));
  const h224 = PRIMES.slice(8, 16).map((p) => Number(frac64(p, 2) & 0xffffffffn));
  const k512 = PRIMES.slice(0, 80).map((p) => frac64(p, 3));
  const h512 = PRIMES.slice(0, 8).map((p) => frac64(p, 2));
  const h384 = PRIMES.slice(8, 16).map((p) => frac64(p, 2));
  const pairs = (list) => list.flatMap((v) => [Number(v >> 32n), Number(v & 0xffffffffn)]);
  add('SHA-256', 'round constants K', forms(k256, 4), { min: 32 });
  add('SHA-256', 'initial hash', forms(h256, 4), { min: 32 });
  add('SHA-224', 'initial hash', forms(h224, 4), { min: 32 });
  add('SHA-512', 'round constants K', [...forms(k512, 8), ...forms(pairs(k512), 4).map((f) => ({ ...f, form: `${f.form} pairs` }))], { min: 32 });
  add('SHA-512', 'initial hash', [...forms(h512, 8), ...forms(pairs(h512), 4).map((f) => ({ ...f, form: `${f.form} pairs` }))], { min: 32 });
  add('SHA-384', 'initial hash', [...forms(h384, 8), ...forms(pairs(h384), 4).map((f) => ({ ...f, form: `${f.form} pairs` }))], { min: 32 });
  // MD5: T[i] = floor(|sin(i + 1)| · 2^32)
  const md5T = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
  add('MD5', 'sine table T', forms(md5T, 4), { min: 32 });
  // SHA-3 / Keccak round constants (an LFSR)
  const rc = [];
  let lfsr = 1;
  for (let r = 0; r < 24; r++) {
    let c = 0n;
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) c |= 1n << BigInt((1 << j) - 1);
      lfsr = lfsr & 0x80 ? ((lfsr << 1) ^ 0x71) & 0xff : (lfsr << 1) & 0xff;
    }
    rc.push(c);
  }
  add('SHA-3 / Keccak', 'round constants', [...forms(rc, 8), ...forms(rc.flatMap((v) => [Number(v & 0xffffffffn), Number(v >> 32n)]), 4).map((f) => ({ ...f, form: `${f.form} pairs (lo, hi)` }))], { min: 32 });
  // Blowfish: P-array and S-boxes are the hex digits of π
  const pi = piWords(18 + 64);
  add('Blowfish', 'P-array (π)', forms(pi.slice(0, 18), 4), { min: 32 });
  add('Blowfish', 'S-box 0 (π)', forms(pi.slice(18, 18 + 64), 4), { min: 32 });
  // DES
  const s1 = [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7];
  const ip = [58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4];
  const pc1 = [57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2];
  add('DES', 'S-box S1', smallForms(s1), { min: 16 });
  add('DES', 'initial permutation IP', [...smallForms(ip), ...forms(ip.map((x) => x - 1), 1).map((f) => ({ ...f, form: 'bytes, from 0' }))], { min: 16 });
  add('DES', 'permuted choice PC-1', [...smallForms(pc1), ...forms(pc1.map((x) => x - 1), 1).map((f) => ({ ...f, form: 'bytes, from 0' }))], { min: 16 });
  // inflate (deflate decoders): length and distance bases, the order of the code length codes
  add('Deflate / zlib', 'length base table', forms([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], 2).concat(forms([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59], 4)), { min: Infinity });
  add('Deflate / zlib', 'distance base table', forms([1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], 2).concat(forms([1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193], 4)), { min: Infinity });
  add('Deflate / zlib', 'code length order', smallForms([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]), { min: Infinity });
  // text
  const ascii = (s) => [{ form: 'ASCII', bytes: new TextEncoder().encode(s) }];
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  add('Base64', 'alphabet', ascii(`${b64}+/`), { min: 64 });
  add('Base64', 'alphabet (URL-safe)', ascii(`${b64}-_`), { min: 64 });
  add('ChaCha / Salsa20', 'constant "expand 32-byte k"', ascii('expand 32-byte k'), { min: 16 });
  add('ChaCha / Salsa20', 'constant "expand 16-byte k"', ascii('expand 16-byte k'), { min: 16 });

  // constants loaded by code: a set counts when `need` of its values are near each other
  const consts = [
    // without C3D2E1F0 (SHA-1 / RIPEMD-160 only) the values are also the hex digits 0123…EF packed as nibbles
    { algo: 'MD5 / SHA-1 / RIPEMD', set: 'init', what: 'initial values (67452301 EFCDAB89 98BADCFE 10325476 [C3D2E1F0])', values: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], need: 3,
      strongWith: 0xc3d2e1f0, weakNote: 'without C3D2E1F0: MD5 / MD4, or just the hex digits 0123…EF packed as nibbles' },
    { algo: 'SHA-1', set: 'k', what: 'round constants (5A827999 6ED9EBA1 8F1BBCDC CA62C1D6)', values: [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6], need: 2 },
    { algo: 'RIPEMD-160', set: 'k2', what: 'round constants (A953FD4E, 50A28BE6 5C4DD124 6D703EF3 7A6D76E9)', values: [0xa953fd4e, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9], need: 2 },
    { algo: 'SHA-256', set: 'h', what: 'initial hash as immediates (6A09E667 BB67AE85 …)', values: h256, need: 2 },
    { algo: 'MD5', set: 't', what: 'sine constants as immediates (D76AA478 E8C7B756 …)', values: md5T, need: 3 },
    { algo: 'TEA / XTEA', set: 'delta', what: 'delta 9E3779B9 (also golden-ratio hashing), 32 × delta C6EF3720, −delta 61C88647', values: [0x9e3779b9, 0xc6ef3720, 0x61c88647], need: 1 },
  ];
  SIGS = { tables, consts };
  return SIGS;
}

// ---- the search ----

const NEAR = 256; // bytes within which the constants of a set count together (a literal pool, a function)

/**
 * The signatures found in [a, b) of `data`.
 * @returns job → [{ algo, what, form, off, len, full, kind: 'table' | 'const' }], by offset
 */
export function cryptoJob(data, a = 0, b = data.length) {
  return job(function* scan() {
    const { tables, consts } = signatures();
    // the patterns by their first two bytes
    const byKey = new Map();
    const pats = [];
    for (const t of tables) pats.push({ ...t, kind: 'table' });
    for (const c of consts) {
      for (const v of c.values) {
        for (const le of [true, false]) {
          const bytes = bytesOf([v], 4, le);
          pats.push({ algo: c.algo, set: c.set, what: c.what, form: le ? '32-bit LE' : '32-bit BE', bytes, min: 4, skip: 0, kind: 'const', value: v });
        }
      }
    }
    for (const p of pats) {
      const k = (p.bytes[0] << 8) | p.bytes[1];
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(p);
    }
    const first = new Uint8Array(65536);
    for (const k of byKey.keys()) first[k] = 1;
    const hits = [];
    const constHits = [];
    for (let s = a; s < b - 1; s += 1 << 18) {
      const e = Math.min(b - 1, s + (1 << 18));
      for (let i = s; i < e; i++) {
        const k = (data[i] << 8) | data[i + 1];
        if (!first[k]) continue;
        for (const p of byKey.get(k)) {
          const L = p.bytes.length;
          let m = 2;
          while (m < L && i + m < b && data[i + m] === p.bytes[m]) m++;
          if (m < p.min) continue;
          if (p.kind === 'const') constHits.push({ p, off: i });
          else hits.push({ algo: p.algo, what: p.what, form: p.form, off: i - (p.skip && i - p.skip >= a ? p.skip : 0), len: m + (p.skip && i - p.skip >= a ? p.skip : 0), full: m === L, kind: 'table' });
        }
      }
      yield (e - a) / Math.max(1, b - a);
    }
    // a set of constants: `need` different values within NEAR bytes
    for (const c of consts) {
      const list = constHits.filter((h) => h.p.set === c.set).sort((x, y) => x.off - y.off);
      let i = 0;
      while (i < list.length) {
        let j = i;
        while (j + 1 < list.length && list[j + 1].off - list[i].off <= NEAR) j++;
        const group = list.slice(i, j + 1);
        const distinct = new Set(group.map((h) => h.p.value));
        if (distinct.size >= c.need) {
          const forms2 = [...new Set(group.map((h) => h.p.form))].join(', ');
          const weak = c.strongWith !== undefined && !distinct.has(c.strongWith);
          hits.push({ algo: c.algo, what: c.what, form: `${distinct.size} of ${c.values.length} as ${forms2}`, off: group[0].off, len: group[group.length - 1].off + 4 - group[0].off,
            full: distinct.size === c.values.length, kind: 'const', ...(weak ? { weak: true, note: c.weakNote } : {}), ...(c.need === 1 && distinct.size === 1 ? { weak: true, note: 'one 32-bit constant: a hint, not proof' } : {}) });
        }
        i = j + 1;
      }
    }
    // a longer match of the same table at the same place wins (a table in several forms, the T-table rotations)
    hits.sort((x, y) => x.off - y.off || y.len - x.len);
    const out = [];
    for (const h of hits) {
      if (out.some((o) => o.algo === h.algo && h.off >= o.off && h.off < o.off + o.len)) continue;
      out.push(h);
    }
    return out;
  });
}
