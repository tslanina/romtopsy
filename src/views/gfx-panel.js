// Side panel of the graphics views (D21): pixel format and palette, both in state.gfx (D22).
// Built once; update() syncs the controls with the state and shows only those of the active modes.

import { PACKED_BPP, PLANAR_PLANES } from '../core/gfx/pixelformat.js';
import { COLOR_FORMATS, colorFormat } from '../core/gfx/colorformat.js';
import { PALETTE_FORMATS, bankCount } from '../core/gfx/palette.js';
import { pixelDepth } from '../core/state.js';
import { PAL_FORMATS, findPalettes } from '../core/gfx/palfind.js';

const PALETTE_SWATCH_PX = 13;  // CSS px per palette entry in the strip
const PALETTE_COLUMNS = 16;

const opt = (value, label = value) => `<option value="${value}">${label}</option>`;

function colorFormatOptions(filter = () => true) {
  const groups = [8, 16, 24, 32]
    .map((bits) => [bits, COLOR_FORMATS.filter((f) => f.bits === bits && filter(f))])
    .filter(([, list]) => list.length > 0);
  return groups.map(([bits, list]) => `<optgroup label="${bits}-bit">${list.map((f) => opt(f.name)).join('')}</optgroup>`).join('');
}

const field = (label, control, show = '') =>
  `<label class="field"${show ? ` data-show="${show}"` : ''}><span>${label}</span>${control}</label>`;

const select = (key, options, type = 'str') => `<select data-key="${key}" data-type="${type}">${options}</select>`;

const PANEL_HTML = `
  <section class="pf-note" hidden>
    <h3>Pixel format</h3>
    <p class="note muted"></p>
  </section>
  <section class="pf-section">
    <h3>Pixel format</h3>
    ${field('Mode', select('pixel.kind', opt('packed', 'Packed') + opt('planar', 'Planar') + opt('direct', 'Direct color')))}
    ${field('Bits/pixel', select('pixel.bpp', PACKED_BPP.map((b) => opt(b)).join(''), 'num'), 'packed')}
    ${field('Left pixel', select('pixel.order', opt('msb', 'in MSB') + opt('lsb', 'in LSB')), 'packed')}
    ${field('Planes', select('pixel.planes', PLANAR_PLANES.map((p) => opt(p)).join(''), 'num'), 'planar')}
    ${field('Unit', select('pixel.unit', opt(1, 'Byte') + opt(2, 'Word (16-bit BE)'), 'num'), 'planar')}
    ${field('1st unit is', select('pixel.planeOrder', opt('lsb', 'Index bit 0') + opt('msb', 'Index top bit')), 'planar')}
    ${field('Format', select('pixel.color', colorFormatOptions()), 'direct')}
    ${field('Endian', select('pixel.endian', opt('le', 'Little') + opt('be', 'Big')), 'direct-endian')}
    ${field('Expand', select('pixel.expand', opt('replicate', 'Replicate bits') + opt('shift', 'Shift only')), 'direct-expand')}
  </section>
  <section class="palette-section">
    <h3>Palette</h3>
    ${field('Type', select('palette.kind',
      opt('gray', 'Gray ramp') + opt('gray-inverted', 'Inverted gray ramp') + opt('falsecolor', 'False color')
      + opt('format', 'Color format') + opt('random', 'Random') + opt('data', 'From data')))}
    ${field('Format', select('palette.format', colorFormatOptions((f) => PALETTE_FORMATS.includes(f.name))), 'pal-format')}
    <div class="field" data-show="pal-random"><span>Seed</span>
      <span class="inline"><span class="pal-seed mono"></span><button type="button" class="pal-randomize">Randomize</button></span></div>
    <div class="field" data-show="pal-data"><span>Offset</span>
      <span class="inline"><input type="text" class="mono" data-key="palette.offset" data-type="hex" spellcheck="false" autocomplete="off">
      <button type="button" class="pal-here" title="Use the current view offset">Here</button></span></div>
    ${field('Format', select('palette.dataFormat', colorFormatOptions()), 'pal-data')}
    ${field('Endian', select('palette.dataEndian', opt('le', 'Little') + opt('be', 'Big')), 'pal-data-endian')}
    ${field('Expand', select('palette.expand', opt('replicate', 'Replicate bits') + opt('shift', 'Shift only')), 'pal-expand')}
    ${field('Index XOR', '<input type="text" class="mono" data-key="palette.xor" data-type="hex" spellcheck="false" autocomplete="off">')}
    ${field('Bank', '<select data-key="palette.bank" data-type="num"></select>', 'pal-bank')}
    <canvas class="pal-strip"></canvas>
    <div class="pal-find">
      <span class="inline"><button type="button" class="pal-find-go" title="Look for palettes in the data (the result of the pipeline): click one to use it">Find in data</button>
        <select class="pal-find-fmt" aria-label="Palette format to look for" title="auto: by the header of the data (a console ROM), all formats otherwise (VRAM / CRAM dumps)">
          <option value="auto">auto</option>${PAL_FORMATS.map((f) => opt(f.id, f.name)).join('')}</select></span>
      <p class="pal-find-info muted note" hidden></p>
      <div class="pal-found"></div>
    </div>
  </section>`;

function parseHex(text) {
  const s = String(text).trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]{1,13}$/i.test(s) ? Number.parseInt(s, 16) : NaN;
}

const hex = (n, digits = 2) => `0x${n.toString(16).toUpperCase().padStart(digits, '0')}`;

/**
 * @param {{ dispatch(action: object): void, requestRender(): void }} ctx
 */
export function createGfxPanel(ctx) {
  const el = document.createElement('aside');
  el.className = 'side-panel';
  el.innerHTML = PANEL_HTML;

  const controls = [...el.querySelectorAll('[data-key]')];
  const shown = [...el.querySelectorAll('[data-show]')];
  const paletteSection = el.querySelector('.palette-section');
  const pfSection = el.querySelector('.pf-section');
  const pfNote = el.querySelector('.pf-note');
  const bankSelect = el.querySelector('[data-key="palette.bank"]');
  const seedText = el.querySelector('.pal-seed');
  const strip = el.querySelector('.pal-strip');
  const strip2d = strip.getContext('2d');
  let bankOptions = -1;
  let lastState = null;

  const commit = (key, value) => {
    const [group, name] = key.split('.');
    ctx.dispatch({ type: 'setGfx', [group]: { [name]: value } });
  };

  for (const c of controls) {
    const { key, type } = c.dataset;
    if (type === 'hex') {
      const apply = () => {
        const v = parseHex(c.value);
        const max = key === 'palette.xor' ? 0xff : Number.MAX_SAFE_INTEGER;
        if (Number.isFinite(v) && v <= max) {
          c.classList.remove('invalid');
          commit(key, v);
        } else {
          c.classList.add('invalid');
        }
      };
      c.addEventListener('change', apply);
      c.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') apply();
        if (e.key === 'Escape') {
          c.classList.remove('invalid');
          c.blur();
          ctx.requestRender();
        }
      });
      c.addEventListener('blur', () => ctx.requestRender());
    } else {
      c.addEventListener('change', () => {
        commit(key, type === 'num' ? Number(c.value) : type === 'bool' ? c.checked : c.value);
      });
    }
  }

  el.querySelector('.pal-randomize').addEventListener('click', () => {
    commit('palette.seed', crypto.getRandomValues(new Uint32Array(1))[0]);
  });
  el.querySelector('.pal-here').addEventListener('click', () => {
    if (lastState) commit('palette.offset', lastState.offset);
  });

  // D144: palettes found in the data; a click uses one (From data, its offset and format, bank 0)
  const found = el.querySelector('.pal-found');
  const findInfo = el.querySelector('.pal-find-info');
  let foundList = [];
  let foundData = null;
  el.querySelector('.pal-find-go').addEventListener('click', () => {
    const data = ctx.pipeline?.().data;
    if (!data?.length) return;
    const fmtSel = el.querySelector('.pal-find-fmt').value;
    findInfo.hidden = false;
    findInfo.textContent = 'Looking…';
    setTimeout(() => { // let "Looking…" show
      const r = findPalettes(data, fmtSel === 'auto' ? {} : { formats: [fmtSel] });
      foundList = r.candidates;
      foundData = data;
      const what = fmtSel === 'auto' ? (r.platform ? `${r.platform} (from the header)` : 'all formats') : PAL_FORMATS.find((f) => f.id === fmtSel).name;
      findInfo.textContent = foundList.length
        ? `${foundList.length}${foundList.length >= 30 ? '+' : ''} candidates of ${r.size} colors, best first · ${what}`
        : `No palettes found · ${what}`;
      found.innerHTML = foundList.map((c, i) => `<button type="button" class="pal-cand" data-i="${i}" title="Use: From data at ${hex(c.offset, 1)}, ${c.color} ${c.endian.toUpperCase()}">
        <span class="mono">${hex(c.offset, 1)}</span><canvas width="${c.entries}" height="1"></canvas></button>`).join('');
      found.querySelectorAll('canvas').forEach((cv, i) => {
        const g = cv.getContext('2d');
        const img = g.createImageData(cv.width, 1);
        new Uint32Array(img.data.buffer).set(foundList[i].colors);
        g.putImageData(img, 0, 0);
      });
    }, 20);
  });
  found.addEventListener('click', (e) => {
    const b = e.target.closest('.pal-cand');
    if (!b) return;
    const c = foundList[Number(b.dataset.i)];
    ctx.dispatch({ type: 'setGfx', palette: { kind: 'data', offset: c.offset, dataFormat: c.color, dataEndian: c.endian, bank: 0 } });
  });

  /**
   * @param {object} state
   * @param {Uint32Array|null} paletteRgba effective palette (null for direct color)
   * @param {{ depth: number, note: string }|null} [given] the pixel format comes from elsewhere (gfx_layout, D67)
   */
  function update(state, paletteRgba, given = null) {
    lastState = state;
    // the found palettes belong to the data they were found in
    const now = ctx.pipeline?.().data;
    if (foundData && now !== foundData) {
      foundList = [];
      foundData = null;
      found.innerHTML = '';
      findInfo.hidden = true;
    }
    const pal = state.gfx.palette;
    for (const b of found.querySelectorAll('.pal-cand')) {
      const c = foundList[Number(b.dataset.i)];
      b.classList.toggle('on', pal.kind === 'data' && pal.offset === c.offset && pal.dataFormat === c.color);
    }
    const { pixel, palette } = state.gfx;
    const depth = given ? given.depth : pixelDepth(pixel);
    pfSection.hidden = !!given;
    pfNote.hidden = !given;
    if (given) pfNote.querySelector('.note').textContent = given.note;
    const directFmt = colorFormat(pixel.color);
    const dataFmt = colorFormat(palette.dataFormat);
    const banks = palette.kind === 'gray' || palette.kind === 'gray-inverted' ? 1 : bankCount(depth || 8);

    if (banks !== bankOptions) {
      bankSelect.innerHTML = Array.from({ length: banks }, (_, b) => opt(b, `${b} (${hex(b << depth)}–${hex(((b + 1) << depth) - 1)})`)).join('');
      bankOptions = banks;
    }

    const visible = {
      packed: pixel.kind === 'packed',
      planar: pixel.kind === 'planar',
      direct: pixel.kind === 'direct',
      'direct-endian': pixel.kind === 'direct' && directFmt.endianSelectable,
      'direct-expand': pixel.kind === 'direct' && directFmt.bits <= 16,
      'pal-format': palette.kind === 'format',
      'pal-random': palette.kind === 'random',
      'pal-data': palette.kind === 'data',
      'pal-data-endian': palette.kind === 'data' && dataFmt.endianSelectable,
      'pal-expand': palette.kind === 'format' || (palette.kind === 'data' && dataFmt.bits <= 16),
      'pal-bank': banks > 1,
    };
    for (const s of shown) s.hidden = !visible[s.dataset.show];
    paletteSection.hidden = depth === 0;

    for (const c of controls) {
      if (document.activeElement === c && c.dataset.type === 'hex') continue; // do not overwrite typing
      const [group, name] = c.dataset.key.split('.');
      let value = state.gfx[group][name];
      if (c.dataset.key === 'palette.bank') value = Math.min(value, banks - 1);
      if (c.dataset.type === 'bool') c.checked = value;
      else if (c.dataset.type === 'hex') {
        c.value = hex(value, c.dataset.key === 'palette.xor' ? 2 : 1);
        c.classList.remove('invalid');
      } else c.value = String(value);
    }
    seedText.textContent = hex(palette.seed >>> 0, 8);

    if (paletteRgba) drawStrip(paletteRgba);
  }

  function drawStrip(colors) {
    const cols = Math.min(PALETTE_COLUMNS, colors.length);
    const rows = Math.ceil(colors.length / cols);
    if (strip.width !== cols || strip.height !== rows) {
      strip.width = cols;
      strip.height = rows;
      strip.style.width = `${cols * PALETTE_SWATCH_PX}px`;
      strip.style.height = `${rows * PALETTE_SWATCH_PX}px`;
    }
    const img = strip2d.createImageData(cols, rows);
    new Uint32Array(img.data.buffer).set(colors);
    strip2d.putImageData(img, 0, 0);
  }

  return { el, update };
}

/** Short description of the pixel format for the status line. */
export function pixelSummary(pixel) {
  switch (pixel.kind) {
    case 'packed':
      return `${pixel.bpp}bpp packed${pixel.order === 'lsb' ? ' LSB' : ''}`;
    case 'planar':
      return `${pixel.planes}bpp planar${pixel.unit === 2 ? ' word' : ''}${pixel.planeOrder === 'msb' ? ' MSB-first' : ''}`;
    default: {
      const f = colorFormat(pixel.color);
      return `${f.name}${f.endianSelectable ? ` ${pixel.endian.toUpperCase()}` : ''}`;
    }
  }
}
