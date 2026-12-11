// Linear graphics view: rows of `width` pixels, one continuous bit stream (as in Java).

import { createPixelFormat } from '../core/gfx/pixelformat.js';
import { linear, MAX_WIDTH } from '../core/gfx/layout.js';
import { ZOOM_LEVELS } from '../core/state.js';
import { createGfxView } from './gfx-view.js';
import { pixelSummary } from './gfx-panel.js';
import { createWidthHint } from './widthhint.js';
import { zxRows, zxAttrLayout, zxAttrFormat } from '../core/gfx/zxscreen.js';

const ROWS = [['linear', 'Linear'], ['zx', 'ZX Spectrum'], ['zx-attr', 'ZX Spectrum + attributes']];
/** ZX attributes need the screen's own format: 256 px, packed 1 bpp, left pixel in the MSB */
const attrFits = (pixel, width) => width === 256 && pixel.kind === 'packed' && pixel.bpp === 1 && pixel.order === 'msb';

const VIEW_ID = 'gfx-linear';
const WIDTH_SLIDER_MAX = 1024;            // wider images only from the number field (D20)
const WIDTH_PRESETS = [8, 16, 24, 32, 48, 64, 128, 160, 192, 240, 256, 288, 320, 384, 512, 640, 1024];

export const zoomSelectHtml = () =>
  `<label>Zoom <select class="w-zoom">${ZOOM_LEVELS.map((z) => `<option value="${z}">×${z}</option>`).join('')}</select></label>`;

export function createGfxLinearView() {
  return createGfxView({
    id: VIEW_ID,
    title: 'Linear gfx', // shorter in the top bar (was Linear graphics)
    wheelRows: 3,
    toolbarHtml: `
      <span class="width-group">
        <label>Width <input class="w-width mono" type="number" min="1" max="${MAX_WIDTH}" step="1"></label>
        <input class="w-width-slider" type="range" min="1" max="${WIDTH_SLIDER_MAX}" step="1" aria-label="Width">
        <select class="w-width-preset" aria-label="Width preset">
          <option value="">presets</option>
          ${WIDTH_PRESETS.map((w) => `<option value="${w}">${w}</option>`).join('')}
        </select>
      </span>
      <label title="Row order. ZX Spectrum: the lines of the screen memory (thirds, then lines 256 bytes apart), a screen every 192 rows from the offset you typed; + attributes: whole 6912-byte screens in their colors (256 px, packed 1 bpp)">Rows
        <select class="w-rows">${ROWS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      ${zoomSelectHtml()}`,

    bindToolbar(root, ctx) {
      const widthInput = root.querySelector('.w-width');
      const setWidth = (width) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { width } });
      widthInput.addEventListener('change', () => {
        const width = Number.parseInt(widthInput.value, 10);
        if (Number.isFinite(width)) setWidth(width);
        else ctx.requestRender(); // restores the field
      });
      const slider = root.querySelector('.w-width-slider');
      slider.addEventListener('input', () => setWidth(Number(slider.value))); // live while dragging
      const preset = root.querySelector('.w-width-preset');
      preset.addEventListener('change', () => {
        if (preset.value) setWidth(Number(preset.value));
      });
      const zoom = root.querySelector('.w-zoom');
      zoom.addEventListener('change', () => {
        ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { zoom: Number(zoom.value) } });
      });
      const rows = root.querySelector('.w-rows');
      rows.addEventListener('change', () => {
        // the attributes come with the screen's own format
        if (rows.value === 'zx-attr') {
          ctx.dispatch({ type: 'setGfx', pixel: { kind: 'packed', bpp: 1, order: 'msb' } });
          ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { rows: rows.value, width: 256 } });
        } else {
          ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { rows: rows.value } });
        }
      });
    },

    syncToolbar(root, state, params) {
      const widthInput = root.querySelector('.w-width');
      if (document.activeElement !== widthInput) widthInput.value = String(params.width);
      root.querySelector('.w-width-slider').value = String(Math.min(params.width, WIDTH_SLIDER_MAX));
      root.querySelector('.w-width-preset').value = WIDTH_PRESETS.includes(params.width) ? String(params.width) : '';
      root.querySelector('.w-zoom').value = String(params.zoom);
      root.querySelector('.w-rows').value = params.rows;
    },

    sectionAtEnd: true,
    createSection(ctx) {
      return createWidthHint(ctx, VIEW_ID);
    },

    dragWidth(params, dataPixels) {
      return { width: params.width + Math.round(dataPixels) };
    },

    prepare(state, params) {
      if (params.rows === 'zx-attr' && attrFits(state.gfx.pixel, params.width)) {
        return { fmt: zxAttrFormat(), lay: zxAttrLayout(state.anchorBits) };
      }
      const fmt = createPixelFormat(state.gfx.pixel, state.anchorBits);
      const lay = linear(params.width, fmt.bpp);
      return { fmt, lay: params.rows === 'linear' ? lay : zxRows(lay, state.anchorBits) };
    },

    status(state, params, geom) {
      const rows = params.rows === 'linear' ? ''
        : params.rows === 'zx-attr' && !attrFits(state.gfx.pixel, params.width) ? ' · ZX rows (attributes need 256 px, packed 1 bpp, MSB)'
          : ` · ${ROWS.find(([v]) => v === params.rows)[1]} rows`;
      return `row ${geom.firstRow} / ${Math.max(0, geom.total - 1)} · ${params.width} px · ×${params.zoom} · ${pixelSummary(state.gfx.pixel)}${rows}`;
    },
  });
}
