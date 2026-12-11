// Tilemap page (D144): the data at the position as a tilemap — entries in a platform format (or custom bit fields)
// naming tiles of a tile set at "Tiles at", drawn with the Tiles page's tile size and the shared pixel format and
// palette (each entry's palette selects a bank of a palette from data). Built on the common graphics view: scroll,
// zoom, selection, hover, minimap and PNG as on the other graphics pages. Double-click: the tile on the Tiles page.

import { createGfxView } from './gfx-view.js';
import { zoomSelectHtml } from './gfx-linear.js';
import { pixelSummary } from './gfx-panel.js';
import { tileSetup } from '../core/gfx/tilesetup.js';
import { tileLayout } from '../core/gfx/tilelayout.js';
import { createTilePixelFormat } from '../core/gfx/pixelformat.js';
import { MAP_FORMATS, MAP_MAX_WIDTH, mapFormat, tilemapLayout, tilemapFormat } from '../core/gfx/tilemap.js';
import { pixelDepth } from '../core/state.js';

const VIEW_ID = 'tilemap';
const hex = (n) => n.toString(16).toUpperCase();
const parseHex = (t) => {
  const s = String(t).trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]{1,8}$/i.test(s) ? Number.parseInt(s, 16) : NaN;
};

export function createTilemapView() {
  const shared = { tileW: 8, data: null, tl: null, offset: 0 };

  return createGfxView({
    id: VIEW_ID,
    title: 'Tilemap',
    wheelRows: 1,
    toolbarHtml: `
      <label>Entry <select class="tm-format">${MAP_FORMATS.map((f) => `<option value="${f.id}">${f.name}</option>`).join('')}</select></label>
      <span class="tm-custom">
        <label title="Bytes per entry">bytes <select class="tm-c" data-k="cBytes" data-type="num"><option value="1">1</option><option value="2">2</option></select></label>
        <select class="tm-c" data-k="cEndian" aria-label="Byte order"><option value="le">LE</option><option value="be">BE</option></select>
        <label title="Tile number: the lowest bits of the entry">tile bits <input class="tm-c mono" data-k="cTileBits" data-type="num" type="number" min="1" max="16"></label>
        <label title="Palette field: its lowest bit">pal at <input class="tm-c mono" data-k="cPalShift" data-type="num" type="number" min="0" max="15"></label>
        <label title="Palette field: its width in bits (0: none)">bits <input class="tm-c mono" data-k="cPalBits" data-type="num" type="number" min="0" max="8"></label>
        <label title="Horizontal flip bit (-1: none)">H <input class="tm-c mono" data-k="cH" data-type="num" type="number" min="-1" max="15"></label>
        <label title="Vertical flip bit (-1: none)">V <input class="tm-c mono" data-k="cV" data-type="num" type="number" min="-1" max="15"></label>
      </span>
      <label title="Entries per map row">Width <input class="tm-width mono" type="number" min="1" max="${MAP_MAX_WIDTH}" step="1"></label>
      <span class="inline"><label title="Where tile 0 of the tile set is (hex); the tiles are laid out as on the Tiles page">Tiles at
        <input class="tm-tiles mono hex-field" type="text" spellcheck="false" autocomplete="off"></label>
        <button type="button" class="tm-tiles-here" title="The tile set starts at the position (scroll to the tile graphics first)">Here</button></span>
      <label title="Tile number of the first tile of the set (hex): numbers below it draw nothing">First tile
        <input class="tm-base mono hex-field" type="text" spellcheck="false" autocomplete="off"></label>
      ${zoomSelectHtml()}`,

    bindToolbar(root, ctx) {
      const set = (params) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params });
      root.querySelector('.tm-format').addEventListener('change', (e) => set({ format: e.target.value }));
      for (const c of root.querySelectorAll('.tm-c')) {
        c.addEventListener('change', () => {
          const v = c.dataset.type === 'num' ? Number.parseInt(c.value, 10) : c.value;
          if (c.dataset.type !== 'num' || Number.isFinite(v)) set({ [c.dataset.k]: v });
          else ctx.requestRender();
        });
      }
      const width = root.querySelector('.tm-width');
      width.addEventListener('change', () => {
        const v = Number.parseInt(width.value, 10);
        if (Number.isFinite(v)) set({ width: v });
        else ctx.requestRender();
      });
      for (const [sel, key] of [['.tm-tiles', 'tilesAt'], ['.tm-base', 'tileBase']]) {
        const f = root.querySelector(sel);
        const apply = () => {
          const v = parseHex(f.value);
          if (Number.isFinite(v)) { f.classList.remove('invalid'); set({ [key]: v }); } else f.classList.add('invalid');
        };
        f.addEventListener('change', apply);
        f.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
        f.addEventListener('blur', () => ctx.requestRender());
      }
      root.querySelector('.tm-tiles-here').addEventListener('click', () => set({ tilesAt: shared.offset ?? 0 }));
      root.querySelector('.w-zoom').addEventListener('change', (e) => set({ zoom: Number(e.target.value) }));
    },

    syncToolbar(root, state, params) {
      shared.offset = state.offset;
      root.querySelector('.tm-format').value = params.format;
      root.querySelector('.tm-custom').hidden = params.format !== 'custom';
      for (const c of root.querySelectorAll('.tm-c')) if (document.activeElement !== c) c.value = String(params[c.dataset.k]);
      const width = root.querySelector('.tm-width');
      if (document.activeElement !== width) width.value = String(params.width);
      for (const [sel, key] of [['.tm-tiles', 'tilesAt'], ['.tm-base', 'tileBase']]) {
        const f = root.querySelector(sel);
        if (document.activeElement !== f) { f.value = `0x${hex(params[key])}`; f.classList.remove('invalid'); }
      }
      root.querySelector('.w-zoom').value = String(params.zoom);
    },

    prepare(state, params, data) {
      // the tiles as the Tiles page decodes them (its tile size and gfx_layout, the shared pixel format)
      const tp = state.views['gfx-tiles'];
      let { tl, fmt, error } = tileSetup(tp, state.gfx.pixel, data.length);
      if (error) {
        tl = tileLayout(tp, state.gfx.pixel);
        fmt = createTilePixelFormat(state.gfx.pixel, tl);
      }
      shared.tileW = tl.tileW;
      shared.tl = tl;
      shared.data = data;
      const depth = fmt.indexed ? (tp.layoutMode === 'gfx' && !error ? fmt.bpp : pixelDepth(state.gfx.pixel)) : 0;
      const kind = state.gfx.palette.kind;
      const lay = tilemapLayout(params, { tl, fmt }, depth || 8, { bank: state.gfx.palette.bank | 0, gray: kind === 'gray' || kind === 'gray-inverted' });
      return { fmt: tilemapFormat(fmt), lay };
    },

    dragWidth(params, dataPixels) {
      return { width: params.width + Math.round(dataPixels / shared.tileW) };
    },

    /** the entry under the mouse (bit: where it starts) */
    hoverExtra(params, lay, x, line, bit) {
      const e = shared.data && bit !== undefined ? lay.entryAt(shared.data, bit, 0) : null;
      if (!e) return '';
      const f = lay.format;
      return ` · entry 0x${hex(e.word).padStart(f.bytes * 2, '0')}: tile 0x${hex(e.tile)}${f.pal ? `, palette ${e.pal}` : ''}${e.h ? ', H flip' : ''}${e.v ? ', V flip' : ''}`;
    },

    /** double-click: the tile of the entry on the Tiles page (the position at the tile) */
    doubleClick(ctx, params, lay, p, bit) {
      const data = shared.data;
      if (!data || !shared.tl) return false;
      const e = lay.entryAt(data, bit, 0);
      if (!e || e.tile < params.tileBase) return true;
      const tileOff = params.tilesAt + Math.floor(((e.tile - params.tileBase) * shared.tl.tileBits) / 8);
      if (tileOff >= data.length) { ctx.showMessage(`Tile 0x${hex(e.tile)} is past the end of the data`, true); return true; }
      ctx.dispatch({ type: 'setOffset', offset: tileOff });
      ctx.dispatch({ type: 'setView', view: 'gfx-tiles' });
      return true;
    },

    status(state, params, geom) {
      const f = mapFormat(params);
      const t = shared.tl;
      return `map row ${geom.firstRow} / ${Math.max(0, geom.total - 1)} · ${params.width} × ${f.bytes * 8}-bit entries (${f.name}) · tiles ${t ? `${t.tileW}×${t.tileH}` : '?'} at 0x${hex(params.tilesAt)} · ×${params.zoom} · ${pixelSummary(state.gfx.pixel)}`;
    },
  });
}
