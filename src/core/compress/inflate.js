// Deflate (RFC 1951) with the zlib (RFC 1950) and gzip (RFC 1952) wrappers (D113). Synchronous, so the
// pipeline and the Ripper can use it like the other unpackers (DecompressionStream is asynchronous). No DOM.

import { run, byteAt, Corrupt } from './stream.js';

export const INFLATE_MAX = 64 << 20;

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
  4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** canonical code: counts per length and symbols in code order; an over-subscribed set is corrupt */
function code(lengths) {
  const count = new Uint16Array(16);
  for (const l of lengths) count[l]++;
  count[0] = 0;
  let left = 1;
  for (let l = 1; l < 16; l++) {
    left = left * 2 - count[l];
    if (left < 0) throw new Corrupt('an over-subscribed Huffman code');
  }
  const offs = new Uint16Array(16);
  for (let l = 1; l < 15; l++) offs[l + 1] = offs[l] + count[l];
  const sym = new Uint16Array(lengths.length);
  lengths.forEach((l, s) => { if (l) sym[offs[l]++] = s; });
  return { count, sym };
}

let FIXED = null;
function fixed() {
  if (!FIXED) {
    const l = new Array(288);
    for (let s = 0; s < 288; s++) l[s] = s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8;
    FIXED = { lit: code(l), dist: code(new Array(30).fill(5)) };
  }
  return FIXED;
}

/** raw deflate from p into out; returns the offset after the last byte used */
function inflateBody(d, p, out) {
  const rd = byteAt(d, d.length);
  let buf = 0;
  let cnt = 0;
  const bits = (n) => {
    while (cnt < n) {
      buf |= rd(p++) << cnt;
      cnt += 8;
    }
    const v = buf & ((1 << n) - 1);
    buf >>>= n;
    cnt -= n;
    return v;
  };
  const decode = (h) => {
    let c = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l < 16; l++) {
      c |= bits(1);
      const n = h.count[l];
      if (c - n < first) return h.sym[index + (c - first)];
      index += n;
      first = (first + n) << 1;
      c <<= 1;
    }
    throw new Corrupt('a code not in the Huffman table');
  };
  let last;
  do {
    out.at = p;
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      buf = 0;
      cnt = 0;
      const len = rd(p) | (rd(p + 1) << 8);
      const nlen = rd(p + 2) | (rd(p + 3) << 8);
      p += 4;
      if (len !== (~nlen & 0xffff)) throw new Corrupt('a stored block with a wrong length check');
      for (let k = 0; k < len; k++) {
        out.at = p;
        out.put(rd(p++));
      }
      continue;
    }
    let lit;
    let dist;
    if (type === 1) ({ lit, dist } = fixed());
    else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      if (nlen > 286 || ndist > 30) throw new Corrupt('too many codes');
      const cl = new Array(19).fill(0);
      for (let k = 0; k < ncode; k++) cl[CLORDER[k]] = bits(3);
      const clc = code(cl);
      const lens = [];
      while (lens.length < nlen + ndist) {
        const sym = decode(clc);
        if (sym < 16) lens.push(sym);
        else {
          let v = 0;
          let rep;
          if (sym === 16) {
            if (!lens.length) throw new Corrupt('a repeat with no length before');
            v = lens[lens.length - 1];
            rep = 3 + bits(2);
          } else rep = sym === 17 ? 3 + bits(3) : 11 + bits(7);
          if (lens.length + rep > nlen + ndist) throw new Corrupt('too many code lengths');
          for (let k = 0; k < rep; k++) lens.push(v);
        }
      }
      if (!lens[256]) throw new Corrupt('no end-of-block code');
      lit = code(lens.slice(0, nlen));
      dist = code(lens.slice(nlen));
    } else throw new Corrupt('block type 3');
    for (;;) {
      out.at = p;
      const sym = decode(lit);
      if (sym < 256) out.put(sym);
      else if (sym === 256) break;
      else {
        const ls = sym - 257;
        if (ls >= 29) throw new Corrupt('a length code over 285');
        const len = LBASE[ls] + bits(LEXT[ls]);
        const ds = decode(dist);
        if (ds >= 30) throw new Corrupt('a distance code over 29');
        out.copy(DBASE[ds] + bits(DEXT[ds]), len);
      }
    }
  } while (!last);
  return p;
}

const CRC32 = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC32[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(b) {
  let a = 1;
  let c = 0;
  for (let i = 0; i < b.length;) {
    const n = Math.min(b.length, i + 5552);
    for (; i < n; i++) {
      a += b[i];
      c += a;
    }
    a %= 65521;
    c %= 65521;
  }
  return ((c << 16) | a) >>> 0;
}

export function inflateRaw(d, s, opts = {}) {
  return run(opts.limit ?? INFLATE_MAX, opts.track, (out) => ({ end: inflateBody(d, s, out) }), opts.hint);
}

/** zlib header at s (no preset dictionary) */
export const zlibHeader = (d, s) => s + 2 <= d.length && (d[s] & 0x0f) === 8 && d[s] >> 4 <= 7
  && ((d[s] << 8) | d[s + 1]) % 31 === 0 && !(d[s + 1] & 0x20);

export function zlib(d, s, opts = {}) {
  return run(opts.limit ?? INFLATE_MAX, opts.track, (out) => {
    if (!zlibHeader(d, s)) throw new Corrupt('no zlib header here');
    const p = inflateBody(d, s + 2, out);
    const rd = byteAt(d, d.length);
    const want = ((rd(p) << 24) | (rd(p + 1) << 16) | (rd(p + 2) << 8) | rd(p + 3)) >>> 0;
    const ok = adler32(out.b.subarray(0, out.o)) === want;
    return { end: p + 4, ok, error: ok ? undefined : 'Adler-32 check mismatch' };
  }, opts.hint);
}

export function gzip(d, s, opts = {}) {
  return run(opts.limit ?? INFLATE_MAX, opts.track, (out) => {
    const rd = byteAt(d, d.length);
    if (rd(s) !== 0x1f || rd(s + 1) !== 0x8b || rd(s + 2) !== 8) throw new Corrupt('no gzip header here');
    const flg = rd(s + 3);
    let p = s + 10;
    let name = '';
    if (flg & 4) p += 2 + (rd(p) | (rd(p + 1) << 8));
    if (flg & 8) {
      while (rd(p)) name += String.fromCharCode(d[p++]);
      p++;
    }
    if (flg & 16) while (rd(p++));
    if (flg & 2) p += 2;
    p = inflateBody(d, p, out);
    const want = (rd(p) | (rd(p + 1) << 8) | (rd(p + 2) << 16) | (rd(p + 3) << 24)) >>> 0;
    const ok = crc32(out.b.subarray(0, out.o)) === want;
    return { end: p + 8, ok, error: ok ? undefined : 'CRC-32 check mismatch', info: name ? `name ${name.slice(0, 64)}` : undefined };
  }, opts.hint);
}
