// Width hint section of the linear view (D60): byte-difference profile of a window from the offset, drawn as
// a graph (higher = rows more alike at that row length), and the candidate widths with Apply. Recomputed
// automatically, 200 ms after the offset, the data or the pixel format stop changing.

import { widthCandidates, lagToWidth, WIDTH_WINDOW } from '../core/analysis/width.js';
import { MAX_WIDTH } from '../core/gfx/layout.js';
import { theme } from './theme.js';

const DELAY_MS = 200;
const GRAPH_H = 56; // CSS px

const hex = (n) => n.toString(16).toUpperCase();

/** @param {object} ctx view context; @param {string} viewId */
export function createWidthHint(ctx, viewId) {
  const el = document.createElement('div');
  el.className = 'width-hint';
  el.innerHTML = `
    <h3>Width hint</h3>
    <canvas class="wh-graph" title="Row similarity by row length (2 B to 4 KB, logarithmic); click to use the best width there"></canvas>
    <div class="wh-axis muted mono"><span>2 B</span><span class="wh-max"></span></div>
    <div class="wh-list"></div>
    <p class="wh-note muted"></p>`;
  const canvas = el.querySelector('.wh-graph');
  const list = el.querySelector('.wh-list');
  const note = el.querySelector('.wh-note');

  let input = null;   // { data, offset, bpp } of the computed result
  let result = null;  // { prof, candidates }
  let timer = 0;
  let width = 0;      // current view width
  let bpp = 8;

  const setWidth = (w) => ctx.dispatch({ type: 'setViewParams', view: viewId, params: { width: w } });

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-w]');
    if (b) setWidth(Number(b.dataset.w));
  });

  canvas.addEventListener('click', (e) => {
    if (!result) return;
    const r = canvas.getBoundingClientRect();
    const { prof } = result;
    const maxL = lastLag(prof);
    const x = e.clientX - r.left;
    // best (lowest difference) whole-pixel row length within the clicked column +-2 px
    let best = -1;
    const a = Math.max(2, Math.floor(lagAt(x - 2, r.width, maxL)));
    const b = Math.min(maxL, Math.ceil(lagAt(x + 3, r.width, maxL)));
    for (let L = a; L <= b; L++) {
      if (lagToWidth(L, bpp) && (best < 0 || prof[L] < prof[best])) best = L;
    }
    if (best > 0) setWidth(Math.min(MAX_WIDTH, lagToWidth(best, bpp)));
  });

  function lastLag(prof) {
    let L = prof.length - 1;
    while (L > 1 && !Number.isFinite(prof[L])) L--;
    return L;
  }

  // logarithmic axis: lag 2 at x = 0, maxL at x = W (row lengths of 4 and 4000 bytes both get room)
  const lagAt = (x, W, maxL) => 2 * (maxL / 2) ** (Math.max(0, x) / W);
  const xOf = (lag, W, maxL) => (Math.log(lag / 2) / Math.log(maxL / 2)) * W;

  function draw() {
    const dpr = devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 280;
    const W = Math.round(cssW * dpr);
    const H = Math.round(GRAPH_H * dpr);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const g = canvas.getContext('2d');
    const t = theme();
    const css = (c) => `rgb(${c.join(',')})`;
    g.fillStyle = css(t.rgb.bg);
    g.fillRect(0, 0, W, H);
    if (!result) return;
    const { prof, candidates } = result;
    const maxL = lastLag(prof);
    el.querySelector('.wh-max').textContent = maxL >= 1024 ? `${maxL / 1024} KB` : `${maxL} B`;
    if (maxL < 4) return;
    // bar height: how much better than the median lag (only better-than-typical row lengths stand out)
    const vals = Array.from(prof.subarray(2, maxL + 1)).filter(Number.isFinite).sort((p, q) => p - q);
    const med = vals[vals.length >> 1];
    const min = vals[0];
    if (!(med > min)) return;
    g.fillStyle = css(t.rgb.accentDim);
    for (let x = 0; x < W; x++) {
      const a = Math.max(2, Math.floor(lagAt(x, W, maxL)));
      const b = Math.min(maxL, Math.max(a, Math.ceil(lagAt(x + 1, W, maxL)) - 1));
      let m = Infinity;
      for (let L = a; L <= b; L++) if (prof[L] < m) m = prof[L];
      const v = Math.max(0, Math.min(1, (med - m) / (med - min)));
      const h = Math.round(v * (H - 2));
      g.fillRect(x, H - h, 1, h);
    }
    const mark = (lag, color) => {
      const x = Math.round(xOf(lag, W, maxL));
      g.fillStyle = color;
      g.fillRect(Math.min(W - 1, x), 0, Math.max(1, Math.round(dpr)), H);
    };
    for (const c of candidates) mark(c.lag, css(t.rgb.accent));
    const curLag = (width * bpp) / 8;
    if (Number.isInteger(curLag) && curLag >= 2 && curLag <= maxL) mark(curLag, css(t.rgb.text));
  }

  function renderList() {
    if (!result) {
      list.innerHTML = '';
      return;
    }
    const { candidates } = result;
    if (!candidates.length) {
      list.innerHTML = '<p class="muted">No clear row length here.</p>';
      return;
    }
    const best = candidates[0].score;
    list.innerHTML = candidates.map((c) => `
      <div class="wh-row${c.width === width ? ' current' : ''}">
        <button type="button" data-w="${c.width}" title="Set width ${c.width}">${c.width} px</button>
        <span class="wh-bar"><span style="width:${Math.round((100 * c.score) / best)}%"></span></span>
        <span class="muted mono">${c.lag} B</span>
      </div>`).join('');
  }

  function compute(state, data, fmtBpp) {
    result = widthCandidates(data, state.offset, fmtBpp, MAX_WIDTH);
    input = { data, offset: state.offset, bpp: fmtBpp };
    note.textContent = `${WIDTH_WINDOW / 1024} KB from 0x${hex(state.offset)}`;
    renderList();
    draw();
  }

  function update(state, params, { data, fmt }) {
    const changedWidth = params.width !== width || fmt.bpp !== bpp;
    width = params.width;
    bpp = fmt.bpp;
    if (!data.length) {
      result = null;
      input = null;
      note.textContent = '';
      renderList();
      draw();
      return;
    }
    if (!input || input.data !== data || input.offset !== state.offset || input.bpp !== fmt.bpp) {
      clearTimeout(timer);
      note.textContent = 'analyzing…';
      timer = setTimeout(() => compute(state, data, fmt.bpp), DELAY_MS);
    } else if (changedWidth) {
      renderList();
      draw();
    }
  }

  return { el, update };
}
