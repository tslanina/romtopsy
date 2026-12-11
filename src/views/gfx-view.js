// Common part of the graphics views (linear, tiles): the whole data as one scrollable column of rows
// (D10), rendered 1:1 in physical pixels with integer zoom (D16), pixel format and palette from state.gfx
// in the side panel (D21, D22), minimap (D38), mouse: hover info, drag (horizontal = width, vertical =
// pan), double-click = offset under the cursor. A view supplies its toolbar, its layout and optionally a
// panel section and an overlay.

import { decodeRows, totalRows, viewPosition, rowStartBits, rowOfBits, locatePixel, NO_DATA } from '../core/gfx/decode.js';
import { buildPalette, applyPalette, rgba } from '../core/gfx/palette.js';
import { unpackRGBA, ALPHA_MASK } from '../core/gfx/rgba.js';
import { blitZoomed } from '../core/gfx/blit.js';
import { dataMap, BLOCK_FILL, BLOCK_TEXT } from '../core/analysis/datamap.js';
import { createScroller } from './scroller.js';
import { createMinimap } from './minimap.js';
import { createGfxPanel } from './gfx-panel.js';
import { visibleArea, decodeImage, pngName } from '../core/export.js';
import { download } from './download.js';
import { theme, checkerNoData, NO_DATA as NO_DATA_PX } from './theme.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';

const DRAG_THRESHOLD_PX = 4;                    // CSS px before a drag picks its axis

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   toolbarHtml: string,
 *   wheelRows: number,                              // rows per wheel notch
 *   bindToolbar(root: HTMLElement, ctx: object): void,
 *   syncToolbar(root: HTMLElement, state: object, params: object): void,
 *   prepare(state: object, params: object, data: Uint8Array): { fmt: object, lay: object },
 *   dragWidth(params: object, dataPixels: number): object,   // view params for a horizontal drag
 *   createSection?(ctx: object): { el: HTMLElement, update(state: object, params: object, view: { data: Uint8Array, fmt: object }): void },
 *   overlay?(frame32: Uint32Array, W: number, H: number, info: object): void,
 *   status(state: object, params: object, geom: object): string,
 *   hoverExtra?(params: object, lay: object, x: number, line: number): string,
 * }} GfxViewSpec
 */

const hex = (n, digits = 1) => n.toString(16).toUpperCase().padStart(digits, '0');

function drawDataMap(data, out, W, H) {
  const m = dataMap(data);
  const { mapFill: MAP_FILL, mapText: MAP_TEXT, mapOther: MAP_OTHER } = theme().rgb;
  for (let y = 0; y < H; y++) {
    const b0 = Math.floor((y * m.count) / H);
    const b1 = Math.max(b0 + 1, Math.floor(((y + 1) * m.count) / H));
    let e = 0;
    const counts = [0, 0, 0];
    for (let b = b0; b < b1 && b < m.count; b++) {
      e += m.entropy[b];
      counts[m.cls[b]]++;
    }
    const n = Math.max(1, Math.min(b1, m.count) - b0);
    e /= n;
    const cls = counts[BLOCK_TEXT] > counts[BLOCK_FILL] && counts[BLOCK_TEXT] >= counts[2] ? BLOCK_TEXT
      : counts[BLOCK_FILL] >= counts[2] ? BLOCK_FILL : 2;
    const base = cls === BLOCK_FILL ? MAP_FILL : cls === BLOCK_TEXT ? MAP_TEXT : MAP_OTHER;
    const k = cls === BLOCK_FILL ? 1 : cls === BLOCK_TEXT ? 0.4 + 0.6 * e : 0.12 + 0.88 * e;
    out.fill(rgba(Math.round(base[0] * k), Math.round(base[1] * k), Math.round(base[2] * k)), y * W, (y + 1) * W);
  }
}

/** Image thumbnail: per minimap row the image row at that place in the data, sampled across. */
function drawThumbnail(data, fmt, lay, phaseBits, palette, out, W, H) {
  const pal = palette?.rgba;
  const NO_DATA_COLOR = theme().nodataB; // solid: the minimap is too small for the checkerboard
  const midLine = Math.floor(lay.rowHeight / 2);
  for (let y = 0; y < H; y++) {
    const byte = Math.floor(((y + 0.5) * data.length) / H);
    const row = rowOfBits(byte * 8, phaseBits, lay);
    const rowStart = rowStartBits(phaseBits, row, lay);
    for (let x = 0; x < W; x++) {
      const sx = Math.floor(((x + 0.5) * lay.width) / W);
      const v = fmt.read(data, rowStart + lay.bitOffset(sx, midLine));
      const c = v < 0 ? NO_DATA_COLOR : pal ? (v < pal.length ? pal[v] : NO_DATA_COLOR) : v;
      out[y * W + x] = c === NO_DATA_PX ? NO_DATA_COLOR : c;
    }
  }
}

// Selection tint (D42): 50 % blend with the accent color, alpha kept opaque.
const ALPHA = ALPHA_MASK;
const HALF = 0xfefefefe;

/** Tints the decoded pixels whose data lies in the selected byte range; only rows near the range. */
function tintSelection(sel, fmt, lay, phaseBits, firstRow, drawRows, colors) {
  const half = (theme().accent & HALF) >>> 1;
  const tint = (c) => ((((c & HALF) >>> 1) + half) | ALPHA) >>> 0;
  const s = sel.start * 8;
  const e = sel.end * 8;
  const { width, rowHeight, rowBits } = lay;
  for (let r = 0; r < drawRows; r++) {
    const rowStart = rowStartBits(phaseBits, firstRow + r, lay);
    // planar stream positions are virtual: allow one row of slack around the range
    if (rowStart + 2 * rowBits <= s || rowStart - rowBits >= e) continue;
    for (let y = 0; y < rowHeight; y++) {
      const o = (r * rowHeight + y) * width;
      for (let x = 0; x < width; x++) {
        const bit = fmt.locate(rowStart + lay.bitOffset(x, y));
        if (bit >= s && bit < e && colors[o + x] !== NO_DATA_PX) colors[o + x] = tint(colors[o + x]);
      }
    }
  }
}

/** @param {GfxViewSpec} spec */
export function createGfxView(spec) {
  let ctx = null;
  let root = null;
  let wrap = null;
  let canvas = null;
  let g2d = null;
  let scroller = null;
  let minimap = null;
  let mapSelect = null;
  let panel = null;
  let section = null;
  let emptyNote = null;
  let resizeObserver = null;

  let frame = null;       // ImageData of the whole canvas
  let frame32 = null;
  let line = null;        // scratch line for blitZoomed
  let indices = new Uint16Array(0);
  let colors = new Uint32Array(0);
  let geom = null;        // geometry of the last render, for scrolling and the mouse
  let wheelAcc = 0;
  let drag = null;
  let hover = '';         // hover text for the status line
  let last = null;        // { state, data, palette } of the last render, for the PNG export

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">${spec.toolbarHtml}
        <label class="map-mode">Map <select class="w-map">
          <option value="data">Data</option><option value="image">Image</option><option value="off">Off</option>
        </select></label>
        <button type="button" class="w-png" title="Save the visible image as PNG, 1 data pixel = 1 pixel">Save PNG</button>
      </div>
      <div class="view-body">
        <div class="canvas-wrap">
          <canvas class="gfx-canvas"></canvas>
          ${EMPTY_NOTE_HTML}
        </div>
      </div>`;
    wrap = root.querySelector('.canvas-wrap');
    canvas = root.querySelector('canvas');
    g2d = canvas.getContext('2d', { alpha: false });
    emptyNote = root.querySelector('.empty-note');
    mapSelect = root.querySelector('.w-map');
    mapSelect.addEventListener('change', () => ctx.dispatch({ type: 'setMinimap', mode: mapSelect.value }));
    root.querySelector('.w-png').addEventListener('click', savePng);

    scroller = createScroller();
    minimap = createMinimap();
    panel = createGfxPanel(ctx);
    if (spec.createSection) {
      section = spec.createSection(ctx);
      if (spec.sectionAtEnd) panel.el.append(section.el);
      else panel.el.prepend(section.el);
    }
    root.querySelector('.view-body').append(minimap.el, scroller.el, panel.el);
    scroller.onScroll((row) => scrollToRow(row));
    minimap.onEvent((e) => {
      if (e.resized) ctx.requestRender();
      else jumpToFraction(e.fraction);
    });
    spec.bindToolbar(root, ctx);

    wrap.addEventListener('wheel', onWheel, { passive: false });
    wrap.addEventListener('pointerdown', onPointerDown);
    wrap.addEventListener('pointermove', onPointerMove);
    wrap.addEventListener('pointerup', endDrag);
    wrap.addEventListener('pointercancel', endDrag);
    wrap.addEventListener('pointerleave', () => setHover(''));
    wrap.addEventListener('dblclick', onDoubleClick);

    // Exact physical size of the canvas (D16). Fallback (no device-pixel-content-box, e.g. Safari)
    // multiplies by devicePixelRatio and may be off by a pixel.
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      let w;
      let h;
      if (entry.devicePixelContentBoxSize) {
        w = entry.devicePixelContentBoxSize[0].inlineSize;
        h = entry.devicePixelContentBoxSize[0].blockSize;
      } else {
        w = Math.round(entry.contentRect.width * devicePixelRatio);
        h = Math.round(entry.contentRect.height * devicePixelRatio);
      }
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.requestRender();
    });
    try {
      resizeObserver.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      resizeObserver.observe(canvas);
    }

    container.append(root);
  }

  function unmount() {
    resizeObserver?.disconnect();
    root?.remove();
    root = wrap = canvas = g2d = scroller = minimap = mapSelect = panel = section = null;
    frame = frame32 = line = geom = drag = last = null;
    hover = '';
  }

  function render(state, pipeline) {
    const params = state.views[spec.id];
    const data = pipeline.data;
    const { fmt, lay, pixelNote } = spec.prepare(state, params, data);
    const palette = fmt.indexed ? buildPalette(state.gfx.palette, fmt.bpp, data, NO_DATA_PX) : null;
    panel.update(state, palette?.rgba ?? null, pixelNote ? { depth: fmt.bpp, note: pixelNote } : null);
    section?.update(state, params, { data, fmt });

    const zoom = params.zoom;
    const { phaseBits, firstRow } = viewPosition(state.offset * 8 + state.offsetBit, state.anchorBits, lay);
    const W = canvas.width;
    const H = canvas.height;
    const linePx = zoom * lay.rowHeight;
    const pageRows = Math.max(1, Math.floor(H / linePx));
    const drawRows = Math.max(1, Math.ceil(H / linePx));
    // a gfx_layout total (D67) ends the image before the end of the data
    const total = totalRows(lay.limitBits !== undefined ? Math.min(data.length, Math.ceil(lay.limitBits / 8)) : data.length, phaseBits, lay);

    geom = { lay, fmt, phaseBits, firstRow, total, pageRows, drawRows, zoom, params, dataLength: data.length };
    last = { state, data, palette };
    scroller.setRange(total, pageRows);
    scroller.setPosition(firstRow);
    spec.syncToolbar(root, state, params);
    mapSelect.value = state.minimap;
    root.querySelector('.w-png').disabled = data.length === 0;
    emptyNote.hidden = data.length > 0;
    updateMinimap(state, data, fmt, lay, phaseBits, firstRow, pageRows, palette);

    if (W === 0 || H === 0) return;

    const n = lay.width * lay.rowHeight * drawRows;
    if (indices.length < n) {
      indices = new Uint16Array(n);
      colors = new Uint32Array(n);
    }
    if (fmt.indexed) {
      decodeRows(data, phaseBits, firstRow, drawRows, fmt, lay, indices);
      applyPalette(indices, palette, colors, NO_DATA_PX, n);
    } else {
      decodeRows(data, phaseBits, firstRow, drawRows, fmt, lay, colors, NO_DATA_PX);
    }
    const hasNoData = colors.subarray(0, n).includes(NO_DATA_PX);
    if (state.selection) tintSelection(state.selection, fmt, lay, phaseBits, firstRow, drawRows, colors);

    if (!frame || frame.width !== W || frame.height !== H) {
      frame = g2d.createImageData(W, H);
      frame32 = new Uint32Array(frame.data.buffer);
      line = new Uint32Array(W);
    }
    if (data.length > 0) {
      blitZoomed(colors, lay.width, drawRows * lay.rowHeight, zoom, frame32, W, H, theme().bg, line);
      if (hasNoData) checkerNoData(frame32, W, Math.min(W, lay.width * zoom), Math.min(H, drawRows * lay.rowHeight * zoom));
      spec.overlay?.(frame32, W, H, { lay, zoom, drawRows, params });
    } else {
      frame32.fill(theme().bg);
    }
    g2d.putImageData(frame, 0, 0);
  }

  function updateMinimap(state, data, fmt, lay, phaseBits, firstRow, pageRows, palette) {
    const mode = data.length > 0 ? state.minimap : 'off';
    minimap.el.hidden = mode === 'off';
    if (mode === 'off') return;
    const bits = data.length * 8;
    const top = Math.max(0, rowStartBits(phaseBits, firstRow, lay)) / bits;
    const bottom = Math.min(bits, rowStartBits(phaseBits, firstRow + pageRows, lay)) / bits;
    if (mode === 'data') {
      minimap.update(`data/${pipelineId(data)}`, (out, W, H) => drawDataMap(data, out, W, H), top, bottom);
    } else {
      const { zoom, grid, ...layoutParams } = state.views[spec.id]; // zoom and grid do not change the thumbnail
      const key = `image/${pipelineId(data)}/${JSON.stringify(state.gfx)}/${JSON.stringify(layoutParams)}/${phaseBits}/${state.anchorBits}`;
      minimap.update(key, (out, W, H) => drawThumbnail(data, fmt, lay, phaseBits, palette, out, W, H), top, bottom);
    }
  }

  function jumpToFraction(fraction) {
    if (!geom || geom.dataLength === 0) return;
    const bit = fraction * geom.dataLength * 8;
    let row = rowOfBits(bit, geom.phaseBits, geom.lay) - Math.floor(geom.pageRows / 2);
    row = Math.max(0, Math.min(row, Math.max(0, geom.total - geom.pageRows)));
    if (row !== geom.firstRow) scrollToRow(row);
  }

  function scrollToRow(row) {
    if (!geom) return;
    // Row 0 may start before the data; the first visible bit is then bit 0 and the row is still 0.
    ctx.dispatch({ type: 'setPositionBits', bits: Math.max(0, rowStartBits(geom.phaseBits, row, geom.lay)) });
    geom.firstRow = row; // several scroll events may arrive before the next render
  }

  function onWheel(e) {
    e.preventDefault();
    if (!geom || geom.total === 0) return;
    // deltaMode 0 (pixels): ~100 px per notch
    const notches = e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? (e.deltaY * geom.pageRows) / spec.wheelRows : e.deltaY / 100;
    wheelAcc += notches * spec.wheelRows;
    const d = Math.trunc(wheelAcc);
    if (d === 0) return;
    wheelAcc -= d;
    const max = Math.max(0, geom.total - geom.pageRows);
    let row = geom.firstRow + d;
    // Do not scroll further down once the last page is reached (or if already beyond it).
    if (d > 0) row = Math.min(row, Math.max(max, geom.firstRow));
    row = Math.max(0, row);
    if (row !== geom.firstRow) scrollToRow(row);
  }

  // ---- mouse ----

  /** Image pixel under the pointer: { x, line } (line from the top of row 0), or null. */
  function pixelAt(e) {
    if (!geom || geom.dataLength === 0) return null;
    const r = canvas.getBoundingClientRect();
    const X = ((e.clientX - r.left) * canvas.width) / r.width;
    const Y = ((e.clientY - r.top) * canvas.height) / r.height;
    const x = Math.floor(X / geom.zoom);
    const screenLine = Math.floor(Y / geom.zoom);
    if (x < 0 || x >= geom.lay.width || screenLine < 0 || screenLine >= geom.drawRows * geom.lay.rowHeight) return null;
    return { x, screenLine, line: geom.firstRow * geom.lay.rowHeight + screenLine };
  }

  function setHover(text) {
    if (text !== hover) {
      hover = text;
      ctx?.refreshStatus();
    }
  }

  function hoverText(p) {
    if (!p) return '';
    const { fmt, lay, phaseBits, dataLength } = geom;
    const bit = locatePixel(fmt, lay, phaseBits, p.x, p.line);
    if (bit < 0 || bit >= dataLength * 8) return `x ${p.x} y ${p.line} · outside the data`;
    const at = `0x${hex(Math.floor(bit / 8))}${bit % 8 ? `.${bit % 8}` : ''}`;
    const i = p.screenLine * lay.width + p.x;
    let value;
    if (fmt.indexed) {
      const v = indices[i];
      value = v === NO_DATA ? '—' : `0x${hex(v, Math.ceil(fmt.bpp / 4))}`;
    } else {
      const [r, g, b] = unpackRGBA(colors[i]);
      value = `#${hex(r, 2)}${hex(g, 2)}${hex(b, 2)}`;
    }
    const extra = spec.hoverExtra?.(geom.params, lay, p.x, p.line, bit) ?? '';
    return `cursor ${at} · x ${p.x} y ${p.line}${extra} · ${value}`;
  }

  function onPointerDown(e) {
    if (e.button !== 0 || !geom) return;
    try {
      wrap.setPointerCapture(e.pointerId);
    } catch {
      // not an active pointer (synthetic event): the drag still works inside the element
    }
    drag = { x0: e.clientX, y0: e.clientY, axis: null, params: geom.params, row0: geom.firstRow };
  }

  function onPointerMove(e) {
    if (!drag) {
      setHover(hoverText(pixelAt(e)));
      return;
    }
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    if (!drag.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_THRESHOLD_PX) return;
      drag.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      wrap.classList.add(drag.axis === 'x' ? 'drag-x' : 'drag-y');
    }
    const zoom = drag.params.zoom;
    if (drag.axis === 'x') {
      const dataPixels = (dx * devicePixelRatio) / zoom;
      ctx.dispatch({ type: 'setViewParams', view: spec.id, params: spec.dragWidth(drag.params, dataPixels) });
    } else if (geom) {
      const rows = Math.round((dy * devicePixelRatio) / (zoom * geom.lay.rowHeight));
      const max = Math.max(0, geom.total - geom.pageRows, drag.row0);
      const row = Math.max(0, Math.min(max, drag.row0 - rows));
      if (row !== geom.firstRow) scrollToRow(row);
    }
  }

  function endDrag() {
    drag = null;
    wrap?.classList.remove('drag-x', 'drag-y');
  }

  function onDoubleClick(e) {
    const p = pixelAt(e);
    if (!p) return;
    const bit = locatePixel(geom.fmt, geom.lay, geom.phaseBits, p.x, p.line);
    if (bit < 0 || bit >= geom.dataLength * 8) return;
    if (spec.doubleClick?.(ctx, geom.params, geom.lay, p, bit)) return; // the view's own action (tilemap, D144)
    ctx.dispatch({ type: 'setOffset', offset: Math.floor(bit / 8), bit: bit % 8 });
  }

  /** PNG of what the panel shows (D51): x1, no grid or selection tint, outside the data transparent. */
  function savePng() {
    if (!geom || !last || geom.dataLength === 0) return;
    const { lay, fmt, phaseBits, firstRow, total, zoom } = geom;
    const area = visibleArea(canvas.width, canvas.height, zoom, lay, firstRow, total);
    if (area.width === 0 || area.height === 0) {
      ctx.showMessage('Nothing to export in the view', true);
      return;
    }
    const px = decodeImage(last.data, phaseBits, firstRow, area.rows, area.width, fmt, lay, last.palette);
    const out = document.createElement('canvas');
    out.width = area.width;
    out.height = area.height;
    out.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), area.width, area.height), 0, 0);
    const name = pngName(last.state.sources[0]?.name, last.state.offset, area.width, area.height);
    out.toBlob((blob) => {
      if (!blob) {
        ctx.showMessage('PNG export failed', true);
        return;
      }
      download(blob, name);
      ctx.showMessage(`Saved ${name}`, false);
    }, 'image/png');
  }

  function status(state) {
    if (!geom) return '';
    const s = spec.status(state, state.views[spec.id], geom);
    return hover ? `${s} · ${hover}` : s;
  }

  return { id: spec.id, title: spec.title, mount, unmount, render, status };
}

// Identity of a data buffer for minimap keys (a new pipeline output gets a new id).
const ids = new WeakMap();
let nextId = 1;
function pipelineId(data) {
  let id = ids.get(data);
  if (!id) {
    id = nextId++;
    ids.set(data, id);
  }
  return id;
}
