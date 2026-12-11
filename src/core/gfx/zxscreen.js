// The ZX Spectrum screen (D146) on the Linear graphics page: the rows in the order of the screen memory (the screen
// is three thirds, each 8 character rows, and the lines of a character row lie 256 bytes apart), and whole screens
// colored by their attributes. No DOM.

import { rgba } from './rgba.js';

export const ZX_LINES = 192;
const ATTR_ROWS = 24;  // 768 bytes of attributes: 24 rows of 256 px at 1 bpp
const W = 256;

/** The data line of screen line y (0-191): bits y5-y3 and y2-y0 swap places, so it is its own inverse. */
export const zxLine = (y) => (y & 0xc0) | ((y & 7) << 3) | ((y >> 3) & 7);

/** The row of the anchor (a row start the user chose, e.g. by typing the offset of the screen). */
function anchorRowOf(anchorBits, rowBits) {
  const m = anchorBits % rowBits;
  const phase = m === 0 ? 0 : m - rowBits;
  return (anchorBits - phase) / rowBits;
}

/** rowMap (decode.js) for groups of `group` rows from the anchor row: the first 192 of each in screen order. */
export function zxRowMap(anchorRow, group) {
  return (row) => {
    const k = row - anchorRow;
    const g = Math.floor(k / group);
    const i = k - g * group;
    return i < ZX_LINES ? anchorRow + g * group + zxLine(i) : row;
  };
}

/** A linear layout (layout.js) with its rows in screen order: a screen every 192 rows from the anchor. */
export function zxRows(lay, anchorBits) {
  return Object.freeze({ ...lay, rowMap: zxRowMap(anchorRowOf(anchorBits, lay.rowBits), ZX_LINES) });
}

// the 15 colors: bit 0 blue, bit 1 red, bit 2 green; normal and BRIGHT
const LEVEL = [0xd7, 0xff];
export const ZX_COLORS = [0, 1].map((b) => Array.from({ length: 8 }, (_, c) =>
  rgba(c & 2 ? LEVEL[b] : 0, c & 4 ? LEVEL[b] : 0, c & 1 ? LEVEL[b] : 0)));
const INK = ZX_COLORS[0][7];
const PAPER = ZX_COLORS[0][0];

/** One bit of the data at a bit position (MSB first), -1 outside. */
function bitAt(data, pos) {
  if (pos < 0) return -1;
  const i = Math.floor(pos / 8);
  return i < data.length ? (data[i] >> (7 - (pos & 7))) & 1 : -1;
}

/** A byte at a bit position (not byte aligned when the view starts mid-byte), -1 outside. */
function byteAt(data, pos) {
  if (pos < 0) return -1;
  const i = Math.floor(pos / 8);
  const s = pos & 7;
  if (i >= data.length) return -1;
  return s === 0 ? data[i] : ((data[i] << s) | ((data[i + 1] ?? 0) >> (8 - s))) & 0xff;
}

/**
 * Whole screens of 6912 bytes (the bitmap, then 768 bytes of attributes) as the Spectrum shows them: groups of 216
 * rows of 256 px at 1 bpp from the anchor, the first 192 the bitmap in screen order with each pixel in the INK or
 * PAPER of its 8×8 cell (BRIGHT; FLASH shown still), the 24 after them the attribute bytes as raw bits. Direct
 * colors out: use it with zxAttrFormat().
 */
export function zxAttrLayout(anchorBits) {
  const group = ZX_LINES + ATTR_ROWS;
  const anchorRow = anchorRowOf(anchorBits, W);
  const rowMap = zxRowMap(anchorRow, group);
  return Object.freeze({
    kind: 'linear',
    width: W,
    bpp: 1,
    rowHeight: 1,
    rowBits: W,
    rowMap,
    bitOffset: (x) => x,
    decode(data, phaseBits, firstRow, rowCount, out, noData) {
      for (let r = 0; r < rowCount; r++) {
        const row = firstRow + r;
        const k = row - anchorRow;
        const g = Math.floor(k / group);
        const i = k - g * group;
        const lineBits = phaseBits + rowMap(row) * W;
        const attrBits = i < ZX_LINES ? phaseBits + (anchorRow + g * group + ZX_LINES) * W + (i >> 3) * W : -1;
        const o = r * W;
        for (let x = 0; x < W; x++) {
          const bit = bitAt(data, lineBits + x);
          if (bit < 0) { out[o + x] = noData; continue; }
          if (attrBits < 0) { out[o + x] = bit ? INK : PAPER; continue; }
          let a = byteAt(data, attrBits + (x >> 3) * 8);
          if (a < 0) a = 0x38; // no attributes: black on white
          out[o + x] = ZX_COLORS[(a >> 6) & 1][bit ? a & 7 : (a >> 3) & 7];
        }
      }
    },
  });
}

/** The pixel format of zxAttrLayout: direct colors (read: the bit without its attribute, for the minimap). */
export function zxAttrFormat() {
  return {
    kind: 'zx-attr',
    indexed: false,
    bpp: 1,
    read: (data, pos) => { const b = bitAt(data, pos); return b < 0 ? -1 : b ? INK : PAPER; },
    locate: (pos) => pos,
  };
}
