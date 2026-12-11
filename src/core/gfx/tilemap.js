// Tilemaps (D144): the data at the position read as map entries, each naming a tile of a tile set (laid out as on
// the Tiles page) and optionally a palette and flips. A decoder layout (decode.js) whose rows are rows of map
// entries in real data bits, so scrolling, selection, hover, the minimap and the PNG export of the graphics views
// work on it unchanged. No DOM.

import { decodeRows, NO_DATA } from './decode.js';
import { tiles } from './tilelayout.js';

/**
 * Entry formats: bytes, endian, tile [shift, bits], pal [shift, bits] or null, h / v flip bits (-1: none), extra
 * tile bits (WonderSwan Color: bit 13 adds 512).
 */
export const MAP_FORMATS = Object.freeze([
  { id: 'u8', name: '8-bit tile number (GB, NES, MSX…)', bytes: 1, endian: 'le', tile: [0, 8], pal: null, h: -1, v: -1 },
  { id: 'u16le', name: '16-bit tile number, LE', bytes: 2, endian: 'le', tile: [0, 16], pal: null, h: -1, v: -1 },
  { id: 'u16be', name: '16-bit tile number, BE', bytes: 2, endian: 'be', tile: [0, 16], pal: null, h: -1, v: -1 },
  { id: 'sms', name: 'Master System / Game Gear', bytes: 2, endian: 'le', tile: [0, 9], pal: [11, 1], h: 9, v: 10 },
  { id: 'md', name: 'Mega Drive', bytes: 2, endian: 'be', tile: [0, 11], pal: [13, 2], h: 11, v: 12 },
  { id: 'snes', name: 'SNES', bytes: 2, endian: 'le', tile: [0, 10], pal: [10, 3], h: 14, v: 15 },
  { id: 'gba', name: 'Game Boy Advance (text BG)', bytes: 2, endian: 'le', tile: [0, 10], pal: [12, 4], h: 10, v: 11 },
  { id: 'pce', name: 'PC Engine (BAT)', bytes: 2, endian: 'le', tile: [0, 12], pal: [12, 4], h: -1, v: -1 },
  { id: 'ngp', name: 'Neo Geo Pocket / Color', bytes: 2, endian: 'le', tile: [0, 9], pal: [9, 4], h: 15, v: 14 },
  { id: 'ws', name: 'WonderSwan / Color', bytes: 2, endian: 'le', tile: [0, 9], pal: [9, 4], h: 14, v: 15, bank: 13 },
  { id: 'custom', name: 'Custom bit fields', custom: true },
]);
export const MAP_FORMAT_IDS = Object.freeze(MAP_FORMATS.map((f) => f.id));
export const MAP_MAX_WIDTH = 256;

/** The entry format of the view params (custom: from the params' own fields). */
export function mapFormat(params) {
  const f = MAP_FORMATS.find((x) => x.id === params.format) ?? MAP_FORMATS[0];
  if (!f.custom) return f;
  const bits = params.cBytes * 8;
  const inRange = (b) => (b >= 0 && b < bits ? b : -1);
  return {
    id: 'custom', name: 'Custom', bytes: params.cBytes, endian: params.cEndian,
    tile: [0, Math.min(bits, params.cTileBits)],
    pal: params.cPalBits > 0 ? [params.cPalShift, params.cPalBits] : null,
    h: inRange(params.cH), v: inRange(params.cV),
  };
}

const field = (w, [shift, bits]) => (w >>> shift) & ((1 << bits) - 1);

/** The fields of one entry word. */
export function decodeEntry(f, w) {
  let tile = field(w, f.tile);
  if (f.bank !== undefined && (w >>> f.bank) & 1) tile += 512;
  return { tile, pal: f.pal ? field(w, f.pal) : 0, h: f.h >= 0 && ((w >>> f.h) & 1) === 1, v: f.v >= 0 && ((w >>> f.v) & 1) === 1 };
}

export function readEntry(data, at, f) {
  if (f.bytes === 1) return data[at];
  return f.endian === 'be' ? (data[at] << 8) | data[at + 1] : data[at] | (data[at + 1] << 8);
}

/**
 * Decoder layout of a tilemap.
 * @param {object} params state.views.tilemap: { width, tilesAt, tileBase, ... }
 * @param {{ tl: object, fmt: object }} tileset the tile layout and pixel format of the Tiles page (tilesetup.js)
 * @param {number} depth bits per pixel of the tiles (indexed), for palette banks
 * @param {{ bank: number, gray: boolean }} pal the palette bank chosen in the panel; gray: one ramp, no banks
 * @returns {object} a layout for decodeRows (kind 'tilemap', with decode and entryAt)
 */
export function tilemapLayout(params, tileset, depth, pal) {
  const f = mapFormat(params);
  const { tl, fmt } = tileset;
  const cols = Math.max(1, Math.min(MAP_MAX_WIDTH, params.width));
  const entryBits = f.bytes * 8;
  const { tileW, tileH, tileBits } = tl;
  const one = tiles(tl, 1);
  const size = 1 << depth;
  const gray = pal.gray || depth >= 8;
  const scale = pal.gray && depth < 8 ? 255 / (size - 1) : 1;
  const lay = {
    kind: 'tilemap',
    width: cols * tileW,
    rowHeight: tileH,
    rowBits: cols * entryBits,
    tilesPerRow: cols,
    format: f,
    /** the entry of the image pixel (x, y of a row): its bit in the row */
    bitOffset: (x) => Math.floor(x / tileW) * entryBits,
    decode(data, phaseBits, firstRow, rowCount, out, noData) {
      const cache = new Map(); // tile number -> its pixels (indices or colors)
      const buf = fmt.indexed ? new Uint16Array(tileW * tileH) : new Uint32Array(tileW * tileH);
      const W = cols * tileW;
      const tileAt = (t) => {
        let px = cache.get(t);
        if (px) return px;
        const n = t - params.tileBase;
        if (n < 0) {
          px = null;
        } else {
          decodeRows(data, params.tilesAt * 8 + n * tileBits, 0, 1, fmt, one, buf, noData);
          px = buf.slice();
        }
        cache.set(t, px);
        return px;
      };
      for (let r = 0; r < rowCount; r++) {
        const rowStart = phaseBits + (firstRow + r) * lay.rowBits;
        for (let c = 0; c < cols; c++) {
          const bit = rowStart + c * entryBits;
          const o0 = r * tileH * W + c * tileW;
          const at = bit >> 3;
          if (bit < 0 || at + f.bytes > data.length) {
            for (let y = 0; y < tileH; y++) out.fill(noData, o0 + y * W, o0 + y * W + tileW);
            continue;
          }
          const e = decodeEntry(f, readEntry(data, at, f));
          const px = tileAt(e.tile);
          const add = fmt.indexed && !gray ? ((e.pal + pal.bank) * size) & 0xff : 0;
          for (let y = 0; y < tileH; y++) {
            const sy = e.v ? tileH - 1 - y : y;
            const o = o0 + y * W;
            for (let x = 0; x < tileW; x++) {
              if (!px) { out[o + x] = noData; continue; }
              const v = px[sy * tileW + (e.h ? tileW - 1 - x : x)];
              out[o + x] = v === noData || !fmt.indexed ? v : scale !== 1 ? Math.round(v * scale) : (add + v) & 0xff;
            }
          }
        }
      }
    },
    /** the entry under an image pixel x of a row starting at rowStart: { at, word, tile, pal, h, v } */
    entryAt(data, rowStart, x) {
      const bit = rowStart + Math.floor(x / tileW) * entryBits;
      const at = bit >> 3;
      if (bit < 0 || at + f.bytes > data.length) return null;
      const word = readEntry(data, at, f);
      return { at, word, ...decodeEntry(f, word) };
    },
  };
  return lay;
}

/**
 * The pixel format the graphics view sees: entries are read by the layout, so read() only serves the minimap
 * thumbnail (the tile number) and locate() is the identity (row bits are real data bits).
 */
export function tilemapFormat(tileFmt) {
  return {
    kind: 'tilemap',
    indexed: tileFmt.indexed,
    bpp: tileFmt.indexed ? 8 : tileFmt.bpp,
    read: (data, pos) => (pos < 0 || pos >> 3 >= data.length ? -1 : data[pos >> 3]),
    locate: (pos) => pos,
  };
}

export { NO_DATA };
