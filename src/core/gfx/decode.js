// Decoding a range of image rows into a buffer of palette indices, and the scroll position model.
//
// Position model (D10, D17):
//   anchorBits  a bit position where some row starts (set by an explicit offset, kept while scrolling);
//   posBits     the first visible bit = offset * 8 + offsetBit (>= 0).
// Row r starts at phaseBits + r * rowBits, with phaseBits = anchorBits mod rowBits shifted into
// (-rowBits, 0], i.e. row 0 is the row that contains the first bit of the data. When phaseBits < 0 row 0
// starts before the data and its leading pixels are empty, so every byte is reachable by scrolling to
// the top whatever the alignment. The top visible row is the row that contains posBits.

import { SPREAD_LO, SPREAD_HI } from './pixelformat.js';

/** Index value for pixels outside the data. */
export const NO_DATA = 0xffff;

/**
 * @param {number} posBits first visible bit, >= 0
 * @param {number} anchorBits a row start, >= 0
 * @param {{ rowBits: number }} layout
 * @returns {{ phaseBits: number, firstRow: number }}
 */
export function viewPosition(posBits, anchorBits, layout) {
  const m = anchorBits % layout.rowBits;
  const phaseBits = m === 0 ? 0 : m - layout.rowBits;
  return { phaseBits, firstRow: rowOfBits(posBits, phaseBits, layout) };
}

// A layout may reorder its rows (D146: the ZX Spectrum screen): rowMap(row) is the row of the data shown as image
// row `row`. It must be its own inverse, so the same function also gives the image row of a data row.

/** Bit position of the start of row `row` (may be negative for row 0). */
export function rowStartBits(phaseBits, row, layout) {
  return phaseBits + (layout.rowMap ? layout.rowMap(row) : row) * layout.rowBits;
}

/** The image row that shows the data bit `bits`. */
export function rowOfBits(bits, phaseBits, layout) {
  const r = Math.floor((bits - phaseBits) / layout.rowBits);
  return layout.rowMap ? layout.rowMap(r) : r;
}

/**
 * Real stream bit where the data of image pixel (x, line) starts, line counted from the top of row 0
 * (line = row * rowHeight + y). -1 when it is before the data; callers compare with the data size.
 */
export function locatePixel(fmt, layout, phaseBits, x, line) {
  const row = Math.floor(line / layout.rowHeight);
  const pos = rowStartBits(phaseBits, row, layout) + layout.bitOffset(x, line - row * layout.rowHeight);
  return pos < 0 ? -1 : fmt.locate(pos);
}

/** Number of rows from row 0 that contain at least one bit of data. */
export function totalRows(dataBytes, phaseBits, layout) {
  return Math.max(0, Math.ceil((dataBytes * 8 - phaseBits) / layout.rowBits));
}

/**
 * Decodes rows [firstRow, firstRow + rowCount) into out, row-major, layout.width pixels per line,
 * rowCount * layout.rowHeight lines. Indexed formats produce palette indices (out: Uint16Array), direct
 * formats packed RGBA colors (out: Uint32Array). Pixels outside the data get noData.
 * @param {Uint8Array} data
 * @param {number} phaseBits
 * @param {number} firstRow
 * @param {number} rowCount
 * @param {{ kind: string, bpp: number, indexed: boolean, read(data: Uint8Array, bitPos: number): number }} fmt
 * @param {{ kind: string, width: number, rowHeight: number, rowBits: number,
 *           bitOffset(x: number, y: number): number }} layout
 * @param {Uint16Array|Uint32Array} out
 * @param {number} [noData] NO_DATA for indices; a color for direct formats
 */
export function decodeRows(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData = NO_DATA) {
  const need = layout.width * layout.rowHeight * rowCount;
  if (out.length < need) throw new RangeError(`decodeRows: out has ${out.length}, needs ${need}`);
  if (layout.decode) { // a layout that decodes itself (the tilemap, D144: a row of map entries -> rows of tiles)
    layout.decode(data, phaseBits, firstRow, rowCount, out, noData);
    return;
  }
  if (fmt.kind === 'packed' && fmt.bpp === 8 && layout.kind === 'linear' && !layout.rowMap && (phaseBits & 7) === 0) {
    decodeLinear8(data, phaseBits / 8, firstRow, rowCount, layout.width, out, noData);
  } else if (layout.kind === 'tiles') {
    decodeTiles(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData);
  } else if (layout.kind === 'linear' && fmt.run) {
    // A linear row is one run of consecutive pixels.
    const { width } = layout;
    for (let r = 0; r < rowCount; r++) {
      fmt.run(data, rowStartBits(phaseBits, firstRow + r, layout), width, out, r * width, noData);
    }
  } else {
    decodeRowsGeneric(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData);
  }
}

/** Reference implementation: one fmt.read per pixel. Exported for tests. */
export function decodeRowsGeneric(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData = NO_DATA) {
  const { width, rowHeight } = layout;
  const limit = layout.limitBits ?? Infinity;
  const tileW = layout.tile?.tileW ?? width;
  const tileBits = layout.tile?.tileBits ?? 0;
  let o = 0;
  for (let r = 0; r < rowCount; r++) {
    const rowStart = rowStartBits(phaseBits, firstRow + r, layout);
    for (let y = 0; y < rowHeight; y++) {
      for (let x = 0; x < width; x++) {
        if (limit !== Infinity && rowStart + Math.floor(x / tileW) * tileBits >= limit) {
          out[o++] = noData;
          continue;
        }
        const v = fmt.read(data, rowStart + layout.bitOffset(x, y));
        out[o++] = v < 0 ? noData : v;
      }
    }
  }
}

/**
 * Maximal runs [x0, length] of a tile line whose pixels are consecutive in the stream
 * (xoffset[x + 1] = xoffset[x] + step).
 */
function tileRuns(xoffset, step) {
  const runs = [];
  let x0 = 0;
  for (let x = 1; x <= xoffset.length; x++) {
    if (x === xoffset.length || xoffset[x] !== xoffset[x - 1] + step) {
      runs.push(x0, x - x0);
      x0 = x;
    }
  }
  return runs;
}

// Tile rows: per line y of a tile row, tile by tile; offsets come from the tile layout tables.
function decodeTiles(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData) {
  if (fmt.kind === 'planar-offsets') decodeTilesPlanar(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData);
  else if (fmt.run) decodeTilesRuns(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData);
  else decodeRowsGeneric(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData);
}

// Packed and direct: each consecutive run of a tile line through fmt.run().
function decodeTilesRuns(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData) {
  const { tilesPerRow, rowHeight } = layout;
  const { tileW, tileBits, xoffset, yoffset } = layout.tile;
  const runs = tileRuns(xoffset, fmt.bpp);
  let o = 0;
  for (let r = 0; r < rowCount; r++) {
    const rowStart = rowStartBits(phaseBits, firstRow + r, layout);
    for (let y = 0; y < rowHeight; y++) {
      const lineStart = rowStart + yoffset[y];
      for (let t = 0; t < tilesPerRow; t++, o += tileW) {
        const tileLine = lineStart + t * tileBits;
        for (let k = 0; k < runs.length; k += 2) {
          const x0 = runs[k];
          fmt.run(data, tileLine + xoffset[x0], runs[k + 1], out, o + x0, noData);
        }
      }
    }
  }
}

// Planar with plane offsets: groups of 8 stream-consecutive pixels at a byte boundary, with every plane
// at a whole-byte offset, take one byte per plane and spread it into 8 pixels at once; the rest per pixel.
function decodeTilesPlanar(data, phaseBits, firstRow, rowCount, fmt, layout, out, noData) {
  const { tilesPerRow, rowHeight } = layout;
  const { tileW, tileBits, xoffset, yoffset } = layout.tile;
  const { planes, offsets: po, shifts: sh } = fmt;
  const n = data.length;
  const end = n * 8;
  const limit = layout.limitBits ?? Infinity; // gfx_layout total (D67): tiles starting here do not exist
  const planesAligned = po.every((v) => v % 8 === 0);
  // fast[x] = 1 when pixels x..x+7 are stream-consecutive (checked once per layout)
  const fast = new Uint8Array(tileW);
  if (planesAligned) {
    for (let x = 0; x + 8 <= tileW; x++) {
      let ok = 1;
      for (let k = 1; k < 8 && ok; k++) if (xoffset[x + k] !== xoffset[x] + k) ok = 0;
      fast[x] = ok;
    }
  }
  const poBytes = Float64Array.from(po, (v) => Math.floor(v / 8));
  let o = 0;
  for (let r = 0; r < rowCount; r++) {
    const rowStart = rowStartBits(phaseBits, firstRow + r, layout);
    for (let y = 0; y < rowHeight; y++) {
      const lineStart = rowStart + yoffset[y];
      for (let t = 0; t < tilesPerRow; t++) {
        const tileLine = lineStart + t * tileBits;
        if (rowStart + t * tileBits >= limit) {
          out.fill(noData, o, o + tileW);
          o += tileW;
          continue;
        }
        let x = 0;
        while (x < tileW) {
          const base = tileLine + xoffset[x];
          if (fast[x] === 1 && (base & 7) === 0 && base >= 0 && base + 8 <= end) {
            const i = base >> 3;
            let lo = 0;
            let hi = 0;
            for (let p = 0; p < planes; p++) {
              const j = i + poBytes[p];
              const b = j < n ? data[j] : 0;
              lo |= SPREAD_LO[b] << sh[p];
              hi |= SPREAD_HI[b] << sh[p];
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
            x += 8;
            continue;
          }
          if (base < 0 || base >= end) {
            out[o++] = noData;
          } else {
            let v = 0;
            for (let p = 0; p < planes; p++) {
              const q = base + po[p];
              const j = Math.floor(q / 8);
              if (j < n && (data[j] & (0x80 >>> (q & 7))) !== 0) v |= 1 << sh[p];
            }
            out[o++] = v;
          }
          x++;
        }
      }
    }
  }
}

function decodeLinear8(data, phaseBytes, firstRow, rowCount, width, out, noData) {
  const n = width * rowCount;
  const start = phaseBytes + firstRow * width; // may be negative (partial row 0)
  const lead = Math.min(n, Math.max(0, -start));
  out.fill(noData, 0, lead);
  const from = start + lead;
  const avail = Math.max(0, Math.min(n - lead, data.length - from));
  if (avail > 0) out.set(data.subarray(from, from + avail), lead);
  out.fill(noData, lead + avail, n);
}
