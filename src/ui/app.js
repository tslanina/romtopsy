// Application shell: state, dispatch, render loop, page switcher, top bar, Save / Load state (D63), the data
// pipeline (D64): sources, rebuild on change, the position follows the data.

import { defaultState, reduce } from '../core/state.js';
import { buildPipeline } from '../core/pipeline.js';
import { remapSources } from '../core/transforms.js';
import { loadSource } from '../core/source.js';
import { serializeState, parseState, stateFileName } from '../core/statefile.js';
import { applyBookmark, filesOf, sameFiles } from '../core/bookmarks.js';
import { download } from '../views/download.js';
import { setupFileInput, setupDropTarget } from './files.js';
import { createPipelineView } from '../views/pipeline.js';
import { createGfxLinearView } from '../views/gfx-linear.js';
import { createGfxTilesView } from '../views/gfx-tiles.js';
import { createHexView } from '../views/hex.js';
import { createTextView } from '../views/text.js';
import { createAudioView } from '../views/audio.js';
import { createDisasmView } from '../views/disasm.js';
import { createIdentifyView } from '../views/identify.js';
import { createRipperView } from '../views/ripper.js';
import { createCompareView } from '../views/compare.js';
import { createMapView } from '../views/map.js';
import { createTilemapView } from '../views/tilemap.js';
import { createTablesView } from '../views/tables.js';
import { createRecordsView } from '../views/records.js';
import { createStatsView } from '../views/stats.js';
import { setupSearch } from './search.js';
import { setupBookmarks } from './bookmarks.js';
import { setupEncoding } from './encoding.js';
import { VERSION } from '../version.js';
import { setCpuPickContext } from './cpu-pick.js';
import { loadRules } from '../views/rules.js';
import { headerCpus } from '../core/identify/identify.js';
import { logoSvg } from './logo.js';
import { createSplash } from './splash.js';

// The top bar in the order of work on an unknown file (D136): what it is, the whole of it, its transforms | the
// views by kind of data | the tools; '|' is a separator between the groups.
const NAV = [createIdentifyView(), createMapView(), createStatsView(), createPipelineView(), '|',
  createHexView(), createTextView(), createGfxLinearView(), createGfxTilesView(), createTilemapView(), createDisasmView(), createTablesView(), createRecordsView(), createAudioView(), '|',
  createRipperView(), createCompareView()];
const views = new Map(NAV.filter((v) => v !== '|').map((v) => [v.id, v]));

let state = defaultState();
let sources = [];           // { name, bytes }
let pipeline = buildPipeline([]);
let activeView = null;
let renderPending = false;
let message = null;         // { text, error }
// from a state file or a bookmark, waiting for its files: { files, pipeline, posBits, anchorBits, selection? }
let pending = null;
let search = null;
let bookmarks = null;
let encodingUi = null;

const $ = (sel) => document.querySelector(sel);
$('#app-version').textContent = VERSION;
$('#brand-tile').innerHTML = logoSvg(24);
// D139: on the first start, and from the logo; closing it redraws (the Identify page shows the autorun choice)
const splash = createSplash({ version: VERSION, onClose: () => requestRender() });
const ui = {
  fileInput: $('#file-input'),
  clearFiles: $('#files-clear'),
  dropOverlay: $('#drop-overlay'),
  fileInfo: $('#file-info'),
  offset: $('#offset'),
  pages: $('#pages'),
  viewRoot: $('#view-root'),
  status: $('#status'),
};

const hex = (n) => `0x${n.toString(16).toUpperCase()}`;

// the CPU pickers' Detected list (D116): the CPUs the headers of the data shown name
setCpuPickContext({ data: () => pipeline.data, detect: async (d) => headerCpus(d, await loadRules()) });

const viewCtx = {
  dispatch,
  requestRender,
  refreshStatus,
  showMessage(text, error) {
    message = { text, error };
    refreshStatus();
  },
  /** Current text encoding (D62) and its .tbl, if it is one. */
  encoding: () => encodingUi.current(),
  saveTable: (name) => encodingUi.saveTable(name),
  removeTable: (name) => encodingUi.removeTable(name),
  // pipeline page (D64)
  pipeline: () => pipeline,
  sourceBytes: () => sources.map((s) => s.bytes),
  addFiles,
  removeSource: (i) => changeSources(sources.filter((_, k) => k !== i), sources.map((_, k) => k).filter((k) => k !== i)),
  moveSource(i, d) {
    const j = i + d;
    if (j < 0 || j >= sources.length) return;
    const order = sources.map((_, k) => k);
    [order[i], order[j]] = [order[j], order[i]];
    changeSources(order.map((k) => sources[k]), order);
  },
  /** "← file 0x1234" for an output offset, '' when the pipeline is the plain file. */
  sourceText,
  /** D142: the Find row searches for pointers to an offset. */
  findPointers: (off) => search?.pointersTo(off),
  /** D179: a hex pattern in the Find row (Hex mode), ready for Enter. */
  findHex: (q) => search?.setHex(q),
};

function sourceText(offset) {
  if (pipeline.trivial || !sources.length) return '';
  const refs = pipeline.mapOffset(offset);
  if (!refs.length) return '← no source byte';
  const [r] = refs;
  return `← ${sources[r.source].name} ${hex(r.offset)}${refs.length > 1 ? ` (+${refs.length - 1})` : ''}`;
}

function dispatch(action) {
  const prev = state;
  state = reduce(state, action, pipeline.data.length);
  message = null;
  if (state.pipeline !== prev.pipeline || state.sources !== prev.sources) rebuild(prev, action.type === 'sourcesLoaded' && !action.keepPosition);
  requestRender();
}

/**
 * Rebuilds the data after the pipeline or the sources changed. The position follows the data (D64): the
 * source byte under the offset (and the anchor) is looked up in the new pipeline; if it is gone, the offset
 * is clamped. A pipeline that cannot be built (too large) is refused and the previous one stays.
 */
function rebuild(prev, fresh, oldPipeline = pipeline, oldSources = sources) {
  const pos = fresh ? null : oldPipeline.mapOffset(prev.offset)[0];
  const anc = fresh ? null : oldPipeline.mapOffset(Math.floor(prev.anchorBits / 8))[0];
  const remap = (r) => (r ? { source: sources.indexOf(oldSources[r.source]), offset: r.offset } : null);
  try {
    pipeline = buildPipeline(sources.map((s) => s.bytes), state.pipeline, oldPipeline);
  } catch (err) {
    sources = oldSources;
    state = { ...state, sources: prev.sources, pipeline: prev.pipeline };
    message = { text: `Pipeline not applied: ${err.message ?? err}`, error: true };
    return;
  }
  if (fresh) return;
  const p = remap(pos);
  const a = remap(anc);
  const o = p && p.source >= 0 ? pipeline.invert(p) : null;
  const ao = a && a.source >= 0 ? pipeline.invert(a) : null;
  const posBits = o !== null ? o * 8 + prev.offsetBit : Math.min(prev.offset, Math.max(0, pipeline.data.length - 1)) * 8;
  const anchorBits = ao !== null ? ao * 8 + (prev.anchorBits % 8) : posBits;
  state = reduce(state, { type: 'restorePosition', posBits, anchorBits }, pipeline.data.length);
}

function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    render();
  });
}

function render() {
  if (activeView?.id !== state.view) showView(state.view);

  const n = state.sources.length;
  const size = pipeline.data.length;
  ui.fileInfo.textContent = !n ? 'no file'
    : n === 1 && pipeline.trivial ? `${state.sources[0].name} · ${size} (${hex(size)}) bytes`
      : `${n === 1 ? state.sources[0].name : `${n} files`} → ${size} (${hex(size)}) bytes`;
  ui.fileInfo.title = state.sources.map((s) => `${s.name} (${s.size} bytes)`).join('\n');
  ui.clearFiles.disabled = n === 0;
  if (document.activeElement !== ui.offset) {
    ui.offset.value = hex(state.offset);
    ui.offset.classList.remove('invalid');
  }
  for (const button of ui.pages.children) {
    button.classList.toggle('active', button.dataset.view === state.view);
  }

  encodingUi.render(state);
  activeView.render(state, pipeline);
  search.render(state);
  bookmarks.render(state);
  refreshStatus();
}

/** Status line only (hover changes it without a re-render). */
function refreshStatus() {
  if (message) {
    ui.status.textContent = message.text;
    ui.status.classList.toggle('error', message.error);
    return;
  }
  const bit = state.offsetBit ? ` bit ${state.offsetBit}` : '';
  const viewStatus = activeView?.status?.(state) ?? '';
  const s = state.selection;
  const sel = s ? ` · selection ${hex(s.start)}–${hex(s.end - 1)} (${s.end - s.start} bytes)` : '';
  const src = sourceText(state.offset);
  ui.status.textContent = state.sources.length ? `offset ${hex(state.offset)}${bit}${src ? ` ${src}` : ''}${sel} · ${viewStatus}` : '';
  ui.status.classList.remove('error');
}

// the section of help.html about each page: Help opens the help at the page you are on
const HELP_SECTION = {
  identify: 'identify', map: 'map', stats: 'stats', pipeline: 'pipeline', hex: 'hex', text: 'text', 'gfx-linear': 'linear',
  'gfx-tiles': 'tiles', tilemap: 'tilemap', disasm: 'disasm', tables: 'tables', records: 'records', audio: 'audio', ripper: 'ripper', compare: 'compare',
};

function showView(id) {
  activeView?.unmount();
  activeView = views.get(id);
  activeView.mount(ui.viewRoot, viewCtx);
  const help = document.querySelector('.nav-help');
  if (help) help.href = `help.html${HELP_SECTION[id] ? `#${HELP_SECTION[id]}` : ''}`;
}

// ---- sources (D64) ----

const natural = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const meta = (list) => list.map((s) => ({ name: s.name, size: s.bytes.length }));

async function readFiles(files) {
  const out = [];
  for (const f of files) out.push(await loadSource(f));
  return out;
}

/** A new set of files (Open, drop): sorted by name (u1 < u2 < u10), default pipeline. */
async function openFiles(files) {
  splash.close(); // opening a file answers the splash (D139)
  try {
    const loaded = (await readFiles(files)).sort(natural);
    const oldPipeline = pipeline;
    const oldSources = sources;
    sources = loaded;
    const prev = state;
    state = reduce(state, { type: 'sourcesLoaded', sources: meta(loaded) }, 0);
    message = null;
    rebuild(prev, true, oldPipeline, oldSources);
    forgetResults();
    restorePending();
    requestRender();
  } catch (err) {
    message = { text: String(err.message ?? err), error: true };
    requestRender();
  }
}

/** A new set of files (not added to the open ones): views drop the results of scans of the old files. */
function forgetResults() {
  for (const v of views.values()) v.newFiles?.();
}

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Files added to the set (drop on Add, + Add files, D71): after the open ones, sorted among themselves. */
async function addFiles(files) {
  splash.close();
  try {
    if (!sources.length) {
      await openFiles(files);
      return;
    }
    const read = (await readFiles(files)).sort(natural);
    // the same file again (name and content) is left out
    const dup = read.filter((f) => sources.some((s) => s.name === f.name && sameBytes(s.bytes, f.bytes)));
    const loaded = read.filter((f) => !dup.includes(f));
    if (loaded.length) {
      changeSources([...sources, ...loaded], [...sources.map((_, k) => k), ...loaded.map(() => -1)]);
    }
    if (dup.length) viewCtx.showMessage(`Already open: ${dup.map((f) => f.name).join(', ')}`, !loaded.length);
    else viewCtx.showMessage(`Added ${loaded.map((f) => f.name).join(', ')} (${sources.length} files)`, false);
  } catch (err) {
    viewCtx.showMessage(String(err.message ?? err), true);
  }
}

/** New source list; order[newIndex] = old index or -1. The pipeline is remapped, the position kept. */
function changeSources(list, order) {
  const oldSizes = sources.map((s) => s.bytes.length);
  const spec = remapSources(state.pipeline, order, oldSizes, list.map((s) => s.bytes.length));
  const oldPipeline = pipeline;
  const oldSources = sources;
  const prev = state;
  sources = list;
  if (!list.length) {
    state = reduce(state, { type: 'sourcesLoaded', sources: [] }, 0);
    rebuild(prev, true, oldPipeline, oldSources);
    forgetResults();
  } else {
    state = reduce(state, { type: 'sourcesLoaded', sources: meta(list), pipeline: spec }, 0);
    state = { ...state, offset: prev.offset, offsetBit: prev.offsetBit, anchorBits: prev.anchorBits };
    rebuild(prev, false, oldPipeline, oldSources);
  }
  message = null;
  requestRender();
}

// ---- pipelines and positions waiting for their files, bookmarks, state files (D53, D63, D64) ----

/** Pipeline of a record (if any) and its position, for the files now open. */
function applyRecord(rec) {
  if (rec.pipeline && JSON.stringify(rec.pipeline) !== JSON.stringify(state.pipeline)) {
    const prev = state;
    state = reduce(state, { type: 'setPipeline', pipeline: rec.pipeline }, pipeline.data.length);
    rebuild(prev, true);
  }
  state = reduce(state, { type: 'restorePosition', posBits: rec.posBits, anchorBits: rec.anchorBits }, pipeline.data.length);
  if (rec.selection) state = reduce(state, { type: 'setSelection', selection: rec.selection }, pipeline.data.length);
}

function restorePending() {
  if (!pending || !state.sources.length) return;
  if (sameFiles(pending.files, filesOf(state))) applyRecord(pending);
  pending = null; // other files start at offset 0
}

const filesText = (files) => (files.length === 1 ? files[0].name : `${files.length} files (${files[0].name}, …)`);

/** Bookmark (D53): view and settings now; pipeline and position for the same files, now or when opened. */
function restoreBookmark(bm) {
  state = applyBookmark(state, bm, 0); // settings only
  const files = bm.files?.length ? bm.files : bm.file ? [bm.file] : [];
  const rec = { files, pipeline: bm.pipeline, posBits: bm.posBits, anchorBits: bm.anchorBits };
  pending = null;
  message = null;
  if (files.length && !state.sources.length) pending = rec;
  else if (files.length && sameFiles(files, filesOf(state))) applyRecord(rec);
  else if (files.length && state.sources.length === 1 && files[0].name === state.sources[0].name) applyRecord({ ...rec, pipeline: null }); // D53: same file
  requestRender();
}

function saveState() {
  const name = stateFileName(state);
  download(new Blob([serializeState(state)], { type: 'application/json' }), name);
  viewCtx.showMessage(`State saved as ${name}`, false);
}

/** State file (D63): settings now; pipeline, position and selection for the same files, now or when opened. */
async function loadState(file) {
  let st;
  try {
    st = parseState(await file.text());
  } catch (err) {
    viewCtx.showMessage(`${file.name}: ${err.message}`, true);
    return;
  }
  state = applyBookmark(state, st, 0); // settings only
  pending = null;
  let text = `State loaded from ${file.name}`;
  if (st.files.length) {
    if (!state.sources.length) {
      pending = st;
      text += `; pipeline and position wait for ${filesText(st.files)}`;
    } else if (sameFiles(st.files, filesOf(state))) {
      applyRecord(st);
    } else {
      text += `; its pipeline and position belong to ${filesText(st.files)}`;
    }
  }
  message = { text, error: false };
  requestRender();
}

// ---- top bar ----

function parseHex(text) {
  const s = text.trim().replace(/^(0x|\$)/i, '');
  return /^[0-9a-f]+$/i.test(s) ? Number.parseInt(s, 16) : NaN;
}

function applyOffsetField() {
  const value = parseHex(ui.offset.value);
  if (Number.isFinite(value)) {
    ui.offset.classList.remove('invalid');
    ui.offset.blur();
    dispatch({ type: 'setOffset', offset: value });
  } else {
    ui.offset.classList.add('invalid');
  }
}

function init() {
  for (const view of NAV) {
    if (view === '|') {
      const sep = document.createElement('span');
      sep.className = 'nav-sep';
      ui.pages.append(sep);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = view.title;
    button.dataset.view = view.id;
    if (view.id === 'identify') button.classList.add('nav-start'); // the first step on an unknown file: stands out
    button.addEventListener('click', () => dispatch({ type: 'setView', view: view.id }));
    ui.pages.append(button);
  }

  setupFileInput(ui.fileInput, openFiles);
  // D71: with files open, a drop adds to them unless it lands on the Replace zone
  setupDropTarget(document.body, ui.dropOverlay, {
    count: () => sources.length,
    onDrop: (files, mode) => (mode === 'add' ? addFiles(files) : openFiles(files)),
  });
  ui.clearFiles.addEventListener('click', () => {
    if (sources.length) changeSources([], []);
  });

  ui.offset.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyOffsetField();
    if (e.key === 'Escape') {
      ui.offset.blur();
      requestRender();
    }
  });
  ui.offset.addEventListener('blur', requestRender); // abandoned edits revert on the next render

  encodingUi = setupEncoding({ getState: () => state, dispatch, requestRender, showMessage: viewCtx.showMessage });
  search = setupSearch({
    getState: () => state,
    getData: () => pipeline.data,
    dispatch,
    encoding: () => encodingUi.current(),
    addTable: (name, text) => encodingUi.addTable(name, text),
    showMessage: viewCtx.showMessage,
  });
  bookmarks = setupBookmarks({
    getState: () => state,
    restore: restoreBookmark,
    viewTitle: (id) => views.get(id)?.title ?? id,
    showMessage: viewCtx.showMessage,
  });

  // Ctrl+C copies the selection in the hex / text views (not while typing in a field).
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !e.shiftKey && !e.altKey) {
      const t = document.activeElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (activeView?.copy && state.selection) {
        e.preventDefault();
        activeView.copy();
      }
    }
  });

  $('#state-save').addEventListener('click', saveState);
  const stateInput = $('#state-load');
  stateInput.addEventListener('change', () => {
    if (stateInput.files?.[0]) loadState(stateInput.files[0]);
    stateInput.value = '';
  });

  // the state is no longer kept in the URL (D63): drop a hash left over from older versions
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  $('#brand').addEventListener('click', () => splash.open());
  requestRender();
  splash.openAtStart();
}

init();
