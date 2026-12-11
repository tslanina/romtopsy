// Common headerless formats (D113): LZSS as in Haruhiko Okumura's LZSS.C (used by many PC and console games)
// and PackBits (Apple run length coding). Neither has a header or an end mark, so the unpacked size (or the
// packed length) is a parameter; without one they run to the end of the data. No DOM.
//
// LZSS: 4 KB ring buffer filled with `fill` (0x20 in LZSS.C), writing from 0xFEE; flag bytes LSB first,
//   1 = literal byte, 0 = two bytes: position = b0 | (b1 & 0xF0) << 4 in the ring, length (b1 & 15) + 3.
// PackBits: a signed byte n: 0..127 = n + 1 literal bytes, -127..-1 = the next byte 1 - n times, -128 = nothing.

import { run, Corrupt } from './stream.js';

export const GENERIC_MAX = 16 << 20;

const bounds = (d, s, opts) => {
  const end = opts.packed ? Math.min(d.length, s + opts.packed) : d.length;
  const size = opts.size || 0;
  if (size > (opts.limit ?? GENERIC_MAX)) throw new Corrupt(`${size} bytes, more than allowed`);
  return { end, size };
};

export function lzss(d, s, opts = {}) {
  return run(opts.limit ?? GENERIC_MAX, opts.track, (out) => {
    const { end, size } = bounds(d, s, opts);
    const ring = new Uint8Array(4096).fill(opts.fill ?? 0x20);
    let r = 0xfee;
    let p = s;
    const full = () => size && out.o >= size;
    while (p < end && !full()) {
      const flags = d[p++];
      for (let k = 0; k < 8 && p < end && !full(); k++) {
        out.at = p;
        if (flags & (1 << k)) {
          const v = d[p++];
          out.put(v);
          ring[r] = v;
          r = (r + 1) & 4095;
        } else {
          if (p + 1 >= end) {
            p = end;
            break;
          }
          const b0 = d[p];
          const b1 = d[p + 1];
          p += 2;
          const at = b0 | ((b1 & 0xf0) << 4);
          const len = (b1 & 15) + 3;
          for (let j = 0; j < len && !full(); j++) {
            const v = ring[(at + j) & 4095];
            out.put(v);
            ring[r] = v;
            r = (r + 1) & 4095;
          }
        }
      }
    }
    if (size && out.o < size) return { end: p, ok: false, error: `the data ends after ${out.o} of ${size} bytes` };
    return { end: p };
  }, opts.hint);
}

export function packBits(d, s, opts = {}) {
  return run(opts.limit ?? GENERIC_MAX, opts.track, (out) => {
    const { end, size } = bounds(d, s, opts);
    let p = s;
    const room = () => (size ? size - out.o : Infinity);
    while (p < end && room() > 0) {
      out.at = p;
      const n = d[p++];
      if (n < 128) {
        const len = Math.min(n + 1, room(), end - p);
        for (let k = 0; k < len; k++) out.put(d[p++]);
      } else if (n > 128) {
        if (p >= end) break;
        out.fill(d[p++], Math.min(257 - n, room()));
      }
    }
    if (size && out.o < size) return { end: p, ok: false, error: `the data ends after ${out.o} of ${size} bytes` };
    return { end: p };
  }, opts.hint);
}
