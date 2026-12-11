// Tile layouts in the MAME gfx_layout model (D27): all offsets in bits, bit 0 = MSB of byte 0.
//   pixel (x, y) of the tile at bit position T has its value bits at T + yoffset[y] + xoffset[x] + planeoffset[p]
// For packed and direct formats there are no planes: the pixel value is read by the pixel format at
// T + yoffset[y] + xoffset[x] (planeoffset is null).
// Unlike MAME, planeoffset[p] here is the plane of index bit p (MAME lists the MSB plane first); the
// pixel format's plane order decides which end of the index plane 0 is.

import { colorFormat } from './colorformat.js';

export const TILE_PRESETS = Object.freeze([8, 16, 24, 32, 48, 64]); // square tiles, Java presets
export const MAX_TILE = 256;
export const PLANE_LAYOUTS = Object.freeze(['row', 'tile', 'pairs']);

/**
 * Offsets of one basic (sub)tile w x h.
 * planar 'row':   each row is groups of `planes` units (unit = 8 or 16 pixels), as in linear planar
 *                 (SMS/GG 4bpp, Game Boy / SNES 2bpp);
 * planar 'tile':  plane p is a whole w x h bit block (NES);
 * planar 'pairs': planes in pairs; a pair is h rows of (even plane w bits, odd plane w bits)
 *                 (SNES / PC Engine 4bpp, SNES 8bpp).
 */
function basicTile(w, h, pixel, planeLayout) {
  const xo = new Int32Array(w);
  const yo = new Int32Array(h);
  if (pixel.kind !== 'planar') {
    const bpp = pixel.kind === 'packed' ? pixel.bpp : colorFormat(pixel.color).bits;
    for (let x = 0; x < w; x++) xo[x] = x * bpp;
    for (let y = 0; y < h; y++) yo[y] = y * w * bpp;
    return { xo, yo, po: null, bits: w * h * bpp };
  }
  const planes = pixel.planes;
  const po = new Int32Array(planes);
  let bits;
  switch (planeLayout) {
    case 'tile':
      for (let x = 0; x < w; x++) xo[x] = x;
      for (let y = 0; y < h; y++) yo[y] = y * w;
      for (let p = 0; p < planes; p++) po[p] = p * w * h;
      bits = planes * w * h;
      break;
    case 'pairs':
      for (let x = 0; x < w; x++) xo[x] = x;
      for (let y = 0; y < h; y++) yo[y] = y * 2 * w;
      for (let p = 0; p < planes; p++) po[p] = (p >> 1) * 2 * w * h + (p & 1) * w;
      bits = Math.ceil(planes / 2) * 2 * w * h;
      break;
    default: {
      // 'row'
      const unit = pixel.unit * 8;
      const rowBits = Math.ceil(w / unit) * planes * unit;
      for (let x = 0; x < w; x++) xo[x] = Math.floor(x / unit) * planes * unit + (x % unit);
      for (let y = 0; y < h; y++) yo[y] = y * rowBits;
      for (let p = 0; p < planes; p++) po[p] = p * unit;
      bits = h * rowBits;
    }
  }
  return { xo, yo, po, bits };
}

/**
 * Builds the layout of one tile from the tiles view parameters and the pixel format spec (state.gfx.pixel).
 * A compound tile (D9) is (tileW/subW) x (tileH/subH) sub-tiles stored one after another, in rows
 * ('row': left to right, then down) or columns ('col': top to bottom, then right).
 * @param {{ tileW: number, tileH: number, subW: number, subH: number, subOrder: 'row'|'col',
 *           planeLayout: string }} t
 * @param {object} pixel
 * @returns {{ tileW: number, tileH: number, subW: number, subH: number, planeoffset: Int32Array|null,
 *             xoffset: Int32Array, yoffset: Int32Array, tileBits: number }}
 */
export function tileLayout(t, pixel) {
  const { tileW, tileH } = t;
  const divides = tileW % t.subW === 0 && tileH % t.subH === 0; // otherwise not compound
  const subW = divides ? t.subW : tileW;
  const subH = divides ? t.subH : tileH;
  const cols = tileW / subW;
  const rows = tileH / subH;
  const sub = basicTile(subW, subH, pixel, t.planeLayout);
  const xstep = t.subOrder === 'col' ? rows * sub.bits : sub.bits; // bits between horizontally adjacent sub-tiles
  const ystep = t.subOrder === 'col' ? sub.bits : cols * sub.bits; // ... vertically adjacent
  const xoffset = new Int32Array(tileW);
  const yoffset = new Int32Array(tileH);
  for (let x = 0; x < tileW; x++) xoffset[x] = Math.floor(x / subW) * xstep + sub.xo[x % subW];
  for (let y = 0; y < tileH; y++) yoffset[y] = Math.floor(y / subH) * ystep + sub.yo[y % subH];
  return { tileW, tileH, subW, subH, planeoffset: sub.po, xoffset, yoffset, tileBits: cols * rows * sub.bits };
}

/**
 * Decoder layout (see decode.js) of a tile image: one row = tilesPerRow tiles stored one after another.
 * @param {ReturnType<typeof tileLayout>} tl
 * @param {number} tilesPerRow
 */
export function tiles(tl, tilesPerRow) {
  const { tileW, tileBits, xoffset, yoffset } = tl;
  return {
    kind: 'tiles',
    width: tilesPerRow * tileW,
    rowHeight: tl.tileH,
    rowBits: tilesPerRow * tileBits,
    tilesPerRow,
    tile: tl,
    // gfx_layout total (D67): tiles from this bit on do not exist
    limitBits: tl.count !== undefined ? tl.count * tileBits : undefined,
    bitOffset(x, y) {
      const t = Math.floor(x / tileW);
      return t * tileBits + xoffset[x - t * tileW] + yoffset[y];
    },
  };
}
