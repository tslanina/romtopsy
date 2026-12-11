// Palettes (D6, D7, D24). A palette is a Uint32Array of packed RGBA colors (rgba.js).
//
// buildPalette() returns the effective palette for a pixel depth: 2^depth entries, with the index XOR and
// the bank already applied, so applyPalette() is a plain lookup:
//   effective[i] = base[bank * 2^depth + (i ^ xor)]
// where base has 256 entries (false color, format, random, data) or 2^depth entries (gray ramps, no banks).

import { NO_DATA } from './decode.js';
import { rgba } from './rgba.js';
import { COLOR_FORMATS, colorFormat, colorLut, colorToRGBA, readWord } from './colorformat.js';

export { rgba } from './rgba.js';

export const PALETTE_KINDS = Object.freeze(['gray', 'gray-inverted', 'falsecolor', 'format', 'random', 'data']);

/** Color formats usable for a computed 'format' palette (the 8-bit index is the color word). */
export const PALETTE_FORMATS = Object.freeze(COLOR_FORMATS.filter((f) => f.bits === 8).map((f) => f.name));

/**
 * @typedef {{ name: string, rgba: Uint32Array }} Palette
 */

/**
 * Gray ramp from black to white over `size` entries (D6, D7).
 * @param {number} size number of entries, >= 2 (2^bpp)
 * @param {boolean} [invert]
 * @returns {Palette}
 */
export function gray(size, invert = false) {
  if (!Number.isInteger(size) || size < 2) throw new RangeError(`gray: bad size ${size}`);
  const out = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    const v = Math.round(((invert ? size - 1 - i : i) * 255) / (size - 1));
    out[i] = rgba(v, v, v);
  }
  return { name: invert ? 'gray-inverted' : 'gray', rgba: out };
}

/** Java palette 1: eight 32-level ramps; bits 7/6/5 = 0 enable R/G/B. */
export function falseColor() {
  const out = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = ((i & 0x1f) << 3) | (i >> 5);
    out[i] = rgba(i & 0x80 ? 0 : v, i & 0x40 ? 0 : v, i & 0x20 ? 0 : v);
  }
  return { name: 'falsecolor', rgba: out };
}

/** The 8-bit index interpreted as a color word (GGGRRRBB = Java palette 4). */
export function formatPalette(formatName, expand = 'replicate') {
  const cf = colorFormat(formatName);
  if (cf.bits !== 8) throw new RangeError(`formatPalette: ${formatName} is not an 8-bit format`);
  return { name: `format ${formatName}`, rgba: colorLut(cf, expand).slice() };
}

/** Deterministic random colors from a 32-bit seed (mulberry32). */
export function randomPalette(seed) {
  let a = seed | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const out = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = next();
    out[i] = rgba(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff);
  }
  return { name: `random ${seed >>> 0}`, rgba: out };
}

/**
 * 256 entries read from the data at `offset`, each a color word in `formatName`. Entries starting past
 * the end of the data get missingColor; a partial last entry reads missing bytes as 0.
 * Java "Pick Palette" = xBGR1555, big-endian, replicate.
 */
export function dataPalette(data, offset, formatName, endian, expand, missingColor) {
  const cf = colorFormat(formatName);
  const bytes = cf.bits / 8;
  const out = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const at = offset + i * bytes;
    out[i] = at < data.length ? colorToRGBA(cf, readWord(data, at, bytes, endian), expand) : missingColor;
  }
  return { name: `data ${formatName} @${offset}`, rgba: out };
}

/** Number of selectable banks for an indexed pixel depth (1 for 8bpp). */
export function bankCount(depth) {
  return depth >= 8 ? 1 : 256 >> depth;
}

/**
 * Effective palette for state.gfx.palette and a pixel depth (1..8 bits).
 * @param {{ kind: string, format: string, seed: number, offset: number,
 *           dataFormat: string, dataEndian: string, expand: string, xor: number, bank: number }} spec
 * @param {number} depth
 * @param {Uint8Array} data source of 'data' palettes
 * @param {number} missingColor color of 'data' entries past the end of data
 * @returns {Palette}
 */
export function buildPalette(spec, depth, data, missingColor) {
  const size = 1 << depth;
  let base;
  switch (spec.kind) {
    case 'gray':
      base = gray(size);
      break;
    case 'gray-inverted':
      base = gray(size, true);
      break;
    case 'falsecolor':
      base = falseColor();
      break;
    case 'format':
      base = formatPalette(spec.format, spec.expand);
      break;
    case 'random':
      base = randomPalette(spec.seed);
      break;
    case 'data':
      base = dataPalette(data, spec.offset, spec.dataFormat, spec.dataEndian, spec.expand, missingColor);
      break;
    default:
      throw new RangeError(`buildPalette: unknown kind ${spec.kind}`);
  }
  const banks = base.rgba.length === size ? 1 : bankCount(depth);
  const bank = Math.min(banks - 1, Math.max(0, spec.bank | 0));
  const xor = (spec.xor | 0) & (size - 1);
  const out = new Uint32Array(size);
  for (let i = 0; i < size; i++) out[i] = base.rgba[bank * size + (i ^ xor)];
  return { name: base.name, rgba: out };
}

/**
 * Maps indices to colors. NO_DATA and indices outside the palette get noDataColor.
 * @param {Uint16Array} indices
 * @param {Palette} palette
 * @param {Uint32Array} out
 * @param {number} noDataColor
 * @param {number} [count]
 */
export function applyPalette(indices, palette, out, noDataColor, count = indices.length) {
  const pal = palette.rgba;
  const n = pal.length;
  for (let i = 0; i < count; i++) {
    const v = indices[i];
    out[i] = v !== NO_DATA && v < n ? pal[v] : noDataColor;
  }
}
