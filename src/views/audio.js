// Audio view (D11, D46-D49): horizontal timeline. Overview of the whole data on top (envelope, view frame,
// click = jump), waveform of the visible part below; wheel scrolls in time, Ctrl+wheel zooms, drag
// selects (shared selection, in bytes), double-click sets the offset with the anchor (ADPCM reset point).
// Playback through Web Audio; export as 16-bit WAV.

import { AUDIO_RATE_MIN, AUDIO_RATE_MAX, AUDIO_SPP } from '../core/state.js';
import { AUDIO_FORMATS, createAudioSource, buildWav, resample, nibbleCodec } from '../core/audio/audio.js';
import { rankFormats, WHICH_MAX_BYTES } from '../core/audio/which.js';
import { theme, checkerAt } from './theme.js';
import { classifyBlocks, soundRegions, blockCount } from '../core/analysis/sound.js';

const SLICE_BLOCKS = 512; // 512 KB per slice of the sample search

// Sample search per data buffer, kept across view switches.
const soundJobs = new WeakMap();
function soundJob(d) {
  let job = soundJobs.get(d);
  if (!job) {
    const n = blockCount(d.length);
    job = { n, next: 0, cls: new Uint8Array(n), rough: new Float32Array(n), regions: null, timer: 0 };
    soundJobs.set(d, job);
  }
  return job;
}
import { baseName } from '../core/export.js';
import { download } from './download.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';

const VIEW_ID = 'audio';
const RATE_PRESETS = [4000, 5512, 7575, 8000, 11025, 16000, 22050, 32000, 44100, 48000];
const FORMAT_LABELS = { u8: 'u8', s8: 's8', u16le: 'u16 LE', s16le: 's16 LE', u16be: 'u16 BE', s16be: 's16 BE', ulaw: 'μ-law', alaw: 'A-law', c352: 'Namco C352 μ-law',
  oki: 'OKI ADPCM', upd7759: 'uPD7759 ADPCM', ima: 'IMA ADPCM', adpcma: 'Yamaha ADPCM-A', adpcmb: 'Yamaha ADPCM-B', ymz280b: 'Yamaha YMZ280B / AICA ADPCM', brr: 'SNES BRR', spu: 'PlayStation SPU ADPCM' };
export const audioFormatLabel = (f) => FORMAT_LABELS[f] ?? f;
const PLAY_LIMIT_S = 60;
const ENVELOPE_SAMPLES = 128;        // samples read per overview column
const DIRECT_LIMIT = 2 * 1024 * 1024; // PCM: decode the whole window up to this many samples, else sample columns
const DRAG_THRESHOLD_PX = 3;


const hex = (n) => n.toString(16).toUpperCase();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const opt = (v, l = v) => `<option value="${v}">${l}</option>`;

/** Physical-pixel canvas that keeps its backing store equal to its device size (D16). */
function deviceCanvas(canvas, onResize) {
  const ro = new ResizeObserver((entries) => {
    const e = entries[0];
    const box = e.devicePixelContentBoxSize?.[0];
    const w = box ? box.inlineSize : Math.round(e.contentRect.width * devicePixelRatio);
    const h = box ? box.blockSize : Math.round(e.contentRect.height * devicePixelRatio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      onResize();
    }
  });
  try {
    ro.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    ro.observe(canvas);
  }
  return ro;
}

function vline(px, W, x, y0, y1, color) {
  const a = Math.min(y0, y1);
  const b = Math.max(y0, y1);
  for (let y = a, o = a * W + x; y <= b; y++, o += W) px[o] = color;
}

export function createAudioView() {
  let ctx = null;
  let root = null;
  let wave = null;
  let over = null;
  let hints = null;       // sample-like regions strip
  let hintsKey = '';
  let waveWrap = null;
  let overFrame = null;
  let overSel = null;
  let playhead = null;
  const observers = [];
  let state = null;
  let data = new Uint8Array(0);
  let source = null;
  let sourceKey = '';
  let overKey = '';
  let geom = null;        // { first, spp, W, total }
  let hover = '';
  let drag = null;
  let audioCtx = null;
  let playing = null;     // { node, startTime, from, length, rate, loop }

  const dataIds = new WeakMap();
  let nextId = 1;
  const dataId = (d) => {
    if (!dataIds.has(d)) dataIds.set(d, nextId++);
    return dataIds.get(d);
  };

  const params = () => state.views[VIEW_ID];

  function getSource() {
    const p = params();
    const key = `${dataId(data)}/${p.format}/${p.channels}/${p.nibbles}/${state.anchorBits}`;
    if (key !== sourceKey) {
      source = createAudioSource(data, p, state.anchorBits);
      sourceKey = key;
    }
    return source;
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="copy-group a-transport">
          <button type="button" class="a-play primary">▶ Play</button>
          <button type="button" class="a-stop" disabled>■ Stop</button>
          <label><input type="checkbox" class="a-loop"> Loop</label>
        </span>
        <label>Format <select class="a-format">${AUDIO_FORMATS.map((f) => opt(f, FORMAT_LABELS[f])).join('')}</select></label>
        <label class="a-ch">Channels <select class="a-channels">${opt(1, 'Mono')}${opt(2, 'Stereo')}</select></label>
        <label class="a-nib">Nibbles <select class="a-nibbles">${opt('high', 'High first')}${opt('low', 'Low first')}</select></label>
        <label>Rate <input class="a-rate mono" type="number" min="${AUDIO_RATE_MIN}" max="${AUDIO_RATE_MAX}" step="1">
          <select class="a-rate-preset" aria-label="Rate preset">${opt('', 'presets')}${RATE_PRESETS.map((r) => opt(r)).join('')}</select></label>
        <label>Zoom <input class="a-zoom" type="range" min="0" max="${AUDIO_SPP.length - 1}" step="1"><span class="a-zoom-text mono muted"></span></label>
        <button type="button" class="a-which" title="Decode the selection (or 32 KB from the position) in every format and rank them: the right one gives smooth sound, a wrong one noise or a random walk">Which format?</button>
        <span class="copy-group">
          <button type="button" class="a-wav">Export WAV</button>
          <button type="button" class="a-clear" title="Clear the selection (zoom then keeps the middle of the view)">Clear selection</button>
        </span>
        <span class="copy-group">
          <button type="button" class="a-prev-s" title="Previous sample-like region (8-bit PCM)">◀ Sample</button>
          <button type="button" class="a-next-s" title="Next sample-like region (8-bit PCM)">Sample ▶</button>
        </span>
      </div>
      <div class="view-body audio-body">
        <div class="a-which-panel" hidden></div>
        <div class="audio-hints" title="Sample-like regions (8-bit PCM); click one to select it"><canvas></canvas></div>
        <div class="audio-overview"><canvas></canvas><div class="audio-over-sel"></div><div class="audio-over-frame"></div></div>
        <div class="audio-wave"><canvas></canvas><div class="audio-playhead" hidden></div>
          ${EMPTY_NOTE_HTML}</div>
      </div>`;
    over = root.querySelector('.audio-overview canvas');
    wave = root.querySelector('.audio-wave canvas');
    waveWrap = root.querySelector('.audio-wave');
    overFrame = root.querySelector('.audio-over-frame');
    overSel = root.querySelector('.audio-over-sel');
    playhead = root.querySelector('.audio-playhead');
    hints = root.querySelector('.audio-hints canvas');
    observers.push(deviceCanvas(hints, () => {
      hintsKey = '';
      ctx.requestRender();
    }));
    root.querySelector('.audio-hints').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const region = regionAtFraction((e.clientX - r.left) / r.width);
      if (region) applyRegion(region);
    });
    observers.push(deviceCanvas(wave, () => ctx.requestRender()));
    observers.push(deviceCanvas(over, () => {
      overKey = '';
      ctx.requestRender();
    }));

    const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });
    const $ = (s) => root.querySelector(s);
    // a nibble codec starts in its usual nibble order (IMA: low first)
    $('.a-format').addEventListener('change', (e) => set({ format: e.target.value, ...(nibbleCodec(e.target.value)?.order ? { nibbles: nibbleCodec(e.target.value).order } : {}) }));
    $('.a-channels').addEventListener('change', (e) => set({ channels: Number(e.target.value) }));
    $('.a-nibbles').addEventListener('change', (e) => set({ nibbles: e.target.value }));
    $('.a-rate').addEventListener('change', (e) => {
      const v = Number.parseInt(e.target.value, 10);
      if (Number.isFinite(v)) set({ rate: v });
      else ctx.requestRender();
    });
    $('.a-rate-preset').addEventListener('change', (e) => {
      if (e.target.value) set({ rate: Number(e.target.value) });
    });
    $('.a-zoom').addEventListener('input', (e) => zoomTo(AUDIO_SPP[Number(e.target.value)]));
    $('.a-clear').addEventListener('click', () => ctx.dispatch({ type: 'setSelection', selection: null }));
    $('.a-loop').addEventListener('change', (e) => set({ loop: e.target.checked }));
    $('.a-play').addEventListener('click', play);
    $('.a-stop').addEventListener('click', stop);
    $('.a-wav').addEventListener('click', exportWav);
    $('.a-which').addEventListener('click', whichFormat);
    $('.a-which-panel').addEventListener('click', (e) => {
      const panel = e.currentTarget;
      if (e.target.closest('.a-which-close')) { panel.hidden = true; return; }
      const b = e.target.closest('[data-k]');
      if (!b || !whichResult) return;
      const r = whichResult[Number(b.dataset.k)];
      const codec = nibbleCodec(r.format);
      set({ format: r.format, channels: r.channels ?? 1, ...(r.nibbles ? { nibbles: r.nibbles } : codec?.nibble ? { nibbles: codec.order } : {}) });
      if (r.phase !== undefined) { // blocks start where the position is: move it onto the block grid found
        const at = state.offset - ((state.offset - r.phase) % codec.bytes + codec.bytes) % codec.bytes;
        ctx.dispatch({ type: 'setOffset', offset: Math.max(0, at) });
      }
      panel.hidden = true;
    });
    $('.a-prev-s').addEventListener('click', () => stepRegion(-1));
    $('.a-next-s').addEventListener('click', () => stepRegion(1));

    waveWrap.addEventListener('wheel', onWheel, { passive: false });
    waveWrap.addEventListener('pointerdown', onPointerDown);
    waveWrap.addEventListener('pointermove', onPointerMove);
    waveWrap.addEventListener('pointerup', onPointerUp);
    waveWrap.addEventListener('pointercancel', () => { drag = null; });
    waveWrap.addEventListener('pointerleave', () => setHover(''));
    waveWrap.addEventListener('dblclick', onDoubleClick);

    const overWrap = root.querySelector('.audio-overview');
    let overDrag = false;
    const jump = (e) => {
      const r = overWrap.getBoundingClientRect();
      jumpToFraction(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    };
    overWrap.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      overDrag = true;
      try {
        overWrap.setPointerCapture(e.pointerId);
      } catch {
        // synthetic event
      }
      jump(e);
    });
    overWrap.addEventListener('pointermove', (e) => {
      if (overDrag) jump(e);
    });
    overWrap.addEventListener('pointerup', () => { overDrag = false; });

    container.append(root);
  }

  // ---- which format (D192) ----

  let whichResult = null;
  function whichFormat() {
    if (!data.length) return;
    const sel = state.selection;
    const a = sel ? sel.start : state.offset;
    const b = sel ? sel.end : Math.min(data.length, a + 32768);
    whichResult = rankFormats(data, a, b);
    const panel = root.querySelector('.a-which-panel');
    const rows = whichResult.slice(0, 10).map((r, k) => {
      const extra = [r.nibbles ? `${r.nibbles} nibble first` : '', r.phase !== undefined ? `blocks at offset mod ${nibbleCodec(r.format).bytes} = ${r.phase}` : '', r.channels === 2 ? 'stereo' : ''].filter(Boolean).join(', ');
      return `<tr><td>${k + 1}.</td><td>${esc(FORMAT_LABELS[r.format])}${extra ? ` <span class="muted">(${esc(extra)})</span>` : ''}</td><td class="mono">${r.score.toFixed(2)}</td>
        <td class="muted mono" title="second differences / first differences · wander of the means · share at full scale">${r.rough.toFixed(2)} · ${r.wander.toFixed(2)} · ${(r.clip * 100).toFixed(0)} %</td><td><button type="button" data-k="${k}">Use</button></td></tr>`;
    }).join('');
    const top = whichResult[0];
    const unsure = !top || top.score > 0.85 || (whichResult[1] && whichResult[1].score - top.score < 0.05);
    panel.innerHTML = `<div class="a-which-head"><b>Which format?</b> <span class="muted mono">0x${hex(a)}–0x${hex(Math.min(b, a + WHICH_MAX_BYTES) - 1)}</span><button type="button" class="a-which-close" title="Close">×</button></div>
      ${!top ? '<p class="note muted">This piece is one repeated byte or silence in every format: nothing to rank. Move to a part that is surely sound.</p>' : `<table>${rows}</table>
      <p class="note muted">Lower is smoother. ${unsure ?'No clear winner: the piece may be noise, silence, or not sound — select a part that is surely sound (speech, music).' : `The best by a margin: ${esc(FORMAT_LABELS[top.format])}.`} Columns: roughness (white noise 3, a random walk 2), wander, clipping.</p>`}`;
    panel.hidden = false;
  }

  function unmount() {
    stop();
    for (const o of observers) o.disconnect();
    observers.length = 0;
    root?.remove();
    root = wave = over = hints = waveWrap = overFrame = overSel = playhead = null;
    overKey = '';
    hintsKey = '';
    hover = '';
    geom = null;
  }

  // ---- position ----

  function positionOf(sample) {
    const lay = source.layout;
    const byte = lay.byteOf(sample);
    return { bits: byte * 8 + (lay.nibble && sample & 1 ? 4 : 0), byte };
  }

  function scrollToSample(sample) {
    if (!geom) return;
    const max = Math.max(0, geom.total - 1);
    const s = Math.max(0, Math.min(max, Math.round(sample)));
    if (s === geom.first) return;
    ctx.dispatch({ type: 'setPositionBits', bits: positionOf(s).bits });
    geom.first = s;
  }

  /**
   * Zoom (D50): keeps `center` (a sample) in the middle of the view; by default the middle of the selection,
   * or without a selection the middle of the visible part.
   */
  function zoomTo(spp, center) {
    if (!geom || spp === geom.spp) return;
    const sel = selectionSamples();
    const c = center ?? (sel ? (sel[0] + sel[1]) / 2 : geom.first + (geom.W * geom.spp) / 2);
    ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { spp } });
    geom.spp = spp;
    scrollToSample(Math.max(0, c - (geom.W * spp) / 2));
  }

  function jumpToFraction(f) {
    if (!geom) return;
    scrollToSample(f * geom.total - (geom.W * geom.spp) / 2);
  }

  // ---- render ----

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    const p = params();
    const $ = (sel) => root.querySelector(sel);
    $('.a-format').value = p.format;
    $('.a-channels').value = String(p.channels);
    $('.a-nibbles').value = p.nibbles;
    if (document.activeElement !== $('.a-rate')) $('.a-rate').value = String(p.rate);
    $('.a-rate-preset').value = RATE_PRESETS.includes(p.rate) ? String(p.rate) : '';
    $('.a-zoom').value = String(AUDIO_SPP.indexOf(p.spp));
    $('.a-zoom-text').textContent = p.spp >= 1 ? `${p.spp} smp/px` : `${1 / p.spp} px/smp`;
    $('.a-loop').checked = p.loop;
    const codec = nibbleCodec(p.format);
    root.querySelector('.a-ch').hidden = !!codec;
    root.querySelector('.a-nib').hidden = !codec?.nibble || !!codec.fixed; // uPD7759: always the high nibble first
    root.querySelector('.empty-note').hidden = data.length > 0;
    for (const b of root.querySelectorAll('.a-play, .a-wav')) b.disabled = data.length === 0;
    root.querySelector('.a-clear').disabled = !s.selection;

    const src = getSource();
    const lay = src.layout;
    const total = lay.totalSamples;
    const first = Math.min(lay.sampleOf(s.offset, s.offsetBit), Math.max(0, total - 1));
    const W = wave.width;
    geom = { first, spp: p.spp, W, total };
    drawWave(src, first, p.spp);
    drawOverview(src);
    if (data.length) runSoundJob();
    drawHints();
    const regions = data.length ? soundJob(data).regions : null;
    for (const b of root.querySelectorAll('.a-prev-s, .a-next-s')) b.disabled = !regions?.length;
    if (playing) updatePlayhead();
  }

  function selectionSamples() {
    const sel = state.selection;
    if (!sel || !source) return null;
    const lay = source.layout;
    if (lay.nibble) return [sel.start * 2, sel.end * 2];
    if (lay.blockBytes) return [lay.sampleOf(sel.start), lay.sampleOf(sel.end)];
    return [lay.sampleOf(sel.start + lay.frameBytes - 1), lay.sampleOf(sel.end)];
  }

  function drawWave(src, first, spp) {
    const W = wave.width;
    const H = wave.height;
    if (W === 0 || H === 0) return;
    const g = wave.getContext('2d', { alpha: false });
    const img = g.createImageData(W, H);
    const px = new Uint32Array(img.data.buffer);
    const { bg: BG, waveCenter: CENTER, wave: WAVE, waveSel: SEL_BG, waveSelFg: SEL_WAVE } = theme();
    px.fill(BG);
    const lay = src.layout;
    const total = lay.totalSamples;
    const visible = Math.ceil(W * spp);
    const nch = lay.channels;
    const laneH = Math.floor(H / nch);

    // selection background and the area past the data (checkerboard, D55)
    const sel = selectionSamples();
    // the waveform changes color inside the selection too (D135): where the data is dense it covers the background
    const waveAt = (s) => (sel && s >= sel[0] && s < sel[1] ? SEL_WAVE : WAVE);
    for (let x = 0; x < W; x++) {
      const s0 = first + Math.floor(x * spp);
      if (s0 >= total) {
        for (let y = 0, o = x; y < H; y++, o += W) px[o] = checkerAt(x, y);
      } else if (sel && s0 >= sel[0] && s0 < sel[1]) vline(px, W, x, 0, H - 1, SEL_BG);
    }

    const to = Math.min(total, first + visible + 1);
    // OKI: raw 12-bit samples straight from the decoder cache (no float copy); PCM: decoded window or sampling
    const raw = lay.oki ? src.okiRaw(first, to) : null;
    const direct = lay.oki || to - first <= DIRECT_LIMIT;
    const chans = raw ? [raw] : direct ? src.range(first, to) : null;
    const scale = raw ? 1 / lay.scale : 1;
    const tmp = direct ? null : new Float32Array(256);
    for (let c = 0; c < nch; c++) {
      const top = c * laneH;
      const mid = top + (laneH >> 1);
      const amp = (laneH >> 1) - 1;
      const yOf = (v) => Math.max(top, Math.min(top + laneH - 1, Math.round(mid - v * amp)));
      for (let x = 0; x < W && first + Math.floor(x * spp) < total; x++) px[mid * W + x] = CENTER;
      if (spp >= 1) {
        for (let x = 0; x < W; x++) {
          const s0 = first + Math.floor(x * spp);
          const s1 = Math.min(to, first + Math.floor((x + 1) * spp));
          if (s0 >= to) break;
          let lo = Infinity;
          let hi = -Infinity;
          if (direct) {
            const arr = chans[c];
            for (let k = s0 - first; k < s1 - first; k++) {
              const v = arr[k];
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            lo *= scale;
            hi *= scale;
          } else {
            const n = src.sampled(c, s0, s1, 256, tmp);
            for (let k = 0; k < n; k++) {
              if (tmp[k] < lo) lo = tmp[k];
              if (tmp[k] > hi) hi = tmp[k];
            }
          }
          if (lo <= hi) vline(px, W, x, yOf(hi), yOf(lo), waveAt(s0));
        }
      } else {
        // zoomed in: steps, each sample 1/spp pixels wide
        let prev = null;
        for (let x = 0; x < W; x++) {
          const k = Math.floor(x * spp);
          if (first + k >= to) break;
          const y = yOf(chans[c][k] * scale);
          vline(px, W, x, prev ?? y, y, waveAt(first + k));
          prev = y;
        }
      }
    }
    g.putImageData(img, 0, 0);
  }

  function drawOverview(src) {
    const W = over.width;
    const H = over.height;
    const lay = src.layout;
    const total = lay.totalSamples;
    if (W === 0 || H === 0) return;
    const p = params();
    const key = `${dataId(data)}/${p.format}/${p.channels}/${p.nibbles}/${lay.phase}/${W}x${H}`;
    if (key !== overKey) {
      const g = over.getContext('2d', { alpha: false });
      const img = g.createImageData(W, H);
      const px = new Uint32Array(img.data.buffer);
      const { bg: BG, waveDim: OVER_WAVE } = theme();
      px.fill(BG);
      const mid = H >> 1;
      const amp = mid - 1;
      const tmp = new Float32Array(ENVELOPE_SAMPLES);
      const oki = new Int16Array(ENVELOPE_SAMPLES);
      for (let x = 0; x < W && total > 0; x++) {
        const s0 = Math.floor((x * total) / W);
        const s1 = Math.max(s0 + 1, Math.floor(((x + 1) * total) / W));
        let lo = Infinity;
        let hi = -Infinity;
        if (lay.oki) {
          const n = Math.min(ENVELOPE_SAMPLES, s1 - s0);
          src.fresh(s0, n, oki); // approximate: each column from a reset decoder
          for (let k = 0; k < n; k++) {
            const v = oki[k] / lay.scale;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        } else {
          for (let c = 0; c < lay.channels; c++) {
            const n = src.sampled(c, s0, s1, ENVELOPE_SAMPLES, tmp);
            for (let k = 0; k < n; k++) {
              if (tmp[k] < lo) lo = tmp[k];
              if (tmp[k] > hi) hi = tmp[k];
            }
          }
        }
        if (lo <= hi) vline(px, W, x, Math.round(mid - hi * amp), Math.round(mid - lo * amp), OVER_WAVE);
      }
      g.putImageData(img, 0, 0);
      overKey = key;
    }
    const pct = (s) => `${((100 * s) / Math.max(1, total)).toFixed(4)}%`;
    const { first, spp } = geom;
    overFrame.style.left = pct(first);
    overFrame.style.width = `max(3px, ${pct(Math.min(total - first, wave.width * spp))})`;
    const sel = selectionSamples();
    overSel.hidden = !sel;
    if (sel) {
      overSel.style.left = pct(sel[0]);
      overSel.style.width = `max(2px, ${pct(sel[1] - sel[0])})`;
    }
  }

  // ---- mouse ----

  function sampleAt(e) {
    if (!geom) return null;
    const r = wave.getBoundingClientRect();
    const X = ((e.clientX - r.left) * wave.width) / r.width;
    const s = geom.first + Math.floor(X * geom.spp);
    return s >= 0 && s < geom.total ? s : null;
  }

  function setHover(text) {
    if (text !== hover) {
      hover = text;
      ctx?.refreshStatus();
    }
  }

  function hoverText(s) {
    if (s === null) return '';
    const lay = source.layout;
    const [v] = source.range(s, s + 1).map((ch) => ch[0]);
    const { byte } = positionOf(s);
    const value = lay.oki ? Math.round(v * lay.scale) : v.toFixed(4);
    return `cursor sample ${s} · ${(s / params().rate).toFixed(4)} s · 0x${hex(byte)}${lay.nibble && s & 1 ? '.4' : ''} · ${value}`;
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    const s = sampleAt(e);
    if (s === null) return;
    try {
      waveWrap.setPointerCapture(e.pointerId);
    } catch {
      // synthetic event
    }
    drag = { x0: e.clientX, anchor: s, moved: false };
  }

  function selectSamples(a, b) {
    const lay = source.layout;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const start = lay.nibble ? lo >> 1 : lay.byteOf(lo);
    const end = lay.nibble ? (hi >> 1) + 1 : lay.byteOf(hi) + (lay.blockBytes ?? lay.frameBytes);
    ctx.dispatch({ type: 'setSelection', selection: { start, end } });
  }

  function onPointerMove(e) {
    if (!drag) {
      setHover(hoverText(sampleAt(e)));
      return;
    }
    if (!drag.moved && Math.abs(e.clientX - drag.x0) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    const s = sampleAt(e) ?? (e.clientX < drag.x0 ? 0 : geom.total - 1);
    selectSamples(drag.anchor, s);
  }

  function onPointerUp() {
    if (drag && !drag.moved) ctx.dispatch({ type: 'setSelection', selection: null }); // plain click clears
    drag = null;
  }

  function onDoubleClick(e) {
    const s = sampleAt(e);
    if (s === null) return;
    const { byte } = positionOf(s);
    ctx.dispatch({ type: 'setOffset', offset: byte, bit: source.layout.nibble && s & 1 ? 4 : 0 });
  }

  function onWheel(e) {
    e.preventDefault();
    if (!geom) return;
    const notches = e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? e.deltaY * 10 : e.deltaY / 100;
    if (e.ctrlKey) {
      const i = AUDIO_SPP.indexOf(geom.spp);
      const j = Math.max(0, Math.min(AUDIO_SPP.length - 1, i + Math.sign(notches)));
      if (j === i) return;
      const spp = AUDIO_SPP[j];
      if (selectionSamples()) {
        zoomTo(spp); // centered on the selection
      } else {
        // around the pointer: the sample under it stays under it
        const r = wave.getBoundingClientRect();
        const X = ((e.clientX - r.left) * wave.width) / r.width;
        const under = geom.first + X * geom.spp;
        ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { spp } });
        geom.spp = spp;
        scrollToSample(under - X * spp);
      }
      return;
    }
    scrollToSample(geom.first + notches * (geom.W * geom.spp) / 10);
  }

  // ---- playback ----

  function playRange() {
    const lay = source.layout;
    const sel = selectionSamples();
    if (sel) return [sel[0], Math.min(sel[1], lay.totalSamples)];
    const first = geom?.first ?? 0;
    return [first, Math.min(lay.totalSamples, first + PLAY_LIMIT_S * params().rate)];
  }

  function play() {
    stop();
    if (!source || data.length === 0) return;
    const [a, b] = playRange();
    if (b <= a) return;
    const chans = source.range(a, b);
    const rate = params().rate;
    audioCtx ??= new AudioContext();
    let buffer;
    let bufRate = rate;
    try {
      buffer = audioCtx.createBuffer(chans.length, chans[0].length, rate);
      chans.forEach((ch, i) => buffer.copyToChannel(ch, i));
    } catch {
      bufRate = audioCtx.sampleRate; // outside the browser's range: resample
      const rs = chans.map((ch) => resample(ch, rate, bufRate));
      buffer = audioCtx.createBuffer(rs.length, rs[0].length, bufRate);
      rs.forEach((ch, i) => buffer.copyToChannel(ch, i));
    }
    const node = audioCtx.createBufferSource();
    node.buffer = buffer;
    node.loop = params().loop;
    node.connect(audioCtx.destination);
    audioCtx.resume?.();
    node.start();
    playing = { node, startTime: audioCtx.currentTime, from: a, length: b - a, rate, loop: node.loop };
    node.onended = () => {
      if (playing?.node === node) {
        playing = null;
        if (playhead) playhead.hidden = true;
        showPlaying();
      }
    };
    showPlaying();
    animatePlayhead();
  }

  /** Stop is enabled only while something plays; the transport group is marked as active meanwhile. */
  function showPlaying() {
    if (!root) return;
    root.querySelector('.a-stop').disabled = !playing;
    root.querySelector('.a-transport').classList.toggle('playing', !!playing);
  }

  function stop() {
    if (playing) {
      const { node } = playing;
      playing = null;
      try {
        node.stop();
      } catch {
        // already stopped
      }
    }
    if (playhead) playhead.hidden = true;
    showPlaying();
  }

  function updatePlayhead() {
    if (!playing || !geom || !playhead) return;
    let k = (audioCtx.currentTime - playing.startTime) * playing.rate;
    if (playing.loop) k %= playing.length;
    else if (k >= playing.length) k = playing.length;
    const x = (playing.from + k - geom.first) / geom.spp; // device px
    const css = x / (wave.width / wave.getBoundingClientRect().width);
    playhead.hidden = x < 0 || x >= wave.width;
    playhead.style.left = `${css}px`;
  }

  function animatePlayhead() {
    if (!playing) return;
    updatePlayhead();
    requestAnimationFrame(animatePlayhead);
  }

  function exportWav() {
    if (!source || data.length === 0) return;
    const sel = selectionSamples();
    const lay = source.layout;
    const [a, b] = sel ?? [geom.first, Math.min(lay.totalSamples, geom.first + Math.ceil(geom.W * geom.spp))];
    if (b <= a) return;
    const wav = buildWav(source.range(a, b), params().rate);
    const name = baseName(state.sources[0]?.name);
    download(new Blob([wav], { type: 'audio/wav' }), `${name}_${hex(positionOf(a).byte)}-${hex(positionOf(b).byte)}.wav`);
    ctx.showMessage(`Exported ${b - a} samples as WAV`, false);
  }

  function status(s) {
    if (!geom) return '';
    const p = s.views[VIEW_ID];
    const codec = nibbleCodec(p.format);
    const fmt = codec ? `${FORMAT_LABELS[p.format]}${codec.nibble && !codec.fixed ? ` (${p.nibbles} nibble first)` : ''}` : `${FORMAT_LABELS[p.format]} ${p.channels === 2 ? 'stereo' : 'mono'}`;
    const job = data.length ? soundJob(data) : null;
    const hint = !job ? '' : job.regions ? ` · ${job.regions.length} sample-like regions` : ` · finding samples ${Math.floor((100 * job.next) / Math.max(1, job.n))}%`;
    const base = `sample ${geom.first} / ${Math.max(0, geom.total - 1)} · ${(geom.first / p.rate).toFixed(3)} s · ${p.rate} Hz · ${fmt}${hint}`;
    return hover ? `${base} · ${hover}` : base;
  }

  // ---- sample-like regions (D60) ----

  function runSoundJob() {
    const job = soundJob(data);
    if (job.regions || job.timer) return;
    const d = data;
    const slice = () => {
      const to = Math.min(job.n, job.next + SLICE_BLOCKS);
      classifyBlocks(d, job.next, to, job.cls, job.rough);
      job.next = to;
      if (to >= job.n) {
        job.regions = soundRegions(job.cls, job.rough, d.length);
        job.timer = 0;
      } else {
        job.timer = setTimeout(slice, 0);
      }
      if (root && data === d) ctx.requestRender();
    };
    job.timer = setTimeout(slice, 0);
  }

  function drawHints() {
    const W = hints.width;
    const H = hints.height;
    if (!W || !H) return;
    const job = data.length ? soundJob(data) : null;
    const key = `${dataId(data)}/${W}x${H}/${job?.regions ? 'done' : job?.next}`;
    if (key === hintsKey) return;
    hintsKey = key;
    const g = hints.getContext('2d');
    const t = theme();
    const css = (c) => `rgb(${c.join(',')})`;
    g.fillStyle = css(t.rgb.bg);
    g.fillRect(0, 0, W, H);
    if (!job) return;
    if (!job.regions) {
      g.fillStyle = css(t.rgb.waveCenter);
      g.fillRect(0, H - 2, Math.round((W * job.next) / Math.max(1, job.n)), 2);
      return;
    }
    g.fillStyle = css(t.rgb.wave);
    for (const r of job.regions) {
      const x0 = Math.floor((r.start * W) / data.length);
      const x1 = Math.max(x0 + 1, Math.ceil((r.end * W) / data.length));
      g.fillRect(x0, 0, x1 - x0, H);
    }
  }

  /** Offset, format (mono 8-bit) and selection of a region: Play then plays exactly that sample. */
  function applyRegion(r) {
    ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { format: r.format, channels: 1 } });
    ctx.dispatch({ type: 'setOffset', offset: r.start });
    ctx.dispatch({ type: 'setSelection', selection: { start: r.start, end: r.end } });
  }

  function stepRegion(dir) {
    const regions = data.length ? soundJob(data).regions : null;
    if (!regions?.length) return;
    const at = state.offset;
    const r = dir > 0 ? regions.find((x) => x.start > at) : regions.findLast((x) => x.start < at);
    if (r) applyRegion(r);
    else ctx.showMessage(dir > 0 ? 'No sample-like region after this point' : 'No sample-like region before this point', false);
  }

  function regionAtFraction(f) {
    const regions = data.length ? soundJob(data).regions : null;
    if (!regions?.length) return null;
    const byte = f * data.length;
    const slack = data.length / Math.max(1, hints.clientWidth) * 3; // 3 CSS px
    let best = null;
    let bestD = Infinity;
    for (const r of regions) {
      const d = byte < r.start ? r.start - byte : byte >= r.end ? byte - r.end : 0;
      if (d < bestD) {
        best = r;
        bestD = d;
      }
    }
    return bestD <= slack ? best : null;
  }

  return { id: VIEW_ID, title: 'Audio', mount, unmount, render, status };
}
