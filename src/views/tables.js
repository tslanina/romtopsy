// Tables page (D154): the tables the traced code reads with an index (core/analysis/tables.js), on the CPU and
// base of the Disasm page. A list on the left (address, name, type, count, readers, class); the selected table on
// the right: its element type (from the instructions, or the user's: integers, float, fixed point, address,
// offset, lo / hi tables, BCD), its count, a plot of the values, the values, and the instructions that read it.
// The analysis and the search run in slices; their results are shared with the Disasm page.

import { cpuById, pcOf, offOf } from '../core/disasm/index.js';
import { flowJob, labelName, placeName } from '../core/analysis/flow.js';
import { tablesJob, tablesSupported, mapAddress } from '../core/analysis/tables.js';
import { TYPES, FIXED_PRESETS, MAX_STEP, MAX_COLS, AXIS_TYPES, elemSize, strideOf, startOf, defaultSpec, specLabel, readElem, formatValue, rawHex, tableSource, tableC, tableCsv,
  gridRows, gridIndex, axisElems, monotonic, mapHeader } from '../core/tabletypes.js';
import { TABLE_KINDS } from '../core/state.js';
import { tableRecords, guessFields } from '../core/records.js';
import { fitTable } from '../core/analysis/tablefit.js';
import { theme } from './theme.js';
import { EMPTY_NOTE_HTML } from '../ui/empty-note.js';
import { useCpuButton, useCpuClick } from '../ui/use-cpu.js';

const VIEW_ID = 'tables';
const MAX_ROWS = 4096; // values listed (2D: cells of the grid of numbers)
const MAX_GRID = 65536; // D184: values of a 2D table in its heat map / lines (256 × 256)
const MAX_LIST = 3000; // tables listed
const KIND_LABEL = { all: 'all', mine: 'yours', bounded: 'bounded by the code', maps: 'maps', functions: 'functions (sine, root, notes…)', records: 'records', pointers: 'addresses', offsets: 'offsets', text: 'text', periodic: 'periodic',
  ascending: 'ascending', descending: 'descending', constant: 'constant', values: 'other values' };
const SUPPORTED = '6502 / 65C02 / 65C816, Z80 / SM83 / 8080, 68000, ARM / Thumb, AArch64, 6809, x86 (16-bit), SuperH, V810, MIPS, PowerPC, RISC-V, H8, TLCS-900/H and Ford 8061 / 8065 (calibration maps)';

const hex = (n, d = 1) => n.toString(16).toUpperCase().padStart(d, '0');
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
const css = (rgb) => `rgb(${rgb.join(',')})`;
const NEW_COUNT = 16; // elements of a table added at the position without a selection
// D184: types a table can be 2D or have an axis in (numbers)
const SHAPED = new Set([...AXIS_TYPES, 'bcd']);
const HEADERS = [ // the map headers "From header" reads: [id, label, dims, count size]
  ['2-1', 'nx, ny (8-bit), x axis, y axis, values', 2, 1],
  ['2-2', 'nx, ny (16-bit), x axis, y axis, values', 2, 2],
  ['1-1', 'n (8-bit), x axis, values — a curve', 1, 1],
  ['1-2', 'n (16-bit), x axis, values — a curve', 1, 2],
];

/** The heat map ramp (D184): one hue, dark for small values and light for large ones (the dark theme). */
function heatColor(f) {
  const th = theme().rgb;
  const ramp = [th.heat0, th.heat1, th.heat2, th.heat3, th.heat4, th.heat5, th.heat6];
  const x = Math.max(0, Math.min(1, f)) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(x));
  const t = x - i;
  return ramp[i].map((v, k) => Math.round(v + (ramp[i + 1][k] - v) * t));
}
/** The color of row r of n as a line: the same hue, from the step that still stands out on the background. */
const rowColor = (r, n) => heatColor(1 / 6 + (n > 1 ? r / (n - 1) : 1) * (5 / 6));
/** Text on a heat cell: dark on the light end. */
const inkOn = (f) => (f > 0.55 ? theme().rgb.bg : theme().rgb.text);

export function createTablesView() {
  let ctx = null;
  let root = null;
  let state = null;
  let data = new Uint8Array(0);
  let c = null;
  let base = 0;
  let fjob = null;
  let tjob = null;
  let timer = 0;
  let listKey = '';
  let detailKey = '';
  let plotData = null; // { values, spec, fit, xs } of the plot drawn; 2D: { grid: { rows, cols, v, xs, ys }, spec }
  let hover = null; // D184: the cell (2D heat map) or row (lines) under the pointer: { r, k }
  let searchNote = ''; // D184: why the search does not run (the CPU, the analysis off) when the user has tables
  let ro = null;
  // D165: the function each table's values follow (tablefit.js), by table + type + count; null: none. Computed in
  // slices after the search, from fitScan on through the tables (back to 0 when the types or counts change)
  const fits = new Map();
  let fitScan = 0;
  let fitsOf = null; // [tjob, specs, counts] the scan is for

  const params = () => state.views[VIEW_ID];
  const set = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });
  const specMap = () => new Map(params().specs);
  const countMap = () => new Map(params().counts);
  const result = () => (tjob?.done ? tjob.result : null);

  function nameOf(t) {
    const user = new Map(state.views.disasm.names ?? []).get(t.off);
    return user ?? `tab_${hex(t.addr, c.addrDigits)}`;
  }
  const specOf = (t) => specMap().get(t.off) ?? defaultSpec(t, c);
  const countOf = (t) => countMap().get(t.off) ?? t.count;
  // a record table (D162): the code reads fields of it, or its elements are further apart than their type
  // (D214: not the y values of a curve's x, y pairs)
  const isRecord = (t, s) => !!t.fields || (t.map !== 'curve' && s.type !== 'lohi' && strideOf(t, s) > elemSize(s));

  // ---- the user's own tables (D184) ----

  // a table the user added at an offset: no reads, its type and count are the user's (kept in specs / counts);
  // a table found by the search at the same offset wins
  const cpuEndian = () => (c.endian === 'be' ? 'be' : 'le');
  function mineTable(off) {
    const s = specMap().get(off) ?? { type: 'u8', endian: cpuEndian() };
    const w = elemSize(s);
    return { off, addr: pcOf(c, base, off), width: w, stride: w, count: countMap().get(off) ?? NEW_COUNT, refs: [], kind: 'mine', countFrom: 'set by you', mine: true };
  }
  function mineTables() {
    const r = result();
    return params().mine.filter((o) => { const f = r?.byOff.get(o); return !f || f.part; }).map(mineTable);
  }
  /** Where a new table starts and how many bytes it has: the selection, else the position. */
  function newPlace() {
    const sel = state.selection;
    return sel ? { off: sel.start, len: sel.end - sel.start } : { off: state.offset, len: 0 };
  }
  function addMine() {
    const { off, len } = newPlace();
    if (off >= data.length) return;
    const found = result()?.byOff.get(off);
    if (found && !found.part) { set({ sel: off }); return; }
    const specs = new Map(params().specs);
    const counts = new Map(params().counts);
    if (!params().mine.includes(off)) {
      specs.set(off, { type: 'u8', endian: cpuEndian() });
      counts.set(off, Math.max(1, Math.min(len || NEW_COUNT, data.length - off, 1 << 20)));
    }
    set({ mine: [...new Set([...params().mine, off])], specs: [...specs], counts: [...counts], sel: off, kind: params().kind === 'mine' || params().kind === 'all' ? params().kind : 'all' });
  }
  /** Moves the user's table at `from` to `to` with a new spec and count (a map header read). */
  function moveMine(from, to, spec, count) {
    const specs = new Map(params().specs);
    const counts = new Map(params().counts);
    specs.delete(from);
    counts.delete(from);
    specs.set(to, spec);
    counts.set(to, count);
    set({ mine: [...new Set([...params().mine.filter((o) => o !== from), to])], specs: [...specs], counts: [...counts], sel: to });
  }
  function removeMine(off) {
    set({ mine: params().mine.filter((o) => o !== off), specs: params().specs.filter(([o]) => o !== off), counts: params().counts.filter(([o]) => o !== off), sel: -1 });
  }
  function setCount(t, n) {
    const counts = new Map(params().counts);
    if (n === t.count && !t.mine) counts.delete(t.off); else counts.set(t.off, Math.max(1, Math.min(n, 1 << 20)));
    return counts;
  }

  // ---- functions (D165) ----

  const NO_FIT = new Set(['ptr', 'rel', 'lohi', 'hex']);
  const fitKey = (t) => `${t.off}/${JSON.stringify(specOf(t))}/${countOf(t)}`;
  /** The fit of a table: an object, null (none), or undefined (not computed yet). */
  const fitOf = (t) => fits.get(fitKey(t));

  function computeFit(t) {
    const key = fitKey(t);
    if (fits.has(key)) return fits.get(key);
    const s = specOf(t);
    let f = null;
    if (!NO_FIT.has(s.type) && !s.cols) {
      const values = elements(t, s).map((e) => e.value);
      const step = s.type === 'fixed' ? 2 ** -s.frac : s.type === 'f32' || s.type === 'f64' ? 0 : 1;
      const bits = { u8: 8, u16: 16, u32: 32 }[s.type] ?? 0;
      f = fitTable(values, { step, bits });
    }
    if (fits.size > 20000) fits.clear();
    fits.set(key, f);
    return f;
  }

  function fitsPending() {
    const r = result();
    if (!r) return false;
    return fitScan < r.tables.length;
  }
  function fitSome(budgetMs) {
    const r = result();
    const t0 = performance.now();
    while (fitScan < r.tables.length && performance.now() - t0 < budgetMs) {
      const t = r.tables[fitScan++];
      if (!t.part) computeFit(t);
    }
  }

  function openAsRecords(t) {
    // D155: the fields the code reads (record tables), else one field of the element type
    const s = specOf(t);
    const first = { name: 'value', off: 0, ...s, ...(s.type === 'lohi' ? { type: 'u8' } : s.type === 'rel' ? { type: 'u16' } : {}) };
    let start = t.off;
    let stride = strideOf(t, s);
    let count = countOf(t);
    let fields = [first];
    if (isRecord(t, s)) {
      // D167: as Find does — the start maybe before the first field read, the stride from the data when the fields
      // reach past the code's, and the fields from the columns (Guess fields: the types the data shows, every byte
      // in a field; the code's reads alone left the rest as gaps of bytes)
      const rec = tableRecords(data, { ...t, count });
      ({ start, stride, count } = rec);
      fields = guessFields(data, start, stride, Math.min(count, 4096), c.endian === 'be');
    }
    const rp = state.views.records;
    // the name the user gave the record's start (or the table), else tab_…
    const names = new Map(state.views.disasm.names ?? []);
    const name = (names.get(start) ?? nameOf(t)).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
    const same = rp.defs.findIndex((d) => d.start === start && d.stride === stride);
    if (same >= 0) {
      ctx.dispatch({ type: 'setViewParams', view: 'records', params: { cur: same } });
      ctx.dispatch({ type: 'setView', view: 'records' });
      return;
    }
    const defs = [...rp.defs, { name, start, stride, count, fields }].slice(-64);
    ctx.dispatch({ type: 'setViewParams', view: 'records', params: { defs, cur: defs.length - 1 } });
    ctx.dispatch({ type: 'setView', view: 'records' });
  }

  // ---- the jobs ----

  function pump() {
    if (timer || !root) return;
    const work = fjob && !fjob.flow.done ? 'flow' : tjob && !tjob.done ? 'tables' : fitsPending() ? 'fits' : null;
    if (!work) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!root) return;
      const t0 = performance.now();
      if (work === 'fits') fitSome(14);
      else while (performance.now() - t0 < 14) {
        if (fjob && !fjob.flow.done) fjob.step(4000);
        else {
          if (!tjob) tjob = tablesJob(fjob.flow, data);
          if (tjob.done || tjob.step(6000)) break;
        }
      }
      if (fjob?.flow.done && !tjob) tjob = tablesJob(fjob.flow, data);
      ctx.requestRender();
      pump();
    }, 0);
  }

  // ---- the list ----

  function visibleTables() {
    const r = result();
    const kind = params().kind;
    const q = root.querySelector('.tb-filter').value.trim().toLowerCase();
    return [...mineTables(), ...(r?.tables ?? [])].filter((t) => {
      if (t.part) return false;
      if (kind === 'mine') { if (!t.mine) return false; }
      else if (kind === 'bounded') { if (t.weak || t.mine) return false; }
      else if (kind === 'functions') { if (!fitOf(t)) return false; }
      else if (kind === 'records') { if (!isRecord(t, specOf(t))) return false; }
      else if (kind !== 'all' && t.kind !== kind) return false;
      if (!q) return true;
      const f = fitOf(t);
      return `${hex(t.addr)} ${nameOf(t)} ${specLabel(specOf(t))} ${t.kind}${isRecord(t, specOf(t)) ? ' record' : ''}${f ? ` ${f.label} ${f.family}` : ''}`.toLowerCase().includes(q);
    });
  }

  function drawList() {
    const el = root.querySelector('.tb-list');
    const r = result();
    const list = visibleTables();
    const sel = params().sel;
    const key = `${r ? 'r' : ''}/${list.length}/${list[0]?.off}/${sel}/${params().specs.length}/${params().counts.length}/${params().kind}/${root.querySelector('.tb-filter').value}/${c.id}/${base}/${fitsPending() ? Math.floor(fitScan / 200) : 'f'}/${params().mine.join(',')}/${JSON.stringify(params().specs.filter(([o]) => params().mine.includes(o)))}/${searchNote}`;
    if (key === listKey && r === el._r) return;
    listKey = key;
    el._r = r;
    const head = searchNote ? `<div class="note tb-search-off">${searchNote}</div>` : '';
    if (!r && !list.length) { el.innerHTML = head; return; }
    if (!list.length) {
      el.innerHTML = `${head}<p class="muted tb-none">${params().kind === 'mine' ? 'No table of yours: <b>＋ Table</b> in the toolbar adds one at the position.' : r.tables.length ? 'No table of this class.' : 'The traced code reads no table with an index.'}</p>`;
      return;
    }
    const rows = list.slice(0, MAX_LIST).map((t) => {
      const s = specOf(t);
      const user = countMap().has(t.off);
      const rec = isRecord(t, s);
      return `<tr data-off="${t.off}" class="${t.off === sel ? 'pos' : ''}">
        <td class="mono">${hex(t.addr, c.addrDigits)}</td><td class="mono">${esc(nameOf(t))}</td><td>${esc(specLabel(s))}</td>
        <td class="num${rec ? ' tb-step-rec' : ''}" title="${rec ? 'Bytes from one element to the next: more than the type, so a record' : 'Bytes from one element to the next'}">${strideOf(t, s)}</td>
        <td class="num" title="${esc(user ? 'set by you' : t.countFrom)}">${t.weak && !user ? '~' : ''}${countOf(t)}</td>
        <td class="num">${t.mine ? '' : t.refs.length}</td><td><span class="rp-kind tb-k-${t.kind}">${esc(KIND_LABEL[t.kind] ?? t.kind)}</span>${t.map === 'curve' && !s.cols ? ` <span class="tb-fit" title="x, y pairs: ${countOf(t)} points">curve</span>` : ''}${s.cols ? ` <span class="tb-fit" title="A 2D table: ${s.cols} values a row">${s.cols} × ${gridRows(s, countOf(t))}</span>` : ''}${fitOf(t) ? ` <span class="tb-fit" title="${esc(fitOf(t).text)}">${esc(fitOf(t).label)}</span>` : ''}</td>
        <td>${rec ? `<button type="button" class="tb-rowrec" title="Open on the Records page${t.fields ? ` with the fields the code reads (${t.fields.map((d) => `+${d}`).join(', ')})` : ''}">→ Records</button>` : ''}</td></tr>`;
    }).join('');
    el.innerHTML = `${head}<table class="rp-table tb-table"><thead><tr><th>Address</th><th>Name</th><th>Type</th><th class="num" title="Bytes from one element to the next (more than the type: a record)">Step</th><th class="num" title="Elements (~: up to what follows it, no bound in the code)">Count</th><th class="num" title="Instructions that read it">Reads</th><th>Class</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table>${list.length > MAX_LIST ? `<p class="muted">… ${list.length - MAX_LIST} more: use the filter</p>` : ''}`;
    el.querySelector('tr.pos')?.scrollIntoView({ block: 'nearest' });
  }

  // ---- the selected table ----

  function selected() {
    const off = params().sel;
    const t = result()?.byOff.get(off);
    if (t && !t.part) return t;
    return params().mine.includes(off) ? mineTable(off) : null;
  }

  function elements(t, s, max = MAX_ROWS) {
    const n = Math.min(countOf(t), max);
    const stride = strideOf(t, s);
    const hiOff = t.pair ? t.pair.hi : -1;
    const out = [];
    for (let i = 0; i < n; i++) {
      const e = readElem(data, startOf(t, s), i, s, stride, hiOff);
      if (!e) break;
      out.push(e);
    }
    return out;
  }

  function addrName(v, t) {
    // an address of the CPU (16-bit values: in the bank of the table) -> the label there, if any
    const fl = fjob?.flow;
    if (!fl) return null;
    const a = elemSize(specOf(t)) <= 2 && c.addrMask > 0xffff ? (t.addr & ~0xffff) + v : v;
    const o = mapAddress(result()?.copies, c, base, data.length, a); // mirrors and copies in RAM (D158)
    if (o < 0) return null;
    return fl.labels.has(o) || (fl.userNames?.has(o)) ? labelName(fl, o) : null;
  }

  function typeControls(t, s) {
    const opts = TYPES.filter(([id]) => id !== 'lohi' || t.pair).map(([id, label]) => `<option value="${id}"${id === s.type ? ' selected' : ''}>${esc(label)}</option>`).join('');
    const size = elemSize(s);
    const endian = size > 1 && s.type !== 'lohi'
      ? `<span class="seg tb-endian"><button type="button" data-endian="le" class="${s.endian === 'le' ? 'on' : ''}">LE</button><button type="button" data-endian="be" class="${s.endian === 'be' ? 'on' : ''}">BE</button></span>` : '';
    const sized = ['fixed', 'bcd', 'hex', 'ptr'].includes(s.type)
      ? `<select class="tb-size" title="Element size">${[1, 2, 4].map((n) => `<option value="${n}"${n === s.size ? ' selected' : ''}>${n * 8}-bit</option>`).join('')}</select>` : '';
    const fixed = s.type === 'fixed'
      ? `<label title="Bits after the binary point">fraction <input type="number" class="tb-frac" min="0" max="${s.size * 8}" value="${s.frac}"></label>
         <label><input type="checkbox" class="tb-signed"${s.signed ? ' checked' : ''}> signed</label>
         <select class="tb-preset" title="Common formats: s = signed, integer bits . fraction bits"><option value="">preset…</option>${FIXED_PRESETS.map(([l]) => `<option>${l}</option>`).join('')}</select>` : '';
    // a part of each element: every `step` bytes, from byte `at` of the first (the x or the y of x, y pairs read as words)
    let part = '';
    if (s.type !== 'lohi') {
      const step = strideOf(t, s);
      const ats = Array.from({ length: Math.max(1, step - size + 1) }, (_, k) => `<option value="${k}"${k === (s.at ?? 0) ? ' selected' : ''}>+${k}</option>`).join('');
      part = `<label title="Bytes from one element to the next; more than the type reads a part of each element (the x of x, y pairs)">Step <input type="number" class="tb-step" min="${size}" max="${MAX_STEP}" value="${step}"></label>${step > size ? `<label title="The byte of each element the values start at">at <select class="tb-at">${ats}</select></label>` : ''}`;
    }
    return `<label>Type <select class="tb-type">${opts}</select></label>${sized}${endian}${fixed}${part}`;
  }

  // ---- 2D and axes (D184) ----

  /** 1D / 2D, the columns, rows and order of a 2D table, its axes, and a map header (the user's tables). */
  function shapeControls(t, s) {
    if (!SHAPED.has(s.type)) return '';
    const rows = gridRows(s, countOf(t));
    const shape = `<span class="seg tb-shape"><button type="button" data-shape="1" class="${s.cols ? '' : 'on'}" title="A list of values">1D</button><button type="button" data-shape="2" class="${s.cols ? 'on' : ''}" title="A grid of values: a lookup table with two inputs (a map)">2D</button></span>`;
    const grid = s.cols ? `<label title="Values in a row: one for each x">Columns <input type="number" class="tb-cols" min="2" max="${MAX_COLS}" value="${s.cols}"></label>
      <label title="Rows: one for each y">Rows <input type="number" class="tb-rows" min="1" max="65536" value="${rows}"></label>
      <select class="tb-order" title="How the values follow each other in the data"><option value="row"${s.order === 'col' ? '' : ' selected'}>stored by rows</option><option value="col"${s.order === 'col' ? ' selected' : ''}>stored by columns</option></select>` : '';
    const axes = (s.cols ? ['x', 'y'] : ['x']).map((k) => axisControl(t, s, k)).join('');
    const header = t.mine ? `<select class="tb-header" title="Read a map header at the start of this table — the counts, the axes, then the values — and set all of it"><option value="">From header…</option>${HEADERS.map(([id, l]) => `<option value="${id}">${esc(l)}</option>`).join('')}</select>` : '';
    return `<div class="tb-controls tb-shape-row">${shape}${grid}${axes}${header}</div>`;
  }

  /** The number of elements of axis k (x: the columns, or every element of a 1D table; y: the rows). */
  const axisCount = (t, s, k) => (k === 'x' ? s.cols ?? countOf(t) : gridRows(s, countOf(t)));
  const axisTypeValue = (a) => (a.type === 'fixed' ? `fx:${a.signed ? 's' : 'u'}${a.size * 8 - a.frac}.${a.frac}` : a.type);

  function axisControl(t, s, k) {
    const a = s[k];
    const K = k.toUpperCase();
    const what = k === 'x' ? (s.cols ? 'one value for each column' : 'an x for each value: a curve') : 'one value for each row';
    if (!a) return `<button type="button" class="tb-ax-add" data-axis="${k}" title="The ${K} axis: ${what}. It starts just before the values; set its address">＋ ${K} axis</button>`;
    const vals = axisElems(data, a, axisCount(t, s, k)).map((e) => e.value);
    const cur = axisTypeValue(a);
    const fixedOpts = FIXED_PRESETS.map(([l]) => `fx:${l}`);
    const opts = [...AXIS_TYPES.filter((id) => id !== 'fixed'), ...fixedOpts, ...(cur.startsWith('fx:') && !fixedOpts.includes(cur) ? [cur] : [])]
      .map((id) => `<option value="${id}"${id === cur ? ' selected' : ''}>${id.startsWith('fx:') ? `fixed ${id.slice(3)}` : id}</option>`).join('');
    const range = vals.length ? `${formatValue({ value: vals[0], raw: [] }, { type: 'f32' })} … ${formatValue({ value: vals[vals.length - 1], raw: [] }, { type: 'f32' })}` : '';
    const ok = monotonic(vals);
    return `<span class="tb-axis"><b>${K}</b> at <input type="text" class="tb-ax-addr mono" data-axis="${k}" value="0x${hex(pcOf(c, base, a.off), c.addrDigits)}" spellcheck="false" title="The CPU address of the ${K} axis: ${what}">
      <select class="tb-ax-type" data-axis="${k}" title="The type of the ${K} axis values">${opts}</select>${a.step ? `<span class="muted" title="The ${K} values are every ${a.step} bytes: x, y pairs">every ${a.step} bytes</span>` : ''}
      <span class="${ok ? 'muted' : 'tb-warn'}" title="${ok ? 'The axis rises (or falls) all the way' : 'Not rising all the way: not an axis at this address, or another type?'}">${esc(range)}${ok ? '' : ' ⚠'}</span><button type="button" class="tb-ax-del link-btn" data-axis="${k}" title="Remove the ${K} axis">×</button></span>`;
  }

  /** The axis type from a select value: u8 … f64, or fx:s8.8 (a fixed point preset). */
  function axisTypeOf(v, endian) {
    if (!v.startsWith('fx:')) return { type: v, endian };
    const p = FIXED_PRESETS.find(([l]) => l === v.slice(3));
    if (p) return { type: 'fixed', size: p[1], frac: p[2], signed: p[3], endian };
    const m = /^([su])(\d+)\.(\d+)$/.exec(v.slice(3));
    const size = m ? (Number(m[2]) + Number(m[3])) / 8 : 2;
    return { type: 'fixed', size, frac: m ? Number(m[3]) : 8, signed: m ? m[1] === 's' : true, endian };
  }
  /** The table's own type as an axis type (a number), else u8. */
  function axisLike(s) {
    if (!AXIS_TYPES.includes(s.type)) return { type: 'u8', endian: s.endian };
    const { type, endian, size, frac, signed } = s;
    return s.type === 'fixed' ? { type, endian, size, frac, signed } : { type, endian };
  }

  /** Columns for a table of n elements made 2D: the divisor of n nearest its square root, else the root. */
  function guessCols(n) {
    const root = Math.sqrt(n);
    let best = 0;
    for (let d = 2; d <= Math.min(n, MAX_COLS); d++) if (n % d === 0 && (!best || Math.abs(d - root) < Math.abs(best - root))) best = d;
    return best && best < n ? best : Math.max(2, Math.round(root));
  }

  /** Reads a map header at the start of the user's table t and turns it into the values with their axes. */
  function readHeader(t, id) {
    const [, , dims, size] = HEADERS.find(([h]) => h === id);
    const s = specOf(t);
    const axis = axisLike(s);
    const h = mapHeader(data, t.off, { dims, size, be: s.endian === 'be', axis });
    if (!h) { ctx.showMessage(`No map header at 0x${hex(t.addr, c.addrDigits)}: the counts there are not 2–256 (${size * 8}-bit ${s.endian.toUpperCase()})`, true); return; }
    const spec = { ...s, step: undefined, at: undefined, cols: dims === 2 ? h.nx : undefined, order: undefined, x: { off: h.x, ...axis }, y: dims === 2 ? { off: h.y, ...axis } : undefined };
    const xs = axisElems(data, spec.x, h.nx).map((e) => e.value);
    const ys = dims === 2 ? axisElems(data, spec.y, h.ny).map((e) => e.value) : [];
    const ok = monotonic(xs) && (dims === 1 || monotonic(ys));
    moveMine(t.off, h.values, spec, h.nx * h.ny);
    ctx.showMessage(`Map header: ${dims === 2 ? `${h.nx} × ${h.ny} values` : `a curve of ${h.nx} points`}, the values at 0x${hex(pcOf(c, base, h.values), c.addrDigits)}${ok ? '' : ' — but the axes do not rise all the way: another type, or no header here?'}`, !ok);
  }

  function drawDetail() {
    const el = root.querySelector('.tb-detail');
    const t = selected();
    const r = result();
    if (!t) {
      detailKey = '';
      plotData = null;
      el.innerHTML = r ? `<p class="muted">${visibleTables().length ? 'Click a table to see its values.' : ''}</p>` : '';
      return;
    }
    const s = specOf(t);
    const cnt = countOf(t);
    const key = `${t.off}/${JSON.stringify(s)}/${cnt}/${params().plot}/${params().plot2d}/${c.id}/${base}/${r?.tables.length}/${t.mine}`;
    if (key === detailKey) { drawPlot(); return; }
    detailKey = key;
    hover = null;
    const els = elements(t, s, s.cols ? MAX_GRID : MAX_ROWS);
    const userSpec = specMap().has(t.off);
    const userCount = countMap().has(t.off);
    const fl = fjob?.flow;
    const refs = t.refs.slice(0, 200).map((rf) => {
      const cc = fl.modeAt.has(rf.from) ? cpuById(fl.modeAt.get(rf.from)) : c;
      const ins = cc.decode(data, rf.from, pcOf(cc, base, rf.from), fl.ctxAt.get(rf.from) ? { ...fl.ctxAt.get(rf.from) } : undefined);
      const what = [`${rf.width * 8}-bit${rf.signed ? ' signed' : ''}${rf.float ? ' float' : ''}`, rf.stride > rf.width ? `every ${rf.stride} bytes` : '', rf.boundFrom ?? ''].filter(Boolean).join(', ');
      return `<li><a href="#" data-goto="${rf.from}" class="mono">${esc(placeName(fl, rf.from))}</a> <span class="mono">${esc(`${ins.mn} ${ins.ops ?? ''}`.trim())}</span> <span class="muted">${esc(what)}</span></li>`;
    }).join('');
    const notes = [];
    if (t.pair) notes.push(`A lo / hi pair: the low bytes here, the high bytes at <a href="#" data-hex="${t.pair.hi}" class="mono">0x${hex(pcOf(c, base, t.pair.hi), c.addrDigits)}</a>${t.pair.rts ? ' (pushed for an rts: each address is one less than its target)' : ''}.`);
    if (t.fields) notes.push(`Read as a record: fields at ${t.fields.map((d) => `+${d}`).join(', ')}.`);
    if (t.block) notes.push('Copied as a block (ldir / lddr).');
    if (t.note) notes.push(`Segment: ${esc(t.note)}.`);
    // D214: the maps of an EEC calibration
    if (t.map === 'curve') notes.push(`A curve of x, y pairs: x falls from the largest value of its type to the smallest; the values are the y, the x their axis.${t.refs.length ? ' The instructions below pass its address to a lookup routine.' : ' Found in the data: the code points at it in a way not followed.'}`);
    if (t.map === 'grid') notes.push('A 2D table of the calibration: the code passes its address and the number of columns to a lookup routine (the instructions below). It has no axes in the data: the row and the column are values the code works out before the call (often through curves).');
    // D165: the function the values follow
    const fit = computeFit(t);
    let fitHtml = '';
    if (fit) {
      const bits = { u8: 8, u16: 16, u32: 32 }[s.type];
      const tail = els.length - fit.from - fit.count;
      const left = [fit.from ? `the first ${fit.from}` : '', tail ? `the last ${tail}` : ''].filter(Boolean);
      const part = left.length ? ` Elements ${fit.from}–${fit.from + fit.count - 1} fit, ${left.join(' and ')} not.` : '';
      const acts = [
        fit.signed && bits ? `<button type="button" class="tb-fit-signed" data-type="s${bits}">Read as s${bits}</button>` : '',
        fit.from === 0 && fit.count < els.length && fit.count !== t.count ? `<button type="button" class="tb-fit-count" data-count="${fit.count}">Count ${fit.count}</button>` : '',
      ].filter(Boolean).join(' ');
      fitHtml = `<p class="note tb-fit-note"><b>${esc(fit.label[0].toUpperCase() + fit.label.slice(1))}:</b> <span class="mono">${esc(fit.text)}</span>
        <span class="muted">(R² ${fit.r2.toFixed(5)}, off by ${formatValue({ value: fit.maxErr, raw: [] }, { type: 'f32' })} at most${fit.signed ? `; read as signed, s${bits}` : ''}).${esc(part)}</span> ${acts}</p>`;
    }
    const stride = strideOf(t, s);
    const addrAt = (i) => hex(pcOf(c, base, startOf(t, s) + i * stride), c.addrDigits);
    const twoD = !!s.cols;
    const gr = twoD ? gridRows(s, els.length) : 1;
    // D184: the axes (their values: the column / row headers, the x of a curve)
    const xs = s.x ? axisElems(data, s.x, twoD ? s.cols : els.length).map((e) => e.value) : null;
    const ys = twoD && s.y ? axisElems(data, s.y, gr).map((e) => e.value) : null;
    const num = (v) => (v === null || v === undefined ? '—' : formatValue({ value: v, raw: [] }, { type: 'f32' }));
    let values;
    let plotStyle = 'height:180px';
    let shownRows = 0;
    if (twoD) {
      const grid = Array.from({ length: gr }, (_, r) => Array.from({ length: s.cols }, (_, k) => els[gridIndex(s, gr, r, k)]?.value ?? null));
      const flat = grid.flat().filter((v) => Number.isFinite(v));
      const lo = Math.min(...flat);
      const hi = Math.max(...flat);
      const frac = (v) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
      const head = `<tr><th class="tb-corner" title="y \\ x">${ys ? 'y \\ x' : 'row \\ col'}</th>${Array.from({ length: s.cols }, (_, k) => `<th class="num">${esc(xs ? num(xs[k]) : k)}</th>`).join('')}</tr>`;
      shownRows = Math.min(gr, Math.max(1, Math.floor(MAX_ROWS / s.cols))); // the numbers: up to MAX_ROWS cells
      const body = grid.slice(0, shownRows).map((row, r) => `<tr><th class="num">${esc(ys ? num(ys[r]) : r)}</th>${row.map((v, k) => {
        const i = gridIndex(s, gr, r, k);
        if (!Number.isFinite(v)) return `<td class="num" title="0x${addrAt(i)}">—</td>`;
        const f = frac(v);
        return `<td class="num" style="background:${css(heatColor(f))};color:${css(inkOn(f))}" title="[${r}, ${k}] at 0x${addrAt(i)}: ${rawHex(els[i])}">${esc(cellText(els[i], s))}</td>`;
      }).join('')}</tr>`).join('');
      values = `<div class="tb-grid-wrap"><table class="rp-table tb-grid"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
      plotData = { spec: s, grid: { rows: gr, cols: s.cols, v: grid, xs, ys, lo, hi } };
      // a large map: cells about square (the plot as wide as the columns need for the rows' height, up to 640 px and
      // half the window high: a square map seen whole, D187)
      if (params().plot2d === 'heat' && gr * 22 + 24 > 440) plotStyle = `height:auto;width:min(100%, ${Math.round((640 * s.cols) / gr) + 60}px, calc(50vh * ${((s.cols + 4) / (gr + 2)).toFixed(4)}));aspect-ratio:${s.cols + 4} / ${gr + 2}`;
      else plotStyle = `height:${params().plot2d === 'heat' ? Math.max(180, gr * 22 + 24) : 240}px`;
    } else {
      const rows = els.map((e, i) => `<tr><td class="num">${i}</td><td class="mono">${addrAt(i)}</td><td class="mono">${rawHex(e)}</td>${xs ? `<td class="mono">${esc(num(xs[i]))}</td>` : ''}<td class="mono">${esc(formatValue(e, s, (v) => addrName(v, t)))}</td></tr>`).join('');
      values = `<table class="rp-table tb-values${xs ? ' tb-values-x' : ''}"><thead><tr><th class="num">#</th><th>Address</th><th>Bytes</th>${xs ? '<th>x</th>' : ''}<th>Value</th></tr></thead><tbody>${rows}</tbody></table>`;
      // the plot of the values as the fit read them (signed), with the function over the elements it fits
      const bitsP = { u8: 8, u16: 16, u32: 32 }[s.type];
      const shown = els.map((e) => (fit?.signed && bitsP && e.value >= 2 ** (bitsP - 1) ? e.value - 2 ** bitsP : e.value));
      plotData = { values: shown, spec: s, fit: fit ? { from: fit.from, values: fit.fit } : null, xs: xs && monotonic(xs) ? xs : null };
    }
    const where = `at 0x${hex(t.addr, c.addrDigits)} (offset 0x${hex(t.off)})`;
    const plotModes = twoD
      ? `<span class="seg tb-plotmode"><button type="button" data-plot2d="heat" class="${params().plot2d === 'heat' ? 'on' : ''}" title="A cell for each value, its color the value">Heat map</button><button type="button" data-plot2d="lines" class="${params().plot2d === 'lines' ? 'on' : ''}" title="A line for each row over x">Lines</button></span>`
      : `<span class="seg tb-plotmode"><button type="button" data-plot="line" class="${params().plot === 'line' ? 'on' : ''}">Line</button><button type="button" data-plot="bars" class="${params().plot === 'bars' ? 'on' : ''}">Bars</button></span>`;
    el.innerHTML = `
      <div class="tb-head"><h2 class="mono">${esc(nameOf(t))}</h2><span class="rp-kind tb-k-${t.kind}">${esc(KIND_LABEL[t.kind] ?? t.kind)}</span>
        <span class="muted">${t.mine ? `${where}, added by you` : `${where}, read by ${t.refs.length} instruction${t.refs.length === 1 ? '' : 's'}`}</span></div>
      <div class="tb-controls">${typeControls(t, s)}
        ${twoD ? '' : `<label title="Number of elements">Count <input type="number" class="tb-count" min="1" max="1048576" value="${cnt}"></label>`}
        ${t.mine ? '' : `<span class="muted tb-from">${esc(userCount ? 'set by you' : `${t.weak ? 'no bound in the code: ' : 'from '}${t.countFrom}`)}</span>`}
        ${!t.mine && (userSpec || userCount) ? '<button type="button" class="tb-reset" title="The type and count found in the code">Reset</button>' : ''}
        ${t.mine ? '<button type="button" class="tb-remove" title="Remove this table of yours">Remove</button>' : ''}</div>
      ${shapeControls(t, s)}
      <div class="tb-acts">
        <button type="button" class="tb-hex" title="Show the table on the Hex page, selected">Hex</button>
        ${t.refs.length ? '<button type="button" class="tb-dis" title="The first instruction that reads it, on the Disasm page">Disasm</button>' : ''}
        <span class="copy-group">Copy
          <button type="button" class="tb-copy" data-copy="asm" title="The table as assembler data directives of the CPU (the stored values)">Source</button><button type="button" class="tb-copy" data-copy="c" title="The table as a C array of its values in the type chosen above (fixed point converted to float); a 2D table as [rows][columns], with its axes">C</button><button type="button" class="tb-copy" data-copy="csv" title="The table as CSV: index, address, bytes, value in the type chosen above; a 2D table as a grid with the x axis in the first row and the y axis in the first column">CSV</button></span>
        <button type="button" class="primary tb-records" title="Open the table on the Records page as an array of structures${t.fields ? ' with the fields the code reads' : ''}">As records ▶</button>
        ${plotModes}
      </div>
      ${notes.length ? `<p class="note">${notes.join(' ')}</p>` : ''}
      ${fitHtml}
      <div class="tb-plot${twoD ? ' tb-plot-2d' : ''}" style="${plotStyle}"><canvas></canvas><span class="tb-plot-tip mono"></span></div>
      <h3>Values${els.length < cnt ? ` (the first ${els.length})` : ''}${twoD ? ` <span class="tb-h3-note">${s.cols} × ${gr}${s.order === 'col' ? ', stored by columns' : ''}${shownRows < gr ? ` — the numbers of the first ${shownRows} rows (the map above shows all)` : ''}</span>` : ''}</h3>
      ${values}
      ${refs ? `<h3>Read by</h3><ul class="tb-refs">${refs}</ul>` : ''}`;
    observePlot();
    drawPlot();
  }

  /** A value in a grid cell: the number alone (no hex next to it). */
  function cellText(e, s) {
    if (!e) return '';
    if (e.value === null) return '—';
    return s.type === 'u16' || s.type === 'u32' ? String(e.value) : formatValue(e, s);
  }

  // ---- the plot ----

  function observePlot() {
    ro?.disconnect();
    const canvas = root.querySelector('.tb-plot canvas');
    if (!canvas) return;
    ro = new ResizeObserver(() => drawPlot());
    ro.observe(canvas);
  }

  function drawPlot() {
    const canvas = root?.querySelector('.tb-plot canvas');
    if (!canvas || !plotData) return;
    const dpr = devicePixelRatio || 1;
    const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const g = canvas.getContext('2d');
    const th = theme();
    g.fillStyle = css(th.rgb.bg);
    g.fillRect(0, 0, W, H);
    if (plotData.grid) { (params().plot2d === 'heat' ? drawHeat : drawRows)(g, W, H, dpr); return; }
    const v = plotData.values.map((x) => (Number.isFinite(x) ? x : null));
    const nums = v.filter((x) => x !== null);
    if (!nums.length) return;
    let lo = Math.min(...nums);
    let hi = Math.max(...nums);
    if (lo > 0 && lo < (hi - lo) * 0.25) lo = 0; // near zero: from zero
    if (hi < 0 && -hi < (hi - lo) * 0.25) hi = 0;
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = 6 * dpr;
    const y = (x) => pad + ((hi - x) / (hi - lo)) * (H - 2 * pad);
    const n = v.length;
    // D184: a curve with an x axis that rises: the points at their x
    const xv = plotData.xs && params().plot !== 'bars' ? plotData.xs : null;
    const x0 = xv ? Math.min(xv[0], xv[n - 1] ?? xv[0]) : 0;
    const x1 = xv ? Math.max(xv[0], xv[n - 1] ?? xv[0]) : 1;
    const xAt = xv && x1 > x0 ? (i) => pad + ((xv[i] - x0) / (x1 - x0)) * (W - 2 * pad) : (i) => pad + (n === 1 ? 0.5 : i / (n - 1)) * (W - 2 * pad);
    // the zero line (bars grow from it, or from the bottom when zero is not in the range)
    const zero = lo <= 0 && hi >= 0 ? 0 : lo;
    if (zero === 0) {
      g.strokeStyle = css(th.rgb.waveCenter);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, Math.round(y(0)) + 0.5);
      g.lineTo(W, Math.round(y(0)) + 0.5);
      g.stroke();
    }
    if (params().plot === 'bars') {
      g.fillStyle = css(th.rgb.wave);
      const bw = Math.max(1, (W - 2 * pad) / n - (n < 128 ? dpr : 0));
      v.forEach((x, i) => {
        if (x === null) return;
        const x0 = pad + (i / n) * (W - 2 * pad);
        const y0 = y(Math.max(x, zero));
        g.fillRect(x0, y0, bw, Math.max(1, Math.abs(y(x) - y(zero))));
      });
    } else {
      g.strokeStyle = css(th.rgb.wave);
      g.lineWidth = 1.5 * dpr;
      g.beginPath();
      let open = false;
      v.forEach((x, i) => {
        if (x === null) { open = false; return; }
        if (open) g.lineTo(xAt(i), y(x)); else g.moveTo(xAt(i), y(x));
        open = true;
      });
      g.stroke();
      if (n <= 64) {
        g.fillStyle = css(th.rgb.accent);
        v.forEach((x, i) => { if (x !== null) g.fillRect(xAt(i) - 1.5 * dpr, y(x) - 1.5 * dpr, 3 * dpr, 3 * dpr); });
      }
    }
    // D165: the function fitted, dashed, over the elements it fits
    const fit = plotData.fit;
    if (fit) {
      const pos = (i) => (params().plot === 'bars' ? pad + ((i + 0.5) / n) * (W - 2 * pad) : xAt(i));
      g.strokeStyle = css(th.rgb.accent);
      g.lineWidth = 1.25 * dpr;
      g.setLineDash([4 * dpr, 3 * dpr]);
      g.beginPath();
      for (let k = 0; k < fit.values.length && fit.from + k < n; k++) {
        const X = pos(fit.from + k);
        const Y = y(fit.values[k]);
        if (k) g.lineTo(X, Y); else g.moveTo(X, Y);
      }
      g.stroke();
      g.setLineDash([]);
    }
    g.fillStyle = css(th.rgb.muted);
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    g.fillText(formatValue({ value: hi, raw: [] }, { type: 'f32' }), pad, pad + 10 * dpr);
    g.fillText(formatValue({ value: lo, raw: [] }, { type: 'f32' }), pad, H - pad);
    if (xv) {
      g.textAlign = 'right';
      g.fillText(`x ${formatValue({ value: x0, raw: [] }, { type: 'f32' })} … ${formatValue({ value: x1, raw: [] }, { type: 'f32' })}`, W - pad, H - pad);
      g.textAlign = 'left';
    }
  }

  // ---- 2D plots (D184) ----

  const fmtNum = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : formatValue({ value: v, raw: [] }, { type: 'f32' }));

  /** The geometry of the heat map in device pixels: margins for the axis labels, the cells, the color bar. */
  function heatLayout(g, W, H, dpr) {
    const { rows, cols, xs, ys } = plotData.grid;
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    const yl = Array.from({ length: rows }, (_, r) => (ys ? fmtNum(ys[r]) : String(r)));
    const left = Math.min(80 * dpr, Math.max(...yl.map((s) => g.measureText(s).width)) + 8 * dpr);
    const top = 16 * dpr;
    const right = 46 * dpr;
    const cw = Math.max(1, (W - left - right) / cols);
    const ch = Math.max(1, (H - top - 4 * dpr) / rows);
    return { rows, cols, xs, ys, yl, left, top, right, cw, ch };
  }

  function drawHeat(g, W, H, dpr) {
    const th = theme();
    const { v, lo, hi } = plotData.grid;
    const L = heatLayout(g, W, H, dpr);
    const frac = (x) => (hi > lo ? (x - lo) / (hi - lo) : 0.5);
    // a hairline of the background between cells: the grid, as long as the cells keep 3 px of color (D187: 64 × 64 too)
    const gap = L.cw >= 4 * dpr && L.ch >= 4 * dpr ? 1 * dpr : 0;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let r = 0; r < L.rows; r++) {
      for (let k = 0; k < L.cols; k++) {
        const x = v[r][k];
        // whole device pixels: cells that touch leave no seam (small cells), or exactly the gap (large ones)
        const X = Math.round(L.left + k * L.cw);
        const Y = Math.round(L.top + r * L.ch);
        if (!Number.isFinite(x)) continue;
        const f = frac(x);
        g.fillStyle = css(heatColor(f));
        g.fillRect(X, Y, Math.max(1, Math.round(L.left + (k + 1) * L.cw) - X - gap), Math.max(1, Math.round(L.top + (r + 1) * L.ch) - Y - gap));
        // the value in the cell when it fits
        if (L.ch >= 13 * dpr) {
          const s = fmtNum(x);
          if (g.measureText(s).width + 4 * dpr <= L.cw - gap) { g.fillStyle = css(inkOn(f)); g.fillText(s, X + (L.cw - gap) / 2, Y + (L.ch - gap) / 2 + 0.5 * dpr); }
        }
      }
    }
    // the axis labels: as many as fit
    g.fillStyle = css(th.rgb.muted);
    const every = (n, room, widest) => Math.max(1, Math.ceil((widest + 6 * dpr) / Math.max(1, room)));
    const xl = Array.from({ length: L.cols }, (_, k) => (L.xs ? fmtNum(L.xs[k]) : String(k)));
    const ex = every(L.cols, L.cw, Math.max(...xl.map((s) => g.measureText(s).width)));
    for (let k = 0; k < L.cols; k += ex) g.fillText(xl[k], L.left + (k + 0.5) * L.cw, L.top / 2);
    const ey = every(L.rows, L.ch, 11 * dpr);
    g.textAlign = 'right';
    for (let r = 0; r < L.rows; r += ey) g.fillText(L.yl[r], L.left - 5 * dpr, L.top + (r + 0.5) * L.ch);
    // the cell under the pointer
    if (hover && hover.r < L.rows && hover.k < L.cols) {
      g.strokeStyle = css(th.rgb.text);
      g.lineWidth = 2 * dpr;
      g.strokeRect(L.left + hover.k * L.cw + dpr, L.top + hover.r * L.ch + dpr, Math.max(1, L.cw - gap - 2 * dpr), Math.max(1, L.ch - gap - 2 * dpr));
    }
    // the color bar: the range of the values
    const bx = W - L.right + 10 * dpr;
    const bh = H - L.top - 4 * dpr;
    for (let i = 0; i < bh; i++) { g.fillStyle = css(heatColor(1 - i / Math.max(1, bh - 1))); g.fillRect(bx, L.top + i, 8 * dpr, 1); }
    g.fillStyle = css(th.rgb.muted);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText(fmtNum(hi), bx + 10 * dpr, L.top); // beside the bar, below the x labels (the last one reaches over it)
    g.textBaseline = 'bottom';
    g.fillText(fmtNum(lo), bx + 10 * dpr, H - 2 * dpr);
    g.textBaseline = 'alphabetic';
  }

  /** The geometry of the row lines: x from the axis when it rises, else the column numbers. */
  function rowsLayout(W, H, dpr) {
    const { rows, cols, v, xs, lo, hi } = plotData.grid;
    const pad = 8 * dpr;
    const xv = xs && monotonic(xs) ? xs : null;
    const x0 = xv ? Math.min(xv[0], xv[cols - 1]) : 0;
    const x1 = xv ? Math.max(xv[0], xv[cols - 1]) : cols - 1;
    const X = (k) => pad + (x1 > x0 ? ((xv ? xv[k] : k) - x0) / (x1 - x0) : 0.5) * (W - 2 * pad);
    const l = lo === hi ? lo - 1 : lo;
    const h = lo === hi ? hi + 1 : hi;
    const Y = (x) => pad + ((h - x) / (h - l)) * (H - 2 * pad - 12 * dpr);
    return { rows, cols, v, X, Y, x0, x1, xv, pad };
  }

  function drawRows(g, W, H, dpr) {
    const th = theme();
    const L = rowsLayout(W, H, dpr);
    const { ys, lo, hi } = plotData.grid;
    for (let r = 0; r < L.rows; r++) {
      const on = hover?.r === r;
      g.strokeStyle = css(rowColor(r, L.rows));
      g.lineWidth = (on ? 3 : 1.5) * dpr;
      g.beginPath();
      let open = false;
      for (let k = 0; k < L.cols; k++) {
        const x = L.v[r][k];
        if (!Number.isFinite(x)) { open = false; continue; }
        if (open) g.lineTo(L.X(k), L.Y(x)); else g.moveTo(L.X(k), L.Y(x));
        open = true;
      }
      g.stroke();
    }
    g.fillStyle = css(th.rgb.muted);
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    g.fillText(fmtNum(hi), L.pad, L.pad + 10 * dpr);
    g.fillText(`${fmtNum(lo)}  ·  a line a row, lighter: later rows${ys ? ` (y ${fmtNum(ys[0])} … ${fmtNum(ys[ys.length - 1])})` : ''}`, L.pad, H - 4 * dpr);
    g.textAlign = 'right';
    g.fillText(`${L.xv ? 'x' : 'column'} ${fmtNum(L.x0)} … ${fmtNum(L.x1)}`, W - L.pad, H - 4 * dpr);
    g.textAlign = 'left';
  }

  function plotTip(e) {
    const tip = root.querySelector('.tb-plot-tip');
    const canvas = root.querySelector('.tb-plot canvas');
    if (!tip || !canvas || !plotData) return;
    const rect = canvas.getBoundingClientRect();
    if (plotData.grid) { gridTip(e, tip, canvas, rect); return; }
    if (!plotData.values.length) return;
    const n = plotData.values.length;
    const pad = 6;
    const fx = (e.clientX - rect.left - pad) / Math.max(1, rect.width - 2 * pad);
    let i = Math.round(fx * (n - 1));
    const xv = plotData.xs && params().plot !== 'bars' ? plotData.xs : null;
    if (xv) { // the point nearest the pointer along x
      const x0 = Math.min(xv[0], xv[n - 1]);
      const x1 = Math.max(xv[0], xv[n - 1]);
      const want = x0 + fx * (x1 - x0);
      i = xv.reduce((b, x, j) => (Math.abs(x - want) < Math.abs(xv[b] - want) ? j : b), 0);
    }
    i = Math.max(0, Math.min(n - 1, i));
    const val = plotData.values[i];
    tip.textContent = `[${i}]${xv ? ` x ${fmtNum(xv[i])}` : ''} ${val === null ? '—' : formatValue({ value: val, raw: [] }, plotData.spec.type === 'ptr' || plotData.spec.type === 'rel' || plotData.spec.type === 'lohi' ? { ...plotData.spec, type: 'ptr' } : { type: 'f32' })}`;
  }

  function gridTip(e, tip, canvas, rect) {
    const dpr = devicePixelRatio || 1;
    const px = (e.clientX - rect.left) * dpr;
    const py = (e.clientY - rect.top) * dpr;
    const { v, xs, ys } = plotData.grid;
    let at = null;
    if (params().plot2d === 'heat') {
      const L = heatLayout(canvas.getContext('2d'), canvas.width, canvas.height, dpr);
      const k = Math.floor((px - L.left) / L.cw);
      const r = Math.floor((py - L.top) / L.ch);
      if (r >= 0 && r < L.rows && k >= 0 && k < L.cols) at = { r, k };
    } else {
      const L = rowsLayout(canvas.width, canvas.height, dpr);
      let k = 0;
      for (let j = 1; j < L.cols; j++) if (Math.abs(L.X(j) - px) < Math.abs(L.X(k) - px)) k = j;
      let r = -1;
      for (let j = 0; j < L.rows; j++) if (Number.isFinite(v[j][k]) && (r < 0 || Math.abs(L.Y(v[j][k]) - py) < Math.abs(L.Y(v[r][k]) - py))) r = j;
      if (r >= 0) at = { r, k };
    }
    const same = at && hover && at.r === hover.r && at.k === hover.k;
    hover = at;
    tip.textContent = at ? `[${at.r}, ${at.k}] ${ys ? `y ${fmtNum(ys[at.r])} ` : ''}${xs ? `x ${fmtNum(xs[at.k])} ` : ''}→ ${fmtNum(v[at.r][at.k])}` : '';
    if (!same) drawPlot();
  }

  // ---- toolbar ----

  function drawToolbar() {
    const r = result();
    const info = root.querySelector('.tb-info');
    const bar = root.querySelector('.rp-bar i');
    const cpuEl = root.querySelector('.tb-cpu');
    cpuEl.innerHTML = `${esc(c.name)}, base 0x${hex(base, c.addrDigits)} <a href="#" class="tb-to-dis" title="The CPU and the base are set on the Disasm page">(Disasm page)</a>${useCpuButton(data, c, ctx)}`;
    let text = '';
    let frac = 1;
    if (fjob && !fjob.flow.done) { text = `tracing the code… ${fjob.flow.instructions} instructions`; frac = 0.3; }
    else if (tjob && !tjob.done) { text = 'looking for tables…'; frac = 0.8; }
    else if (r) {
      const main = r.tables.filter((t) => !t.part);
      const fn = fitsPending() ? 'looking for functions…' : `${main.filter((t) => fitOf(t)).length} follow a function`;
      text = `${main.length} tables, ${main.filter((t) => !t.weak).length} with a bound from the code, ${fn} · ${fjob.flow.instructions} instructions traced`;
    }
    if (searchNote) { const n = params().mine.length; text = `${n} table${n === 1 ? '' : 's'} of yours`; }
    info.textContent = text;
    bar.style.width = `${Math.round(frac * 100)}%`;
    root.querySelector('.rp-bar').hidden = !!r || !!searchNote;
    // D184: a table of the user's at the selection or the position
    const add = root.querySelector('.tb-add');
    const { off, len } = newPlace();
    add.disabled = off >= data.length;
    add.textContent = `＋ Table at 0x${hex(pcOf(c, base, off), c.addrDigits)}`;
    add.title = len
      ? `A table of your own on the selection (${len} bytes): any data, read as u8 to start with — make it 2D, give it axes, export it`
      : `A table of your own at the position (${NEW_COUNT} bytes to start with; select bytes first to set its length): any data — make it 2D, give it axes, export it`;
    const kindEl = root.querySelector('.tb-kind');
    if (kindEl.value !== params().kind) kindEl.value = params().kind;
  }

  // ---- mount / render ----

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="tb-cpu muted"></span>
        <span class="rp-bar"><i></i></span>
        <span class="tb-info muted"></span>
        <label>Show <select class="tb-kind">${TABLE_KINDS.map((k) => `<option value="${k}">${esc(KIND_LABEL[k])}</option>`).join('')}</select></label>
        <input type="search" class="tb-filter" placeholder="Filter: address, name, type" aria-label="Filter the tables">
        <button type="button" class="tb-add">＋ Table</button>
      </div>
      <div class="view-body tb-body"><div class="tb-list"></div><div class="tb-detail"></div><div class="tb-msg"></div></div>`;
    root.querySelector('.tb-kind').addEventListener('change', (e) => set({ kind: e.target.value }));
    root.querySelector('.tb-filter').addEventListener('input', () => { listKey = ''; drawList(); });
    root.querySelector('.view-toolbar').addEventListener('click', (e) => {
      if (e.target.closest('.tb-to-dis')) { e.preventDefault(); ctx.dispatch({ type: 'setView', view: 'disasm' }); }
      useCpuClick(e, ctx);
      if (e.target.closest('.tb-add')) addMine();
    });
    root.querySelector('.tb-list').addEventListener('click', (e) => {
      if (e.target.closest('.tb-to-dis2')) { e.preventDefault(); ctx.dispatch({ type: 'setView', view: 'disasm' }); return; }
      const tr = e.target.closest('tr[data-off]');
      if (!tr) return;
      const off = Number(tr.dataset.off);
      const found = result()?.byOff.get(off);
      const t = found && !found.part ? found : params().mine.includes(off) ? mineTable(off) : null;
      if (t && e.target.closest('.tb-rowrec')) { openAsRecords(t); return; }
      set({ sel: off });
      if (t) ctx.dispatch({ type: 'setSelection', selection: { start: off, end: off + Math.max(1, (specOf(t).at ?? 0) + countOf(t) * strideOf(t, specOf(t))) } });
    });
    const detail = root.querySelector('.tb-detail');
    detail.addEventListener('change', onDetailChange);
    detail.addEventListener('click', onDetailClick);
    detail.addEventListener('pointermove', (e) => { if (e.target.closest('.tb-plot')) plotTip(e); });
    detail.addEventListener('pointerout', (e) => {
      if (!e.target.closest('.tb-plot') || e.relatedTarget?.closest?.('.tb-plot')) return;
      const had = hover;
      hover = null;
      const tip = root.querySelector('.tb-plot-tip');
      if (tip && plotData?.grid) tip.textContent = '';
      if (had) drawPlot();
    });
    listKey = detailKey = '';
    container.append(root);
  }

  function editSpec(t, patch, count) {
    const s = { ...specOf(t), ...patch };
    // the axes are in the byte order of the table (D184)
    if (patch.endian) for (const k of ['x', 'y']) if (s[k]) s[k] = { ...s[k], endian: patch.endian };
    const specs = new Map(params().specs);
    specs.set(t.off, s);
    set(count === undefined ? { specs: [...specs] } : { specs: [...specs], counts: [...setCount(t, count)] });
  }

  /** The address the user typed for an axis (hex CPU address, 0x optional) as a data offset, or -1. */
  function axisOffset(text) {
    const m = /^\s*(?:0x|\$)?([0-9a-f]+)h?\s*$/i.exec(text);
    if (!m) return -1;
    const o = offOf(c, base, Number.parseInt(m[1], 16));
    return Number.isInteger(o) && o >= 0 && o < data.length ? o : -1;
  }

  function onDetailChange(e) {
    const t = selected();
    if (!t) return;
    const el = e.target;
    if (el.classList.contains('tb-type')) {
      const type = el.value;
      const prev = specOf(t);
      const patch = { type };
      if (['fixed', 'bcd', 'hex', 'ptr'].includes(type)) patch.size = prev.size ?? Math.min(4, elemSize(prev) || 2);
      if (type === 'fixed') { patch.frac = Math.min(patch.size * 8, prev.frac ?? (patch.size * 8) / 2); patch.signed = prev.signed ?? true; }
      if (!SHAPED.has(type)) Object.assign(patch, { cols: undefined, order: undefined, x: undefined, y: undefined }); // D184: numbers only
      editSpec(t, patch);
    } else if (el.classList.contains('tb-size')) {
      const size = Number(el.value);
      const s = specOf(t);
      editSpec(t, { size, ...(s.type === 'fixed' ? { frac: Math.min(s.frac, size * 8) } : {}) });
    } else if (el.classList.contains('tb-frac')) {
      const v = Math.round(Number(el.value));
      if (Number.isFinite(v)) editSpec(t, { frac: Math.max(0, Math.min(specOf(t).size * 8, v)) });
    } else if (el.classList.contains('tb-step')) {
      const v = Math.round(Number(el.value));
      const s = specOf(t);
      if (!Number.isFinite(v)) return;
      const step = Math.max(elemSize(s), Math.min(MAX_STEP, v));
      // the step the type gives by itself is no setting of the user's
      const natural = strideOf(t, { ...s, step: undefined, at: undefined });
      const at = Math.min(s.at ?? 0, step - elemSize(s)) || undefined;
      editSpec(t, step === natural && !at ? { step: undefined, at: undefined } : { step, at });
    } else if (el.classList.contains('tb-at')) {
      const at = Number(el.value);
      editSpec(t, { step: strideOf(t, specOf(t)), at: at || undefined });
    } else if (el.classList.contains('tb-signed')) editSpec(t, { signed: el.checked });
    else if (el.classList.contains('tb-preset')) {
      const p = FIXED_PRESETS.find(([l]) => l === el.value);
      if (p) editSpec(t, { type: 'fixed', size: p[1], frac: p[2], signed: p[3] });
    } else if (el.classList.contains('tb-count')) {
      const v = Math.round(Number(el.value));
      if (!Number.isFinite(v) || v < 1) return;
      set({ counts: [...setCount(t, v)] });
    } else if (el.classList.contains('tb-cols')) { // D184: the columns of a 2D table (the rows stay)
      const s = specOf(t);
      const v = Math.round(Number(el.value));
      if (!Number.isFinite(v)) return;
      const cols = Math.max(2, Math.min(MAX_COLS, v));
      editSpec(t, { cols }, cols * Math.max(1, gridRows(s, countOf(t))));
    } else if (el.classList.contains('tb-rows')) {
      const v = Math.round(Number(el.value));
      if (Number.isFinite(v) && v >= 1) set({ counts: [...setCount(t, specOf(t).cols * Math.min(v, 65536))] });
    } else if (el.classList.contains('tb-order')) editSpec(t, { order: el.value === 'col' ? 'col' : undefined });
    else if (el.classList.contains('tb-ax-addr')) {
      const k = el.dataset.axis;
      const off = axisOffset(el.value);
      if (off < 0) { ctx.showMessage(`Not an address in the data: ${el.value}`, true); detailKey = ''; drawDetail(); return; }
      editSpec(t, { [k]: { ...specOf(t)[k], off } });
    } else if (el.classList.contains('tb-ax-type')) {
      const k = el.dataset.axis;
      const s = specOf(t);
      editSpec(t, { [k]: { off: s[k].off, ...(s[k].step ? { step: s[k].step } : {}), ...axisTypeOf(el.value, s.endian) } });
    } else if (el.classList.contains('tb-header')) {
      if (el.value) readHeader(t, el.value);
    }
  }

  function onDetailClick(e) {
    const t = selected();
    if (!t) return;
    const go = e.target.closest('[data-goto]');
    if (go) {
      e.preventDefault();
      ctx.dispatch({ type: 'setOffset', offset: Number(go.dataset.goto) });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
      return;
    }
    const hx = e.target.closest('[data-hex]');
    if (hx) {
      e.preventDefault();
      ctx.dispatch({ type: 'setOffset', offset: Number(hx.dataset.hex) });
      ctx.dispatch({ type: 'setView', view: 'hex' });
      return;
    }
    const en = e.target.closest('[data-endian]');
    if (en) { editSpec(t, { endian: en.dataset.endian }); return; }
    const pm = e.target.closest('[data-plot]');
    if (pm) { set({ plot: pm.dataset.plot }); return; }
    // D184: 2D, the axes, the user's tables
    const p2 = e.target.closest('[data-plot2d]');
    if (p2) { set({ plot2d: p2.dataset.plot2d }); return; }
    const sh = e.target.closest('[data-shape]');
    if (sh) {
      const s = specOf(t);
      if (sh.dataset.shape === '2' && !s.cols) {
        const n = countOf(t);
        const cols = s.x ? Math.max(2, Math.min(MAX_COLS, Math.round(Math.sqrt(n)))) : guessCols(n);
        editSpec(t, { cols, x: undefined }, cols * Math.max(1, Math.floor(n / cols)));
      } else if (sh.dataset.shape === '1' && s.cols) editSpec(t, { cols: undefined, order: undefined, x: undefined, y: undefined });
      return;
    }
    const axAdd = e.target.closest('.tb-ax-add');
    if (axAdd) {
      const s = specOf(t);
      const k = axAdd.dataset.axis;
      const a = axisLike(s);
      const before = k === 'y' && s.x ? s.x.off : startOf(t, s);
      const off = Math.max(0, before - axisCount(t, s, k) * elemSize(a));
      editSpec(t, { [k]: { off, ...a } });
      return;
    }
    const axDel = e.target.closest('.tb-ax-del');
    if (axDel) { editSpec(t, { [axDel.dataset.axis]: undefined }); return; }
    if (e.target.closest('.tb-remove')) { removeMine(t.off); return; }
    const fs = e.target.closest('.tb-fit-signed');
    if (fs) { editSpec(t, { type: fs.dataset.type }); return; }
    const fc = e.target.closest('.tb-fit-count');
    if (fc) {
      const counts = new Map(params().counts);
      counts.set(t.off, Number(fc.dataset.count));
      set({ counts: [...counts] });
      return;
    }
    if (e.target.closest('.tb-reset')) {
      set({ specs: params().specs.filter(([o]) => o !== t.off), counts: params().counts.filter(([o]) => o !== t.off) });
      return;
    }
    if (e.target.closest('.tb-hex')) {
      const s = specOf(t);
      ctx.dispatch({ type: 'setOffset', offset: t.off });
      ctx.dispatch({ type: 'setSelection', selection: { start: t.off, end: t.off + Math.max(1, (s.at ?? 0) + countOf(t) * strideOf(t, s)) } });
      ctx.dispatch({ type: 'setView', view: 'hex' });
      return;
    }
    if (e.target.closest('.tb-dis')) {
      ctx.dispatch({ type: 'setOffset', offset: t.refs[0].from });
      ctx.dispatch({ type: 'setView', view: 'disasm' });
      return;
    }
    if (e.target.closest('.tb-records')) { openAsRecords(t); return; }
    const cb = e.target.closest('.tb-copy');
    if (cb) {
      const s = specOf(t);
      const start = startOf(t, s);
      const stride = strideOf(t, s);
      const hiOff = t.pair?.hi ?? -1;
      const how = cb.dataset.copy;
      let text;
      if (how === 'c') text = tableC(data, s, { start, stride, count: countOf(t), label: nameOf(t), hiOff });
      else if (how === 'csv') text = tableCsv(data, s, { start, stride, count: countOf(t), hiOff, addrOf: (o) => `0x${hex(pcOf(c, base, o), c.addrDigits)}` });
      else text = tableSource(data, { ...t, off: start, stride }, s, { cpuId: c.id, cpuBe: c.endian === 'be', label: nameOf(t), count: countOf(t), hiOff });
      const as = { c: 'a C array', csv: 'CSV' }[how] ?? 'source';
      navigator.clipboard?.writeText(text).then(
        () => ctx.showMessage(`Copied ${nameOf(t)}: ${countOf(t)} elements as ${as}`, false),
        () => ctx.showMessage('The browser did not allow copying', true),
      );
    }
  }

  function unmount() {
    clearTimeout(timer);
    timer = 0;
    ro?.disconnect();
    ro = null;
    root?.remove();
    root = null;
    fjob = tjob = null;
    plotData = null;
    fitsOf = null;
  }

  function render(s, pipeline) {
    state = s;
    if (pipeline.data !== data) fits.clear(); // keyed by offset: of this data only
    data = pipeline.data;
    const dp = s.views.disasm;
    c = cpuById(dp.cpu);
    base = dp.base;
    const msg = root.querySelector('.tb-msg');
    const body = root.querySelector('.tb-body');
    let note = '';
    if (!data.length) note = EMPTY_NOTE_HTML;
    else if (!tablesSupported(c.id)) note = `<p>Tables are found in the code of ${esc(SUPPORTED)}.</p><p>The CPU is set on the <a href="#" class="tb-to-dis2">Disasm page</a> (now ${esc(c.name)}).</p>`;
    else if (dp.analysis === false) note = '<p>The code flow analysis is off on the <a href="#" class="tb-to-dis2">Disasm page</a>: tables are found in the traced code.</p>';
    // D184: tables of the user's own work with any CPU — then the note stands above the list instead of the page
    const mineOnly = !!note && !!data.length;
    const prevNote = searchNote;
    searchNote = mineOnly && params().mine.length ? `${note.replace(/<\/?p>/g, ' ').trim()} Your own tables (<b>＋ Table</b>) work with any CPU.` : '';
    if (searchNote !== prevNote) listKey = '';
    const blank = !!note && !searchNote;
    body.classList.toggle('tb-empty', blank);
    msg.innerHTML = blank ? `<div class="empty-note tb-note">${note}${mineOnly ? `<p>A table of your own — any data, as a list or a 2D map with its axes — works with any CPU: <b>＋ Table</b> in the toolbar adds one at the position.</p>` : ''}</div>` : '';
    for (const a of root.querySelectorAll('.tb-to-dis2')) a.addEventListener('click', (e) => { e.preventDefault(); ctx.dispatch({ type: 'setView', view: 'disasm' }); });
    if (note) {
      fjob = tjob = null;
      if (blank) {
        root.querySelector('.tb-list').innerHTML = root.querySelector('.tb-detail').innerHTML = '';
        listKey = detailKey = '';
      }
      drawToolbar();
      if (blank) { root.querySelector('.tb-info').textContent = ''; root.querySelector('.rp-bar').hidden = true; }
      else { drawList(); drawDetail(); }
      return;
    }
    const fj = flowJob(data, c.id, base, dp.entries ?? [], dp.dataRanges ?? []);
    if (fj !== fjob) { fjob = fj; tjob = null; listKey = detailKey = ''; }
    fjob.flow.userNames = new Map(dp.names ?? []);
    if (fjob.flow.done) {
      const tj = tablesJob(fjob.flow, data);
      if (tj !== tjob) { tjob = tj; listKey = detailKey = ''; }
    }
    // the fits again from the first table when the search, the types or the counts change (cached per key)
    if (!fitsOf || fitsOf[0] !== tjob || fitsOf[1] !== params().specs || fitsOf[2] !== params().counts) {
      fitsOf = [tjob, params().specs, params().counts];
      fitScan = 0;
    }
    pump();
    drawToolbar();
    drawList();
    drawDetail();
  }

  function status() {
    if (!state) return 'Tables';
    const t = selected();
    if (t) return `Tables: ${nameOf(t)} · ${specLabel(specOf(t))} × ${countOf(t)}`;
    if (!result() && !searchNote) return 'Tables: tracing the code…';
    return 'Tables: click a table';
  }

  function newFiles() {
    fjob = tjob = null;
  }

  return { id: VIEW_ID, title: 'Tables', mount, unmount, render, status, newFiles };
}
