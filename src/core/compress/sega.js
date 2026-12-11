// Sega Mega Drive formats (D113): Nemesis, Kosinski, Kosinski Moduled, Enigma. Written from the format
// descriptions (Sega Retro) and the behavior of the 68000 unpackers in the Sonic games. No DOM. All headers
// are big-endian words, so the streams start at even offsets.
//
// Nemesis (tiles): header word, bit 15 = XOR mode, bits 0-14 = number of 8x8 4bpp tiles (32 bytes each).
//   Code table: a palette byte (low nibble = pixel value), then items `0 rrr llll` + code byte (run - 1, code
//   length 1-8, the code right-aligned), up to a byte >= 0x80 (a new palette byte) or 0xFF (end of the table).
//   Bit stream, MSB first: a code gives (pixel, run); 111111 + 7 bits (run - 1, pixel) is an inline run. Pixels
//   fill 32-bit rows of 8 pixels; in XOR mode each row is XORed with the row before.
// Kosinski: descriptor words, little-endian, bits LSB first; the next one is read as soon as the 16th bit is
//   taken. 1 = literal byte; 00 + 2 bits = copy count + 2 from (byte - 256); 01 + two bytes LLLLLLLL HHHHHCCC =
//   copy from (H << 8 | L) - 8192, count CCC + 2, or CCC = 0: a third byte: 0 = end, 1 = nothing, n = n + 1.
// Kosinski Moduled: a word with the unpacked size, then 4 KB modules, each a Kosinski stream padded to 16 bytes.
// Enigma (tile maps, 16-bit words): byte N = bits of an inline tile index, byte M = which of the flag bits
//   (priority, palette high, palette low, V flip, H flip) inline values carry, the incremental word, the
//   literal word. Bit stream MSB first: 00 cccc incremental word c + 1 times (+1 after each); 01 cccc literal
//   word; 100 / 101 / 110 cccc + inline value: c + 1 times as is / incremented / decremented; 111 cccc: c + 1
//   inline values, 111 1111 = end. The stream ends on an even offset.

import { run, byteAt, Corrupt } from './stream.js';

export const SEGA_MAX = 1 << 20;

// ---- Nemesis ----

export function nemesis(d, s, opts = {}) {
  return run(opts.limit ?? SEGA_MAX, opts.track, (out) => {
    const rd = byteAt(d, d.length);
    const hdr = (rd(s) << 8) | rd(s + 1);
    const xor = hdr & 0x8000;
    const tiles = hdr & 0x7fff;
    if (!tiles) throw new Corrupt('the header says 0 tiles');
    const rows = tiles * 8;
    if (rows * 4 > out.limit) throw new Corrupt(`${tiles} tiles, more than allowed`);
    // code table: 8-bit prefix -> length, (run - 1) << 4 | pixel
    const len = new Uint8Array(256);
    const val = new Uint8Array(256);
    let p = s + 2;
    let b = rd(p++);
    let entries = 0;
    while (b !== 0xff) {
      const pixel = b & 15;
      for (;;) {
        b = rd(p++);
        if (b >= 0x80) break;
        const l = b & 15;
        if (!l || l > 8) throw new Corrupt(`a code of ${l} bits`);
        const code = rd(p++);
        if (code >> l) throw new Corrupt('a code wider than its length');
        const lo = code << (8 - l);
        for (let k = 0; k < 1 << (8 - l); k++) {
          if (len[lo + k]) throw new Corrupt('two codes share a prefix');
          len[lo + k] = l;
          val[lo + k] = (b & 0x70) | pixel;
        }
        entries++;
      }
    }
    if (!entries) throw new Corrupt('an empty code table');
    if (len[0xfc] || len[0xfd] || len[0xfe] || len[0xff]) throw new Corrupt('a code hidden by the inline prefix');
    const n = d.length;
    const B = (i) => (i < n ? d[i] : 0);
    const end8 = n * 8;
    let bp = p * 8;
    const peek = (k) => {
      const i = bp >> 3;
      const w = (B(i) << 16) | (B(i + 1) << 8) | B(i + 2);
      return (w >> (24 - (bp & 7) - k)) & ((1 << k) - 1);
    };
    let done = 0;
    let row = 0;
    let pix = 0;
    let prev = 0;
    while (done < rows) {
      out.at = bp >> 3;
      const c = peek(8);
      let count;
      let pixel;
      if (c >= 0xfc) {
        bp += 6;
        const v = peek(7);
        bp += 7;
        count = (v >> 4) + 1;
        pixel = v & 15;
      } else {
        const l = len[c];
        if (!l) throw new Corrupt('a code not in the table');
        bp += l;
        count = (val[c] >> 4) + 1;
        pixel = val[c] & 15;
      }
      if (bp > end8) throw new Corrupt('the stream runs past the end of the data');
      for (let k = 0; k < count && done < rows; k++) {
        row = ((row << 4) | pixel) >>> 0;
        if (++pix < 8) continue;
        const w = xor ? (prev = (prev ^ row) >>> 0) : row;
        out.put(w >>> 24);
        out.put((w >>> 16) & 255);
        out.put((w >>> 8) & 255);
        out.put(w & 255);
        row = 0;
        pix = 0;
        done++;
      }
    }
    return { end: (bp + 7) >> 3, info: `${tiles} tiles${xor ? ', XOR mode' : ''}` };
  }, opts.hint);
}

// ---- Kosinski ----

/** one Kosinski stream from p into out; returns the end offset */
function kosinskiBody(d, p, out) {
  const rd = byteAt(d, d.length);
  let desc = rd(p) | (rd(p + 1) << 8);
  p += 2;
  let left = 16;
  const bit = () => {
    const b = desc & 1;
    desc >>= 1;
    if (--left === 0) {
      desc = rd(p) | (rd(p + 1) << 8);
      p += 2;
      left = 16;
    }
    return b;
  };
  for (;;) {
    out.at = p;
    if (bit()) {
      out.put(rd(p++));
      continue;
    }
    if (!bit()) {
      const c = (bit() << 1) | bit();
      out.copy(256 - rd(p++), c + 2);
      continue;
    }
    const b0 = rd(p++);
    const b1 = rd(p++);
    const dist = 0x2000 - (((b1 & 0xf8) << 5) | b0);
    let count = b1 & 7;
    if (count) {
      count += 2;
    } else {
      const b2 = rd(p++);
      if (b2 === 0) return p;
      if (b2 === 1) continue;
      count = b2 + 1;
    }
    out.copy(dist, count);
  }
}

export function kosinski(d, s, opts = {}) {
  return run(opts.limit ?? SEGA_MAX, opts.track, (out) => ({ end: kosinskiBody(d, s, out) }), opts.hint);
}

export const KOSM_MODULE = 0x1000;

export function kosinskiModuled(d, s, opts = {}) {
  return run(opts.limit ?? SEGA_MAX, opts.track, (out) => {
    const rd = byteAt(d, d.length);
    const size = (rd(s) << 8) | rd(s + 1);
    if (!size) throw new Corrupt('the header says 0 bytes');
    if (size > out.limit) throw new Corrupt(`the header says ${size} bytes, more than allowed`);
    let p = s + 2;
    const modules = Math.ceil(size / KOSM_MODULE);
    for (let m = 0; m < modules; m++) {
      const start = out.o;
      out.floor = start;
      p = kosinskiBody(d, p, out);
      const want = Math.min(KOSM_MODULE, size - start);
      if (out.o - start !== want) throw new Corrupt(`module ${m + 1} gives ${out.o - start} bytes, not ${want}`);
      if (m < modules - 1) p = s + 2 + ((p - s - 2 + 15) & ~15); // padding: 16 bytes from the module data start
    }
    return { end: p, info: `${modules} module${modules > 1 ? 's' : ''}` };
  }, opts.hint);
}

// ---- Enigma ----

export function enigma(d, s, opts = {}) {
  return run(opts.limit ?? SEGA_MAX, opts.track, (out) => {
    const rd = byteAt(d, d.length);
    const nBits = rd(s);
    const mask = rd(s + 1);
    if (nBits < 1 || nBits > 11) throw new Corrupt(`${nBits} bits per tile index`);
    if (mask > 0x1f) throw new Corrupt('flag mask over 5 bits');
    let inc = (rd(s + 2) << 8) | rd(s + 3);
    const lit = (rd(s + 4) << 8) | rd(s + 5);
    const end8 = d.length * 8;
    let bp = (s + 6) * 8;
    const bits = (k) => {
      if (bp + k > end8) throw new Corrupt('the stream runs past the end of the data');
      let v = 0;
      for (let j = 0; j < k; j++, bp++) v = (v << 1) | ((d[bp >> 3] >> (7 - (bp & 7))) & 1);
      return v;
    };
    const inline = () => {
      let v = 0;
      for (let f = 4; f >= 0; f--) if (mask & (1 << f)) v |= bits(1) << (11 + f);
      return v | bits(nBits);
    };
    const word = (w) => {
      out.put(w >> 8);
      out.put(w & 255);
    };
    for (;;) {
      out.at = bp >> 3;
      if (!bits(1)) {
        const t = bits(1);
        const c = bits(4) + 1;
        for (let k = 0; k < c; k++) {
          if (t) word(lit);
          else {
            word(inc);
            inc = (inc + 1) & 0xffff;
          }
        }
        continue;
      }
      const t = bits(2);
      const c4 = bits(4);
      if (t === 3 && c4 === 15) break;
      const c = c4 + 1;
      if (t === 3) {
        for (let k = 0; k < c; k++) word(inline());
        continue;
      }
      let v = inline();
      for (let k = 0; k < c; k++) {
        word(v);
        if (t === 1) v = (v + 1) & 0xffff;
        else if (t === 2) v = (v - 1) & 0xffff;
      }
    }
    let end = (bp + 7) >> 3;
    // the packer leaves the bits after the end code and the even padding byte zero
    let clean = (bp & 7) === 0 || (d[bp >> 3] & (0xff >> (bp & 7))) === 0;
    if (end & 1) {
      if (end < d.length && d[end] !== 0) clean = false;
      end++;
    }
    return { end, clean, info: `${out.o / 2} words, ${nBits}-bit tiles` };
  }, opts.hint);
}
