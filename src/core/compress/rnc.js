// Rob Northen ProPack (RNC) methods 1 and 2 (D84). Written from the format; method 2 checked against the SM83
// unpacker of a Game Boy Color game, method 1 against the CRCs of thousands of Mega Drive blocks. No DOM.
//
// Header, 18 bytes, big-endian: "RNC", method (1 / 2), unpacked size (4), packed size (4), CRC16 of the unpacked
// data (2), CRC16 of the packed data (2), leeway (1: overlap for unpacking in place), chunks (1). CRC-16/ARC
// (reflected 0x8005, initial 0). Both methods skip the first two bits of the stream (lock / key flags).
//
// Method 1: LZ with Huffman codes. Bits are read LSB first from little-endian 16-bit words, fetched when
//   needed; literal bytes are taken from the byte stream at the next word position and the pending bits stay.
//   Per chunk: three code tables (literal run lengths, distances, match lengths), each a 5-bit count and a
//   4-bit code length per symbol (canonical codes by length, then symbol; the code bits are stored reversed),
//   then a 16-bit number of pairs. A pair: literal run, then (except the last pair) distance + 1 and length + 2.
//   A symbol s >= 2 stands for (1 << (s - 1)) | (s - 1) more bits.
// Method 2: LZ with fixed codes. Bits are read MSB first from bytes, fetched when needed; literal bytes and
//   offset bytes come from the same stream. Codes:
//     0            literal byte
//     10 x [y [z]] length 4 + x (y = 0) or 6 + 2x + z (y = 1); 9 = a run of 4 * (4 bits) + 12 literal bytes
//     110          length 2, distance = byte + 1
//     1110         length 3
//     1111 n       length n + 8; n = 0: end of chunk, one more bit (1 = go on, 0 = end)
//   distance (lengths 3+): high bits 0 | 1 1 0 → 1 | 1 0 0 x → 2 + x | 1 a 1 b 1 → 4 + 2a + b |
//   1 a 1 b 0 c → 8 + 4a + 2b + c; then a byte (low 8 bits); distance = high * 256 + byte + 1.

const HEADER = 18;

const CRC_T = (() => {
  const t = new Uint16Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc16(d, from = 0, to = d.length) {
  let c = 0;
  for (let i = from; i < to; i++) c = CRC_T[(c ^ d[i]) & 255] ^ (c >>> 8);
  return c;
}

const be32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
const be16 = (d, o) => (d[o] << 8) | d[o + 1];

export const RNC_MAX_SIZE = 64 << 20;

/** header at s: { method, size, packed, crcUnpacked, crcPacked, leeway, chunks } or null (no RNC 1 / 2 there) */
export function rncHeader(d, s) {
  if (s < 0 || s + HEADER > d.length || d[s] !== 0x52 || d[s + 1] !== 0x4e || d[s + 2] !== 0x43) return null;
  const method = d[s + 3];
  if (method !== 1 && method !== 2) return null;
  const size = be32(d, s + 4);
  const packed = be32(d, s + 8);
  if (!size || !packed || size > RNC_MAX_SIZE || packed > RNC_MAX_SIZE) return null;
  return { method, size, packed, crcUnpacked: be16(d, s + 12), crcPacked: be16(d, s + 14), leeway: d[s + 16], chunks: d[s + 17] };
}

/** packed bytes complete and their CRC right */
export function rncValid(d, s, h = rncHeader(d, s)) {
  return !!h && s + HEADER + h.packed <= d.length && crc16(d, s + HEADER, s + HEADER + h.packed) === h.crcPacked;
}

class Corrupt extends Error {}

/** output growing up to the size of the header (some games keep other data in its high word) */
class Out {
  constructor(size, packed) { this.max = size; this.b = new Uint8Array(Math.min(size, Math.max(1 << 16, packed * 8))); this.o = 0; }
  need(n) {
    if (this.o + n > this.max) throw new Corrupt('more data than the header says');
    if (this.o + n > this.b.length) {
      const b = new Uint8Array(Math.min(this.max, Math.max(this.o + n, this.b.length * 2)));
      b.set(this.b.subarray(0, this.o));
      this.b = b;
    }
  }
}

function method1(d, from, end, out, chunks) {
  let pos = from;
  let buf = 0;
  let n = 0;
  // one more word; the look-ahead may pass the end of the packed data by a word (read as 0)
  const word = () => {
    if (pos >= end + 2) throw new Corrupt('past the packed data');
    const w = (pos < end ? d[pos] : 0) | ((pos + 1 < end ? d[pos + 1] : 0) << 8);
    pos += 2;
    return w;
  };
  const fill = (k) => {
    while (n < k) {
      buf |= word() << n;
      n += 16;
    }
  };
  const bits = (k) => {
    fill(k);
    const r = buf & ((1 << k) - 1);
    buf >>>= k;
    n -= k;
    return r;
  };
  const table = () => {
    const count = bits(5);
    const lens = [];
    for (let i = 0; i < count; i++) lens.push(bits(4));
    const codes = [];
    let code = 0;
    for (let l = 1; l <= 16; l++) {
      for (let s = 0; s < count; s++) {
        if (lens[s] !== l) continue;
        const c = code >>> (16 - l);
        let r = 0;
        for (let j = 0; j < l; j++) r |= ((c >> j) & 1) << (l - 1 - j);
        codes.push({ mask: (1 << l) - 1, code: r, len: l, sym: s });
        code += 1 << (16 - l);
      }
    }
    return codes;
  };
  const value = (t) => {
    fill(16);
    const e = t.find((x) => (buf & x.mask) === x.code);
    if (!e) throw new Corrupt('bad code');
    bits(e.len);
    return e.sym < 2 ? e.sym : (1 << (e.sym - 1)) | bits(e.sym - 1);
  };
  bits(2);
  for (let c = 0; c < chunks && out.o < out.max; c++) {
    const raw = table();
    const dist = table();
    const lens = table();
    let pairs = bits(16);
    while (pairs--) {
      const run = value(raw);
      if (run) {
        // the literals start after the word the pending bits came from; a word fetched ahead was literal data
        let at = pos;
        if (n >= 16) { at -= 2; n -= 16; buf &= (1 << n) - 1; }
        if (at + run > end) throw new Corrupt('literal run past the end');
        out.need(run);
        out.b.set(d.subarray(at, at + run), out.o);
        out.o += run;
        pos = at + run;
      }
      if (pairs > 0) {
        const off = value(dist) + 1;
        copy(out, value(lens) + 2, off);
      }
    }
  }
}

function copy(out, len, off) {
  if (off > out.o) throw new Corrupt('match before the start');
  out.need(len);
  const b = out.b;
  for (let k = 0, o = out.o; k < len; k++, o++) b[o] = b[o - off];
  out.o += len;
}

function method2(d, from, end, out) {
  let pos = from;
  let buf = 0;
  let n = 0;
  const byte = () => {
    if (pos >= end) throw new Corrupt('past the packed data');
    return d[pos++];
  };
  const bit = () => {
    if (n === 0) { buf = byte(); n = 8; }
    n--;
    return (buf >> n) & 1;
  };
  const distance = () => {
    let hi = 0;
    if (bit()) {
      const a = bit();
      if (bit()) {
        hi = 4 | (a << 1) | bit();
        if (!bit()) hi = (hi << 1) | bit();
      } else hi = a ? 1 : 2 + bit();
    }
    return ((hi << 8) | byte()) + 1;
  };
  bit();
  bit();
  while (out.o < out.max) {
    if (!bit()) { out.need(1); out.b[out.o++] = byte(); continue; }
    if (!bit()) { // 10: length 4..8 or a literal run
      let len = 4 + bit();
      if (bit()) len = ((len - 1) << 1) + bit();
      if (len === 9) {
        const run = ((bit() << 3 | bit() << 2 | bit() << 1 | bit()) << 2) + 12;
        if (pos + run > end) throw new Corrupt('literal run past the end');
        out.need(run);
        out.b.set(d.subarray(pos, pos + run), out.o);
        out.o += run;
        pos += run;
        continue;
      }
      copy(out, len, distance());
    } else if (!bit()) { // 110
      copy(out, 2, byte() + 1);
    } else if (!bit()) { // 1110
      copy(out, 3, distance());
    } else { // 1111 n
      const n8 = byte();
      if (n8 === 0) {
        if (!bit()) break;
        continue;
      }
      copy(out, n8 + 8, distance());
    }
  }
}

/**
 * Unpacks the RNC block at s: { data, header, ok (unpacked CRC right), error?, note? } or null when there is no
 * valid header. A stream that ends (method 2 end mark) before the size of the header is right when the CRC of
 * what it gave matches (games that use the high word of the size field for their own data). A corrupt or
 * encrypted stream gives the bytes unpacked so far with ok false and the reason.
 */
export function rncUnpack(d, s) {
  const h = rncHeader(d, s);
  if (!h) return null;
  const from = s + HEADER;
  const end = Math.min(d.length, from + h.packed);
  const out = new Out(h.size, h.packed);
  let error;
  try {
    if (h.method === 1) method1(d, from, end, out, Math.max(1, h.chunks));
    else method2(d, from, end, out);
  } catch (e) {
    if (!(e instanceof Corrupt)) throw e;
    error = `corrupt stream: ${e.message}`;
  }
  const data = out.b.slice(0, out.o);
  const crcOk = crc16(data) === h.crcUnpacked;
  if (!error && out.o === h.size && crcOk) return { data, header: h, ok: true };
  if (!error && out.o < h.size && crcOk) return { data, header: h, ok: true, note: `ends at ${out.o} bytes, the header says ${h.size}` };
  return { data, header: h, ok: false, error: error ?? (out.o < h.size ? 'the stream ended early' : 'unpacked CRC mismatch (encrypted?)') };
}