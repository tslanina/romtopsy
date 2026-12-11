// Game Boy Advance / Nintendo DS BIOS formats (D113), written from the BIOS description in GBATEK. No DOM.
//
// Every stream starts with a 32-bit little-endian header: bits 4-7 the type (1 LZ77, 2 Huffman, 3 run length),
// bits 0-3 a parameter (Huffman: 4 or 8 bit data), bits 8-31 the unpacked size. DS LZ11 with a size of 0 has
// the size in a second 32-bit word. Sources must be 4-byte aligned for the BIOS calls.
//
// LZ10 (0x10): flag bytes, MSB first; 0 = a literal byte, 1 = two bytes: length - 3 (high nibble), distance - 1
//   (12 bits).
// LZ11 (0x11, DS): like LZ10, the high nibble n of the first byte picks the length coding: n >= 2: length n + 1,
//   distance 12 bits; n = 0: length 8 bits + 0x11, distance 12 bits (3 bytes); n = 1: length 16 bits + 0x111,
//   distance 12 bits (4 bytes).
// RL (0x30): a flag byte; bit 7 set: the next byte (flag & 0x7F) + 3 times; else (flag & 0x7F) + 1 literal bytes.
// Huffman (0x24 / 0x28): tree size byte (size / 2 - 1), tree nodes from offset 5, then the bit stream in 32-bit
//   little-endian words, bit 31 first. A node: bits 0-5 offset, the children are at (node & ~1) + offset * 2 + 2
//   (+ 1); bit 7 / bit 6: child 0 / 1 is a data node. Data units fill the output from the low bits up.

import { run, byteAt, Corrupt } from './stream.js';

export const BIOS_MAX = 16 << 20;

/** { type, param, size, start } of the header at s, or null */
export function biosHeader(d, s) {
  if (s < 0 || s + 4 > d.length) return null;
  let size = d[s + 1] | (d[s + 2] << 8) | (d[s + 3] << 16);
  let start = s + 4;
  if (d[s] === 0x11 && size === 0) {
    if (s + 8 > d.length) return null;
    size = (d[s + 4] | (d[s + 5] << 8) | (d[s + 6] << 16) | (d[s + 7] << 24)) >>> 0;
    start = s + 8;
  }
  return { type: d[s] >> 4, param: d[s] & 15, size, start };
}

function sized(d, s, first, opts) {
  const h = biosHeader(d, s);
  if (!h || !first.includes(d[s])) throw new Corrupt('no header of this format here');
  if (!h.size) throw new Corrupt('the header says 0 bytes');
  if (h.size > (opts.limit ?? BIOS_MAX)) throw new Corrupt(`the header says ${h.size} bytes, more than allowed`);
  return h;
}

export function lz10(d, s, opts = {}) {
  return run(opts.limit ?? BIOS_MAX, opts.track, (out) => {
    const h = sized(d, s, [0x10], opts);
    const rd = byteAt(d, d.length);
    let p = h.start;
    const n = h.size;
    while (out.o < n) {
      const flags = rd(p++);
      for (let k = 7; k >= 0 && out.o < n; k--) {
        out.at = p;
        if (flags & (1 << k)) {
          const b0 = rd(p);
          const b1 = rd(p + 1);
          p += 2;
          out.copy((((b0 & 15) << 8) | b1) + 1, Math.min((b0 >> 4) + 3, n - out.o));
        } else {
          out.put(rd(p++));
        }
      }
    }
    return { end: p };
  }, opts.hint);
}

export function lz11(d, s, opts = {}) {
  return run(opts.limit ?? BIOS_MAX, opts.track, (out) => {
    const h = sized(d, s, [0x11], opts);
    const rd = byteAt(d, d.length);
    let p = h.start;
    const n = h.size;
    while (out.o < n) {
      const flags = rd(p++);
      for (let k = 7; k >= 0 && out.o < n; k--) {
        out.at = p;
        if (!(flags & (1 << k))) {
          out.put(rd(p++));
          continue;
        }
        const b0 = rd(p);
        let len;
        let dist;
        if (b0 >> 4 === 0) {
          const b1 = rd(p + 1);
          const b2 = rd(p + 2);
          len = (((b0 & 15) << 4) | (b1 >> 4)) + 0x11;
          dist = (((b1 & 15) << 8) | b2) + 1;
          p += 3;
        } else if (b0 >> 4 === 1) {
          const b1 = rd(p + 1);
          const b2 = rd(p + 2);
          const b3 = rd(p + 3);
          len = (((b0 & 15) << 12) | (b1 << 4) | (b2 >> 4)) + 0x111;
          dist = (((b2 & 15) << 8) | b3) + 1;
          p += 4;
        } else {
          const b1 = rd(p + 1);
          len = (b0 >> 4) + 1;
          dist = (((b0 & 15) << 8) | b1) + 1;
          p += 2;
        }
        out.copy(dist, Math.min(len, n - out.o));
      }
    }
    return { end: p };
  }, opts.hint);
}

export function rl(d, s, opts = {}) {
  return run(opts.limit ?? BIOS_MAX, opts.track, (out) => {
    const h = sized(d, s, [0x30], opts);
    const rd = byteAt(d, d.length);
    let p = h.start;
    const n = h.size;
    let waste = 0;   // runs a packer would have joined (scan plausibility)
    let commands = 0;
    let prev = -1;   // previous flag
    let prevByte = -1;
    while (out.o < n) {
      out.at = p;
      const f = rd(p++);
      commands++;
      if (f & 0x80) {
        const v = rd(p++);
        if (prev >= 0x80 && prev !== 0xff && v === prevByte) waste++;
        out.fill(v, Math.min((f & 0x7f) + 3, n - out.o));
        prevByte = v;
      } else {
        if (prev >= 0 && prev < 0x7f) waste++;
        const len = Math.min((f & 0x7f) + 1, n - out.o);
        for (let k = 0; k < len; k++) out.put(rd(p++));
      }
      prev = f;
    }
    return { end: p, waste, commands };
  }, opts.hint);
}

export function huffman(d, s, opts = {}) {
  return run(opts.limit ?? BIOS_MAX, opts.track, (out) => {
    const h = sized(d, s, [0x24, 0x28], opts);
    const bits = h.param;
    const rd = byteAt(d, d.length);
    const treeEnd = s + 4 + (rd(s + 4) + 1) * 2; // the bit stream starts here
    const root = s + 5;
    const node = (a) => {
      if (a < root || a >= treeEnd) throw new Corrupt('a Huffman node outside the tree');
      return d[a];
    };
    // share of the tree table reachable from the root (a packer writes no unused nodes; random bytes do)
    let reach = 0;
    const walk = [root];
    while (walk.length && reach < 1024) {
      const a = walk.pop();
      reach++;
      const v = d[a];
      const c0 = s + (((a - s) & ~1) + (v & 0x3f) * 2 + 2);
      for (const [c, leaf] of [[c0, v & 0x80], [c0 + 1, v & 0x40]]) {
        if (c >= treeEnd) continue; // decoding reports it if the stream uses it
        if (leaf) reach++;
        else walk.push(c);
      }
    }
    const treeUse = reach / Math.max(1, treeEnd - root);
    const n = h.size;
    let p = treeEnd;
    let acc = 0;      // output unit being filled
    let accBits = 0;
    let a = root;
    while (out.o < n) {
      out.at = p;
      const w = (rd(p) | (rd(p + 1) << 8) | (rd(p + 2) << 16) | (rd(p + 3) << 24)) >>> 0;
      p += 4;
      for (let k = 31; k >= 0 && out.o < n; k--) {
        const v = node(a);
        const bit = (w >>> k) & 1;
        const child = s + (((a - s) & ~1) + (v & 0x3f) * 2 + 2) + bit;
        if (!(v & (bit ? 0x40 : 0x80))) {
          a = child;
          continue;
        }
        const unit = node(child);
        if (unit >> bits) throw new Corrupt('a Huffman data node wider than the data size');
        acc |= unit << accBits;
        accBits += bits;
        if (accBits === 8) {
          out.put(acc);
          acc = 0;
          accBits = 0;
        }
        a = root;
      }
    }
    return { end: p, treeUse };
  }, opts.hint);
}
