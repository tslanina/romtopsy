// Stats page (D188): statistics of the whole data or of the selection (core/analysis/stats.js), for when nothing
// else says what the bytes are: a summary with a guess and what random bytes of the same count would give, the
// byte histogram, curves along the data in a sliding window (entropy, delta entropy, deflate, mean), entropy at
// many scales, periodicity (bytes equal / bits that differ at a lag, its peaks, the XOR key a period gives),
// byte pairs (a Markov matrix, at any lag) and, with several files open, how alike they are (NCD, bytes equal,
// bits that differ). Everything runs in the background in slices; deflate is the browser's (CompressionStream).

import {
  summaryJob, seriesJob, scalesJob, lagJob, pairsJob, verdict, deflatedSize, autoWindow, xorKey, ncdSlices, randomEntropy, POP, job, fillRuns, FILL_RUN,
  columnsJob, regionsJob, autoBlock, REGION_KINDS, REGION_LABELS,
} from '../core/analysis/stats.js';
import { cryptoJob } from '../core/analysis/cryptoconst.js';
import { nistJob, NIST_ALPHA, NIST_MAX_BYTES } from '../core/analysis/nist.js';
import { selfSimJob, repeatsJob, similarJob, repeatMin } from '../core/analysis/similar.js';
import { download } from './download.js';
import { STATS_LAGS } from '../core/state.js';
import { theme } from './theme.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';

const VIEW_ID = 'stats';
const SERIES_POINTS = 2048;      // windows along the data (overlapping when the data is short)
const SERIES_MAX = 65536;        // windows at most when the user's window is small
const DEFLATE_POINTS = 512;      // windows deflated at most …
const DEFLATE_BUDGET = 48 << 20; // … and bytes deflated at most
const MAX_FILES = 8;             // files compared at most (28 pairs)
const STRIPS = [
  { id: 'ent', label: 'Entropy', unit: 'bits / byte', lo: 0, hi: 8 },
  { id: 'dent', label: 'Delta entropy', unit: 'bits / byte of the differences of neighbors', lo: 0, hi: 8 },
  { id: 'defl', label: 'Deflate', unit: 'compressed size, % of the window', lo: 0, hi: 1.1, pct: true },
  { id: 'mean', label: 'Mean', unit: 'byte value', lo: 0, hi: 255 },
];
const STRIP_H = 78; // CSS px a strip (its label and plot)
const AXIS_H = 18;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n, d = 1) => `0x${Math.floor(n).toString(16).toUpperCase().padStart(d, '0')}`;
const hb = (v) => v.toString(16).toUpperCase().padStart(2, '0');
const css = (rgb, a = 1) => (a === 1 ? `rgb(${rgb.join(',')})` : `rgb(${rgb.join(',')} / ${a})`);
const size = (n) => (n >= 1 << 20 ? `${+(n / (1 << 20)).toFixed(2)} MB` : n >= 1024 ? `${+(n / 1024).toFixed(1)} KB` : `${n} B`);
const pct = (v, d = 1) => `${(v * 100).toFixed(d)} %`;
const chr = (v) => (v >= 0x20 && v < 0x7f ? ` '${String.fromCharCode(v)}'` : '');

/** "4096", "0x1000", "4K", "64 KB", "1M" → bytes; '' / "auto" → 0; NaN when it is none of these. */
function parseSize(text) {
  const s = text.trim().toLowerCase().replace(/\s+/g, '');
  if (!s || s === 'auto') return 0;
  if (/^(0x|\$)[0-9a-f]+$/.test(s)) return Number.parseInt(s.replace(/^(0x|\$)/, ''), 16);
  const m = /^(\d+(?:\.\d+)?)(k|kb|m|mb|b)?$/.exec(s);
  if (!m) return NaN;
  const mul = m[2]?.startsWith('k') ? 1024 : m[2]?.startsWith('m') ? 1 << 20 : 1;
  return Math.round(Number(m[1]) * mul);
}

/** Color of f in 0..1 on a ramp of [r, g, b] stops. */
function rampColor(stops, f) {
  const x = Math.max(0, Math.min(1, f)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const t = x - i;
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * t));
}
const entRamp = () => { const r = theme().rgb; return [r.hmEntLo, r.hmEntMid, r.hmEntHi]; };
const heatRamp = () => { const r = theme().rgb; return [r.heat0, r.heat1, r.heat2, r.heat3, r.heat4, r.heat5, r.heat6]; };
// D202: similarity in its own hue, so the self-similarity matrix is not read as the byte pairs
const simRamp = () => { const r = theme().rgb; return [r.sim0, r.sim1, r.sim2, r.sim3, r.sim4, r.sim5, r.sim6]; };

export function createStatsView() {
  let ctx = null;
  let root = null;
  let state = null;
  let data = new Uint8Array(0);
  let timer = 0;
  let ro = null;
  let jobs = new Map();       // key → job, for the data in jobsFor
  let defl = new Map();       // key → deflate results (async)
  let jobsFor = null;
  let active = [];            // the jobs of the frame, most wanted first
  let wanted = new Set();
  let hover = null;           // { plot, x, y } in device px of that plot's canvas
  const drawn = {};           // plot → key of what is drawn
  let filesState = null;      // { key, rows, job, ncd: Map }

  const params = () => state.views[VIEW_ID];
  const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });

  // ---- what is measured ----

  /** [a, b, isSelection] */
  function range() {
    const sel = state.selection;
    if (params().scope === 'selection' && sel && sel.end - sel.start >= 2) return [sel.start, sel.end, true];
    return [0, data.length, false];
  }

  function want(key, make) {
    if (jobsFor !== data) { jobs = new Map(); defl = new Map(); jobsFor = data; }
    wanted.add(key);
    let j = jobs.get(key);
    if (!j) { j = make(); jobs.set(key, j); }
    active.push(j);
    return j;
  }

  /** The window and the step of the curves along the data. */
  function windowOf(n) {
    const w = Math.max(2, Math.min(params().win || autoWindow(n), n));
    let step = Math.max(1, Math.ceil((n - w + 1) / SERIES_POINTS));
    if (step > w) step = Math.max(w, Math.ceil((n - w + 1) / SERIES_MAX)); // short windows: all of them, no gaps (up to SERIES_MAX)
    return { w, step };
  }

  function frameJobs() {
    active = [];
    wanted = new Set();
    const [a, b] = range();
    const n = b - a;
    const p = params();
    const { w, step } = windowOf(n);
    // fill skipped (D188): the counts, pairs and periods of the other bytes; the curves along the data keep it
    const fi = fillOf(a, b);
    const skip = !!fi.kept && (p.fill === 'on' || (p.fill === 'auto' && fi.bytes > n / 2));
    const kept = skip ? fi.kept : null;
    const f = skip ? '|f' : '';
    const sum = want(`sum|${a}|${b}${f}`, () => (kept ? summaryJob(kept, 0, kept.length) : summaryJob(data, a, b)));
    const ser = want(`ser|${a}|${b}|${w}|${step}`, () => seriesJob(data, a, b, w, step));
    // D189: regions and constants (computed early: the cheapest of the rest, and the most asked for)
    const blk = autoBlock(n);
    const regions = want(`reg|${a}|${b}|${blk}`, () => regionsJob(data, a, b, blk));
    const crypto = want(`cr|${a}|${b}`, () => cryptoJob(data, a, b));
    const pairs = want(`pairs|${a}|${b}|${p.pairLag}${f}`, () => (kept ? pairsJob(kept, 0, kept.length, p.pairLag) : pairsJob(data, a, b, p.pairLag)));
    const lags = want(`lag|${a}|${b}|${p.maxLag}|${p.measure}${f}`, () => lagJob(data, a, b, p.maxLag, p.measure, skip ? fi.mask : null));
    const scales = want(`sc|${a}|${b}`, () => scalesJob(data, a, b, 512));
    // D189: words and columns, with the strongest period and the user's width
    const widths = [2, 4, 8, 16];
    const per = lags.done ? lags.result.peaks.find((q) => q.lag > 2 && q.lag <= 256)?.lag : undefined;
    for (const x of [per, p.colW]) if (x && x >= 2 && !widths.includes(x)) widths.push(x);
    const cols = want(`col|${a}|${b}|${widths.join(',')}${f}`, () => columnsJob(data, a, b, widths, skip ? fi.mask : null));
    // D190: randomness tests, self-similarity and copies, blocks like the selection
    const nist = want(`nist|${a}|${b}${f}`, () => nistJob(kept ?? data.subarray(a, b)));
    const reps = want(`rep|${a}|${b}`, () => repeatsJob(data, a, b));
    const self = want(`ss|${a}|${b}`, () => selfSimJob(data, a, b));
    const sel = state.selection;
    const ex = sel && sel.end - sel.start >= 16 ? [sel.start, sel.end] : null;
    const like = ex ? want(`like|${ex[0]}|${ex[1]}`, () => similarJob(data, ex[0], ex[1])) : null;
    for (const k of [...jobs.keys()]) if (!wanted.has(k)) jobs.delete(k);
    return { a, b, n, w, step, sum, ser, pairs, lags, scales, fi, skip, regions, cols, crypto, per, nist, reps, self, like, ex };
  }

  let fillCache = null; // { key, data, fi }
  function fillOf(a, b) {
    const key = `${a}|${b}`;
    if (fillCache?.key !== key || fillCache.data !== data) fillCache = { key, data, fi: fillRuns(data, a, b) };
    return fillCache.fi;
  }

  function deflateWhole(F) {
    const key = `w|${F.a}|${F.b}${F.skip ? '|f' : ''}`;
    let e = defl.get(key);
    if (!e) {
      e = { ratio: null, done: false };
      defl.set(key, e);
      const d = data;
      const bytes = F.skip ? F.fi.kept : d.subarray(F.a, F.b);
      deflatedSize(bytes).then((s) => {
        e.ratio = s === null || !bytes.length ? null : s / bytes.length;
        e.done = true;
        if (d === data) ctx?.requestRender();
      }, () => { e.done = true; });
    }
    return e;
  }

  function deflateSeries(a, b, w) {
    const n = b - a;
    const m = Math.max(1, Math.min(DEFLATE_POINTS, Math.floor(DEFLATE_BUDGET / w), n - w + 1));
    const key = `s|${a}|${b}|${w}`;
    let e = defl.get(key);
    if (e) return e;
    e = { win: w, pos: new Float64Array(m), v: new Float32Array(m).fill(NaN), count: 0, m, none: false };
    for (let j = 0; j < m; j++) e.pos[j] = a + Math.round((j * (n - w)) / Math.max(1, m - 1));
    defl.set(key, e);
    const d = data;
    (async () => {
      let last = performance.now();
      for (let j = 0; j < m; j++) {
        if (defl.get(key) !== e || d !== data) return;
        const s = await deflatedSize(d.subarray(e.pos[j], e.pos[j] + w));
        if (s === null) { e.none = true; break; }
        e.v[j] = s / w;
        e.count = j + 1;
        if (performance.now() - last > 120) { last = performance.now(); ctx?.requestRender(); }
      }
      ctx?.requestRender();
    })();
    return e;
  }

  function pump() {
    if (timer || !root || !active.some((j) => !j.done)) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!root) return;
      const j = active.find((x) => !x.done);
      if (j) j.step(14);
      ctx.requestRender();
    }, 0);
  }

  // ---- canvases ----

  function prep(c) {
    const dpr = devicePixelRatio || 1;
    const W = Math.max(1, Math.round(c.clientWidth * dpr));
    const H = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    g.fillStyle = css(theme().rgb.bg);
    g.fillRect(0, 0, W, H);
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    return { g, W, H, dpr };
  }
  const canvasOf = (cls) => root.querySelector(`.${cls} canvas`);
  /** Redraws a plot only when what it shows (key) or its size changed. */
  function once(plot, key, fn) {
    const c = canvasOf(plot);
    const k = `${key}|${c.clientWidth}|${c.clientHeight}|${devicePixelRatio}`;
    if (drawn[plot] === k) return;
    drawn[plot] = k;
    fn(c);
  }
  const hoverOn = (plot) => (hover?.plot === plot ? hover : null);
  function tip(plot, html) {
    const t = root.querySelector(`.${plot} + .st-tip`);
    if (t && t.dataset.html !== html) { t.innerHTML = html; t.dataset.html = html; }
  }
  function dash(g, dpr, on) { g.setLineDash(on ? [4 * dpr, 3 * dpr] : []); }
  function hline(g, x0, x1, y) { g.beginPath(); g.moveTo(x0, Math.round(y) + 0.5); g.lineTo(x1, Math.round(y) + 0.5); g.stroke(); }
  function vline(g, x, y0, y1) { g.beginPath(); g.moveTo(Math.round(x) + 0.5, y0); g.lineTo(Math.round(x) + 0.5, y1); g.stroke(); }

  // ---- summary ----

  /** The verdict (with the Mixed note from the windows along the data) and the rows of the summary: { label, value, html?, rnd, why }. */
  function summaryOf(F) {
    const s = F.sum.done ? F.sum.result : null;
    if (!s) return null;
    const dw = deflateWhole(F);
    const v = { ...verdict(s, dw.done ? dw.ratio : null), mix: '' };
    // the windows along the data: a whole file is often several kinds of data at once
    const sr = F.ser.done ? F.ser.result : null;
    if (sr && sr.ent.length >= 8 && F.n >= 4 * sr.win && v.kind !== 'fill') {
      let rnd = 0;
      let fill = 0;
      for (const e of sr.ent) { if (e >= sr.random - 0.15) rnd++; else if (e <= 1) fill++; }
      const R = rnd / sr.ent.length;
      const Fl = fill / sr.ent.length;
      if ((R >= 0.05 && R <= 0.95) || (Fl >= 0.05 && Fl <= 0.95)) {
        v.text = `Mixed. As a whole: ${v.text.charAt(0).toLowerCase()}${v.text.slice(1)}`;
        v.mix = `Windows of ${size(sr.win)}: ${pct(R, 0)} random-like (packed, encrypted), ${pct(Fl, 0)} nearly fill, ${pct(1 - R - Fl, 0)} in between — see Along the data and Regions.`;
      }
    }
    const f = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : '—');
    const p = s.chiP < 1e-4 ? '< 0.0001' : s.chiP > 0.9999 ? '> 0.9999' : s.chiP.toFixed(4);
    const alpha = s.dfa?.alpha;
    const bitsText = s.bits.map((x) => Math.round(x * 100)).reverse().join(' ');
    const bitsHtml = s.bits.map((x, k) => ({ x, k })).reverse()
      .map(({ x, k }) => `<span class="${x === 0 || x === 1 ? 'st-warn' : ''}" title="D${k}: ${pct(x, 2)} ones">${Math.round(x * 100)}</span>`).join(' ');
    const rows = [
      { label: 'Bytes', value: `${s.n} (${hex(s.n)})`, rnd: '', why: `The bytes measured: the whole data, or the selection${F.skip ? ', without the fill' : ''}` },
      F.fi.bytes ? { label: 'Fill', value: `${F.skip ? 'skipped' : 'counted'}: ${size(F.fi.bytes)} (${pct(F.fi.bytes / F.n)}) in ${F.fi.runs} run${F.fi.runs > 1 ? 's' : ''}, mostly ${hex(F.fi.top[0], 2)}`, rnd: '', why: `Runs of one byte value of ${FILL_RUN} bytes or more: erased flash, padding, unused banks. Skip fill (above) leaves them out of these numbers, the histogram, the byte pairs, the periodicity and the columns; the curves along the data keep them.` } : null,
      { label: 'Distinct values', value: `${s.unique} of 256`, rnd: s.n >= 2048 ? '256' : `≈ ${Math.round(256 * (1 - Math.exp(-s.n / 256)))}`, why: 'How many of the 256 byte values occur at all' },
      { label: 'Entropy', value: `${f(s.entropy, 4)} bits / byte`, rnd: f(s.random.entropy, 4), why: 'Shannon entropy of the byte counts: 0 for one value, 8 when all 256 are equally common. Short samples never reach 8: the random column is what random bytes of the same count give.' },
      { label: 'Deflate', value: dw.done ? (dw.ratio === null ? 'not in this browser' : pct(dw.ratio)) : '…', rnd: '≥ 100 %', why: 'The size after deflate (the browser\'s, in memory). Data that does not get smaller is packed, encrypted or random already; this is a practical upper bound of its Kolmogorov complexity.' },
      { label: 'χ²', value: `${f(s.chi2, 1)} (p ${p})`, rnd: '255 ± 23 (p 0.1 … 0.9)', why: 'Chi-square of the byte counts against all values equally common (255 degrees of freedom), and how often random bytes would exceed it. Encrypted data: p in the middle. Packed data: nearly random, but p tiny — its bytes are not quite evenly spread.' },
      { label: 'Mean', value: f(s.mean, 3), rnd: '127.5', why: 'Arithmetic mean of the byte values' },
      { label: 'Std deviation', value: f(s.sd, 3), rnd: f(s.random.sd, 3), why: 'Spread of the byte values around the mean' },
      { label: 'Serial correlation', value: f(s.serial, 5), rnd: '0', why: 'Correlation of each byte with the next (as in ent): near 1 for smooth data (sound, gradients), near 0 for random data and much code' },
      { label: 'Monte Carlo π', value: `${f(s.pi, 5)} (error ${pct(s.piError, 2)})`, rnd: '3.14159', why: '6-byte groups as points in a square; the share inside the quarter circle estimates π. Only random-like data gets close' },
      { label: 'Index of coincidence', value: `${f(s.ioc * 256, 3)} × random`, rnd: '1.000', why: 'The chance that two bytes picked at random are equal, against 1/256. Text: about 15; code: 3 … 10. Kept by any byte substitution, so a simple cipher does not hide text' },
      { label: 'Delta entropy', value: `${f(s.deltaEntropy, 4)} bits`, rnd: f(s.random.entropy, 4), why: 'Entropy of the differences of neighbor bytes. Much below the entropy: smooth data — samples, tables, gradients, height maps' },
      { label: 'Byte after byte', value: `${f(s.condEntropy, 4)} bits`, rnd: f(s.random.condEntropy, 4), why: 'Entropy of a byte given the byte before it (a Markov chain of order 1, the Byte pairs card). The 65536 pairs need much data: compare with the random column, not with 8' },
      { label: 'DFA α (Hurst)', value: alpha === undefined ? '—' : `${f(alpha, 3)}${alpha > 0 && alpha < 1 ? ` · fractal dimension ${f(2 - alpha, 3)}` : ''}`, rnd: '0.5 · 1.5', why: 'Detrended fluctuation analysis of the bytes as a series: 0.5 has no memory (random, encrypted, packed); above it, correlated over long distances (natural data: sound, pictures, height maps); 1 is 1/f noise, 1.5 a random walk. Fractal dimension of the curve: 2 − α.' },
      { label: 'Commonest byte', value: `${hex(s.top[0], 2)}${chr(s.top[0])} · ${pct(s.top[1], 2)}`, rnd: '0.39 %', why: 'The most common byte value and its share' },
      { label: '0x00 · 0xFF · text', value: `${pct(s.zero)} · ${pct(s.ff)} · ${pct(s.printable)}`, rnd: '0.4 % · 0.4 % · 37.5 %', why: 'Shares of 0x00, of 0xFF, and of printable ASCII (with tab, CR, LF)' },
      { label: '1 bits, D7 … D0', value: bitsText, html: bitsHtml, rnd: '50 each', why: 'The share of 1s in each bit of the bytes, in %. 0 or 100: a bit that never changes — 7-bit data (text), or a stuck data line' },
    ].filter(Boolean);
    return { s, v, rows };
  }

  function drawSummary(F) {
    const el = root.querySelector('.st-sum-body');
    const S = summaryOf(F);
    if (!S) {
      const html = `<p class="note muted">Counting… ${Math.round(F.sum.progress * 100)} %</p>`;
      if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
      return;
    }
    const { v, rows } = S;
    const row = (r) => `<tr><td title="${esc(r.why)}"><span class="st-term">${esc(r.label)}</span></td><td class="mono">${r.html ?? esc(r.value)}</td><td class="mono muted">${esc(r.rnd)}</td></tr>`;
    const html = `
      <div class="st-verdict st-v-${v.kind}"><b>${esc(v.text)}</b><div class="muted">${esc(v.why)}</div>${v.mix ? `<div class="muted">${esc(v.mix)}</div>` : ''}</div>
      <table class="st-nums"><thead><tr><th></th><th>This data</th><th>Random bytes</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table>`;
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- histogram ----

  /**
   * The linear scale cut below the bars that tower over the rest (a fill value, 0x00 of sparse data): up to 4
   * bars more than 4 × the next one go over the top, and the scale is the tallest of the others.
   * @returns {{ scale, over: number[] } | null}
   */
  function histCut(hist) {
    const order = [...hist.keys()].filter((v) => hist[v]).sort((x, y) => hist[y] - hist[x]);
    // the last of the 4 tallest bars that is more than 4 × the next one: it and the bars above it go over the top
    let cut = 0;
    for (let i = 0; i < Math.min(4, order.length - 1); i++) if (hist[order[i]] > 4 * hist[order[i + 1]]) cut = i + 1;
    if (!cut) return null;
    return { scale: hist[order[cut]] * 1.1, over: order.slice(0, cut).sort((x, y) => x - y) };
  }

  /** The nibble histogram (D190): the 16 high and the 16 low nibble values side by side. */
  function nibblesOf(s) {
    const hi = new Float64Array(16);
    const lo = new Float64Array(16);
    for (let v = 0; v < 256; v++) { hi[v >> 4] += s.hist[v]; lo[v & 15] += s.hist[v]; }
    return { hi, lo };
  }
  const nibGeom = (W, H, dpr) => {
    const l = 6 * dpr;
    const gap = 18 * dpr;
    const gw = (W - 2 * l - gap) / 2;
    return { l, gap, gw, bw: gw / 16, t: 18 * dpr, ph: H - 18 * dpr - 16 * dpr };
  };
  function nibbleAt(x, W, H, dpr) {
    const G = nibGeom(W, H, dpr);
    for (const [k, x0] of [[0, G.l], [1, G.l + G.gw + G.gap]]) {
      const i = Math.floor((x - x0) / G.bw);
      if (i >= 0 && i < 16) return { half: k ? 'low' : 'high', v: i };
    }
    return null;
  }
  function drawNibbles(F, s, hv) {
    const lg = params().histLog;
    once('st-hist', `nib|${F.a}|${F.b}|${F.skip}|${!!s}|${lg}|${hv?.x ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!s) return;
      const th = theme().rgb;
      const G = nibGeom(W, H, dpr);
      const { hi, lo } = nibblesOf(s);
      const max = Math.max(...hi, ...lo, 1);
      const yOf = (cnt) => (lg ? Math.log10(1 + cnt) / Math.log10(1 + max) : cnt / max);
      const hov = hv ? nibbleAt(hv.x, W, H, dpr) : null;
      [[hi, G.l, 'high nibble'], [lo, G.l + G.gw + G.gap, 'low nibble']].forEach(([arr, x0, title]) => {
        g.fillStyle = css(th.muted);
        g.textAlign = 'left';
        g.fillText(title, x0, 12 * dpr);
        for (let i = 0; i < 16; i++) {
          const h = yOf(arr[i]) * G.ph;
          g.fillStyle = css(th.wave);
          if (h > 0) g.fillRect(x0 + i * G.bw, G.t + G.ph - h, Math.max(1, G.bw - 2 * dpr), Math.max(1, h));
          g.fillStyle = css(th.muted);
          g.textAlign = 'center';
          g.fillText(i.toString(16).toUpperCase(), x0 + (i + 0.5) * G.bw, H - 3 * dpr);
          if (hov && hov.v === i && (hov.half === 'high') === (arr === hi)) {
            g.strokeStyle = css(th.accent);
            g.strokeRect(x0 + i * G.bw + 0.5, G.t, Math.max(1, G.bw - 2 * dpr), G.ph);
          }
        }
        g.strokeStyle = css(th.muted, 0.8);
        g.lineWidth = 1;
        dash(g, dpr, true);
        hline(g, x0, x0 + G.gw, G.t + G.ph - yOf(s.n / 16) * G.ph);
        dash(g, dpr, false);
      });
    });
    let t = '';
    if (s) {
      const { hi, lo } = nibblesOf(s);
      const cv = canvasOf('st-hist');
      const hov = hv ? nibbleAt(hv.x, cv.width, cv.height, devicePixelRatio || 1) : null;
      if (hov) {
        const cnt = (hov.half === 'high' ? hi : lo)[hov.v];
        t = `${hov.half} nibble <span class="mono">${hov.v.toString(16).toUpperCase()}</span> · ${cnt} × (${pct(cnt / s.n, 2)})`;
      } else {
        const missing = (arr) => [...arr.keys()].filter((i) => !arr[i]).map((i) => i.toString(16).toUpperCase());
        const mh = missing(hi);
        const ml = missing(lo);
        const bcd = mh.length >= 6 && ml.length >= 6 && ['A', 'B', 'C', 'D', 'E', 'F'].every((x) => mh.includes(x) && ml.includes(x));
        t = `${mh.length || ml.length ? `Never: high ${mh.join(' ') || '—'}, low ${ml.join(' ') || '—'}${bcd ? ' — BCD (decimal digits in nibbles)' : ''}. ` : ''}Dashed: every value equally often.`;
      }
    }
    tip('st-hist', t);
  }

  function drawHist(F) {
    const s = F.sum.done ? F.sum.result : null;
    const hv = hoverOn('st-hist');
    if (params().histMode === 'nibbles') { drawNibbles(F, s, hv); return; }
    const lg = params().histLog;
    const cut = s && !lg ? histCut(s.hist) : null;
    once('st-hist', `${F.a}|${F.b}|${F.skip}|${!!s}|${lg}|${hv?.x ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!s) return;
      const th = theme().rgb;
      const L = { l: 6 * dpr, r: 6 * dpr, t: (cut ? 18 : 8) * dpr, b: 16 * dpr };
      const pw = W - L.l - L.r;
      const ph = H - L.t - L.b;
      let max = 0;
      for (const x of s.hist) max = Math.max(max, x);
      const top = cut ? cut.scale : max;
      const yOf = (cnt) => (lg ? Math.log10(1 + cnt) / Math.log10(1 + max) : Math.min(1, cnt / top));
      const bw = pw / 256;
      const bwDraw = Math.max(1, bw - (bw >= 3 * dpr ? 1 * dpr : 0));
      g.fillStyle = css(th.wave);
      for (let v = 0; v < 256; v++) {
        const h = yOf(s.hist[v]) * ph;
        if (h > 0) g.fillRect(L.l + v * bw, L.t + ph - h, bwDraw, Math.max(1, h));
      }
      if (cut) {
        // the bars above the scale: broken near the top (a gap), the value and its share above them
        g.font = `${10 * dpr}px system-ui, sans-serif`;
        g.textAlign = 'center';
        for (const v of cut.over) {
          const x = L.l + v * bw;
          g.fillStyle = css(th.bg);
          g.beginPath();
          g.moveTo(x - 2 * dpr, L.t + 9 * dpr);
          g.lineTo(x + bwDraw + 2 * dpr, L.t + 5 * dpr);
          g.lineTo(x + bwDraw + 2 * dpr, L.t + 8 * dpr);
          g.lineTo(x - 2 * dpr, L.t + 12 * dpr);
          g.fill();
          g.fillStyle = css(th.text);
          const lab = cut.over.length <= 3 ? `${hb(v)} ${pct(s.hist[v] / s.n)}` : hb(v);
          const tw = g.measureText(lab).width / 2;
          g.fillText(lab, Math.max(L.l + tw, Math.min(L.l + pw - tw, x + bw / 2)), L.t - 5 * dpr);
        }
        g.font = `${11 * dpr}px system-ui, sans-serif`;
      }
      g.strokeStyle = css(th.muted, 0.8);
      g.lineWidth = 1;
      dash(g, dpr, true);
      hline(g, L.l, L.l + pw, L.t + ph - yOf(s.n / 256) * ph);
      dash(g, dpr, false);
      g.fillStyle = css(th.muted);
      for (const v of [0, 0x40, 0x80, 0xc0, 0xff]) {
        g.textAlign = v === 0 ? 'left' : v === 0xff ? 'right' : 'center';
        g.fillText(hb(v), L.l + (v + (v === 0xff ? 1 : v ? 0.5 : 0)) * bw, H - 3 * dpr);
      }
      if (hv) {
        const v = Math.floor((hv.x - L.l) / bw);
        if (v >= 0 && v < 256) {
          g.strokeStyle = css(th.accent);
          g.strokeRect(L.l + v * bw + 0.5, L.t, Math.max(1, bw - 1), ph);
        }
      }
    });
    let t = '';
    if (s) {
      const v = hv ? Math.floor((hv.x - 6 * (devicePixelRatio || 1)) / ((canvasOf('st-hist').width - 12 * (devicePixelRatio || 1)) / 256)) : -1;
      if (v >= 0 && v < 256) t = `<span class="mono">${hex(v, 2)}${esc(chr(v))}</span> · ${s.hist[v]} × (${pct(s.hist[v] / s.n, 3)})`;
      else {
        const top = [...s.hist.keys()].sort((x, y) => s.hist[y] - s.hist[x]).slice(0, 4).filter((x) => s.hist[x]);
        t = `Commonest: ${top.map((x) => `<span class="mono">${hb(x)}</span> ${pct(s.hist[x] / s.n)}`).join(' · ')} — dashed: every value equally often${cut ? '; the tallest bars go over the top (broken), Log shows them whole' : ''}`;
      }
    }
    tip('st-hist', t);
  }

  // ---- along the data ----

  /** Per pixel column: min, max and mean of the values whose window center falls in it. */
  function columns(pos, vals, count, win, a, n, pw) {
    const lo = new Float32Array(pw).fill(Infinity);
    const hi = new Float32Array(pw).fill(-Infinity);
    const sum = new Float64Array(pw);
    const cnt = new Uint32Array(pw);
    for (let k = 0; k < count; k++) {
      const v = vals[k];
      if (!Number.isFinite(v)) continue;
      const x = Math.max(0, Math.min(pw - 1, Math.floor(((pos[k] + win / 2 - a) / n) * pw)));
      if (v < lo[x]) lo[x] = v;
      if (v > hi[x]) hi[x] = v;
      sum[x] += v;
      cnt[x]++;
    }
    return { lo, hi, sum, cnt };
  }

  function seriesGeom(W, dpr) {
    return { l: 34 * dpr, r: 8 * dpr, strip: STRIP_H * dpr, label: 15 * dpr, pad: 6 * dpr, pw: Math.max(1, W - 42 * dpr) };
  }

  function drawSeries(F) {
    const s = F.ser.done ? F.ser.result : null;
    const ds = deflateSeries(F.a, F.b, F.w);
    const hv = hoverOn('st-series');
    once('st-series', `${F.a}|${F.b}|${F.w}|${F.step}|${s ? 1 : F.ser.progress.toFixed(2)}|${ds.count}|${state.offset}|${hv?.x ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      const th = theme().rgb;
      const G = seriesGeom(W, dpr);
      const xOf = (off) => G.l + ((off - F.a) / F.n) * G.pw;
      STRIPS.forEach((st, i) => {
        const top = i * G.strip;
        const y0 = top + G.label;
        const ph = G.strip - G.label - G.pad;
        const yOf = (v) => y0 + ph - ((v - st.lo) / (st.hi - st.lo)) * ph;
        g.fillStyle = css(th.text);
        g.fillText(st.label, G.l, top + 11 * dpr);
        const lw = g.measureText(st.label).width;
        g.fillStyle = css(th.muted);
        g.fillText(st.unit, G.l + lw + 8 * dpr, top + 11 * dpr);
        g.textAlign = 'right';
        g.fillText(st.pct ? '100' : String(st.hi), G.l - 4 * dpr, (st.pct ? yOf(1) : y0) + 8 * dpr);
        g.fillText('0', G.l - 4 * dpr, y0 + ph);
        g.textAlign = 'left';
        g.strokeStyle = css(th.waveCenter);
        g.lineWidth = 1;
        hline(g, G.l, G.l + G.pw, y0 + ph);
        // what random data gives
        const base = st.id === 'ent' || st.id === 'dent' ? (s ? s.random : null) : st.id === 'defl' ? 1 : st.id === 'mean' ? 127.5 : null;
        if (base !== null) {
          g.strokeStyle = css(th.muted, 0.7);
          dash(g, dpr, true);
          hline(g, G.l, G.l + G.pw, yOf(base));
          dash(g, dpr, false);
        }
        let src = null;
        if (st.id === 'defl') src = ds.none ? null : { pos: ds.pos, v: ds.v, count: ds.count, win: ds.win };
        else if (s) src = { pos: s.pos, v: s[st.id], count: s.pos.length, win: s.win };
        if (!src || !src.count) return;
        const pw = Math.max(1, Math.round(G.pw));
        const col = columns(src.pos, src.v, src.count, src.win, F.a, F.n, pw);
        // the range of the windows in a column (band), and their mean (line)
        g.fillStyle = css(th.wave, 0.35);
        for (let x = 0; x < pw; x++) {
          if (!col.cnt[x] || col.hi[x] - col.lo[x] <= 0) continue;
          const ya = yOf(Math.min(st.hi, col.hi[x]));
          g.fillRect(G.l + x, ya, 1, Math.max(1, yOf(Math.max(st.lo, col.lo[x])) - ya));
        }
        g.strokeStyle = css(th.wave);
        g.lineWidth = 1.25 * dpr;
        g.beginPath();
        let open = false;
        for (let x = 0; x < pw; x++) {
          if (!col.cnt[x]) continue;
          const yv = yOf(Math.max(st.lo, Math.min(st.hi, col.sum[x] / col.cnt[x])));
          if (open) g.lineTo(G.l + x + 0.5, yv); else g.moveTo(G.l + x + 0.5, yv);
          open = true;
        }
        if (src.count === 1) { const yv = yOf(src.v[0]); hline(g, G.l, G.l + G.pw, yv); }
        g.stroke();
      });
      // the position, the pointer
      const yEnd = STRIPS.length * G.strip;
      if (state.offset >= F.a && state.offset < F.b) {
        g.strokeStyle = css(th.playhead, 0.55);
        g.lineWidth = 1;
        vline(g, xOf(state.offset), 0, yEnd);
      }
      if (hv && hv.x >= G.l && hv.x < G.l + G.pw) {
        g.strokeStyle = css(th.accent);
        g.lineWidth = 1;
        vline(g, hv.x, 0, yEnd);
      }
      // the offsets
      g.fillStyle = css(th.muted);
      const digits = Math.max(4, Math.ceil(Math.log2(Math.max(2, F.b)) / 4));
      for (let k = 0; k <= 4; k++) {
        g.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center';
        g.fillText(hex(F.a + (F.n * k) / 4 - (k === 4 ? 1 : 0), digits), G.l + (G.pw * k) / 4, H - 4 * dpr);
      }
    });
    let t = '';
    if (s) {
      const note = `Windows of ${size(F.w)}${F.step !== F.w ? `, every ${size(F.step)}` : ''}${F.step > F.w ? ' (with gaps: a larger window covers all)' : ''}; band: the windows in a pixel, line: their mean; dashed: what random bytes give.`;
      if (hv) {
        const dpr = devicePixelRatio || 1;
        const G = seriesGeom(canvasOf('st-series').width, dpr);
        const off = F.a + ((hv.x - G.l) / G.pw) * F.n;
        const k = Math.max(0, Math.min(s.pos.length - 1, Math.round((off - F.a - s.win / 2) / s.step)));
        let dv = '';
        if (ds.count) {
          let best = -1;
          for (let j = 0; j < ds.count; j++) if (best < 0 || Math.abs(ds.pos[j] - s.pos[k]) < Math.abs(ds.pos[best] - s.pos[k])) best = j;
          if (best >= 0 && Number.isFinite(ds.v[best])) dv = ` · deflate ${pct(ds.v[best])}`;
        }
        t = `<span class="mono">${hex(s.pos[k])}–${hex(s.pos[k] + s.win - 1)}</span>: entropy ${s.ent[k].toFixed(3)} · delta ${s.dent[k].toFixed(3)}${dv} · mean ${s.mean[k].toFixed(1)} — click: go there`;
      } else t = note;
    } else t = `Windows of ${size(F.w)}… ${Math.round(F.ser.progress * 100)} %`;
    tip('st-series', t);
    const winIn = root.querySelector('.st-win');
    if (document.activeElement !== winIn) winIn.value = params().win ? String(params().win) : '';
    winIn.placeholder = `auto (${size(F.w)})`;
  }

  // ---- scales ----

  function scalesGeom(W, H, dpr, rows) {
    const l = 46 * dpr;
    const b = AXIS_H * dpr;
    return { l, r: 8 * dpr, t: 4 * dpr, pw: Math.max(1, W - l - 8 * dpr), ph: Math.max(1, H - b - 4 * dpr), rh: Math.max(1, (H - b - 4 * dpr) / Math.max(1, rows)) };
  }

  function drawScales(F) {
    const s = F.scales.done ? F.scales.result : null;
    const hv = hoverOn('st-scales');
    const plot = root.querySelector('.st-scales');
    const rows = s ? s.scales.length : 0;
    const want = `${Math.max(3, rows) * 13 + AXIS_H + 4}px`;
    if (plot.style.height !== want) plot.style.height = want;
    once('st-scales', `${F.a}|${F.b}|${s ? 1 : F.scales.progress.toFixed(2)}|${state.offset}|${hv?.x ?? -1}|${hv?.y ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!s || !rows) return;
      const th = theme().rgb;
      const G = scalesGeom(W, H, dpr, rows);
      const ramp = entRamp();
      const cw = G.pw / s.cols;
      for (let r = 0; r < rows; r++) {
        const y = G.t + (rows - 1 - r) * G.rh;
        for (let col = 0; col < s.cols; col++) {
          const v = s.v[r * s.cols + col];
          if (!Number.isFinite(v)) continue;
          g.fillStyle = css(rampColor(ramp, v));
          g.fillRect(G.l + col * cw, y, Math.ceil(cw), Math.ceil(G.rh));
        }
      }
      g.fillStyle = css(th.muted);
      g.textAlign = 'right';
      s.scales.forEach((sc, r) => {
        if (rows > 8 && r % 2) return;
        g.fillText(size(sc), G.l - 4 * dpr, G.t + (rows - 1 - r) * G.rh + G.rh / 2 + 4 * dpr);
      });
      const digits = Math.max(4, Math.ceil(Math.log2(Math.max(2, F.b)) / 4));
      for (let k = 0; k <= 4; k++) {
        g.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center';
        g.fillText(hex(F.a + (F.n * k) / 4 - (k === 4 ? 1 : 0), digits), G.l + (G.pw * k) / 4, H - 4 * dpr);
      }
      if (state.offset >= F.a && state.offset < F.b) {
        g.strokeStyle = css(th.playhead, 0.8);
        g.lineWidth = 1;
        vline(g, G.l + ((state.offset - F.a) / F.n) * G.pw, G.t, G.t + G.ph);
      }
      if (hv && hv.x >= G.l) {
        g.strokeStyle = css(th.playhead);
        const col = Math.floor((hv.x - G.l) / cw);
        const r = rows - 1 - Math.floor((hv.y - G.t) / G.rh);
        if (col >= 0 && col < s.cols && r >= 0 && r < rows) g.strokeRect(G.l + col * cw + 0.5, G.t + (rows - 1 - r) * G.rh + 0.5, Math.max(2, cw - 1), G.rh - 1);
      }
    });
    let t = '';
    if (!s) t = `Entropy of blocks of 32 B … 1 MB… ${Math.round(F.scales.progress * 100)} %`;
    else if (!rows) t = 'Too few bytes: blocks start at 32 B.';
    else {
      t = 'Each row: the data cut into blocks of that size, each block\'s entropy against random blocks of the same size (yellow: as random as random data, dark: one value). Click: go there.';
      if (hv) {
        const dpr = devicePixelRatio || 1;
        const cv = canvasOf('st-scales');
        const G = scalesGeom(cv.width, cv.height, dpr, rows);
        const col = Math.floor(((hv.x - G.l) / G.pw) * s.cols);
        const r = rows - 1 - Math.floor((hv.y - G.t) / G.rh);
        if (col >= 0 && col < s.cols && r >= 0 && r < rows) {
          const v = s.v[r * s.cols + col];
          const off = F.a + Math.floor((col / s.cols) * F.n);
          t = `Blocks of ${size(s.scales[r])} at <span class="mono">${hex(off)}</span>: ${Number.isFinite(v) ? `${v.toFixed(3)} of random (${(v * randomEntropy(s.scales[r])).toFixed(2)} bits / byte)` : 'none (the end of the data)'}`;
        }
      }
    }
    tip('st-scales', t);
  }

  // ---- periodicity ----

  function lagGeom(W, H, dpr) {
    const l = 40 * dpr;
    return { l, t: 14 * dpr, pw: Math.max(1, W - l - 8 * dpr), ph: Math.max(1, H - 14 * dpr - AXIS_H * dpr) };
  }

  /** The key length the XOR guess uses: the user's, or the strongest peak of 2 … 256 (1 is runs of a byte, not a key). */
  function xorLen(r) {
    const k = params().xorK;
    if (k) return k;
    return r?.peaks.find((p) => p.lag >= 2 && p.lag <= 256)?.lag ?? 0;
  }

  function drawLags(F) {
    const r = F.lags.done ? F.lags.result : null;
    const hv = hoverOn('st-lags');
    const p = params();
    once('st-lags', `${F.a}|${F.b}|${p.maxLag}|${p.measure}|${r ? 1 : F.lags.progress.toFixed(2)}|${hv?.x ?? -1}|${xorLen(r)}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!r) return;
      const th = theme().rgb;
      const G = lagGeom(W, H, dpr);
      const K = r.maxLag;
      let hi = r.base;
      for (let k = 1; k <= K; k++) hi = Math.max(hi, r.v[k]);
      hi = Math.min(1, hi * 1.08) || 1;
      const yOf = (v) => G.t + G.ph - (v / hi) * G.ph;
      const pw = Math.max(1, Math.round(G.pw));
      const eq = r.measure === 'eq';
      g.fillStyle = css(th.wave);
      if (K * 2 <= pw) { // a bar a lag
        const bw = pw / K;
        for (let k = 1; k <= K; k++) {
          const y = yOf(r.v[k]);
          g.fillRect(G.l + (k - 1) * bw, y, Math.max(1, bw - (bw >= 4 * dpr ? 1 * dpr : 0)), G.t + G.ph - y);
        }
      } else { // a bar a pixel column: its strongest lag (the highest for equal bytes, the lowest for bits)
        for (let x = 0; x < pw; x++) {
          const k0 = Math.floor((x / pw) * K) + 1;
          const k1 = Math.max(k0, Math.min(K, Math.floor(((x + 1) / pw) * K)));
          let v = r.v[k0];
          for (let k = k0 + 1; k <= k1; k++) v = eq ? Math.max(v, r.v[k]) : Math.min(v, r.v[k]);
          const y = yOf(v);
          g.fillRect(G.l + x, y, 1, G.t + G.ph - y);
        }
      }
      g.strokeStyle = css(th.muted, 0.8);
      g.lineWidth = 1;
      dash(g, dpr, true);
      hline(g, G.l, G.l + G.pw, yOf(r.base));
      dash(g, dpr, false);
      g.fillStyle = css(th.muted);
      g.textAlign = 'right';
      g.fillText(pct(hi, 0), G.l - 4 * dpr, G.t + 8 * dpr);
      g.fillText('0', G.l - 4 * dpr, G.t + G.ph);
      // the peaks
      const xOfLag = (k) => G.l + ((k - 0.5) / K) * G.pw;
      g.textAlign = 'center';
      const xl = xorLen(r);
      r.peaks.slice(0, 5).forEach((pk) => {
        const x = xOfLag(pk.lag);
        g.fillStyle = css(pk.lag === xl ? th.accent : th.text);
        g.fillText(String(pk.lag), x, Math.max(10 * dpr, yOf(r.v[pk.lag]) - 4 * dpr));
      });
      g.fillStyle = css(th.muted);
      for (let k = 0; k <= 4; k++) {
        const lag = k === 0 ? 1 : Math.round((K * k) / 4);
        g.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center';
        g.fillText(String(lag), G.l + (k === 0 ? 0 : (lag / K) * G.pw), H - 4 * dpr);
      }
      if (hv && hv.x >= G.l) {
        g.strokeStyle = css(th.accent);
        vline(g, hv.x, G.t, G.t + G.ph);
      }
    });
    let t = '';
    if (!r) t = `Comparing… ${Math.round(F.lags.progress * 100)} %`;
    else {
      const what = r.measure === 'eq' ? 'equal bytes' : 'bits that differ';
      t = `Lag 1 … ${r.maxLag}: ${what}${r.sampled ? ` (a sample of ${r.samples} positions)` : ''}; dashed: independent bytes (${pct(r.base, 2)}). Click a lag for its XOR key.`;
      if (hv) {
        const cv = canvasOf('st-lags');
        const G = lagGeom(cv.width, cv.height, devicePixelRatio || 1);
        const k = Math.max(1, Math.min(r.maxLag, Math.floor(((hv.x - G.l) / G.pw) * r.maxLag) + 1));
        t = `Lag ${k} (${hex(k)}): ${pct(r.v[k], 2)} ${what}, independent bytes: ${pct(r.base, 2)}`;
      }
    }
    tip('st-lags', t);
    drawPeaks(F, r);
  }

  function drawPeaks(F, r) {
    const el = root.querySelector('.st-peaks');
    let html = '';
    if (r) {
      const what = r.measure === 'eq' ? 'equal' : 'differ';
      const rows = r.peaks.map((pk) => `<tr><td class="mono">${pk.lag}</td><td class="mono muted">${hex(pk.lag)}</td><td class="mono">${pct(r.v[pk.lag], 2)} ${what}</td><td class="muted">${pk.lag === 1 ? 'runs of a byte' : ''}</td>
        <td class="st-acts">${pk.lag <= 256 ? `<button type="button" data-xor="${pk.lag}" title="The repeating XOR key of this length">XOR key</button>` : ''}<button type="button" data-pairs="${pk.lag}" title="Byte pairs this many bytes apart">Pairs</button></td></tr>`).join('');
      html = r.peaks.length
        ? `<table class="st-peak-table"><thead><tr><th>Period</th><th></th><th></th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="note muted">No lag stands out: no period up to this lag.</p>';
      html += xorHtml(F, r);
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  let xorCache = null; // { key, data, out } the last XOR guess (a pass over the data)
  function xorOf(a, b, k, plain, mask) {
    const key = `${a}|${b}|${k}|${plain}|${!!mask}`;
    if (xorCache?.key !== key || xorCache.data !== data) xorCache = { key, data, out: xorKey(data, a, b, k, plain, mask) };
    return xorCache.out;
  }

  function xorHtml(F, r) {
    const k = xorLen(r);
    if (!k) return '';
    const p = params();
    const { key, share } = xorOf(F.a, F.b, k, p.plain, F.skip ? F.fi.mask : null);
    const keyHex = key.map(hb).join(' ');
    const from = F.a;
    const m = Math.min(64, F.n);
    const dec = Array.from(data.subarray(from, from + m), (v, i) => v ^ key[(from + i) % k]);
    const hexLine = (bytes) => bytes.map(hb).join(' ');
    const ascii = (bytes) => bytes.map((v) => (v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : '·')).join('');
    const lines = [];
    for (let i = 0; i < dec.length; i += 16) lines.push(`${hex(from + i, 6)}  ${hexLine(dec.slice(i, i + 16)).padEnd(47)}  ${ascii(dec.slice(i, i + 16))}`);
    const plains = [[0, '00'], [0x20, '20 (space)'], [0xff, 'FF']];
    return `<h4>XOR key of ${k} byte${k > 1 ? 's' : ''}</h4>
      <div class="st-controls">
        <label>Length <input type="number" class="st-xor-k" min="1" max="256" value="${k}"></label>
        <label title="The byte the commonest byte of each column becomes: 00 for most binary data, 20 for text, FF for erased flash">Commonest byte becomes <select class="st-plain">${plains.map(([v, l]) => `<option value="${v}"${v === p.plain ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <p class="note"><span class="mono st-key">${keyHex}</span></p>
      <p class="note muted">${key.every((x) => x === 0) ? `All 00: the commonest byte of every column already is ${hb(p.plain)} — no key of this length, or try another byte above. ` : ''}The commonest byte of each column (offset mod ${k}) is ${pct(share)} of it${share < 0.2 ? ': weak, the guess is likely wrong' : ''}. The data with this key:</p>
      <pre class="st-pre mono">${esc(lines.join('\n'))}</pre>
      <button type="button" class="st-xor-add" title="Adds an XOR step with this key to the Pipeline: it works on the whole data, from offset 0">Add as XOR step</button>`;
  }

  // ---- byte pairs ----

  function pairsGeom(W, H, dpr) {
    const l = 22 * dpr;
    const b = AXIS_H * dpr;
    const side = Math.max(1, Math.min(W - l - 4 * dpr, H - b - 4 * dpr));
    return { l, t: 4 * dpr, side, cell: side / 256 };
  }

  let pairsImg = null; // { key, canvas } the 256 × 256 picture of the counts
  function drawPairs(F) {
    const r = F.pairs.done ? F.pairs.result : null;
    const hv = hoverOn('st-pairs');
    once('st-pairs', `${F.a}|${F.b}|${params().pairLag}|${r ? 1 : F.pairs.progress.toFixed(2)}|${hv?.x ?? -1}|${hv?.y ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!r) return;
      const th = theme().rgb;
      const G = pairsGeom(W, H, dpr);
      const ikey = `${F.a}|${F.b}|${r.lag}|${r.total}`;
      if (pairsImg?.key !== ikey || pairsImg.data !== data) {
        const oc = document.createElement('canvas');
        oc.width = 256;
        oc.height = 256;
        const og = oc.getContext('2d');
        const img = og.createImageData(256, 256);
        const ramp = heatRamp();
        const lm = Math.log(1 + r.max);
        for (let i = 0; i < 65536; i++) {
          const cnt = r.counts[i];
          const rgb = cnt ? rampColor(ramp, lm ? Math.log(1 + cnt) / lm : 0) : th.bg;
          img.data[i * 4] = rgb[0];
          img.data[i * 4 + 1] = rgb[1];
          img.data[i * 4 + 2] = rgb[2];
          img.data[i * 4 + 3] = 255;
        }
        og.putImageData(img, 0, 0);
        pairsImg = { key: ikey, data, canvas: oc };
      }
      g.imageSmoothingEnabled = false;
      g.drawImage(pairsImg.canvas, G.l, G.t, G.side, G.side);
      g.strokeStyle = css(th.waveCenter);
      g.strokeRect(G.l - 0.5, G.t - 0.5, G.side + 1, G.side + 1);
      g.fillStyle = css(th.muted);
      for (const v of [0, 0x40, 0x80, 0xc0, 0xff]) {
        g.textAlign = 'right';
        g.fillText(hb(v), G.l - 3 * dpr, G.t + (v + 0.5) * G.cell + 4 * dpr);
        g.textAlign = v === 0 ? 'left' : v === 0xff ? 'right' : 'center';
        g.fillText(hb(v), G.l + (v + (v === 0xff ? 1 : v ? 0.5 : 0)) * G.cell, G.t + G.side + 13 * dpr);
      }
      if (hv) {
        const x = Math.floor((hv.x - G.l) / G.cell);
        const y = Math.floor((hv.y - G.t) / G.cell);
        if (x >= 0 && x < 256 && y >= 0 && y < 256) {
          g.strokeStyle = css(th.playhead);
          g.strokeRect(G.l + x * G.cell - 1.5 * dpr, G.t + y * G.cell - 1.5 * dpr, G.cell + 3 * dpr, G.cell + 3 * dpr);
        }
      }
    });
    let t = '';
    if (!r) t = `Counting pairs… ${Math.round(F.pairs.progress * 100)} %`;
    else {
      t = `Rows: a byte; columns: the byte ${r.lag === 1 ? 'after it' : `${r.lag} bytes further on`}; light: common (log scale). The next byte given this one: ${r.cond.toFixed(3)} bits (random pairs of this count: ${r.random.toFixed(3)}).`;
      if (hv) {
        const cv = canvasOf('st-pairs');
        const G = pairsGeom(cv.width, cv.height, devicePixelRatio || 1);
        const x = Math.floor((hv.x - G.l) / G.cell);
        const y = Math.floor((hv.y - G.t) / G.cell);
        if (x >= 0 && x < 256 && y >= 0 && y < 256) {
          const cnt = r.counts[y * 256 + x];
          t = `<span class="mono">${hb(y)}${esc(chr(y))} → ${hb(x)}${esc(chr(x))}</span>: ${cnt} × (${pct(r.total ? cnt / r.total : 0, 4)} of the pairs)${r.lag === 1 && cnt ? ' — click: find it' : ''}`;
        }
      }
    }
    tip('st-pairs', t);
    const lagIn = root.querySelector('.st-pair-lag');
    if (document.activeElement !== lagIn) lagIn.value = String(params().pairLag);
  }

  // ---- regions (D189) ----

  const KIND_TOKEN = { fill: 'hmFill', text: 'hmText', smooth: 'hmSound', packed: 'hmPacked', structured: 'hmData' };
  const KIND_VAR = { fill: '--hm-fill', text: '--hm-text', smooth: '--hm-sound', packed: '--hm-packed', structured: '--hm-data' };
  const MAX_REGION_ROWS = 300;
  const REGION_DEFLATE = 1 << 20; // bytes of a region deflated at most (its start)

  function deflateRegions(F, R) {
    const key = `r|${F.a}|${F.b}|${R.blk}|${R.regions.length}`;
    let e = defl.get(key);
    if (e) return e;
    e = { v: new Float32Array(R.regions.length).fill(NaN), count: 0 };
    defl.set(key, e);
    const d = data;
    (async () => {
      let last = performance.now();
      for (let i = 0; i < Math.min(R.regions.length, MAX_REGION_ROWS); i++) {
        if (defl.get(key) !== e || d !== data) return;
        const r = R.regions[i];
        const slice = d.subarray(r.start, Math.min(r.end, r.start + REGION_DEFLATE));
        const s = await deflatedSize(slice);
        if (s === null) return;
        e.v[i] = s / slice.length;
        e.count = i + 1;
        if (performance.now() - last > 150) { last = performance.now(); ctx?.requestRender(); }
      }
      ctx?.requestRender();
    })();
    return e;
  }

  function regionAt(R, off) {
    return R.regions.find((r) => off >= r.start && off < r.end) ?? null;
  }

  function drawRegions(F) {
    const R = F.regions.done ? F.regions.result : null;
    const rd = R ? deflateRegions(F, R) : null;
    const hv = hoverOn('st-regions');
    once('st-regions', `${F.a}|${F.b}|${R ? R.regions.length : F.regions.progress.toFixed(2)}|${state.offset}|${hv?.x ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!R) return;
      const th = theme();
      const G = seriesGeom(W, dpr);
      for (const r of R.regions) {
        const x0 = G.l + ((r.start - F.a) / F.n) * G.pw;
        const x1 = G.l + ((r.end - F.a) / F.n) * G.pw;
        g.fillStyle = css(th.rgb[KIND_TOKEN[r.kind]]);
        g.fillRect(Math.floor(x0), 2 * dpr, Math.max(1, Math.ceil(x1) - Math.floor(x0)), H - 4 * dpr);
      }
      if (state.offset >= F.a && state.offset < F.b) {
        g.strokeStyle = css(th.rgb.playhead);
        g.lineWidth = 1;
        vline(g, G.l + ((state.offset - F.a) / F.n) * G.pw, 0, H);
      }
      if (hv && hv.x >= G.l && hv.x < G.l + G.pw) {
        const r = regionAt(R, F.a + ((hv.x - G.l) / G.pw) * F.n);
        if (r) {
          g.strokeStyle = css(th.rgb.playhead);
          g.lineWidth = 2 * dpr;
          const x0 = G.l + ((r.start - F.a) / F.n) * G.pw;
          const x1 = G.l + ((r.end - F.a) / F.n) * G.pw;
          g.strokeRect(x0 + dpr, dpr, Math.max(2, x1 - x0 - 2 * dpr), H - 2 * dpr);
        }
      }
    });
    let t = '';
    if (!R) t = `Cutting into regions… ${Math.round(F.regions.progress * 100)} %`;
    else {
      const legend = REGION_KINDS.map((k) => `<span class="st-chip"><i style="background:var(${KIND_VAR[k]})"></i>${esc(REGION_LABELS[k])}</span>`).join(' ');
      t = `${legend} <span>— blocks of ${size(R.blk)}, merged. Click: go there.</span>`;
      if (hv) {
        const dpr = devicePixelRatio || 1;
        const G = seriesGeom(canvasOf('st-regions').width, dpr);
        const r = regionAt(R, F.a + ((hv.x - G.l) / G.pw) * F.n);
        if (r) t = `<span class="mono">${hex(r.start)}–${hex(r.end - 1)}</span> · ${size(r.end - r.start)} · ${esc(REGION_LABELS[r.kind])} · entropy ${r.entropy.toFixed(2)}`;
      }
    }
    tip('st-regions', t);
    const el = root.querySelector('.st-reg-body');
    let html = '';
    if (R) {
      const rows = R.regions.slice(0, MAX_REGION_ROWS).map((r, i) => `<tr${state.offset >= r.start && state.offset < r.end ? ' class="pos"' : ''}>
        <td><span class="st-chip"><i style="background:var(${KIND_VAR[r.kind]})"></i>${esc(REGION_LABELS[r.kind])}</span></td>
        <td class="mono">${hex(r.start)}</td><td class="mono">${hex(r.end - 1)}</td><td class="mono num">${size(r.end - r.start)}</td>
        <td class="mono num">${r.entropy.toFixed(2)}</td><td class="mono num">${Number.isFinite(rd.v[i]) ? pct(rd.v[i]) : '…'}</td>
        <td class="st-acts"><button type="button" data-go="${r.start}" title="Set the position to its start">Go</button><button type="button" data-span="${r.start},${r.end}" title="Select it and measure only it">Measure</button></td></tr>`).join('');
      html = `<div class="st-scroll"><table class="st-nums st-reg-table"><thead><tr><th>Kind</th><th>From</th><th>To</th><th class="num">Size</th><th class="num">Entropy</th><th class="num" title="Deflate of its first ${size(REGION_DEFLATE)}">Deflate</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        ${R.regions.length > MAX_REGION_ROWS ? `<p class="note muted">The first ${MAX_REGION_ROWS} of ${R.regions.length} regions.</p>` : ''}`;
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- words and columns (D189) ----

  function drawColumns(F) {
    const r = F.cols.done ? F.cols.result : null;
    const el = root.querySelector('.st-cols-body');
    let html;
    if (!r) html = `<p class="note muted">Counting columns… ${Math.round(F.cols.progress * 100)} %</p>`;
    else {
      const ramp = entRamp();
      const th = theme().rgb;
      const rowsHtml = r.widths.map((c) => {
        let lo = 0;
        for (let k = 1; k < c.w; k++) if (c.ent[k] < c.ent[lo]) lo = k;
        const cells = c.ent.map((e, k) => {
          const f = e / 8;
          const ink = f > 0.62 ? th.bg : th.text;
          return `<span class="st-cell${k === lo && c.w <= 16 ? ' st-cell-lo' : ''}" style="background:${css(rampColor(ramp, f))};color:${css(ink)}" title="offset ${k} of ${c.w}: ${e.toFixed(3)} bits">${c.w <= 16 ? e.toFixed(1) : ''}</span>`;
        }).join('');
        const tag = c.w === F.per ? ' <span class="muted">period</span>' : c.w === params().colW && ![2, 4, 8, 16].includes(c.w) ? ' <span class="muted">yours</span>' : '';
        return `<div class="st-colrow"><span class="st-colw-l mono">${c.w}${tag}</span><span class="st-cells">${cells}</span></div>`;
      }).join('');
      html = `<p class="note">${esc(r.guess.text)}</p>${rowsHtml}
        <p class="note muted">The entropy of each offset in rows of 2, 4, 8, 16 bytes (and of the strongest period), counted from offset 0 of the data${F.skip ? ', without the fill' : ''}; the outlined cell changes least. Dark: few values; yellow: all.</p>`;
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
    const wIn = root.querySelector('.st-colw');
    if (document.activeElement !== wIn) wIn.value = params().colW ? String(params().colW) : '';
  }

  // ---- constants (D189) ----

  const MAX_CRYPTO_ROWS = 500;
  function drawCrypto(F) {
    const r = F.crypto.done ? F.crypto.result : null;
    const el = root.querySelector('.st-crypto-body');
    let html;
    if (!r) html = `<p class="note muted">Searching… ${Math.round(F.crypto.progress * 100)} %</p>`;
    else if (!r.length) html = '<p class="note muted">None of the known tables and constants: AES, DES, Blowfish, SHA-1 / 2 / 3, MD5, RIPEMD-160, TEA, CRC-8 / 16 / 32 tables, inflate tables, Base64 alphabets, ChaCha / Salsa20.</p>';
    else {
      const strong = r.filter((h) => !h.weak).length;
      const rows = r.slice(0, MAX_CRYPTO_ROWS).map((h) => `<tr class="${h.weak ? 'muted' : ''}"${h.note ? ` title="${esc(h.note)}"` : ''}>
        <td class="mono">${hex(h.off)}</td><td><b>${esc(h.algo)}</b>${h.weak ? ' ?' : ''}</td><td>${esc(h.what)}</td><td class="mono">${esc(h.form)}</td>
        <td class="mono num">${h.len}${h.full ? '' : ' (part)'}</td>
        <td class="st-acts"><button type="button" data-sel="${h.off},${h.off + h.len}" title="Select it">Select</button><button type="button" data-hex="${h.off},${h.off + h.len}" title="Select it and open the Hex page">Hex</button></td></tr>`).join('');
      html = `<p class="note muted">${strong} found${r.length > strong ? `, ${r.length - strong} weak (gray: one constant, or MD5's values that are also the hex digits 0123…EF)` : ''}. Tables as bytes and as 16 / 32 / 64-bit words of either byte order; constants as 32-bit words near each other.</p>
        <div class="st-scroll"><table class="st-nums"><thead><tr><th>Offset</th><th>Algorithm</th><th>What</th><th>Form</th><th class="num">Bytes</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- randomness tests (D190) ----

  function drawNist(F) {
    const r = F.nist.done ? F.nist.result : null;
    const el = root.querySelector('.st-nist-body');
    let html;
    if (!r) html = `<p class="note muted">Testing… ${Math.round(F.nist.progress * 100)} %</p>`;
    else {
      const run = r.results.filter((x) => x.p !== null);
      const passed = run.filter((x) => x.p >= NIST_ALPHA).length;
      const rows = r.results.map((x) => {
        const ok = x.p !== null && x.p >= NIST_ALPHA;
        const pv = x.p === null ? '—' : x.p < 1e-6 ? '< 1e-6' : x.p.toFixed(6);
        return `<tr title="${esc(x.what)}"><td><span class="st-term">${esc(x.name)}</span></td><td class="mono num st-nowrap">${pv}</td>
          <td class="${x.p === null ? 'muted' : ok ? 'st-pass' : 'st-fail'}">${x.p === null ? 'not run' : ok ? '✓ pass' : '✗ fail'}</td><td class="muted">${esc(x.note)}</td></tr>`;
      }).join('');
      const sum = passed === run.length ? 'passes all of them, as random data does' : passed === 0 ? 'fails all of them: not random (code, text, tables, structure)' : `passes ${passed} of ${run.length}`;
      html = `<p class="note">The bits ${F.n > NIST_MAX_BYTES ? `of the first ${size(NIST_MAX_BYTES)} ` : ''}(${r.bits} bits, the high bit of each byte first${F.skip ? ', without the fill' : ''}) ${sum}.</p>
        <table class="st-nums"><thead><tr><th>Test</th><th class="num st-nowrap">p-value</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <p class="note muted">A test passes with p ≥ ${NIST_ALPHA}: random data fails one in a hundred by chance. Encryption and good random generators pass; packed data mostly passes but its headers and dictionaries may not; anything else fails. The spectral test runs on the largest power of two of the bits.</p>`;
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- self-similarity and copies (D190) ----

  function selfGeom(W, H, dpr) {
    const l = 4 * dpr;
    const side = Math.max(1, Math.min(W - 2 * l, H - 2 * l));
    return { l, t: 4 * dpr, side };
  }
  let selfImg = null;
  function drawSelf(F) {
    const r = F.self.done ? F.self.result : null;
    const hv = hoverOn('st-self');
    once('st-self', `${F.a}|${F.b}|${r ? r.count : F.self.progress.toFixed(2)}|${hv?.x ?? -1}|${hv?.y ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!r || !r.count) return;
      const th = theme().rgb;
      const G = selfGeom(W, H, dpr);
      const key = `${F.a}|${F.b}|${r.count}`;
      if (selfImg?.key !== key || selfImg.data !== data) {
        const oc = document.createElement('canvas');
        oc.width = r.count;
        oc.height = r.count;
        const og = oc.getContext('2d');
        const img = og.createImageData(r.count, r.count);
        const ramp = simRamp();
        for (let i = 0; i < r.count; i++) {
          for (let j = 0; j < r.count; j++) {
            const v = r.sim[i * r.count + j];
            const rgb = r.fill[i] || r.fill[j] ? th.nodataB : v > 0 ? rampColor(ramp, v) : th.bg;
            const o = (i * r.count + j) * 4;
            img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
          }
        }
        og.putImageData(img, 0, 0);
        selfImg = { key, data, canvas: oc };
      }
      g.imageSmoothingEnabled = false;
      g.drawImage(selfImg.canvas, G.l, G.t, G.side, G.side);
      if (hv) {
        const cell = G.side / r.count;
        const i = Math.floor((hv.y - G.t) / cell);
        const j = Math.floor((hv.x - G.l) / cell);
        if (i >= 0 && j >= 0 && i < r.count && j < r.count) {
          g.strokeStyle = css(th.playhead);
          g.strokeRect(G.l + j * cell - 1.5 * dpr, G.t + i * cell - 1.5 * dpr, cell + 3 * dpr, cell + 3 * dpr);
        }
      }
    });
    let t = '';
    if (!r) t = `Hashing blocks… ${Math.round(F.self.progress * 100)} %`;
    else if (!r.count) t = 'Too few bytes.';
    else {
      t = `${r.count} blocks of ${size(r.blk)}, each against each: the share of 8-byte sequences they have in common (light: much; gray: fill). Lines off the diagonal are copies. Click: go to the column's block.`;
      if (hv) {
        const cv = canvasOf('st-self');
        const G = selfGeom(cv.width, cv.height, devicePixelRatio || 1);
        const cell = G.side / r.count;
        const i = Math.floor((hv.y - G.t) / cell);
        const j = Math.floor((hv.x - G.l) / cell);
        if (i >= 0 && j >= 0 && i < r.count && j < r.count) {
          const bi = F.a + i * r.blk;
          const bj = F.a + j * r.blk;
          t = `<span class="mono">${hex(bi)}</span> and <span class="mono">${hex(bj)}</span> (${size(r.blk)} each): ${r.fill[i] || r.fill[j] ? 'fill' : `${pct(r.sim[i * r.count + j], 0)} of their sequences in common`}`;
        }
      }
    }
    tip('st-self', t);
    const reps = F.reps.done ? F.reps.result : null;
    const el = root.querySelector('.st-copies-body');
    let html;
    if (!reps) html = `<p class="note muted">Looking for copies… ${Math.round(F.reps.progress * 100)} %</p>`;
    else if (!reps.length) html = `<p class="note muted">No part of ${size(repeatMin(F.n))} or more occurs twice (fill aside).</p>`;
    else {
      const rows = reps.slice(0, 50).map((c) => `<tr><td class="mono">${hex(c.src)}–${hex(c.src + c.len - 1)}</td><td class="mono">${hex(c.dst)}</td><td class="mono num">${size(c.len)}</td>
        <td class="st-acts"><button type="button" data-sel="${c.src},${c.src + c.len}" title="Select the original">Original</button><button type="button" data-sel="${c.dst},${c.dst + c.len}" title="Select the copy">Copy</button></td></tr>`).join('');
      html = `<h4>Copies</h4><p class="note muted">Parts of ${size(repeatMin(F.n))} or more that occur again, exactly, at any offset${reps.length > 50 ? ` (the longest 50 of ${reps.length})` : ''}.</p>
        <div class="st-scroll"><table class="st-nums"><thead><tr><th>Part</th><th>Again at</th><th class="num">Size</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- like the selection (D190) ----

  function drawLike(F) {
    const body = root.querySelector('.st-like-body');
    const list = root.querySelector('.st-like-list');
    const plot = root.querySelector('.st-like');
    plot.hidden = !F.like;
    plot.nextElementSibling.hidden = !F.like;
    if (!F.like) {
      const html = '<p class="note muted">Select an example on the Hex or Text page — a block you know: code, a tile set, text, a packed stream — and this card finds the blocks of the whole data most like it (the spread of their byte values and of the differences of neighbors), and says how unlike the rest of the data the selection is.</p>';
      if (body.dataset.html !== html) { body.innerHTML = html; body.dataset.html = html; list.innerHTML = ''; list.dataset.html = ''; }
      return;
    }
    const r = F.like.done ? F.like.result : null;
    const [e0, e1] = F.ex;
    let html;
    if (!r) html = `<p class="note muted">Comparing… ${Math.round(F.like.progress * 100)} %</p>`;
    else {
      const vr = r.vsRest;
      const p = vr ? (vr.chi2.p < 1e-4 ? '< 0.0001' : vr.chi2.p.toFixed(4)) : '';
      html = `<p class="note">The example <span class="mono">${hex(e0)}–${hex(e1 - 1)}</span> (${size(e1 - e0)})${vr ? `, against the rest of the data: JS divergence ${vr.js.toFixed(3)} (0: the same spread of byte values, 1: nothing in common), two-sample χ² p ${p}${vr.js < 0.05 ? ' — like most of the data' : vr.js > 0.3 ? ' — unlike most of the data' : ''}` : ''}.
        Blocks of ${size(r.len)} every ${size(r.step)}, lighter: more alike.</p>`;
    }
    if (body.dataset.html !== html) { body.innerHTML = html; body.dataset.html = html; }
    const hv = hoverOn('st-like');
    once('st-like', `${e0}|${e1}|${r ? r.pos.length : F.like.progress.toFixed(2)}|${state.offset}|${hv?.x ?? -1}`, (c) => {
      const { g, W, H, dpr } = prep(c);
      if (!r) return;
      const th = theme().rgb;
      const G = seriesGeom(W, dpr);
      const n = data.length;
      const ramp = simRamp();
      for (let k = 0; k < r.pos.length; k++) {
        const x0 = G.l + (r.pos[k] / n) * G.pw;
        const x1 = G.l + ((r.pos[k] + r.step) / n) * G.pw;
        g.fillStyle = css(rampColor(ramp, Math.max(0, 1 - r.dist[k] * 2)));
        g.fillRect(Math.floor(x0), 2 * dpr, Math.max(1, Math.ceil(x1) - Math.floor(x0)), H - 4 * dpr);
      }
      g.strokeStyle = css(th.accent);
      g.lineWidth = 2 * dpr;
      g.strokeRect(G.l + (e0 / n) * G.pw, dpr, Math.max(2, ((e1 - e0) / n) * G.pw), H - 2 * dpr);
      if (hv && hv.x >= G.l) {
        g.strokeStyle = css(th.playhead);
        g.lineWidth = 1;
        vline(g, hv.x, 0, H);
      }
    });
    let t = '';
    if (r) {
      t = 'The whole data (the example outlined); click: go there.';
      if (hv) {
        const cv = canvasOf('st-like');
        const G = seriesGeom(cv.width, devicePixelRatio || 1);
        const off = ((hv.x - G.l) / G.pw) * data.length;
        const k = Math.max(0, Math.min(r.pos.length - 1, Math.floor(off / r.step)));
        if (r.pos.length) t = `<span class="mono">${hex(r.pos[k])}–${hex(r.pos[k] + r.len - 1)}</span>: distance ${r.dist[k].toFixed(3)}`;
      }
    }
    tip('st-like', t);
    let lh = '';
    if (r && r.best.length) {
      const rows = r.best.map((q) => `<tr><td class="mono">${hex(q.start)}–${hex(q.end - 1)}</td><td class="mono num">${q.dist.toFixed(3)}</td>
        <td class="st-acts"><button type="button" data-go="${q.start}">Go</button><button type="button" data-sel="${q.start},${q.end}" title="Select it (it becomes the example)">Select</button></td></tr>`).join('');
      lh = `<div class="st-scroll"><table class="st-nums"><thead><tr><th>Most alike</th><th class="num" title="Mean Jensen–Shannon divergence of the byte and the delta counts: 0 alike, 1 nothing in common">Distance</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    if (list.dataset.html !== lh) { list.innerHTML = lh; list.dataset.html = lh; }
  }

  // ---- export (D189) ----

  function baseName() {
    const n = state.sources.length === 1 ? state.sources[0].name.replace(/\.[^.]*$/, '') : 'data';
    const [a, b, isSel] = range();
    return isSel ? `${n}_${hex(a)}-${hex(b - 1)}` : n;
  }
  const csvCell = (v) => (typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v));
  const csvOf = (head, rows) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

  function exportCsv(kind) {
    const F = frameJobs();
    let text = null;
    if (kind === 'hist' && F.sum.done) {
      const s = F.sum.result;
      text = csvOf(['value', 'count', 'share'], [...s.hist].map((c, v) => [hex(v, 2), c, (c / Math.max(1, s.n)).toFixed(6)]));
    } else if (kind === 'pairs' && F.pairs.done) {
      const r = F.pairs.result;
      const rows = [];
      for (let i = 0; i < 65536; i++) if (r.counts[i]) rows.push([hex(i >> 8, 2), hex(i & 255, 2), r.counts[i]]);
      text = csvOf(['first', `byte_at_lag_${r.lag}`, 'count'], rows);
    } else if (kind === 'series' && F.ser.done) {
      const s = F.ser.result;
      const ds = deflateSeries(F.a, F.b, F.w);
      const near = (p) => {
        let best = -1;
        for (let j = 0; j < ds.count; j++) if (best < 0 || Math.abs(ds.pos[j] - p) < Math.abs(ds.pos[best] - p)) best = j;
        return best >= 0 && Number.isFinite(ds.v[best]) ? ds.v[best].toFixed(4) : '';
      };
      text = csvOf(['offset', 'window', 'entropy', 'delta_entropy', 'mean', 'deflate_nearest'], Array.from(s.pos, (p, k) => [hex(p), s.win, s.ent[k].toFixed(4), s.dent[k].toFixed(4), s.mean[k].toFixed(2), near(p)]));
    } else if (kind === 'lags' && F.lags.done) {
      const r = F.lags.result;
      text = csvOf(['lag', r.measure === 'eq' ? 'equal_bytes' : 'bits_differ', 'independent'], Array.from({ length: r.maxLag }, (_, k) => [k + 1, r.v[k + 1].toFixed(6), r.base.toFixed(6)]));
    } else if (kind === 'regions' && F.regions.done) {
      const R = F.regions.result;
      const rd = deflateRegions(F, R);
      text = csvOf(['start', 'end', 'size', 'kind', 'entropy', 'deflate'], R.regions.map((r, i) => [hex(r.start), hex(r.end - 1), r.end - r.start, r.kind, r.entropy.toFixed(4), Number.isFinite(rd.v[i]) ? rd.v[i].toFixed(4) : '']));
    } else if (kind === 'columns' && F.cols.done) {
      text = csvOf(['width', 'offset', 'entropy'], F.cols.result.widths.flatMap((c) => c.ent.map((e, k) => [c.w, k, e.toFixed(4)])));
    } else if (kind === 'nist' && F.nist.done) {
      text = csvOf(['test', 'p_value', 'pass', 'note'], F.nist.result.results.map((x) => [x.name, x.p === null ? '' : x.p.toFixed(6), x.p === null ? '' : x.p >= NIST_ALPHA ? 'yes' : 'no', x.note]));
    } else if (kind === 'copies' && F.reps.done) {
      text = csvOf(['source', 'copy', 'size'], F.reps.result.map((c) => [hex(c.src), hex(c.dst), c.len]));
    } else if (kind === 'like' && F.like?.done) {
      const r = F.like.result;
      text = csvOf(['offset', 'size', 'distance'], Array.from(r.pos, (p, k) => [hex(p), r.len, r.dist[k].toFixed(5)]));
    } else if (kind === 'crypto' && F.crypto.done) {
      text = csvOf(['offset', 'bytes', 'algorithm', 'what', 'form', 'whole', 'weak'], F.crypto.result.map((h) => [hex(h.off), h.len, h.algo, h.what, h.form, h.full ? 'yes' : 'no', h.weak ? 'yes' : 'no']));
    }
    if (text === null) { ctx.showMessage('Not computed yet', true); return; }
    download(new Blob([text], { type: 'text/csv' }), `${baseName()}_stats_${kind}.csv`);
  }

  function exportPng(plot) {
    const c = canvasOf(plot);
    c.toBlob((b) => b && download(b, `${baseName()}_stats_${plot.replace('st-', '')}.png`), 'image/png');
  }

  /** What the page found, as Markdown (Copy report) or as an object (JSON). */
  function report(F, asJson) {
    const S = summaryOf(F);
    if (!S) return null;
    const [a, b, isSel] = range();
    const name = state.sources.length ? state.sources.map((s) => s.name).join(', ') : 'data';
    const scope = `${isSel ? 'selection' : 'whole data'} ${hex(a)}–${hex(b - 1)} (${b - a} bytes)${F.skip ? `, ${F.fi.bytes} bytes of fill skipped` : ''}`;
    const cols = F.cols.done ? F.cols.result : null;
    const R = F.regions.done ? F.regions.result : null;
    const rd = R ? deflateRegions(F, R) : null;
    const cr = F.crypto.done ? F.crypto.result : null;
    const lg = F.lags.done ? F.lags.result : null;
    if (asJson) {
      const s = S.s;
      return {
        tool: 'romtopsy', page: 'stats', files: state.sources.map((x) => ({ name: x.name, size: x.size })), range: { start: a, end: b, selection: isSel },
        fill: { skipped: F.skip, bytes: F.fi.bytes, runs: F.fi.runs },
        verdict: { kind: S.v.kind, text: S.v.text, why: S.v.why, mix: S.v.mix || undefined },
        summary: Object.fromEntries(S.rows.map((r) => [r.label, r.value])),
        values: { n: s.n, unique: s.unique, entropy: s.entropy, chi2: s.chi2, chiP: s.chiP, mean: s.mean, sd: s.sd, serial: s.serial, pi: s.pi, ioc: s.ioc,
          deltaEntropy: s.deltaEntropy, condEntropy: s.condEntropy, dfaAlpha: s.dfa?.alpha ?? null, bits: s.bits, random: s.random, histogram: [...s.hist] },
        words: cols ? { guess: cols.guess, widths: cols.widths.map((c) => ({ w: c.w, entropy: c.ent })) } : null,
        regions: R ? R.regions.map((r, i) => ({ ...r, deflate: Number.isFinite(rd.v[i]) ? rd.v[i] : null })) : null,
        constants: cr,
        periods: lg ? { measure: lg.measure, maxLag: lg.maxLag, independent: lg.base, peaks: lg.peaks.map((p) => ({ lag: p.lag, value: lg.v[p.lag] })) } : null,
        randomness: F.nist.done ? F.nist.result : null,
        copies: F.reps.done ? F.reps.result : null,
        likeSelection: F.like?.done ? { example: F.ex, vsRest: F.like.result.vsRest ? { js: F.like.result.vsRest.js, chi2: F.like.result.vsRest.chi2 } : null, best: F.like.result.best } : null,
      };
    }
    const md = (t) => String(t).replace(/\|/g, '\\|');
    const out = [`# ${md(name)} — romtopsy Stats`, '', `Measured: ${scope}.`, '', `**${md(S.v.text)}** — ${md(S.v.why)}`];
    if (S.v.mix) out.push('', md(S.v.mix));
    out.push('', '| Measure | This data | Random bytes |', '|---|---|---|', ...S.rows.map((r) => `| ${md(r.label)} | ${md(r.value)} | ${md(r.rnd)} |`));
    if (cols) {
      out.push('', '## Words and columns', '', md(cols.guess.text), '');
      for (const c of cols.widths.filter((x) => x.w <= 16)) out.push(`- ${c.w}: ${c.ent.map((e) => e.toFixed(2)).join(' ')}`);
    }
    if (R) {
      out.push('', '## Regions', '', '| From | To | Size | Kind | Entropy | Deflate |', '|---|---|---:|---|---:|---:|');
      R.regions.slice(0, MAX_REGION_ROWS).forEach((r, i) => out.push(`| ${hex(r.start)} | ${hex(r.end - 1)} | ${size(r.end - r.start)} | ${REGION_LABELS[r.kind]} | ${r.entropy.toFixed(2)} | ${Number.isFinite(rd.v[i]) ? pct(rd.v[i]) : ''} |`));
    }
    if (cr) {
      out.push('', '## Constants', '');
      if (!cr.length) out.push('None of the known tables and constants.');
      else {
        out.push('| Offset | Algorithm | What | Form | Bytes |', '|---|---|---|---|---:|');
        for (const h of cr.slice(0, MAX_CRYPTO_ROWS)) out.push(`| ${hex(h.off)} | ${md(h.algo)}${h.weak ? ' (weak)' : ''} | ${md(h.what)} | ${md(h.form)} | ${h.len}${h.full ? '' : ' (part)'} |`);
      }
    }
    if (lg) {
      out.push('', '## Periodicity', '', lg.peaks.length
        ? `Lags up to ${lg.maxLag} (${lg.measure === 'eq' ? 'equal bytes' : 'bits that differ'}; independent bytes: ${pct(lg.base, 2)}): ${lg.peaks.map((p) => `${p.lag} (${pct(lg.v[p.lag], 2)})`).join(', ')}.`
        : `No period up to lag ${lg.maxLag}.`);
    }
    if (F.nist.done) {
      const r = F.nist.result;
      out.push('', `## Randomness tests (NIST SP 800-22, ${r.bits} bits)`, '', '| Test | p-value | Result |', '|---|---:|---|');
      for (const x of r.results) out.push(`| ${x.name} | ${x.p === null ? '—' : x.p.toFixed(6)} | ${x.p === null ? 'not run' : x.p >= NIST_ALPHA ? 'pass' : 'fail'} |`);
    }
    if (F.reps.done) {
      out.push('', '## Copies', '');
      if (!F.reps.result.length) out.push(`No part of ${size(repeatMin(F.n))} or more occurs twice.`);
      else {
        out.push('| Part | Again at | Size |', '|---|---|---:|');
        for (const c of F.reps.result.slice(0, 50)) out.push(`| ${hex(c.src)}–${hex(c.src + c.len - 1)} | ${hex(c.dst)} | ${size(c.len)} |`);
      }
    }
    if (F.like?.done) {
      const r = F.like.result;
      out.push('', `## Like the selection ${hex(F.ex[0])}–${hex(F.ex[1] - 1)}`, '');
      if (r.vsRest) out.push(`Against the rest: JS divergence ${r.vsRest.js.toFixed(3)}, two-sample χ² p ${r.vsRest.chi2.p.toExponential(2)}.`, '');
      out.push('| Block | Distance |', '|---|---:|', ...r.best.map((q) => `| ${hex(q.start)}–${hex(q.end - 1)} | ${q.dist.toFixed(3)} |`));
    }
    return `${out.join('\n')}\n`;
  }

  async function copyReport() {
    const text = report(frameJobs(), false);
    if (!text) { ctx.showMessage('Not computed yet', true); return; }
    try {
      await navigator.clipboard.writeText(text);
      ctx.showMessage('Report copied (Markdown)', false);
    } catch {
      download(new Blob([text], { type: 'text/markdown' }), `${baseName()}_stats.md`);
      ctx.showMessage('The clipboard is not available here: the report is saved as a file', false);
    }
  }
  function saveJson() {
    const o = report(frameJobs(), true);
    if (!o) { ctx.showMessage('Not computed yet', true); return; }
    download(new Blob([JSON.stringify(o, null, 1)], { type: 'application/json' }), `${baseName()}_stats.json`);
  }

  // ---- the open files ----

  function drawFiles() {
    const card = root.querySelector('.st-files');
    const srcs = ctx.sourceBytes();
    const show = srcs.length >= 2;
    card.hidden = !show;
    if (!show) { filesState = null; return; }
    const list = srcs.slice(0, MAX_FILES);
    const names = state.sources.slice(0, MAX_FILES).map((s) => s.name);
    const key = names.join('\u0000') + list.map((b) => b.length).join(',');
    if (filesState?.key !== key || filesState.list.some((b, i) => b !== list[i])) {
      const pairs = [];
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) pairs.push([i, j]);
      const fs = { key, list, pairs, eq: [], bits: [], ncd: new Map() };
      fs.job = job(function* cmp() {
        for (const [pi, [i, j]] of pairs.entries()) {
          const x = list[i];
          const y = list[j];
          const m = Math.min(x.length, y.length);
          let eq = 0;
          let bits = 0;
          for (let s = 0; s < m; s += 1 << 16) {
            const e = Math.min(m, s + (1 << 16));
            for (let k = s; k < e; k++) { const d = x[k] ^ y[k]; if (!d) eq++; else bits += POP[d]; }
            yield (pi + e / Math.max(1, m)) / pairs.length;
          }
          fs.eq[pi] = m ? eq / m : 0;
          fs.bits[pi] = m ? bits / (8 * m) : 0;
        }
        return true;
      });
      filesState = fs;
      (async () => {
        for (const [pi, [i, j]] of pairs.entries()) {
          if (filesState !== fs) return;
          fs.ncd.set(pi, await ncdSlices(list[i], list[j]));
          ctx.requestRender();
        }
      })();
    }
    const fs = filesState;
    if (!fs.job.done) active.push(fs.job);
    const rows = fs.pairs.map(([i, j], pi) => {
      const m = Math.min(fs.list[i].length, fs.list[j].length);
      const nc = fs.ncd.get(pi);
      return `<tr><td>${esc(names[i])}</td><td>${esc(names[j])}</td><td class="mono">${nc === undefined ? '…' : nc === null ? '—' : nc.toFixed(3)}</td>
        <td class="mono">${fs.eq[pi] === undefined ? '…' : pct(fs.eq[pi], 2)}</td><td class="mono">${fs.bits[pi] === undefined ? '…' : pct(fs.bits[pi], 2)}</td><td class="mono muted">${size(m)}</td></tr>`;
    }).join('');
    const html = `<table class="st-nums st-files-table"><thead><tr><th>File</th><th>File</th><th title="Normalized compression distance (deflate): about 0 when one holds the other, about 1 when they share nothing. Measured on 16 KB slices at the same places, as deflate looks back only 32 KB">NCD</th><th title="Bytes equal at the same offset">Bytes equal</th><th title="Hamming distance: the share of bits that differ at the same offset; 50 % for unrelated random data">Bits differ</th><th>Compared</th></tr></thead><tbody>${rows}</tbody></table>
      ${srcs.length > MAX_FILES ? `<p class="note muted">The first ${MAX_FILES} files only.</p>` : ''}`;
    const el = root.querySelector('.st-files-body');
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // ---- toolbar ----

  function drawToolbar(F) {
    const p = params();
    const sel = state.selection;
    for (const b of root.querySelectorAll('[data-scope]')) {
      b.classList.toggle('on', b.dataset.scope === p.scope);
      if (b.dataset.scope === 'selection') b.disabled = !sel || sel.end - sel.start < 2;
    }
    const [a, b, isSel] = range();
    root.querySelector('.st-range').textContent = data.length
      ? `${isSel ? 'selection' : p.scope === 'selection' ? 'no selection: the whole data' : 'whole data'} · ${hex(a)}–${hex(b - 1)} · ${size(b - a)}${F?.skip ? ` · ${size(F.fi.bytes)} of fill skipped` : ''}` : '';
    const fillBox = root.querySelector('.st-fill');
    fillBox.checked = !!F?.skip;
    fillBox.disabled = !F?.fi.bytes;
    root.querySelector('.st-fill-l').classList.toggle('muted', !F?.fi.bytes);
    const busy = active.filter((j) => !j.done).length;
    root.querySelector('.st-busy').textContent = busy && F ? `computing (${busy} left)…` : '';
    for (const b2 of root.querySelectorAll('[data-hlog]')) b2.classList.toggle('on', (b2.dataset.hlog === '1') === p.histLog);
    for (const b2 of root.querySelectorAll('[data-hmode]')) b2.classList.toggle('on', b2.dataset.hmode === p.histMode);
    for (const b2 of root.querySelectorAll('[data-measure]')) b2.classList.toggle('on', b2.dataset.measure === p.measure);
    const ml = root.querySelector('.st-maxlag');
    if (ml.value !== String(p.maxLag)) ml.value = String(p.maxLag);
    root.querySelector('.st-grid').hidden = !data.length;
    root.querySelector('.empty-note').hidden = !!data.length;
  }

  // ---- mouse ----

  function onMove(plot) {
    return (e) => {
      const c = e.currentTarget;
      const r = c.getBoundingClientRect();
      const dpr = c.width / Math.max(1, r.width);
      hover = { plot, x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
      ctx.requestRender();
    };
  }
  function onLeave() { hover = null; ctx.requestRender(); }

  function clickOffset(plot, e) {
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    const x = (e.clientX - r.left) * (c.width / Math.max(1, r.width));
    const [a, b] = range();
    const G = plot === 'st-scales' ? scalesGeom(c.width, c.height, dpr, 1) : seriesGeom(c.width, dpr);
    const f = (x - G.l) / G.pw;
    if (f < 0 || f > 1) return null;
    return Math.min(b - 1, a + Math.floor(f * (b - a)));
  }

  /** Export buttons at the right of a card's heading. */
  function exp({ png, csv, report: rep }) {
    return `<span class="st-exp">${rep ? '<button type="button" data-report="md" title="Copy what the page found as Markdown: the summary, words, regions, constants, periods">Copy report</button><button type="button" data-report="json" title="Save what the page found as JSON">JSON</button>' : ''}${png ? `<button type="button" data-png="${png}" title="Save the plot as a PNG image">PNG</button>` : ''}${csv ? `<button type="button" data-csv="${csv}" title="Save the values as CSV">CSV</button>` : ''}</span>`;
  }

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="hm-mode st-scope"><button type="button" data-scope="whole" title="Measure the whole data">Whole data</button><button type="button" data-scope="selection" title="Measure the selection (select bytes on the Hex or Text page)">Selection</button></span>
        <label class="st-fill-l" title="Leave runs of one byte value of ${FILL_RUN} bytes or more (erased flash, padding) out of the summary, the histogram, the byte pairs and the periodicity. On by itself when fill is more than half of the data."><input type="checkbox" class="st-fill"> Skip fill</label>
        <span class="st-range muted mono"></span>
        <span class="st-busy muted"></span>
      </div>
      <div class="view-body st-body">
        ${EMPTY_NOTE_HTML}
        <div class="st-grid">
          <div class="st-card"><h3>Summary ${exp({ report: true })}</h3><div class="st-sum-body"></div></div>
          <div class="st-card">
            <h3>Byte histogram <span class="seg st-seg"><button type="button" data-hmode="bytes" title="The 256 byte values">Bytes</button><button type="button" data-hmode="nibbles" title="The 16 values of the high and of the low nibble: BCD has no A–F, 4-bit pixels show their palette use">Nibbles</button></span>
              <span class="seg st-seg"><button type="button" data-hlog="0">Linear</button><button type="button" data-hlog="1" title="Log scale: rare values show too">Log</button></span>${exp({ png: 'st-hist', csv: 'hist' })}</h3>
            <div class="st-plot st-hist" style="height:200px"><canvas></canvas></div><div class="st-tip"></div>
            <h3>Byte pairs <label class="st-h3-ctl" title="Pairs of a byte and the byte this many bytes further on (1: the next one; a record width: the same field of the next record)">lag <input type="number" class="st-pair-lag" min="1" max="65536" value="1"></label>${exp({ png: 'st-pairs', csv: 'pairs' })}</h3>
            <div class="st-plot st-pairs"><canvas></canvas></div><div class="st-tip"></div>
          </div>
          <div class="st-card st-wide">
            <h3>Along the data <label class="st-h3-ctl" title="Bytes a window: a number, 0x…, or with K / M (empty: about 1/256 of the data, 256 B … 64 KB)">window <input type="text" class="st-win" spellcheck="false"></label>${exp({ png: 'st-series', csv: 'series' })}</h3>
            <div class="st-plot st-series" style="height:${STRIPS.length * STRIP_H + AXIS_H}px"><canvas></canvas></div><div class="st-tip"></div>
          </div>
          <div class="st-card st-wide">
            <h3>Regions${exp({ png: 'st-regions', csv: 'regions' })}</h3>
            <div class="st-plot st-regions" style="height:24px"><canvas></canvas></div><div class="st-tip"></div>
            <div class="st-reg-body"></div>
          </div>
          <div class="st-card st-wide">
            <h3>Entropy at many scales${exp({ png: 'st-scales' })}</h3>
            <div class="st-plot st-scales"><canvas></canvas></div><div class="st-tip"></div>
          </div>
          <div class="st-card st-wide">
            <h3>Periodicity
              <label class="st-h3-ctl" title="The longest lag compared">up to <select class="st-maxlag">${STATS_LAGS.map((k) => `<option value="${k}">${k}</option>`).join('')}</select></label>
              <span class="seg st-seg"><button type="button" data-measure="eq" title="The share of bytes equal to the byte k further on (a peak at a period)">Equal bytes</button><button type="button" data-measure="bits" title="The share of bits that differ from the byte k further on — the Hamming distance (a dip at a period)">Bits differ</button></span>
              ${exp({ png: 'st-lags', csv: 'lags' })}
            </h3>
            <div class="st-plot st-lags" style="height:170px"><canvas></canvas></div><div class="st-tip"></div>
            <div class="st-peaks"></div>
          </div>
          <div class="st-card">
            <h3>Words and columns <label class="st-h3-ctl" title="Also rows of this many bytes (a record width), 2 … 256">width <input type="number" class="st-colw" min="2" max="256" placeholder="—"></label>${exp({ csv: 'columns' })}</h3>
            <div class="st-cols-body"></div>
          </div>
          <div class="st-card">
            <h3>Crypto and algorithm constants${exp({ csv: 'crypto' })}</h3>
            <div class="st-crypto-body"></div>
          </div>
          <div class="st-card">
            <h3>Randomness tests (NIST SP 800-22)${exp({ csv: 'nist' })}</h3>
            <div class="st-nist-body"></div>
          </div>
          <div class="st-card">
            <h3>Self-similarity${exp({ png: 'st-self', csv: 'copies' })}</h3>
            <div class="st-plot st-self"><canvas></canvas></div><div class="st-tip"></div>
            <div class="st-copies-body"></div>
          </div>
          <div class="st-card st-wide">
            <h3>Like the selection${exp({ png: 'st-like', csv: 'like' })}</h3>
            <div class="st-like-body"></div>
            <div class="st-plot st-like" style="height:24px"><canvas></canvas></div><div class="st-tip"></div>
            <div class="st-like-list"></div>
          </div>
          <div class="st-card st-wide st-files" hidden><h3>Open files</h3><p class="note muted">The files as opened (before the Pipeline), two by two.</p><div class="st-files-body"></div></div>
        </div>
      </div>`;
    root.querySelector('.st-scope').addEventListener('click', (e) => {
      const s = e.target.closest('[data-scope]')?.dataset.scope;
      if (s) set({ scope: s });
    });
    root.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-hlog]')) { set({ histLog: t.closest('[data-hlog]').dataset.hlog === '1' }); return; }
      if (t.closest('[data-hmode]')) { set({ histMode: t.closest('[data-hmode]').dataset.hmode }); return; }
      if (t.closest('[data-measure]')) { set({ measure: t.closest('[data-measure]').dataset.measure }); return; }
      if (t.closest('[data-xor]')) { set({ xorK: Number(t.closest('[data-xor]').dataset.xor) }); return; }
      if (t.closest('[data-pairs]')) { set({ pairLag: Number(t.closest('[data-pairs]').dataset.pairs) }); return; }
      if (t.closest('.st-xor-add')) { addXor(); return; }
      const ds = t.closest('button')?.dataset ?? {};
      const span = (v) => v.split(',').map(Number);
      if (ds.report) { if (ds.report === 'md') copyReport(); else saveJson(); return; }
      if (ds.png) { exportPng(ds.png); return; }
      if (ds.csv) { exportCsv(ds.csv); return; }
      if (ds.go) { ctx.dispatch({ type: 'setOffset', offset: Number(ds.go) }); return; }
      if (ds.span) {
        const [s0, e0] = span(ds.span);
        ctx.dispatch({ type: 'setSelection', selection: { start: s0, end: e0 } });
        ctx.dispatch({ type: 'setOffset', offset: s0 });
        set({ scope: 'selection' });
        return;
      }
      if (ds.sel || ds.hex) {
        const [s0, e0] = span(ds.sel || ds.hex);
        ctx.dispatch({ type: 'setSelection', selection: { start: s0, end: e0 } });
        ctx.dispatch({ type: 'setOffset', offset: s0 });
        if (ds.hex) ctx.dispatch({ type: 'setView', view: 'hex' });
      }
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('.st-maxlag')) set({ maxLag: Number(t.value) });
      else if (t.matches('.st-fill')) set({ fill: t.checked ? 'on' : 'off' });
      else if (t.matches('.st-colw')) set({ colW: t.value.trim() ? Math.max(0, Math.min(256, Math.round(Number(t.value)) || 0)) : 0 });
      else if (t.matches('.st-xor-k')) set({ xorK: Math.max(1, Math.min(256, Math.round(Number(t.value)) || 1)) });
      else if (t.matches('.st-plain')) set({ plain: Number(t.value) });
      else if (t.matches('.st-pair-lag')) set({ pairLag: Math.max(1, Math.min(65536, Math.round(Number(t.value)) || 1)) });
    });
    const winIn = root.querySelector('.st-win');
    const applyWin = () => {
      const v = parseSize(winIn.value);
      winIn.classList.toggle('invalid', !Number.isFinite(v));
      if (Number.isFinite(v)) set({ win: Math.min(v, 1 << 24) });
    };
    winIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { applyWin(); winIn.blur(); } });
    winIn.addEventListener('change', applyWin);
    for (const plot of ['st-hist', 'st-series', 'st-regions', 'st-scales', 'st-lags', 'st-pairs', 'st-self', 'st-like']) {
      const c = canvasOf(plot);
      c.addEventListener('mousemove', onMove(plot));
      c.addEventListener('mouseleave', onLeave);
    }
    for (const plot of ['st-series', 'st-regions', 'st-scales']) {
      const c = canvasOf(plot);
      c.addEventListener('click', (e) => { const o = clickOffset(plot, e); if (o !== null) ctx.dispatch({ type: 'setOffset', offset: o }); });
    }
    canvasOf('st-lags').addEventListener('click', (e) => {
      const r = [...jobs.entries()].find(([k]) => k.startsWith('lag|'))?.[1]?.result;
      if (!r) return;
      const c = e.currentTarget;
      const rect = c.getBoundingClientRect();
      const G = lagGeom(c.width, c.height, devicePixelRatio || 1);
      const k = Math.floor((((e.clientX - rect.left) * (c.width / rect.width) - G.l) / G.pw) * r.maxLag) + 1;
      if (k >= 1 && k <= Math.min(256, r.maxLag)) set({ xorK: k });
    });
    canvasOf('st-self').addEventListener('click', () => {
      const r = [...jobs.entries()].find(([k]) => k.startsWith('ss|'))?.[1]?.result;
      if (!r || !r.count || !hover) return;
      const c = canvasOf('st-self');
      const G = selfGeom(c.width, c.height, devicePixelRatio || 1);
      const j = Math.floor((hover.x - G.l) / (G.side / r.count));
      if (j >= 0 && j < r.count) ctx.dispatch({ type: 'setOffset', offset: range()[0] + j * r.blk });
    });
    canvasOf('st-like').addEventListener('click', (e) => {
      const c = e.currentTarget;
      const rect = c.getBoundingClientRect();
      const G = seriesGeom(c.width, devicePixelRatio || 1);
      const f = (((e.clientX - rect.left) * (c.width / rect.width)) - G.l) / G.pw;
      if (f >= 0 && f <= 1) ctx.dispatch({ type: 'setOffset', offset: Math.min(data.length - 1, Math.floor(f * data.length)) });
    });
    canvasOf('st-pairs').addEventListener('click', () => {
      // a pair: find it in the data (Hex search for the two bytes, lag 1 only)
      const r = [...jobs.entries()].find(([k]) => k.startsWith('pairs|'))?.[1]?.result;
      if (!r || r.lag !== 1 || !hover) return;
      const c = canvasOf('st-pairs');
      const G = pairsGeom(c.width, c.height, devicePixelRatio || 1);
      const x = Math.floor((hover.x - G.l) / G.cell);
      const y = Math.floor((hover.y - G.t) / G.cell);
      if (x >= 0 && x < 256 && y >= 0 && y < 256 && r.counts[y * 256 + x]) ctx.findHex?.(`${hb(y)} ${hb(x)}`);
    });
    ro = new ResizeObserver(() => ctx.requestRender());
    ro.observe(root.querySelector('.st-grid'));
    for (const k of Object.keys(drawn)) delete drawn[k];
    container.append(root);
  }

  function addXor() {
    const r = [...jobs.entries()].find(([k]) => k.startsWith('lag|'))?.[1]?.result;
    const k = xorLen(r);
    if (!k) return;
    const F = frameJobs();
    const { key } = xorOf(F.a, F.b, k, params().plain, F.skip ? F.fi.mask : null);
    const spec = state.pipeline;
    ctx.dispatch({ type: 'setPipeline', pipeline: { ...spec, common: [...spec.common, { type: 'xor', on: true, cond: { mask: 0, value: 0 }, key }] } });
    ctx.showMessage(`XOR step added (key ${key.map(hb).join(' ')}): the whole data is XORed with it; turn it off on the Pipeline page`, false);
  }

  function unmount() {
    clearTimeout(timer);
    timer = 0;
    ro?.disconnect();
    ro = null;
    root?.remove();
    root = null;
  }

  function render(s, pipeline) {
    state = s;
    if (data !== pipeline.data) { hover = null; for (const k of Object.keys(drawn)) delete drawn[k]; }
    data = pipeline.data;
    if (!data.length) { active = []; drawToolbar(null); return; }
    const F = frameJobs();
    drawFiles();
    drawToolbar(F);
    drawSummary(F);
    drawHist(F);
    drawPairs(F);
    drawSeries(F);
    drawRegions(F);
    drawScales(F);
    drawLags(F);
    drawColumns(F);
    drawCrypto(F);
    drawNist(F);
    drawSelf(F);
    drawLike(F);
    pump();
  }

  function status() {
    if (!data.length) return 'Stats: open a file';
    return 'Stats: statistics of the whole data or the selection · point at a plot for its values, click to go there';
  }

  function newFiles() { jobs = new Map(); defl = new Map(); jobsFor = null; filesState = null; pairsImg = null; xorCache = null; fillCache = null; selfImg = null; }

  return { id: VIEW_ID, title: 'Stats', mount, unmount, render, status, newFiles };
}
