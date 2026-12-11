// Application state: JSON-serializable, changed only through reduce().

import { MAX_WIDTH } from './gfx/layout.js';
import { MAX_TILE, PLANE_LAYOUTS } from './gfx/tilelayout.js';
import { MAX_LAYOUT_TEXT } from './gfx/gfxlayout.js';
import { PACKED_BPP, PLANAR_PLANES, PLANAR_UNITS } from './gfx/pixelformat.js';
import { COLOR_FORMATS, EXPAND_MODES } from './gfx/colorformat.js';
import { PALETTE_KINDS, PALETTE_FORMATS } from './gfx/palette.js';
import { BREAK_MODES, TEXT_LAYOUTS } from './text.js';
import { isEncodingId } from './encodings.js';
import { REL_UNITS, PTR_SIZES, PTR_ALIGNS } from './search.js';
import { MAP_FORMAT_IDS, MAP_MAX_WIDTH } from './gfx/tilemap.js';
import { defaultPipeline, sanitizePipeline } from './transforms.js';
import { AUDIO_FORMATS } from './audio/audio.js';
import { CPU_IDS } from './disasm/index.js';
import { FAMILIES } from './compress/index.js';
import { sanitizeSpec } from './tabletypes.js';
import { sanitizeDef, MAX_DEFS } from './records.js';

// D154: the classes of tables the Tables page can show (core/analysis/tables.js classify), plus all / bounded
export const TABLE_KINDS = Object.freeze(['all', 'mine', 'bounded', 'maps', 'functions', 'records', 'pointers', 'offsets', 'text', 'periodic', 'ascending', 'descending', 'constant', 'values']);

export const ZOOM_LEVELS = Object.freeze([1, 2, 4, 8, 16]);
export const STATS_LAGS = Object.freeze([64, 256, 1024, 4096, 16384, 65536]); // D188: the longest lag of the periodicity

export const MAX_TILES_PER_ROW = 256;
export const GRID_MODES = Object.freeze(['off', 'tiles', 'sub']);

export const VIEW_DEFAULTS = Object.freeze({
  // D64, D65: comparison settings of its own; sel = selected step ('', 'combine', 'common:i', 'src:s:i')
  pipeline: Object.freeze({
    width: 128,
    zoom: 2,
    pixel: Object.freeze({ kind: 'packed', bpp: 4, order: 'msb', planes: 4, unit: 1, planeOrder: 'lsb', color: 'xBGR1555', endian: 'le', expand: 'replicate' }),
    palette: 'gray',
    show: 'gfx',
    layout: 'split',
    compare: 'step',
    sel: '',
    target: 'generic',   // D66: regularity score target (core/regularity.js TARGETS)
    scope: 'whole',      // whole | visible | selection
    arrange: 'linear',   // D67: 'linear' (width, format above) | 'tiles' (the layout of the Tiles page)
    tilesPerRow: 16,
  }),
  'gfx-linear': Object.freeze({ width: 320, zoom: 2, rows: 'linear' }), // Java defaults; rows: D146
  'gfx-tiles': Object.freeze({
    tileW: 8,
    tileH: 8,
    subW: 8,             // sub-tile = tile: not compound (D9)
    subH: 8,
    subOrder: 'row',     // compound: sub-tiles in rows ('row') or columns ('col')
    planeLayout: 'row',  // planar: 'row' | 'tile' | 'pairs' (D28)
    tilesPerRow: 16,     // D29
    zoom: 2,
    grid: 'off',         // D30
    layoutMode: 'builtin', // D67: 'builtin' (fields above) | 'gfx' (MAME gfx_layout text)
    layoutText: '',
    layoutName: '',      // layout of the text to use ('' = the first one)
  }),
  // D144: entry format, entries per row, tile set offset, number of its first tile; c*: custom bit fields
  tilemap: Object.freeze({ format: 'gba', width: 32, tilesAt: 0, tileBase: 0, zoom: 2,
    cBytes: 2, cEndian: 'le', cTileBits: 10, cPalShift: 12, cPalBits: 4, cH: 10, cV: 11 }),
  hex: Object.freeze({ bytesPerRow: 16, group: 1 }),     // D43
  text: Object.freeze({ width: 64, breakAt: 'none', layout: 'grid' }), // D44, D62
  // D59: base = CPU address of offset 0; D81 map; D107: code flow analysis, the user's entry offsets
  disasm: Object.freeze({ cpu: 'z80', base: 0, codeMap: true, analysis: true, entries: Object.freeze([]), layout: 'list', graphScope: 'near',
    names: Object.freeze([]), comments: Object.freeze([]), dataRanges: Object.freeze([]), sysNames: true, tables: true }), // D108 layout; D111 edits; D133 scope; D147; D154
  // D154: the selected table (offset, -1: none), the user's element types and counts ([offset, spec] / [offset, n]),
  // the class shown, the plot; D184: the user's own tables (offsets) and the plot of 2D tables
  tables: Object.freeze({ sel: -1, specs: Object.freeze([]), counts: Object.freeze([]), kind: 'all', plot: 'line', mine: Object.freeze([]), plot2d: 'heat' }),
  // D155: record definitions (core/records.js) and the one shown (-1: none)
  records: Object.freeze({ defs: Object.freeze([]), cur: -1, show: 'table', cstyle: 'line' }), // show: table | c (D161); cstyle: line | fields (D167)
  identify: Object.freeze({}),                             // D82: runs on demand, nothing to keep
  // D114: cpu '' = from the header / Disasm page; D124: check = the dump check layer
  map: Object.freeze({ mode: 'class', cpu: '', overlay: true, check: false }),
  // D188: what is measured, the window along the data (0: auto), periodicity (longest lag, measure, the XOR key
  // length (0: the strongest period) and the byte its commonest byte becomes), the lag of the byte pairs
  // fill: leave runs of one byte value out (auto: when they are more than half of the data)
  // D189: colW = the user's row width on Words and columns (0: none)
  // D190: histMode = bytes | nibbles
  stats: Object.freeze({ scope: 'whole', win: 0, maxLag: 256, measure: 'eq', xorK: 0, plain: 0, pairLag: 1, histLog: false, fill: 'auto', colW: 0, histMode: 'bytes' }),
  // D82: list filters; D113: packed stream families (null = guessed from the header of the data)
  ripper: Object.freeze({ nested: true, hidden: Object.freeze([]), packed: null, sound: null }), // D192: sound streams (null: guessed)
  compare: Object.freeze({ tab: 'hashes', withPipe: false }),         // D85
  audio: Object.freeze({                                  // D46-D49
    format: 'u8',        // Java: 8-bit unsigned only
    channels: 1,
    nibbles: 'high',     // OKI: high nibble first (MSM6295)
    rate: 11025,
    spp: 32,             // samples per device pixel (power of two, 1/16 .. 4096)
    loop: false,
  }),
});

export const AUDIO_RATE_MIN = 1000;
export const AUDIO_RATE_MAX = 192000;
export const AUDIO_SPP = Object.freeze(Array.from({ length: 17 }, (_, i) => 2 ** (i - 4))); // 1/16 .. 4096

export const HEX_ROW_BYTES = Object.freeze([8, 16, 32]);
export const HEX_GROUPS = Object.freeze([1, 2, 4, 8]);
export const TEXT_WIDTH_MIN = 16;
export const TEXT_WIDTH_MAX = 256;
export const SEARCH_MODES = Object.freeze(['text', 'hex', 'rel', 'ptr']); // ptr: pointers to a place (D142)

export const PIXEL_KINDS = Object.freeze(['packed', 'planar', 'direct']);
export const MINIMAP_MODES = Object.freeze(['data', 'image', 'off']);
const COLOR_NAMES = COLOR_FORMATS.map((f) => f.name);

/**
 * Pixel format and palette shared by the graphics views (D22). Holds the parameters of every mode, so
 * switching the mode and back keeps them.
 */
export const GFX_DEFAULTS = Object.freeze({
  pixel: Object.freeze({
    kind: 'packed',
    bpp: 8,              // packed
    order: 'msb',        // packed: leftmost pixel in the byte's MSB
    planes: 4,           // planar
    unit: 1,             // planar: bytes per plane unit (2 = 16-bit BE word)
    planeOrder: 'lsb',   // planar: first unit of a group = index bit 0
    color: 'xBGR1555',   // direct
    endian: 'le',        // direct, 16-bit formats
    expand: 'replicate', // direct
  }),
  palette: Object.freeze({
    kind: 'gray',        // gray, gray-inverted, falsecolor, format, random, data
    format: 'GGGRRRBB',  // format
    seed: 1,             // random
    offset: 0,           // data: byte offset in the pipeline output
    dataFormat: 'xBGR1555',
    dataEndian: 'be',    // Java "Pick Palette" format
    expand: 'replicate', // format, data
    xor: 0,              // applied to the pixel value, masked to the depth (D24)
    bank: 0,             // 1/2/4bpp: which 2^depth entries of 256
  }),
});

/** Index depth in bits of an indexed pixel format, or 0 for direct color. */
export function pixelDepth(pixel) {
  return pixel.kind === 'packed' ? pixel.bpp : pixel.kind === 'planar' ? pixel.planes : 0;
}

/**
 * @typedef {{
 *   version: 1,
 *   sources: { name: string, size: number }[],
 *   pipeline: { perSource: object[][], combine: object, common: object[] }, // D64, core/transforms.js
 *   offset: number,      // first visible byte, shared by all views
 *   offsetBit: number,   // 0..7, first visible bit within that byte (D17)
 *   anchorBits: number,  // image alignment: a bit position where a row starts (D17)
 *   gfx: { pixel: object, palette: object }, // shared by the graphics views (D22)
 *   minimap: 'data'|'image'|'off',           // D38
 *   selection: { start: number, end: number } | null, // byte range [start, end), shared (D42)
 *   search: { query: string, mode: 'text'|'hex'|'rel'|'ptr', matchCase: boolean, unit: 'u8'|'u16le'|'u16be',
 *             ptrSize: 'auto'|2|3|4, ptrEndian: 'auto'|'le'|'be', ptrAlign: 1|2|4, ptrBase: number|null,
 *             ptrBanked: boolean }, // D41, D62; ptr*: pointer search (D142), auto / null = from the Disasm CPU and base
 *   encoding: string,    // text encoding id: built-in or 'tbl:<name>' (D62)
 *   view: string,
 *   views: Record<string, object>,
 * }} AppState
 */

/** @returns {AppState} */
export function defaultState() {
  const views = {};
  for (const [id, params] of Object.entries(VIEW_DEFAULTS)) views[id] = { ...params };
  return {
    version: 1,
    sources: [],
    pipeline: defaultPipeline([]),
    offset: 0,
    offsetBit: 0,
    anchorBits: 0,
    gfx: { pixel: { ...GFX_DEFAULTS.pixel }, palette: { ...GFX_DEFAULTS.palette } },
    minimap: 'data',
    selection: null,
    search: { query: '', mode: 'text', matchCase: false, unit: 'u8', ptrSize: 'auto', ptrEndian: 'auto', ptrAlign: 1, ptrBase: null, ptrBanked: false },
    encoding: 'ascii',
    view: 'identify', // D136: the app starts with Identify (was Linear graphics)
    views,
  };
}

/**
 * @param {AppState} state
 * @param {{ type: string, [key: string]: any }} action
 * @param {number} dataSize size of the pipeline output in bytes
 * @returns {AppState}
 */
export function reduce(state, action, dataSize) {
  switch (action.type) {
    // New set of files: position from the start; the pipeline given (or the default concat).
    case 'sourcesLoaded': {
      const sizes = action.sources.map((s) => s.size);
      return {
        ...state,
        sources: action.sources,
        pipeline: sanitizePipeline(action.pipeline ?? null, sizes),
        offset: 0,
        offsetBit: 0,
        anchorBits: 0,
        selection: null,
      };
    }

    // Pipeline description (D64); the caller rebuilds the data and moves the position (app.js).
    case 'setPipeline':
      return { ...state, pipeline: sanitizePipeline(action.pipeline, state.sources.map((s) => s.size)), selection: null };

    // Byte range [start, end) inside the data, or null. An empty or invalid range clears it.
    case 'setSelection': {
      const sel = action.selection;
      if (!sel) return { ...state, selection: null };
      const start = Math.max(0, Math.floor(Number(sel.start)));
      const end = Math.min(dataSize, Math.floor(Number(sel.end)));
      return { ...state, selection: Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null };
    }

    case 'setSearch': {
      const p = { ...state.search, ...action.search };
      return {
        ...state,
        search: {
          query: typeof p.query === 'string' ? p.query : state.search.query,
          mode: pick(p.mode, SEARCH_MODES, state.search.mode),
          matchCase: typeof p.matchCase === 'boolean' ? p.matchCase : state.search.matchCase,
          unit: pick(p.unit, REL_UNITS, state.search.unit),
          ptrSize: pick(p.ptrSize === 'auto' ? 'auto' : Number(p.ptrSize), ['auto', ...PTR_SIZES], state.search.ptrSize),
          ptrEndian: pick(p.ptrEndian, ['auto', 'le', 'be'], state.search.ptrEndian),
          ptrAlign: pick(Number(p.ptrAlign), PTR_ALIGNS, state.search.ptrAlign),
          ptrBase: p.ptrBase === null || (Number.isInteger(p.ptrBase) && p.ptrBase >= 0 && p.ptrBase < 2 ** 32) ? p.ptrBase : state.search.ptrBase,
          ptrBanked: typeof p.ptrBanked === 'boolean' ? p.ptrBanked : state.search.ptrBanked,
        },
      };
    }

    case 'setEncoding':
      return isEncodingId(action.encoding) ? { ...state, encoding: action.encoding } : state;

    // Explicit position (typed offset, search hit, ...): the image is re-aligned to start there.
    case 'setOffset': {
      const s = clampPosition({ ...state, offset: action.offset, offsetBit: action.bit ?? 0 }, dataSize);
      return { ...s, anchorBits: s.offset * 8 + s.offsetBit };
    }

    // Scrolling: moves the first visible bit, keeps the alignment.
    case 'setPositionBits': {
      const bits = Math.max(0, Math.floor(action.bits));
      return clampPosition({ ...state, offset: Math.floor(bits / 8), offsetBit: bits % 8 }, dataSize);
    }

    case 'setView':
      if (!isView(action.view)) throw new Error(`reduce: unknown view ${action.view}`);
      return { ...state, view: action.view };

    case 'setViewParams': {
      if (!isView(action.view)) throw new Error(`reduce: unknown view ${action.view}`);
      const sanitize = SANITIZERS[action.view];
      const params = sanitize({ ...state.views[action.view], ...action.params }, state.views[action.view]);
      return { ...state, views: { ...state.views, [action.view]: params } };
    }

    // Partial update: { pixel?: {...}, palette?: {...} }. Invalid values keep the previous ones.
    case 'setGfx': {
      const pixel = sanitizePixel({ ...state.gfx.pixel, ...action.pixel }, state.gfx.pixel);
      const palette = sanitizePalette({ ...state.gfx.palette, ...action.palette }, state.gfx.palette);
      return { ...state, gfx: { pixel, palette } };
    }

    case 'setMinimap':
      return { ...state, minimap: pick(action.mode, MINIMAP_MODES, state.minimap) };

    // Settings from a state file or a bookmark (D53, D63): everything through the sanitizers; unknown or
    // invalid values are ignored.
    case 'applySettings': {
      const st = action.settings ?? {};
      const obj = (v) => (v && typeof v === 'object' ? v : {});
      let s = state;
      if (isView(st.view)) s = { ...s, view: st.view };
      if (st.minimap !== undefined) s = reduce(s, { type: 'setMinimap', mode: st.minimap }, dataSize);
      if (st.encoding !== undefined) s = reduce(s, { type: 'setEncoding', encoding: st.encoding }, dataSize);
      s = reduce(s, { type: 'setGfx', pixel: obj(st.pixel), palette: obj(st.palette) }, dataSize);
      for (const [view, params] of Object.entries(obj(st.views))) {
        if (isView(view)) s = reduce(s, { type: 'setViewParams', view, params: obj(params) }, dataSize);
      }
      return s;
    }

    // Position from a state file or a bookmark once its file is loaded: first visible bit + anchor (D17).
    case 'restorePosition': {
      const bits = Math.max(0, Math.floor(action.posBits) || 0);
      const s = clampPosition({ ...state, offset: Math.floor(bits / 8), offsetBit: bits % 8 }, dataSize);
      const anchor = Math.floor(action.anchorBits);
      return { ...s, anchorBits: Number.isFinite(anchor) && anchor >= 0 && anchor < dataSize * 8 ? anchor : s.offset * 8 + s.offsetBit };
    }

    default:
      throw new Error(`reduce: unknown action ${action.type}`);
  }
}

function clampPosition(state, dataSize) {
  let offset = Math.floor(Number(state.offset));
  let offsetBit = Math.floor(Number(state.offsetBit));
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  if (!Number.isFinite(offsetBit) || offsetBit < 0 || offsetBit > 7) offsetBit = 0;
  const last = Math.max(0, dataSize - 1);
  if (offset > last) {
    offset = last;
    offsetBit = 0;
  }
  return { ...state, offset, offsetBit };
}

const pick = (value, allowed, previous) => (allowed.includes(value) ? value : previous);

/** Own key only: 'toString' or '__proto__' from an imported file is not a view. */
export const isView = (id) => typeof id === 'string' && Object.hasOwn(VIEW_DEFAULTS, id);

// D111: names of labels (assembler identifiers) and per-offset texts / ranges of the Disasm view
const NAME_RE = /^[A-Za-z_.$@?][\w.$@?]{0,63}$/;
const MAX_PAIRS = 4096;
const okOffset = (o) => Number.isInteger(o) && o >= 0 && o < 2 ** 32;
/** [offset, text] pairs: valid offsets, cleaned texts (null drops), the last one per offset, sorted */
function cleanPairs(list, clean) {
  const m = new Map();
  for (const p of list) {
    if (!Array.isArray(p) || !okOffset(p[0]) || typeof p[1] !== 'string') continue;
    const t = clean(p[1]);
    if (t) m.set(p[0], t);
  }
  return [...m].sort((a, b) => a[0] - b[0]).slice(0, MAX_PAIRS);
}
/** [start, end) ranges: valid, merged, sorted */
function cleanRanges(list) {
  const rs = list.filter((r) => Array.isArray(r) && okOffset(r[0]) && okOffset(r[1]) && r[1] > r[0]).map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of rs) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out.slice(0, 1024);
}

function int(value, min, max, previous) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : previous;
}

function sanitizePixel(p, prev) {
  return {
    kind: pick(p.kind, PIXEL_KINDS, prev.kind),
    bpp: pick(p.bpp, PACKED_BPP, prev.bpp),
    order: pick(p.order, ['msb', 'lsb'], prev.order),
    planes: pick(p.planes, PLANAR_PLANES, prev.planes),
    unit: pick(p.unit, PLANAR_UNITS, prev.unit),
    planeOrder: pick(p.planeOrder, ['lsb', 'msb'], prev.planeOrder),
    color: pick(p.color, COLOR_NAMES, prev.color),
    endian: pick(p.endian, ['le', 'be'], prev.endian),
    expand: pick(p.expand, EXPAND_MODES, prev.expand),
  };
}

// The bank is not clamped to the current depth here (that would lose it when the depth changes
// temporarily); buildPalette() clamps it.
function sanitizePalette(p, prev) {
  return {
    kind: pick(p.kind, PALETTE_KINDS, prev.kind),
    format: pick(p.format, PALETTE_FORMATS, prev.format),
    seed: int(p.seed, 0, 0xffffffff, prev.seed),
    offset: int(p.offset, 0, Number.MAX_SAFE_INTEGER, prev.offset),
    dataFormat: pick(p.dataFormat, COLOR_NAMES, prev.dataFormat),
    dataEndian: pick(p.dataEndian, ['le', 'be'], prev.dataEndian),
    expand: pick(p.expand, EXPAND_MODES, prev.expand),
    xor: int(p.xor, 0, 255, prev.xor),
    bank: int(p.bank, 0, 255, prev.bank),
  };
}

const SANITIZERS = {
  pipeline(params, previous) {
    const px = params.pixel && typeof params.pixel === 'object' ? params.pixel : {};
    return {
      width: int(params.width, 8, MAX_WIDTH, previous.width),
      zoom: [1, 2, 4, 8].includes(params.zoom) ? params.zoom : previous.zoom,
      pixel: sanitizePixel({ ...previous.pixel, ...px }, previous.pixel),
      palette: pick(params.palette, ['gray', 'falsecolor', 'random'], previous.palette),
      show: pick(params.show, ['gfx', 'hex'], previous.show),
      layout: pick(params.layout, ['split', 'single'], previous.layout),
      compare: pick(params.compare, ['step', 'all'], previous.compare),
      sel: typeof params.sel === 'string' && /^(|combine|common:\d{1,2}|src:\d{1,2}:\d{1,2})$/.test(params.sel) ? params.sel : previous.sel,
      target: typeof params.target === 'string' && /^(generic|gfx|text|code:[0-9a-z]{1,8})$/.test(params.target) ? params.target : previous.target,
      scope: pick(params.scope, ['whole', 'visible', 'selection'], previous.scope),
      arrange: pick(params.arrange, ['linear', 'tiles'], previous.arrange),
      tilesPerRow: int(params.tilesPerRow, 1, MAX_TILES_PER_ROW, previous.tilesPerRow),
    };
  },

  tilemap(params, previous) { // D144
    return {
      format: pick(params.format, MAP_FORMAT_IDS, previous.format),
      width: int(params.width, 1, MAP_MAX_WIDTH, previous.width),
      tilesAt: int(params.tilesAt, 0, 2 ** 32 - 1, previous.tilesAt),
      tileBase: int(params.tileBase, 0, 0xffff, previous.tileBase),
      zoom: ZOOM_LEVELS.includes(params.zoom) ? params.zoom : previous.zoom,
      cBytes: pick(Number(params.cBytes), [1, 2], previous.cBytes),
      cEndian: pick(params.cEndian, ['le', 'be'], previous.cEndian),
      cTileBits: int(params.cTileBits, 1, 16, previous.cTileBits),
      cPalShift: int(params.cPalShift, 0, 15, previous.cPalShift),
      cPalBits: int(params.cPalBits, 0, 8, previous.cPalBits),
      cH: int(params.cH, -1, 15, previous.cH),
      cV: int(params.cV, -1, 15, previous.cV),
    };
  },

  'gfx-linear'(params, previous) {
    let width = Math.round(Number(params.width));
    if (!Number.isFinite(width)) width = previous.width;
    width = Math.min(MAX_WIDTH, Math.max(1, width));
    const zoom = ZOOM_LEVELS.includes(params.zoom) ? params.zoom : previous.zoom;
    return { width, zoom, rows: pick(params.rows, ['linear', 'zx', 'zx-attr'], previous.rows ?? 'linear') };
  },

  'gfx-tiles'(params, previous) {
    const tileW = int(params.tileW, 1, MAX_TILE, previous.tileW);
    const tileH = int(params.tileH, 1, MAX_TILE, previous.tileH);
    // A sub-tile must divide the tile in both directions; otherwise the tile is not compound.
    let subW = int(params.subW, 1, tileW, 0);
    let subH = int(params.subH, 1, tileH, 0);
    if (!subW || !subH || tileW % subW !== 0 || tileH % subH !== 0) {
      subW = tileW;
      subH = tileH;
    }
    const tilesPerRow = Math.min(int(params.tilesPerRow, 1, MAX_TILES_PER_ROW, previous.tilesPerRow), Math.floor(MAX_WIDTH / tileW));
    return {
      tileW,
      tileH,
      subW,
      subH,
      subOrder: pick(params.subOrder, ['row', 'col'], previous.subOrder),
      planeLayout: pick(params.planeLayout, PLANE_LAYOUTS, previous.planeLayout),
      tilesPerRow,
      zoom: ZOOM_LEVELS.includes(params.zoom) ? params.zoom : previous.zoom,
      grid: pick(params.grid, GRID_MODES, previous.grid),
      layoutMode: pick(params.layoutMode, ['builtin', 'gfx'], previous.layoutMode),
      layoutText: typeof params.layoutText === 'string' && params.layoutText.length <= MAX_LAYOUT_TEXT ? params.layoutText : previous.layoutText,
      layoutName: typeof params.layoutName === 'string' && /^\w{0,100}$/.test(params.layoutName) ? params.layoutName : previous.layoutName,
    };
  },

  hex(params, previous) {
    return {
      bytesPerRow: pick(Number(params.bytesPerRow), HEX_ROW_BYTES, previous.bytesPerRow),
      group: pick(Number(params.group), HEX_GROUPS, previous.group),
    };
  },

  text(params, previous) {
    return {
      width: int(params.width, TEXT_WIDTH_MIN, TEXT_WIDTH_MAX, previous.width),
      breakAt: pick(params.breakAt, BREAK_MODES, previous.breakAt),
      layout: pick(params.layout, TEXT_LAYOUTS, previous.layout),
    };
  },

  identify() {
    return {};
  },

  map(params, previous) {
    return {
      mode: pick(params.mode, ['class', 'entropy', 'bytes'], previous.mode),
      cpu: params.cpu === '' || CPU_IDS.includes(params.cpu) ? params.cpu : previous.cpu,
      overlay: typeof params.overlay === 'boolean' ? params.overlay : previous.overlay,
      check: typeof params.check === 'boolean' ? params.check : previous.check,
    };
  },

  stats(params, previous) { // D188
    return {
      scope: pick(params.scope, ['whole', 'selection'], previous.scope),
      win: int(params.win, 0, 1 << 24, previous.win),
      maxLag: pick(Number(params.maxLag), STATS_LAGS, previous.maxLag),
      measure: pick(params.measure, ['eq', 'bits'], previous.measure),
      xorK: int(params.xorK, 0, 256, previous.xorK),
      plain: pick(Number(params.plain), [0, 0x20, 0xff], previous.plain),
      pairLag: int(params.pairLag, 1, 65536, previous.pairLag),
      histLog: typeof params.histLog === 'boolean' ? params.histLog : previous.histLog,
      fill: pick(params.fill, ['auto', 'on', 'off'], previous.fill ?? 'auto'),
      colW: params.colW === 0 ? 0 : int(params.colW, 2, 256, previous.colW ?? 0),
      histMode: pick(params.histMode, ['bytes', 'nibbles'], previous.histMode ?? 'bytes'),
    };
  },

  ripper(params, previous) {
    const hidden = Array.isArray(params.hidden)
      ? [...new Set(params.hidden.filter((k) => typeof k === 'string' && /^[a-z]{1,20}$/.test(k)))].slice(0, 20)
      : previous.hidden;
    let packed = previous.packed;
    if (params.packed === null) packed = null;
    else if (Array.isArray(params.packed)) packed = FAMILIES.map((f) => f.id).filter((id) => params.packed.includes(id));
    let sound = previous.sound ?? null;
    if (params.sound === null) sound = null;
    else if (Array.isArray(params.sound)) sound = ['brr', 'spu'].filter((id) => params.sound.includes(id));
    return { nested: typeof params.nested === 'boolean' ? params.nested : previous.nested, hidden, packed, sound };
  },

  compare(params, previous) {
    return {
      tab: pick(params.tab, ['hashes', 'relations', 'diff', 'checksum'], previous.tab), // checksum: D156
      withPipe: typeof params.withPipe === 'boolean' ? params.withPipe : previous.withPipe,
    };
  },

  disasm(params, previous) {
    return {
      cpu: pick(params.cpu, CPU_IDS, previous.cpu),
      base: int(params.base, 0, 2 ** 48 - 1, previous.base), // 48-bit addresses (AArch64)
      codeMap: typeof params.codeMap === 'boolean' ? params.codeMap : previous.codeMap, // D81
      analysis: typeof params.analysis === 'boolean' ? params.analysis : previous.analysis ?? true, // D107
      entries: Array.isArray(params.entries) // D107: offsets traced from, besides the vectors
        ? [...new Set(params.entries.filter((o) => Number.isInteger(o) && o >= 0 && o < 2 ** 32))].sort((a, b) => a - b).slice(0, 256)
        : previous.entries ?? [],
      layout: pick(params.layout, ['list', 'graph'], previous.layout ?? 'list'), // D108: List / Graph
      graphScope: pick(params.graphScope, ['near', 'whole'], previous.graphScope ?? 'near'), // D133
      // D111: the user's label names and comments ([offset, text] pairs) and ranges marked as data
      names: Array.isArray(params.names) ? cleanPairs(params.names, (t) => (NAME_RE.test(t) ? t : null)) : previous.names ?? [],
      comments: Array.isArray(params.comments) ? cleanPairs(params.comments, (t) => t.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160) || null) : previous.comments ?? [],
      dataRanges: Array.isArray(params.dataRanges) ? cleanRanges(params.dataRanges) : previous.dataRanges ?? [],
      // D147: Copy / Export write system names in the operands (the address in a comment), or the addresses (the name)
      sysNames: typeof params.sysNames === 'boolean' ? params.sysNames : previous.sysNames ?? true,
      tables: typeof params.tables === 'boolean' ? params.tables : previous.tables ?? true, // D154: tables as data rows
    };
  },

  tables(params, previous) { // D154
    const pairs = (list, fn) => {
      const m = new Map();
      for (const p of list) {
        if (!Array.isArray(p) || !Number.isInteger(p[0]) || p[0] < 0 || p[0] >= 2 ** 32) continue;
        const v = fn(p[1]);
        if (v !== null) m.set(p[0], v);
      }
      return [...m].sort((a, b) => a[0] - b[0]).slice(0, 4096);
    };
    return {
      sel: Number.isInteger(params.sel) && params.sel >= -1 && params.sel < 2 ** 32 ? params.sel : previous.sel,
      specs: Array.isArray(params.specs) ? pairs(params.specs, sanitizeSpec) : previous.specs,
      counts: Array.isArray(params.counts) ? pairs(params.counts, (n) => (Number.isInteger(n) && n >= 1 && n <= 1 << 20 ? n : null)) : previous.counts,
      kind: pick(params.kind, TABLE_KINDS, previous.kind),
      plot: pick(params.plot, ['line', 'bars'], previous.plot),
      mine: Array.isArray(params.mine) // D184: tables the user added at an offset
        ? [...new Set(params.mine.filter((o) => Number.isInteger(o) && o >= 0 && o < 2 ** 32))].sort((a, b) => a - b).slice(0, 512)
        : previous.mine ?? [],
      plot2d: pick(params.plot2d, ['heat', 'lines'], previous.plot2d ?? 'heat'),
    };
  },

  records(params, previous) { // D155
    const defs = Array.isArray(params.defs) ? params.defs.map(sanitizeDef).filter(Boolean).slice(0, MAX_DEFS) : previous.defs;
    const cur = Number.isInteger(params.cur) && params.cur >= -1 ? params.cur : previous.cur;
    return { defs, cur: Math.min(cur, defs.length - 1), show: pick(params.show, ['table', 'c'], previous.show ?? 'table'),
      cstyle: pick(params.cstyle, ['line', 'fields', 'elements'], previous.cstyle ?? 'line') }; // D167: C records one a line, a field a line; D168: and arrays an element a line
  },

  audio(params, previous) {
    return {
      format: pick(params.format, AUDIO_FORMATS, previous.format),
      channels: pick(Number(params.channels), [1, 2], previous.channels),
      nibbles: pick(params.nibbles, ['high', 'low'], previous.nibbles),
      rate: int(params.rate, AUDIO_RATE_MIN, AUDIO_RATE_MAX, previous.rate),
      spp: pick(Number(params.spp), AUDIO_SPP, previous.spp),
      loop: typeof params.loop === 'boolean' ? params.loop : previous.loop,
    };
  },
};
