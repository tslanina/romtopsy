// Pipeline page (D64, D65): files with their own steps, the combine region, steps on the result, the
// selected step in detail (line widget: tap two lines to swap them, condition row x / 0 / 1, MAME notation),
// and a before / after comparison with settings of its own (graphics or hex, split or single).

import {
  STEP_TYPES, STEP_LABELS, CONDITIONAL, DATA16_PAIRS, COMBINE_PRESETS, presetLoads, presetOf, defaultStep,
  stepSummary, addressBits, regionSize, UNPACK_FORMATS, unpackResult,
} from '../core/transforms.js';
import { FORMAT_BY_ID, formatOptions } from '../core/compress/index.js';
import { parseBitswap, formatBitswap, identityBits, rolBits } from '../core/bitswap.js';
import { buildPipeline, bypassedSpec } from '../core/pipeline.js';
import { createPixelFormat } from '../core/gfx/pixelformat.js';
import { linear, MAX_WIDTH } from '../core/gfx/layout.js';
import { tiles } from '../core/gfx/tilelayout.js';
import { tileSetup } from '../core/gfx/tilesetup.js';
import { pixelSummary } from './gfx-panel.js';
import { cpuById } from '../core/disasm/index.js';

const cpuName = (id) => cpuById(id)?.name ?? id;
import { buildPalette } from '../core/gfx/palette.js';
import { blitZoomed } from '../core/gfx/blit.js';
import { decodeImage, baseName } from '../core/export.js';
import {
  TARGETS, isTarget, valueBlind, createScorer, sampleRanges, addressProfile, bitStats, xorModes, lineModes, SAMPLE, SMALL_SAMPLE,
} from '../core/regularity.js';
import {
  createEvaluator, searchSwaps, climb, exhaustive8, xorCandidates, knownTextCandidates, scoreList, combineCandidates, replaceIn,
} from '../core/candidates.js';
import { exportCpp, romHashes, identifierOf, crc32 } from '../core/cppexport.js';
import {
  PIPELINE_PRESETS, matchFiles, presetSpecFor, sanitizePreset, serializePresets, parsePresets, MAX_USER_PRESETS,
} from '../core/pipelinepresets.js';
import { theme, checkerNoData } from './theme.js';
import { download } from './download.js';
import { PRIVACY_NOTE } from '../ui/empty-note.js';

const VIEW_ID = 'pipeline';
const HISTORY = 100;
const NARROW = '(max-width: 760px)';

const hex = (n) => n.toString(16).toUpperCase();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(n % 1048576 ? 1 : 0)} MB` : n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} KB` : `${n} B`);
const clone = (o) => JSON.parse(JSON.stringify(o));
function parseHex(text) {
  const s = String(text).trim().replace(/^(0x|\$)/i, '');
  if (s === '') return 0;
  return /^[0-9a-f]{1,8}$/i.test(s) ? Number.parseInt(s, 16) : NaN;
}

// formats of the comparison (D65: its own settings)
const FORMATS = [
  ['p1', '1 bpp', { kind: 'packed', bpp: 1, order: 'msb' }],
  ['p2', '2 bpp', { kind: 'packed', bpp: 2, order: 'msb' }],
  ['p4', '4 bpp', { kind: 'packed', bpp: 4, order: 'msb' }],
  ['l4', '4 bpp, low nibble first', { kind: 'packed', bpp: 4, order: 'lsb' }],
  ['p8', '8 bpp', { kind: 'packed', bpp: 8, order: 'msb' }],
  ['q2', '2 planes', { kind: 'planar', planes: 2, unit: 1 }],
  ['q3', '3 planes', { kind: 'planar', planes: 3, unit: 1 }],
  ['q4', '4 planes', { kind: 'planar', planes: 4, unit: 1 }],
  ['w4', '4 planes, 16-bit units', { kind: 'planar', planes: 4, unit: 2 }],
  ['q8', '8 planes', { kind: 'planar', planes: 8, unit: 1 }],
  ['c15', '15-bit xBGR1555 LE', { kind: 'direct', color: 'xBGR1555', endian: 'le' }],
];
function formatId(px) {
  for (const [id, , f] of FORMATS) if (Object.entries(f).every(([k, v]) => px[k] === v)) return id;
  return 'p4';
}
const PALETTES = [['gray', 'Gray'], ['falsecolor', 'False color'], ['random', 'Random']];
const ZOOMS = [1, 2, 4, 8];
const DATA8_PRESETS = [
  ['', 'Preset…'], ['id', 'Identity'], ['rev', 'Reverse (bit 0 ↔ 7)'], ['nib', 'Nibble swap'],
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => [`rol${n}`, `Rotate left ${n}`]),
];
const preset8 = (id) => (id === 'id' ? identityBits(8) : id === 'rev' ? [0, 1, 2, 3, 4, 5, 6, 7]
  : id === 'nib' ? [3, 2, 1, 0, 7, 6, 5, 4] : id.startsWith('rol') ? rolBits(Number(id.slice(3))) : null);

/** Step list and index of a where-string ('common:i', 'src:s:i'), on a spec. */
function locate(spec, where) {
  let m = /^common:(\d+)$/.exec(where);
  if (m) return { list: spec.common, index: Number(m[1]) };
  m = /^src:(\d+):(\d+)$/.exec(where);
  if (m && spec.perSource[Number(m[1])]) return { list: spec.perSource[Number(m[1])], index: Number(m[2]) };
  return null;
}

/** Where-string of a pipeline step entry. */
const whereOf = (w) => (w.kind === 'common' ? `common:${w.index}` : w.kind === 'source' ? `src:${w.source}:${w.index}` : 'combine');

/** Where-object of a where-string, or null. */
function whereObj(s) {
  if (s === 'combine') return { kind: 'combine' };
  let m = /^common:(\d+)$/.exec(s);
  if (m) return { kind: 'common', index: Number(m[1]) };
  m = /^src:(\d+):(\d+)$/.exec(s);
  return m ? { kind: 'source', source: Number(m[1]), index: Number(m[2]) } : null;
}

const SLICE_MS = 30;           // a search runs this long per slice, then lets the page breathe
const USER_PRESETS_KEY = 'dview.pipelinePresets'; // the app's name before D127: kept, so stored presets stay
const crcCache = new WeakMap();  // source bytes -> 'xxxxxxxx'
const crcOf = (d) => {
  if (!crcCache.has(d)) crcCache.set(d, crc32(d).toString(16).padStart(8, '0'));
  return crcCache.get(d);
};

function loadUserPresets() {
  try {
    const text = localStorage.getItem(USER_PRESETS_KEY);
    return text ? parsePresets(text) : [];
  } catch {
    return [];
  }
}

function storeUserPresets(list) {
  try {
    localStorage.setItem(USER_PRESETS_KEY, serializePresets(list));
    return true;
  } catch {
    return false;
  }
}
const hashCache = new WeakMap(); // source bytes -> Promise<{ crc, sha1 }>
const hashesOf = (d) => {
  if (!hashCache.has(d)) hashCache.set(d, romHashes(d));
  return hashCache.get(d);
};

export function createPipelineView() {
  let ctx = null;
  let root = null;
  let editor = null;
  let state = null;
  let pipe = null;
  let picked = null;          // first tapped line of the line widget
  let editorKey = '';
  let showBefore = false;     // single layout: which side
  const undo = [];
  const redo = [];
  const derived = new WeakMap(); // pipeline -> { bypassed, concat }
  let drag = null;
  // regularity (D66)
  let regEl = null;           // persistent block, re-inserted after every editor render
  let knownText = '';         // D157: the known text of the XOR key search
  /** The known text as bytes in the current encoding (a .tbl too), or ASCII when it cannot say it. */
  const knownBytes = () => {
    if (!knownText) return null;
    const enc = ctx.encoding?.();
    const seq = enc?.encode?.(knownText);
    if (seq?.length) return seq[0];
    return /^[\x20-\x7e]+$/.test(knownText) ? Uint8Array.from([...knownText].map((c) => c.charCodeAt(0))) : null;
  };
  let regKey = '';
  let diag = { key: '', html: '', score: '' };
  let diagTimer = 0;
  let job = null;             // running search: { gen, done, total, label, key, timer }
  let results = null;         // { key, list, baseline, label }
  let preview = null;         // { key, ci, pipe, sel, label }
  let lineRange = { sel: '', lo: 0, hi: 99 };
  let visible = null;         // { start, end } of the comparison
  // presets (D69)
  let presetEl = null;
  let presetKey = '';
  let presetSel = '';         // chosen preset id
  let presetSources = null;   // state.sources the choice belongs to
  let userPresets = loadUserPresets();
  // export (D66)
  let exportEl = null;
  let exportOpen = false;
  let exportKey = '';
  const exportOpts = { set: '', region: 'maincpu', cls: 'driver_state' };

  const params = () => state.views[VIEW_ID];
  const setParams = (p) => ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: p });
  const narrow = () => window.matchMedia(NARROW).matches;

  function commit(spec, sel) {
    undo.push(state.pipeline);
    if (undo.length > HISTORY) undo.shift();
    redo.length = 0;
    ctx.dispatch({ type: 'setPipeline', pipeline: spec });
    if (sel !== undefined) setParams({ sel });
  }

  function stepAt(where) {
    const loc = locate(state.pipeline, where);
    return loc && loc.list[loc.index] ? loc.list[loc.index] : null;
  }

  /** IO of the selected step in the built pipeline. */
  function selectedIO() {
    const sel = params().sel;
    return pipe.steps.find((s) => whereOf(s.where) === sel) ?? null;
  }

  function inputSizeOf(where) {
    const io = pipe.steps.find((s) => whereOf(s.where) === where);
    return io?.input?.length ?? 0;
  }

  // size of the data at the end of a chain ('common' or 'src:s')
  function chainEndSize(target) {
    if (target === 'common') return pipe.data.length;
    const s = Number(target.slice(4));
    const own = pipe.steps.filter((x) => x.where.kind === 'source' && x.where.source === s);
    return own.length ? own[own.length - 1].output.length : (state.sources[s]?.size ?? 0);
  }

  function updateStep(where, fn) {
    const spec = clone(state.pipeline);
    const loc = locate(spec, where);
    if (!loc || !loc.list[loc.index]) return;
    fn(loc.list[loc.index], loc);
    commit(spec);
  }

  // ---- editor HTML ----

  function stepRow(step, where, n) {
    const sel = params().sel === where;
    return `<div class="pe-step${sel ? ' selected' : ''}${step.on ? '' : ' off'}" data-sel="${where}">
      <input type="checkbox" data-act="toggle" ${step.on ? 'checked' : ''} title="On / bypass" aria-label="On">
      <span class="pe-n">${n}</span>
      <span class="pe-what">${esc(STEP_LABELS[step.type])} <small>${esc(stepSummary(step))}</small></span>
      <span class="pe-tools"><button type="button" data-act="up" title="Earlier">▲</button><button type="button" data-act="down" title="Later">▼</button><button type="button" data-act="del" title="Remove">×</button></span>
    </div>`;
  }

  const addSelect = (target) => `<select class="pe-add" data-act="add" data-target="${target}" aria-label="Add a step">
    <option value="">+ step</option>${STEP_TYPES.map((t) => `<option value="${t}">${esc(STEP_LABELS[t])}</option>`).join('')}</select>`;

  function lineWidget(bits, prefix) {
    const n = bits.length;
    const cells = bits.map((src, k) => {
      const out = n - 1 - k;
      const cls = `${src !== out ? ' moved' : ''}${picked === k ? ' picked' : ''}`;
      return `<button type="button" class="pe-line mono${cls}" data-act="line" data-k="${k}" title="${prefix}${out} ← ${prefix}${src}"><span class="pe-lab">${prefix}${out}</span>${src}</button>`;
    }).join('');
    return `<div class="pe-lines" style="--cols:${Math.min(n, 16)};--ncols:${Math.min(n, 9)}">${cells}</div>`;
  }

  function condWidget(step, lines) {
    const c = step.cond ?? { mask: 0, value: 0 };
    const cells = [];
    for (let b = lines - 1; b >= 0; b--) {
      const on = (c.mask >> b) & 1;
      const v = on ? String((c.value >> b) & 1) : 'x';
      cells.push(`<button type="button" class="pe-cond mono${on ? ' on' : ''}" data-act="cond" data-b="${b}" title="A${b}: x = any, 0, 1"><span class="pe-lab">A${b}</span>${v}</button>`);
    }
    return `<div class="pe-rowlab">applies when (tap: x → 0 → 1)</div><div class="pe-lines" style="--cols:${Math.min(lines, 16)};--ncols:${Math.min(lines, 9)}">${cells.join('')}</div>`;
  }

  function detailHTML() {
    const where = params().sel;
    if (where === 'combine') return combineDetail();
    const step = stepAt(where);
    if (!step) return '<p class="muted pe-hint">Tap a step to edit it here.</p>';
    const insize = inputSizeOf(where);
    const lines = addressBits(Math.max(2, insize));
    let body = '';
    switch (step.type) {
      case 'range':
        body = `<div class="pe-fields"><label>Start <input class="mono" data-field="start" value="0x${hex(step.start)}"></label>
          <label>Length <input class="mono" data-field="length" value="${step.length ? `0x${hex(step.length)}` : ''}" placeholder="to the end"></label></div>`;
        break;
      case 'lanes':
        body = `<div class="pe-fields"><label>Every <select data-field="count">${[2, 3, 4, 5, 6, 7, 8, 16].map((v) => `<option${v === step.count ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Unit <select data-field="unit">${[1, 2, 4].map((v) => `<option value="${v}"${v === step.unit ? ' selected' : ''}>${v} B</option>`).join('')}</select></label>
          <label>Phase <select data-field="phase">${Array.from({ length: step.count }, (_, v) => `<option${v === step.phase ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div>`;
        break;
      case 'byteswap':
        body = `<div class="pe-fields"><label>Groups of <select data-field="group">${[2, 4, 8].map((v) => `<option${v === step.group ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div>`;
        break;
      case 'xor':
        body = `<div class="pe-fields"><label>Key <input class="mono" data-field="key" value="${step.key.map((b) => hex(b).padStart(2, '0')).join(' ')}" title="1 to 256 hex bytes, repeated"></label></div>`;
        break;
      case 'unpack': {
        const opts = (FORMAT_BY_ID[step.format]?.params ?? []).map((p) => (p.number
          ? `<label>${esc(p.label)} <input class="mono" data-field="opt.${p.key}" value="${step.opts[p.key] ? `0x${hex(step.opts[p.key])}` : ''}" placeholder="all" size="9"></label>`
          : `<label>${esc(p.label)} <select data-field="opt.${p.key}">${p.options.map(([k, l]) => `<option value="${k}"${k === step.opts[p.key] ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`)).join('');
        const io = selectedIO();
        const r = io?.input && step.on ? unpackResult(io.input, step) : null;
        const res = !r ? ''
          : r.ok ? `${kb((r.end ?? step.offset) - step.offset)} packed → ${kb(r.data.length)}${r.info ? ` · ${esc(r.info)}` : ''}${r.note ? ` · ${esc(r.note)}` : ''}`
            : `<span class="pe-err">${esc(r.error ?? 'not valid')}</span>${r.data.length ? ` · ${kb(r.data.length)} unpacked up to there` : ''}`;
        body = `<div class="pe-fields"><label>Format <select data-field="format">${UNPACK_FORMATS.map((id) => `<option value="${id}"${id === step.format ? ' selected' : ''}>${esc(FORMAT_BY_ID[id].name)}</option>`).join('')}</select></label>
          <label>Offset <input class="mono" data-field="offset" value="0x${hex(step.offset)}" size="9"></label>${opts}</div>
          <div class="muted pe-io">${res || 'The stream at the offset, unpacked. The Ripper finds streams and their formats.'}</div>`;
        break;
      }
      case 'data8':
      case 'data16': {
        const pre = step.type === 'data8'
          ? `<select data-act="preset8">${DATA8_PRESETS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>`
          : `<label>Pairs <select data-field="pair">${DATA16_PAIRS.map((v) => `<option value="${v}"${v === step.pair ? ' selected' : ''}>${{ be: 'adjacent, high byte first', le: 'adjacent, low byte first', halves: 'first half = high, second = low' }[v]}</option>`).join('')}</select></label>`;
        body = `<div class="pe-rowlab">output line ← input line (tap two to swap)</div>${lineWidget(step.bits, 'D')}
          <div class="pe-mame"><input class="mono" data-field="bits" value="${esc(formatBitswap(step.bits))}" aria-label="MAME bitswap"><button type="button" data-act="copy">Copy</button></div>
          <div class="pe-fields">${pre}<button type="button" data-act="identity">Identity</button></div>`;
        break;
      }
      case 'addr': {
        const fit = step.bits.length !== lines ? `<button type="button" data-act="fit" title="The data has ${lines} address lines">Use A0–A${lines - 1}</button>` : '';
        body = `<div class="pe-rowlab">output line ← input line (tap two to swap)</div>${lineWidget(step.bits, 'A')}
          <div class="pe-mame"><input class="mono" data-field="bits" value="${esc(formatBitswap(step.bits, 'a'))}" aria-label="MAME bitswap"><button type="button" data-act="copy">Copy</button></div>
          <div class="pe-fields"><button type="button" data-act="identity">Identity</button>${fit}
          <label>XOR address <input class="mono" data-field="xor" value="0x${hex(step.xor)}" size="8"></label></div>`;
        break;
      }
      default:
    }
    if (CONDITIONAL.has(step.type)) body += condWidget(step, lines);
    return `<h3>${esc(STEP_LABELS[step.type])} <span class="pe-sp"></span><label class="muted"><input type="checkbox" data-act="toggle" ${step.on ? 'checked' : ''}> on</label></h3>
      <div class="muted pe-io">input ${kb(insize)} (0x${hex(insize)})</div>${body}`;
  }

  function combineDetail() {
    const c = state.pipeline.combine;
    const sizes = state.sources.map((s) => s.size);
    const fileOpts = (src) => state.sources.map((s, i) => `<option value="${i}"${i === src ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
    const rows = c.loads.map((l, i) => `<div class="pe-load" data-load="${i}">
      <select data-lfield="src" aria-label="File">${fileOpts(l.src)}</select>
      <label>at <input class="mono" data-lfield="offset" value="0x${hex(l.offset)}"></label>
      <label>from <input class="mono" data-lfield="from" value="0x${hex(l.from)}"></label>
      <label>len <input class="mono" data-lfield="length" value="${l.length ? `0x${hex(l.length)}` : ''}" placeholder="all"></label>
      <label>group <select data-lfield="group">${[1, 2, 4, 8].map((v) => `<option${v === l.group ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>skip <input class="mono" data-lfield="skip" value="${l.skip}" size="2"></label>
      <label><input type="checkbox" data-lfield="reverse" ${l.reverse ? 'checked' : ''}> reverse</label>
      <button type="button" data-act="delload" title="Remove this load">×</button></div>`).join('');
    return `<h3>Combine region</h3>
      <div class="muted pe-io">ROM_LOAD semantics: group bytes of the file, then skip bytes of the region · ${kb(regionSize(c, sizes))}</div>
      <div class="pe-fields"><label>Size <input class="mono" data-cfield="size" value="${c.size ? `0x${hex(c.size)}` : ''}" placeholder="auto"></label>
        <label>Fill <input class="mono" data-cfield="fill" value="0x${hex(c.fill)}" size="4"></label></div>
      <div class="pe-loads">${rows || '<p class="muted">No loads: the result is empty.</p>'}</div>
      <div class="pe-fields"><button type="button" data-act="addload">+ load</button></div>`;
  }

  function editorHTML() {
    const spec = state.pipeline;
    const sizes = state.sources.map((s) => s.size);
    const files = state.sources.map((s, i) => `<div class="pe-file"><span class="pe-name mono">${esc(s.name)}</span><span class="muted">${kb(s.size)}</span>
        <span class="pe-sp"></span>${addSelect(`src:${i}`)}<button type="button" data-act="fup" data-i="${i}" title="Earlier">▲</button><button type="button" data-act="fdown" data-i="${i}" title="Later">▼</button><button type="button" data-act="fdel" data-i="${i}" title="Remove the file">×</button></div>
        ${(spec.perSource[i] ?? []).map((st, k) => stepRow(st, `src:${i}:${k}`, k + 1)).join('')}`).join('');
    const preset = presetOf(spec.combine, sizes);
    const presetSel = `<select data-act="preset" aria-label="Combine">${COMBINE_PRESETS.map((p) => `<option value="${p.id}"${p.id === preset ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}<option value="custom"${preset === 'custom' ? ' selected' : ''}>Custom loads</option></select>`;
    const loads = spec.combine.loads.map((l) => `${esc(state.sources[l.src]?.name ?? '?')} → 0x${hex(l.offset)}${l.group > 1 || l.skip ? ` (${l.group}+${l.skip}${l.reverse ? ' rev' : ''})` : ''}`).join(' · ');
    return `
      <div class="pe-bar"><button type="button" data-act="undo"${undo.length ? '' : ' disabled'}>↶ Undo</button><button type="button" data-act="redo"${redo.length ? '' : ' disabled'}>↷ Redo</button></div>
      <div class="pe-preset-slot"></div>
      <div class="pe-block"><h3>Files <span class="pe-sp"></span><label class="button">+ Add files<input type="file" multiple hidden data-act="addfiles"></label></h3>
        ${files || `<p class="muted">Open or drop files; each one can have its own steps.<br>${PRIVACY_NOTE}</p>`}</div>
      <div class="pe-block${params().sel === 'combine' ? ' selected' : ''}" data-sel="combine"><h3>Combine <span class="pe-sp"></span>${presetSel}</h3>
        <div class="pe-loads-sum mono">${loads} · ${kb(regionSize(spec.combine, sizes))}</div></div>
      <div class="pe-block"><h3>Steps on the result <span class="pe-sp"></span>${addSelect('common')}</h3>
        ${spec.common.map((st, k) => stepRow(st, `common:${k}`, k + 1)).join('') || '<p class="muted">No steps yet.</p>'}</div>
      <div class="pe-block pe-detail">${detailHTML()}</div>
      <div class="pe-reg-slot"></div>
      <div class="pe-block"><h3>Output</h3><div class="pe-fields"><span class="muted">${pipe.data.length} bytes (0x${hex(pipe.data.length)})</span>
        <button type="button" data-act="save"${pipe.data.length ? '' : ' disabled'}>Save .bin</button>
        <button type="button" data-act="xopen" class="${exportOpen ? 'on' : ''}"${state.sources.length ? '' : ' disabled'} title="The pipeline as ROM_START and an init function in the style of a MAME driver">Export C++</button></div>
        <div class="pe-export-slot"></div></div>`;
  }

  function renderEditor() {
    const key = JSON.stringify([state.pipeline, params().sel, picked, state.sources, undo.length, redo.length, pipe.data.length, exportOpen]);
    if (key !== editorKey) {
      editorKey = key;
      const scroll = editor.scrollTop;
      editor.innerHTML = editorHTML();
      editor.querySelector('.pe-preset-slot').replaceWith(presetEl);
      editor.querySelector('.pe-reg-slot').replaceWith(regEl);
      editor.querySelector('.pe-export-slot').replaceWith(exportEl);
      editor.scrollTop = scroll;
    }
    renderPresets();
    renderReg();
    renderExport();
  }

  // ---- presets (D69) ----

  const allPresets = () => [...PIPELINE_PRESETS, ...userPresets];
  const presetById = (id) => allPresets().find((p) => p.id === id) ?? null;

  /** The loaded files as { name, size, crc } (CRC computed locally, once per file). */
  function loadedFiles() {
    const bytes = ctx.sourceBytes();
    return state.sources.map((s, i) => ({ name: s.name, size: s.size, crc: bytes[i] ? crcOf(bytes[i]) : '' }));
  }

  const presetLabel = (p) => `${p.game}${p.region ? ` — ${p.region}` : ''}`;
  const HOW = {
    crc: ['✓', 'ok', 'CRC matches'], name: ['≈', 'near', 'same name, other content'], size: ['≈', 'near', 'same size, other name and content'],
    order: ['?', 'near', 'taken by order'], missing: ['✗', 'bad', 'not loaded'],
  };

  function presetCard(p, loaded) {
    const m = matchFiles(p.files, loaded);
    const rows = p.files.map((f, i) => {
      const [icon, cls, title] = HOW[m.how[i]];
      const got = m.assign[i] >= 0 ? loaded[m.assign[i]] : null;
      const as = got && got.name !== f.name ? ` <span class="muted">← ${esc(got.name)}</span>` : '';
      return `<div class="pe-pf"><span class="pe-pi ${cls}" title="${title}">${icon}</span><span class="mono">${esc(f.name)}</span>
        <span class="muted mono">${kb(f.size)}${f.crc ? ` · ${f.crc}` : ''}</span>${as}</div>`;
    }).join('');
    const where = [p.set && `set <span class="mono">${esc(p.set)}</span>`, p.driver && `<span class="mono">${esc(p.driver)}</span>`,
      p.region && `region <span class="mono">${esc(p.region)}</span>`].filter(Boolean).join(' · ');
    const warn = !loaded.length ? 'Open the files first.' : m.exact ? '' : m.how.includes('missing')
      ? 'Some files are missing: their loads are left out.' : 'Not every file matches by CRC: the result will differ from MAME.';
    return `<div class="pe-pcard">
      <div><b>${esc(p.game)}</b>${where ? ` · ${where}` : ''}${p.builtin ? '' : ' <span class="muted">(mine)</span>'}</div>
      ${p.note ? `<div class="pe-io">${esc(p.note)}</div>` : ''}
      ${p.tiles ? `<div class="pe-io">Tiles page: <span class="mono">${esc(p.tiles.name || 'first layout')}</span> from the gfx_layout of the driver.</div>` : ''}
      ${p.disasm ? `<div class="pe-io">Disasm page: <span class="mono">${esc(cpuName(p.disasm.cpu))}</span>, base <span class="mono">0x${hex(p.disasm.base).padStart(8, '0')}</span>.</div>` : ''}
      <div class="pe-pfiles">${rows}</div>
      <div class="pe-fields"><button type="button" data-pact="apply"${loaded.length ? '' : ' disabled'}>Apply</button>
        ${p.builtin ? '' : '<button type="button" data-pact="delete">Delete</button>'}
        ${warn ? `<span class="pe-warn">${warn}</span>` : '<span class="pe-ok">✓ all files match by CRC</span>'}</div></div>`;
  }

  function renderPresets() {
    if (!presetEl) return;
    if (state.sources !== presetSources) {
      // other files: the choice made for the previous ones does not carry over
      presetSources = state.sources;
      presetSel = '';
    }
    const loaded = loadedFiles();
    const key = JSON.stringify([loaded, presetSel, userPresets.map((p) => p.id), state.pipeline === null]);
    if (key === presetKey) return;
    presetKey = key;
    const list = allPresets();
    const matching = loaded.length ? list.filter((p) => matchFiles(p.files, loaded).exact) : [];
    const opt = (p, mark = '') => `<option value="${esc(p.id)}"${p.id === presetSel ? ' selected' : ''}>${mark}${esc(presetLabel(p))}</option>`;
    const groups = [
      matching.length ? `<optgroup label="Matching the loaded files">${matching.map((p) => opt(p, '✓ ')).join('')}</optgroup>` : '',
      `<optgroup label="MAME sets">${PIPELINE_PRESETS.filter((p) => !matching.includes(p)).map((p) => opt(p)).join('')}</optgroup>`,
      userPresets.length ? `<optgroup label="Mine">${userPresets.filter((p) => !matching.includes(p)).map((p) => opt(p)).join('')}</optgroup>` : '',
    ].join('');
    const chosen = presetById(presetSel);
    const open = presetEl.querySelector('details')?.open ?? false;
    const name = presetEl.querySelector('[data-pfield="name"]')?.value ?? '';
    presetEl.innerHTML = `<h3>Presets <span class="pe-sp"></span><select data-pact="choose" aria-label="Preset"><option value="">— choose —</option>${groups}</select></h3>
      ${!chosen && matching.length ? `<div class="pe-phint">✓ The loaded files match <button type="button" class="pe-link" data-pact="show" data-id="${esc(matching[0].id)}">${esc(presetLabel(matching[0]))}</button>${matching.length > 1 ? ` and ${matching.length - 1} more` : ''}</div>` : ''}
      ${chosen ? presetCard(chosen, loaded) : ''}
      <details${open ? ' open' : ''}><summary>My presets</summary>
        <div class="pe-fields"><input data-pfield="name" placeholder="Name" value="${esc(name)}" aria-label="Preset name"><button type="button" data-pact="save"${state.sources.length ? '' : ' disabled'}>Save as preset</button></div>
        <div class="pe-fields"><button type="button" data-pact="export"${userPresets.length ? '' : ' disabled'}>Export mine (${userPresets.length})</button>
          <label class="button">Import…<input type="file" accept=".json,application/json" hidden data-pact="import"></label></div>
        <div class="pe-io">Saved in this browser only; the files, the pipeline and, in gfx_layout mode, the layout of the Tiles page.</div>
      </details>`;
  }

  function applyPreset(p) {
    const loaded = loadedFiles();
    if (!loaded.length) return;
    const m = matchFiles(p.files, loaded);
    picked = null;
    results = null;
    preview = null;
    commit(presetSpecFor(p, m.assign, loaded.length), '');
    const view = { compare: 'all', show: 'gfx' };
    if (p.tiles) {
      ctx.dispatch({ type: 'setViewParams', view: 'gfx-tiles', params: { layoutMode: 'gfx', layoutText: p.tiles.text, layoutName: p.tiles.name } });
      view.arrange = 'tiles';
    }
    if (p.disasm) ctx.dispatch({ type: 'setViewParams', view: 'disasm', params: { cpu: p.disasm.cpu, base: p.disasm.base } });
    setParams(view);
    ctx.showMessage(`Applied ${presetLabel(p)}${m.exact ? '' : ' — not every file matches by CRC'}`, !m.exact);
  }

  function savePreset() {
    const input = presetEl.querySelector('[data-pfield="name"]');
    const name = input.value.trim() || `${state.sources[0]?.name ?? 'files'} pipeline`;
    if (userPresets.length >= MAX_USER_PRESETS) {
      ctx.showMessage(`At most ${MAX_USER_PRESETS} presets`, true);
      return;
    }
    const tp = state.views['gfx-tiles'];
    const p = sanitizePreset({
      game: name, files: loadedFiles(), pipeline: state.pipeline,
      tiles: tp.layoutMode === 'gfx' ? { text: tp.layoutText, name: tp.layoutName } : null,
    });
    if (!p) return;
    userPresets = [...userPresets, p];
    if (!storeUserPresets(userPresets)) ctx.showMessage('Could not store the preset in this browser (storage full or blocked)', true);
    else ctx.showMessage(`Saved preset “${name}”`, false);
    input.value = '';
    presetSel = p.id;
    presetKey = '';
    renderPresets();
  }

  function onPresetClick(e) {
    const t = e.target.closest('[data-pact]');
    if (!t) return;
    const act = t.dataset.pact;
    if (act === 'apply') {
      const p = presetById(presetSel);
      if (p) applyPreset(p);
    } else if (act === 'delete') {
      userPresets = userPresets.filter((p) => p.id !== presetSel);
      storeUserPresets(userPresets);
      presetSel = '';
      presetKey = '';
      renderPresets();
    } else if (act === 'show') {
      presetSel = t.dataset.id;
      presetKey = '';
      renderPresets();
    } else if (act === 'save') {
      savePreset();
    } else if (act === 'export') {
      download(new Blob([serializePresets(userPresets)], { type: 'application/json' }), 'romtopsy-pipeline-presets.json');
      ctx.showMessage(`Exported ${userPresets.length} preset${userPresets.length === 1 ? '' : 's'}`, false);
    }
  }

  function onPresetChange(e) {
    const t = e.target;
    if (t.dataset.pact === 'choose') {
      presetSel = t.value;
      presetKey = '';
      renderPresets();
    } else if (t.dataset.pact === 'import' && t.files?.[0]) {
      const f = t.files[0];
      f.text().then((text) => {
        const list = parsePresets(text);
        const ids = new Set(userPresets.map((p) => p.id));
        const fresh = list.filter((p) => !ids.has(p.id));
        userPresets = [...userPresets, ...fresh].slice(0, MAX_USER_PRESETS);
        storeUserPresets(userPresets);
        presetKey = '';
        renderPresets();
        ctx.showMessage(`Imported ${fresh.length} preset${fresh.length === 1 ? '' : 's'}${fresh.length < list.length ? ` (${list.length - fresh.length} already there)` : ''}`, false);
      }).catch((err) => ctx.showMessage(`${f.name}: ${err.message ?? err}`, true));
    }
  }

  // ---- regularity (D66) ----

  /** Scorer of the target; Graphics follows the comparison's arrangement (linear or the Tiles page layout). */
  function scorer(dataLength = sides().after.length) {
    const p = params();
    const target = isTarget(p.target) ? p.target : 'generic';
    let tilesOpt = null;
    if (target === 'gfx' && p.arrange === 'tiles') {
      const g = gfxGeometry(dataLength);
      tilesOpt = { fmt: g.fmt, lay: g.lay };
    }
    return createScorer(target, { pixel: p.pixel, width: p.width, encoding: ctx.encoding(), tiles: tilesOpt });
  }

  /** Graphics scored in a tile layout reads the whole data: only the per-candidate full rebuild works. */
  const tilesTarget = () => params().target === 'gfx' && params().arrange === 'tiles';

  /** Range the score is computed on, in the "after" data (null = all of it). */
  function scoreRange() {
    const p = params();
    if (p.scope === 'selection' && state.selection) return state.selection;
    if (p.scope === 'visible' && visible) return visible;
    return null;
  }

  /** Inputs that decide search results: a change makes them stale. */
  const searchKey = () => {
    const p = params();
    const gfx = p.target !== 'gfx' ? 0 : p.arrange === 'tiles' ? [state.views['gfx-tiles'], state.gfx.pixel, p.tilesPerRow] : [p.pixel, p.width];
    return JSON.stringify([state.pipeline, p.sel, p.target, p.scope, p.compare, gfx,
      p.target === 'text' ? state.encoding : 0, state.sources.map((s) => [s.name, s.size])]);
  };

  function evaluator(budget = SAMPLE) {
    return createEvaluator({
      sources: ctx.sourceBytes(), pipe, where: whereObj(params().sel), mode: params().compare, scorer: scorer(), range: scoreRange(), budget,
    });
  }

  function cancelJob() {
    if (job) clearTimeout(job.timer);
    job = null;
  }

  function startJob(label, make) {
    cancelJob();
    preview = null;
    let gen;
    let baseline;
    try {
      ({ gen, baseline } = make());
    } catch (err) {
      ctx.showMessage(`Search failed: ${err.message ?? err}`, true);
      return;
    }
    const j = { gen, done: 0, total: 1, label, key: searchKey(), timer: 0, baseline };
    job = j;
    results = null;
    const tick = () => {
      if (job !== j) return;
      const t0 = performance.now();
      let r = null;
      try {
        do {
          r = j.gen.next();
          if (!r.done) {
            j.done = r.value.done;
            j.total = r.value.total;
          }
        } while (!r.done && performance.now() - t0 < SLICE_MS);
      } catch (err) {
        job = null;
        ctx.showMessage(`Search failed: ${err.message ?? err}`, true);
        regKey = '';
        renderReg();
        return;
      }
      if (r.done) {
        job = null;
        results = { key: j.key, list: r.value, baseline: j.baseline, label: j.label };
        regKey = '';
        renderReg();
        return;
      }
      const bar = regEl.querySelector('progress');
      if (bar) {
        bar.max = j.total;
        bar.value = j.done;
      }
      j.timer = setTimeout(tick, 0);
    };
    regKey = '';
    renderReg();
    j.timer = setTimeout(tick, 0);
  }

  function runSearch(kind) {
    const step = stepAt(params().sel);
    const { lo, hi } = lineRange;
    if (kind === 'swaps') {
      startJob('Swaps', () => {
        const ev = evaluator();
        return { gen: searchSwaps(step, ev.evaluate, lo, hi), baseline: ev.baseline };
      });
    } else if (kind === 'climb') {
      startJob('Climb', () => {
        const ev = evaluator();
        return { gen: climb(step, ev.evaluate, lo, hi, ev.baseline), baseline: ev.baseline };
      });
    } else if (kind === 'exhaustive') {
      startJob('Exhaustive', () => {
        const ev = evaluator();
        const small = evaluator(SMALL_SAMPLE);
        return { gen: exhaustive8(step, small.evaluate, ev.evaluate), baseline: ev.baseline };
      });
    } else if (kind === 'keys') {
      startJob('Keys', () => {
        const ev = evaluator();
        const input = ev.io?.input;
        if (!input) throw new Error('the step has no input');
        const list = xorCandidates(step, input, sampleRanges(input.length, params().compare === 'step' ? scoreRange() : null));
        return { gen: scoreList(list, ev.evaluate), baseline: ev.baseline };
      });
    } else if (kind === 'known') { // D157
      const bytes = knownBytes();
      if (!bytes || bytes.length < 3) { ctx.showMessage('Type a known text of 3 characters or more (in the current encoding)', true); return; }
      startJob('Keys from the text', () => {
        const ev = evaluator();
        const input = ev.io?.input;
        if (!input) throw new Error('the step has no input');
        const list = knownTextCandidates(step, input, bytes);
        if (!list.length) throw new Error(`no place where the data XOR “${knownText}” repeats a key of up to ${bytes.length - 2} byte${bytes.length === 3 ? '' : 's'} (a longer text finds longer keys)`);
        return { gen: scoreList(list, ev.evaluate), baseline: ev.baseline };
      });
    } else if (kind === 'presets') {
      startJob('Presets', () => {
        const ev = evaluator();
        return { gen: scoreList(combineCandidates(state.pipeline.combine, pipe.sizes), ev.evaluate), baseline: ev.baseline };
      });
    }
  }

  function candidateSpec(c) {
    return replaceIn(state.pipeline, whereObj(params().sel), c.region ?? c.steps);
  }

  function togglePreview(ci) {
    if (preview && preview.ci === ci) {
      preview = null;
    } else {
      const c = results?.list[ci];
      if (!c) return;
      const w = whereObj(params().sel);
      try {
        const p = buildPipeline(ctx.sourceBytes(), candidateSpec(c), pipe);
        const last = w.kind === 'combine' ? 'combine' : whereOf({ ...w, index: w.index + (c.steps?.length ?? 1) - 1 });
        preview = { key: searchKey(), ci, pipe: p, sel: last, label: c.label };
      } catch (err) {
        ctx.showMessage(`Preview failed: ${err.message ?? err}`, true);
        return;
      }
    }
    regKey = '';
    ctx.requestRender();
  }

  function applyCandidate(ci) {
    const c = results?.list[ci];
    if (!c) return;
    preview = null;
    results = null;
    picked = null;
    commit(candidateSpec(c), params().sel);
    ctx.showMessage(`Applied: ${c.label}`, false);
  }

  const pct = (v) => `${(v * 100).toFixed(0)}%`;
  const hx2 = (b) => hex(b).padStart(2, '0');

  function diagHTML(after, ranges) {
    const sel = stepAt(params().sel);
    const prof = addressProfile(after, ranges);
    const bars = [...prof].map((d, k) => {
      const s = Number.isNaN(d) ? 0 : Math.max(0, Math.min(1, 1 - d / 0.5));
      return `<div class="pe-pb" title="A${k}: ${Number.isNaN(d) ? '–' : `${(d * 8).toFixed(2)} bits differ on average`}"><i style="height:${Math.round(s * 100)}%"></i><span>${k}</span></div>`;
    }).reverse().join('');
    const pair = sel?.type === 'data16' ? sel.pair : null;
    const st = bitStats(after, ranges, pair);
    const n = st.bits;
    let grid = '';
    for (let j = n - 1; j >= 0; j--) {
      grid += `<span class="pe-bl">${j}</span>`;
      for (let k = n - 1; k >= 0; k--) {
        if (j === k) {
          grid += `<i class="pe-bd" style="--v:${st.ones[j].toFixed(3)}" title="D${j}: 1 in ${pct(st.ones[j])}, same as in the next ${pair ? 'word' : 'byte'} ${pct(st.agree[j])}"></i>`;
        } else {
          const phi = st.phi[j * n + k];
          grid += `<i class="${phi < 0 ? 'neg' : 'pos'}" style="--v:${Math.abs(phi).toFixed(3)}" title="D${j} / D${k}: correlation ${phi.toFixed(2)}"></i>`;
        }
      }
    }
    const one = xorModes(after, ranges, 1);
    const splits = lineModes(after, ranges, null, 24)
      .filter((m) => m.m0 !== m.m1 && m.n0 && m.n1)
      .sort((a, b) => Math.min(b.s0, b.s1) - Math.min(a.s0, a.s1))
      .slice(0, 3)
      .map((m) => `A${m.k}: <b>${hx2(m.m0)}</b> ${pct(m.s0)} / <b>${hx2(m.m1)}</b> ${pct(m.s1)}`);
    return `<div class="pe-rowlab">Address lines: how alike two bytes are that differ only in Ak (tall = alike)</div>
      <div class="pe-prof">${bars}</div>
      <div class="pe-rowlab">Data bits${pair ? ` (16-bit, ${pair})` : ''}: correlation; the diagonal is how often the bit is 1</div>
      <div class="pe-bits" style="--n:${n}"><span></span>${Array.from({ length: n }, (_, k) => `<span class="pe-bl">${n - 1 - k}</span>`).join('')}${grid}</div>
      <div class="pe-rowlab">Most common byte <b class="mono">${hx2(one.key[0])}</b> (${pct(one.share[0])})${splits.length ? ` · differs by line: <span class="mono">${splits.join(' · ')}</span>` : ''}</div>`;
  }

  /** Score and diagnostics of the "after" data, computed a moment after the view settles. */
  function scheduleDiag() {
    const { after } = sides();
    const range = scoreRange();
    const p = params();
    const gfx = p.target !== 'gfx' ? 0 : p.arrange === 'tiles' ? [state.views['gfx-tiles'], state.gfx.pixel, p.tilesPerRow] : [p.pixel, p.width];
    const key = JSON.stringify([state.pipeline, p.sel, p.target, p.scope, p.compare, range, after.length, gfx, state.encoding, preview?.ci ?? -1]);
    if (key === diag.key) return;
    clearTimeout(diagTimer);
    diagTimer = setTimeout(() => {
      if (!regEl?.isConnected) return;
      const data = sides().after;
      const ranges = sampleRanges(data.length, scoreRange());
      if (!ranges.length) {
        diag = { key, html: '<p class="muted">No data.</p>', score: '' };
      } else {
        const sc = scorer(data.length);
        diag = { key, html: diagHTML(data, ranges), score: sc.format(sc.score(data, ranges)) };
      }
      const body = regEl.querySelector('.pe-diag-body');
      if (body) body.innerHTML = diag.html;
      const s = regEl.querySelector('.pe-score');
      if (s) s.textContent = diag.score;
    }, 120);
  }

  function candidatesHTML() {
    const p = params();
    const where = p.sel;
    const step = where && where !== 'combine' ? stepAt(where) : null;
    if (job) {
      return `<div class="pe-fields"><span>${esc(job.label)}…</span><progress max="${job.total}" value="${job.done}"></progress><button type="button" data-act="ccancel">Cancel</button></div>`;
    }
    let tools;
    if (where === 'combine') {
      tools = state.sources.length > 1 ? '<button type="button" data-act="csearch" data-k="presets">Try presets</button>' : '<span class="muted">One file: nothing to combine.</span>';
    } else if (step && (step.type === 'addr' || step.type === 'data8' || step.type === 'data16')) {
      const n = step.bits.length;
      if (lineRange.sel !== where) lineRange = { sel: where, lo: 0, hi: n - 1 };
      const pre = step.type === 'addr' ? 'A' : 'D';
      const opt = (v) => Array.from({ length: n }, (_, k) => `<option value="${k}"${k === v ? ' selected' : ''}>${pre}${k}</option>`).join('');
      tools = `<label>Lines <select data-rfield="lo">${opt(Math.min(lineRange.lo, n - 1))}</select></label><label>to <select data-rfield="hi">${opt(Math.min(lineRange.hi, n - 1))}</select></label>
        <button type="button" data-act="csearch" data-k="swaps" title="Every swap of two lines in the range">Swaps</button>
        <button type="button" data-act="csearch" data-k="climb" title="Apply the best swap while the score improves">Climb</button>
        ${step.type === 'data8' ? `<button type="button" data-act="csearch" data-k="exhaustive"${p.compare === 'all' || tilesTarget() ? ` disabled title="${p.compare === 'all' ? 'Needs Compare: selected step' : 'Needs linear graphics or another target'} (too slow through the whole pipeline)"` : ' title="All 40320 orders of the 8 data lines"'}>Exhaustive</button>` : ''}`;
    } else if (step?.type === 'xor') {
      tools = `<button type="button" data-act="csearch" data-k="keys" title="Keys from the most common byte per phase (00 / FF fill) for keys of 1 to 16 bytes and the longer periods the data shows, and splits on one address line">Find keys</button>
        <input type="text" class="pe-known" value="${esc(knownText)}" placeholder="known text" title="A text that is in the plain data (a copyright, a name): keys that turn the data into it at some place, repeating more than once inside it" aria-label="Known text">
        <button type="button" data-act="csearch" data-k="known" title="Keys from the known text, in the current encoding">From text</button>`;
    } else {
      return '<p class="muted pe-hint">Select Address lines, Data lines, XOR or Combine for candidates.</p>';
    }
    let list = '';
    if (results && results.key === searchKey()) {
      const fmt = scorer().format;
      list = results.list.length ? `<div class="pe-cands">${results.list.map((c, ci) => {
        const d = c.score - results.baseline;
        const on = preview && preview.ci === ci;
        return `<div class="pe-cand${on ? ' on' : ''}" data-act="cprev" data-ci="${ci}" title="${esc(fmt(c.score))} · tap to preview">
          <span class="pe-cl mono">${esc(c.label)}</span><span class="pe-cd mono ${d > 1e-9 ? 'up' : d < -1e-9 ? 'down' : ''}">${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(4)}</span>
          <button type="button" data-act="capply" data-ci="${ci}">Apply</button></div>`;
      }).join('')}</div>` : '<p class="muted pe-hint">No candidates.</p>';
      list = `<div class="pe-rowlab">${esc(results.label)}: change of the score against the current step; tap = preview in the comparison</div>${list}`;
    }
    return `<div class="pe-fields">${tools}</div>${list}`;
  }

  function renderReg() {
    if (!regEl) return;
    if (job && job.key !== searchKey()) cancelJob();
    if (preview && preview.key !== searchKey()) preview = null;
    const p = params();
    const step = stepAt(p.sel);
    const blind = valueBlind(p.target) && step && ['data8', 'data16', 'xor'].includes(step.type);
    const key = JSON.stringify([searchKey(), !!job, results?.list.length ?? -1, results?.key, preview?.ci ?? -1, lineRange, !!state.selection]);
    if (key !== regKey) {
      regKey = key;
      const open = regEl.querySelector('details')?.open ?? !window.matchMedia(NARROW).matches;
      regEl.innerHTML = `<h3>Regularity</h3>
        <div class="pe-fields"><span class="cp-field">Target <cpu-pick data-rfield="target" codes prefix="code:" label-prefix="Code: " value="${esc(p.target)}"
          extras="${esc(JSON.stringify(TARGETS.filter((t) => !t.id.startsWith('code:')).map((t) => [t.id, t.label])))}"></cpu-pick></span>
          <label>On <select data-rfield="scope"><option value="whole"${p.scope === 'whole' ? ' selected' : ''}>all data</option><option value="visible"${p.scope === 'visible' ? ' selected' : ''}>visible part</option><option value="selection"${p.scope === 'selection' ? ' selected' : ''}${state.selection ? '' : ' disabled'}>selection</option></select></label></div>
        <div class="pe-io">Score of the “after” pane${p.compare === 'all' ? ' (the result)' : ' (output of the selected step)'}: <span class="pe-score mono">${esc(diag.score)}</span></div>
        ${blind ? '<p class="pe-warn">Generic cannot see data-line swaps or XOR keys (they only rename byte values): choose Graphics, Code or Text.</p>' : ''}
        ${candidatesHTML()}
        <details${open ? ' open' : ''}><summary>Diagnostics</summary><div class="pe-diag-body">${diag.html}</div></details>`;
    }
  }

  // ---- C++ export (D66) ----

  function renderExport() {
    if (!exportEl) return;
    exportEl.hidden = !exportOpen;
    if (!exportOpen) return;
    if (!exportEl.firstChild) {
      exportEl.innerHTML = `<div class="pe-fields">
          <label>Set <input class="mono" data-xfield="set" placeholder="${esc(identifierOf(state.sources[0]?.name))}"></label>
          <label>Region <input class="mono" data-xfield="region" value="${esc(exportOpts.region)}"></label>
          <label>Class <input class="mono" data-xfield="cls" value="${esc(exportOpts.cls)}"></label></div>
        <textarea class="mono pe-code" readonly spellcheck="false" rows="14" aria-label="C++"></textarea>
        <div class="pe-fields"><button type="button" data-act="xcopy">Copy</button><button type="button" data-act="xsave">Save .cpp</button><span class="muted pe-xnote"></span></div>`;
    }
    const key = JSON.stringify([state.pipeline, state.sources.map((s) => [s.name, s.size]), exportOpts]);
    if (key === exportKey) return;
    exportKey = key;
    const bytes = ctx.sourceBytes();
    const names = state.sources.map((s) => s.name);
    const spec = state.pipeline;
    Promise.all(bytes.map(hashesOf)).then((hashes) => {
      if (exportKey !== key || !exportEl) return;
      const files = bytes.map((d, i) => ({ name: names[i], size: d.length, ...hashes[i] }));
      const out = exportCpp(spec, files, exportOpts);
      exportEl.querySelector('.pe-code').value = out.text;
      exportEl.querySelector('.pe-xnote').textContent = out.warnings.length ? `${out.warnings.length} warning${out.warnings.length > 1 ? 's' : ''} at the top` : '';
    }, (err) => ctx.showMessage(`Export failed: ${err.message ?? err}`, true));
  }

  function exportText() {
    return exportEl?.querySelector('.pe-code')?.value ?? '';
  }

  // ---- editor events ----

  function onClick(e) {
    const t = e.target.closest('[data-act]');
    const rowEl = e.target.closest('[data-sel]');
    if (!t) {
      if (rowEl && !e.target.closest('select, input, label')) selectStep(rowEl.dataset.sel);
      return;
    }
    const act = t.dataset.act;
    const where = rowEl?.dataset.sel ?? params().sel;
    const spec = clone(state.pipeline);
    switch (act) {
      case 'undo':
        if (undo.length) {
          redo.push(state.pipeline);
          ctx.dispatch({ type: 'setPipeline', pipeline: undo.pop() });
        }
        return;
      case 'redo':
        if (redo.length) {
          undo.push(state.pipeline);
          ctx.dispatch({ type: 'setPipeline', pipeline: redo.pop() });
        }
        return;
      case 'up':
      case 'down': {
        const loc = locate(spec, where);
        const j = loc.index + (act === 'up' ? -1 : 1);
        if (j < 0 || j >= loc.list.length) return;
        [loc.list[loc.index], loc.list[j]] = [loc.list[j], loc.list[loc.index]];
        commit(spec, where.replace(/\d+$/, String(j)));
        return;
      }
      case 'del': {
        const loc = locate(spec, where);
        loc.list.splice(loc.index, 1);
        commit(spec, params().sel === where ? '' : params().sel);
        return;
      }
      case 'fup':
      case 'fdown':
        ctx.moveSource(Number(t.dataset.i), act === 'fup' ? -1 : 1);
        return;
      case 'fdel':
        ctx.removeSource(Number(t.dataset.i));
        setParams({ sel: '' });
        return;
      case 'line':
        lineTap(Number(t.dataset.k));
        return;
      case 'cond': {
        const b = Number(t.dataset.b);
        updateStep(params().sel, (st) => {
          const bit = 1 << b;
          const c = st.cond ?? { mask: 0, value: 0 };
          if (!(c.mask & bit)) st.cond = { mask: c.mask | bit, value: c.value & ~bit };
          else if (!(c.value & bit)) st.cond = { mask: c.mask, value: c.value | bit };
          else st.cond = { mask: c.mask & ~bit, value: c.value & ~bit };
        });
        return;
      }
      case 'identity':
        picked = null;
        updateStep(params().sel, (st) => { st.bits = identityBits(st.bits.length); });
        return;
      case 'fit': {
        const lines = addressBits(Math.max(2, inputSizeOf(params().sel)));
        updateStep(params().sel, (st) => {
          const n = st.bits.length;
          if (n < lines) st.bits = [...identityBits(lines).slice(0, lines - n), ...st.bits];
          else st.bits = st.bits.slice(n - lines).every((b) => b < lines) ? st.bits.slice(n - lines) : identityBits(lines);
        });
        return;
      }
      case 'copy': {
        const st = stepAt(params().sel);
        if (st?.bits) {
          navigator.clipboard.writeText(formatBitswap(st.bits, st.type === 'addr' ? 'a' : 'x')).then(
            () => ctx.showMessage('Copied the bitswap', false), (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true));
        }
        return;
      }
      case 'addload':
        spec.combine.loads.push({ src: 0, offset: regionSize(spec.combine, state.sources.map((s) => s.size)), from: 0, length: 0, skip: 0, group: 1, reverse: false });
        commit(spec);
        return;
      case 'delload':
        spec.combine.loads.splice(Number(t.closest('[data-load]').dataset.load), 1);
        commit(spec);
        return;
      case 'save': {
        const name = `${baseName(state.sources[0]?.name)}_pipeline.bin`;
        download(new Blob([pipe.data], { type: 'application/octet-stream' }), name);
        ctx.showMessage(`Saved ${pipe.data.length} bytes as ${name}`, false);
        return;
      }
      case 'csearch':
        runSearch(t.dataset.k);
        return;
      case 'ccancel':
        cancelJob();
        regKey = '';
        renderReg();
        return;
      case 'cprev':
        togglePreview(Number(t.dataset.ci));
        return;
      case 'capply':
        applyCandidate(Number(t.dataset.ci));
        return;
      case 'xopen':
        exportOpen = !exportOpen;
        ctx.requestRender();
        return;
      case 'xcopy':
        navigator.clipboard.writeText(exportText()).then(
          () => ctx.showMessage('Copied the C++ code', false), (err) => ctx.showMessage(`Copy failed: ${err.message ?? err}`, true));
        return;
      case 'xsave': {
        const name = `${identifierOf(exportOpts.set || state.sources[0]?.name)}.cpp`;
        download(new Blob([exportText()], { type: 'text/x-c++src' }), name);
        ctx.showMessage(`Saved ${name}`, false);
        return;
      }
      default:
    }
  }

  function selectStep(where) {
    picked = null;
    setParams({ sel: where });
  }

  function lineTap(k) {
    if (picked === null) {
      picked = k;
      editorKey = '';
      ctx.requestRender();
      return;
    }
    if (picked === k) {
      picked = null;
      editorKey = '';
      ctx.requestRender();
      return;
    }
    const a = picked;
    picked = null;
    updateStep(params().sel, (st) => { [st.bits[a], st.bits[k]] = [st.bits[k], st.bits[a]]; });
  }

  function onChange(e) {
    const t = e.target;
    const act = t.dataset.act;
    const where = t.closest('[data-sel]')?.dataset.sel ?? params().sel;
    const rf = t.dataset.rfield;
    if (rf === 'target' || rf === 'scope') {
      setParams({ [rf]: t.value });
      return;
    }
    if (rf === 'lo' || rf === 'hi') {
      const v = Number(t.value);
      lineRange = { ...lineRange, [rf]: v };
      if (lineRange.lo > lineRange.hi) lineRange = rf === 'lo' ? { ...lineRange, hi: v } : { ...lineRange, lo: v };
      regKey = '';
      renderReg();
      return;
    }
    if (t.dataset.xfield) {
      exportOpts[t.dataset.xfield] = t.value.trim();
      renderExport();
      return;
    }
    if (act === 'toggle') {
      updateStep(where, (st) => { st.on = t.checked; });
      return;
    }
    if (act === 'add' && t.value) {
      const target = t.dataset.target;
      const step = defaultStep(t.value, chainEndSize(target));
      const spec = clone(state.pipeline);
      const list = target === 'common' ? spec.common : spec.perSource[Number(target.slice(4))];
      list.push(step);
      picked = null;
      commit(spec, target === 'common' ? `common:${list.length - 1}` : `${target}:${list.length - 1}`);
      return;
    }
    if (act === 'addfiles') {
      if (t.files?.length) ctx.addFiles([...t.files]);
      return;
    }
    if (act === 'preset') {
      if (t.value === 'custom') {
        setParams({ sel: 'combine' });
        return;
      }
      const spec = clone(state.pipeline);
      spec.combine = { type: 'region', size: 0, fill: 0, loads: presetLoads(t.value, state.sources.map((s) => s.size)) };
      commit(spec);
      return;
    }
    if (act === 'preset8') {
      const bits = preset8(t.value);
      if (bits) updateStep(params().sel, (st) => { st.bits = bits; });
      return;
    }
    if (t.dataset.lfield) {
      const i = Number(t.closest('[data-load]').dataset.load);
      const f = t.dataset.lfield;
      const spec = clone(state.pipeline);
      const l = spec.combine.loads[i];
      let v;
      if (f === 'reverse') v = t.checked;
      else if (f === 'src' || f === 'group') v = Number(t.value);
      else if (f === 'skip') v = Number.parseInt(t.value, 10);
      else v = parseHex(t.value);
      if (!Number.isFinite(v) && typeof v !== 'boolean') {
        t.classList.add('invalid');
        return;
      }
      l[f] = v;
      commit(spec);
      return;
    }
    if (t.dataset.cfield) {
      const v = parseHex(t.value);
      if (!Number.isFinite(v)) {
        t.classList.add('invalid');
        return;
      }
      const spec = clone(state.pipeline);
      spec.combine[t.dataset.cfield] = t.dataset.cfield === 'fill' ? v & 255 : v;
      commit(spec);
      return;
    }
    const f = t.dataset.field;
    if (!f) return;
    const st = stepAt(params().sel);
    if (!st) return;
    if (f.startsWith('opt.')) { // an option of the Unpack format (D113)
      const key = f.slice(4);
      const p = (FORMAT_BY_ID[st.format]?.params ?? []).find((x) => x.key === key);
      if (!p) return;
      const v = p.number ? (t.value.trim() ? parseHex(t.value) : 0) : p.options.find(([k]) => String(k) === t.value)?.[0];
      if (v === undefined || (p.number && !Number.isFinite(v))) {
        t.classList.add('invalid');
        return;
      }
      updateStep(params().sel, (s) => { s.opts = { ...s.opts, [key]: v }; });
      return;
    }
    let v;
    switch (f) {
      case 'format':
        if (!UNPACK_FORMATS.includes(t.value)) return;
        updateStep(params().sel, (s) => { s.format = t.value; s.opts = formatOptions(t.value); });
        return;
      case 'offset':
        v = parseHex(t.value);
        break;
      case 'start':
      case 'length':
      case 'xor':
        v = parseHex(t.value);
        break;
      case 'count':
      case 'unit':
      case 'phase':
      case 'group':
        v = Number(t.value);
        break;
      case 'pair':
        v = t.value;
        break;
      case 'key': {
        const parts = t.value.trim().replace(/^0x/i, '').split(/[\s,]+/).filter(Boolean)
          .flatMap((p) => (/^[0-9a-f]+$/i.test(p) && p.length % 2 === 0 ? p.match(/../g) : ['zz']));
        v = parts.length >= 1 && parts.length <= 256 && parts.every((p) => /^[0-9a-f]{2}$/i.test(p)) ? parts.map((p) => Number.parseInt(p, 16)) : NaN;
        break;
      }
      case 'bits': {
        const lines = st.type === 'addr' ? addressBits(Math.max(2, inputSizeOf(params().sel))) : st.bits.length;
        v = parseBitswap(t.value, lines) ?? (st.type === 'addr' ? parseBitswap(t.value) : null);
        if (v && st.type !== 'addr' && v.length !== st.bits.length) v = null;
        break;
      }
      default:
    }
    if (v === null || (typeof v === 'number' && !Number.isFinite(v)) || (f === 'key' && !Array.isArray(v))) {
      t.classList.add('invalid');
      return;
    }
    picked = null;
    updateStep(params().sel, (s) => {
      s[f] = v;
      if (f === 'count') s.phase = Math.min(s.phase, v - 1);
    });
  }

  // ---- comparison ----

  function concatOf(list) {
    const n = list.reduce((a, d) => a + d.length, 0);
    const out = new Uint8Array(n);
    let at = 0;
    for (const d of list) {
      out.set(d, at);
      at += d.length;
    }
    return out;
  }

  function derivedOf(p) {
    let d = derived.get(p);
    if (!d) {
      d = {};
      derived.set(p, d);
    }
    return d;
  }

  /** { before, after, labels } for the comparison; a previewed candidate replaces the "after" side. */
  function sides() {
    const s = baseSides();
    if (preview && preview.key === searchKey()) {
      let after = preview.pipe.data;
      if (params().compare === 'step') after = preview.pipe.steps.find((x) => whereOf(x.where) === preview.sel)?.output ?? after;
      return { before: s.before, after, labels: [s.labels[0], `candidate: ${preview.label}`] };
    }
    return s;
  }

  function baseSides() {
    const io = params().compare === 'step' ? selectedIO() : null;
    if (io && io.where.kind === 'combine') {
      const d = derivedOf(pipe);
      d.concat ??= concatOf(io.inputs);
      return { before: d.concat, after: io.output, labels: ['files, one after another', 'combined'] };
    }
    if (io) {
      const name = `${STEP_LABELS[io.spec.type]}${io.where.kind === 'source' ? ` (${state.sources[io.where.source]?.name})` : ''}`;
      return { before: io.input, after: io.output, labels: [`${name}: input`, `${name}: output`] };
    }
    const d = derivedOf(pipe);
    if (!d.bypassed) {
      try {
        d.bypassed = buildPipeline(ctx.sourceBytes(), bypassedSpec(pipe.spec), pipe).data;
      } catch {
        d.bypassed = new Uint8Array(0);
      }
    }
    return { before: d.bypassed, after: pipe.data, labels: ['all steps off', 'result'] };
  }

  /**
   * Format and layout of the comparison for data of `dataLength` bytes: linear with its own width and
   * format, or the tile layout of the Tiles page (D67; RGN_FRAC depends on the length).
   */
  function gfxGeometry(dataLength = pipe.data.length) {
    const p = params();
    if (p.arrange === 'tiles') {
      const tp = state.views['gfx-tiles'];
      let s = tileSetup(tp, state.gfx.pixel, dataLength);
      const error = s.error;
      if (error) s = tileSetup({ ...tp, layoutMode: 'builtin' }, state.gfx.pixel, dataLength);
      const perRow = Math.max(1, Math.min(p.tilesPerRow, Math.floor(MAX_WIDTH / s.tl.tileW)));
      const lay = tiles(s.tl, perRow);
      return { fmt: s.fmt, lay, rowBits: lay.rowBits, ev: s.ev, error };
    }
    const fmt = createPixelFormat({ ...p.pixel }, 0);
    const lay = linear(p.width, fmt.bpp);
    return { fmt, lay, rowBits: lay.rowBits, ev: null, error: null };
  }

  function drawGfx(canvas, data) {
    const p = params();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const { fmt, lay } = gfxGeometry(data.length);
    const zoom = p.zoom;
    const extent = lay.limitBits !== undefined ? Math.min(data.length * 8, lay.limitBits) : data.length * 8;
    const total = Math.ceil(extent / lay.rowBits);
    const firstRow = Math.floor((state.offset * 8) / lay.rowBits);
    const rows = Math.max(0, Math.min(Math.ceil(H / (zoom * lay.rowHeight)), total - firstRow));
    visible = { start: Math.floor((firstRow * lay.rowBits) / 8), end: Math.ceil(((firstRow + rows) * lay.rowBits) / 8) };
    const visW = Math.min(lay.width, Math.ceil(W / zoom));
    const palette = fmt.indexed ? buildPalette({
      kind: p.palette, format: 'GGGRRRBB', seed: 1, offset: 0, dataFormat: 'xBGR1555', dataEndian: 'be', expand: 'replicate', xor: 0, bank: 0,
    }, fmt.bpp, data, 0) : null;
    const img = rows ? decodeImage(data, 0, firstRow, rows, visW, fmt, lay, palette) : new Uint32Array(0);
    const lines = rows * lay.rowHeight;
    const frame = new Uint32Array(W * H);
    blitZoomed(img, visW, lines, zoom, frame, W, H, theme().bg);
    checkerNoData(frame, W, Math.min(W, visW * zoom), Math.min(H, lines * zoom));
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(frame.buffer), W, H), 0, 0);
  }

  /** "layout: tilelayout 16×16 (Tiles page)" */
  function arrangeLabel() {
    const g = gfxGeometry();
    const t = g.lay.tile;
    if (g.error) return `<span class="pe-err">Tiles page layout: ${esc(g.error.message)}</span> · showing its built-in settings`;
    if (g.ev) return `layout: <b>${esc(g.ev.name)} ${t.tileW}×${t.tileH}</b> (Tiles page)`;
    return `layout: <b>${t.tileW}×${t.tileH}</b> ${esc(pixelSummary(state.gfx.pixel))} (Tiles page)`;
  }

  function hexRowBytes(el) {
    return el.clientWidth < 420 ? 8 : 16;
  }

  function drawHex(el, data, other) {
    const bpr = hexRowBytes(el);
    const lineH = 18;
    const rows = Math.max(1, Math.floor(el.clientHeight / lineH));
    const start = Math.floor(state.offset / bpr) * bpr;
    visible = { start, end: Math.min(data.length, start + rows * bpr) };
    const digits = Math.max(6, hex(Math.max(0, data.length - 1)).length);
    let html = '';
    for (let r = 0; r < rows; r++) {
      const base = start + r * bpr;
      if (base >= data.length) break;
      let line = `<span class="muted">${hex(base).padStart(digits, '0')}</span> `;
      for (let i = 0; i < bpr && base + i < data.length; i++) {
        const b = data[base + i];
        const h = hex(b).padStart(2, '0');
        line += other && base + i < other.length && other[base + i] !== b ? `<span class="pe-diff">${h}</span> ` : `${h} `;
      }
      html += `${line}\n`;
    }
    el.innerHTML = html;
  }

  function renderCompare() {
    const p = params();
    const single = p.layout === 'single' || narrow();
    const { before, after, labels } = sides();
    const panes = root.querySelectorAll('.pe-pane');
    const show = single ? [showBefore ? 'before' : 'after'] : ['before', 'after'];
    panes.forEach((pane) => {
      const side = pane.dataset.side;
      pane.hidden = !show.includes(side);
      if (pane.hidden) return;
      const data = side === 'before' ? before : after;
      const other = side === 'before' ? after : before;
      pane.querySelector('.pe-ph').innerHTML = `<b>${side === 'before' ? 'Before' : 'After'}</b> ${esc(labels[side === 'before' ? 0 : 1])} · ${kb(data.length)}${single ? ' <span class="muted">· tap to switch</span>' : ''}`;
      const canvas = pane.querySelector('canvas');
      const hexEl = pane.querySelector('.pe-hex');
      canvas.hidden = p.show !== 'gfx';
      hexEl.hidden = p.show !== 'hex';
      if (p.show === 'gfx') drawGfx(canvas, data);
      else drawHex(hexEl, data, other);
    });
    const tb = root.querySelector('.pe-ctool');
    tb.querySelector('[data-c="compare"]').value = p.compare;
    tb.querySelector('[data-c="width"]').value = String(p.width);
    tb.querySelector('[data-c="zoom"]').value = String(p.zoom);
    tb.querySelector('[data-c="format"]').value = formatId(p.pixel);
    tb.querySelector('[data-c="palette"]').value = p.palette;
    for (const b of tb.querySelectorAll('[data-show]')) b.classList.toggle('on', b.dataset.show === p.show);
    for (const b of tb.querySelectorAll('[data-layout]')) b.classList.toggle('on', b.dataset.layout === (single ? 'single' : 'split'));
    tb.querySelector('.pe-layout').hidden = narrow();
    for (const b of tb.querySelectorAll('[data-arrange]')) b.classList.toggle('on', b.dataset.arrange === p.arrange);
    const tpr = tb.querySelector('[data-c="tpr"]');
    if (document.activeElement !== tpr) tpr.value = String(p.tilesPerRow);
    for (const el of tb.querySelectorAll('.pe-gfxonly')) {
      el.hidden = p.show !== 'gfx' || (el.classList.contains('pe-tilesonly') && p.arrange !== 'tiles')
        || (el.classList.contains('pe-linonly') && p.arrange === 'tiles');
    }
    if (p.show === 'gfx' && p.arrange === 'tiles') {
      const html = arrangeLabel();
      const src = tb.querySelector('.pe-lsrc');
      if (src.innerHTML !== html) src.innerHTML = html;
    }
  }

  /** Bytes per scroll row of the comparison. */
  function rowStepBits() {
    if (params().show === 'hex') return hexRowBytes(root.querySelector('.pe-pane:not([hidden]) .pe-hex') ?? root) * 8;
    return gfxGeometry().rowBits;
  }

  function scrollRows(rows) {
    const step = rowStepBits();
    const cur = Math.floor((state.offset * 8) / step) * step;
    ctx.dispatch({ type: 'setPositionBits', bits: Math.max(0, cur + rows * step) });
  }

  function onCompareTool(e) {
    const t = e.target;
    if (t.dataset.show) setParams({ show: t.dataset.show });
    else if (t.dataset.layout) setParams({ layout: t.dataset.layout });
    else if (t.dataset.arrange) setParams({ arrange: t.dataset.arrange });
  }

  function onCompareChange(e) {
    const t = e.target;
    switch (t.dataset.c) {
      case 'compare':
        setParams({ compare: t.value });
        break;
      case 'width': {
        const v = Number.parseInt(t.value, 10);
        if (Number.isFinite(v)) setParams({ width: v });
        break;
      }
      case 'zoom':
        setParams({ zoom: Number(t.value) });
        break;
      case 'tpr': {
        const v = Number.parseInt(t.value, 10);
        if (Number.isFinite(v)) setParams({ tilesPerRow: v });
        break;
      }
      case 'format': {
        const f = FORMATS.find(([id]) => id === t.value);
        if (f) setParams({ pixel: { ...params().pixel, ...f[2] } });
        break;
      }
      case 'palette':
        setParams({ palette: t.value });
        break;
      default:
    }
  }

  // ---- mount ----

  function mount(container, viewCtx) {
    ctx = viewCtx;
    root = document.createElement('section');
    root.className = 'view pe-view';
    root.innerHTML = `
      <div class="pe-main">
        <section class="pe-editor"></section>
        <section class="pe-compare">
          <div class="pe-ctool">
            <label>Compare <select data-c="compare"><option value="step">Selected step: input ↔ output</option><option value="all">All steps off ↔ result</option></select></label>
            <span class="pe-seg"><button type="button" data-show="gfx">Graphics</button><button type="button" data-show="hex">Hex</button></span>
            <span class="pe-seg pe-gfxonly"><button type="button" data-arrange="linear">Linear</button><button type="button" data-arrange="tiles" title="The tile layout of the Tiles page (built-in or gfx_layout)">Tiles</button></span>
            <span class="pe-gfxonly pe-tilesonly pe-lsrc"></span>
            <label class="pe-gfxonly pe-tilesonly">Tiles per row <input type="number" data-c="tpr" min="1" max="256" class="mono"></label>
            <label class="pe-gfxonly pe-linonly">Width <input type="number" data-c="width" min="8" max="8192" class="mono"></label>
            <label class="pe-gfxonly">Zoom <select data-c="zoom">${ZOOMS.map((z) => `<option value="${z}">×${z}</option>`).join('')}</select></label>
            <label class="pe-gfxonly pe-linonly">Format <select data-c="format">${FORMATS.map(([id, l]) => `<option value="${id}">${esc(l)}</option>`).join('')}</select></label>
            <label class="pe-gfxonly">Palette <select data-c="palette">${PALETTES.map(([id, l]) => `<option value="${id}">${l}</option>`).join('')}</select></label>
            <span class="pe-seg pe-layout"><button type="button" data-layout="split">Split</button><button type="button" data-layout="single">Single</button></span>
          </div>
          <div class="pe-panes">
            ${['before', 'after'].map((side) => `<div class="pe-pane" data-side="${side}"><div class="pe-ph"></div>
              <div class="pe-cv"><canvas></canvas><pre class="pe-hex mono" hidden></pre></div></div>`).join('')}
          </div>
        </section>
      </div>`;
    editor = root.querySelector('.pe-editor');
    regEl = document.createElement('div');
    regEl.className = 'pe-block pe-reg';
    // D157: the known text is kept as typed; Enter searches
    regEl.addEventListener('input', (e) => { if (e.target.classList.contains('pe-known')) knownText = e.target.value; });
    regEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.classList.contains('pe-known')) return;
      e.preventDefault();
      knownText = e.target.value;
      runSearch('known');
    });
    exportEl = document.createElement('div');
    exportEl.className = 'pe-export';
    presetEl = document.createElement('div');
    presetEl.className = 'pe-block pe-presets';
    presetEl.addEventListener('click', onPresetClick);
    presetEl.addEventListener('change', onPresetChange);
    presetKey = '';
    regKey = '';
    exportKey = '';
    diag = { key: '', html: '', score: '' };
    editor.addEventListener('click', onClick);
    editor.addEventListener('change', onChange);
    const tool = root.querySelector('.pe-ctool');
    tool.addEventListener('click', onCompareTool);
    tool.addEventListener('change', onCompareChange);

    const panes = root.querySelector('.pe-panes');
    panes.addEventListener('wheel', (e) => {
      e.preventDefault();
      scrollRows(Math.sign(e.deltaY) * (e.shiftKey ? 32 : 4));
    }, { passive: false });
    panes.addEventListener('pointerdown', (e) => {
      drag = { id: e.pointerId, y: e.clientY, moved: false, startBits: state.offset * 8 };
      panes.setPointerCapture(e.pointerId);
    });
    panes.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.y;
      if (Math.abs(dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      const dpr = window.devicePixelRatio || 1;
      const unitPx = params().show === 'hex' ? 18 : (params().zoom * gfxGeometry().lay.rowHeight) / dpr;
      const rows = Math.round(-dy / unitPx);
      const step = rowStepBits();
      const base = Math.floor(drag.startBits / step) * step;
      ctx.dispatch({ type: 'setPositionBits', bits: Math.max(0, base + rows * step) });
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const tap = !drag.moved;
      drag = null;
      if (tap && (params().layout === 'single' || narrow())) {
        showBefore = !showBefore;
        ctx.requestRender();
      }
    };
    panes.addEventListener('pointerup', end);
    panes.addEventListener('pointercancel', () => { drag = null; });
    new ResizeObserver(() => ctx.requestRender()).observe(panes);
    container.append(root);
    editorKey = '';
  }

  function unmount() {
    cancelJob();
    clearTimeout(diagTimer);
    preview = null;
    root?.remove();
    root = editor = regEl = exportEl = presetEl = null;
    picked = null;
  }

  function render(s, pipeline) {
    state = s;
    pipe = pipeline;
    if (params().sel && params().sel !== 'combine' && !stepAt(params().sel)) {
      ctx.dispatch({ type: 'setViewParams', view: VIEW_ID, params: { sel: '' } });
      return;
    }
    renderEditor();
    renderCompare();
    scheduleDiag();
  }

  function status() {
    const all = [...state.pipeline.perSource.flat(), ...state.pipeline.common];
    const on = all.filter((x) => x.on).length;
    return `${state.sources.length} file${state.sources.length === 1 ? '' : 's'} · ${on} of ${all.length} steps on · result ${pipe.data.length} bytes`;
  }

  return { id: VIEW_ID, title: 'Pipeline', mount, unmount, render, status };
}
