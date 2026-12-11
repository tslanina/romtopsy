// Tiles view: rows of `tilesPerRow` tiles stored one after another (D29), tile layout in the MAME
// gfx_layout model (D27), compound tiles (D9), plane layouts (D28), grid overlay (D30); or a layout given
// as MAME gfx_layout text (D67).

import { createTilePixelFormat } from '../core/gfx/pixelformat.js';
import { tileLayout, tiles, TILE_PRESETS, MAX_TILE } from '../core/gfx/tilelayout.js';
import { MAX_WIDTH } from '../core/gfx/layout.js';
import { tileSetup } from '../core/gfx/tilesetup.js';
import { parseLayouts, builtinAsLayout, MAME_LAYOUT_NAMES } from '../core/gfx/gfxlayout.js';
import { theme } from './theme.js';
import { PLATFORM_PRESETS, platformPreset, matchingPresets, distinctPresets } from '../core/gfx/tilepresets.js';
import { MAX_TILES_PER_ROW } from '../core/state.js';
import { createGfxView } from './gfx-view.js';
import { pixelSummary } from './gfx-panel.js';
import { zoomSelectHtml } from './gfx-linear.js';

const VIEW_ID = 'gfx-tiles';
const TILES_SLIDER_MAX = 64;
const TYPING_MS = 300;

const opt = (value, label = value) => `<option value="${value}">${label}</option>`;
const field = (label, control, cls = '') => `<label class="field ${cls}"><span>${label}</span>${control}</label>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n) => `0x${n.toString(16).toUpperCase()}`;

/** Sub-tile sizes offered for a tile: divisors (>= 8 when the side is >= 8), without the tile itself. */
function subTileOptions(tileW, tileH, current) {
  const divs = (s) => Array.from({ length: s }, (_, i) => i + 1).filter((d) => s % d === 0 && (s < 8 || d >= 8));
  const list = [];
  for (const h of divs(tileH)) for (const w of divs(tileW)) if (w !== tileW || h !== tileH) list.push([w, h]);
  if ((current[0] !== tileW || current[1] !== tileH) && !list.some(([w, h]) => w === current[0] && h === current[1])) {
    list.push(current);
  }
  return opt(`${tileW}x${tileH}`, 'none') + list.map(([w, h]) => opt(`${w}x${h}`, `${w}×${h}`)).join('');
}

function platformOptions() {
  const groups = [...new Set(PLATFORM_PRESETS.map((x) => x.group))];
  return opt('', '—') + groups.map((g) => `<optgroup label="${g}">${
    PLATFORM_PRESETS.filter((x) => x.group === g).map((x) => opt(x.id, x.name)).join('')}</optgroup>`).join('');
}

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** The layout a gfx_layout text selects: the chosen name, or the first layout of the text. */
function chosenName(params, names) {
  if (params.layoutName && (names.includes(params.layoutName) || MAME_LAYOUT_NAMES.includes(params.layoutName))) return params.layoutName;
  return names[0] ?? '';
}

/**
 * @param {object} ctx
 * @param {{ setup: object|null, usingLastGood: boolean, regionBytes: number }} shared written by prepare()
 */
function createTilesSection(ctx, shared) {
  const el = document.createElement('section');
  el.innerHTML = `
    <h3>Tiles</h3>
    <div class="preset-block">
      <select class="t-platform" aria-label="Platform preset">${platformOptions()}</select>
      <button type="button" class="t-random" title="Apply a random preset (no repeats until all were shown)">Random preset</button>
    </div>
    <div class="field"><span>Layout</span><span class="seg t-mode"><button type="button" data-mode="builtin">Built-in</button><button type="button" data-mode="gfx">gfx_layout</button></span></div>
    <div class="t-builtin">
      ${field('Size', `<select class="t-preset">${TILE_PRESETS.map((s) => opt(s, `${s}×${s}`)).join('')}${opt('', 'custom')}</select>`)}
      <div class="field"><span>W × H</span><span class="inline">
        <input class="t-w mono" type="number" min="1" max="${MAX_TILE}" step="1" aria-label="Tile width">×
        <input class="t-h mono" type="number" min="1" max="${MAX_TILE}" step="1" aria-label="Tile height"></span></div>
      ${field('Sub-tiles', '<select class="t-sub"></select>')}
      ${field('Order', `<select class="t-order">${opt('row', 'Rows first')}${opt('col', 'Columns first')}</select>`, 't-compound')}
      ${field('Planes', `<select class="t-planes">${opt('row', 'In each row')}${opt('tile', 'Whole tile each')}${opt('pairs', 'Pairs in rows')}</select>`, 't-planar')}
    </div>
    <div class="t-gfx">
      <textarea class="t-gl mono" spellcheck="false" autocomplete="off" aria-label="gfx_layout"
        placeholder="Paste a gfx_layout from a MAME driver (or the whole driver file), or type the name of a MAME layout such as gfx_8x8x4_planar"></textarea>
      ${field('Use', '<select class="t-use"></select>')}
      <div class="t-gl-status"></div>
    </div>
    ${field('Grid', '<select class="t-grid"></select>')}
    <button type="button" class="t-copy" title="The current built-in settings as a MAME gfx_layout, on the clipboard">Copy as gfx_layout</button>`;

  const $ = (s) => el.querySelector(s);
  const set = (params) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params });
  const preset = $('.t-preset');
  const w = $('.t-w');
  const h = $('.t-h');
  const sub = $('.t-sub');
  const order = $('.t-order');
  const planes = $('.t-planes');
  const grid = $('.t-grid');
  const platform = $('.t-platform');
  const text = $('.t-gl');
  const use = $('.t-use');
  const status = $('.t-gl-status');
  const copy = $('.t-copy');
  let subKey = '';
  let gridKey = '';
  let useKey = '';
  let lastPreset = '';   // shown when several presets match the current settings
  let matches = [];
  let bag = [];          // random presets still to come (D35)
  let bagSources = null; // state.sources the bag was made for: a new file starts a new bag
  let typing = 0;
  let current = null;    // { state, params } of the last update
  const parsed = { text: null, names: [] };

  const namesOf = (t) => {
    if (parsed.text !== t) {
      parsed.text = t;
      parsed.names = parseLayouts(t).names;
    }
    return parsed.names;
  };

  const applyPreset = (id) => {
    const x = platformPreset(id);
    if (!x) return;
    lastPreset = id;
    if (x.layout) {
      set({ layoutMode: 'gfx', layoutText: x.layout.text, layoutName: x.layout.name });
      return;
    }
    ctx.dispatch({ type: 'setGfx', pixel: x.pixel });
    set({ ...x.tile, layoutMode: 'builtin' });
  };
  platform.addEventListener('change', () => {
    bag = []; // a manual choice starts a new random sequence
    applyPreset(platform.value);
  });
  $('.t-random').addEventListener('click', () => {
    // One preset per distinct decoding; skip the one that gives the current image.
    if (bag.length === 0) bag = shuffled(distinctPresets());
    let id = bag.pop();
    if (matches.includes(id)) {
      if (bag.length === 0) bag = shuffled(distinctPresets().filter((x) => !matches.includes(x)));
      id = bag.pop();
    }
    applyPreset(id);
  });

  $('.t-mode').addEventListener('click', (e) => {
    const mode = e.target.closest('[data-mode]')?.dataset.mode;
    if (!mode || !current) return;
    if (mode === 'gfx' && !current.params.layoutText.trim()) {
      // start from what the built-in settings show
      const b = builtinAsLayout(current.params, current.state.gfx.pixel, 'layout');
      set(b.text ? { layoutMode: 'gfx', layoutText: b.text, layoutName: 'layout' } : { layoutMode: 'gfx' });
      return;
    }
    set({ layoutMode: mode });
  });
  text.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      typing = 0;
      set({ layoutText: text.value });
    }, TYPING_MS);
  });
  text.addEventListener('change', () => {
    clearTimeout(typing);
    typing = 0;
    set({ layoutText: text.value });
  });
  use.addEventListener('change', () => set({ layoutName: use.value }));
  copy.addEventListener('click', () => {
    if (!current) return;
    const p = current.params;
    const b = builtinAsLayout(p, current.state.gfx.pixel, `layout_${p.tileW}x${p.tileH}`);
    if (!b.text) {
      ctx.showMessage(`No gfx_layout: ${b.error}`, true);
      return;
    }
    navigator.clipboard.writeText(b.text).then(
      () => ctx.showMessage(`Copied gfx_layout (${b.width}×${b.height}, ${b.planes} plane${b.planes > 1 ? 's' : ''})`, false),
      (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true));
  });

  preset.addEventListener('change', () => {
    if (preset.value) {
      const s = Number(preset.value);
      set({ tileW: s, tileH: s });
    }
  });
  for (const [input, key] of [[w, 'tileW'], [h, 'tileH']]) {
    input.addEventListener('change', () => {
      const v = Number.parseInt(input.value, 10);
      if (Number.isFinite(v)) set({ [key]: v });
      else ctx.requestRender();
    });
  }
  sub.addEventListener('change', () => {
    const [sw, sh] = sub.value.split('x').map(Number);
    set({ subW: sw, subH: sh });
  });
  order.addEventListener('change', () => set({ subOrder: order.value }));
  planes.addEventListener('change', () => set({ planeLayout: planes.value }));
  grid.addEventListener('change', () => set({ grid: grid.value }));

  function statusHTML() {
    const s = shared.setup;
    if (!s) return '';
    if (s.error) {
      return `<span class="err">✗ ${esc(s.error.message)}</span>${shared.usingLastGood ? '<br><span class="muted">The last valid layout stays on screen.</span>' : ''}`;
    }
    const ev = s.ev;
    if (!ev) return '';
    const bytes = ev.charinc % 8 === 0 ? `${ev.charinc / 8} B` : `${ev.charinc} bits`;
    const fr = ev.fracs.length
      ? `<br><span class="muted">${ev.fracs.map((f) => `RGN_FRAC(${f.num},${f.den}) = ${hex(f.bits / 8)} B`).join(', ')} of the ${hex(shared.regionBytes)} B result</span>`
      : '';
    return `<span class="ok">✓</span> ${ev.width}×${ev.height} · ${ev.planes} plane${ev.planes > 1 ? 's' : ''}${ev.raw ? ' (raw bytes)' : ''} · ${bytes} per tile · ${ev.total} tiles${fr}`;
  }

  function update(state, params) {
    current = { state, params };
    const gfx = params.layoutMode === 'gfx';
    const { tileW, tileH, subW, subH } = params;
    const compound = !gfx && (subW !== tileW || subH !== tileH);
    if (state.sources !== bagSources) {
      bag = []; // new file loaded
      bagSources = state.sources;
    }
    matches = matchingPresets(state.gfx.pixel, params);
    platform.value = matches.includes(lastPreset) ? lastPreset : (matches[0] ?? '');
    if (!platform.value && gfx) platform.selectedIndex = 0;
    platform.title = platformPreset(platform.value)?.name ?? 'No preset matches the current settings';
    for (const b of el.querySelectorAll('.t-mode button')) b.classList.toggle('on', b.dataset.mode === params.layoutMode);
    $('.t-builtin').hidden = gfx;
    $('.t-gfx').hidden = !gfx;
    copy.hidden = gfx;

    if (gfx) {
      if (document.activeElement !== text && !typing && text.value !== params.layoutText) text.value = params.layoutText;
      const names = namesOf(params.layoutText);
      const uk = JSON.stringify(names);
      if (uk !== useKey) {
        useKey = uk;
        use.innerHTML = (names.length ? `<optgroup label="In the text">${names.map((n) => opt(n)).join('')}</optgroup>` : '')
          + `<optgroup label="MAME built-in">${MAME_LAYOUT_NAMES.filter((n) => !names.includes(n)).map((n) => opt(n)).join('')}</optgroup>`;
      }
      use.value = chosenName(params, names) || params.layoutName;
      status.innerHTML = statusHTML();
    } else {
      preset.value = tileW === tileH && TILE_PRESETS.includes(tileW) ? String(tileW) : '';
      if (document.activeElement !== w) w.value = String(tileW);
      if (document.activeElement !== h) h.value = String(tileH);
      const sk = `${tileW}x${tileH}/${subW}x${subH}`;
      if (sk !== subKey) {
        sub.innerHTML = subTileOptions(tileW, tileH, [subW, subH]);
        subKey = sk;
      }
      sub.value = `${subW}x${subH}`;
      order.value = params.subOrder;
      planes.value = params.planeLayout;
      el.querySelector('.t-compound').hidden = !compound;
      el.querySelector('.t-planar').hidden = state.gfx.pixel.kind !== 'planar';
      copy.disabled = state.gfx.pixel.kind === 'direct';
      copy.title = copy.disabled ? 'Direct color has no gfx_layout (MAME layouts are indexed)' : 'The current built-in settings as a MAME gfx_layout, on the clipboard';
    }
    const gk = String(compound);
    if (gk !== gridKey) {
      grid.innerHTML = opt('off', 'Off') + opt('tiles', 'Tiles') + (compound ? opt('sub', 'Tiles + sub-tiles') : '');
      gridKey = gk;
    }
    grid.value = params.grid === 'sub' && !compound ? 'tiles' : params.grid;
  }

  return { el, update };
}

function hline(frame32, W, y, x1, color) {
  frame32.fill(color, y * W, y * W + Math.min(W, x1));
}

function vline(frame32, W, x, y1, color) {
  for (let y = 0, o = x; y < y1; y++, o += W) frame32[o] = color;
}

function drawGrid(frame32, W, H, { lay, zoom, drawRows, params }) {
  if (params.grid === 'off') return;
  const { tileW, tileH, subW, subH } = lay.tile;
  const { accent: GRID_COLOR, accentDim: SUBGRID_COLOR } = theme();
  const imgW = Math.min(W, lay.width * zoom + 1);
  const imgH = Math.min(H, drawRows * tileH * zoom + 1);
  const lines = (step, size, limit, draw, color, skipStep) => {
    for (let p = 0; p <= size && p * zoom < limit; p += step) {
      if (!skipStep || p % skipStep !== 0) draw(p * zoom, color);
    }
  };
  if (params.grid === 'sub' && (subW !== tileW || subH !== tileH)) {
    lines(subW, lay.width, imgW, (x, c) => vline(frame32, W, x, imgH, c), SUBGRID_COLOR, tileW);
    lines(subH, drawRows * tileH, imgH, (y, c) => hline(frame32, W, y, imgW, c), SUBGRID_COLOR, tileH);
  }
  lines(tileW, lay.width, imgW, (x, c) => vline(frame32, W, x, imgH, c), GRID_COLOR, 0);
  lines(tileH, drawRows * tileH, imgH, (y, c) => hline(frame32, W, y, imgW, c), GRID_COLOR, 0);
}

export function createGfxTilesView() {
  // written by prepare(), read by the panel section and the status line
  const shared = { setup: null, lastGood: null, usingLastGood: false, regionBytes: 0, tileW: 8 };

  return createGfxView({
    id: VIEW_ID,
    title: 'Tiles',
    wheelRows: 1,
    toolbarHtml: `
      <span class="width-group">
        <label>Tiles/row <input class="t-per-row mono" type="number" min="1" max="${MAX_TILES_PER_ROW}" step="1"></label>
        <input class="t-per-row-slider" type="range" min="1" max="${TILES_SLIDER_MAX}" step="1" aria-label="Tiles per row">
      </span>
      ${zoomSelectHtml()}`,

    bindToolbar(root, ctx) {
      const set = (params) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params });
      const input = root.querySelector('.t-per-row');
      input.addEventListener('change', () => {
        const v = Number.parseInt(input.value, 10);
        if (Number.isFinite(v)) set({ tilesPerRow: v });
        else ctx.requestRender();
      });
      const slider = root.querySelector('.t-per-row-slider');
      slider.addEventListener('input', () => set({ tilesPerRow: Number(slider.value) }));
      const zoom = root.querySelector('.w-zoom');
      zoom.addEventListener('change', () => set({ zoom: Number(zoom.value) }));
    },

    syncToolbar(root, state, params) {
      const input = root.querySelector('.t-per-row');
      if (document.activeElement !== input) input.value = String(params.tilesPerRow);
      root.querySelector('.t-per-row-slider').value = String(Math.min(params.tilesPerRow, TILES_SLIDER_MAX));
      root.querySelector('.w-zoom').value = String(params.zoom);
    },

    prepare(state, params, data) {
      const setup = tileSetup(params, state.gfx.pixel, data.length);
      shared.setup = setup;
      shared.regionBytes = data.length;
      shared.usingLastGood = false;
      let { tl, fmt } = setup;
      if (setup.error) {
        if (shared.lastGood) {
          ({ tl, fmt } = shared.lastGood);
          shared.usingLastGood = true;
        } else {
          tl = tileLayout(params, state.gfx.pixel);
          fmt = createTilePixelFormat(state.gfx.pixel, tl);
        }
      } else if (params.layoutMode === 'gfx') {
        shared.lastGood = { tl, fmt };
      }
      shared.tileW = tl.tileW;
      const perRow = Math.max(1, Math.min(params.tilesPerRow, Math.floor(MAX_WIDTH / tl.tileW)));
      const custom = params.layoutMode === 'gfx' && (setup.ev || shared.usingLastGood);
      const pixelNote = custom ? `From the gfx_layout: ${fmt.bpp} plane${fmt.bpp > 1 ? 's' : ''}, the first plane in the text is the top bit of the color index (MAME order).` : undefined;
      return { fmt, lay: tiles(tl, perRow), pixelNote };
    },

    dragWidth(params, dataPixels) {
      return { tilesPerRow: params.tilesPerRow + Math.round(dataPixels / shared.tileW) };
    },

    hoverExtra(params, lay, x, line) {
      const tile = Math.floor(line / lay.rowHeight) * lay.tilesPerRow + Math.floor(x / lay.tile.tileW);
      return ` · tile 0x${tile.toString(16).toUpperCase()}`;
    },

    createSection: (ctx) => createTilesSection(ctx, shared),
    overlay: drawGrid,

    status(state, params, geom) {
      const t = geom.lay.tile;
      const per = geom.lay.tilesPerRow;
      const head = `row ${geom.firstRow} / ${Math.max(0, geom.total - 1)} · tile ${geom.firstRow * per}`;
      if (params.layoutMode === 'gfx' && shared.setup?.ev) {
        return `${head} · ${per} × ${shared.setup.ev.name} ${t.tileW}×${t.tileH} · ×${params.zoom} · ${geom.fmt.bpp} planes`;
      }
      const sub = t.subW !== t.tileW || t.subH !== t.tileH ? ` of ${t.subW}×${t.subH}` : '';
      return `${head} · ${per} × ${t.tileW}×${t.tileH}${sub} · ×${params.zoom} · ${pixelSummary(state.gfx.pixel)}`;
    },
  });
}
