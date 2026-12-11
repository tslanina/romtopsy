// Layouts: where pixel (x, y) of the image lives in the bit stream.
//
// The image is a sequence of rows; a row is rowHeight pixel lines tall (1 for linear, tile height for
// tiles) and occupies rowBits bits. Row r starts at bit phaseBits + r * rowBits (see decode.js).
// bitOffset(x, y) is relative to the start of the row, with 0 <= x < width, 0 <= y < rowHeight.

export const MAX_WIDTH = 8192;

/**
 * Linear bitmap: a continuous bit stream, no padding at the end of a line (as in the Java version).
 * @param {number} width image width in pixels
 * @param {number} bpp bits per pixel of the pixel format
 */
export function linear(width, bpp) {
  if (!Number.isInteger(width) || width < 1 || width > MAX_WIDTH) {
    throw new RangeError(`linear: bad width ${width}`);
  }
  return Object.freeze({
    kind: 'linear',
    width,
    bpp,
    rowHeight: 1,
    rowBits: width * bpp,
    bitOffset: (x, _y) => x * bpp,
  });
}
