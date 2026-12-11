// Pixel formats: how to read one pixel value from a bit position in the data.
//
// Bit positions are in stream order: position p is bit (p & 7) of byte (p >> 3), where for 'msb' order
// stream bit 0 is the byte's MSB (0x80, MAME gfx_layout convention) and for 'lsb' order it is the LSB (0x01).
// read() returns -1 when the pixel starts outside the data (negative position or past the end).
// Indexed formats return a palette index, direct formats a packed RGBA color (rgba.js).
//
// locate(bitPos) gives the real stream bit where the pixel's data starts (differs from bitPos for
// planar formats, whose stream position is virtual); used for hover and double-click.
//
// run(data, bitPos, count, out, o, noData) decodes `count` consecutive pixels (stream positions
// bitPos, bitPos + bpp, ...) into out[o..], noData for pixels outside the data. Same result as calling
// read() per pixel (tested), but without a call per pixel: this is the hot path of linear images.

import { colorFormat, colorLut, readWord } from './colorformat.js';
import { rgba } from './rgba.js';

export const PACKED_BPP = Object.freeze([1, 2, 4, 8]);

const identity = (bitPos) => bitPos;
export const PLANAR_PLANES = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
export const PLANAR_UNITS = Object.freeze([1, 2]);

/**
 * Packed (chunky) indexed pixels, bpp bits per pixel, consecutive pixels in consecutive bits.
 * A pixel may straddle a byte boundary (bit stream with arbitrary phase); the missing bits past the
 * end of data read as 0.
 * @param {1|2|4|8} bpp
 * @param {'msb'|'lsb'} [order] which end of the byte holds the leftmost pixel
 */
export function packed(bpp, order = 'msb') {
  if (!PACKED_BPP.includes(bpp)) throw new RangeError(`packed: unsupported bpp ${bpp}`);
  if (order !== 'msb' && order !== 'lsb') throw new RangeError(`packed: unsupported order ${order}`);
  const mask = (1 << bpp) - 1;

  const read = order === 'msb'
    ? (data, bitPos) => {
        if (bitPos < 0) return -1;
        const i = bitPos >>> 3;
        if (i >= data.length) return -1;
        const word = (data[i] << 8) | (i + 1 < data.length ? data[i + 1] : 0);
        return (word >>> (16 - bpp - (bitPos & 7))) & mask;
      }
    : (data, bitPos) => {
        if (bitPos < 0) return -1;
        const i = bitPos >>> 3;
        if (i >= data.length) return -1;
        const word = data[i] | ((i + 1 < data.length ? data[i + 1] : 0) << 8);
        return (word >>> (bitPos & 7)) & mask;
      };

  const msb = order === 'msb';
  const run = (data, bitPos, count, out, o, noData) => {
    const n = data.length;
    const end = n * 8;
    for (let k = 0; k < count; k++, bitPos += bpp) {
      if (bitPos < 0 || bitPos >= end) {
        out[o + k] = noData;
        continue;
      }
      const i = bitPos >>> 3;
      const next = i + 1 < n ? data[i + 1] : 0;
      out[o + k] = msb
        ? (((data[i] << 8) | next) >>> (16 - bpp - (bitPos & 7))) & mask
        : ((data[i] | (next << 8)) >>> (bitPos & 7)) & mask;
    }
  };

  return Object.freeze({ kind: 'packed', bpp, order, indexed: true, read, run, locate: identity });
}

// SPREAD_LO[b] byte j (j = 0..3) = bit 7-j of b; SPREAD_HI the same for bits 3..0. Used to turn one
// plane byte into 8 pixels of 0/1 in one step.
export const SPREAD_LO = new Uint32Array(256);
export const SPREAD_HI = new Uint32Array(256);
for (let b = 0; b < 256; b++) {
  for (let j = 0; j < 4; j++) {
    if (b & (0x80 >>> j)) SPREAD_LO[b] |= 1 << (8 * j);
    if (b & (0x08 >>> j)) SPREAD_HI[b] |= 1 << (8 * j);
  }
}

/** `bits` (8 or 16) stream bits from bit position q >= 0, MSB first; bits past the end read as 0. */
function readBits(data, q, bits) {
  const n = data.length;
  const i = q >>> 3;
  const s = q & 7;
  const b0 = i < n ? data[i] : 0;
  const b1 = i + 1 < n ? data[i + 1] : 0;
  if (bits === 8) return s === 0 ? b0 : (((b0 << 8) | b1) >>> (8 - s)) & 0xff;
  if (s === 0) return (b0 << 8) | b1;
  const b2 = i + 2 < n ? data[i + 2] : 0;
  return (((b0 << 16) | (b1 << 8) | b2) >>> (8 - s)) & 0xffff;
}

/**
 * Planar indexed pixels: groups of `planes` consecutive units (1 byte, or a 16-bit big-endian word);
 * unit p holds bit p of 8*unitBytes consecutive pixels, leftmost pixel in the unit's MSB.
 * 4 planes / byte = SMS/GG tile rows (Java "4bpp bitmap"), 2 planes / byte = Game Boy / SNES 2bpp rows,
 * 4 planes / word = Atari ST low res.
 *
 * Groups are aligned to alignBits (the image anchor, D8), not to the start of the data. The stream
 * position of a pixel is alignBits + k * planes for pixel k (k may be negative), as for packed formats,
 * so row/scroll arithmetic is the same. A pixel whose group starts before the data is outside it.
 * @param {number} planes 1..8
 * @param {1|2} [unitBytes]
 * @param {'lsb'|'msb'} [planeOrder] whether the group's first unit is the index LSB (bit 0) or its MSB
 * @param {number} [alignBits] a bit position where a group starts
 */
export function planar(planes, unitBytes = 1, planeOrder = 'lsb', alignBits = 0) {
  if (!PLANAR_PLANES.includes(planes)) throw new RangeError(`planar: unsupported planes ${planes}`);
  if (!PLANAR_UNITS.includes(unitBytes)) throw new RangeError(`planar: unsupported unit ${unitBytes}`);
  if (planeOrder !== 'lsb' && planeOrder !== 'msb') throw new RangeError(`planar: bad plane order ${planeOrder}`);
  const unitBits = unitBytes * 8;
  const groupBits = planes * unitBits;
  const align = ((alignBits % groupBits) + groupBits) % groupBits;
  const lsbFirst = planeOrder === 'lsb';

  const read = (data, bitPos) => {
    if (bitPos < 0) return -1;
    const k = Math.floor((bitPos - align) / planes);  // pixel number relative to the alignment
    const g = Math.floor(k / unitBits);
    const groupStart = align + g * groupBits;
    const base = groupStart + (k - g * unitBits); // stream bit of the pixel in the first unit
    if (groupStart < 0 || base >>> 3 >= data.length) return -1;
    let v = 0;
    for (let p = 0; p < planes; p++) {
      const q = base + p * unitBits;
      const i = q >>> 3;
      if (i < data.length && (data[i] & (0x80 >>> (q & 7))) !== 0) v |= 1 << (lsbFirst ? p : planes - 1 - p);
    }
    return v;
  };

  const units = new Int32Array(planes);
  const shifts = Int32Array.from({ length: planes }, (_, p) => (lsbFirst ? p : planes - 1 - p));
  const run = (data, bitPos, count, out, o, noData) => {
    const end = data.length * 8;
    const k = Math.floor((bitPos - align) / planes);
    const g = Math.floor(k / unitBits);
    let j = k - g * unitBits;
    let groupStart = align + g * groupBits;
    while (count > 0) {
      const take = Math.min(count, unitBits - j);
      if (groupStart < 0 || groupStart >= end) {
        out.fill(noData, o, o + take);
        o += take;
      } else if (take === unitBits && groupStart + unitBits <= end) {
        // Whole group: per byte of the unit, spread each plane's 8 bits into 8 pixel bytes at once.
        for (let p = 0; p < planes; p++) units[p] = readBits(data, groupStart + p * unitBits, unitBits);
        for (let h = unitBytes - 1; h >= 0; h--) {
          let lo = 0;
          let hi = 0;
          for (let p = 0; p < planes; p++) {
            const b = (units[p] >>> (h * 8)) & 0xff;
            lo |= SPREAD_LO[b] << shifts[p];
            hi |= SPREAD_HI[b] << shifts[p];
          }
          out[o] = lo & 0xff;
          out[o + 1] = (lo >>> 8) & 0xff;
          out[o + 2] = (lo >>> 16) & 0xff;
          out[o + 3] = lo >>> 24;
          out[o + 4] = hi & 0xff;
          out[o + 5] = (hi >>> 8) & 0xff;
          out[o + 6] = (hi >>> 16) & 0xff;
          out[o + 7] = hi >>> 24;
          o += 8;
        }
      } else {
        for (let p = 0; p < planes; p++) units[p] = readBits(data, groupStart + p * unitBits, unitBits);
        for (let t = 0; t < take; t++, j++) {
          if (groupStart + j >= end) {
            out[o++] = noData;
            continue;
          }
          const sh = unitBits - 1 - j;
          let v = 0;
          for (let p = 0; p < planes; p++) v |= ((units[p] >>> sh) & 1) << shifts[p];
          out[o++] = v;
        }
      }
      count -= take;
      j = 0;
      groupStart += groupBits;
    }
  };

  // Real stream bit of the pixel in the group's first unit (the stream position is virtual).
  const locate = (bitPos) => {
    const k = Math.floor((bitPos - align) / planes);
    const g = Math.floor(k / unitBits);
    const groupStart = align + g * groupBits;
    return groupStart < 0 ? -1 : groupStart + (k - g * unitBits);
  };

  return Object.freeze({ kind: 'planar', bpp: planes, planes, unitBytes, planeOrder, indexed: true, read, run, locate });
}

/**
 * Direct color: each pixel is a color word (colorformat.js), read from whole bytes in stream order.
 * A bit-misaligned position reads the bytes across byte boundaries (MSB first); missing bytes past the
 * end of data read as 0.
 * @param {string} colorName
 * @param {'le'|'be'} [endian] used by 16-bit formats only
 * @param {'replicate'|'shift'} [expand]
 */
export function direct(colorName, endian = 'le', expand = 'replicate') {
  const cf = colorFormat(colorName);
  const bytes = cf.bits / 8;
  const lut = cf.bits <= 16 ? colorLut(cf, expand) : null;
  const rs = cf.r.shift;
  const gs = cf.g.shift;
  const bs = cf.b.shift;
  const scratch = new Uint8Array(bytes);

  const read = (data, bitPos) => {
    if (bitPos < 0) return -1;
    const i = bitPos >>> 3;
    if (i >= data.length) return -1;
    let w;
    const s = bitPos & 7;
    if (s === 0) {
      w = readWord(data, i, bytes, endian);
    } else {
      for (let k = 0; k < bytes; k++) {
        const a = i + k < data.length ? data[i + k] : 0;
        const b = i + k + 1 < data.length ? data[i + k + 1] : 0;
        scratch[k] = (((a << 8) | b) >>> (8 - s)) & 0xff;
      }
      w = readWord(scratch, 0, bytes, endian);
    }
    return lut ? lut[w] : rgba((w >>> rs) & 0xff, (w >>> gs) & 0xff, (w >>> bs) & 0xff);
  };

  // Byte-aligned runs: whole words inline; edges (before the data, a partial word at the end) and
  // misaligned positions go through read().
  const le = endian === 'le';
  const run = (data, bitPos, count, out, o, noData) => {
    if ((bitPos & 7) !== 0) {
      for (let k = 0; k < count; k++, bitPos += cf.bits) {
        const v = read(data, bitPos);
        out[o + k] = v < 0 ? noData : v;
      }
      return;
    }
    let i = bitPos / 8;
    const n = data.length;
    let k = 0;
    for (; k < count && i < 0; k++, i += bytes) out[o + k] = noData;
    const whole = Math.min(count, k + Math.max(0, Math.floor((n - i) / bytes)));
    switch (bytes) {
      case 1:
        for (; k < whole; k++, i++) out[o + k] = lut[data[i]];
        break;
      case 2:
        if (le) for (; k < whole; k++, i += 2) out[o + k] = lut[data[i] | (data[i + 1] << 8)];
        else for (; k < whole; k++, i += 2) out[o + k] = lut[(data[i] << 8) | data[i + 1]];
        break;
      case 3:
        for (; k < whole; k++, i += 3) {
          const w = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
          out[o + k] = rgba((w >>> rs) & 0xff, (w >>> gs) & 0xff, (w >>> bs) & 0xff);
        }
        break;
      default:
        for (; k < whole; k++, i += 4) {
          const w = ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0;
          out[o + k] = rgba((w >>> rs) & 0xff, (w >>> gs) & 0xff, (w >>> bs) & 0xff);
        }
    }
    for (; k < count; k++, i += bytes) {
      const v = read(data, i * 8);
      out[o + k] = v < 0 ? noData : v;
    }
  };

  return Object.freeze({ kind: 'direct', bpp: cf.bits, color: cf.name, endian, expand, indexed: false, read, run, locate: identity });
}

/**
 * Planar pixels with explicit plane offsets (tile layouts, gfx_layout planeoffset): the pixel at stream
 * position `base` has bit p of its index at base + planeOffsets[p] (bit-numbered from the index LSB for
 * planeOrder 'lsb', from its MSB for 'msb'). -1 when base is outside the data; plane bits past the end are 0.
 * @param {ArrayLike<number>} planeOffsets non-negative bit offsets
 * @param {'lsb'|'msb'} [planeOrder]
 */
export function planarOffsets(planeOffsets, planeOrder = 'lsb') {
  const planes = planeOffsets.length;
  if (!PLANAR_PLANES.includes(planes)) throw new RangeError(`planarOffsets: unsupported planes ${planes}`);
  const offsets = Float64Array.from(planeOffsets); // gfx_layout offsets may pass 2^31 bits (D67)
  const shifts = Int32Array.from({ length: planes }, (_, p) => (planeOrder === 'msb' ? planes - 1 - p : p));
  const read = (data, base) => {
    if (base < 0 || Math.floor(base / 8) >= data.length) return -1;
    let v = 0;
    for (let p = 0; p < planes; p++) {
      const q = base + offsets[p];
      const i = q >>> 3;
      if (i < data.length && (data[i] & (0x80 >>> (q & 7))) !== 0) v |= 1 << shifts[p];
    }
    return v;
  };
  const first = Math.min(...offsets);
  const locate = (base) => base + first; // the pixel's data starts in its lowest plane

  return Object.freeze({ kind: 'planar-offsets', bpp: planes, planes, planeOrder, offsets, shifts, indexed: true, read, locate });
}

/**
 * Pixel format of a tile view: planar formats read their planes at the tile layout's plane offsets,
 * packed and direct formats are the same as in linear images.
 * @param {object} pixel state.gfx.pixel
 * @param {{ planeoffset: Int32Array|null }} tl tileLayout()
 */
export function createTilePixelFormat(pixel, tl) {
  return pixel.kind === 'planar' ? planarOffsets(tl.planeoffset, pixel.planeOrder) : createPixelFormat(pixel, 0);
}

/**
 * Builds the pixel format described by state.gfx.pixel.
 * @param {{ kind: string, bpp: number, order: string, planes: number, unit: number, planeOrder: string,
 *           color: string, endian: string, expand: string }} spec
 * @param {number} anchorBits image anchor (planar group alignment, D8)
 */
export function createPixelFormat(spec, anchorBits) {
  switch (spec.kind) {
    case 'packed':
      return packed(spec.bpp, spec.order);
    case 'planar':
      return planar(spec.planes, spec.unit, spec.planeOrder, anchorBits);
    case 'direct':
      return direct(spec.color, spec.endian, spec.expand);
    default:
      throw new RangeError(`createPixelFormat: unknown kind ${spec.kind}`);
  }
}
