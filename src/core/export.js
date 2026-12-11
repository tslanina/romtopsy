// Export helpers (D51, D52): the image area visible in a graphics view decoded at x1, file names.

import { decodeRows } from './gfx/decode.js';
import { applyPalette } from './gfx/palette.js';

export const TRANSPARENT = 0; // rgba(0, 0, 0, 0): pixels outside the data in an exported PNG

const hex = (n) => n.toString(16).toUpperCase();

/** File name without its extension ('data' when there is none). */
export function baseName(name) {
  const s = String(name ?? '').replace(/\.[^.]*$/, '');
  return s || 'data';
}

export const pngName = (source, offset, w, h) => `${baseName(source)}_${hex(offset)}_${w}x${h}.png`;
export const binName = (source, start, length) => `${baseName(source)}_${hex(start)}_${hex(length)}.bin`;

/**
 * Data pixels visible in a canvas of W x H device pixels: columns and rows that are at least partly
 * visible, rows limited to those that hold data.
 * @returns {{ width: number, rows: number, height: number }}
 */
export function visibleArea(W, H, zoom, lay, firstRow, totalRows) {
  const width = Math.min(lay.width, Math.ceil(W / zoom));
  const rows = Math.max(0, Math.min(Math.ceil(H / (zoom * lay.rowHeight)), totalRows - firstRow));
  return { width, rows, height: rows * lay.rowHeight };
}

/**
 * Decodes `rows` layout rows from `firstRow` and crops them to `width` columns: RGBA (rgba.js packing),
 * pixels outside the data transparent.
 * @param {{ rgba: Uint32Array }|null} palette for indexed formats
 * @returns {Uint32Array} width * rows * rowHeight pixels
 */
export function decodeImage(data, phaseBits, firstRow, rows, width, fmt, lay, palette) {
  const full = lay.width * lay.rowHeight * rows;
  const colors = new Uint32Array(full);
  if (fmt.indexed) {
    const indices = new Uint16Array(full);
    decodeRows(data, phaseBits, firstRow, rows, fmt, lay, indices);
    applyPalette(indices, palette, colors, TRANSPARENT, full);
  } else {
    decodeRows(data, phaseBits, firstRow, rows, fmt, lay, colors, TRANSPARENT);
  }
  if (width === lay.width) return colors;
  const h = lay.rowHeight * rows;
  const out = new Uint32Array(width * h);
  for (let y = 0; y < h; y++) out.set(colors.subarray(y * lay.width, y * lay.width + width), y * width);
  return out;
}
