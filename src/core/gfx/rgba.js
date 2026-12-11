// Packed colors: uint32 values laid out in memory as R,G,B,A bytes, so a Uint32Array view over
// ImageData.data can be written directly.

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

/** Packs a color so that its in-memory byte order is R, G, B, A. */
export function rgba(r, g, b, a = 255) {
  return LITTLE_ENDIAN
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

/** Bits of the alpha channel in a packed color. */
export const ALPHA_MASK = rgba(0, 0, 0, 255);

/** Inverse of rgba(): [r, g, b, a]. */
export function unpackRGBA(c) {
  return LITTLE_ENDIAN
    ? [c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24]
    : [c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff];
}
