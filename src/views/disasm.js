// Disassembly view (D59): one instruction per row from the current offset (the offset is the first
// instruction; Offset / double-click / a jump target set a hard start with the anchor). Wheel and scroller
// move by instructions; scrolling up finds the previous instruction start (core/disasm/index.js). Jump and
// data targets are links; Back returns. The selection is shared (whole instructions). Side panel: CPU,
// base address, vectors. Code map (D81): a strip with the Code score of the CPU per block of the whole data,
// computed in slices; click / drag jumps, ◀ Code / Code ▶ go to the previous / next code region.
// Code flow analysis (D107, core/analysis/flow.js), computed in slices in the background: label rows (with the
// first reference), labels instead of numbers in operands, exact instruction boundaries in traced code (other
// instruction sets of a traced path, e.g. Thumb in ARM, decode with their own decoder), untraced rows dimmed,
// traced code on the map strip; side panel: summary, Trace here / Clear entries, references, functions.

import { CPUS, cpuById, prevStart, syncForward, bytesText, readVector, linesText, pcOf, offOf, reachOf, contextAt } from '../core/disasm/index.js';
import { dataBytes } from '../core/disasm/format.js';
import { codeMapJob, findCodeRegion, rangeSummary } from '../core/analysis/codemap.js';
import { flowJob, F_START, F_CODE, L_DATA, L_LOC, labelName, functionsOf, placeName, startCovering } from '../core/analysis/flow.js';
import { codePattern } from '../core/sigpattern.js';
import { parseHexPattern, countMatches } from '../core/search.js';
import { externalSymbols, portName } from '../core/disasm/symbols.js';
import { functionContaining, tracedInsn, blockAt, nearGraph, MAX_BLOCKS, NEAR_BLOCKS } from '../core/analysis/graph.js';
import { createGraphPanel } from './disasm-graph.js';
import { createHexView } from './hex.js';
import { getPref, setPref } from '../ui/prefs.js';
import { detectBase } from '../core/analysis/base.js';
import { download } from './download.js';
import { baseName } from '../core/export.js';
import { VERSION } from '../version.js';
import { hasCodeScore } from '../core/regularity.js';
import { createRowList } from './rowlist.js';
import { createMinimap } from './minimap.js';
import { theme } from './theme.js';
import { tablesJob, mapAddress } from '../core/analysis/tables.js';
import { elemSize, strideOf, defaultSpec, readElem, formatValue } from '../core/tabletypes.js';
import { parseSymbols, symbolsToNames } from '../core/mapfile.js';

const MAX_NAMES = 4096; // as state.js keeps (MAX_PAIRS)

const VIEW_ID = 'disasm';
const MAX_COPY_LINES = 200000;
const MAX_PATTERN = 4096; // bytes of a code pattern (D179)
const HISTORY = 64;
const MAX_LEN = 16; // longest instruction of any decoder (for walking back to a traced start)
const FN_LIST = 300; // functions shown in the side panel list
const REF_LIST = 60;

const hex = (n, d = 1) => n.toString(16).toUpperCase().padStart(d, '0');

// identity of a data buffer for the code map key (a new pipeline output gets a new id)
const dataIds = new WeakMap();
let nextDataId = 1;
const dataId = (d) => {
  if (!dataIds.has(d)) dataIds.set(d, nextDataId++);
  return dataIds.get(d);
};
const CLASS_TEXT = ['fill', 'not code', 'weak code', 'code'];
const KIND_TEXT = { call: 'call', jump: 'jump', branch: 'branch', data: 'data', indexed: 'indexed read' };

/** Per code map block: whether the analysis traced any code there (D107), for the map strip. */
function tracedBlocks(flow, blockBytes, count) {
  const out = new Uint8Array(count);
  const { flags } = flow;
  for (let b = 0; b < count; b++) {
    const end = Math.min(flags.length, (b + 1) * blockBytes);
    for (let i = b * blockBytes; i < end; i++) if (flags[i] & F_CODE) { out[b] = 1; break; }
  }
  return out;
}

/** Code map strip (D81): per device row the blocks there, colored by their class; traced code (D107) on the left. */
function drawCodeMap(map, traced, out, W, H) {
  const t = theme();
  const colors = [t.codeFill, t.codeNo, t.codeWeak, t.codeYes];
  const tw = Math.max(2, Math.round(W * 0.35));
  for (let y = 0; y < H; y++) {
    const b0 = Math.floor((y * map.count) / H);
    const b1 = Math.max(b0 + 1, Math.floor(((y + 1) * map.count) / H));
    const s = rangeSummary(map, b0, b1);
    out.fill(s ? colors[s[0]] : t.bg, y * W, (y + 1) * W);
    if (traced) {
      for (let b = b0; b < b1 && b < map.count; b++) {
        if (traced[b]) { out.fill(t.codeTraced, y * W, y * W + tw); break; }
      }
    }
  }
}
const esc = (s) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Last occurrence of a hex number (any zero padding) in the operand text. */
function lastMatch(ops, value) {
  const re = new RegExp(`0x0*${value.toString(16).toUpperCase()}(?![0-9A-F])`, 'g');
  let m = null;
  for (let r = re.exec(ops); r; r = re.exec(ops)) m = r;
  return m;
}

function parseHex(text) {
  const s = text.trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]{1,12}$/i.test(s) ? Number.parseInt(s, 16) : NaN; // up to 48 bits (AArch64)
}

export function createDisasmView() {
  let ctx = null;
  let root = null;
  let list = null;
  let panel = null;
  let state = null;
  let data = new Uint8Array(0);
  /** D146: 'zx' when the data is the memory of a ZX Spectrum snapshot (an Unpack step of one in the pipeline) */
  const sysHint = () => ((state?.pipeline?.common ?? []).some((s) => s.type === 'unpack' && s.on && s.format?.startsWith('zx-')) ? 'zx' : '');
  let c = CPUS[0];
  let base = 0;
  let top = 0;          // first instruction
  let firstRow = 0;     // scroller row of `top`
  let lines = [];       // visible rows: instructions and label rows ({ label: true, off })
  let hover = '';
  let vectorsKey = null; // { c, base, data } the vectors table was built for
  let selAnchor = null; // { start, end } of the instruction where a drag started
  const history = [];
  let minimap = null;
  let job = null;       // code map job of (data, CPU)
  let jobTimer = 0;
  let mapOn = true;
  let fjob = null;      // code flow job of (data, CPU, base, entries) (D107)
  let flowTimer = 0;
  let flowOn = true;
  let traced = null;    // { version, blockBytes, blocks } for the map strip
  let panelKey = '';    // what the analysis panel shows
  let fnFilter = '';
  let graph = null;     // function graph panel (D108)
  let graphCache = new Map(); // `${flow version}/${entry}` -> function graph
  let graphFlow = null; // the flow graphCache belongs to
  let near = null; // D133: { graph, part } the part of a large function shown near the cursor
  let graphEntry = null; // D133: the entry of the function in the graph now
  // D143: a Hex pane under the listing / graph (its own instance of the Hex view, shared position and selection)
  let hexPane = null;
  let hexHost = null;
  let splitter = null;
  let lastPane = 'dis'; // where the last click was: Ctrl+C copies from there
  let lastGraphOff = -1; // the offset the graph showed last
  let baseResult = null; // base detection (D110): { key: data/CPU, list: candidates or null while running }
  // the user's edits (D111): names and comments as Maps (rebuilt when the params change), data ranges
  let edits = { names: null, comments: null, nameMap: new Map(), commentMap: new Map(), ranges: [] };

  let editsVersion = 0;
  function syncEdits(params) {
    if (params.names !== edits.names) { edits = { ...edits, names: params.names, nameMap: new Map(params.names ?? []) }; editsVersion++; }
    if (params.comments !== edits.comments) { edits = { ...edits, comments: params.comments, commentMap: new Map(params.comments ?? []) }; editsVersion++; }
    edits.ranges = params.dataRanges ?? [];
  }

  /** The user's data range [start, end) covering `o`, or null. */
  function dataRangeAt(o) {
    const rs = edits.ranges;
    let lo = 0;
    let hi = rs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rs[mid][1] <= o) lo = mid + 1;
      else if (rs[mid][0] > o) hi = mid - 1;
      else return rs[mid];
    }
    return null;
  }

  const hasLabel = (fl, o) => !!fl && (fl.labels.has(o) || edits.nameMap.has(o));

  // ---- tables read by the code (D154): data rows in their element type ----

  let tabIndex = null; // { res, specs, counts, ranges: [[start, end, table, spec, elemSize, stride]], starts: Set }

  /** The tables of the finished analysis as ranges, when the Tables box is on (null otherwise / not yet). */
  function tableIndex() {
    const fl = flowNow();
    if (!fl?.done || state?.views[VIEW_ID].tables === false) return null;
    const tj = tablesJob(fl, data);
    if (!tj.done) return null;
    const tp = state.views.tables;
    if (tabIndex?.res === tj.result && tabIndex.specs === tp.specs && tabIndex.counts === tp.counts && tabIndex.c === c) return tabIndex;
    const specs = new Map(tp.specs);
    const counts = new Map(tp.counts);
    const ranges = [];
    for (const t of tj.result.tables) {
      if (t.part === 'word' || t.part === 'field') continue;
      const owner = t.part === 'hi' ? tj.result.byOff.get(t.owner) ?? t : t;
      const s = t.part === 'hi' ? { type: 'u8', endian: 'le' } : specs.get(t.off) ?? defaultSpec(t, c);
      const es = s.type === 'lohi' ? 1 : elemSize(s);
      const stride = t.part === 'hi' ? 1 : strideOf(t, s);
      const n = counts.get(owner.off) ?? owner.count;
      ranges.push([t.off, Math.min(data.length, t.off + n * stride), t, s, es, stride]);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i + 1 < ranges.length; i++) if (ranges[i][1] > ranges[i + 1][0]) ranges[i][1] = ranges[i + 1][0]; // no overlaps
    tabIndex = { res: tj.result, specs: tp.specs, counts: tp.counts, c, ranges: ranges.filter((r) => r[1] > r[0]), starts: new Set(ranges.map((r) => r[0])) };
    return tabIndex;
  }

  /** The table range covering o, or null. */
  function tableAt(o) {
    const rs = tabIndex?.ranges;
    if (!rs) return null;
    let lo = 0;
    let hi = rs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rs[mid][1] <= o) lo = mid + 1;
      else if (rs[mid][0] > o) hi = mid - 1;
      else return rs[mid];
    }
    return null;
  }

  /**
   * The table row covering p: [start, end). As many whole elements as the bytes column holds (the CPU's longest
   * instruction), at least one; a record (elements spread out) in pieces of that size.
   */
  function rowSpan(tr, p) {
    const [start, end, , , es, stride] = tr;
    const room = Math.max(1, c.maxLen);
    if (stride !== es) {
      const rec = start + Math.floor((p - start) / stride) * stride;
      const s0 = rec + Math.floor((p - rec) / room) * room;
      return [s0, Math.min(end, rec + stride, s0 + room)];
    }
    const rb = Math.max(es, Math.floor(room / es) * es);
    const s0 = start + Math.floor((p - start) / rb) * rb;
    return [s0, Math.min(end, s0 + rb)];
  }

  /** The start of the table row covering p (for scrolling up), or -1. */
  function tableRowStart(p) {
    const tr = tableAt(p);
    return tr ? rowSpan(tr, p)[0] : -1;
  }

  const TYPED = new Set(['s8', 's16', 's32', 'f32', 'f64', 'fixed', 'bcd', 'rel', 'ptr', 'lohi']);

  /** One data row of a table from o (inside range tr): db / dw / dd in the CPU's order, typed values as a note. */
  function tableRow(fl, o, tr) {
    const [start, , t, s, es, stride] = tr;
    let len = rowSpan(tr, o)[1] - o;
    for (let k = 1; k < len; k++) if (hasLabel(fl, o + k) || fl.flags[o + k] & F_START) { len = k; break; }
    const sameOrder = es === 1 || (s.endian === 'be') === (c.endian === 'be');
    const words = stride === es && es <= 4 && es !== 3 && sameOrder && (o - start) % es === 0 && len % es === 0;
    let mn = 'db';
    let ops;
    if (words && es > 1) {
      mn = es === 2 ? 'dw' : 'dd';
      const vals = [];
      for (let k = 0; k < len; k += es) {
        let v = 0;
        for (let b = 0; b < es; b++) v = v * 256 + data[o + k + (c.endian === 'be' ? b : es - 1 - b)];
        vals.push(`0x${hex(v, es * 2)}`);
      }
      ops = vals.join(',');
    } else ops = [...data.subarray(o, o + len)].map((b) => `0x${hex(b, 2)}`).join(',');
    let note = '';
    if (TYPED.has(s.type) && stride === es && (o - start) % es === 0) {
      const out = [];
      for (let k = 0; k + es <= len; k += es) {
        const i = (o + k - start) / stride;
        const e = readElem(data, start, i, s, stride, s.type === 'lohi' ? t.pair?.hi ?? -1 : -1);
        out.push(formatValue(e, s, (v) => {
          const to = mapAddress(tabIndex?.res.copies, c, base, data.length, es <= 2 && c.addrMask > 0xffff ? (t.addr & ~0xffff) + v : v);
          return to >= 0 && fl.labels.has(to) ? labelName(fl, to) : null;
        }));
      }
      note = out.join(', ');
    }
    return { off: o, pc: pcOf(c, base, o), len, mn, ops, cpu: c, traced: true, tableRow: true, note, comment: edits.commentMap.get(o) };
  }
  let graphClickOff = -1; // the offset the user clicked in the graph (no recentering for it)

  /** The analysis result when it has traced something (possibly still growing), else null. */
  const flowNow = () => (flowOn && fjob && fjob.flow.instructions > 0 ? fjob.flow : null);

  // ---- lines ----

  /**
   * Rows from offset `start`: label rows (when `labels`) and instructions. Traced instruction starts decode with
   * the decoder and context of their path; untraced bytes decode linearly but never into a traced instruction
   * (the bytes before it become a data row).
   */
  function buildLines(start, count, labels = true, asData = false) {
    const out = [];
    const fl = flowNow();
    let o = start;
    let lctx = c.newContext ? contextAt(c, data, start, Math.floor(state.anchorBits / 8), base) : undefined;
    while (out.length < count && o < data.length) {
      if (labels && hasLabel(fl, o)) out.push({ label: true, off: o });
      if (out.length >= count) break;
      const ur = dataRangeAt(o);
      if (ur) { // marked as data by the user (D111): up to 8 bytes a row, a new row at each label
        let len = 1;
        while (len < 8 && o + len < ur[1] && !hasLabel(fl, o + len)) len++;
        const bytes = [...data.subarray(o, o + len)].map((b) => `0x${hex(b, 2)}`).join(',');
        out.push({ off: o, pc: pcOf(c, base, o), len, mn: 'db', ops: bytes, cpu: c, traced: true, userData: true, comment: edits.commentMap.get(o) });
        o += len;
        continue;
      }
      const item = fl?.items.get(o);
      if (item?.args && o + item.size <= data.length) { // inline arguments after a call (D213, Ford 8061 / 8065)
        out.push({ off: o, pc: pcOf(c, base, o), len: item.size, mn: 'db', cpu: c, traced: true, item: true,
          ops: [...data.subarray(o, o + item.size)].map((b) => `0x${hex(b, 2)}`).join(','), comment: edits.commentMap.get(o) ?? 'arguments of the call' });
        o += item.size;
        continue;
      }
      if (item && o + item.size <= data.length) { // a jump table entry (D109): data, with its target
        let v = 0;
        for (let k = 0; k < item.size; k++) v = v * 256 + data[o + (c.endian === 'be' ? k : item.size - 1 - k)];
        const tc = item.to >= 0 && fl.modeAt.has(item.to) ? cpuById(fl.modeAt.get(item.to)) : c;
        const tpc = item.to >= 0 ? pcOf(tc, base, item.to) : undefined;
        out.push({
          off: o, pc: pcOf(c, base, o), len: item.size, mn: ['', 'db', 'dw', '', 'dd'][item.size], cpu: c, traced: true, item: true,
          ops: `0x${hex(v, item.size * 2)}${tpc !== undefined ? ` ; 0x${hex(tpc)}` : ''}`, ...(tpc !== undefined ? { target: tpc, kind: 'jump' } : {}),
        });
        o += item.size;
        continue;
      }
      const tr = fl && !(fl.flags[o] & F_START) ? tableAt(o) : null;
      if (tr) { // a table read by the code (D154)
        const row = tableRow(fl, o, tr);
        out.push(row);
        o += row.len;
        continue;
      }
      if (fl && fl.flags[o] & F_START) {
        const cc = fl.modeAt.has(o) ? cpuById(fl.modeAt.get(o)) : c;
        const saved = fl.ctxAt.get(o);
        const pc = pcOf(cc, base, o);
        const d = cc.decode(data, o, pc, saved ? { ...saved } : undefined);
        const len = d.len || cc.align;
        const res = fl.resolved.get(o); // the targets of an indirect jump / call (D109)
        out.push({ off: o, pc, ...d, len, cpu: cc, traced: true, ...(res ? { resolved: res } : {}), comment: edits.commentMap.get(o) });
        o += len;
        if (lctx && saved) Object.assign(lctx, saved); // linear decoding after it goes on from there
        continue;
      }
      const pc = pcOf(c, base, o);
      if (asData && fl) { // export (D111): what the analysis did not reach is data, 16 bytes a row
        let len = 1;
        while (len < 16 && o + len < data.length && !(fl.flags[o + len] & F_START) && !hasLabel(fl, o + len) && !dataRangeAt(o + len) && !fl.items.has(o + len) && !tableAt(o + len)) len++;
        out.push({ off: o, pc, len, mn: 'db', ops: [...data.subarray(o, o + len)].map((b) => `0x${hex(b, 2)}`).join(','), cpu: c, traced: false, comment: edits.commentMap.get(o) });
        o += len;
        continue;
      }
      let d = c.decode(data, o, pc, lctx);
      let len = d.len || c.align;
      // never into a traced instruction or the user's data
      for (let k = 1; k < len && o + k < data.length; k++) {
        if ((fl && fl.flags[o + k] & F_START) || dataRangeAt(o + k) || tableAt(o + k)) { d = dataBytes(data, o, k); len = k; break; }
      }
      out.push({ off: o, pc, ...d, len, cpu: c, traced: false, comment: edits.commentMap.get(o) });
      o += len;
    }
    return out;
  }

  /** An instruction start at or before `o` that respects traced code (inside a traced instruction: its start). */
  function snap(o) {
    const fl = flowNow();
    if (!fl || o >= data.length) return o;
    const s = startCovering(fl, o, MAX_LEN);
    return s >= 0 ? s : o;
  }

  /**
   * The operand text with the target shown as its label (when it has one): { html, text, raw, sys }. raw: the operands
   * as decoded; sys: { name, addr } when a system name (a routine, a variable, an I/O port) stands for an address.
   */
  function operands(l) {
    let text = l.ops ?? '';
    let html = esc(text);
    const raw = text;
    const sym = externalSymbols(data, c.id, sysHint());
    // an I/O port of the system in an in / out instruction (WonderSwan, D147)
    if (sym?.ports && (l.mn === 'in' || l.mn === 'out')) {
      const pm = /0x[0-9a-f]+/i.exec(text);
      const pn = pm ? portName(sym, Number.parseInt(pm[0], 16), l.mn === 'out') : null;
      if (pn) {
        const before = text.slice(0, pm.index);
        const after = text.slice(pm.index + pm[0].length);
        html = `${esc(before)}<span class="da-ext" title="${esc(`I/O port ${pm[0]}: ${sym.system} ${pn}`)}">${esc(pn)}</span><span class="da-ext-addr"> ${esc(pm[0])}</span>${esc(after)}`;
        return { html, text: `${before}${pn}${after}`, raw, sys: { name: pn, addr: pm[0] } };
      }
    }
    if (l.target === undefined) return { html, text, raw, sys: null };
    const t = `0x${hex(l.target)}`;
    // link the operand that shows the target (the last one; abs.w shows the 16-bit form)
    const m = lastMatch(text, l.target) ?? (l.target > 0xffff ? lastMatch(text, l.target & 0xffff) : null);
    const lc = l.cpu ?? c;
    const switchCpu = l.switchTo && lc.modes?.[l.switchTo] ? lc.modes[l.switchTo] : null;
    const fl = flowNow();
    const tcpu = switchCpu ? cpuById(switchCpu) : lc;
    let toff = offOf(tcpu, base, l.target);
    const reach = reachOf(c, data, base);
    // D158: a mirror of the memory map or a copy of the data in RAM (V810) is the data there
    if ((toff < 0 || toff >= reach) && tcpu.id === 'v810') { const m = mapAddress(fl?.copies, tcpu, base, reach, l.target); if (m >= 0) toff = m; }
    const outside = toff < 0 || toff >= reach;
    // outside the data (D126): the name of a system routine when the data says which system (MSX BIOS); system
    // variables in the data have their names too (ZX Spectrum, D146)
    const sysName = (outside ? sym?.names : sym?.inside)?.get(l.target) ?? null;
    const name = sysName ?? (!outside && fl ? labelName(fl, toff) : null);
    // a traced target decodes with the right instruction set already: no CPU switch
    const sw = switchCpu && !(fl && fl.flags[toff] & F_START) ? ` data-cpu="${switchCpu}"` : '';
    const swTitle = sw ? ` (${cpuById(switchCpu).name})` : '';
    if (m) {
      const shown = name ?? m[0];
      const title = outside ? `${t} is outside the data${sysName ? `: ${sym.system} ${sysName}` : ''}` : `Go to ${t}${sysName ? ` (${sym.system} ${sysName})` : ''}${swTitle}`;
      // a system name keeps its address next to it (the address is what the bytes say)
      const addr = sysName ? `<span class="da-ext-addr"> ${esc(m[0])}</span>` : '';
      html = `${esc(text.slice(0, m.index))}<span class="da-link${outside ? ' da-ext' : ''}" data-t="${l.target}"${sw} title="${esc(title)}">${esc(shown)}</span>${addr}${esc(text.slice(m.index + m[0].length))}`;
      if (name) text = `${text.slice(0, m.index)}${name}${text.slice(m.index + m[0].length)}`;
    }
    return { html, text, raw, sys: m && sysName ? { name: sysName, addr: m[0] } : null };
  }

  /** Comment of an indirect jump / call with resolved targets (D109): "; → loc_1234" or the first few of a table. */
  function resolvedHtml(l) {
    const fl = flowNow();
    if (!fl || !l.resolved) return '';
    const t = l.resolved.targets;
    const links = t.slice(0, 3).map((to) => {
      const tc = fl.modeAt.has(to) ? cpuById(fl.modeAt.get(to)) : c;
      const tpc = pcOf(tc, base, to);
      return `<span class="da-link" data-t="${tpc}" title="Go to 0x${hex(tpc)}">${esc(labelName(fl, to) ?? `0x${hex(tpc)}`)}</span>`;
    });
    const more = t.length > 3 ? ` +${t.length - 3} more` : '';
    return `<span class="da-comment">; → ${links.join(', ')}${more}</span>`;
  }

  /** Text of resolvedHtml for copying. */
  function resolvedText(l) {
    const fl = flowNow();
    if (!fl || !l.resolved) return '';
    const t = l.resolved.targets;
    return `  ; → ${t.slice(0, 3).map((to) => labelName(fl, to) ?? `0x${hex(to)}`).join(', ')}${t.length > 3 ? ` +${t.length - 3} more` : ''}`;
  }

  /** Comment of a label row: its first reference (a link there) and how many more. */
  function refComment(fl, off) {
    const refs = fl.refs.get(off);
    if (!refs?.length) return '';
    const r = refs[0];
    const rc = fl.modeAt.has(r.from) ? cpuById(fl.modeAt.get(r.from)) : c;
    const rpc = pcOf(rc, base, r.from);
    const more = refs.length > 1 ? ` +${refs.length - 1} more (select the label to list them)` : '';
    return `; ref: <span class="da-link" data-t="${rpc}" title="Go to 0x${hex(rpc)}">${esc(placeName(fl, r.from))}</span> (${KIND_TEXT[r.kind] ?? r.kind})${esc(more)}`;
  }

  /** Selects the instruction at a label (the side panel then lists its references, D107). */
  function selectAt(off) {
    const l = buildLines(off, 1, false)[0];
    if (!l) return;
    ctx.dispatch({ type: 'setSelection', selection: { start: off, end: off + (l.len || c.align) } });
    ctx.dispatch({ type: 'setPositionBits', bits: off * 8 });
  }

  // ---- rows ----

  function createRow() {
    const row = document.createElement('div');
    row.className = 'dis-row';
    for (const cls of ['da-addr', 'da-bytes', 'da-mn', 'da-ops']) {
      const s = document.createElement('span');
      s.className = cls;
      row.append(s);
    }
    return row;
  }

  function fillRow(row, r) {
    const [addr, bytes, mn, ops] = row.children;
    if (r < 0) {
      addr.textContent = '000000';
      bytes.textContent = '00';
      mn.textContent = 'nop';
      ops.textContent = '';
      return;
    }
    const l = lines[r - firstRow];
    if (!l) {
      row.hidden = true;
      return;
    }
    if (l.label) {
      const fl = flowNow();
      delete row.dataset.off;
      delete row.dataset.end;
      const lc = fl?.modeAt.has(l.off) ? cpuById(fl.modeAt.get(l.off)) : c;
      addr.textContent = hex(pcOf(lc, base, l.off), c.addrDigits);
      bytes.textContent = '';
      mn.textContent = '';
      const comment = fl ? refComment(fl, l.off) : '';
      ops.innerHTML = `<span class="da-label" data-label="${l.off}" title="Select it: the side panel lists its references">${esc(fl ? `${labelName(fl, l.off)}:` : '')}</span>${comment ? `<span class="da-comment">${comment}</span>` : ''}`;
      row.className = 'dis-row dis-label';
      return;
    }
    row.dataset.off = String(l.off);
    row.dataset.end = String(l.off + l.len);
    const lc = l.cpu ?? c;
    addr.textContent = hex(l.pc, c.addrDigits);
    bytes.textContent = bytesText(lc, data, l.off, l.len);
    mn.textContent = l.mn;
    ops.innerHTML = operands(l).html + resolvedHtml(l) + (l.note ? `<span class="da-comment">; ${esc(l.note)}</span>` : '') + (l.comment ? `<span class="da-comment da-user">; ${esc(l.comment)}</span>` : '');
    const sel = state?.selection;
    const selected = sel && l.off < sel.end && l.off + l.len > sel.start;
    const end = l.kind === 'jump' || l.kind === 'return' || l.kind === 'stop';
    const dim = !l.traced && flowNow();
    row.className = `dis-row${selected ? ' sel' : ''}${l.off * 8 === state?.anchorBits ? ' pos' : ''}${end ? ' flow-end' : ''}${l.invalid ? ' invalid' : ''}${l.undoc ? ' undoc' : ''}${dim ? ' untraced' : ''}`;
  }

  // ---- navigation ----

  function moveTo(o) {
    if (o !== top) {
      top = o;
      ctx.dispatch({ type: 'setPositionBits', bits: o * 8 });
    }
  }

  /** Wheel: d instructions down (d > 0) or up. */
  function step(d) {
    if (!data.length) return;
    const anchor = Math.floor(state.anchorBits / 8);
    let o = top;
    if (d > 0) {
      const ls = buildLines(top, d + 1, false);
      o = ls.length > d ? ls[d].off : ls[ls.length - 1]?.off ?? top;
    } else {
      const fl = flowNow();
      for (let i = 0; i < -d && o > 0; i++) {
        let s = fl ? startCovering(fl, o - 1, MAX_LEN) : -1;
        // a jump table entry ends here (D109)
        if (s < 0 && fl) for (const size of [1, 2, 4]) if (fl.items.get(o - size)?.size === size) { s = o - size; break; }
        if (s < 0 && fl) s = tableRowStart(o - 1); // a table row (D154)
        o = s >= 0 ? s : snap(prevStart(c, data, o, anchor, base));
      }
    }
    moveTo(o);
  }

  /** Scroller: rows are bytes / average length; the position resynchronizes to an instruction start. */
  function scrollToRow(row) {
    if (!data.length || row === firstRow) return;
    const anchor = Math.floor(state.anchorBits / 8);
    let o = syncForward(c, data, row * c.avgLen, anchor, base);
    if (o >= data.length) o = prevStart(c, data, data.length, anchor, base);
    moveTo(snap(o));
  }

  /** Jump to a CPU address; `cpu` switches the decoder (ARM ↔ Thumb, D72). Back returns to both. */
  function goTo(target, cpu = null) {
    const tc = cpu ? cpuById(cpu) : c;
    let off = offOf(tc, base, target);
    if ((off < 0 || off >= reachOf(c, data, base)) && tc.id === 'v810') { // D158: a mirror or a copy in RAM
      const m = mapAddress(flowNow()?.copies, tc, base, reachOf(c, data, base), target);
      if (m >= 0) off = m;
    }
    if (off < 0 || off >= reachOf(c, data, base)) {
      const name = externalSymbols(data, c.id, sysHint())?.names.get(target);
      ctx.showMessage(`0x${hex(target)} is outside the data (base 0x${hex(base)})${name ? `: ${externalSymbols(data, c.id, sysHint()).system} ${name}` : ''}`, true);
      return;
    }
    goToOffset(off, cpu);
  }

  function goToOffset(off, cpu = null) {
    history.push({ offset: state.offset, cpu: c.id });
    if (history.length > HISTORY) history.shift();
    const next = cpu ? cpuById(cpu) : c;
    if (next !== c) ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { cpu: next.id } });
    const isStart = flowNow()?.flags[off] & F_START;
    ctx.dispatch({ type: 'setOffset', offset: isStart ? off : off - (off % next.align) });
  }

  // ---- selection (whole instructions) ----

  function rowAt(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.dis-row');
    if (!t || t.hidden || t.dataset.off === undefined) return null;
    return { start: Number(t.dataset.off), end: Number(t.dataset.end) };
  }

  function attachSelection(el) {
    const select = (a, b) => ctx.dispatch({ type: 'setSelection', selection: { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) } });
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.da-link')) return;
      const r = rowAt(e);
      if (!r) return;
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // synthetic event
      }
      const sel = state.selection;
      selAnchor = e.shiftKey && sel ? (r.start >= sel.start ? { start: sel.start, end: sel.start + 1 } : { start: sel.end - 1, end: sel.end }) : r;
      select(selAnchor, r);
    });
    el.addEventListener('pointermove', (e) => {
      const r = rowAt(e);
      if (selAnchor && e.buttons & 1) {
        if (r) select(selAnchor, r);
        return;
      }
      const fl = flowNow();
      const where = r && fl && fl.flags[r.start] & F_START ? ` · ${placeName(fl, r.start)}` : '';
      const text = r ? `cursor 0x${hex(pcOf(c, base, r.start), c.addrDigits)} (offset 0x${hex(r.start)}, ${r.end - r.start} bytes)${where}` : '';
      if (text !== hover) {
        hover = text;
        ctx.refreshStatus();
      }
    });
    const end = () => {
      selAnchor = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => {
      if (hover) {
        hover = '';
        ctx.refreshStatus();
      }
    });
    el.addEventListener('click', (e) => {
      const link = e.target.closest('.da-link');
      if (link) { goTo(Number(link.dataset.t), link.dataset.cpu ?? null); return; }
      const lab = e.target.closest('[data-label]');
      if (lab) selectAt(Number(lab.dataset.label));
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('.da-link')) return;
      const r = rowAt(e);
      if (r) ctx.dispatch({ type: 'setOffset', offset: r.start });
    });
  }

  // ---- background jobs: code map (D81), code flow (D107) ----

  /** runs the job in slices between frames until it is done, redrawing as it grows */
  function pumpJob() {
    if (jobTimer || !job || job.map.done) return;
    jobTimer = setTimeout(() => {
      jobTimer = 0;
      if (!job || !root) return;
      const t0 = performance.now();
      while (!job.map.done && performance.now() - t0 < 12) job.step(256);
      ctx.requestRender();
      pumpJob();
    }, 0);
  }

  function pumpFlow() {
    // after the analysis, the tables it reads (D154) when they are shown
    const tj = () => (fjob?.flow.done && state?.views[VIEW_ID].tables !== false ? tablesJob(fjob.flow, data) : null);
    if (flowTimer || !fjob || (fjob.flow.done && (tj()?.done ?? true))) return;
    flowTimer = setTimeout(() => {
      flowTimer = 0;
      if (!fjob || !root) return;
      const t0 = performance.now();
      while (!fjob.flow.done && performance.now() - t0 < 12) fjob.step(4000);
      const j = tj();
      while (j && !j.done && performance.now() - t0 < 12) j.step(6000);
      ctx.requestRender();
      pumpFlow();
    }, 0);
  }

  function renderMap() {
    const scored = hasCodeScore(c.id); // no Code score table for this CPU: no map (D90)
    const box = root.querySelector('.d-map');
    box.disabled = !scored;
    box.checked = mapOn && scored;
    box.parentElement.title = scored ? 'Strip with the Code score of this CPU over the whole data' : `No Code score for ${c.name} yet (no code corpus)`;
    const on = mapOn && scored && data.length > 0;
    minimap.el.hidden = !on;
    root.querySelector('.d-prev-code').disabled = !on;
    root.querySelector('.d-next-code').disabled = !on;
    panel.querySelector('.d-legend').hidden = !on;
    if (!on) { job = null; return; }
    const nextJob = codeMapJob(data, c.id);
    if (nextJob !== job) job = nextJob;
    pumpJob();
    const m = job.map;
    // traced code per block, once the analysis is complete
    const fl = flowNow();
    if (!fl || !fl.done) traced = null;
    else if (!traced || traced.flow !== fl || traced.blockBytes !== m.blockBytes) traced = { flow: fl, blockBytes: m.blockBytes, blocks: tracedBlocks(fl, m.blockBytes, m.count) };
    const last = lines[lines.length - 1];
    const bottom = last ? (last.off + (last.len ?? 0)) / data.length : 0;
    const key = `${dataId(data)}/${c.id}/${Math.round(job.progress * 1000)}/${traced ? `${base}/${fl.instructions}` : '-'}`;
    minimap.update(key, (out, W, H) => drawCodeMap(m, traced?.blocks, out, W, H), top / data.length, bottom);
    const legend = panel.querySelector('.code-note');
    legend.textContent = `${c.name} · blocks of ${m.blockBytes} bytes${m.done ? '' : ` · ${Math.round(job.progress * 100)} %`}`;
    for (const el of panel.querySelectorAll('.d-legend-traced')) el.hidden = !traced;
  }

  function jumpToCode(dir) {
    if (!job) return;
    const off = findCodeRegion(job.map, state.offset, dir);
    if (off < 0) {
      ctx.showMessage(job.map.done ? `No ${dir > 0 ? 'next' : 'previous'} code region for ${c.name}` : 'The code map is not complete yet', !job.map.done);
      return;
    }
    ctx.dispatch({ type: 'setOffset', offset: off - (off % c.align) });
  }

  function mapHover(e) {
    if (!job || !data.length) return;
    const r = minimap.el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    const m = job.map;
    const H = Math.max(1, r.height);
    const b0 = Math.floor(f * m.count);
    const b1 = Math.max(b0 + 1, Math.floor((f + 1 / H) * m.count));
    const s = rangeSummary(m, b0, b1);
    let text = s ? `map 0x${hex(b0 * m.blockBytes)}–0x${hex(Math.min(data.length, b1 * m.blockBytes) - 1)}: ${CLASS_TEXT[s[0]]}${s[0] ? ` (${s[1].toFixed(2)} bits/byte)` : ''}` : 'map: not computed yet';
    if (traced) {
      let any = false;
      for (let b = b0; b < b1 && b < m.count; b++) if (traced.blocks[b]) any = true;
      if (any) text += ' · traced code';
    }
    if (text !== hover) {
      hover = text;
      ctx.refreshStatus();
    }
  }

  // ---- function graph (D108) ----

  function blockHtml(b) {
    const fl = flowNow();
    const name = hasLabel(fl, b.start) ? labelName(fl, b.start) : null;
    const head = name ? `<div class="g-head" data-off="${b.start}" title="Select it: the side panel lists its references">${esc(name)}:</div>` : '';
    return head + b.insns.map((ins) => {
      const cm = edits.commentMap.get(ins.off);
      return `<div class="g-line" data-off="${ins.off}"><span class="g-addr">${hex(ins.pc, c.addrDigits)}</span><span class="g-mn">${esc(ins.mn)}</span><span class="g-ops">${operands(ins).html}</span>${cm ? `<span class="da-comment da-user">; ${esc(cm)}</span>` : ''}</div>`;
    }).join('');
  }

  function renderGraph(s, params) {
    if (!flowOn) { graph.message('Turn on Analysis (toolbar) to see the graph of a function.'); return; }
    const fl = fjob?.flow;
    if (!fl || !fl.done) { graph.message('Tracing the code…'); return; }
    if (!fl.instructions) { graph.message('Nothing traced: no vector of this CPU points into the data. Switch to List and use Trace here at code.'); return; }
    if (graphFlow !== fl) { graphCache = new Map(); graphFlow = fl; }
    const off = snap(Math.min(s.offset, data.length - 1));
    // the function on screen stays while it holds the cursor: a block shared by two functions (a jump into
    // another one's code) would otherwise switch to the nearest function start below, e.g. after a stub (D133)
    const shownGraph = graphEntry !== null ? graphCache.get(`${fl.version}/${graphEntry}`) : null;
    const fc = shownGraph && blockAt(shownGraph, off) >= 0 ? { entry: graphEntry, graph: shownGraph } : functionContaining(fl, data, off, graphCache);
    if (!fc) {
      graph.message(`0x${hex(pcOf(c, base, off), c.addrDigits)} is not in a traced function. Pick one in Functions (side panel), or go to traced code (rows not dimmed in List).`);
      return;
    }
    if (fc.graph.tooBig) {
      graph.message(`${labelName(fl, fc.entry)} has more than ${MAX_BLOCKS} blocks, too many to draw. Use List.`);
      return;
    }
    // D133: a function larger than the near part is shown around the cursor unless Whole is chosen; the part
    // stays while the cursor moves inside it, and is made again around the new block when the cursor leaves it
    const full = fc.graph;
    const n = full.blocks.length;
    const scope = params.graphScope ?? 'near';
    graph.scope(scope, n <= NEAR_BLOCKS);
    let shown = full;
    let title = `${labelName(fl, fc.entry)} · ${n} block${n > 1 ? 's' : ''}`;
    if (scope === 'near' && n > NEAR_BLOCKS) {
      const at = blockAt(full, off);
      if (!near || near.graph !== full || !near.part.near.keep.has(at)) near = { graph: full, part: nearGraph(full, at) };
      shown = near.part;
      title = `${labelName(fl, fc.entry)} · ${near.part.near.keep.size} of ${n} blocks, near the cursor`;
    }
    const key = `${dataId(data)}/${c.id}/${base}/${fl.version}/${fc.entry}/${editsVersion}/${shown === full ? 'whole' : `near${shown.near.center}`}`;
    const recenter = off !== lastGraphOff && off !== graphClickOff;
    graphEntry = fc.entry;
    graph.show(key, shown, title, off, recenter);
    lastGraphOff = off;
    graph.highlight(off, s.selection);
  }

  // ---- base detection (D110) ----

  function detect() {
    if (!data.length) return;
    const key = `${dataId(data)}/${c.id}`;
    const d = data;
    const cpuId = c.id;
    baseResult = { key, list: null };
    ctx.requestRender();
    ctx.showMessage('Detecting the base…', false);
    setTimeout(() => { // let the message paint first
      const map = job?.map.done && job.map.cpu === cpuId ? job.map : undefined;
      const list = detectBase(d, cpuId, { map });
      if (baseResult?.key !== key) return;
      baseResult = { key, list };
      ctx.showMessage(list.length ? `Base candidates: best 0x${hex(list[0].base)}` : 'No base found: too few absolute addresses or function starts', !list.length);
      ctx.requestRender();
    }, 30);
  }

  function renderBaseResult() {
    const box = panel.querySelector('.d-base-result');
    const show = baseResult && baseResult.key === `${dataId(data)}/${c.id}`;
    box.hidden = !show;
    if (!show) return;
    const tb = panel.querySelector('.d-base-list');
    if (!baseResult.list) { tb.innerHTML = '<tr><td class="muted">detecting…</td></tr>'; return; }
    if (!baseResult.list.length) { tb.innerHTML = '<tr><td class="muted">none found</td></tr>'; return; }
    const best = baseResult.list[0].score;
    const html = baseResult.list.slice(0, 5).map((r, i) => {
      // the best: how sure (far above chance or not); the others: only whether they come close to it
      const strength = i === 0 ? (r.score >= 10 ? 'strong' : r.score >= 5 ? 'some evidence' : 'weak') : r.score >= 0.7 * best ? 'close' : '';
      const cur = r.base === base ? ' <span class="muted">(current)</span>' : '';
      return `<tr><td class="mono">0x${hex(r.base, c.addrDigits)}${cur}</td><td>${r.hits} / ${r.inside} <span class="muted">${strength}</span></td>
        <td><button type="button" data-base="${r.base}"${r.base === base ? ' disabled' : ''}>Apply</button></td></tr>`;
    }).join('');
    if (tb.innerHTML !== html) tb.innerHTML = html;
  }

  // ---- side panel ----

  function renderPanel() {
    if (vectorsKey && vectorsKey.c === c && vectorsKey.base === base && vectorsKey.data === data) return;
    vectorsKey = { c, base, data };
    const rows = c.vectors().map((v) => {
      const value = readVector(c, data, base, v);
      const off = value === null ? -1 : offOf(c, base, value);
      const inside = !v.data && off >= 0 && off < data.length;
      const where = v.at !== undefined ? ` title="Stored at 0x${hex(v.at, c.addrDigits)}"` : '';
      const val = value === null ? '<span class="muted">outside</span>' : `<span class="mono">0x${hex(value, c.addrDigits)}</span>`;
      const go = inside ? `<button type="button" data-go="${value}" title="Disassemble from 0x${hex(value)}">Go</button>` : '';
      return `<tr${where}><td>${esc(v.name)}</td><td>${val}</td><td>${go}</td></tr>`;
    });
    panel.querySelector('.d-vectors').innerHTML = rows.join('');
  }

  /** The offset whose references the panel lists: the selection start, else the first instruction shown. */
  function focusOffset() {
    const sel = state.selection;
    if (sel && sel.start < data.length) return sel.start;
    return lines.find((l) => !l.label)?.off ?? top;
  }

  function renderAnalysisPanel(params) {
    const box = panel.querySelector('.d-analysis');
    box.hidden = !flowOn || !data.length;
    if (box.hidden) return;
    const fl = fjob?.flow;
    const entries = params.entries ?? [];
    const focus = focusOffset();
    const key = `${fl ? `${fl.cpu}/${fl.base}/${fl.version}/${fl.done}` : '-'}/${entries.join(',')}/${focus}/${fnFilter}/${editsVersion}/${edits.ranges.length}/${state.selection ? `${state.selection.start}-${state.selection.end}` : ''}`;
    if (key === panelKey) return;
    panelKey = key;
    // the edit fields follow the focus (unless being typed in)
    panel.querySelector('.d-edit-at').textContent = `at 0x${hex(pcOf(c, base, focus), c.addrDigits)}`;
    const nameEl = panel.querySelector('.d-name');
    const commentEl = panel.querySelector('.d-comment');
    if (document.activeElement !== nameEl) nameEl.value = edits.nameMap.get(focus) ?? '';
    if (document.activeElement !== commentEl) commentEl.value = edits.commentMap.get(focus) ?? '';
    nameEl.placeholder = fl && labelName(fl, focus) && !edits.nameMap.has(focus) ? labelName(fl, focus) : 'label name';
    panel.querySelector('.d-mark').disabled = !state.selection;
    const sel = state.selection ?? { start: focus, end: focus + 1 };
    panel.querySelector('.d-unmark').disabled = !edits.ranges.some(([a, b]) => a < sel.end && b > sel.start);
    panel.querySelector('.d-clear-entries').disabled = entries.length === 0;
    panel.querySelector('.d-clear-entries').textContent = entries.length ? `Clear entries (${entries.length})` : 'Clear entries';
    const status = panel.querySelector('.d-an-status');
    if (!fl || (!fl.instructions && fl.done)) {
      status.textContent = 'Nothing to trace from: no vector of this CPU points into the data. Use Trace here at code.';
      panel.querySelector('.d-refs').innerHTML = '';
      panel.querySelector('.d-fns').innerHTML = '';
      panel.querySelector('.d-fn-count').textContent = '';
      return;
    }
    const fns = functionsOf(fl);
    const pct = data.length ? (100 * fl.codeBytes) / data.length : 0;
    status.textContent = `${fl.done ? '' : 'Tracing… '}${fns.length.toLocaleString('en-US')} functions · ${fl.instructions.toLocaleString('en-US')} instructions · ${pct < 0.1 && pct > 0 ? '<0.1' : pct.toFixed(1)} % of the data is traced code${fl.bad ? ` · ${fl.bad} path${fl.bad > 1 ? 's' : ''} ran into invalid code` : ''}`;
    // references to the focus
    const refs = fl.refs.get(focus) ?? [];
    const head = panel.querySelector('.d-refs-head');
    head.textContent = refs.length ? `References to ${labelName(fl, focus) ?? `0x${hex(pcOf(c, base, focus))}`} (${refs.length})` : 'References';
    panel.querySelector('.d-refs').innerHTML = refs.length
      ? refs.slice(0, REF_LIST).map((r) => `<li><button type="button" class="link-btn" data-off="${r.from}">${esc(placeName(fl, r.from))}</button> <span class="muted">${KIND_TEXT[r.kind] ?? r.kind}</span></li>`).join('')
        + (refs.length > REF_LIST ? `<li class="muted">… ${refs.length - REF_LIST} more</li>` : '')
      : '<li class="muted">none to the selected / first instruction</li>';
    // functions
    const f = fnFilter.trim().toLowerCase();
    const shown = [];
    let matched = 0;
    for (const off of fns) {
      const name = labelName(fl, off);
      const addr = hex(pcOf(c, base, off), c.addrDigits);
      if (f && !name.toLowerCase().includes(f) && !addr.toLowerCase().includes(f)) continue;
      matched++;
      if (shown.length < FN_LIST) shown.push(`<li><button type="button" class="link-btn" data-off="${off}">${esc(name)}</button> <span class="muted mono">${addr}</span></li>`);
    }
    panel.querySelector('.d-fns').innerHTML = shown.join('');
    panel.querySelector('.d-fn-count').textContent = matched > FN_LIST ? `first ${FN_LIST} of ${matched.toLocaleString('en-US')}` : `${matched.toLocaleString('en-US')}`;
  }

  // ---- view interface ----

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view';
    root.innerHTML = `
      <div class="view-toolbar">
        <span class="d-layout seg" role="group" aria-label="Layout">
          <button type="button" data-layout="list" title="Instructions one per row">☰ List</button>
          <button type="button" data-layout="graph" title="The function at the position as a graph of its blocks (needs Analysis)">◇ Graph</button>
        </span>
        <span class="cp-field">CPU <cpu-pick class="d-cpu" card></cpu-pick></span>
        <label>Base <input type="text" class="d-base mono hex-field" spellcheck="false" autocomplete="off" title="CPU address of offset 0 (hex), Enter applies"></label>
        <button type="button" class="d-split" title="The bytes in a Hex pane under the listing or the graph: the same position and selection (drag the bar between them to resize)">Hex pane</button>
        <button type="button" class="d-detect" title="Guess the base from the absolute addresses in the code (candidates in the side panel)">Detect Base</button>
        <button type="button" class="d-back" title="Back to where the last jump came from">◀ Back</button>
        <button type="button" class="d-copy" title="Copy the selected instructions as text">Copy</button>
        <button type="button" class="d-pattern" title="The selected code (no selection: the function at the position) as hex bytes for Find, with the bytes that hold addresses as ?? — copied and put in Find (Hex): finds the same code in another version of the program">Pattern</button>
        <button type="button" class="d-export" title="Save the whole listing as an .asm text file: labels, comments, traced code; what the analysis did not reach as db rows">Export</button>
        <label title="Copy and Export: system names (routines, variables, I/O ports) in the operands with the address in a comment of the line; off: the addresses, the names in the comment"><input type="checkbox" class="d-sysnames"> Names</label>
        <label title="Tables the code reads with an index (the Tables page) as data rows in their element type, named tab_…; off: their bytes decode as instructions"><input type="checkbox" class="d-tables"> Tables</label>
        <span class="d-code-nav">
          <button type="button" class="d-prev-code" title="Start of the previous code region (code map)">◀ Code</button>
          <button type="button" class="d-next-code" title="Start of the next code region (code map)">Code ▶</button>
          <label title="Strip with the Code score of this CPU over the whole data"><input type="checkbox" class="d-map"> Map</label>
        </span>
        <label title="Trace the code from the vectors and your entries: labels, references, exact instruction boundaries"><input type="checkbox" class="d-analysis-on"> Analysis</label>
      </div>
      <div class="view-body"><div class="dis-main"></div></div>`;
    list = createRowList({ className: 'dis-rows mono', createRow, fillRow, onScrollRow: scrollToRow, onWheelRows: step });
    list.onResize(() => ctx.requestRender());
    minimap = createMinimap();
    minimap.el.classList.add('code-map');
    minimap.onEvent((e) => {
      if (e.resized) { ctx.requestRender(); return; }
      if (e.fraction === undefined || !data.length) return;
      const anchor = Math.floor(state.anchorBits / 8);
      let o = syncForward(c, data, Math.floor(e.fraction * data.length), anchor, base);
      if (o >= data.length) o = prevStart(c, data, data.length, anchor, base);
      moveTo(snap(o));
    });
    minimap.el.addEventListener('pointermove', mapHover);
    minimap.el.addEventListener('pointerleave', () => {
      if (hover) { hover = ''; ctx.refreshStatus(); }
    });
    panel = document.createElement('aside');
    panel.className = 'side-panel inspector';
    panel.innerHTML = `<div class="d-base-result" hidden><h3>Base candidates <button type="button" class="link-btn d-base-close" title="Close">×</button></h3>
        <p class="note muted">Of the absolute addresses in the code (calls, and literals on 32-bit CPUs) inside the data at that base, how many land on a function start. Strong: far above chance; weak: check it in the listing.</p>
        <table class="inspect"><tbody class="d-base-list"></tbody></table></div>
      <div class="d-analysis"><h3>Analysis</h3>
        <p class="note d-an-status"></p>
        <div class="d-an-buttons">
          <button type="button" class="d-trace" title="Trace code from the first instruction shown (an entry kept with the view)">Trace here</button>
          <button type="button" class="d-clear-entries" title="Remove the entries you added">Clear entries</button>
        </div>
        <h4 class="d-refs-head">References</h4><ul class="d-refs an-list"></ul>
        <button type="button" class="link-btn d-ptrs" title="Find pointers to this place in the data (Find: Pointer mode, size and byte order of this CPU, this base)">Pointers to here in the data…</button>
        <h4>Edit <span class="muted mono d-edit-at"></span></h4>
        <div class="d-edit">
          <label>Name <input type="text" class="d-name mono" spellcheck="false" autocomplete="off" placeholder="label name" title="A name for this address (letters, digits, _ . $ @ ?); Enter sets it, empty removes it"></label>
          <label>Comment <input type="text" class="d-comment" spellcheck="false" autocomplete="off" placeholder="comment" title="A comment at the end of this row; Enter sets it, empty removes it"></label>
          <div class="d-an-buttons">
            <button type="button" class="d-mark" title="Mark the selected bytes as data: never traced as code, shown as db rows">Mark as data</button>
            <button type="button" class="d-unmark" title="Remove the data mark here">Unmark</button>
          </div>
          <div class="d-an-buttons">
            <button type="button" class="d-import-names" title="Names from a linker map (GNU ld -Map) or a symbol file (address name lines, no$gba .sym, VICE labels), at the addresses of this CPU and base. Read in the browser only.">Import names…</button>
            <button type="button" class="d-export-names" title="Save the names of the functions, data and your labels as a symbol file (address name lines) for an emulator's debugger or another tool; Import names… reads it back">Export names</button>
            <button type="button" class="d-clear-names" title="Remove all the names you set or imported">Clear names</button>
            <input type="file" class="d-names-file" accept=".map,.sym,.lbl,.txt,.vs,.labels" hidden>
          </div>
        </div>
        <h4>Functions <span class="muted d-fn-count"></span></h4>
        <input type="text" class="d-fn-filter" placeholder="filter by name or address" spellcheck="false" autocomplete="off">
        <ul class="d-fns an-list"></ul>
      </div>
      <div><h3>Vectors</h3><table class="inspect"><tbody class="d-vectors"></tbody></table></div>
      <div class="d-legend"><h3>Code map</h3>
        <div class="code-legend"><i style="background:var(--code-yes)"></i>code<i style="background:var(--code-weak)"></i>weak code
          <i style="background:var(--code-no)"></i>not code<i style="background:var(--code-fill)"></i>fill / sparse table
          <i class="d-legend-traced" style="background:var(--code-traced)" hidden></i><span class="d-legend-traced" hidden>traced by the analysis (left edge)</span></div>
        <p class="note muted code-note"></p></div>
      <p class="muted">Click an address in the operands to follow it. Double-click a row to start decoding there.</p>`;
    graph = createGraphPanel({
      blockHtml,
      callee(off) {
        const fl = flowNow();
        const cc = fl?.modeAt.has(off) ? cpuById(fl.modeAt.get(off)) : c;
        return { html: esc(fl ? labelName(fl, off) ?? `0x${hex(pcOf(cc, base, off))}` : ''), pc: pcOf(cc, base, off) };
      },
      external(addr, jump) { // a call / jump outside the data (D126)
        const sym = externalSymbols(data, c.id, sysHint());
        const name = sym?.names.get(addr);
        const a = `0x${hex(addr, c.addrDigits)}`;
        return {
          html: `${jump ? '→ ' : ''}${name ? `${esc(name)} <span class="g-ext-addr">${a}</span>` : a}<div class="g-ext-note">${name ? esc(sym.system) : 'outside the data'}</div>`,
          title: esc(`${jump ? 'Jumps' : 'Calls'} to ${a}, outside the data (base 0x${hex(base)})${name ? `: ${sym.system} ${name}` : ''}`),
        };
      },
      onLine(off) {
        const fl = flowNow();
        if (!fl) return;
        graphClickOff = off;
        const len = tracedInsn(fl, data, off).len;
        ctx.dispatch({ type: 'setSelection', selection: { start: off, end: off + len } });
        ctx.dispatch({ type: 'setPositionBits', bits: off * 8 });
      },
      onLink: (t, cpu) => goTo(t, cpu),
      stub(b) { // D133: a block left out of the part near the cursor
        const fl = flowNow();
        const cc = fl?.modeAt.has(b.start) ? cpuById(fl.modeAt.get(b.start)) : c;
        const pc = pcOf(cc, base, b.start);
        const name = fl && hasLabel(fl, b.start) ? labelName(fl, b.start) : `0x${hex(pc, c.addrDigits)}`;
        return {
          html: b.stub === 'in' ? `from ${esc(name)}` : `→ ${esc(name)}`,
          pc,
          title: esc(`${b.stub === 'in' ? 'Comes from' : 'Goes to'} ${name}, outside the part shown: click to center the graph there`),
        };
      },
      onScope: (scope) => set({ graphScope: scope }),
      onHover(off) {
        const fl = flowNow();
        const text = off === null || !fl ? '' : `cursor 0x${hex(pcOf(c, base, off), c.addrDigits)} (offset 0x${hex(off)}) · ${placeName(fl, off)}`;
        if (text !== hover) {
          hover = text;
          ctx.refreshStatus();
        }
      },
    });
    // D143: listing / graph above, the Hex pane below, the code map strip on the right of both
    const stack = document.createElement('div');
    stack.className = 'dis-stack';
    splitter = document.createElement('div');
    splitter.className = 'dis-splitter';
    splitter.title = 'Drag to resize the Hex pane';
    hexHost = document.createElement('div');
    hexHost.className = 'dis-hexpane';
    stack.append(list.el, graph.el, splitter, hexHost);
    root.querySelector('.dis-main').append(stack, minimap.el);
    root.querySelector('.view-body').append(panel);
    hexPane = createHexView();
    hexPane.mount(hexHost, ctx);
    hexHost.addEventListener('pointerdown', () => { lastPane = 'hex'; }, true);
    list.el.addEventListener('pointerdown', () => { lastPane = 'dis'; }, true);
    graph.el.addEventListener('pointerdown', () => { lastPane = 'dis'; }, true);
    root.querySelector('.d-split').addEventListener('click', () => {
      setPref('disasm-split', !getPref('disasm-split', false));
      ctx.requestRender();
    });
    splitter.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { splitter.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      splitter.classList.add('drag');
      const move = (ev) => {
        const r = stack.getBoundingClientRect();
        hexHost.style.height = `${Math.round(Math.min(r.height - 120, Math.max(110, r.bottom - ev.clientY)))}px`;
      };
      const up = () => {
        splitter.removeEventListener('pointermove', move);
        splitter.removeEventListener('pointerup', up);
        splitter.removeEventListener('pointercancel', up);
        splitter.classList.remove('drag');
        setPref('disasm-split-h', Number.parseInt(hexHost.style.height, 10) || 260);
        ctx.requestRender();
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', up);
      splitter.addEventListener('pointercancel', up);
    });

    const set = (params) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params });
    // a Detected entry of the picker brings the base of its header too (D116)
    root.querySelector('.d-cpu').addEventListener('change', (e) => set({ cpu: e.target.value, ...(e.detail?.base !== undefined ? { base: e.detail.base } : {}) }));
    const baseEl = root.querySelector('.d-base');
    baseEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const v = parseHex(baseEl.value);
        if (Number.isFinite(v)) {
          baseEl.blur();
          set({ base: v });
        } else {
          baseEl.classList.add('invalid');
        }
      }
      if (e.key === 'Escape') {
        baseEl.blur();
        ctx.requestRender();
      }
    });
    baseEl.addEventListener('input', () => baseEl.classList.remove('invalid'));
    baseEl.addEventListener('blur', () => ctx.requestRender());
    root.querySelector('.d-back').addEventListener('click', () => {
      const h = history.pop();
      if (!h) return;
      if (h.cpu !== c.id) set({ cpu: h.cpu });
      ctx.dispatch({ type: 'setOffset', offset: h.offset });
    });
    root.querySelector('.d-copy').addEventListener('click', () => copy());
    root.querySelector('.d-pattern').addEventListener('click', () => copyPattern());
    root.querySelector('.d-prev-code').addEventListener('click', () => jumpToCode(-1));
    root.querySelector('.d-next-code').addEventListener('click', () => jumpToCode(1));
    root.querySelector('.d-map').addEventListener('change', (e) => set({ codeMap: e.target.checked }));
    root.querySelector('.d-sysnames').addEventListener('change', (e) => set({ sysNames: e.target.checked }));
    root.querySelector('.d-tables').addEventListener('change', (e) => set({ tables: e.target.checked }));
    root.querySelector('.d-analysis-on').addEventListener('change', (e) => set({ analysis: e.target.checked }));
    root.querySelector('.d-layout').addEventListener('click', (e) => {
      const b = e.target.closest('[data-layout]');
      if (b) set({ layout: b.dataset.layout });
    });
    panel.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) goTo(Number(go.dataset.go));
      const at = e.target.closest('[data-off]');
      if (at) goToOffset(Number(at.dataset.off));
    });
    panel.querySelector('.d-trace').addEventListener('click', () => {
      const off = lines.find((l) => !l.label)?.off ?? top;
      const entries = state.views[VIEW_ID].entries ?? [];
      if (entries.includes(off)) { ctx.showMessage('Already an entry', false); return; }
      set({ entries: [...entries, off] });
    });
    panel.querySelector('.d-clear-entries').addEventListener('click', () => set({ entries: [] }));
    // D142: the Find row in Pointer mode, with this CPU's size / byte order and this base (auto)
    panel.querySelector('.d-ptrs').addEventListener('click', () => ctx.findPointers?.(focusOffset()));
    root.querySelector('.d-detect').addEventListener('click', () => detect());
    root.querySelector('.d-export').addEventListener('click', () => exportListing());
    // the user's edits (D111): the focus offset is the selection start or the first instruction shown
    const editPairs = (key, off, text) => {
      const list = (state.views[VIEW_ID][key] ?? []).filter((p) => p[0] !== off);
      if (text) list.push([off, text]);
      set({ [key]: list });
    };
    panel.querySelector('.d-name').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const t = e.target.value.trim();
      if (t && !/^[A-Za-z_.$@?][\w.$@?]{0,63}$/.test(t)) { ctx.showMessage('A name is letters, digits and _ . $ @ ? (not starting with a digit), up to 64', true); return; }
      editPairs('names', focusOffset(), t);
      e.target.blur();
    });
    panel.querySelector('.d-comment').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      editPairs('comments', focusOffset(), e.target.value.trim());
      e.target.blur();
    });
    // D164: names from a linker map / symbol file (read here, never sent anywhere)
    panel.querySelector('.d-import-names').addEventListener('click', () => panel.querySelector('.d-names-file').click());
    panel.querySelector('.d-names-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 64 << 20) { ctx.showMessage('The symbol file is over 64 MB', true); return; }
      const syms = parseSymbols(await file.text());
      if (!syms.length) { ctx.showMessage(`No symbols in ${file.name} (a GNU ld map, "address name" lines or VICE labels)`, true); return; }
      const { pairs, outside } = symbolsToNames(syms, (a) => offOf(c, base, a), data.length);
      if (!pairs.length) { ctx.showMessage(`None of the ${syms.length} symbols of ${file.name} is in the data at base 0x${hex(base)} (${c.name}): set the CPU and base first`, true); return; }
      const merged = new Map(state.views[VIEW_ID].names ?? []);
      for (const [o, n] of pairs) merged.set(o, n);
      const list = [...merged].sort((a, b) => a[0] - b[0]);
      set({ names: list });
      const cut = list.length > MAX_NAMES ? `; only the first ${MAX_NAMES} names are kept` : '';
      ctx.showMessage(`${pairs.length} names from ${file.name}${outside ? ` (${outside} symbols outside the data: RAM, I/O, constants)` : ''}${cut}`, !!cut);
    });
    panel.querySelector('.d-export-names').addEventListener('click', () => exportNames());
    panel.querySelector('.d-clear-names').addEventListener('click', () => {
      const n = (state.views[VIEW_ID].names ?? []).length;
      if (!n) return;
      if (!confirm(`Remove all ${n} names?`)) return;
      set({ names: [] });
    });
    panel.querySelector('.d-mark').addEventListener('click', () => {
      const sel = state.selection;
      if (!sel) return;
      set({ dataRanges: [...(state.views[VIEW_ID].dataRanges ?? []), [sel.start, sel.end]] });
    });
    panel.querySelector('.d-unmark').addEventListener('click', () => {
      const sel = state.selection ?? { start: focusOffset(), end: focusOffset() + 1 };
      set({ dataRanges: (state.views[VIEW_ID].dataRanges ?? []).filter(([a, b]) => b <= sel.start || a >= sel.end) });
    });
    panel.querySelector('.d-base-close').addEventListener('click', () => { baseResult = null; ctx.requestRender(); });
    panel.querySelector('.d-base-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-base]');
      if (b) set({ base: Number(b.dataset.base) });
    });
    panel.querySelector('.d-fn-filter').addEventListener('input', (e) => {
      fnFilter = e.target.value;
      ctx.requestRender();
    });
    attachSelection(list.rowsEl);
    container.append(root);
  }

  function unmount() {
    hexPane?.unmount();
    hexPane = hexHost = splitter = null;
    root?.remove();
    root = list = panel = minimap = graph = null;
    graphCache = new Map();
    graphFlow = null;
    graphEntry = null;
    near = null;
    lastGraphOff = graphClickOff = -1;
    clearTimeout(jobTimer);
    clearTimeout(flowTimer);
    jobTimer = flowTimer = 0;
    job = fjob = traced = null;
    hover = '';
    panelKey = '';
    vectorsKey = null;
  }

  function render(s, pipeline) {
    state = s;
    data = pipeline.data;
    const params = s.views[VIEW_ID];
    c = cpuById(params.cpu);
    base = params.base;
    flowOn = params.analysis !== false;
    syncEdits(params);
    fjob = flowOn && data.length ? flowJob(data, c.id, base, params.entries ?? [], edits.ranges) : null;
    if (fjob) fjob.flow.userNames = edits.nameMap; // the user's names (D111)
    pumpFlow();
    if (!tableIndex()) tabIndex = null; // D154: the tables as data rows, tab_ names
    if (fjob) fjob.flow.tableNames = tabIndex?.starts ?? null;
    top = Math.min(s.offset - (s.offset % c.align), Math.max(0, data.length - 1));
    if (flowNow()?.flags[s.offset] & F_START) top = s.offset; // a traced instruction of another set (Thumb at 2 mod 4)
    lines = data.length ? buildLines(top, list.capacity() + 1) : [];
    firstRow = Math.floor(top / c.avgLen);
    const total = Math.max(1, Math.ceil(data.length / c.avgLen));
    list.rowsEl.style.setProperty('--bytes-w', `${c.maxLen * 2 + Math.ceil(c.maxLen / c.word) - 1}ch`);
    list.update(Math.max(total, firstRow + lines.length), firstRow);

    root.querySelector('.d-cpu').value = c.id;
    const baseEl = root.querySelector('.d-base');
    if (document.activeElement !== baseEl) {
      baseEl.value = `0x${hex(base, c.addrDigits)}`;
      baseEl.classList.remove('invalid');
    }
    root.querySelector('.d-back').disabled = history.length === 0;
    root.querySelector('.d-copy').disabled = !s.selection;
    mapOn = params.codeMap !== false;
    root.querySelector('.d-map').checked = mapOn;
    root.querySelector('.d-sysnames').checked = s.views.disasm.sysNames !== false;
    root.querySelector('.d-tables').checked = params.tables !== false;
    root.querySelector('.d-analysis-on').checked = flowOn;
    panel.querySelector('.d-legend').hidden = !mapOn;
    const graphMode = params.layout === 'graph';
    for (const b of root.querySelectorAll('.d-layout [data-layout]')) b.classList.toggle('on', b.dataset.layout === (graphMode ? 'graph' : 'list'));
    list.el.hidden = graphMode;
    graph.el.hidden = !graphMode;
    // D143: the Hex pane
    const split = getPref('disasm-split', false) === true;
    root.querySelector('.d-split').classList.toggle('on', split);
    root.querySelector('.d-split').setAttribute('aria-pressed', String(split));
    hexHost.hidden = splitter.hidden = !split;
    if (split) {
      if (!hexHost.style.height) hexHost.style.height = `${getPref('disasm-split-h', 260)}px`;
      hexPane.render(s, pipeline);
    }
    renderPanel();
    renderMap();
    renderBaseResult();
    renderAnalysisPanel(params);
    if (graphMode) renderGraph(s, params);
  }

  /** One listing row as text (label row, or address / bytes / instruction / comments). */
  function rowText(l, fl) {
    if (l.label) return `${labelName(fl, l.off)}:`;
    // D147: a system name in the operands with its address in the comment, or the address with the name there
    const op = operands(l);
    const names = state.views.disasm.sysNames !== false;
    const note = op.sys ? (names ? `${op.sys.name} = ${op.sys.addr}` : op.sys.name) : '';
    const comment = [l.note, l.comment, note].filter(Boolean).join('; ');
    return linesText(l.cpu ?? c, data, [{ ...l, ops: op.sys && !names ? op.raw : op.text }]) + resolvedText(l) + (comment ? `  ; ${comment}` : '');
  }

  /** Saves the whole listing as text (D111): traced code with labels and comments, the rest as db rows. */
  function exportListing() {
    if (!data.length) return;
    const fl = flowNow();
    const name = state.sources[0]?.name ?? 'data';
    const out = [
      `; ${name} — romtopsy ${VERSION} listing`,
      `; CPU ${c.name}, base 0x${hex(base, c.addrDigits)}, ${data.length} bytes`,
      fl ? `; analysis: ${functionsOf(fl).length} functions, ${fl.instructions} instructions; bytes it did not reach are db rows` : '; no analysis: every byte decoded as an instruction',
      '',
    ];
    const MAX = 3000000;
    let o = 0;
    let rows = 0;
    while (o < data.length && rows < MAX) {
      const chunk = buildLines(o, 8192, true, true);
      while (chunk.length > 1 && chunk[chunk.length - 1].label) chunk.pop(); // it comes again with its row
      if (!chunk.length) break;
      let last = o;
      for (const l of chunk) {
        out.push(rowText(l, fl));
        rows++;
        if (!l.label) last = l.off + (l.len || 1);
      }
      if (last <= o) break;
      o = last;
    }
    if (rows >= MAX) out.push(`; … stopped after ${MAX} rows`);
    out.push('');
    download(new Blob([out.join('\n')], { type: 'text/plain' }), `${baseName(name)}.asm`);
    ctx.showMessage(`Saved ${rows.toLocaleString('en-US')} rows as ${baseName(name)}.asm`, false);
  }

  /** Copies the instructions of the selection as text (with the labels of the analysis). */
  function copy() {
    const sel = state?.selection;
    if (!sel) return;
    // D143: after a click in the Hex pane, Ctrl+C copies its bytes
    if (lastPane === 'hex' && hexHost && !hexHost.hidden) { hexPane.copy(); return; }
    const out = [];
    let start = snap(sel.start);
    while (start < sel.end && out.length < MAX_COPY_LINES) {
      const chunk = buildLines(start, 4096);
      while (chunk.length > 1 && chunk[chunk.length - 1].label) chunk.pop(); // it comes again with its row
      if (!chunk.length) break;
      for (const l of chunk) {
        if (l.off >= sel.end || out.length >= MAX_COPY_LINES) { start = sel.end; break; }
        out.push(l);
        start = l.off + (l.len ?? 0);
      }
    }
    const fl = flowNow();
    const text = out.map((l) => rowText(l, fl)).join('\n');
    navigator.clipboard.writeText(text).then(
      () => ctx.showMessage(`Copied ${out.filter((l) => !l.label).length} instructions`, false),
      (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true),
    );
  }

  /**
   * D179: the selection (none: the traced function at the position) as a hex search pattern in which the bytes
   * holding addresses are ?? — copied, and put in the Find row (Hex), to find the same code in another version.
   */
  function copyPattern() {
    if (!data.length) return;
    const fl = flowNow();
    const sel = state.selection;
    let start;
    let end;
    let what;
    if (sel && sel.end > sel.start + 1) {
      start = snap(sel.start);
      end = Math.min(sel.end, data.length);
      what = 'the selection';
    } else {
      const f = fl ? functionContaining(fl, data, focusOffset(), graphCache) : null;
      if (!f) { ctx.showMessage('Select the code first, or put the position in a function the analysis traced', true); return; }
      // the function's code from its entry, as long as it is contiguous (small gaps: padding, literals), and the
      // literal pool right after it
      const ins = f.graph.blocks.flatMap((b) => b.insns).sort((a, b) => a.off - b.off);
      start = f.entry;
      end = start;
      for (const x of ins) {
        if (x.off < start) continue;
        if (x.off > end + 16) break;
        end = Math.max(end, x.off + x.len);
      }
      let pool = end;
      for (const x of ins) {
        if (x.off >= end || x.kind !== 'data' || x.target === undefined) continue;
        const to = offOf(x.cpu, base, x.target);
        if (to >= end && to < end + 256) pool = Math.max(pool, Math.min(data.length, to + 4));
      }
      end = pool;
      what = labelName(fl, f.entry) ?? `the function at 0x${hex(pcOf(c, base, f.entry), c.addrDigits)}`;
    }
    let cut = '';
    if (end - start > MAX_PATTERN) { end = start + MAX_PATTERN; cut = ` (the first ${MAX_PATTERN} bytes)`; }
    const rows = [];
    let o = start;
    while (o < end) {
      const chunk = buildLines(o, 4096, false, true);
      if (!chunk.length) break;
      let last = o;
      for (const l of chunk) {
        if (l.off >= end) { last = end; break; }
        rows.push({
          off: l.off, len: l.len, pc: l.pc, cpu: l.cpu, ctx: fl?.ctxAt.get(l.off), item: !!l.item,
          data: !l.item && (fl ? !(fl.flags[l.off] & F_START) : !!l.userData),
        });
        last = l.off + (l.len || 1);
      }
      if (last <= o) break;
      o = last;
    }
    const p = codePattern(data, rows, { start, end, pc0: pcOf(c, base, start), cpu: c });
    if (!p.length) { ctx.showMessage('Nothing left of the code once its addresses are masked', true); return; }
    const parsed = parseHexPattern(p.text);
    const n = parsed ? countMatches(data, parsed) : 0;
    ctx.findHex?.(p.text);
    const msg = `Pattern of ${what}${cut}: ${p.length} bytes, ${p.masked} of them ?? — copied and put in Find (Hex); ${n} match${n === 1 ? '' : 'es'} in this data`;
    navigator.clipboard.writeText(p.text).then(
      () => ctx.showMessage(msg, false),
      () => ctx.showMessage(`${msg} (the browser did not allow copying)`, false),
    );
  }

  /** D179: the names of the analysis and the user's as a symbol file: "address name" lines that Import names… reads. */
  function exportNames() {
    const fl = flowNow();
    if (!data.length) return;
    if (!fl) { ctx.showMessage('Export names needs the analysis: turn Analysis on', true); return; }
    const offs = new Set([...edits.nameMap.keys()]);
    for (const [o, l] of fl.labels) if (l.kind !== L_LOC || l.name) offs.add(o); // not the places inside functions
    const fns = new Set(functionsOf(fl));
    const digits = Math.min(8, Math.max(4, c.addrDigits));
    const name = state.sources[0]?.name ?? 'data';
    const out = [
      `; ${name} — names by romtopsy ${VERSION}`,
      `; CPU ${c.name}, base 0x${hex(base, c.addrDigits)}; address name (Import names… on the Disasm page reads it back)`,
    ];
    let count = 0;
    for (const o of [...offs].sort((a, b) => a - b)) {
      if (o < 0 || o >= data.length) continue;
      const n = labelName(fl, o);
      if (!n) continue;
      const cc = fl.modeAt.has(o) ? cpuById(fl.modeAt.get(o)) : c;
      const kind = fl.labels.get(o)?.kind;
      const what = fns.has(o) ? 'function' : kind === L_DATA ? 'data' : kind === undefined ? 'yours' : 'code';
      out.push(`${hex(pcOf(cc, base, o), digits)} ${n} ; ${what}${edits.nameMap.has(o) && kind !== undefined ? ', named by you' : ''}`);
      count++;
    }
    out.push('');
    download(new Blob([out.join('\n')], { type: 'text/plain' }), `${baseName(name)}.sym`);
    ctx.showMessage(`Saved ${count.toLocaleString('en-US')} names as ${baseName(name)}.sym`, false);
  }

  function status() {
    const l = lines.find((x) => !x.label);
    const at = l ? ` · top 0x${hex(l.pc, c.addrDigits)}` : '';
    const base0 = `${c.name} · base 0x${hex(base, c.addrDigits)}${at}`;
    return hover ? `${base0} · ${hover}` : base0;
  }

  return { id: VIEW_ID, title: 'Disasm', mount, unmount, render, status, copy };
}
