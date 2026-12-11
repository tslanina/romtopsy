// Color formats: an integer word -> packed RGBA (see palette.js rgba()). Shared by direct-color pixels
// and palettes (computed formats, palettes read from data).
//
// Names of 8- and 16-bit formats list the fields from the word's MSB ('x' = ignored bit); the word is read
// from 1 or 2 bytes with a selectable endianness. 24/32-bit names give the byte order in memory, so they
// have no endianness option (the word is read big-endian, i.e. in memory order).

import { rgba } from './rgba.js';

/**
 * @typedef {{ shift: number, bits: number }} Channel
 * @typedef {{ name: string, bits: 8|16|24|32, endianSelectable: boolean, r: Channel, g: Channel, b: Channel }} ColorFormat
 */

const ch = (shift, bits) => Object.freeze({ shift, bits });

function def(name, bits, r, g, b) {
  return Object.freeze({ name, bits, endianSelectable: bits === 16, r, g, b });
}

/** All formats in UI order. */
export const COLOR_FORMATS = Object.freeze([
  // 8-bit
  def('RRRGGGBB', 8, ch(5, 3), ch(2, 3), ch(0, 2)),
  def('GGGRRRBB', 8, ch(2, 3), ch(5, 3), ch(0, 2)), // Java palettes 4-6, MSX2 SCREEN 8
  def('BBGGGRRR', 8, ch(0, 3), ch(3, 3), ch(6, 2)),
  def('xxBBGGRR', 8, ch(0, 2), ch(2, 2), ch(4, 2)), // SMS
  def('xxRRGGBB', 8, ch(4, 2), ch(2, 2), ch(0, 2)),
  // 16-bit
  def('xRGB1555', 16, ch(10, 5), ch(5, 5), ch(0, 5)),
  def('xBGR1555', 16, ch(0, 5), ch(5, 5), ch(10, 5)),
  def('RGBx5551', 16, ch(11, 5), ch(6, 5), ch(1, 5)),
  def('BGRx5551', 16, ch(1, 5), ch(6, 5), ch(11, 5)),
  def('RGB565', 16, ch(11, 5), ch(5, 6), ch(0, 5)),
  def('BGR565', 16, ch(0, 5), ch(5, 6), ch(11, 5)),
  def('xRGB4444', 16, ch(8, 4), ch(4, 4), ch(0, 4)),
  def('xBGR4444', 16, ch(0, 4), ch(4, 4), ch(8, 4)), // Game Gear (LE)
  def('RGBx4444', 16, ch(12, 4), ch(8, 4), ch(4, 4)),
  def('BGRx4444', 16, ch(4, 4), ch(8, 4), ch(12, 4)),
  def('BGR333 MD', 16, ch(1, 3), ch(5, 3), ch(9, 3)), // Mega Drive CRAM ----BBB-GGG-RRR- (BE)
  def('GRB333 PCE', 16, ch(3, 3), ch(6, 3), ch(0, 3)), // PC Engine VCE -------GGGRRRBBB (LE), D144
  // 24/32-bit, memory byte order
  def('RGB24', 24, ch(16, 8), ch(8, 8), ch(0, 8)),
  def('BGR24', 24, ch(0, 8), ch(8, 8), ch(16, 8)),
  def('RGBA32', 32, ch(24, 8), ch(16, 8), ch(8, 8)),
  def('ARGB32', 32, ch(16, 8), ch(8, 8), ch(0, 8)),
  def('BGRA32', 32, ch(8, 8), ch(16, 8), ch(24, 8)),
  def('ABGR32', 32, ch(0, 8), ch(8, 8), ch(16, 8)),
]);

const BY_NAME = new Map(COLOR_FORMATS.map((f) => [f.name, f]));

/** @returns {ColorFormat} */
export function colorFormat(name) {
  const f = BY_NAME.get(name);
  if (!f) throw new RangeError(`colorFormat: unknown format ${name}`);
  return f;
}

export const EXPAND_MODES = Object.freeze(['replicate', 'shift']);

/**
 * Expands an n-bit channel value to 8 bits. 'replicate' repeats the bit pattern downwards
 * (5 bits: x<<3 | x>>2, so the maximum maps to 255); 'shift' only shifts left (Java 15bpp).
 */
export function expandChannel(v, bits, mode) {
  if (bits >= 8) return (v >>> (bits - 8)) & 0xff;
  let r = v << (8 - bits);
  if (mode === 'replicate') {
    for (let s = bits; s < 8; s *= 2) r |= r >>> s;
  }
  return r & 0xff;
}

/**
 * Converts a word (already assembled with the right endianness) to packed RGBA.
 * @param {ColorFormat} fmt
 * @param {number} word
 * @param {'replicate'|'shift'} [expand]
 */
export function colorToRGBA(fmt, word, expand = 'replicate') {
  const c = (k) => expandChannel((word >>> k.shift) & ((1 << k.bits) - 1), k.bits, expand);
  return rgba(c(fmt.r), c(fmt.g), c(fmt.b));
}

const lutCache = new Map();

/**
 * Lookup table word -> RGBA for formats up to 16 bits (256 or 65536 entries), cached.
 * @returns {Uint32Array}
 */
export function colorLut(fmt, expand = 'replicate') {
  if (fmt.bits > 16) throw new RangeError(`colorLut: ${fmt.name} is wider than 16 bits`);
  const key = `${fmt.name}/${expand}`;
  let lut = lutCache.get(key);
  if (!lut) {
    lut = new Uint32Array(1 << fmt.bits);
    for (let w = 0; w < lut.length; w++) lut[w] = colorToRGBA(fmt, w, expand);
    lutCache.set(key, lut);
  }
  return lut;
}

/**
 * Reads one color word of fmt.bits / 8 bytes starting at byte i. Missing bytes past the end read as 0.
 * Multi-byte words: 'be' = first byte is the most significant. 24/32-bit formats always read in memory
 * order (big-endian), whatever `endian` says.
 */
export function readWord(data, i, bytes, endian) {
  const n = data.length;
  const at = (k) => (i + k < n ? data[i + k] : 0);
  switch (bytes) {
    case 1:
      return at(0);
    case 2:
      return endian === 'le' ? at(0) | (at(1) << 8) : (at(0) << 8) | at(1);
    case 3:
      return (at(0) << 16) | (at(1) << 8) | at(2);
    default:
      return ((at(0) << 24) | (at(1) << 16) | (at(2) << 8) | at(3)) >>> 0;
  }
}
