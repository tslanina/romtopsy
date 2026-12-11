// Tile model and pixel format of the tiles view settings, built-in (D27) or from a gfx_layout text (D67).
// Shared by the Tiles page and the Pipeline comparison. No DOM.

import { tileLayout } from './tilelayout.js';
import { createTilePixelFormat, planarOffsets } from './pixelformat.js';
import { evaluateLayout, layoutTile, parseLayouts, LayoutError, MAME_LAYOUT_NAMES } from './gfxlayout.js';

const cache = new Map(); // key -> evaluated layout or LayoutError
const CACHE_SIZE = 8;

function cachedEval(text, name, regionBytes) {
  const key = `${regionBytes}|${name}|${text}`;
  if (cache.has(key)) return cache.get(key);
  let r;
  try {
    // a name the text does not have (left from an earlier text) means its first layout, as the Use list shows
    const { names } = parseLayouts(text);
    const use = name && (names.includes(name) || MAME_LAYOUT_NAMES.includes(name)) ? name : undefined;
    r = evaluateLayout(text, use, regionBytes);
  } catch (err) {
    if (!(err instanceof LayoutError)) throw err;
    r = err;
  }
  if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value);
  cache.set(key, r);
  return r;
}

/**
 * @param {object} params tiles view params (state.views['gfx-tiles'])
 * @param {object} pixel state.gfx.pixel (built-in mode)
 * @param {number} regionBytes size of the pipeline result (RGN_FRAC)
 * @returns {{ tl: object|null, fmt: object|null, ev: object|null, error: LayoutError|null }}
 *   ev = the evaluated gfx_layout; on an error tl and fmt are null
 */
export function tileSetup(params, pixel, regionBytes) {
  if (params.layoutMode === 'gfx') {
    const ev = cachedEval(params.layoutText, params.layoutName, regionBytes);
    if (ev instanceof LayoutError) return { tl: null, fmt: null, ev: null, error: ev };
    const tl = layoutTile(ev);
    return { tl, fmt: planarOffsets(tl.planeoffset, 'lsb'), ev, error: null };
  }
  const tl = tileLayout(params, pixel);
  return { tl, fmt: createTilePixelFormat(pixel, tl), ev: null, error: null };
}
