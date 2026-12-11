// Bit permutations in MAME notation (D64): bitswap<N>(v, bN-1, ..., b0) lists, for every output bit from the
// most significant one down, the input bit it comes from. A list is stored as it is written: msb first.

/** Identity list for n bits: [n-1, ..., 0]. */
export const identityBits = (n) => Array.from({ length: n }, (_, k) => n - 1 - k);

/** True when the list is a permutation of 0..n-1 (n = its length). */
export function isPermutation(bits) {
  const n = bits.length;
  const seen = new Uint8Array(n);
  for (const b of bits) {
    if (!Number.isInteger(b) || b < 0 || b >= n || seen[b]) return false;
    seen[b] = 1;
  }
  return true;
}

/**
 * Parses "bitswap<16>(x, 15,14,...)", "BITSWAP8(v,7,6,...)" or a plain list "7,6,5,4,3,2,1,0".
 * @param {string} text
 * @param {number} [want] number of bits wanted: a longer list whose extra top bits are the identity (MAME
 *        writes address swaps as bitswap<24> even for smaller regions) is cut down to it
 * @returns {number[]|null} msb-first list, null when it is not a permutation
 */
export function parseBitswap(text, want) {
  let s = String(text).trim();
  const call = /^(?:bitswap\s*<\s*\d+\s*>|BITSWAP\d+)\s*\((.*)\)\s*;?$/is.exec(s);
  if (call) {
    s = call[1];
    const first = s.split(',')[0].trim();
    if (!/^\d+$/.test(first)) s = s.slice(s.indexOf(',') + 1); // drop the value argument
  }
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (!parts.length || !parts.every((p) => /^\d+$/.test(p))) return null;
  let bits = parts.map(Number);
  if (want !== undefined && bits.length > want) {
    const extra = bits.length - want;
    for (let k = 0; k < extra; k++) if (bits[k] !== bits.length - 1 - k) return null;
    bits = bits.slice(extra);
  }
  return isPermutation(bits) ? bits : null;
}

/** "bitswap<N>(name, ...)" */
export const formatBitswap = (bits, name = 'x') => `bitswap<${bits.length}>(${name}, ${bits.join(',')})`;

/** Inverse permutation, also msb first: applying both gives the identity. */
export function invertBits(bits) {
  const n = bits.length;
  const inv = new Array(n);
  // output bit j = input bit bits[n-1-j]  =>  inverse: output bit bits[n-1-j] = input bit j
  for (let j = 0; j < n; j++) inv[n - 1 - bits[n - 1 - j]] = j;
  return inv;
}

/**
 * Fast permutation of values up to 32 bits: four 256-entry tables, one per input byte. Bits at and above
 * bits.length pass through unchanged.
 * @returns {(v: number) => number}
 */
export function bitswapFunction(bits) {
  const n = bits.length;
  const t = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let j = 0; j < n; j++) {
    const src = bits[n - 1 - j]; // output bit j comes from input bit src
    const tab = t[src >> 3];
    const m = 1 << (src & 7);
    for (let v = 0; v < 256; v++) if (v & m) tab[v] |= 2 ** j;
  }
  const high = n >= 32 ? 0 : ~((2 ** n) - 1) >>> 0;
  const [t0, t1, t2, t3] = t;
  return (v) => ((t0[v & 255] | t1[(v >>> 8) & 255] | t2[(v >>> 16) & 255] | t3[v >>> 24]) >>> 0) + ((v & high) >>> 0);
}

/** Lookup table for 8 or 16 bits. */
export function bitswapTable(bits) {
  const f = bitswapFunction(bits);
  const size = 1 << bits.length;
  const t = bits.length <= 8 ? new Uint8Array(size) : new Uint16Array(size);
  for (let v = 0; v < size; v++) t[v] = f(v);
  return t;
}

/** MAME-style rotate left of a byte as a bitswap list (TCL: rol(x, n)). */
export const rolBits = (n) => Array.from({ length: 8 }, (_, k) => (7 - k + 8 - n) & 7);
