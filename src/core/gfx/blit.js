// Integer zoom into a screen buffer measured in physical pixels (D16).
// Every source pixel becomes exactly zoom x zoom destination pixels; nothing is resampled.

/**
 * Copies src (srcW x srcH colors) into dst (dstW x dstH), magnified by an integer factor, anchored at
 * the top-left corner. The part of dst not covered by the image is filled with bg; the part of the
 * image that does not fit is cropped (D15).
 * @param {Uint32Array} src
 * @param {number} srcW
 * @param {number} srcH
 * @param {number} zoom positive integer
 * @param {Uint32Array} dst
 * @param {number} dstW
 * @param {number} dstH
 * @param {number} bg
 * @param {Uint32Array} [line] scratch buffer of at least dstW entries
 */
export function blitZoomed(src, srcW, srcH, zoom, dst, dstW, dstH, bg, line = new Uint32Array(dstW)) {
  if (!Number.isInteger(zoom) || zoom < 1) throw new RangeError(`blitZoomed: bad zoom ${zoom}`);
  const cols = Math.min(srcW, Math.ceil(dstW / zoom));
  const imageEnd = Math.min(cols * zoom, dstW);
  let y = 0;
  for (let sy = 0; sy < srcH && y < dstH; sy++) {
    const s = sy * srcW;
    if (zoom === 1) {
      line.set(src.subarray(s, s + cols));
    } else {
      for (let sx = 0; sx < cols; sx++) {
        const x0 = sx * zoom;
        line.fill(src[s + sx], x0, Math.min(x0 + zoom, dstW));
      }
    }
    line.fill(bg, imageEnd, dstW);
    for (let k = 0; k < zoom && y < dstH; k++, y++) {
      dst.set(line.subarray(0, dstW), y * dstW);
    }
  }
  if (y < dstH) dst.fill(bg, y * dstW, dstH * dstW);
}
