// Hashes of byte data (D85): CRC32 (the zip / MAME one), combining the CRC32 of two adjacent pieces without
// reading them again, and SHA-1. All local and synchronous: nothing leaves the browser. No DOM.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC32 of data[from, to). */
export function crc32(data, from = 0, to = data.length) {
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---- combining: crc(A ‖ B) = M_len(B)(crc(A)) ^ crc(B) ----
//
// M_n is the CRC register run over n zero bytes, a linear map on 32 bits. It is kept as four 256-entry tables
// (one per byte of the value), M_2n = M_n ∘ M_n.

function opApply(op, v) {
  return (op[0][v & 255] ^ op[1][(v >>> 8) & 255] ^ op[2][(v >>> 16) & 255] ^ op[3][v >>> 24]) >>> 0;
}

function opFrom(f) {
  const cols = new Uint32Array(32);
  for (let b = 0; b < 32; b++) cols[b] = f((2 ** b) >>> 0);
  const op = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let t = 0; t < 4; t++) {
    for (let v = 1; v < 256; v++) {
      const low = v & -v;
      op[t][v] = (op[t][v ^ low] ^ cols[t * 8 + 31 - Math.clz32(low)]) >>> 0;
    }
  }
  return op;
}

const POW_OPS = [opFrom((v) => (CRC_TABLE[v & 255] ^ (v >>> 8)) >>> 0)]; // M_1, M_2, M_4, ...

/** M_(2^k) */
function powOp(k) {
  while (POW_OPS.length <= k) {
    const prev = POW_OPS[POW_OPS.length - 1];
    POW_OPS.push(opFrom((v) => opApply(prev, opApply(prev, v))));
  }
  return POW_OPS[k];
}

/** CRC32 of A ‖ B from crc(A), crc(B) and the length of B. */
export function crc32Combine(crcA, crcB, lenB) {
  let v = crcA >>> 0;
  for (let k = 0; lenB > 0; k++, lenB = Math.floor(lenB / 2)) if (lenB & 1) v = opApply(powOp(k), v);
  return (v ^ crcB) >>> 0;
}

/** Combiner for a fixed length 2^k: (crcA, crcB) => crc(A ‖ B), B being 2^k bytes. */
export function crc32Combiner(k) {
  const op = powOp(k);
  return (a, b) => (opApply(op, a) ^ b) >>> 0;
}

// ---- SHA-1 (FIPS 180-4) ----

const W = new Int32Array(80);

/** SHA-1 of data[from, to) as 40 lowercase hex digits. */
export function sha1(data, from = 0, to = data.length) {
  let h0 = 0x67452301;
  let h1 = 0xefcdab89 | 0;
  let h2 = 0x98badcfe | 0;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0 | 0;
  const len = to - from;
  const full = len - (len % 64);
  const tail = new Uint8Array(len % 64 < 56 ? 64 : 128);
  tail.set(data.subarray(from + full, to));
  tail[len % 64] = 0x80;
  const bits = len * 8;
  const dv = new DataView(tail.buffer);
  dv.setUint32(tail.length - 8, Math.floor(bits / 2 ** 32));
  dv.setUint32(tail.length - 4, bits >>> 0);
  const block = (d, p) => {
    for (let t = 0; t < 16; t++, p += 4) W[t] = (d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3];
    for (let t = 16; t < 80; t++) {
      const x = W[t - 3] ^ W[t - 8] ^ W[t - 14] ^ W[t - 16];
      W[t] = (x << 1) | (x >>> 31);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d4 = h3;
    let e = h4;
    for (let t = 0; t < 80; t++) {
      let f;
      let k;
      if (t < 20) { f = (b & c) | (~b & d4); k = 0x5a827999; } else if (t < 40) { f = b ^ c ^ d4; k = 0x6ed9eba1; } else if (t < 60) { f = (b & c) | (b & d4) | (c & d4); k = 0x8f1bbcdc | 0; } else { f = b ^ c ^ d4; k = 0xca62c1d6 | 0; }
      const tmp = (((a << 5) | (a >>> 27)) + f + e + k + W[t]) | 0;
      e = d4;
      d4 = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = tmp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d4) | 0;
    h4 = (h4 + e) | 0;
  };
  for (let p = from; p < from + full; p += 64) block(data, p);
  for (let p = 0; p < tail.length; p += 64) block(tail, p);
  return [h0, h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
}

export const crcHex = (c) => (c >>> 0).toString(16).padStart(8, '0');
