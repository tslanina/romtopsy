// Map page (D114): the whole data (or a part of it) on a Hilbert curve (core/analysis/hilbert.js), colored by
// class (fill, text, code of a CPU, packed / random, other data), by entropy or by byte category; the items of
// the last Ripper scan outlined; the position marked. Hover tells the range under the mouse, a click sets the
// position, a double click zooms into that quadrant (a contiguous quarter of what is shown), Out / Whole go
// back. The statistics and the code map are computed in the background, once per data buffer (and CPU).
// The dump check layer (D124) hatches its findings (core/compare/dumpcheck.js); a ⚠ button says there are
// suspect ones while the layer is off; over a copy, its source is outlined.

import {
  hilbertLayout, curve, createBlockStats, blockClass, cellBytesInfo, CLASS_NAMES, BYTE_NAMES, BLOCK_BYTES,
} from '../core/analysis/hilbert.js';
import { codeMapJob, CODE_YES } from '../core/analysis/codemap.js';
import { cpuById } from '../core/disasm/index.js';
import { hasCodeScore } from '../core/regularity.js';
import { guessFamilies } from '../core/compress/scan.js';
import { theme, checkerAt } from './theme.js';
import { rgba } from '../core/gfx/rgba.js';
import { ripperItemsFor } from './ripper.js';
import { loadRules } from './rules.js';
import { dumpCheck, suspectCount } from '../core/compare/dumpcheck.js';
import { checksumFindings } from '../core/identify/identify.js';
import { download } from './download.js';
import { gbHeader } from '../core/identify/gb.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';

const VIEW_ID = 'map';
const MODES = [['class', 'Class'], ['entropy', 'Entropy'], ['bytes', 'Bytes']];
const FAMILY_CPU = { sega: '68000', gba: 'thumb', ds: 'thumb', snes: 'g65816' };
// a Game Boy / Color cartridge (the Nintendo logo at 0x104, D129): its code is SM83
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n, d = 6) => `0x${n.toString(16).toUpperCase().padStart(d, '0')}`;
const size = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

// statistics per data buffer (the code map job is cached by codemap.js itself)
const statsCache = new WeakMap();
const statsOf = (data) => {
  let s = statsCache.get(data);
  if (!s) { s = createBlockStats(data, BLOCK_BYTES); statsCache.set(data, s); }
  return s;
};

// the dump check (D124) per data buffer; the Identify rules give the header checksums
const checkCache = new WeakMap();
let rules = null;
let rulesLoading = null;
const shown = (findings) => (findings ?? []).filter((f) => f.level !== 'info' && f.ranges?.length);

export function createMapView() {
  let ctx = null;
  let root = null;
  let canvas = null;
  let state = null;
  let data = new Uint8Array(0);
  let timer = 0;
  let zoom = [];          // stack of windows [start, length] (the last is shown); empty = the whole data
  let zoomData = null;    // the data the zoom stack belongs to
  let hover = null;       // { cell, start, end }
  let drawnKey = null;
  let cellsCache = null;  // { key, info }
  let frame = null;       // { side, scale, layout, start, length, cls: Uint8Array, cellInfo }
  let guessFor = null;
  let guessCpu = null;

  const params = () => state.views[VIEW_ID];

  function autoCpu() {
    if (guessFor !== data) {
      guessFor = data;
      const fam = data.length ? guessFamilies(data) : null;
      guessCpu = gbHeader(data) ? 'sm83' : fam ? FAMILY_CPU[fam.find((f) => FAMILY_CPU[f])] ?? null : null;
    }
    return guessCpu ?? state.views.disasm.cpu;
  }
  const cpuId = () => params().cpu || autoCpu();

  function windowNow() {
    if (zoomData !== data) { zoom = []; zoomData = data; }
    return zoom.length ? zoom[zoom.length - 1] : [0, data.length];
  }

  // ---- background work ----

  function jobs() {
    const st = statsOf(data);
    const cpu = cpuId();
    const cm = params().mode === 'class' && hasCodeScore(cpu) ? codeMapJob(data, cpu) : null;
    return { st, cm };
  }

  /** The dump check of the data, or null while the rules load (then a render follows). */
  function checkNow() {
    const c = checkCache.get(data);
    if (c) return c;
    if (!rules) {
      rulesLoading ??= loadRules().then((r) => { rules = r; }, () => { rules = { consoles: [] }; }).then(() => ctx?.requestRender());
      return null;
    }
    return null; // computed in pump(), off the render
  }

  function pump() {
    if (timer || !root) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!root || !data.length) return;
      if (rules && !checkCache.has(data)) {
        checkCache.set(data, dumpCheck(data, { checksums: checksumFindings(data, rules) }));
        ctx.requestRender();
      }
      const { st, cm } = jobs();
      const t0 = performance.now();
      while (performance.now() - t0 < 12 && (!st.done || (cm && !cm.map.done))) {
        if (!st.done) st.step(2048);
        else cm.step(256);
      }
      ctx.requestRender();
      if (!st.done || (cm && !cm.map.done)) pump();
    }, 0);
  }

  // ---- drawing ----

  function classesOf(layout, start, length, st, cm) {
    const cls = new Uint8Array(layout.cells);
    const map = cm?.map;
    for (let c = 0; c < layout.cells; c++) {
      const mid = Math.min(start + length - 1, start + c * layout.cellBytes + (layout.cellBytes >> 1));
      const b = Math.floor(mid / st.blockBytes);
      const code = map ? map.cls[Math.floor(mid / map.blockBytes)] === CODE_YES && !Number.isNaN(map.raw[Math.floor(mid / map.blockBytes)]) : false;
      cls[c] = b < st.count && (st.done || b < st.progress * st.count) ? blockClass(st, b, code) : 255;
    }
    return cls;
  }

  /** Dump check findings (shown on the map) with a range in [a, b). */
  function checksAt(a, b) {
    return shown(checkNow()).filter((f) => f.ranges.some((r) => a < r.end && b > r.start));
  }

  /** The sources of the copies under the mouse, as byte ranges. */
  function hoverSources() {
    if (!hover) return [];
    return checksAt(hover.start, hover.end).flatMap((f) => f.ranges)
      .filter((r) => r.src !== undefined && hover.start < r.end && hover.end > r.start)
      .map((r) => ({ start: r.src, end: r.src + (r.end - r.start) }));
  }

  function lerp(a, b, t) {
    return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * t));
  }

  function draw() {
    const th = theme();
    const [start, length] = windowNow();
    const layout = hilbertLayout(length);
    const { side, cols } = layout;
    const wrap = root.querySelector('.hm-wrap');
    const scale = Math.max(1, Math.floor(Math.min((wrap.clientWidth - 8) / cols, (wrap.clientHeight - 8) / side)));
    const { st, cm } = jobs();
    const p = params();
    const items = p.overlay ? ripperItemsFor(data) : null;
    const checks = p.check ? shown(checkNow()) : [];
    const src = p.check ? hoverSources() : [];
    const key = [data.length, start, length, p.mode, cpuId(), st.done, st.progress.toFixed(2), cm ? `${cm.map.done}${cm.progress.toFixed(2)}` : '',
      scale, state.offset, items?.length ?? -1, p.overlay, p.check, checks.length, src.map((r) => r.start).join(',')].join('|');
    if (key === drawnKey) return;
    drawnKey = key;

    const ckey = `${start}|${length}`;
    if (cellsCache?.data !== data || cellsCache.key !== ckey) cellsCache = { data, key: ckey, info: cellBytesInfo(data, start, length, layout) };
    const info = cellsCache.info;
    const cls = p.mode === 'class' ? classesOf(layout, start, length, st, cm) : null;
    frame = { side, cols, scale, layout, start, length, cls, info };

    const W = cols * scale;
    const H = side * scale;
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext('2d');
    const img = g.createImageData(W, H);
    const px = new Uint32Array(img.data.buffer);
    const { xs, ys } = curve(side);
    const clsColor = [th.hmFill, th.hmText, th.hmCode, th.hmSound, th.hmPacked, th.hmData];
    const byteColor = [th.hmZero, th.hmFF, th.hmLow, th.hmAscii, th.hmHigh];
    const ramp = Array.from({ length: 65 }, (_, i) => {
      const t = i / 64;
      const c = t < 0.5 ? lerp(th.rgb.hmEntLo, th.rgb.hmEntMid, t * 2) : lerp(th.rgb.hmEntMid, th.rgb.hmEntHi, (t - 0.5) * 2);
      return rgba(c[0], c[1], c[2]);
    });
    const ent = (t) => ramp[Math.max(0, Math.min(64, Math.round(t * 64)))];
    // checkerboard outside the data
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px[y * W + x] = checkerAt(x, y);
    const color = new Uint32Array(layout.cells);
    for (let c = 0; c < layout.cells; c++) {
      color[c] = p.mode === 'class' ? (cls[c] === 255 ? th.codeNo : clsColor[cls[c]])
        : p.mode === 'bytes' ? byteColor[info.cat[c]] : ent(info.ent[c]);
    }
    for (let c = 0; c < layout.cells; c++) {
      const x0 = xs[c] * scale;
      const y0 = ys[c] * scale;
      for (let y = 0; y < scale; y++) px.fill(color[c], (y0 + y) * W + x0, (y0 + y) * W + x0 + scale);
    }

    /** Cells [c0, c1] of the byte range [a, b) in the window, or null. */
    const cellsOf = (a0, b0) => {
      const a = Math.max(start, a0);
      const b = Math.min(start + length, b0);
      if (a >= b) return null;
      return [Math.floor((a - start) / layout.cellBytes), Math.min(layout.cells - 1, Math.floor((b - 1 - start) / layout.cellBytes))];
    };
    // outlines where a neighbor cell belongs to another group (or none); own[y * side + x] = group or -1
    const outline = (own, edge) => {
      const line = (x, y, w, h) => {
        for (let yy = y; yy < y + h; yy++) px.fill(edge, yy * W + x, yy * W + x + w);
      };
      const t = scale >= 4 ? 2 : 1;
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < cols; x++) {
          const k = own[y * side + x];
          if (k < 0) continue;
          const X = x * scale;
          const Y = y * scale;
          if (x === 0 || own[y * side + x - 1] !== k) line(X, Y, t, scale);
          if (x === cols - 1 || own[y * side + x + 1] !== k) line(X + scale - t, Y, t, scale);
          if (y === 0 || own[(y - 1) * side + x] !== k) line(X, Y, scale, t);
          if (y === side - 1 || own[(y + 1) * side + x] !== k) line(X, Y + scale - t, scale, t);
        }
      }
    };

    // the dump check (D124): suspect parts hatched in their color, notes in a light one (suspect on top)
    if (checks.length) {
      for (const level of ['note', 'suspect']) {
        const stripe = level === 'suspect' ? th.dcSuspect : th.dcNote;
        for (const f of checks) {
          if (f.level !== level) continue;
          for (const r of f.ranges) {
            const cc = cellsOf(r.start, r.end);
            if (!cc) continue;
            for (let c = cc[0]; c <= cc[1]; c++) {
              const x0 = xs[c] * scale;
              const y0 = ys[c] * scale;
              for (let y = 0; y < scale; y++) {
                for (let x = 0; x < scale; x++) if ((x0 + x + y0 + y) % 6 < 2) px[(y0 + y) * W + x0 + x] = stripe;
              }
            }
          }
        }
      }
      if (src.length) {
        const own = new Int32Array(side * side).fill(-1);
        src.forEach((r, k) => {
          const cc = cellsOf(r.start, r.end);
          if (cc) for (let c = cc[0]; c <= cc[1]; c++) own[ys[c] * side + xs[c]] = k;
        });
        outline(own, th.dcSrc);
      }
    }

    // Ripper items
    if (items?.length) {
      const own = new Int32Array(side * side).fill(-1);
      items.forEach((it, k) => {
        const cc = cellsOf(it.offset, it.offset + Math.max(1, it.size));
        if (cc) for (let c = cc[0]; c <= cc[1]; c++) own[ys[c] * side + xs[c]] = k;
      });
      outline(own, th.hmItem);
    }

    // the position: a box around its cell
    const off = state.offset;
    if (off >= start && off < start + length) {
      const c = Math.floor((off - start) / layout.cellBytes);
      const r = Math.max(3, scale);
      const cx = xs[c] * scale + (scale >> 1);
      const cy = ys[c] * scale + (scale >> 1);
      const x0 = Math.max(0, cx - r);
      const x1 = Math.min(W - 1, cx + r);
      const y0 = Math.max(0, cy - r);
      const y1 = Math.min(H - 1, cy + r);
      for (let x = x0; x <= x1; x++) { px[y0 * W + x] = th.playhead; px[y1 * W + x] = th.playhead; }
      for (let y = y0; y <= y1; y++) { px[y * W + x0] = th.playhead; px[y * W + x1] = th.playhead; }
    }
    g.putImageData(img, 0, 0);
  }

  function legendRows(names, colors, counts, total) {
    return names.map((n, k) => `<i style="background:${colors[k]}"></i><span>${esc(n)}</span><span class="mono">${total ? ((counts[k] / total) * 100).toFixed(1) : '0.0'} %</span>`).join('');
  }

  function drawPanel(st, cm) {
    if (!frame) return;
    const p = params();
    const vars = (list) => list.map((k) => `var(--hm-${k})`);
    let legend = '';
    if (p.mode === 'class') {
      const counts = new Uint32Array(CLASS_NAMES.length);
      let total = 0;
      for (const c of frame.cls) if (c !== 255) { counts[c]++; total++; }
      legend = legendRows(CLASS_NAMES, vars(['fill', 'text', 'code', 'sound', 'packed', 'data']), counts, total);
    } else if (p.mode === 'bytes') {
      const counts = new Uint32Array(5);
      for (const c of frame.info.cat) counts[c]++;
      legend = legendRows(BYTE_NAMES, vars(['zero', 'ff', 'low', 'ascii', 'high']), counts, frame.info.cat.length);
    }
    const ramp = p.mode === 'entropy'
      ? '<div class="hm-ramp"></div><div class="hm-ramp-lab"><span>0</span><span>4</span><span>8 bits / byte</span></div>'
      : '';
    const cpu = cpuId();
    const busy = !st.done ? `statistics ${Math.round(st.progress * 100)} %`
      : cm && !cm.map.done ? `code map (${cpuById(cpu).name}) ${Math.round(cm.progress * 100)} %` : '';
    const codeNote = p.mode === 'class' && !hasCodeScore(cpu) ? `<p class="note muted">${esc(cpuById(cpu).name)} has no Code score: no code class.</p>` : '';
    const h = hover ? hoverHtml() : '<p class="note muted">Point at the map to see what is there; click to go there, double-click to zoom into that quarter.</p>';
    const html = `<div><h3>Legend</h3>${legend ? `<div class="code-legend hm-legend">${legend}</div>` : ramp}${codeNote}${busy ? `<p class="note muted">${busy}</p>` : ''}</div>
      ${p.check ? checkPanel() : ''}
      <div><h3>Under the mouse</h3>${h}</div>`;
    const panel = root.querySelector('.hm-panel');
    if (panel.dataset.html !== html) { panel.innerHTML = html; panel.dataset.html = html; }
  }

  /** The dump check in the side panel: every finding (hatched ones first), as on the Compare page. */
  function checkPanel() {
    const all = checkNow();
    if (!all) return '<div><h3>Dump check</h3><p class="note muted">…</p></div>';
    const order = { suspect: 0, note: 1, info: 2 };
    const rows = [...all].sort((a, b) => order[a.level] - order[b.level])
      .map((f) => `<li class="dc-${f.level}"><span class="dc-lv">${f.level === 'suspect' ? '⚠ suspect' : f.level}</span>${esc(f.text)}</li>`).join('');
    return `<div><h3>Dump check</h3><p class="note muted">Hatched: <span class="hm-dc">suspect</span> parts, and notes (fill, the end of the data) in light gray. Over a copy, its source is outlined.</p><ul class="dc-list">${rows}</ul></div>`;
  }

  function hoverHtml() {
    const { cell, start, end } = hover;
    const rows = [`<div class="mono">${hex(start)}–${hex(end - 1)}</div><div class="muted">${size(end - start)}</div>`];
    if (frame.cls && frame.cls[cell] !== 255) rows.push(`<div>${esc(CLASS_NAMES[frame.cls[cell]])}</div>`);
    rows.push(`<div>entropy ${(frame.info.ent[cell] * 8).toFixed(2)} bits / byte</div>`, `<div>mostly ${esc(BYTE_NAMES[frame.info.cat[cell]])} bytes</div>`);
    const items = params().overlay ? ripperItemsFor(data) : null;
    const it = items?.filter((x) => start < x.offset + Math.max(1, x.size) && end > x.offset).pop();
    if (it) rows.push(`<div class="hm-item">${esc(it.format.name)} at ${hex(it.offset)} (${size(it.size)})</div>`);
    if (params().check) for (const f of checksAt(start, end)) rows.push(`<div class="${f.level === 'suspect' ? 'hm-dc' : ''}">${f.level === 'suspect' ? '⚠ ' : ''}${esc(f.text)}</div>`);
    return rows.join('');
  }

  function drawToolbar() {
    const p = params();
    for (const b of root.querySelectorAll('[data-mode]')) b.classList.toggle('on', b.dataset.mode === p.mode);
    const sel = root.querySelector('.hm-cpu');
    const auto = JSON.stringify([['', `Auto (${cpuById(autoCpu()).name})`, 'From the console header, or the Disasm page\'s CPU']]);
    if (sel.getAttribute('extras') !== auto) sel.setAttribute('extras', auto);
    sel.value = p.cpu;
    sel.disabled = p.mode !== 'class';
    root.querySelector('.hm-overlay').checked = p.overlay;
    root.querySelector('.hm-check').checked = p.check;
    const sus = data.length ? suspectCount(checkNow() ?? []) : 0;
    const badge = root.querySelector('.hm-dc-badge');
    badge.hidden = !sus || p.check;
    badge.textContent = `⚠ ${sus}`;
    const [start, length] = windowNow();
    const layout = hilbertLayout(length);
    root.querySelector('.hm-win').textContent = data.length
      ? `${zoom.length ? `${hex(start)}–${hex(start + length - 1)}` : 'whole data'} · ${layout.cols}×${layout.side}, ${layout.cellBytes} B per cell` : '';
    root.querySelector('.hm-out').disabled = !zoom.length;
    root.querySelector('.hm-whole').disabled = !zoom.length;
    root.querySelector('.hm-png').disabled = !data.length;
    root.querySelector('.empty-note').hidden = !!data.length;
  }

  // ---- mouse ----

  function cellAt(e) {
    if (!frame) return null;
    const r = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * frame.cols);
    const y = Math.floor(((e.clientY - r.top) / r.height) * frame.side);
    if (x < 0 || y < 0 || x >= frame.cols || y >= frame.side) return null;
    const { xs, ys } = curve(frame.side);
    // the inverse through the cached order: search is fine for one point (xy2d would do too)
    let d = 0;
    for (let s = frame.side >> 1, xx = x, yy = y; s > 0; s >>= 1) {
      const rx = (xx & s) > 0 ? 1 : 0;
      const ry = (yy & s) > 0 ? 1 : 0;
      d += s * s * ((3 * rx) ^ ry);
      if (ry === 0) {
        if (rx === 1) { xx = s - 1 - xx; yy = s - 1 - yy; }
        [xx, yy] = [yy, xx];
      }
    }
    if (d >= frame.layout.cells || xs[d] !== x || ys[d] !== y) return null;
    const start = frame.start + d * frame.layout.cellBytes;
    return { cell: d, start, end: Math.min(frame.start + frame.length, start + frame.layout.cellBytes) };
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="hm-mode seg-inline">${MODES.map(([id, label]) => `<button type="button" data-mode="${id}">${label}</button>`).join('')}</span>
        <span class="cp-field" title="CPU whose Code score marks code (Class mode); Auto: from the console header, or the Disasm page's CPU">Code of <cpu-pick class="hm-cpu" codes></cpu-pick></span>
        <label title="Outline the items of the last Ripper scan of this data"><input type="checkbox" class="hm-overlay"> Ripper items</label>
        <label title="Hatch the parts the dump check finds odd: copies of other parts, fill, stuck data bits, an open bus (the list: side panel, or Compare → Relations)"><input type="checkbox" class="hm-check"> Dump check</label>
        <button type="button" class="hm-dc-badge" hidden title="The dump check found something worth a look: show it">⚠</button>
        <button type="button" class="hm-out" title="Back to the part shown before the last zoom">Out</button>
        <button type="button" class="hm-whole" title="Show the whole data">Whole</button>
        <span class="hm-win muted mono"></span>
        <button type="button" class="hm-png" title="Save the map as a PNG image">PNG</button>
      </div>
      <div class="view-body">
        <div class="hm-wrap"><canvas class="hm-canvas"></canvas>${EMPTY_NOTE_HTML}</div>
        <aside class="side-panel hm-panel"></aside>
      </div>`;
    canvas = root.querySelector('.hm-canvas');
    const set = (prm) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: prm });
    root.querySelector('.hm-mode').addEventListener('click', (e) => {
      const m = e.target.closest('[data-mode]')?.dataset.mode;
      if (m) set({ mode: m });
    });
    root.querySelector('.hm-cpu').addEventListener('change', (e) => set({ cpu: e.target.value }));
    root.querySelector('.hm-overlay').addEventListener('change', (e) => set({ overlay: e.target.checked }));
    root.querySelector('.hm-check').addEventListener('change', (e) => set({ check: e.target.checked }));
    root.querySelector('.hm-dc-badge').addEventListener('click', () => set({ check: true }));
    root.querySelector('.hm-out').addEventListener('click', () => { zoom.pop(); drawnKey = null; ctx.requestRender(); });
    root.querySelector('.hm-whole').addEventListener('click', () => { zoom = []; drawnKey = null; ctx.requestRender(); });
    root.querySelector('.hm-png').addEventListener('click', () => {
      const name = (state.sources.length === 1 ? state.sources[0].name.replace(/\.[^.]*$/, '') : 'data');
      canvas.toBlob((b) => b && download(b, `${name}_map_${params().mode}.png`), 'image/png');
    });
    canvas.addEventListener('mousemove', (e) => {
      const h = cellAt(e);
      if (h?.cell === hover?.cell && h?.start === hover?.start) return;
      hover = h;
      ctx.requestRender(); // the panel and the status only: the map itself is cached
    });
    canvas.addEventListener('mouseleave', () => { hover = null; ctx.requestRender(); });
    canvas.addEventListener('click', (e) => {
      const h = cellAt(e);
      if (h) ctx.dispatch({ type: 'setOffset', offset: h.start });
    });
    canvas.addEventListener('dblclick', (e) => {
      const h = cellAt(e);
      if (!h) return;
      const [start, length] = windowNow();
      const { side, cellBytes } = hilbertLayout(length);
      const quarter = (side * side / 4) * cellBytes;
      if (quarter < 64) return; // nothing left to zoom into
      const q = Math.floor((h.start - start) / quarter);
      const s = start + q * quarter;
      zoom.push([s, Math.min(quarter, start + length - s)]);
      drawnKey = null;
      ctx.requestRender();
    });
    drawnKey = null;
    container.append(root);
  }

  function unmount() {
    clearTimeout(timer);
    timer = 0;
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    if (data !== pipeline.data) { hover = null; drawnKey = null; }
    data = pipeline.data;
    drawToolbar();
    if (!data.length) {
      canvas.width = 0;
      canvas.height = 0;
      root.querySelector('.hm-panel').innerHTML = '';
      root.querySelector('.hm-panel').dataset.html = '';
      return;
    }
    pump();
    draw();
    const { st, cm } = jobs();
    drawPanel(st, cm);
  }

  function status() {
    if (!data.length) return 'Map: open a file';
    if (hover) return `Map: ${hex(hover.start)}–${hex(hover.end - 1)} · click: go there, double-click: zoom`;
    return 'Map: the data along a Hilbert curve · click a cell to go there, double-click to zoom into that quarter';
  }

  return { id: VIEW_ID, title: 'Map', mount, unmount, render, status };
}
